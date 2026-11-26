# Global Markets — Integration Notes

> Historical integration record. Provider availability and permissions have since changed. See [the current policy](market-data-policy.md) and [provider audit](provider-audit.md).

This document is for whoever merges `feature/global-markets` back into `master`
(Sol or an integration agent). It lists the exact base, checkpoints, changed
interfaces, persistence impact, overlap with the parallel advanced-indicators work
and the recommended merge order.

## 1. Base and branch

| | |
| --- | --- |
| Repository | `C:/Users/koray/Documents/heartchart` (canonical checkout, untouched by this work) |
| Worktree | `C:/Users/koray/Documents/heartchart-global` |
| Branch | `feature/global-markets` |
| Starting commit | `e8c53cb46008eb276e1a03e4fd3bc634920e26f8` (`Recover chart discovery after a venue outage`, same as the stable checkpoint) |
| Master state at start | `e8c53cb` — Sol's indicator work was in progress in the canonical checkout |
| Master state during/after this work | `667251b` *Integrate and verify the advanced indicator library* (`806ed35`, `fe2d680`, `667251b` landed while this worktree was isolated). Inspected read-only; **master was never modified or merged by this branch.** |
| Code checkpoint | `c7aa638` — *Add global market-data platform, HIP-3 and 13 new providers* (all `src/`, tests, fixtures, Playwright port isolation) |
| Documentation/verification commits | `775850b` and the follow-up commit that updates this document with the final master-conflict analysis |
| Preview port | 4174 (isolated; 4173 belongs to the canonical checkout) |
| Final commit | `git log --oneline feature/global-markets` — no merge into master was performed |

The worktree was created with
`git worktree add -b feature/global-markets C:/Users/koray/Documents/heartchart-global e8c53cb`
without modifying, stashing, committing or discarding anything in the canonical
checkout.

## 2. Feature checkpoints (commit groups)

The branch is intentionally small and linear: two commits on top of the stable
checkpoint, plus the provider-research/verification artefacts in the second.

1. `c7aa638` — **generalized market model + all providers**. Includes:
   - asset-class/provider metadata, session calendars, session-anchored timeframes
   - Hyperliquid HIP-3 namespaces
   - Coinbase, Kraken spot, Kraken Derivatives, Bitget, Gate, MEXC, KuCoin,
     KuCoin Futures, Deribit, Crypto.com, Bitfinex adapters
   - Twelve Data (browser-verified, key-required prices) and EODHD
     (fixture-tested, proxy-required) adapters
   - asset-class/exchange/country/currency/latency filters, provider-side
     debounced search, pagination, credential forms, data-quality panel
   - session status badges, live/delayed/eod labelling, HIP-3 manifest in settings
   - 141 unit tests, provider fixtures, Playwright port isolation
2. The documentation/verification commit on top adds:
   - `docs/global-markets.md`, this integration document, `docs/research/`,
     `docs/verification/market-data-verification.json`, `docs/screenshots/`
   - `scripts/verify-providers.mjs`, `scripts/screenshots.mjs`
   - the final clean worktree and build/test evidence

The exact hashes are in the branch history; each is a normal commit on
`feature/global-markets` and none of them touch `master`.

## 3. Changed shared interfaces

### 3.1 `src/lib/exchanges/types.ts` (additive, backward compatible)

- `ExchangeId`: 4 → 17 provider ids. Original four values unchanged.
  New: `coinbase`, `kraken`, `kraken-futures`, `bitget`, `gate`, `mexc`,
  `kucoin`, `kucoin-futures`, `deribit`, `cryptocom`, `bitfinex`,
  `twelvedata`, `eodhd`.
- `MarketType`: `'spot' | 'perp'` → adds `'futures' | 'stock' | 'etf' | 'index' |
  'forex' | 'commodity'`. Existing keys still parse identically.
- New metadata types: `AssetClass`, `DataLatency`, `VolumeSemantics`,
  `AdjustmentMode`, `MarketPhase`, `CredentialMode`, `CredentialField`,
  `ProviderCredentials`, `InstrumentFeatures`, `ProviderSearchResult`.
- `Instrument`: ~20 **optional** fields added (`assetClass`, `instrumentType`,
  `listingExchange`, `executionVenue`, `mic`, `country`, `currency`,
  `quoteCurrency`, `timezone`, `sessionId`, `latency`, `volumeSemantics`,
  `adjustment`, `isin`, `contractMultiplier`, `expiration`, `contractMonth`,
  `settlementPrice`, `continuous`, `rollNote`, `underlying`, `linkedAssetClass`,
  `derivative`, `docs`, `features`, `streamSymbol`). No existing field changed or
  removed, so persisted instruments from the old build hydrate unchanged.
