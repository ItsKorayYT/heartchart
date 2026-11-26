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
| Feature commits | `645a877` simulation engine · `79f53ed` UI, replay wiring, backtester, journal · `1a8ee1c` replay integration, eligibility rules, browser tests, docs |
| **Final commit** | `1a8ee1c` (branch `feature/paper-trading`, worktree clean) |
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

## 4. Potential conflicts with Sol's market-data cleanup

`master` advanced from `87de86a` with three commits:

1. `c164192` — free market-data policy and provider eligibility audit.
2. `ca39eb6` — **removed the ineligible provider adapters** (seventeen adapter
   files deleted, provider registry reduced) while **preserving every
   `ExchangeId` and market key** for persisted identities.
3. `6450332` — approved ECB daily reference rates as a chart source.

Merge analysis (read-only `git merge-tree --write-tree feature/paper-trading master`):

```
Auto-merging src/App.svelte
CONFLICT (content): Merge conflict in src/App.svelte
Auto-merging src/lib/backup.ts
Auto-merging src/lib/desk.ts
Auto-merging src/lib/storage.ts
CONFLICT (content): Merge conflict in src/lib/storage.ts
Auto-merging src/ui/ChartView.svelte
```

So two files conflict textually; three more overlap but auto-merge.

### 4.1 `src/lib/storage.ts` — semantic merge instructions

Sol replaced the old "delete providerCredentials" logic with a
`retainPreference()` allow-list and added `cleanMarketDataStorage()`, and
`replaceBackup` now filters storage through it. Resolution:

- Keep `retainPreference`, `cleanMarketDataStorage`, `reusableHistory` and the
  filtered `preferences()` / `history` export **exactly as on master**.
- Keep the journal screenshot import and add `screenshots` to the object passed
  to `download(...)` inside `exportBackup()`.
- Keep `screenshots?: Record<string, string>` on `replaceBackup` and the
  `try { await replaceScreenshots(data.screenshots ?? {}) } catch {}` call
  **after** `await finished` (i.e. after Sol's
  `cleanMarketDataStorage()` / preference rewrite), so a partial restore never
  leaves screenshots from another backup.
- Trading preferences are ordinary `heartchart.v1.*` keys and pass
  `retainPreference` unchanged (they are not `markets`, `instruments.*`,
  `stats.*`, `providerCredentials` or `providerNotes`). Verify this after the
  merge: `paperTradingAccounts`, `journalEntries`, `backtestStrategies`,
  `backtestRuns`, `replayPracticeSessions`, `tradingPreferences` must all survive
  export → restore.

### 4.2 `src/App.svelte` — semantic merge instructions

Sol's changes in this file: `ReferenceChart` import, `providerFor`/`admittedIds`
instead of `exchangeIds`, `cleanMarketDataStorage()` at startup, ECB reference
range handling, a `feedLabel` branch for `instrument?.reference`, and an alerts
subscription skip for reference instruments. Resolution:

- Keep all of Sol's provider/reference changes.
- Re-apply the trading block from §3.1. Take care with:
  - `emptyStates` / `emptyDiscoveries` now iterate `admittedIds` (Sol) — the
    trading code does not touch them.
  - The live paper feed effect must skip **reference** instruments
    (`instrument.reference === true` on master) because they have no trade or
    statistics feed; the chart's last completed candle close is the honest price
    source. On this branch the same effect is written defensively (it subscribes
    through the hub, and the price-seeding effect accepts a candle close when no
    statistics exist), so the merge only needs to keep the effect and, ideally,
    add `if (instrument.reference) continue` to the trade/stats subscription
    loop.
  - `ChartView` props: Sol's version removed the `flashPane` argument and has the
    same prop names otherwise; the overlay props are additive.
- **Default market change:** master's `globalDefaults` now opens
  `ecb:forex:EUR/USD` on the `1d` interval instead of a Hyperliquid BTC perp.
  The starter paper account is created before any market is known, so
  `TradingDesk.alignDefaultAccount(type)` converts that single untouched account
  to the mode matching the first chart (cash → spot, derivative → perpetual).
  Without this, a fresh terminal would open with a disabled order ticket.
  Do not remove that effect when resolving the conflict.

### 4.3 `src/lib/backup.ts` — keep both filters

Sol added `retainPreference(key)` filtering at the start of `parseBackup`, and
removed the old `markets` validation block. Keep that, and keep the new trading
key validations added by this branch. They are independent: the trading keys are
retained by Sol's filter, then validated by the new checks, and finally returned
alongside `screenshots`.

### 4.4 `src/lib/desk.ts` — trivial

Only three entries were appended to `commandLabels`. Sol changed
`GlobalOptions.enabled` to `Partial<Record<ExchangeId, boolean>>` and the default
exchange/market; neither change touches `commandLabels`, so the merge is
automatic. No action needed beyond re-running the type check.

### 4.5 Provider removals — why this branch is unaffected

The trading features were deliberately built against **normalised candles,
trades and prices**, never against a provider adapter:

- No import from `src/lib/exchanges/*` adapters (only the public `types`,
  `identity` and `hub` facades).
- Every simulated record stores an `InstrumentSnapshot`, so an order, position or
  journal entry keeps working (and keeps its label) after its provider is
  removed.
- Settlement is refused when the quote currency cannot be converted at a real
  rate — no invented prices, no substitute instruments.
- Paper trading on an ECB-style **reference** market is possible, but it fills
  from completed daily candles only (no live trades). That is documented in the
  UI and in `docs/paper-trading.md`.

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
