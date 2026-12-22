# Heartchart — Coding Agent Build & Verification Workflow

Follow these rules on every task in this repository. They protect SSD endurance, keep builds fast and responsive on 16 GB RAM laptops (Ryzen 7 6800H / 8c16t), and preserve all release and updater signing guarantees.

## Mandatory Build & Verification Rules

1. **Use incremental development builds by default.**
   Prefer `npm run dev`, `npm run dev:windows`, `npm run dev:android`, `npm run build:quick`, `npm run build:windows`, and `npm run build:android` for day-to-day development.

2. **Never perform clean native builds unless explicitly requested or genuinely required by a diagnosed issue.**
   Do not rebuild from empty targets as a habit or sanity check.

3. **Never automatically rebuild Windows and Android packages after ordinary source changes.**
   Do not run `npm run native:windows`, `npm run native:android:apk`, `npm run native:android:aab`, `npm run build:release`, or `scripts/build-apps.ps1` unless packaging is explicitly part of the task.

4. **Never perform independent double clean builds unless reproducibility verification is explicitly requested.**
   `npm run build:reproducible` defaults to a dry-run preview and only runs when `--confirm` is explicitly passed.

5. **Never run `cargo clean`, `./gradlew clean`, `npm ci`, or remove `node_modules/` without a concrete diagnosed reason.**
   Deleting warm compilation caches wastes gigabytes of NVMe writes and minutes of CPU time. For safe selective housekeeping, preview with `npm run clean:generated` (dry-run default).

6. **Reuse compatible build caches and existing dependencies.**
   Keep `src-tauri/target/`, `.svelte-check/`, `node_modules/.cache/heartchart-build/`, Cargo registry, npm cache, `.qa/gradle/`, and Gradle daemons intact.

7. **Frontend-only changes (CSS, Svelte, TypeScript, charting UI, layout) must use HMR and relevant frontend tests.**
   Use `npm run dev` (or `npm run dev:windows`), incremental `npm run check`, and targeted Vitest runs (`npx vitest run tests/unit/<file>.test.ts` or `npm run verify:quick`). Never trigger Rust recompilation or native packaging for frontend-only edits.

8. **Rust-only changes must use targeted `cargo check` and library tests.**
   Use `cargo check --manifest-path src-tauri/Cargo.toml --locked` and `cargo test --manifest-path src-tauri/Cargo.toml --lib --locked <filter>`. When linking a desktop dev binary, always pass `--bin heartchart` (or run `npm run build:windows`) rather than bare `cargo build`, which unnecessarily archives a ~229 MB iOS `staticlib`.

9. **Android-only changes must build only the requested Android target.**
   Use `npm run build:android` (ARM64 debug APK by default, incremental Cargo + Gradle build cache/daemon, optional `--install` for `adb install -r -d` skipping unchanged APKs; pass `--arch x86_64` for emulator). Never automatically build the universal release AAB.

10. **Documentation-only commits must not automatically trigger executable recompilation.**
    Editing `docs/**`, `*.md`, `CHANGELOG.md`, or `AGENTS.md` requires no frontend, Rust, or Android rebuild. `npm run verify:quick` detects docs-only diffs and skips compilation.

11. **Run relevant targeted tests during implementation.**
    Use `npm run verify:quick` (automatically scoped to changed files) or direct targeted Vitest / Rust `--lib` runs while iterating.

12. **Run full regression tests when the scope warrants them or when explicitly requested.**
    Use `npm run verify:full` (add `-- --browser` for Playwright E2E) before finishing cross-cutting changes or when full regression verification is requested. Verification runs independently of production packaging.

13. **Never weaken or skip release verification or updater signing workflows.**
    Production releases (`scripts/build-apps.ps1`, `scripts/stage-updates.ps1`, `scripts/sign-updates.mjs`, `npm run build:release`, and GitHub Actions workflows) must preserve `--locked`, `CARGO_INCREMENTAL=0`, signed updater verification, and non-cached release Gradle builds (`org.gradle.caching=false`, `kotlin.caching.enabled=false`).

14. **Avoid simultaneously running multiple heavyweight native builds on this 16 GB RAM machine.**
    Run Windows and Android native builds sequentially. Default concurrency is tuned to 4 Cargo jobs, 4 Gradle workers (bounded JVM/Kotlin heaps), 4 Vitest workers, and 1 Playwright worker (override via `HEARTCHART_CARGO_JOBS`, `HEARTCHART_GRADLE_WORKERS`, `HEARTCHART_VITEST_WORKERS`, `HEARTCHART_PW_WORKERS`).

15. **Report meaningful progress during long-running tasks.**
    State which phase is running, avoid polling loops, and report concrete outcomes rather than raw noise.

16. **Clearly distinguish development builds, verification builds, and production release artifacts.**
    - **Development:** `dev`, `dev:windows`, `dev:android`, `build:quick`, `build:windows`, `build:android` (incremental, cached, debug/HMR, non-distributable).
    - **Verification:** `verify:quick`, `verify:full`, `check`, `test`, `test:browser` (tests & checks, no installers/AABs).
    - **Production release:** `build:release`, `native:windows`, `native:android:apk`, `native:android:aab`, `scripts/build-apps.ps1` (single-pass packaging & staging).
    - **Reproducibility audit:** `build:reproducible -- --confirm` (explicit clean double-worktree comparison).

## Command Quick Reference

| Goal | Command |
|---|---|
| Frontend dev server (HMR, loopback-only) | `npm run dev` |
| Desktop Tauri dev (incremental + HMR) | `npm run dev:windows` |
| Android dev (ARM64 default, `-- --arch x86_64` emulator) | `npm run dev:android` |
| Quick incremental build (current platform) | `npm run build:quick` |
| Smart-cached PWA + downloads web build | `npm run build:web` |
| Incremental Windows dev binary (no installer) | `npm run build:windows` |
| Incremental Android ARM64 debug APK (`-- --install` to push) | `npm run build:android` |
| Smart-cached Android icon generator | `npm run brand:icons` |
| Targeted diff-aware verification | `npm run verify:quick` |
| Full regression verification (`-- --browser` adds Playwright) | `npm run verify:full` |
| Production release build (single target by default) | `npm run build:release -- --target windows` |
| Reproducibility audit (dry-run by default) | `npm run build:reproducible` |
| Build telemetry & concurrency diagnostics | `npm run build:stats` |
| Cache & disk usage report | `npm run cache:stats` |
| Safe selective cleanup preview (dry-run default) | `npm run clean:generated` |

## Repository Invariants

- Never delete `release-artifacts/`, active Git worktrees (e.g., `.qa/pub212`), or historical Git branches/tags.
- Never expose dev servers to external networks (`0.0.0.0`) by default; keep them bound to `127.0.0.1`.
- Keep `vite.config.ts` `pages` mode (`downloads/index.html`) compatible with `.github/workflows/downloads-pages.yml`.
- See [`docs/build-performance.md`](docs/build-performance.md) for detailed architecture, benchmarks, cache locations, and Windows/CachyOS guidance.
