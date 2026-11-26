# Paper trading, replay trading and backtesting

Heartchart's trading features are a **simulation**. Nothing in this subsystem can
place a real order, hold a wallet, authenticate against an exchange or send a
request to a trading endpoint. Every order lives in browser storage and every
fill is produced by the deterministic engine described here.

> Simulated fills are approximations of an exchange. They cannot reproduce queue
> position, adverse selection, partial fills across venues or real latency, and
> they never claim to.

---

## 1. Architecture

Everything is client-side and provider-independent. Market data arrives through
the existing normalised candle/trade interfaces, which is the only coupling to
the market-data layer.

| Module | Responsibility |
| --- | --- |
| `src/lib/trading/types.ts` | Domain records: accounts, orders, positions, fills, funding, engine state |
| `src/lib/trading/engine.ts` | Deterministic simulation: order matching, accounting, margin, liquidation, fees, funding |
| `src/lib/trading/store.ts` | Serialisation, validation of untrusted storage, instrument snapshots |
| `src/lib/trading/desk.svelte.ts` | Reactive facade: accounts, live/replay price feeds, persistence |
| `src/lib/trading/presentation.ts` | Chart overlay records (levels, markers) |
| `src/lib/trading/chart-overlay.ts` | Overlay contracts shared by the chart and the panel |
| `src/lib/backtest/*` | Deterministic strategy backtester, indicators, strategy model, metrics, Web Worker |
| `src/lib/journal/*` | Trading journal: entries, import, filters, analytics, screenshots, CSV/JSON transfer |
| `src/ui/trading/*` | Svelte components (order ticket, blotter, strategy tester, journal) |

The engine consumes normalised values only:

- `PriceBar` — a completed candle (`open/high/low/close`, optional mark series).
- `PricePoint` — a single last/mark/mid observation for live paper trading.

Because of that, live paper trading, historical replay and backtesting share one
execution and accounting model.

---

## 2. Accounts

- **Multiple named accounts**, each with its own starting balance, currency and
  simulation settings.
- **Modes**: `spot` and `perp`. A spot account cannot open perpetual positions
  and a perpetual account cannot trade spot markets; each refuses the other with
  an explicit message rather than pretending the trade is possible.
- **Currencies**: `USD`, `USDT`, `USDC`, `EUR`.
- **Reset** requires an explicit confirmation and permanently deletes that
  account's simulated history while keeping its configuration.
- **Account kinds**: `live` accounts follow live data. `replay` accounts follow a
  historical replay cursor only. They are never mixed (see §9).

### Settlement rules

`USD`, `USDT` and `USDC` are treated as interchangeable **at 1:1** for
simulation. Any other pairing (for example a EUR-quoted market on a USD account)
is **refused** with a message. Heartchart will not invent an exchange rate to
make a simulated trade look possible.

---

## 3. Accounting methodology

All values are in the account currency.

### Invariants

- `balance` is the wallet balance. Margin is **reserved against** it, not moved
  out of it.
- `positionMargin` = sum of isolated position margins (perpetual accounts).
- `orderMargin` = margin or cash reserved by resting orders.
- `available = balance − positionMargin − orderMargin`.
- `equity`:
  - perpetual: `balance + unrealizedPnl`
  - spot: `balance + holdingsValue`
- `netPnl = equity − startingBalance`.

### Perpetual

- Isolated margin only. `initialMargin = notional / leverage`.
- Opening a position reserves margin; it does not reduce the wallet balance.
  Only fees move the wallet at entry.
- Realised PnL on close: `(exit − entry) × qty × direction`.
- Fees and funding are deducted from the wallet exactly once, in one place in the
  engine (`applyFill`, `liquidate`, `applyFunding`).
- Partial closes release margin proportionally: `released = margin × closedQty/qty`.
- Position **reversal** (an order larger than the opposing position) closes the
  existing position, books its realised PnL, then opens the remainder at the same
  fill price.
- A single net position per market per account.

### Spot

- Buys move cash out of the wallet (`balance -= notional`) and increase holdings.
- Sells move cash in (`balance += notional`) and realise PnL against the average
  cost basis.
