# Heartchart 2.1.1 native release verification

The project started from `b5fc776` on `master`. Recovery references created by
this verification: branch `backup/release-readiness-start-b5fc776` and tag
`checkpoint-release-readiness-start-b5fc776` (both at `b5fc776`). Tauri runtime
`2.12.7`, CLI `2.12.6` and JS API `2.12.5` are pinned.

## Windows x64

| File in `release-artifacts/downloads/packages/` | Bytes | SHA-256 | Signing |
| --- | ---: | --- | --- |
| `Heartchart_2.1.1_x64-setup.exe` | 4,539,238 | `04f0ac9e6dcfe491335ea105690b182a365f934a04e4bc17330e264e7db9593b` | Unsigned |
| `Heartchart_2.1.1_x64_standalone.exe` | 17,074,176 | `51c5426b9c2be7f447ede79dbaccd1171da9e56ec1804dd65d6e2a5139f93411` | Unsigned |

Both report product/file version 2.1.1. A 2.1.0 installation (from the previous
release artifacts) was upgraded in place to 2.1.1; a seeded workspace marker and
pane market survived the upgrade. The 2.1.1 standalone executable also ran from
the installed directory without Node.js, Rust or other development tools.

The installed application was driven over the WebView2 DevTools protocol; the
run recorded **36/36 checks with zero page errors**:

* packaged assets, IPC, IndexedDB, workers and a native chart canvas;
* a live default market feed and 15 keyless providers charted one by one:
  Hyperliquid (spot + perps), Binance (spot + perps), Bybit (spot + perps), OKX
  (spot + perps), Coinbase, Kraken, Bitget, Gate, Crypto.com, Deribit,
  Kraken Derivatives, Bitfinex, KuCoin, KuCoin Futures and MEXC (spot + perps),
  each with populated OHLC, live trades where supported, order-book levels and
  funding/open-interest for derivatives. The five CORS-restricted venues were
  served by the scoped native HTTPS bridge: their hosts never appeared as
  WebView requests, proving the bridge path was used.
* the scoped native bridge rejected nine adversarial URLs (foreign host, HTTP,
  non-default port, embedded credentials, double-encoded traversal, `..;`,
  loopback, fragment, over-length) while a scoped `api.mexc.com/api/v3/ping`
  GET succeeded;
* MEXC spot is reported as **Snapshot data** (no live stream), while MEXC
  perpetuals stream live; the app never labelled the static spot chart as live;
* chart type switching (Heikin Ashi, Renko, back to candles), an indicator, a
  persisted horizontal drawing, a four-pane mixed-venue workspace, workspace
  persistence across a WebView reload, and window resize/minimise/restore;
* Heartchart Script (Moving Averages example applied and rendered), a simulated
  paper order, and a deterministic 8,766-bar strategy backtest through the
  worker;
* offline WebView reload then online recovery to a live feed;
* updater checking disabled (no signed channel configured) and native clipboard
  write (read back from the OS clipboard: `heartchart-clip-2211`);
* unsafe export names are rejected by the native export command.

**Measured on this workstation** (engineering measurements, not guarantees):
process start to DevTools-ready WebView **2.10 s**; WebView reload to visible
chart **2.26 s**; idle memory **423.3 MiB combined working set** across the
Heartchart process (28.6 MiB) and six WebView2 processes (shared pages can be
counted more than once).

Uninstall was run silently from the isolated test installation: the program
directory and uninstall registry entry were removed and the WebView user-data
profile was preserved. The silent default-path installer did **not** create
files, Start-menu shortcuts or registry entries in this automation environment;
custom-directory silent installs and the installed application itself were
verified. Interactive installer pages and Start-menu shortcut launching were not
driven.

The native Save dialog opens (`#32770`) and cancellation is handled, but
automated filename entry into the Windows common dialog was abandoned during
this verification (it required OS-level keyboard automation). A real backup
exported from the web edition was imported into the native app through the same
file input the UI uses, and the restored workspace, watchlist and options were
byte-identical to the backup. Full native-Save-dialog content write therefore
remains a manual verification item.

## Android

