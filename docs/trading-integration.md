# Trading feature integration guide

This document is for the engineer merging `feature/paper-trading` into `master`
after Sol's market-data eligibility audit lands. It records the branch points,
every shared file that was touched, the expected merge conflicts, the migration
behaviour for persisted data, and the regression tests that must pass.

---

## 1. Branch and commits

| | |
| --- | --- |
| Canonical repository | `C:/Users/koray/Documents/heartchart` |
| Worktree | `C:/Users/koray/Documents/heartchart-trading` |
| Branch | `feature/paper-trading` |
| **Starting commit** (shared base with `master`) | `87de86a7a4e1d2d4fc7d1204a2a11123ca04a7fd` |
| Feature commits | `645a877` simulation engine · `79f53ed` UI, replay wiring, backtester, journal · `1a8ee1c` replay integration, eligibility rules, browser tests, docs · `0a781ad` final documentation |
| **Final commit** | `0a781ad` (branch `feature/paper-trading`, worktree clean) |
| Merge verification | clean merge + green check/test/build in throwaway worktree `heartchart-merge-check` (removed afterwards) |
| Preview | `http://127.0.0.1:4175` (`npm run preview -- --port 4175 --strictPort`) |

The canonical checkout was never modified, stashed or reset. The pre-existing
untracked `NUL` file in the canonical checkout was left untouched. The
`heartchart-global` and `heartchart-refinement` worktrees are untouched.

### Toolchain note

The machine's default Node is 21.6.1, which cannot run this repository's Vite 8 /
rolldown toolchain (`node:util.styleText` is missing). A portable **Node
22.23.5** was installed outside the repo at
`C:/Users/koray/AppData/Local/heartchart-tools/node-v22.23.5-win-x64` and is
prepended to `PATH` for every command. The global Node installation was not
changed. Any CI or reviewer environment must use Node ≥ 22.12
(`package.json` already declares `engines.node >= 22.12.0`).

---

## 2. Feature checkpoints

| Step | Commit | Scope |
| --- | --- | --- |
| 1 | (worktree) | Dedicated worktree from the stable checkpoint, `npm ci`, baseline verified green: type check, 182 unit tests, production build |
| 2 | `645a877` | Paper trading simulation engine: orders, accounting, margin, liquidation, fees, slippage, funding, position management + 52 tests |
| 3 | `79f53ed` | Paper trading panel, chart overlays, replay trading wiring, deterministic backtester + worker, visual strategy builder, results report, trading journal + 404 tests |
| 4 | `1a8ee1c` | Replay account isolation + price seeding, market-type eligibility, starter-account alignment, browser tests (6 trading scenarios), screenshots, performance benchmark, both docs |
| 5 | (master analysis) | Read-only merge analysis: `git merge-tree --write-tree feature/paper-trading master` reports conflicts only in `src/App.svelte` and `src/lib/storage.ts` |

Baseline at step 1 was **0 type errors, 182 unit tests passing, clean build**; the
final state is **0 type errors, 405 unit tests passing, 8/8 browser tests passing,
clean production build**.

---

## 3. Shared interface changes (integration points)

Only six files that already existed were modified. All other work is additive
(new directories and files).

### 3.1 `src/App.svelte` — (conflict expected)

- New imports: `tradingDesk`, `instrumentSnapshot`, presentation helpers,
  `replay-feed` helpers, chart-overlay types, `TradingPanel`, three Lucide icons.
- New state: trade dock open/height, chart trade levels/markers, replay account id,
  live account selection, journal fill mark, lazy dialogs for the strategy tester
  and the journal.
- New derived values: `tradeAccountState`, `liveTradeMarkets`, `closingFillCount`.
- New functions: `seedReplayTrading`, `advanceReplayTrading`, `beginReplayTrading`,
  `endReplayTrading`, `dragTradeLevel`, `selectTradeLevel`, `syncTradingJournal`.
- New effects: chart overlay projection, live paper feed, chart price seeding,
  journal auto-import, starter-account mode alignment.
- Replay lifecycle hooks inside `startReplay` / `stepReplay` / `exitReplay`.
- New modal kinds `strategies` and `journal`, plus dialog titles, widths and
  lazy `import()` wiring.
- New appbar buttons (Paper, Strategies, Journal), a mobile Paper button, the
  resizable trade dock markup, `ChartView` overlay props, and scoped CSS for the
  dock and dialogs.
