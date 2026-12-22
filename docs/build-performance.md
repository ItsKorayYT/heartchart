# Heartchart — Build Performance & Developer Workflow Guide

**Branch:** `performance/build-optimization` (branched from `master` tag `v2.1.4` at `900ccde0fd53c42eeba248006f88c8f22e3f7ee2`)  
**Target hardware baseline:** AMD Ryzen 7 6800H (8 cores / 16 threads), 16 GB DDR5 RAM, NVMe SSD, Windows 11 & CachyOS Linux (KDE Plasma / Wayland)  
**Application version:** `2.1.4` (unchanged; zero charting, exchange, updater, or application behavior altered)

---

## 1. Root Causes of Previous Slow Builds & SSD Churn

Auditing the Heartchart build pipeline (`package.json`, `vite.config.ts`, `tsconfig.json`, `vitest.config.ts`, `playwright.config.ts`, `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/gen/android/**`, `scripts/*.mjs`, `scripts/build-apps.ps1`, `.github/workflows/*.yml`, and workspace caches) identified eight primary bottlenecks:

1. **`@lucide/svelte` barrel import explosion (biggest frontend bottleneck):**
   `19` components across `src/` imported icons from the `@lucide/svelte` barrel (`2,111` `.svelte` icon exports + `11,403` alias lines). Vite 8 / Rolldown and `vite-plugin-svelte` loaded and compiled thousands of unused icon components on every build and dev cold load — causing **`139.7 s`** initial dev page transform, **`10.8 s`** Svelte HMR latency, **`14.8 s`** dev server startup, and **`1.90–2.00 GB`** peak Node memory during `vite build`.
2. **Non-incremental `svelte-check` without exclusions:**
   `svelte-check --tsconfig ./tsconfig.json` ran without `--incremental` and without excluding `src-tauri/`, `.qa/`, `release-artifacts/`, `dist/`, `dist-native/`, `hcx/`, or `hcx-inside/`, taking **`84.9 s`** and **`1,112 MB`** peak RAM per check.
3. **Unbounded parallelism on 16 GB RAM:**
   Default Cargo (`16` logical threads), Vitest (`16` workers -> `1,204 MB` peak RAM, `42%` CPU), and Gradle (`-Xmx2048m`, unbounded metaspace & Kotlin daemon) competed for memory on a 16 GB laptop during active coding/browser/agent work.
4. **Dual-ABI Android commands & duplicate Rust compilation:**
   `native:android:apk` and `native:android:aab` always compiled both `aarch64` and `x86_64`, and `BuildTask.kt` invoked `npm run native -- android android-studio-script` (spawning a second Node/Tauri/Cargo round-trip) even when a freshly compiled `.so` was already linked into `jniLibs`.
5. **Redundant Rust targets in ordinary desktop/test workflows:**
   - Bare `cargo build` archived the `229.1 MB` iOS `staticlib` (`heartchart_lib.lib`) and linked `cdylib` on desktop.
   - Bare `cargo test` compiled and linked both lib and bin test harnesses (`1,570 MB` peak RAM, `339.3 MB` disk writes per single-file edit) even though `src-tauri/src/main.rs` has zero unit tests.
6. **Zero input-based invalidation for frontend builds, postbuild, and Android icon generation:**
   - `npm run build` and `npm run build:native` rebuilt Vite and rewrote all `67–73` files unconditionally (`2.54 MB` per build) even when no frontend files changed.
   - `scripts/postbuild.mjs` unconditionally rewrote `licenses/*` and `dist/sw.js` (`43.5 KB` on no-change).
   - `scripts/android-icons.mjs` launched headless Chromium (`451 MB` RAM, `2.77 MB` / `2,772` write ops) and rewrote all Android mipmap PNGs/XMLs unconditionally.
7. **Missing separation between dev, verification, release, and reproducibility modes:**
   No dedicated `dev:windows`, `dev:android`, `build:quick`, `build:windows`, `build:android`, `verify:quick`, `verify:full`, `build:release`, `build:reproducible`, `build:stats`, `cache:stats`, or `clean:generated` workflows existed. Docs-only commits lacked a zero-compile verification fast path.