- `Capabilities`: new optional fields (`fundingHistory`, `interestHistory`,
  `assetClasses`, `exchangeCoverage`, `countries`, `latency`, `browserAccess`,
  `credentials`, `credentialFields`, `delayed`, `notes`, `search`).
- `MarketStats`: optional `phase` added.
- `ExchangeProvider`: optional `configure`, `search`, `resolve`, `supports`
  methods added. `discover`, `stats`, `candles`, `trades`, `book`, `createFeed`
  signatures unchanged.
- Helpers: `assetClassOf`, `defaultAssetClassFor`, `hasLiveChannels`;
  `supportsFunding` / `supportsOpenInterest` now also honour per-instrument
  `features` (default behaviour unchanged).

### 3.2 `src/lib/exchanges/identity.ts`

- `exchangeMeta` remains the single provider catalogue; it now has an entry for
  every provider with the *same required fields* (`label`, `short`, `docs`,
  `color`) plus optional `kind`, `latency`, `assetClasses`, `keyRequired`,
  `optIn`, `browser`.
- Market-key parsing is now provider/type-agnostic while still validating against
  the known provider and type sets. Legacy keys (`hyperliquid:perp:BTC`,
  `binance:spot:BTCUSDT`, …) are unchanged. Symbols may contain `:`
  (e.g. `hyperliquid:perp:xyz:TSLA`).
- New helpers: `marketTypeLabel`, `assetClassLabel`, `assetClassOrder`,
  `cryptoProviders`, `defaultLatency`. Existing helpers unchanged.

### 3.3 `src/lib/exchanges/hub.ts`

- `discoverEnabled()` now limits concurrency to 4 providers (needed with 15+
  enabled feeds).
- A feed is only created when the provider declares at least one live channel, so
  end-of-day aggregators never open sockets.
- New: `registerInstrument()` / on-demand instrument `extras`, so provider-search
  results and restored workspaces can chart instruments that were never part of
  discovery; `ensureMarket()` falls back to `provider.resolve()`.
- New: `configureCredentials()`, `latencyFor()`, `assetClassesEnabled()`.
- `supportsAnalytics()` consults the new capability flags but keeps the old
  method-presence behaviour for legacy providers.
- `hydrate()`/`rebuildIndex()` include `extras`; persisted instrument validation is
  unchanged.

### 3.4 `src/lib/exchanges/index.ts`

- Registry extended to 17 providers. `defaultEnabled`: all keyless crypto
  providers `true`; `twelvedata`/`eodhd` `false` (credentials/blocked).
- New `providerGroups` for settings grouping. `providers` / `providerList`
  exports kept (existing importers unaffected).

### 3.5 New modules (no existing behaviour replaced)

| Module | Purpose |
| --- | --- |
| `src/lib/sessions.ts` | IANA-tz sessions, weekdays, holidays (US/DE/UK/JP tables + rule-based US generator), DST-safe local↔epoch conversion, session anchors, market phase |
| `src/lib/global-search.ts` | pure filters/facets/latency helpers/session hints/provider-result merge |
| `src/lib/provider-settings.ts` | local credential store, provider search cache (30 s), credential application |
| `src/lib/exchanges/linked-assets.ts` | conservative classification of HIP-3 underlyings (never changes asset class) |
| `src/lib/exchanges/common.ts` | additive `StaticFeed` for REST-only providers; interval helpers untouched |
| `src/lib/timeframes.ts` | additive session-anchored aggregation (`aggregateAnchoredCandles`, `aggregateForInstrument`, `anchoredBucketStart`, `AnchorResolver`); `aggregateCandles` untouched |
| `src/lib/storage.ts` | backups strip `providerCredentials`; restore preserves locally configured credentials |

### 3.6 Providers

- New files: `coinbase.ts`, `kraken.ts`, `kraken-futures.ts`, `bitget.ts`,
  `gate.ts`, `mexc.ts`, `kucoin.ts`, `kucoin-futures.ts`, `deribit.ts`,
  `cryptocom.ts`, `bitfinex.ts`, `twelvedata.ts`, `eodhd.ts`.
- `hyperliquid.ts` extended additively for HIP-3 (new `hip3Dexes` field,
  namespaced instruments, per-namespace stats, `perpCategories` classification).
  Main-DEX and spot behaviour is unchanged.
- `binance.ts`, `bybit.ts`, `okx.ts`, `book.ts`, `http.ts` untouched.

### 3.7 UI