- `onMount` loads the desk and flushes it on `pagehide`; `run()` handles the new
  commands.

### 3.2 `src/ui/ChartView.svelte` — (auto-merges)

- Five new optional props: `tradeLevels`, `tradeMarkers`, `onTradeLevelDrag`,
  `onTradeLevelSelect`, `onTradeMarkerSelect`.
- Overlay projection state and `projectTradeOverlay()` / `scheduleTradeOverlay()`
  using `chart.convertToPixel` / `convertFromPixel`.
- Drag handlers for editable levels (stop-loss / take-profit / limit prices).
- Overlay DOM layer after `.chart-canvas`, plus scoped CSS (`.trade-layer`,
  `.trade-level`, `.trade-tag`, `.trade-marker`) and `.plot { position: relative }`.
- Projection is refreshed from `onVisibleRangeChange`, pane drag and resize.

### 3.3 `src/lib/storage.ts` — (conflict expected)

Additive, but adjacent to Sol's changes:

- Imports `exportScreenshots` / `replaceScreenshots` from
  `./journal/screenshots`.
- `exportBackup()` adds a `screenshots` map to the backup JSON (best effort).
- `replaceBackup()` accepts an optional `screenshots` field and restores it after
  the localStorage/IndexedDB restore completes.

### 3.4 `src/lib/backup.ts` — (auto-merges)

- Imports `parseAccount` (trading), `parseJournalTrade` and
  `isDataUrlWithinLimit` (journal).
- Validates optional trading keys (`paperTradingAccounts`, `tradingPreferences`,
  `replayPracticeSessions`, `backtestStrategies`, `backtestRuns`,
  `journalEntries`) and the `screenshots` map; returns `screenshots` so
  `replaceBackup` can restore the journal images.

### 3.5 `src/lib/desk.ts` — (auto-merges)

Three new command labels so the command palette and keyboard shortcut editor know
about the features: `trading`, `strategies`, `journal`. No defaults are assigned
to them.

### 3.6 `tests/browser/*` and `tests/unit/*`

New test files only; no existing test was modified.

### 3.7 New modules (no conflicts)

```
src/lib/trading/{types,engine,store,desk.svelte,presentation,replay-feed,chart-overlay}.ts
src/lib/backtest/{types,indicators,strategy,engine,metrics,worker,strategies,index}.ts
src/lib/journal/{types,entries,import,filter,analytics,screenshots,transfer,index}.ts
src/ui/trading/*.svelte + format.ts
```

---

## 4. Merge analysis against current `master`

Read-only inspection was performed at the end of development (no merge, rebase or
modification of `master`).

`master` history after the shared checkpoint `87de86a`:

| Commit | Subject | Net effect on this branch |
| --- | --- | --- |
| `c164192` | Establish free market-data policy and audit provider eligibility | docs + provider registry policy |
| `ca39eb6` | Remove ineligible feeds and preserve legacy market identities | 17 adapters deleted, `ExchangeId`s preserved |
| `6450332` | Chart approved ECB daily reference rates | ECB reference chart source |
| `cb24961` | Enforce provider admission and verify production and legacy workflows | admission enforcement |
| `a6f46e0` | **Roll back market-data audit and restore the global market terminal** | **restores the pre-audit tree** |

**Current state: `master` (a6f46e0) has a tree identical to the shared base
`87de86a`.** The audit and its rollback cancel out:

```
git diff --name-only 87de86a..master      -> (empty)
git merge-tree --write-tree feature/paper-trading master
                                          -> tree, no CONFLICT lines
```

The merge was then performed for real in a throwaway worktree
(`heartchart-merge-check`, branch `merge-check/paper-trading`) and verified:

```
git merge --no-edit feature/paper-trading   -> clean merge (no conflicts)
npm ci && npm run check                    -> 0 errors, 0 warnings
npm test                                   -> 32 files, 405 tests passed
npm run build                              -> clean production build
```

The throwaway worktree and branch were removed afterwards; `master` was never
modified. **No manual conflict resolution is required for the current `master`.**

### 4.1 If the market-data audit is re-applied

The audit was rolled back, but it may return. The analysis below is what the
merge looked like while the audit was on `master`; it remains the checklist if it
is re-landed.