---

## 2. Implemented Optimizations

### 2.1 Frontend, Vite, TypeScript & Test Runners
- **`vite.config.ts` — Deterministic `lucideDirectImports` plugin:** Reads `node_modules/@lucide/svelte/dist/icons/index.js` and `dist/aliases/{aliases,prefixed,suffixed}.js` and rewrites named `@lucide/svelte` icon imports in `src/` directly to `@lucide/svelte/icons/<kebab>` without modifying a single file under `src/`. Preserves all three Vite build modes (`default`, `native`, and `pages` for `.github/workflows/downloads-pages.yml`) and both `chart-engine` and `market-adapters` code-splitting groups.
- **`vite.config.ts` — Prebundling, loopback binding & scoped watching:** Pre-bundles `klinecharts`, CodeMirror 6 packages, and Tauri API/plugins; excludes `@lucide/svelte` from dep scanning; binds `server` and `preview` strictly to `127.0.0.1` (`4173` default preview); and ignores `src-tauri/**`, `release-artifacts/**`, `.qa/**`, `docs/**`, `dist/**`, `dist-native/**`, `test-results/**`, `playwright-report/**`, `.svelte-check/**`, `hcx/**`, and `hcx-inside/**`.
- **`tsconfig.json` & `package.json` (`check`):** Enabled `"incremental": true`, `"tsBuildInfoFile": "./node_modules/.cache/tsc/tsconfig.tsbuildinfo"`, explicit `exclude` paths, and `svelte-check --incremental --tsconfig ./tsconfig.json` (gitignored `.svelte-check/`).
- **`vitest.config.ts` & `playwright.config.ts`:** Capped Vitest default `maxWorkers` to `4` on `<= 20 GiB` RAM hosts (`HEARTCHART_VITEST_WORKERS` override) and preserved Heartchart's default serial Playwright `workers: 1` (`HEARTCHART_PW_WORKERS` override).

### 2.2 Rust Compilation & Testing
- **`.cargo/config.toml`:** Sets portable `[build] jobs = 4` (overridable via `CARGO_BUILD_JOBS` or `-j`) with no release-only `RUSTFLAGS` so `cargo check`, `cargo test`, and `tauri dev` share one warm fingerprint.
- **Target scoping:** `scripts/build-quick.mjs` (`build:windows`) builds only `--bin heartchart` (skipping the `229.1 MB` iOS `staticlib` and NSIS installer). `scripts/verify.mjs` runs `cargo test --lib --locked` (cutting single-file Rust test RAM by `42%` and disk writes by `93%`).
- **Optional tools with graceful fallback (`scripts/lib/build-env.mjs`):** Auto-detects `sccache` for non-incremental `release` builds only, and `mold`/`lld` + `clang` on Linux (CachyOS) desktop dev builds; gracefully falls back when absent.

### 2.3 Android Development Workflow
- **`src-tauri/gen/android/gradle.properties`:** Bounded JVM heap/metaspace (`-Xmx1536m -XX:MaxMetaspaceSize=512m`), enabled `org.gradle.parallel=true`, `org.gradle.workers.max=4`, `kotlin.incremental=true`, and bounded Kotlin daemon memory (`-Xmx1024m -XX:MaxMetaspaceSize=384m`). Keeps `org.gradle.caching=false` and `kotlin.caching.enabled=false` by default for clean release/CI builds.
- **`scripts/build-android.mjs` (`npm run build:android`):**
  - Defaults to ARM64 (`arm64-v8a` / `aarch64-linux-android`); supports `--arch x86_64` (emulator), `--arch arm`, and `--arch x86`.
  - Produces only the debug APK (never builds the universal release AAB).
  - Opts into Gradle daemon reuse + build/Kotlin caching (`--daemon --build-cache -Dorg.gradle.caching=true -Pkotlin.caching.enabled=true --max-workers=4 --offline`).
  - Uses zero-copy NTFS/POSIX **hard links** (`fs.linkSync` with inode verification) for `libheartchart_lib.so` into `jniLibs` (falling back to symlinks or content-checked copies) and removes stale non-target ABI links.
  - Passes `HEARTCHART_SKIP_GRADLE_RUST_BUILD=1` so `BuildTask.kt` skips the duplicate Gradle-side Node/Tauri/Cargo round-trip in **dev-only** builds (`!release` guard keeps release/CI paths unchanged).
  - Supports `--install`: skips reinstalling unchanged APKs (SHA-256 comparison) and preserves local app data via `adb install -r -d`.
