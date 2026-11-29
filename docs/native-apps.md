# Heartchart native applications

Heartchart builds from the same Svelte source for web, PWA and Tauri 2. The native build embeds `dist-native` with no development server or hosted frontend dependency. The production window loads packaged assets from Tauri's application origin. Live market connections use the existing adapters: browser-direct venues connect from the platform WebView, while the providers whose REST hosts omit CORS headers (Kraken Derivatives, MEXC, KuCoin, KuCoin Futures, Bitfinex and EODHD) are read through a strictly scoped, read-only native HTTPS bridge limited to approved public market-data hosts and path prefixes. Providers retain their own CORS, authentication and regional policies.

The default edition uses the identifier `app.heartchart.terminal`. Treat the identifier and Windows/Android HTTPS application origin as persistent across releases. The version comes from `package.json`. Keep the first package version in `src-tauri/Cargo.toml` and its lockfile entry in step when making a release.

## Build commands

Use Node 22, npm from that Node installation, and current stable Rust (1.93 or newer). Install Java 21 for Android. Run these commands from the repository root.

On 64-bit Windows, build the Windows installer, standalone executable, Android debug APK, and Android release AAB in one run:

```powershell
.\scripts\build-apps.ps1
```

Pass `-Target Windows` or `-Target Android` to build just that platform. Set `JAVA_HOME` to the Java 21 installation for Android. The script prints a new folder under `release-artifacts/` containing the requested packages and `SHA256SUMS.txt`. Use the APK for testing on a device and the AAB for Play distribution after upload signing.

On the original Windows build host, select the installed portable Node 22.23.5 for the current PowerShell session.

```powershell
$env:Path = "$env:LOCALAPPDATA\heartchart-tools\node-v22.23.5-win-x64;$env:Path"
node --version
```

| Target | Commands | Output |
| --- | --- | --- |
| Web and PWA | `npm ci`, `npm run build`, `npm run preview -- --port 4173 --strictPort` | `dist/` |
| Windows 10/11 x64 | `npm run native:windows` | `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/*-setup.exe` and `heartchart.exe` under the same target's `release/` |
| macOS Apple Silicon | `npm run native -- build --target aarch64-apple-darwin --bundles dmg -- --locked` | `src-tauri/target/aarch64-apple-darwin/release/bundle/dmg/` |
| macOS Intel | `npm run native -- build --target x86_64-apple-darwin --bundles dmg -- --locked` | `src-tauri/target/x86_64-apple-darwin/release/bundle/dmg/` |
| Linux x64 or arm64 | `npm run native -- build --target <rust-target> --bundles appimage,deb -- --locked` | `src-tauri/target/<rust-target>/release/bundle/` |
| Android arm64 and x64 | `npm run native:android:apk`, `npm run native:android:aab` | `src-tauri/gen/android/app/build/outputs/` |
| iOS and iPadOS simulator | `npm run native -- ios init --ci --skip-targets-install`, then `npm run native -- ios build --ci --debug --target aarch64-sim` on an Apple Silicon Mac | `src-tauri/gen/apple/build/` |

- **Windows.** Install Visual Studio Build Tools with the C++ workload and a Windows SDK. The installer defaults to the current user with a selectable directory and shortcuts. It bootstraps the Microsoft Evergreen WebView2 Runtime when necessary. The standalone executable runs with an existing WebView2 Runtime and uses the normal per-user application profile.
- **macOS.** Use native runners for each architecture with Xcode command-line tools and the corresponding Rust target. The app targets macOS 13.3 and newer. Distribution through Gatekeeper requires signing with Developer ID and notarization.
- **Linux.** Use the corresponding `x86_64-unknown-linux-gnu` or `aarch64-unknown-linux-gnu` Rust target. The Ubuntu 22.04 jobs install WebKitGTK 4.1, Ayatana AppIndicator, librsvg, patchelf and libfuse2. A target distribution must provide a compatible WebKitGTK stack. AppImage users without FUSE can try the AppImage runtime's extraction mode.
- **Android.** Install Android SDK API 36, build tools 36, platform-tools and NDK `28.2.13676358`. Point `ANDROID_HOME` and `NDK_HOME` at those installations and add Rust targets `aarch64-linux-android` and `x86_64-linux-android`. The Gradle wrapper pins the distribution. Keep Android System WebView updated. Install the debug-signed APK with `adb install -r <package.apk>`. If a restricted Windows environment denies Tauri plugin generation in the global Cargo cache, set `CARGO_HOME` and `GRADLE_USER_HOME` to writable ignored directories. A production AAB needs an upload key. Configure the ignored Android `keystore.properties` with `storeFile`, `storePassword`, `keyAlias` and `keyPassword`, or supply it through private CI secrets. The release build leaves the AAB unsigned when this file is absent. Debug packages are for sideloading and have a separate signing identity from the Play build.
- **iOS and iPadOS.** Use full Xcode, an installed simulator runtime, CocoaPods and `aarch64-apple-ios-sim`. The project generates from the checked-in config and `Info.ios.plist` and targets iOS/iPadOS 16.4 and later. Device builds additionally need `aarch64-apple-ios`. For TestFlight and App Store distribution, register the bundle ID under your Apple Developer team, configure signing and provisioning in Xcode or authenticated CI, set `APPLE_DEVELOPMENT_TEAM`, and supply a monotonically increasing build number when archiving. Upload a signed archive through App Store Connect after approval. Simulator builds have no App Store signing or device installation.