`git merge-tree --write-tree feature/paper-trading master` (audit state
`ca39eb6`) reported content conflicts in exactly two files:

```
CONFLICT (content): Merge conflict in src/App.svelte
CONFLICT (content): Merge conflict in src/lib/storage.ts
Auto-merging src/lib/backup.ts / src/lib/desk.ts / src/ui/ChartView.svelte
```

- **`src/lib/storage.ts`** — Sol replaced the old "delete providerCredentials"
  logic with `retainPreference()` / `cleanMarketDataStorage()` and filtered
  backups through it. Resolution: keep that filtering exactly, then keep the
  journal-screenshot additions — `screenshots` in the exported object, optional
  `screenshots` on `replaceBackup`, and the best-effort
  `replaceScreenshots(...)` call **after** the history/preference restore.
  Trading preferences are ordinary `heartchart.v1.*` keys and pass
  `retainPreference` unchanged (they are not `markets`, `instruments.*`,
  `stats.*`, `providerCredentials` or `providerNotes`) — verify this after the
  merge.
- **`src/App.svelte`** — Sol's provider/reference changes (`providerFor`,
  `admittedIds`, `cleanMarketDataStorage`, ECB reference ranges and the
  `instrument.reference` feed label) must be kept alongside the trading block
  described in §3.1. Two specifics:
  - the live paper-feed effect should skip `instrument.reference` instruments
    (they have no trade/statistics feed); the chart's last completed candle close
    is the honest price source, and this branch's price-seeding effect already
    accepts a candle close when no statistics exist;
  - `globalDefaults` on the audit branch opened a cash FX reference on a daily
    interval, so keep `TradingDesk.alignDefaultAccount(type)` — it converts the
    single untouched starter account to the mode matching the first chart so the
    ticket is not disabled on arrival.
- **`src/lib/backup.ts`** — keep both `retainPreference` filtering and the new
  trading-key validations; they are independent.
- **`src/lib/desk.ts`** — only three appended `commandLabels` entries; auto-merges.
- **`src/ui/ChartView.svelte`** — additive overlay code; auto-merges (the audit
  branch only changed the trade-flow capability check).

### 4.2 Provider removals — why this branch is unaffected

The trading features were deliberately built against **normalised candles,
trades and prices**, never against a provider adapter:

- No import from `src/lib/exchanges/*` adapters (only the public `types`,
  `identity` and `hub` facades).
- Every simulated record stores an `InstrumentSnapshot`, so an order, position or
  journal entry keeps working (and keeps its label) after its provider is
  removed.
- Settlement is refused when the quote currency cannot be converted at a real
  rate — no invented prices, no substitute instruments.
- Historical note: the ECB reference-rate adapter from audit commit `6450332` was
  rolled back by `a6f46e0` before this integration and is **not** part of the
  current product. No reference-market provider or `instrument.reference` label
  exists in the shipped tree; paper trading uses the normal spot/perpetual
  providers only.

---

## 5. Persistence changes

No new storage backend. All trading data uses the existing
`heartchart.v1.`-prefixed localStorage and therefore travels with Heartchart's
existing backup for free. New keys:

| Key | Contents | Cap |
| --- | --- | --- |
| `paperTradingAccounts` | accounts + engine state (positions, orders, fills, funding, equity) | 2,000 fills/account |
| `paperTradingActive` | active account id | — |
| `tradingPreferences` | defaults for new accounts | — |
| `replayPracticeSessions` | archived replay sessions | 200 |
| `backtestStrategies` | saved strategy configurations | — |
| `backtestRuns` | saved backtest results | 20 runs, 1,000 equity points and 2,000 trades each |
| `journalEntries` | journal trades | 5,000 |
| `journalFilters` | last journal filter state | — |

New IndexedDB database: `heartchart-trading` (v1), object store `screenshots`,
used for journal trade screenshots (≤ 2 MB each). It is included in backups as
the `screenshots` map and restored best-effort.

Behaviour that must be preserved on merge:

- Corrupt records are **dropped** and reported, never repaired with invented
  balances or prices.
- Removing a provider must never rewrite history: records keep their instrument
  snapshot (key, exchange, symbol, base/quote, display, tick/step, leverage).
- A backup created before this feature remains valid (all new keys are optional).

---

## 6. Integration instructions