- Spot accounts are **long-only**: short orders are rejected rather than
  simulated as borrowing.
- Resting spot buy orders reserve `notional + taker fee` in cash. Resting spot
  sell orders reserve base quantity so the same holdings cannot be sold twice.

### Fees

- `makerFeeBps` is charged on fills that provide liquidity.
- `takerFeeBps` is charged on fills that take liquidity.
- A limit order that crosses on placement is a **taker** fill; a limit order that
  rests and is later filled is a **maker** fill.
- Stop-market and take-profit fills are taker fills. A triggered stop-limit that
  rests is a maker fill.

### Slippage

- `slippageBps` is applied **only** to market-type fills and only in the adverse
  direction: buys fill higher, sells fill lower.
- Limit fills never execute worse than their limit price.
- Slippage can be disabled per account (`slippageEnabled`).

### Funding (perpetual only)

- Funding is booked **only** when the caller supplies a verified funding-rate
  observation. The engine never estimates, scales or interpolates a rate.
- Payment = `qty × markPrice × rate × (long ? +1 : −1)`. Positive amounts are
  charged to the position and deducted from the wallet.
- A given timestamp is never booked twice for the same position.
- If no verified funding data exists for a market, funding is **zero** and the
  UI says so instead of displaying a guess.

---

## 4. Price selection

Heartchart uses three explicitly named prices and never silently swaps one for
another:

| Price | Used for | Source |
| --- | --- | --- |
| **last** | market orders, stop triggers, limit fills, trade markers | last traded price / last completed candle close |
| **mark** | margin, liquidation, unrealised PnL | venue mark price when the provider reports one |
| **mid** | fallback valuation | book midpoint when available |

- If a provider does not report a mark price, mark-to-market **falls back to the
  last trade price**. This is stated in the UI and in the fill records
  (`Fill.priceSource`).
- The account's `priceSource` preference (`last` / `mark` / `mid`) chooses the
  price shown for estimates. Execution rules above are fixed regardless of that
  preference.
- Every fill records `referencePrice`, `price` and `priceSource` so a user can
  audit exactly what the simulation used.

---

## 5. Order types and execution

| Type | Behaviour |
| --- | --- |
| **Market** | Fills immediately at the last price with adverse slippage, taker fee |
| **Limit** | Rests unless it crosses on placement. Rests at the limit; gaps fill at the open when better |
| **Stop market** | Triggers when the last price reaches the trigger, fills at `max(trigger, open)` for buys / `min(trigger, open)` for sells, plus slippage |
| **Stop limit** | Triggers at the trigger price, then rests as a limit order. It can only fill **on a later simulation step**, never on the trigger candle |

- **Take-profit** orders are protective orders that behave like a protected
  limit: a favourable gap never pays worse than the target.
- **Stop-loss** orders are protective orders that behave like a stop-market: a
  gapped price is taken as-is.
- **Reduce-only** orders are clipped to the open position. If no opposing
  position exists they are cancelled with an explicit reason.
- **Post-only** limit orders that would cross are cancelled instead of taking
  liquidity.
- **GTC** (default) and **IOC** are supported per order.
- Order **modification** re-validates the margin reservation; if the new size no
  longer fits the free balance it is refused and the original order is kept.
- **Cancellation** releases the reservation immediately.

### Validation the engine performs

- Quantity must be positive and rounded down to the instrument step size.
- Price must be positive and rounded to the tick size.
- Stops must sit on the correct side of the market: buy-stops above, sell-stops
  below, take-profits the other way round. A trigger that would fire instantly is
  rejected with a readable reason.
- A market is only tradable when the account currency can settle its quote
  currency (§2).
- An order is only accepted when a simulated price exists for the market.

---

## 6. Margin and liquidation (isolated)

Maintenance margin rate is configurable per account (default `0.5 %`).

```
maintenanceMargin = qty × mark × maintenanceMarginRate

long  liquidationPrice = (qty × entry − initialMargin) / (qty × (1 − mmr))
short liquidationPrice = (qty × entry + initialMargin) / (qty × (1 + mmr))
```