- **`scripts/dev-native.mjs` (`npm run dev:android`):** Configures USB loopback forwarding (`adb reverse tcp:1420 tcp:1420`) and binds Vite strictly to `127.0.0.1:1420`.

### 2.4 Smart Content-Addressed Invalidation & Safe Cleanup
- **`scripts/lib/build-cache.mjs`:** Full SHA-256 input fingerprinting + output existence/SHA-256/directory-inventory verification stored in `node_modules/.cache/heartchart-build/`, plus `writeFileIfChanged` / `copyFileIfChanged`.
- Wired into `scripts/build-web.mjs` (`build`, `build:web`, `build:native`), `scripts/postbuild.mjs`, and `scripts/android-icons.mjs` (`brand:icons`).
- **`scripts/cache-manager.mjs` (`cache:stats`, `clean:generated`):** Dry-run preview by default; requires explicit `--execute`; hard-protects `release-artifacts/`, `.qa/`, active git worktrees (`.qa/pub212`, `../heartchart-charting`), `src/`, `downloads/`, `deploy/`, `docs/`, `scripts/`, `tests/`, `.git/`, `node_modules/`, `target/*/deps/`, symlinks/junctions, and global caches.

---

## 3. Before / After Performance Benchmarks

Measured sequentially on this host (AMD Ryzen 7 6800H, 16 GB DDR5, Windows 11, Node `v22.23.5`, Rust `1.93.1`, JDK `21`, Gradle `9.6.1`) using a Windows Job Object harness recording wall time, total process-tree CPU time, peak job memory (`PeakJobMemoryUsed`), and **OS-measured process-tree disk writes** (`IO_COUNTERS.WriteTransferCount`). All temporary probe edits were restored immediately.

### 3.1 Frontend, Typecheck, Tests & Custom Generators