- `src/App.svelte`: imports the status badge + credential bootstrap, adds a
  market-status badge to the summary and status bar, a latency label
  (`Live`/`Delayed`/`End of day`/`Historical`), passes `hub` to the market-search
  and settings dialogs, applies stored provider credentials on mount.
- `src/ui/MarketSearch.svelte`: rewritten internally (asset-class tabs, provider/
  country/currency/latency filters, latency and session labels, provider-side
  debounced search, pagination). Props are compatible; `hub` is a new optional
  prop.
- `src/ui/AppSettings.svelte`: the existing **Exchanges** settings group keeps
  its nav label (so existing flows/tests still find it) but is now a
  comprehensive market-data section: grouped provider cards (crypto exchanges vs
  traditional aggregators), latency/coverage/asset-class metadata, credential
  forms with save/remove/test, required-key notes, and the discovered Hyperliquid
  HIP-3 namespace manifest. The previous summary group was renamed **Data
  quality** and adds latency counts, a per-provider state table and a
  calendar-coverage note. All existing props kept; new optional `hub` prop.
- `src/ui/MarketStatusBadge.svelte`: new component.

### 3.8 Build/test configuration

- `playwright.config.ts`: preview port/base URL are now env-driven
  (`PW_PORT`/`PW_HOST`/`PW_BASE_URL`), defaulting to the original 4173 so nothing
  changes for the canonical checkout. The isolated worktree runs with `PW_PORT=4174`.
- `tests/browser/chart.spec.ts`: one hardcoded `http://127.0.0.1:4173` became a
  relative `goto('/')` so tests can never hit Sol's preview.
- `tests/browser/exchanges.spec.ts`: the settings-screen assertion
  `.exchange-card` count 4 → 17. This is an intentional product change (the
  Market data section now lists every integrated provider) and the test still
  exercises the same behaviour (disable Binance → filter disabled; re-enable →
  persisted; default exchange → persisted; reconnect).
- No changes to `package.json`, `package-lock.json`, `vite.config.ts`,
  `vitest.config.ts` or the service worker.

## 4. Persistence schema changes

- **Market keys**: new providers/types introduce new key shapes but never change
  existing ones. `migrateMarketKey` still maps legacy bare Hyperliquid symbols to
  `hyperliquid:perp:<SYMBOL>`; `parseMarketKey` accepts every new prefix.
- **Desk/watchlists/drawings/alerts/synthetics**: stored as market keys; unknown
  keys were already tolerated, and new keys validate. Drawings continue to be
  scoped by market key, so per-listing drawings do not leak between venues.
- **`options.enabled`** gains 13 keys. `parseOptions` merges `defaultEnabled`, so
  an upgrade from the old 4-exchange build enables the new keyless crypto
  providers by default. Twelve Data/EODHD stay disabled. If a deployment wants
  the old conservative default, set `defaultEnabled` entries in
  `src/lib/exchanges/index.ts` to `false` — no stored data migration required.
- **`providerCredentials`** (new localStorage key under `heartchart.v1.`): browser
  credentials. Backups exclude it and restore preserves existing local values.
- **IndexedDB candle cache** (`heartchart-market-history/history`): one
  `{bars, savedAt}` record per `<marketKey>/<interval>`. Format unchanged; legacy
  bare-Hyperliquid keys are still adopted. New instruments simply start empty.
- **Backup format** remains `heartchart/1` and is forward/backward compatible
  except that credentials are never exported.

## 5. Indicator compatibility

- `src/lib/technical-studies.ts`, `src/lib/studies.ts`, `src/lib/calculations.ts`
  and indicator UI are **untouched** — Sol's in-progress work can be merged
  without textual conflicts in those files.
- Indicators consume only `Candle[]` from the existing chart pipeline;
  `chart-data.ts` signatures did not change.
- New asset classes can lack volume. Rather than changing `Candle` (a breaking
  type change), instruments carry `volumeSemantics` and
  `features.volume = false`; providers set missing volume to 0 only together with
  that explicit metadata, and the UI labels the instrument's data capabilities.
  Indicator authors who add volume-dependent studies should check
  `instrument.volumeSemantics !== 'none'` / `instrument.features?.volume !== false`
  before presenting a volume-derived value as meaningful.
- `ExchangeProvider` gained only optional methods, so Sol's indicator work (which
  does not touch providers) cannot break on it.
- `supportsFunding`/`supportsOpenInterest` keep their old behaviour for crypto
  perps; the new instrument-level feature flags default to "supported".

## 6. Potential conflicts with Sol's indicator expansion

**Actual merge analysis (done last, after Sol committed his work):**

Master advanced to `667251b` (`806ed35` → `fe2d680` → `667251b`) while this branch
was isolated. Both branches changed the same 7 files relative to `e8c53cb`:

