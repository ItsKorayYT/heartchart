# Heartchart 2.1.1 — Final Release-Readiness Verification

Comprehensive, independent verification of regular Heartchart before Heartchart
Trade development. Heartchart Trade was **not** implemented, no wallet or
execution SDK was added, and no public deployment was performed.

## 1. Starting state and recovery references

| Item | Value |
| --- | --- |
| Repository | `C:/Users/koray/Documents/heartchart` |
| Branch | `master` |
| Reported and actual starting commit | `b5fc776f76e564c81bae8fc613acf29d4bf785fe` ("Fix market search usability, connection reliability, and provider connectivity") |
| Starting tree | clean except the pre-existing untracked `NUL` (never read, moved, modified or committed) |
| Version at start | Heartchart 2.1.0, Heartchart Script 1.1, simulation engine v3 |
| Git binary | `C:/Users/koray/scoop/apps/git/current/cmd/git.exe` |
| Node | portable `%LOCALAPPDATA%/heartchart-tools/node-v22.23.5-win-x64` (npm 10.9.9) |
| Rust / Java / Android | rustc 1.93.1, cargo 1.93.1, JDK 21, Android SDK 36, NDK 28.2.13676358, emulator 37.3.10 |
| Tauri | runtime 2.12.7, CLI 2.12.6, JS API 2.12.5 |

Recoverable references created before any modification (all pre-existing backup
branches and tags were preserved):

| Reference | Commit | Purpose |
| --- | --- | --- |
| branch `backup/release-readiness-start-b5fc776` | `b5fc776` | exact starting tree |
| tag `checkpoint-release-readiness-start-b5fc776` | `b5fc776` | exact starting checkpoint |

Final references are recorded in §16.

## 2. Baseline suite (before changes)

| Check | Result |
| --- | --- |
| `npm run check` (svelte-check) | **0 errors, 0 warnings** |
| `npm test` (Vitest) | **661 passed** in 55 files (6.49 s) |
| `npm run build` (production web) | passed (27.5 s) |
| Playwright browser suite on port 4173 | **62 passed** in 5.6 min |
| `cargo check --locked` | passed (1 min 57 s) |
| `cargo test --locked` | **2 passed** (navigation-origin and market-URL allowlist) |
| `scripts/verify-providers.mjs` live probe | 31/32 documented endpoints (the one failure is the non-provider gettex research target) |

The browser suite uses live external market data for several scenarios; the only
transient issue observed during the whole task was a Hyperliquid HTTP 429 rate
limit in a later run, which the application surfaced correctly as “rate limited,
retrying in 15s”. The clean re-run recorded in §15 passed.

## 3. Repository and documentation reconciliation

The authoritative provider registry is
`src/lib/exchanges/index.ts:28-46` — **17 registered providers**:
`hyperliquid, binance, bybit, okx, coinbase, kraken, kraken-futures, bitget,
gate, mexc, kucoin, kucoin-futures, deribit, cryptocom, bitfinex, twelvedata,
eodhd`. 15 are keyless crypto venues enabled by default; Twelve Data and EODHD
are credential-gated aggregators disabled by default. The count is frozen by
`tests/unit/feature-inventory.test.ts`.

**ECB reconciliation:** ECB is **not** a provider. It briefly existed on
`master` as a EUR daily-reference adapter in commit `6450332` and was rolled
back by `a6f46e0`; no ECB code exists at `b5fc776`. Remaining references are a
historical merge-analysis note in `docs/trading-integration.md`, one opaque
test fixture key in `tests/unit/paper-trading.test.ts`, and the gitignored
`.qa/verified-ecb-coverage.json` audit artifact. The report’s 17-provider count
must not include ECB.

Reconciled feature inventory (code-frozen): 62 built-in indicators,
62 `ta.*` functions (126 total script signatures / 155 editor callables),
23 script examples, 13 chart types, 33 drawing tools (19 original + 14
Advanced Charting additions, including Measured move), simulation engine v3.
Web-edition market count (14,575) and native count (19,529) reconcile exactly as:
10 browser-direct keyless venues contributing 14,575 instruments, plus the five
CORS-restricted keyless venues (Kraken Derivatives 205, MEXC 2,762, KuCoin 973,
KuCoin Futures 724, Bitfinex 290 = 4,954) available only through the native
bridge, plus the two aggregators off by default. The visible web count varies
(≈11.3k–14.8k) during discovery because HIP-3 namespaces load on demand.

Stale documentation was corrected in this release; see §11.

## 4. Baseline findings and corrections

The baseline suites were green, so verification focused on independent static
review, adversarial testing and runtime matrices. Fourteen genuine issues were
confirmed and corrected with regression coverage. No critical or high-severity
data-loss/security/financial defect remained. One High-severity discovery race
was found in the market selector reliability layer and fixed.