| Workload | Before (Wall) | After (Wall) | Speedup | Peak Memory (Before -> After) | OS-Measured Writes (Before -> After) | Notes / Cache |
|---|---:|---:|---:|---:|---:|---|
| **No-change PWA build** (`build` / `build:web`) | `41.76 s` | **`1.60 s`** | **26.1×** | `1,901 MB` -> **`92.2 MB`** (`-95%`) | `2.54 MB` -> **`0.00 MB`** (`1.7 KB`) | Cache hit (73 outputs SHA-256 verified) |
| **No-change native web build** (`build:native`) | `12.98 s` | **`1.59 s`** | **8.2×** | `2,001 MB` -> **`92.2 MB`** (`-95%`) | `2.52 MB` -> **`0.00 MB`** (`1.9 KB`) | Cache hit (67 outputs SHA-256 verified) |
| **CSS-only change** (`src/style.css` -> `build:native`) | `13.06 s` | **`8.92 s`** | **1.5×** | `1,917 MB` -> **`1,675 MB`** (`-13%`) | `2.52 MB` -> `2.55 MB` | Cache miss; direct Lucide imports |
| **Svelte component change** (`AppSettings.svelte` -> `build:native`) | `12.35 s` | **`9.98 s`** | **1.2×** | `1,955 MB` -> **`1,671 MB`** (`-15%`) | `2.52 MB` -> `2.55 MB` | Cache miss; direct Lucide imports |
| **Vite dev server startup** | `14.80 s` | **`4.19 s`** | **3.5×** | — | — | Scoped watcher + direct Lucide imports |
| **Vite dev initial page transform** | `139.70 s` | **`3.60 s`** | **38.8×** | — | — | Eliminated 2,000+ Lucide icon transforms |
| **Vite dev CSS HMR** (`src/style.css`) | `87 ms` | **`70 ms`** | **< 0.1 s** | — | — | Well below 1 s goal |
| **Vite dev Svelte HMR** (`AppSettings.svelte`) | `10,802 ms` | **`132 ms`** | **81.8×** | — | — | Well below 1 s goal |
| **TypeScript / Svelte check** (`npm run check`) | `84.94 s` | **`13.21 s`** | **6.4×** | `1,112 MB` -> **`712 MB`** (`-36%`) | `0.00 MB` -> `0.04 MB` | Incremental `.svelte-check/` cache (`1.80 MB`) |
| **Targeted Vitest** (`price-scale.test.ts`) | `4.24 s` | **`2.05 s`** | **2.1×** | `262 MB` -> `259 MB` | `0.34 MB` -> `0.34 MB` | Single unit test file |
| **Full Vitest suite** (`58` files) | `7.36 s` *(16w)* | `14.36 s` *(4w)* | `-36% RAM` | `1,204 MB` -> **`775 MB`** (`-428 MB`) | `7.22 MB` -> `7.54 MB` | Bounded 4 workers (`21%` vs `42%` CPU) |
| **No-change `postbuild.mjs dist`** | `0.37 s` | **`0.36 s`** | Parity | `48.7 MB` -> `49.2 MB` | `43.5 KB` (`2` ops) -> **`0 B`** (`0` ops) | 100% writes eliminated |
| **No-change `npm run brand:icons`** (`android-icons.mjs`) | `2.32 s` *(Chromium)* | **`1.18 s`** *(cache hit)* | **2.0×** | `451 MB` -> **`144 MB`** (`-68%`) | `2.77 MB` (`2,772` ops) -> **`3.0 KB`** | Zero Chromium launch; 0 byte icon diff |
| **Docs-only `npm run verify:quick`** | *(full builds)* | **`2.50 s`** | **Zero compile** | **`120.8 MB`** | **`0.07 MB`** | Zero frontend/Rust/Android compilation |

### 3.2 Rust & Android Native Benchmarks

| Workload | Before (Wall) | After (Wall) | Speedup / Change | Peak Memory (Before -> After) | OS-Measured Writes (Before -> After) | Notes |
|---|---:|---:|---:|---:|---:|---|
| **Warm no-change `build:windows`** (`dist-native` + `--bin`) | `26.25 s` *(web+bin)* | **`2.24 s`** | **11.7×** | `2,001 MB` -> **`198 MB`** (`-90%`) | `20.15 MB` -> **`0.01 MB`** (`5.9 KB`) | Skips Vite + skips 229 MB `staticlib` |
| **Single Rust file `cargo check`** (`updates.rs`) | `3.19 s` | `4.45 s` | `< 5 s` | `531 MB` -> `531 MB` | `11.47 MB` -> `11.47 MB` | 1 crate (`heartchart`) rechecked |
| **Single Rust file `build:windows`** (`updates.rs`) | `14.58 s` *(bin only)* | **`11.99 s`** *(web+bin)* | **1.22×** | `919 MB` -> `1,004 MB` | `332.6 MB` -> `332.6 MB` | Includes smart `dist-native` check; skips NSIS & 229 MB staticlib |
| **Warm no-change Rust `--lib` test (`7` tests)** | — | **`1.15 s`** | **`< 1.2 s`** | **`107 MB`** | **`826 B`** | 0 crates recompiled |
| **Single Rust file test (`updates.rs`)** | `11.33 s` *(all targets)* | **`7.94 s`** *(`--lib -j4`)* | **1.43×** | `1,570 MB` -> **`903 MB`** (**-42%**) | `339.3 MB` -> **`23.2 MB`** (**-93%**) | Avoids compiling/linking `bin` test harness |
| **Android ARM64 debug APK (`:app:assembleArm64Debug`)** | Dual-ABI + dup Cargo | **`1.91 s`** *(warm daemon+cache+hardlink)* | **Fast warm loop** | `192 MB` client *(+daemon WS)* | **`0.01 MB`** client* | First prime run: `128.5 s`; `40,562,291` B APK; 0 B `.so` copy |