With `initialMargin = qty × entry / leverage` this reduces to the familiar

```
long : entry × (1 − 1/L) / (1 − mmr)
short: entry × (1 + 1/L) / (1 + mmr)
```

- Liquidation is evaluated against the **worst mark price** of the step: the low
  for longs, the high for shorts (mark high/low when the provider supplies a mark
  series, otherwise candle high/low).
- A liquidated position closes at the liquidation price, pays a taker fee, and
  its loss is **capped at the isolated margin**. The remainder is treated as
  covered by a hypothetical insurance fund; the account can never go below zero
  because of one position.
- Spot positions have no liquidation price (`0`) and no maintenance margin.

### Documented intrabar assumptions (candle data only)

Candle data does not reveal the order of events inside a candle. The simulation
therefore commits to these assumptions, applies them deterministically, and
documents them in the UI:

1. Stop and stop-limit triggers are evaluated against the candle range.
2. Resting entry limit orders fill when the range reaches the limit.
3. When a candle touches **both** an attached stop-loss and an attached
   take-profit, the **stop-loss is assumed to fill first** (the conservative,
   worse outcome).
4. A triggered stop-limit may only fill from the **next** candle onward, so it can
   never be triggered and filled optimistically inside one candle.
5. Liquidation is evaluated after protective orders; if both the liquidation
   price and a take-profit are touched in the same candle, liquidation wins.
6. Gap fills use the open when it is worse than the trigger/limit and the
   trigger/limit when the open is worse for a resting limit (price improvement is
   honoured for limits, not for stops).

The engine never synthesises a tick sequence to justify a fill.

---

## 7. Live paper trading

- Prices are fed from the existing live trade and statistics subscriptions for
  the markets a live account still has exposure or open orders in.
- Each trade becomes a degenerate `PriceBar` (`o = h = l = c`), so the same
  matching rules apply.
- Persistence is coalesced: live ticks update memory and the UI immediately but
  write to storage at most every ~800 ms, and always on `pagehide`.
- **Nothing is executed on an exchange.** The panel labels the account
  `SIMULATED`/`PAPER` at all times.

---

## 8. Historical replay trading

Replay trading uses the existing synchronized bar replay cursor.

- Starting a replay creates a **dedicated practice account** (`kind: 'replay'`)
  with its own balance and currency. Live accounts are left untouched.
- The practice account is seeded with the single candle that completed at the
  cursor and is then advanced **one completed candle at a time**.
- Only candles whose entire interval has elapsed at the cursor are passed to the
  engine (`replayCandles`). Anything after the cursor does not exist as far as
  the simulation is concerned.
- The engine's clock is pinned to the replay cursor, so an order placed now can
  only fill on a later candle.
- **Live prices never touch a replay account**: `TradingDesk.onTick` /
  `observeStats` refuse `kind: 'replay'` accounts, and the live subscription
  effect is disabled while replay is active.
- If the market had no completed candle at the cursor (closure, gap), no
  simulated price exists and orders are refused — the engine will not invent one.
- Restarting a replay resets the practice account to a fresh balance and rewinds
  the session. Exiting archives the session into `ReplayRecord`s
  (start, end, cursor, trades, net PnL) while keeping the account history.
- Playback speed uses the existing replay speeds (0.25× … 8×); advancing one
  candle at a time is always available.

---

## 9. Strategy backtesting

`runBacktest(options)` is **synchronous and pure**: no clock, no network, no DOM,
no randomness. The same input always produces exactly the same result, which is
covered by determinism tests.

### Method

- **Warmup**: no signal is evaluated before `config.warmup` bars and before every
  referenced indicator has a defined value. Warmup bars are never traded.
- **No look-ahead**: a signal evaluated on a **completed** candle `i` is executed
  at the **open of candle `i+1`**. The engine never fills at the close of the
  signalling candle.
- **Missing data and closures**: candles are used exactly as supplied. A gap
  larger than 1.5× the interval produces a warning; Heartchart never
  interpolates, forwards-fills or synthesises a bar. Bars outside the session
  filter are skipped (they are not trading opportunities).