| # | Severity | Confirmed behaviour (expected → actual) | Root cause | Correction | Regression evidence |
| --- | --- | --- | --- | --- | --- |
| 1 | High | A provider disabled while its discovery request is in flight then re-enabled should rediscover → it stayed “Updating exchanges…” forever, with Retry disabled, until reload | `ExchangeHub.configure()` aborted the request but never settled `loading`; the aborted run returned without writing state and the next `discover()` short-circuited on `loading` | Hubs now clear the in-flight promise and settle an aborted run only when its controller is still current (`hub.ts`) | `tests/unit/hub.test.ts` “recovers when a provider is disabled and re-enabled while discovery is in flight” |
| 2 | Medium | A cached catalogue whose refresh failed should be shown as stale → the summary said “2 connected” and never “N stale”; rows showed kind badges instead of stale | Severity was classified by error kind before cached state | Cached-but-failing providers are now classified stale with a “Cached (stale)” badge; the summary counts them (`MarketSearch.svelte`) | Browser reliability check (deterministic 503 + seeded cache) asserts stale summary, badge and chip |
| 3 | Medium | Browser-CORS-restricted providers cannot succeed in the web edition → web users were offered Retry/Retry-all for them, and force-retry replaced the honest CORS message with a generic error and restarted the 1 h cooldown | `retryProvider`/`retryFailed` forced discovery and ignored `browserRestricted`; UI marked them retryable | Retry is suppressed for browser-restricted providers in the hub and the selector; verified `Retry all` is absent when only CORS failures exist | `hub.test.ts` “never force-retries a browser-CORS restricted provider”; live web matrix confirms `retryAll: 0` |
| 4 | Medium | MEXC spot has no implemented live stream (its public spot socket requires protobuf decoding and returned `Blocked!` from the probe IP) → the provider-wide live flags could label a static spot chart “Live feed” once a MEXC perpetual feed was connected | Live capability was provider-wide only | Added `ExchangeProvider.liveMarket()`; MEXC returns live only for perpetuals, and the app shows “Snapshot data” for markets without a live channel (also covers Twelve Data/EODHD) | Runtime verified on web (EODHD/Twelve Data off), Windows and Android (MEXC spot = “Snapshot data”, perps = “Live feed”); unit tests assert MEXC per-market coverage |
| 5 | Medium-Low | KuCoin and KuCoin Futures declared `liveBook: true` but their feed’s `subscribeBook()` is a no-op → depth silently never updated while capability claimed live depth | Honest capability drift after the tokenless UTA V2 feed was added | `liveBook: false` (book panel keeps the REST snapshot) and adapter comments corrected | `tests/unit/provider-reliability.test.ts` asserts both capabilities; live matrix shows book snapshot works |
| 6 | Medium-Low | Provider-side search hits bypassed type/venue/favorites filters and survived filter changes; the search effect also leaked timers on close | `mergeSearchResults` appended unfiltered remote rows and the effect only depended on the query | Remote rows are filtered with the same predicate as local rows; venue changes re-run the search; effects are cleaned up on close | Static review + browser search matrix (live remote path requires an aggregator key, so covered by unit/type checks) |
| 7 | Low | The native HTTPS bridge allowed obfuscated path traversal encodings (`%252e%252e`, `%c0%ae`, `..;/`) through its prefix check | Only literal `%2e/%2f/%5c` substrings were rejected | One-layer percent decode, then reject residual escapes, `..`, backslash, NUL and control bytes; decoded prefix match (`lib.rs`) | Rust adversarial URL test (double encoding, `..;`, `%c0%ae`, `%00`, CRLF) plus Windows runtime rejection of 9 adversarial URLs |
| 8 | Low | The native bridge allowed unbounded concurrent 16 MiB GETs from a compromised renderer | No concurrency limit | Global concurrency bound of 8 with a release guard; over-limit requests are refused | Rust test `public_market_bridge_bounds_concurrent_requests` |
| 9 | Low | Renderer and Rust allowlists drifted (empty fragment accepted by JS, 2 KiB cap only in Rust) | Duplicated validation logic | JS mirror now rejects empty fragments and over-length URLs and validates the decoded path identically | `provider-reliability.test.ts` adversarial URL cases |
| 10 | Low | Provider API tokens in query strings (EODHD `api_token`) could appear in user-visible error details and diagnostics | Full URLs interpolated into error messages and provider error body snippets | URL query strings are redacted; key-like parameters are masked in provider bodies; the Rust bridge no longer forwards raw `reqwest` messages that embed the URL | `provider-reliability.test.ts` redaction test |
| 11 | Low | A spot close could spend base units reserved by a resting sell order; the orphaned order later reduced a re-entry | Spot sell fills clamped to holdings, not holdings minus other resting sells | Spot sells clamp to unreserved base and reconcile the spent order to terminal state | `tests/unit/trading-correctness.test.ts` “spot sells never spend base reserved by resting orders” |
| 12 | Low | Non-finite provider observation timestamps were stored as `NaN` and serialised as JSON `null`, disabling the monotonic guard | `observePrice`/`observeMark` validated only price | Invalid times fall back to the simulation clock; tests assert finite persisted times | `trading-correctness.test.ts` “malformed observation timestamps never poison persisted state” |
| 13 | Low (tests) | The short-liquidation regression used a tick that also passed on the pre-fix engine; the drawing inventory guard accepted `>= 32` though 33 tools exist | Non-discriminating assertion / weak guard | Added a tick-1 short-liquidation assertion that fails on nearest-tick rounding; inventory asserts exactly 33 tools | `trading-engine-review.test.ts` (tick 1), `feature-inventory.test.ts` |
| 14 | Low (docs) | Various documentation drift: “four venues”, stale timeframe/quote filters, “no native HTTP permissions”, 10,000-bar raw history, 32 drawing tools, ECB cross-reference, stale test totals/artifact sizes | Docs written at earlier checkpoints | Corrected `README.md`, `docs/exchanges.md`, `docs/native-apps.md`, `docs/chart-transformations.md`, `docs/script-requests.md`, `docs/trading-integration.md`, `docs/global-markets.md`, `docs/final-integration-report.md`, `docs/advanced-charting.md`, `docs/native-verification.md` | Documentation diff; historical reports annotated as historical |