1. **Back up the worktree state**: `git -C heartchart-trading status` must be
   clean and `feature/paper-trading` must contain all commits.
2. Run the merge in a scratch worktree first:
   ```powershell
   git -C C:/Users/koray/Documents/heartchart worktree add C:/Users/koray/Documents/heartchart-merge -b merge/paper-trading master
   cd C:/Users/koray/Documents/heartchart-merge
   git merge feature/paper-trading
   ```
3. Resolve `src/App.svelte` and `src/lib/storage.ts` per §4.1 and §4.2. Keep both
   sides' behaviour; do not drop Sol's provider/reference filtering and do not
   drop the trading dock, replay wiring or starter-account alignment.
4. Keep `freeze`/`enable` semantics: the trading code must not re-introduce
   removed providers, credentials or licensing text.
5. Re-verify:
   ```powershell
   $env:PATH = "C:/Users/koray/AppData/Local/heartchart-tools/node-v22.23.5-win-x64;" + $env:PATH
   npm ci
   npm run check                 # 0 errors, 0 warnings
   npm test                      # full unit suite
   npm run build
   npm run preview -- --port 4175 --strictPort
   $env:PW_PORT = "4175"; npx playwright test tests/browser/trading.spec.ts
   ```
6. After confirming the default chart on master is a cash market, smoke-test a
   fresh profile: open Paper Trading → the starter account should have been
   converted to a spot account and the ticket should be usable. Then create a
   perpetual account and confirm the eligibility message for a cash market.
7. Do not merge into `master` while Sol is still working; coordinate the merge
   window and re-run `git merge-tree` before merging because master moved three
   times during development.

---

## 7. Required regression tests

Unit tests (`npm test`) — all must pass:

- `tests/unit/paper-trading.test.ts` — order execution, balance accounting,
  position calculations, margin, fees, slippage, partial close, reversal,
  reduce-only, stop-loss/take-profit (conservative same-candle rule),
  stop-limit next-bar rule, liquidation assumptions, funding, spot accounting,
  account mode eligibility, determinism, bounded memory.
- `tests/unit/replay-trading.test.ts` — replay isolation, no look-ahead, cursor
  boundaries, stale-bar rejection, live/practice separation.
- `tests/unit/trading-persistence.test.ts` — persistence round trips, corrupt
  record handling, removed-provider history, backup compatibility including
  screenshots, chart presentation records.
- `tests/unit/backtest.test.ts`, `backtest-indicators.test.ts` — look-ahead
  prevention, warmup, missing data, session filters, next-open execution,
  determinism, performance statistics.
- `tests/unit/backtest-strategies.test.ts` — preset validity and an end-to-end
  preset run.
- `tests/unit/backtest-performance.test.ts` — benchmark ceilings and the numbers
  published in `docs/paper-trading.md`.
- `tests/unit/journal.test.ts`, `journal-analytics.test.ts` — journal entries,
  import idempotency, filters, analytics, CSV/JSON round trips, corrupt rows.

Browser tests (`PW_PORT=4175 npx playwright test tests/browser/trading.spec.ts`):

- paper trading places, marks and closes a simulated position (desktop);
- a resting limit order can be modified and cancelled;
- replay trading uses a dedicated account and only revealed candles;
- the journal imports completed paper trades automatically;
- the strategy tester runs a preset backtest and exports trades;
- mobile layout keeps the paper trading panel usable.

Existing regression suites that must stay green: `tests/browser/{chart,replay,
workspace,exchanges,alerts,screener,analytics,synthetics,timeframes,profile,
advanced-indicators,technical-studies,refinement,upgrade}.spec.ts`.

---

## 8. Known integration risks

| Risk | Mitigation |
| --- | --- |
| Master's `enabled` map became `Partial<Record<ExchangeId, boolean>>` | Trading code never reads `options.enabled`; only `App.svelte` does |
| Reference (EOD) instruments have no live trade/stats feed | Price seeding falls back to the last completed candle close; document EOD fills |
| Default chart is now a cash FX reference | Starter account auto-aligns to spot mode (§4.2); eligibility message for mismatches |
| Backups from older builds lack trading keys | All new keys are optional and validated defensively |
| Saved run / fill caps | Documented; totals are never derived from trimmed history |
| Removed providers referenced in old accounts | Records keep instrument snapshots; no network or provider lookup is required to render them |