- **Execution**: fills go through the same `PaperEngine` as paper trading, so
  fees, slippage, margin, stop-loss/take-profit behaviour and liquidation match
  the simulator exactly.
- **Sizing**: `fixedNotional`, `percentEquity` (of current equity) or `fixedQty`,
  multiplied by the configured leverage for margin purposes.
- **Maximum simultaneous positions**: one net position per instrument; the
  setting is honoured and documented in the report.
- **Stops/targets**: percentage stop-loss and take-profit are placed as
  reduce-only protective orders at entry, so the documented conservative policy
  applies.
- **Funding**: applied only for verified historical funding points supplied by
  the caller; otherwise the report states funding was unavailable.
- **Direction**: `long` and `short` strategies are explicit. With
  `direction: 'both'` the run behaves as a long-only strategy and the report adds
  a warning that short-side entries require an explicit short strategy — a silent
  flip model would invent signals the user never configured.
- End of data closes any open position at the last close so the reported ending
  equity matches realised results; the exit reason is `end-of-data`.

### Visual strategy builder

Strategies are built from indicator conditions, not a scripting language:

- Indicators: price, SMA, EMA, RSI, MACD (line/signal/histogram), Bollinger
  bands (upper/middle/lower/width/%B), ATR, Supertrend, Donchian channels, VWAP
  (session or rolling), volume, volume SMA.
- Operators: `>`, `>=`, `<`, `<=`, cross above, cross below, rising, falling.
- Conditions are compared against another indicator or a constant.
- Nested `AND` (`all`) / `OR` (`any`) groups, at least two levels deep.
- Parameters: position sizing, leverage, stop-loss %, take-profit %, maximum
  positions, warmup, optional UTC weekday/time session filter.
- Presets ship for EMA crossover, RSI overbought/oversold, MACD crossover,
  Bollinger breakout, Supertrend reversal, Donchian breakout, VWAP crossover,
  volume threshold and one combined example.
- Strategies can be saved, duplicated, edited and deleted. Saved runs keep the
  metrics, a capped equity curve and a capped trade list.

### Metrics

Computed in `src/lib/backtest/metrics.ts`:

| Metric | Definition |
| --- | --- |
| Net profit | `endingEquity − startingEquity` |
| Return % | `netProfit / startingEquity × 100` |
| Win rate | `wins / (wins + losses + breakEven)` |
| Profit factor | `grossProfit / grossLoss`; when there are no losses the UI shows a capped sentinel rather than `Infinity` |
| Average win / loss | mean PnL of winning / losing trades |
| Maximum drawdown | largest peak-to-trough decline of the equity curve, absolute and % |
| Average trade duration | mean `exitTime − entryTime` |
| Sharpe ratio | per-trade returns annualised using the average trade duration to estimate trades per year; reported only when ≥ 2 returns and a non-zero standard deviation exist, otherwise `n/a` |
| Sortino ratio | same basis with downside deviation; `n/a` when there is no downside deviation |
| Total fees / funding | summed from fills and funding entries |
| Exposure time | fraction of bars with an open position |
| Long/short performance | trade counts and net PnL per side |

Ratios are never fabricated: when the sample or the dispersion is insufficient
the report prints `n/a` and flags `ratiosUnavailable`.

### Export

- **CSV** trade history and **JSON** full result, downloaded client-side.
- Saved runs can be reopened; the trade markers are drawn on a dependency-free
  SVG price chart.

---

## 10. Trading journal

- Locally stored in the browser (localStorage; screenshots in IndexedDB).
- **Automatic import** of completed paper and replay trades, idempotent by fill
  id, with the source badge preserved:
  `manual` (typed by the user), `paper` (live simulation), `replay` (historical
  practice). The three are always visually distinguished.
- Manual fields: instrument, exchange, direction, entry/exit timestamps and
  prices, size, fees, funding, PnL, strategy label, tags, notes, 1–5 rating,
  screenshot.
- Filters: search, source, instrument, strategy, tag, direction, win/loss,
  minimum rating, date range.