A candidate “favorites consistency” fix (making the selector always target the
Favorites list) was implemented and then reverted: the full browser suite showed
the selector is intentionally used to curate the **active** watchlist through
“Manage watchlist”, while the toolbar star intentionally targets the Favorites
list. The reverted change is not counted as a defect.

Deliberately **not** changed (documented limitations, not defects): transformed
chart approximations (Renko/range/Kagi/P&F are close-derived and do not support
scripting where output would be misplaced); partial live-only trade/footprint
and order-book history; unknown aggressor sides remain unknown; funding debits
larger than free balance are partially unpaid; candle-based execution
precedence; spot long-only; limit fills are optimistic versus queue position;
four-pane mobile density; PNG export excludes analytics canvas layers; HIP-3
history is short and HIP-3 instruments are derivatives of the referenced asset;
browser suite depends on external public data.

## 5. Provider-by-provider verification matrix

Authoritative providers: 17. “Web” = browser edition (CORS applies);
“Win/And” = native edition through the scoped native HTTPS bridge where needed.
All runtime checks used real public endpoints.

| Provider | Engine | Discovery | Historical candles | Live candles | Recent trades | Order book | Funding / OI | Identity / symbol | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Hyperliquid | web + Windows | PASS | PASS | PASS (WS) | PASS (live WS; REST not published — declared) | PASS (live snapshot) | funding + OI PASS | PASS | HIP-3 dynamic discovery verified (main perps 235, HIP-3 namespaces xyz 125/para 33/io 19/mkts 1) |
| Binance | web + Windows | PASS | PASS | PASS spot+perp | PASS | PASS | funding + OI + histories PASS | PASS | spot via data-api; perps via fapi; 6h timeframe |
| Bybit | web + Windows | PASS | PASS | PASS spot+perp | PASS | PASS (sequence-validated) | funding + OI PASS | PASS | |
| OKX | web + Windows | PASS | PASS | PASS spot+perp | PASS | PASS (sequence-validated) | funding + OI PASS | PASS | candles over business socket |
| Coinbase | web + Windows | PASS | PASS | PASS | PASS | PASS (REST + live snapshots) | not published (hidden correctly) | PASS | Exchange feed |
| Kraken | web + Windows | PASS | PASS | PASS | PASS | PASS | not published (hidden correctly) | PASS | |
| Kraken Derivatives | Windows (+Android) | PASS via bridge | PASS via bridge | PASS (WS) | PASS (live WS) | PASS | funding PASS; OI current only (documented) | PASS | browser CORS — reported cleanly in web |
| Bitget | web + Windows | PASS | PASS | PASS | PASS | PASS | funding PASS; OI history not published | PASS | |
| Gate | web + Windows | PASS | PASS | PASS | PASS | PASS | funding + OI PASS | PASS | |
| MEXC | Windows + Android | PASS via bridge | PASS via bridge | perps PASS live; spot snapshot-only (documented) | perps PASS live; spot REST snapshot | snapshot (live depth spot not implemented; perp live) | funding PASS; OI current only | PASS | MEXC spot WS returned `Blocked!` from the probe IP; spot WS requires protobuf decoding and is intentionally not implemented; app labels spot “Snapshot data” |
| KuCoin | Windows + Android | PASS via bridge | PASS via bridge | PASS (tokenless UTA V2 WS) | PASS (live) | REST snapshot (live depth not implemented; `liveBook:false`) | not published | PASS | |
| KuCoin Futures | Windows + Android | PASS via bridge | PASS via bridge | PASS (tokenless UTA V2 WS) | PASS (live) | REST snapshot (`liveBook:false`) | funding PASS; OI current only | PASS | inverse contracts normalised |
| Deribit | web + Windows | PASS | PASS (browser: WS JSON-RPC fallback; native: bridge) | PASS | PASS | PASS | funding PASS; OI current only | PASS | |
| Crypto.com | web + Windows | PASS | PASS | PASS | PASS | PASS | funding PASS; OI current only | PASS | |
| Bitfinex | Windows + Android | PASS via bridge | PASS via bridge | PASS (WS) | PASS (live WS aggressor) | PASS | funding + OI history PASS | PASS | browser CORS reported cleanly |
| Twelve Data | web (off by default) | catalogue probe PASS | key required | not live (delayed) | — | — | — | PASS | Disabled by default; “Needs key” state verified; real-time access plan/licence dependent |
| EODHD | web (off by default) | deliberately inert (no catalogue/search/resolve) | key required, demo EOD reachable | not live | — | — | — | PASS | Disabled by default; browser-blocked; adapter retained for a future proxied configuration — documented limitation |