The desktop and mobile GitHub Actions workflows run on manual dispatch. They collect packages and checksums as workflow artifacts. The macOS and Linux jobs require native runners. The workflows leave publication and store submissions to a separate release decision.

### Linux package verification

In GitHub Actions, run **Native desktop packages** with **linux_only** selected to build the AppImage and Debian package on native x64 and ARM64 Ubuntu runners. Each architecture produces a workflow artifact with both packages, a manifest and SHA-256 checksums. To test those exact files, run **Verify Linux packages** with the numeric build run ID. It checks the hashes, installs the Debian package and opens a Heartchart window from each format in a virtual display.

## Downloads and data migration

The web edition links to `/downloads/` from About. The page shows release notes and labels platforms without packages. Generate a manifest from built files, then copy the resulting `manifest.json`, `SHA256SUMS.txt` and `packages/` into the same directory as the built download page. For a local preview, generate them in `dist/downloads/` after building the web edition.

```text
npm run release:manifest -- --output dist/downloads --artifact "windows:x64:installer:Unsigned=path/to/Heartchart_2.1.1_x64-setup.exe"
```

Pass a separate `--artifact` per file. Allowed package kinds are `installer`, `standalone`, `dmg`, `appimage`, `deb`, `apk` and `aab`. Supply the actual architecture and signing status. A release rebuild clears `dist/`, so stage downloads again after a web rebuild.

To transfer local data, open **Application settings → Storage & backups → Export backup** in the source app. Use **Import backup** in the destination and confirm the replacement. Export the destination first if it already contains data. Provider credentials are excluded from backups and must be entered separately. Web and native profiles have independent storage.

## Signed desktop updates

The default build has no updater endpoint or public key. To prepare a signed channel, use a local Tauri config overlay with a trusted HTTPS endpoint, its updater public key, and `bundle.createUpdaterArtifacts: true`. Provide the private key and its password only through the release environment's `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The endpoint must return the version, release notes, package URL and signature in Tauri's updater manifest format. The app reports unavailable servers and checks only from the desktop menu or About. Installation requires confirmation, is blocked during replay, and never calls an automatic frontend reload. Mobile packages follow their distribution channel.

Updater signatures authenticate updates to Heartchart. Authenticode, Developer ID and notarization separately establish trust with the operating system. Use separate credentials for each. See the [Tauri updater configuration](https://v2.tauri.app/plugin/updater/) and [platform signing guides](https://v2.tauri.app/distribute/sign/windows/).

## Application boundaries

The production application grants its native permissions only to the local main window. Remote navigation opens HTTPS links in the system browser. No raw shell, general filesystem or general-purpose HTTP plugin is exposed to the frontend. The one native network command is a read-only market-data fetch restricted to eight approved public HTTPS hosts and path prefixes, with GET-only requests, no redirects, no credentials or custom headers, a 16 MiB response cap, a request timeout and a concurrency limit; Heartchart Script cannot reach it. An export command writes only through the OS location picker, validates the filename and limits the payload size. Capability files scope clipboard access to writing text and scope notifications to permission and delivery. Content Security Policy permits packaged scripts, local workers and the existing provider endpoints.

Heartchart Trade can reuse this build and frontend from a separate Tauri configuration or app crate, with a new bundle identifier, product name, icon assets, command/capability set, store identity and updater key and endpoint. Keep wallet and order execution integrations behind separate native permissions and give that edition its own release workflow and storage profile.

## Generated files

Keep `dist/`, `dist-native/`, `release-artifacts/`, `src-tauri/target/`, generated iOS projects and Android Gradle build/cache directories out of Git. The Android Gradle wrapper and project source are committed. To free space, run `cargo clean --manifest-path src-tauri/Cargo.toml` after the build finishes. Run the Android wrapper's `clean` task from `src-tauri/gen/android` for Gradle outputs, and remove only the specific ignored output directories you no longer need. Preserve any setup executables, APKs and checksums you intend to distribute before cleaning.

On the Windows test host, `.qa/android-sdk`, `.qa/cargo-mobile`, and `.qa/gradle` contain the local Android SDK and build caches. `.qa/native-verification` holds the install test screenshots and measurements.