> \* **Honest measurement note for Gradle daemon runs:** When `--daemon` is active, task execution runs inside the resident Gradle Daemon (bounded by `-Xmx1536m`) and Kotlin Daemon (bounded by `-Xmx1024m`) outside the client Job Object. Run `./gradlew --stop` inside `src-tauri/gen/android` to immediately reclaim daemon RAM.

---

## 4. Available Commands

| Command | Mode | Description |
|---|---|---|
| `npm run dev` | Development | Loopback-only (`127.0.0.1`) Vite HMR server with direct Lucide imports and scoped watching |
| `npm run dev:windows` | Development | Tauri Windows dev (`CARGO_INCREMENTAL=1`, `jobs=4`, loopback HMR `127.0.0.1:1420`, no installer) |
| `npm run dev:android` | Development | Tauri Android dev (ARM64 default; `-- --arch x86_64` emulator; `adb reverse tcp:1420` loopback HMR) |
| `npm run build:quick` | Quick Build | Incremental build for current platform (smart-cached native web + `--bin heartchart`; supports `-- --web`, `-- --android`, `-- --check-only`) |
| `npm run build:web` | Quick Build | Smart-cached PWA + downloads build (`dist/`; pass `-- --force` to bypass). `npm run build` aliases this |
| `npm run build:native` | Quick Build | Smart-cached native WebView build (`dist-native/`; pass `-- --force` to bypass) |
| `npm run build:windows` | Quick Build | Smart-cached `dist-native/` + incremental Windows `--bin heartchart` (no NSIS installer) |
| `npm run build:android` | Quick Build | Incremental ARM64 debug APK (no AAB; `-- --arch x86_64` emulator; `-- --install` skips unchanged APKs via `adb install -r -d`) |
| `npm run brand:icons` | Asset Gen | Smart-cached `scripts/android-icons.mjs` (skips Chromium when `public/mark.svg` and outputs match SHA-256) |
| `npm run verify:quick` | Verification | Diff-aware targeted checks (docs-only skips all compilation; scopes cleanly to frontend/Rust/Android) |
| `npm run verify:full` | Verification | Full regression (`check`, all Vitest, smart-cached web builds, Rust `--lib` tests; add `-- --browser` for Playwright) |
| `npm run build:release` | Production Release | Single-pass release packaging (`-- --target windows\|android-apk\|android-aab\|all`; defaults to host platform; no second rebuild) |
| `npm run build:reproducible` | Reproducibility | Dry-run preview by default; pass `-- --confirm` for explicit clean double-worktree comparison |
| `npm run build:stats` | Telemetry | Displays hardware/concurrency profile, optional tools, outputs, cache manifests, and recent build timings |
| `npm run cache:stats` | Disk / Caches | Reports Cargo/Gradle/npm caches, `src-tauri/target` breakdown, Android/frontend outputs, and reclaimable storage |
| `npm run clean:generated` | Cleanup | Safe selective cleanup (**dry-run preview by default**; requires explicit `-- --execute`; never deletes `release-artifacts/`, `.qa/`, worktrees, or `deps/`) |

Backward-compatible commands (`preview`, `native`, `native:windows`, `native:android:apk`, `native:android:aab`, `release:manifest`, `scripts/build-apps.ps1`, `scripts/stage-updates.ps1`, `check`, `test`, `test:browser`) remain fully functional.

---

## 5. Cache Locations, Disk Usage & SSD Write Reductions

### 5.1 Measured Storage Inventory (Directory Sizes on Host)