Web-edition matrix (final run): **29/29** checks passed across 16 venue/type
combinations; status bar showed 10 connected, 5 unavailable (the CORS-restricted
venues), and Retry-all was correctly absent. Native Windows matrix: **36/36**
checks with all 15 keyless venues live and the five restricted venues proven to
use the native bridge (their hosts never appeared as WebView requests). Native
Android matrix: **20/20** checks including KuCoin/Kraken Derivatives/Bitfinex
through the bridge.

## 6. Market search and reliability verification

Independent checks against the final build:

* Selector opens with immediate results (≈150–380 ms to first rendered result on
  desktop; ≈720–950 ms on the Android emulator), and results remain visible while
  slow providers are still loading.
* Search by ticker, name and exchange works; type and exchange filters change the
  result scope; asset-class and advanced provider/country/currency/latency
  filters are present.
* Favorites and recently viewed markets work and persist; the Favorites target is
  consistent between the toolbar and selector.
* Provider status summary, collapsible issue panel, individual Retry and Retry-all
  are present; Retry-all is absent when only permanent browser-CORS failures
  remain; unavailable providers never block working providers.
* Cached catalogues hydrate with an explicit stale chip/dot and “Cached (stale)”
  badge; a cached-but-failing provider is counted as stale, never connected.
* Deterministic browser tests cover Retry-After/429, individual retry recovery,
  cached catalog refresh failure, stale badge, immediate results, and zero
  horizontal overflow at 1440/390/360 px. Unit tests cover request dedupe,
  backoff, cooldown, hub failure isolation and online recovery.
* Known limitation: cooldown timestamps are in-memory, so reloading during a
  429 cooldown may re-attempt after the app opens; row-level cached *price*
  timestamps are not individually marked (catalogue-level staleness is marked).
  Remote provider search requires a configured aggregator key.

## 7. Native HTTP bridge security

Implementation: `src-tauri/src/lib.rs` (`validate_public_market_url`,
`fetch_public_market_data`), mirrored pre-check in `src/lib/platform.ts`, scoped
capability in `src-tauri/capabilities/main.json`. The command is a read-only
GET-only HTTPS fetch limited to eight public market-data hosts and their path
prefixes; no generic HTTP plugin is installed.