The debug-signed APK installed on an x64 Android 16 (API 36) emulator running
Android System WebView 133. The package identifies as `app.heartchart.terminal`,
version name 2.1.1 and version code 2001001, targets API 36 with minimum API 26,
and contains `arm64-v8a` and `x86_64` native libraries.

| File in `release-artifacts/downloads/packages/` | Bytes | SHA-256 | Signing |
| --- | ---: | --- | --- |
| `Heartchart_2.1.1_android_arm64-x64_debug.apk` | 102,736,701 | `d40aec04ffced8a95e39b344cb55163344d94b0f115937a2093dc67b75694a34` | Android Debug |
| `Heartchart_2.1.1_android_arm64-x64_release.aab` | 12,252,888 | `57f0e1e37f2b7da8a32cf6a79129daae4a8ed3548c1dbcdc9dffb4162ad885f9` | Unsigned (needs upload key) |

The APK passed debug-signature verification (`CN=Android Debug`) and the AAB is
an unsigned bundle containing both ABIs. The AAB needs an upload signature
before Play submission.

The installed APK was driven over WebView CDP; the run recorded **20/20 checks
with zero page errors**:

* packaged frontend, IPC, IndexedDB, workers and a live default feed;
* the scoped native bridge read `api.mexc.com` successfully using the Android
  system trust store, and rejected out-of-scope URLs;
* live charts for Hyperliquid, Binance, Bybit, OKX, MEXC perpetuals, KuCoin,
  Kraken Derivatives and Bitfinex, including restricted venues through the
  bridge; MEXC spot was again labelled **Snapshot data**;
* market search with immediate results and no horizontal overflow; a real touch
  gesture created a persisted drawing; a synthesized pinch gesture zoomed the
  chart; Heikin Ashi; an indicator; Heartchart Script applied from the library;
  a simulated paper order; a deterministic backtest; the trading journal; and a
  four-pane layout.

Device-level checks that passed on the emulator: Back closes a sheet without
exiting the app; rotation to landscape (863×360) and back to portrait
(412×839) leaves the chart usable without overflow; Home/background then resume
returns to a live feed; disabling Wi-Fi and mobile data shows a reconnecting
state and enabling it restores the live feed automatically; idle PSS measured
**162–169 MB**. Automated IME injection (`adb shell input text`) did not
reliably focus the WebView field in this run; in-app text entry is covered by
the browser suite, but the Android software-keyboard path should be checked
manually before public distribution.

A physical Xiaomi device (Android 16, `arm64-v8a`) was connected over wireless
ADB. It had no Heartchart installation and was intentionally left untouched.

## Shared checks

- Svelte type checking: **0 errors, 0 warnings**.
- Vitest: **669 passed** in 55 files (661 baseline tests plus 8 new regression
  tests for the corrections in this release).
- Playwright browser suite: **62 passed** against the production preview on
  port 4173 (final run; see `docs/final-release-readiness.md`).
- Rust: `cargo check` and **3/3 tests** passed, including new adversarial
  native-URL tests and a native-bridge concurrency-bound test.
- Production builds: web/PWA, Windows NSIS, Android debug APK and Android AAB.
- Live provider probes: **31/32** documented endpoints passed
  (`docs/verification/market-data-verification.json`); the single expected
  failure is the gettex research target, which is not a registered provider.
- Independent provider matrix: **29/29** web checks and **36/36** Windows checks
  passed; the Android matrix passed **20/20**.
- Preview `http://127.0.0.1:4173`: HTTP 200 for the application, service worker,
  manifest, icons, licenses and the download page, with every published artifact
  matching its manifest size and SHA-256.

## macOS, Linux and iOS/iPadOS

The committed workflows define macOS Apple Silicon and Intel DMGs, Linux x64 and
arm64 AppImage and Debian packages, and an Apple Silicon iOS simulator build.
Those workflows have not been run. Apple builds require macOS/Xcode with
appropriate signing and provisioning; Linux requires a WebKitGTK stack. These
platforms remain **unverified**.

The checks above predate the signed channel. For 2.1.4 and later, see
[native update verification and release staging](native-updates.md).