```
src/App.svelte
src/ui/ChartView.svelte
src/lib/timeframes.ts
src/lib/exchanges/binance.ts
src/lib/exchanges/bybit.ts
src/lib/exchanges/okx.ts
src/lib/exchanges/hyperliquid.ts
```

A non-mutating `git merge-tree --write-tree feature/global-markets master`
reports **exactly one content conflict**: `src/ui/ChartView.svelte`.
Everything else (including `App.svelte`, `hyperliquid.ts`, `timeframes.ts`,
`binance.ts`, `bybit.ts`, `okx.ts`, `market.ts` with the new `buyVolume` field)
auto-merges.

### The single conflict and its resolution

Both sides rewrote the same `enabledStudies` filter. Ours adds a volume-capability
guard; Sol's adds `studyUnavailable(study.name, synthetic, replay, binanceHistory)`:

```svelte
<!-- ours -->
(!instrument.synthetic || !['VOL', 'VWAP', 'AVWAP', 'OBV', 'MFI', 'CMF'].includes(study.name)) &&
(volumeAvailable || !['VOL', 'VWAP', 'AVWAP', 'OBV', 'MFI', 'CMF'].includes(study.name)) &&

<!-- theirs (Sol) -->
!studyUnavailable(study.name, !!instrument.synthetic, !!replay, instrument.exchange === 'binance') &&
```

**Recommended resolution: keep both, using Sol's helper as the primary guard and
the volume-semantics guard as the asset-class extension.** The old
`!instrument.synthetic || …` clause is subsumed by `studyUnavailable`:

```svelte
const enabledStudies = $derived(studies.filter((study) =>
  !studyUnavailable(
    study.name,
    !!instrument.synthetic,
    !!replay,
    instrument.exchange === 'binance',
  ) &&
  // Global markets: no volume-derived studies for venues/instruments that do
  // not report volume (cash indices, FX, some commodity references).
  (volumeAvailable || !['VOL', 'VWAP', 'AVWAP', 'OBV', 'MFI', 'CMF'].includes(study.name)) &&
  (appearance.volume || study.name !== 'VOL'),
))
```

Nothing else in `ChartView.svelte` conflicts; Sol's `TradeFlow` / `needsTradeFlow`
additions and this branch's volume legend (`Vol n/a`) merge cleanly.

### Post-merge follow-up (automatic merge, semantic gap)

Master added `Candle.buyVolume` and aggregates it inside the original
`aggregateCandles` in `src/lib/timeframes.ts`. This branch appended
`aggregateAnchoredCandles` / `aggregateForInstrument`, which know nothing about
`buyVolume` (the field did not exist on the base commit). After merging, extend
the anchored aggregator the same way:

```ts
// inside aggregateAnchoredCandles when merging a bar into a bucket
if (bucket.buyVolume !== undefined && bar.buyVolume !== undefined)
  bucket.buyVolume += bar.buyVolume
else
  delete bucket.buyVolume
```

This keeps Sol's aggressor-side volume semantics correct for session-anchored
custom timeframes. It is the only known semantic (non-textual) integration task.

### Conflict map (updated for `667251b`)

| File / area | Overlap | Risk | Resolution |
| --- | --- | --- | --- |
| `src/ui/ChartView.svelte` | Sol adds `studyUnavailable`, `TradeFlow`, flow anchor; this branch adds `volumeAvailable` filter + `Vol n/a` legend | **one real conflict** | combine as shown above; keep both sides' other hunks |
| `src/App.svelte` | Sol adds StudyMenu props; this branch adds badge/latency/status imports and template lines | none (auto-merge) | keep both; verify the import list and summary/status bar |
| `src/lib/timeframes.ts` | Sol aggregates `buyVolume`; this branch appends anchored aggregation | none (auto-merge) | add `buyVolume` handling to `aggregateAnchoredCandles` (above) |
| `src/lib/exchanges/binance.ts` | Sol adds taker-buy volume; this branch appends capability metadata | none (auto-merge) | keep both |
| `src/lib/exchanges/bybit.ts`, `okx.ts`, `hyperliquid.ts` | Sol touches 1–2 lines; this branch adds capability metadata / HIP-3 | none (auto-merge) | keep both |
| `src/lib/market.ts` | Sol adds `buyVolume`; this branch does not touch it | none | take master |
| `src/lib/technical-studies.ts`, `studies.ts`, `calculations.ts`, `advanced-*.ts`, `StudyMenu.svelte`, `docs/indicators.md` | Sol only; this branch does not touch them | none | take master |
| `playwright.config.ts`, `tests/browser/chart.spec.ts`, `tests/browser/exchanges.spec.ts` | this branch changes port isolation + provider-card count | low | keep this branch's version; if Sol also changed ports, preserve `PW_PORT` support |
| `src/style.css` / `terminal.css` | neither side conflicts textually | low | append both; class names are distinct (`.market-status`, `.latency-tag`, …) |