| Check | Result |
| --- | --- |
| Exact hostname matching | PASS — parser-normalised host compared by equality; subdomain/suffix/trailing-dot/IDN tricks rejected |
| Path restrictions | PASS — one-layer percent decode; residual `%`, `..`, backslash, NUL and control bytes rejected; prefix match on decoded path |
| GET-only | PASS — method hard-coded, fixed Accept header, no body/header injection |
| HTTPS-only | PASS — `http:`, `file:`, `data:`, `javascript:` rejected |
| No credentials/ports/fragments | PASS |
| Redirects | PASS — redirect policy disabled; every 3xx is returned to the app, never followed |
| Private/local destinations | PASS — exact public host allowlist; loopback/private/IP forms cannot match |
| Proxy behaviour | PASS — no general proxy; only status, Retry-After and body are returned |
| Timeouts/size limits | PASS — 10 s connect, 1–30 s clamp, 16 MiB streamed cap, 2 KiB URL cap |
| Concurrency/resource limits | PASS — global cap of 8 in-flight requests (added this release) |
| TLS/certificates | PASS — rustls verification; on Android the system CA store is loaded from the Conscrypt/system directories and used as the trust anchor set; no invalid-cert bypass exists |
| Invocation restriction | PASS — local main window only, local-only capability, remote navigation blocked, IPC invoke key; no remote-content path |
| Script reachability | PASS — HCS is compiled to an internal instruction set and interpreted in a worker; no eval/importScripts/fetch/invoke path from scripts |
| Adversarial tests | PASS — Rust unit test covers double-encoded traversal, `..;`, `%c0%ae`, `%00`, CRLF, IPv6/loopback, credentials, ports, fragments, over-length; Windows runtime rejected 9 adversarial URLs and Android rejected 4 |

Residual hardening notes (non-blocking): native `freezePrototype` is not enabled
and the isolation pattern is not used; Android debug builds enable WebView
debugging by definition; EODHD tokens remain a query parameter by provider
design but are now redacted from diagnostics.

## 8. Heartchart Script 1.1 and sandbox

Verified against code and the existing suites (lexer/parser, semantic checks,
type system, scalar/series values, history, missing values, inputs, user
functions, all 62 standard-library functions, all 23 examples, incremental TA,
provisional rollback, persistent variables, typed arrays, script drawings,
historical inspector, diagnostics, autocomplete, import/export, versioning,
alerts, strategies, multiple instances, multi-timeframe/multi-instrument
requests, request cancellation/dedup, replay isolation and resource budgets).

* Standard library: 62 `ta.*` functions implemented (31 baseline + 31 in 1.1);
  23 examples; 23 signature assertions in the inventory test.
* Multi-timeframe/multi-instrument: requests compile to literal
  market/timeframe roots, load completed requested candles through a shared
  ref-counted loader, and align at publication time; higher-timeframe values
  appear only after the requested candle closes; lower-timeframe requests take
  the last observation at or before the evaluation boundary. Replay clips input
  rows, the provisional tail is not evaluated, and backtests pass per-bar
  evaluation times, so no future data leaks (covered by
  `script-requests.test.ts`, `replay-integration.test.ts`, `script.spec.ts`).
* Sandbox: scripts are never JavaScript-evaluated; the interpreter only exposes
  fixed registry effects. A hostile-source browser test (`fetch(...)`,
  `localStorage`) is rejected with source positions. Scripts cannot reach
  browser globals, network APIs, application storage, Tauri commands, the
  filesystem, the clipboard, other instances or arbitrary app operations.
* Resource limits: 32 KiB source, 4,096 tokens, depth 48, 400 AST nodes,
  800 instructions, 50,000 bars, 35M work units, 6M sample slots, 8 s runtime,
  9.5 s worker timeout, 8 requests/script, 16 datasets/pane, 6,000 rows/dataset,
  256-element arrays, 64 drawings, inspector caps.
* Known limitations: resource accounting excludes some internal TA temporaries
  (a hostile script can starve its own worker, not escape); one slow script can
  fail its pane’s batch; requested-data load failures are silent and appear as
  missing values; record-valued `request.security` expressions are rejected at
  compile time (verified); persistent arrays log as `na` in the inspector.

## 9. Simulation engine v3 financial correctness

The engine was not rewritten. The eleven documented defects (C-1, H-1, H-2,
M-1…M-5, L-1…L-3) were independently re-verified:

* Independent numerical recomputation: **38/38** scenarios matched hand-derived
  expectations (long/short round trips, spot, isolated margin, leverage, market/
  limit/stop/TP/SL, reduce-only, post-only, TIF, partial closes, reversals,
  collateral, fees, slippage, liquidation/bankruptcy, funding incl. unpaid cap,
  insurance ledger, duplicate observations, malformed input, backtester and
  walk-forward accounting).
* Mutation audit: 14 reverted-fix engine copies; 12 were killed by the regression
  suite, and the two survivors are redundant secondary defences whose primary
  layer still enforces the invariant. A non-discriminating short-liquidation
  assertion was replaced with a tick-1 assertion that fails on the pre-fix
  rounding.
* Invariants: `available ≥ 0`, `balance ≥ 0`, position margin ≤ balance, no
  unbacked exposure, protective orders never open positions, limit fills inside
  the limit, no duplicate fills on repeated observations, liquidation precedence,
  funding never overdraws, execution always uses raw (never transformed) prices,
  and no future-data leakage (300-step randomized sweep plus spot sweep).