| Category | Location (Windows / Linux CachyOS) | Measured Size | Preservation Policy |
|---|---|---:|---|
| **Cargo registry cache** | `%USERPROFILE%\.cargo\registry` / `~/.cargo/registry` | `1.06 GB` | Preserved (shared) |
| **Active Gradle cache** | `.qa/gradle` (auto-detected) / `~/.gradle` | `1.51 GB` | Preserved (`.qa/` hard-protected) |
| **Default Gradle cache** | `%USERPROFILE%\.gradle` | `1.36 GB` | Preserved (external) |
| **npm cache** | `%LOCALAPPDATA%\npm-cache` / `~/.npm` | `172.9 MB` | Preserved (shared) |
| **Workspace `src-tauri/target/`** | `src-tauri/target/` (`debug` 2.57 GB, `aarch64` 205 MB, `x86_64-android` 202 MB) | `2.97 GB` | Keep `deps/`; stale incremental/build dirs safely prunable via `clean:generated` |
| **Android intermediates & outputs** | `src-tauri/gen/android/app/build/` | `603.5 MB` | Keep for incremental dev (`452.5 MB` intermediates prunable) |
| **Frontend outputs & caches** | `dist/` (`2.5 MB`), `dist-native/` (`2.5 MB`), `.svelte-check/` (`1.8 MB`) | `6.9 MB` | Auto-managed via SHA-256 cache |
| **Release artifacts (PROTECTED)** | `release-artifacts/` | `829.5 MB` | **Hard-protected** — never deleted by cleanup |

### 5.2 Measured SSD Write Reductions (`IO_COUNTERS.WriteTransferCount`)

- No-change `build:web` / `build:native`: **`2.54 MB` -> `1.7 KB`** (`-99.9%`).
- No-change `build:windows`: **`20.15 MB` -> `5.9 KB`** (`-99.97%`).
- No-change `postbuild.mjs`: **`43.5 KB` -> `0 B` (`0` ops)** (`-100%`).
- No-change `brand:icons`: **`2.77 MB` (`2,772` ops) -> `3.0 KB` (`25` ops)** (`-99.9%`).
- Single-file Rust test (`cargo test --lib` vs `cargo test`): **`339.3 MB` -> `23.2 MB`** (**`-316.1 MB` / `-93%`** per edit!).
- Desktop dev binary (`--bin heartchart` vs bare `cargo build`): skips archiving the **`229.1 MB`** iOS `heartchart_lib.lib` staticlib.
- Android dev APK (`build:android` with hardlink & preserved intermediates): eliminates **`32.6 MB`** `.so` copies and `~395 MB` of repeated AGP intermediate rebuilds per warm iteration.

---

## 6. Platform Guidance (Windows 11 & CachyOS Linux) & Rollback

- **Windows 11:** Auto-detects Node 22+ (`%LOCALAPPDATA%\heartchart-tools\node-v22.23.5-win-x64`) and `.qa/{android-sdk,gradle,android-user}` matching `scripts/build-apps.ps1`. Zero-copy NTFS hard links work without Administrator privileges.
- **CachyOS Linux:** Auto-detects POSIX Android SDK/JDK paths, uses `mold`/`lld` + `clang` automatically for Linux desktop dev builds if installed (`HEARTCHART_FAST_LINKER=0` disables), and auto-uses `sccache` for non-incremental `build:release` builds when on `PATH` (`HEARTCHART_USE_SCCACHE=0` disables).
- **Concurrency overrides:** `HEARTCHART_CARGO_JOBS`, `HEARTCHART_GRADLE_WORKERS`, `HEARTCHART_GRADLE_JVMARGS`, `HEARTCHART_KOTLIN_DAEMON_JVMARGS`, `HEARTCHART_VITEST_WORKERS`, `HEARTCHART_PW_WORKERS`.
- **Bypass caches or rollback:** Pass `--force` (or `HEARTCHART_FORCE_BUILD=1`), disable daemon with `-- --no-daemon`, or return to exact `v2.1.4` via `git checkout master` (`900ccde0fd53c42eeba248006f88c8f22e3f7ee2`).