- Analytics: performance by instrument / strategy / UTC session / weekday, long
  vs short, win/loss streaks, equity development, drawdowns, trade frequency,
  monthly table.
- Export/import: JSON (with optional screenshots) and CSV. Import reports added /
  updated / skipped rows; invalid rows are reported, never silently repaired.
- Journal entries keep their own instrument display string, so removing a
  market-data provider cannot rewrite or hide history.

---

## 11. Persistence and backup

All trading data is stored in `localStorage` under the existing
`heartchart.v1.` prefix, so it is **automatically included** in Heartchart's
existing backup/restore:

| Key | Contents |
| --- | --- |
| `paperTradingAccounts` | Accounts, positions, orders, fills, funding, equity curve (fills capped at 2000/account) |
| `paperTradingActive` | Active account id |
| `tradingPreferences` | Defaults for new accounts |
| `replayPracticeSessions` | Archived replay practice sessions |
| `backtestStrategies` | Saved strategy configurations |
| `backtestRuns` | Saved results (metrics + capped equity/trades, at most 20 runs) |
| `journalEntries` | Journal trades (at most 5000) |
| `journalFilters` | Last journal filter selection |

Journal **screenshots** live in the `heartchart-trading` IndexedDB database
(≤ 2 MB each) and are added to the backup file as a `screenshots` map. Restoring a
backup without screenshots leaves existing ones in place.

Restore is defensive: account, strategy, result and journal records are parsed and
validated; records that cannot be reconstructed are dropped and reported rather
than replaced by invented balances, prices or PnL.

### Removed providers

Every order, position and journal entry stores an **instrument snapshot** (key,
exchange, symbol, base/quote, display name, tick/step size, leverage limits,
funding interval). Removing a market-data provider later therefore never rewrites
or invalidates historical paper trades, and no substitute instrument or price is
ever silently used.

---

## 12. Supported features

- Multiple accounts, configurable balance/currency/fees/slippage/margin rate.
- Spot and perpetual modes; long and short perpetual positions.
- Configurable isolated leverage, liquidation price and simulated liquidation.
- Market, limit, stop-market, stop-limit, take-profit and stop-loss orders;
  reduce-only, post-only, GTC/IOC.
- Order cancellation and modification, partial closes, position reversal.
- Funding payments when verified historical data exists.
- Chart overlay: entry price, pending orders, stop-loss, take-profit,
  liquidation price, position direction/size, unrealised PnL and executed-trade
  markers; drag handles modify supported orders.
- Percentage-based sizing, estimated fees and margin, order confirmation.
- Open orders, positions, order history, fill history, account summary and
  equity sparkline.
- Replay trading with candles-only execution and fresh-account restart.
- Visual strategy builder, Web-Worker backtests with progress/cancel, full
  performance report, CSV/JSON export, saved strategies and runs.
- Journal with automatic import, manual entries, analytics, filters and
  export/import.
- Everything works without API keys, accounts, paid data or a backend.

---

## 13. Known limitations

- Simulation only: no real execution, no wallet, no authentication, no backend.
- Cross-currency settlement is limited to the USD stablecoin family; other
  pairings are refused rather than converted.
- Spot accounts cannot short.
- Candle-based replay and backtests cannot know intrabar order; the documented
  conservative assumptions in §6 are used instead of inventing ticks.
- Limit fills are modelled from the candle range, not from queue position; fills
  are therefore optimistic for large orders relative to real depth.
- Liquidation uses the isolated-margin model with a fixed maintenance rate; real
  exchanges use risk tiers.
- Funding is only simulated where verified historical funding data exists.
- Backtests over very long ranges hold the candle array in memory; the UI caps a
  run at 60,000 bars and the worker keeps the result bounded.
- `direction: 'both'` runs long-only with an explicit warning (see §9).
- Saved runs are trimmed (metrics + capped equity/trades), not byte-identical to
  the live result.
- IndexedDB may be unavailable in private browsing; screenshots and the candle
  cache then degrade gracefully.

---

## 14. Performance measurements