* Two low-severity residual defects were found and fixed (§4 #11, #12).
* Legacy v1/v2 results are labelled legacy and never rewritten; engine version
  remains v3 because the two corrections do not change the documented historical
  semantics (one clamps an invalid spot reservation spend; the other normalises
  malformed timestamps). Existing saved results remain readable and are not
  rewritten.

## 10. Strategy research, persistence and analytics

* Visual and scripted strategies, long/short/bidirectional entries and exits,
  reversal policy, next-open execution, deterministic results, performance
  statistics, equity curves, drawdown, fees, funding availability, grid and
  seeded-random search, cancellation, sensitivity heatmaps, rolling and
  expanding walk-forward, saved provenance and reruns are covered by the unit
  and browser suites and re-verified with deterministic fixtures. Training and
  test windows are disjoint; walk-forward chains capital across windows and
  does not execute before the test boundary.
* Advanced analytics verified through unit fixtures and browser scenarios:
  visible-range, fixed-range, session, anchored and trade-level volume profiles;
  developing POC/VA; footprint; CVD/delta/aggressor analytics; depth curves and
  live order-book heatmap; funding/open-interest analytics; screener. Partial
  live-only coverage is labelled; footprint cells and historical books are never
  fabricated; replay calculations cannot consume future observations.
* Persistence verified for workspaces, panes, watchlists, favorites, recent
  markets, drawings, indicators, chart settings, comparisons, volume profiles,
  scripts/versions/inputs, alerts, paper accounts, replay sessions, journal,
  saved strategies, backtest/optimization/walk-forward results. A full backup
  exported from the web edition was imported into the native Windows app and the
  restored workspace/watchlist/options matched the backup exactly; browser tests
  cover malformed/partial backups, legacy migration and replacement
  confirmation. Isolated test profiles were used; no real user data was touched.

## 11. Documentation corrections

`README.md` (provider scope), `docs/exchanges.md` (four-venue framing kept for the
original venues, current registry referenced; corrected timeframes and stable
quote filters), `docs/native-apps.md` (scoped native HTTPS bridge documented;
removed the obsolete “no native HTTP” statement), `docs/chart-transformations.md`
(50,000-bar raw history, 10,000 transformed window), `docs/script-requests.md`
(record requests rejected at compile time), `docs/trading-integration.md` (ECB
note corrected as rolled-back history), `docs/global-markets.md` (merged status,
5 browser-restricted venues, historical verification snapshot note),
`docs/final-integration-report.md` (historical note, 33 drawing tools),
`docs/advanced-charting.md` (Measured move listed), `docs/native-verification.md`
(rewritten with 2.1.1 evidence), `docs/verification/market-data-verification.json`
(regenerated live probe report on the final build). The pre-existing mojibake in
a few old documentation lines was left untouched to avoid unrelated churn.

## 12. Performance and resource measurements

Unit benchmark suite on the final build (engineering measurements):

| Workload | Result |
| --- | --- |
| Heikin Ashi 5k / 20k bars | 11.8 / 23.9 ms |
| Renko 5k / 20k | 8.9 / 33.9 ms |
| Range bars 5k / 20k | 3.9 / 8.1 ms |
| Kagi 5k / 20k | 4.6 / 7.5 ms |
| Point & Figure 5k / 20k | 6.2 / 32.1 ms |
| Visible-range profile 1,500×36 | 2.0 ms |
| Session profiles 20k hourly (833 sessions) | 55.5 ms |
| Trade-level profile 20k×40 | 11.7 ms |
| Footprint 20k trades | 35.6 ms |
| Comparison normalisation 5k | 4.1 ms |
| Book heatmap 240×80 | 25.6 ms |
| Backtest 20k bars EMA crossover | 192 ms |
| Backtest 50k bars four-condition | 2,347.9 ms |
| Indicator cache 50k (4 series) / cached re-resolve | 55.0 / 0.1 ms |
| EMA(200) 5k / 20k | 0.5 / 3.2 ms |

Browser (`charting-performance.spec.ts`): four-chart workspace ready **1.1–1.6 s**,
chart-type switch **0.25–0.99 s** and mobile chart-type switch **0.14–0.52 s** across
runs (higher values are load-sensitive; the final run shared the machine with the
Android emulator); used JS heap after four charts **17–20 MiB**. Native Windows: process start to
DevTools-ready **2.10 s**, reload to visible chart **2.26 s**, idle combined
working set **423.3 MiB** (28.6 MiB Heartchart + six WebView2 processes).
Android emulator: cold `am start` **4.5 s** on first install, warm
**1.5–2.2 s**, idle PSS **162–169 MB**.

Resource bounds re-checked: bounded trade tape (20k observations / 40k dedupe ids),
bounded depth heatmap (10–1,000 snapshots), bounded footprint bars, capped
candle pages, 30 s idle WebSocket close, reference-counted shared subscriptions,
no duplicate request storms, and no page errors during repeated market/workspace
switching (the browser suite switches markets, four-pane workspaces and chart
types repeatedly).

## 13. Package, version and artifact verification

Version 2.1.1 is synchronized across `package.json`, `package-lock.json`,
`src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and the Android version properties
(versionName 2.1.1, versionCode 2001001). The Android app package remains
`app.heartchart.terminal`, the Windows/Android application origin remains
`https://tauri.localhost`, and the updater remains disabled (no signed channel).

| Artifact (in `release-artifacts/downloads/packages/`) | Bytes | SHA-256 | Signing |
| --- | ---: | --- | --- |
| `Heartchart_2.1.1_x64-setup.exe` | 4,539,238 | `04f0ac9e6dcfe491335ea105690b182a365f934a04e4bc17330e264e7db9593b` | Unsigned |
| `Heartchart_2.1.1_x64_standalone.exe` | 17,074,176 | `51c5426b9c2be7f447ede79dbaccd1171da9e56ec1804dd65d6e2a5139f93411` | Unsigned |
| `Heartchart_2.1.1_android_arm64-x64_debug.apk` | 102,736,701 | `d40aec04ffced8a95e39b344cb55163344d94b0f115937a2093dc67b75694a34` | Android Debug |
| `Heartchart_2.1.1_android_arm64-x64_release.aab` | 12,252,888 | `57f0e1e37f2b7da8a32cf6a79129daae4a8ed3548c1dbcdc9dffb4162ad885f9` | Unsigned (upload key required) |

`release-artifacts/downloads/manifest.json` and `SHA256SUMS.txt` were generated
from these files, staged into `dist/downloads/`, and served over the preview; the
PWA verification recomputed each published SHA-256 and byte count over HTTP and
matched. The previous 2.1.0 artifacts remain in the ignored artifacts directory
for rollback but are not referenced by the current manifest.

macOS, Linux and iOS/iPadOS remain honestly **unverified**: their workflows are
manual and need native runners/signing. No certificates were purchased and
nothing was published.

## 14. Web/PWA verification

Production preview on `http://127.0.0.1:4173` (kept running):

* application loads, title/manifest/theme correct, HTTP 200;
* service worker registers, controls the page and caches the versioned shell
  (64 precached entries); exactly one `heartchart-shell-*` cache exists and it
  matches the current `sw.js` hash;
* manifest has id/name/short_name/start_url/scope/standalone display and three
  icons, all served with HTTP 200;
* offline reload serves the application shell and the feed label is “Offline”,
  never a false live claim; going online recovers to “Live feed”;
* mobile 390×844 layout has no horizontal overflow;
* download page returns HTTP 200 and its manifest version is 2.1.1; every
  published artifact matches its manifest byte count and SHA-256;
* Nginx deployment documentation remains in `deploy/` (reviewed; no public
  deployment performed).

## 15. Final full verification

| Check | Final result |
| --- | --- |
| Svelte type check | **0 errors, 0 warnings** |
| Vitest | **669 passed** in 55 files |
| Playwright | **62 passed** in 56 scenarios across 24 spec files (final clean run; no retries) |
| Production web build | passed |
| Rust `cargo check` / `cargo test` | passed / **3 passed** |
| Windows NSIS package | built from the verified commit (4,539,238 B) |
| Android debug APK / AAB | built from the verified commit (102,736,701 / 12,252,888 B) |
| Windows native runtime matrix | **36/36** checks, 0 page errors |
| Android native runtime matrix | **20/20** checks, 0 page errors; device checks passed except automated IME injection |
| Live provider probes | **31/32** documented endpoints (1 expected research-target failure) |
| Web provider matrix | **29/29** |
| PWA/download verification | **8/8** |
| Preview HTTP 200 | application, `sw.js`, manifest, icons, licenses, downloads and all artifacts |

## 16. Checkpoint and final references

| Reference | Purpose |
| --- | --- |
| `b5fc776` | verified starting commit |
| `backup/release-readiness-start-b5fc776` | starting backup branch |
| tag `checkpoint-release-readiness-start-b5fc776` | starting tag |
| source commit `913ace2b4295900c147a6f7016f29e74c40aacf1` | verified 2.1.1 source tree (the commit containing this report and all fixes) |
| branch `backup/release-readiness-final-2.1.1` | recoverable final backup branch |
| tag `release-2.1.1-verified` | verification checkpoint (documentation commit on top of `913ace2`) |

The tracked tree is clean apart from the pre-existing untracked `NUL`. Obsolete
verification processes were stopped (Android emulator, test installations,
one-shot scripts); the canonical production preview remains on port 4173.

## 17. Remaining limitations and public-distribution blockers

**Non-blocking development limitations (documented):** the limitations listed in
§4 and §9 (approximate transformed charts, partial live-only trade/book history,
unknown aggressor sides, unpaid funding remainder, candle-based execution
precedence, spot long-only, optimistic limit fills, dense four-pane mobile,
PNG export excluding canvas analytics), in-memory rate-limit cooldowns, silent
requested-data load failures in scripts, single-worker batch coupling, and the
browser suite’s dependence on external public data.

One non-reproducible page error (`Cannot read properties of undefined (reading 'timestamp')`) was observed in a single Android run over a test profile accumulated across many repeated automated runs; a clean-data rerun of the same build was 20/20 with zero page errors. No deterministic application path to it was found; it is recorded as a test-state artifact to watch, not a confirmed defect.

**Verification items to finish manually before public distribution:**

* Windows: interactive installer pages, Start-menu shortcut launch (silent
  default-path install did not create shortcuts/registry in this automation
  environment), and completing a native Save-dialog export sample;
* Windows: external HTTPS link opening was code-reviewed and non-HTTPS URLs are
  rejected, but the OS browser hand-off was not re-exercised after OS-level input
  automation was stopped at the user’s request;
* Android: software-keyboard IME entry into market search (in-app text input is
  covered by the browser suite; automated `adb input text` was unreliable);
* Physical Android device was available but intentionally left untouched.

**Public-distribution blockers:**

* Windows installer/executable and the Android AAB are **unsigned**; the APK is
  **debug-signed** and not a production-signed package;
* no signed desktop update channel/endpoint/public key exists (updates remain
  disabled);
* a Google Play upload key and store review are required for the AAB;
* macOS/Linux/iOS builds and signing/notarization remain unverified;
* public distribution additionally requires the licensing/compliance decisions
  that were explicitly out of scope for this task.

## 18. Heartchart Trade architectural readiness (read-only)

The regular edition contains **no wallet, signing or order-execution SDK
dependency** and no code that submits real orders; the package/Cargo manifests,
Rust command surface and capability files were checked. Reusable infrastructure
for Trade: chart rendering/transformations, indicators, 62-function scripting
engine and sandbox, backtester/optimizer/walk-forward, paper trading engine,
persistence/backup schema, provider registry/identity layer, and the scoped
native transport pattern.

Concrete integration risks and existing seams:

1. **Identity separation.** A single `package.json`, a single Tauri bundle
   identifier (`app.heartchart.terminal`), and one PWA manifest currently define
   the edition. Trade needs its own bundle identifier and PWA identity so native
   origins and storage profiles differ; otherwise localStorage
   (`heartchart.v1.*`) and backup data collide between editions.
2. **Storage/backup schema.** `src/lib/backup.ts` and the `heartchart.v1.*` keys
   are edition-neutral today. Trade should version/namespace its keys and keep a
   separate backup contract (or explicit cross-edition import) so paper/replay/
   testnet/real execution records cannot be confused.
3. **Execution provider architecture.** The market-data `ExchangeProvider`
   interface (`src/lib/exchanges/types.ts`) must stay read-only. Trade should add
   a *separate* execution provider interface and feature module rather than
   extending market-data providers with order methods.
4. **Permissions.** Native capabilities are local-window-scoped and contain only
   clipboard/notification/dialog/fs-export/market-data permissions. Wallet and
   execution permissions must be separate capability files and commands, scoped
   per edition build; never reuse or widen the market-data bridge.
5. **Mode isolation.** The existing separation of `live` paper accounts and
   `replay` accounts, plus the simulation engine as the only fill source, is a
   strong base. Trade must keep paper, replay, testnet and real execution in
   distinct modules/accounts with explicit environment labels and separate
   credentials; no real-money path may be reachable from the regular Heartchart
   build.
6. **Release/separation.** Release workflows, updater keys/endpoints and signing
   identities are currently single-edition and must be split; the regular build
   must fail closed if Trade modules are accidentally included (build-time
   edition flags plus tests).

## 19. Verdict

**READY FOR HEARTCHART TRADE DEVELOPMENT.**

The regular Heartchart baseline is verified, the baseline suite remains green
with additional regression coverage, no critical or high-severity application
defect remains after correction, and the remaining findings are documented,
non-blocking limitations plus public-distribution work (signing, store
accounts/upload keys, macOS/Linux/iOS builds, and a few manual native dialog/IME
checks).

This verdict covers readiness for further development only. It is **not**
approval for unrestricted public distribution, production-signed releases or
real-money trading; those require the signing/store/compliance items in §17 and
the separate Heartchart Trade design and review.