Nothing in this branch renames or removes an existing symbol, so a merge with
Sol's indicator work is one focused resolution plus one small semantic follow-up.

### Recommended integration order

1. Sol's indicator work is already on `master` (`667251b`).
2. When Sol is not actively editing, merge `master` into `feature/global-markets`
   (or merge the feature branch into a fresh integration branch cut from master);
   **do not rebase this branch**, it is already linear on the documented base.
3. Resolve `ChartView.svelte` with the combined `enabledStudies` filter above and
   apply the `buyVolume` follow-up in `aggregateAnchoredCandles`.
4. Run `npm ci`, `npm run check`, `npm run test`, `PW_PORT=4174 npm run test:browser`,
   `npm run build` in the merged tree.
5. Smoke-test: one crypto perp, one HIP-3 market (`xyz:TSLA`), one Twelve Data
   equity with a free key, one forex pair, one commodity reference, a mixed-asset
   four-chart workspace, and a saved workspace restored from the old build.

Do **not** force-push, reset or rebase destructively; the branch is already
linear on the stable checkpoint.

## 7. Integration-specific regression tests

Added in this branch (all under `tests/unit/`):

- `market-identity.test.ts` — provider catalogue integrity, legacy key stability,
  new provider/type parsing, HIP-3 namespacing, same-underlying collisions,
  asset-class inference, linked-asset classification.
- `sessions.test.ts` — IANA/DST conversion, US pre/regular/post phases, weekends,
  Thanksgiving holiday + early close, Tokyo lunch break, Saudi Sun–Thu week,
  forex interbank week, missing holiday coverage, session anchors, rule-based US
  holidays.
- `session-timeframes.test.ts` — session-anchored buckets, no merging across the
  overnight close, real OHLC across gaps, no invented closed-session candles,
  continuous-market fallback, source-interval tiling.
- `global-search.test.ts` — ticker/name/ISIN/venue indexing, all filters,
  disabled-provider and favorites handling, exact-match ranking, linked-perp
  search, latency labels, facets, dedupe/merge.
- `bitfinex.test.ts` — fixture-tested normalization for the proxy-required venue.
- Existing 64 upstream tests remain green; provider fixture tests from the
  provider agents live alongside (`tests/fixtures/providers/*`).

Browser tests (Playwright, isolated preview 4174) cover the existing chart,
exchange, workspace, replay, alerts, screener, synthetics, timeframe and
technical-study flows; screenshot inspection is documented in the final report.

## 8. Known integration constraints

- Sol's checkout must not be modified. All work here is isolated.
- The worktree must not be removed until integration is complete (it is the
  recoverable checkpoint).
- No merge into `master` was performed and no shared Git configuration changed.
- The 4 CORS-restricted adapters (MEXC, KuCoin, KuCoin Futures, Bitfinex) and
  EODHD cannot deliver browser data without an optional backend; they are
  documented, disabled/labelled and safe to merge as-is. Deribit and Kraken
  Derivatives have browser-usable live WebSockets but restricted REST candles.
- gettex remains a licensing/proxy task, not a code task.

## 9. Verification evidence for this branch

All commands below were run inside `C:/Users/koray/Documents/heartchart-global`
with Node 24 (bundled runtime) against the isolated preview on port 4174:

| Check | Result |
| --- | --- |
| `svelte-check --tsconfig ./tsconfig.json` | **0 errors, 0 warnings** |
| `vitest run` (unit) | **141 passed / 20 files** |
| `playwright test` with `PW_PORT=4174` | **30 passed** (2.6 min, all existing chart/exchange/workspace/replay/alert/screener/synthetic/timeframe/technical-study flows) |
| `vite build` + `postbuild.mjs` | **succeeded**, PWA dist produced |
| `node scripts/verify-providers.mjs` | **31/32 live probes passed** (gettex intentionally unreachable/no public API) |
| Production preview | `http://127.0.0.1:4174` (canonical preview on 4173 untouched) |
| Screenshots | `docs/screenshots/` — desktop crypto, global search, HIP-3 equity perpetual, market data settings, mobile crypto, mobile search |
| Worktree | clean, all work committed |

The live verification report (status, CORS header, instrument and candle counts
per provider) is committed at `docs/verification/market-data-verification.json`;
the raw endpoint research notes are in `docs/research/`.