Measured on the development machine (Windows, Node 22.23.5, Vitest 4.1,
`tests/unit/backtest-performance.test.ts`). These are real measurements from the
test run, not estimates:

| Scenario | Time |
| --- | --- |
| 20,000 hourly bars · EMA crossover strategy (2 indicators, fees + slippage) | ~266 ms |
| 50,000 hourly bars · combined four-condition strategy (EMA, RSI, MACD, volume) | ~2.26 s |
| 50,000 bars · indicator cache for 4 series (EMA×2, RSI, ATR, volume SMA) | ~35 ms |
| 50,000 bars · re-resolve a cached series | ~0.0 ms |
| EMA(200) over 5,000 bars | ~1.3 ms |
| EMA(200) over 20,000 bars | ~12 ms |
| RSI(14) over 20,000 bars | ~6.2 ms |

Design choices that keep this bounded:

- Indicators are computed once per unique parameter set and cached for the run.
- Single-pass computations; no quadratic scans over the dataset.
- The backtest worker reports progress in throttled batches (~2% / 200 ms) and
  supports cancellation.
- Equity curves are capped at 4,000 points (decimated as they grow); the report
  downsamples to ≤ 600 SVG points while export keeps the full data.
- Persisted fills are capped at 2,000 per account and saved runs at 20.

The UI never runs the simulation on the main thread: `BacktestClient` uses a
Web Worker (`new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })`)
with a documented main-thread fallback for environments without workers.

---

## 15. Verification

Automated coverage (`tests/unit/`):

- `paper-trading.test.ts` — order execution, balance accounting, position maths,
  margin accounting, fees, slippage, partial closes, reversal, reduce-only,
  stop-loss/take-profit execution (including the conservative same-candle rule),
  stop-limit next-bar rule, liquidation formulas and capped losses, funding
  signs/duplication, spot accounting, persistence round trips, determinism,
  bounded equity curve.
- `trading-persistence.test.ts` — account serialisation, corrupt-record
  rejection, removed-provider history, backup compatibility (accounts, journal,
  screenshots), chart presentation records.
- `backtest.test.ts` / `backtest-indicators.test.ts` — indicator values and
  warmup, look-ahead prevention, next-open execution, session filters, missing
  bars, fees, stops/targets, determinism, metrics.
- `backtest-strategies.test.ts` — preset library validity and an end-to-end run.
- `backtest-performance.test.ts` — the benchmark table above.
- `journal.test.ts` / `journal-analytics.test.ts` — entries, import idempotency,
  filters, analytics, CSV/JSON round trips, corrupt rows.
- Browser tests (`tests/browser/`) cover the paper trading panel, replay trading,
  strategy tester and journal end to end.

---

## 16. Screenshots

Captured from the isolated production preview (`http://127.0.0.1:4175`) with
`node scripts/trading-screenshots.mjs`:

| Screenshot | Shows |
| --- | --- |
| `docs/screenshots/desktop-paper-trading-ticket.png` | Order ticket with live estimate, size presets and confinement/reduce-only controls |
| `docs/screenshots/desktop-paper-trading-position.png` | Paper position drawn on the chart (entry level + tag) and the account strip |
| `docs/screenshots/desktop-paper-trading-positions.png` | Positions table with close/reverse actions |
| `docs/screenshots/desktop-paper-trading-account.png` | Account performance summary and account manager |
| `docs/screenshots/desktop-strategy-builder.png` | Visual strategy builder (conditions, AND/OR groups) |
| `docs/screenshots/desktop-backtest-report.png` | Backtest report: metrics, equity curve, drawdown, monthly returns, distribution, price with markers |
| `docs/screenshots/desktop-trading-journal.png` | Journal list and import/export |
| `docs/screenshots/desktop-trading-journal-analytics.png` | Journal analytics and filters |
| `docs/screenshots/desktop-replay-trading.png` | Practice account trading inside historical replay |
| `docs/screenshots/mobile-paper-trading.png` | Mobile full-screen paper trading panel |
| `docs/screenshots/mobile-paper-trading-positions.png` | Mobile positions view |

