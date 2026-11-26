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
- **Entry fees are reserved too.** An order whose margin *plus* entry fee would
  exceed the free balance is rejected, so filling it can never leave `available`
  negative.
- Realised PnL on close: `(exit − entry) × qty × direction`.
- Fees and funding are deducted from the wallet exactly once, in one place in the
  engine (`applyFill`, `liquidate`, `applyFunding`).
- **Isolated-margin loss cap.** A position can lose at most the collateral it
  reserved. A closing fill — protective, discretionary or liquidation — whose
  loss *including its own fee* would exceed the released margin is floored at
  that margin. The excess is absorbed by a **simulated insurance fund**, recorded
  as `insuranceAbsorbed` on the fill, on the account and in the snapshot; it is
  never charged to the wallet or to another position's margin. This is why a gap
  through the liquidation price cannot produce a negative balance.
- Partial closes release margin proportionally: `released = margin × closedQty/qty`,
  and the same cap applies to that slice. Remaining protective orders are clipped
  to the remaining quantity; when the position closes they are cancelled.
- Position **reversal** (an order larger than the opposing position) settles as
  two independently priced legs at the same fill price. The closing leg releases
  its isolated collateral and books realised PnL and its own fee; the opening leg
  is then validated against the *post-close* free balance and pays its own fee.
  If the account cannot margin the full remainder, the opening portion is
  **clamped to the largest affordable step-aligned quantity** and the unused
  remainder is cancelled with an explicit reason. When nothing is affordable the
  fill executes **close-only** and says so. A reversal therefore never opens
  unbacked exposure, never consumes another position's isolated collateral and
  never leaves a partially updated position. The explicit **Reverse** action
  (`reversePosition`) is atomic instead: it refuses the whole operation, leaving
  the position untouched, when the reopening leg cannot be margined.
- Simulated executions and every strategy path (visual, script, optimizer,
  walk-forward) use the same `PaperEngine`, so the same reversal rule applies
  everywhere. A next-open strategy reversal is two explicit orders; the second
  may be rejected, leaving the account flat (never short of collateral).
- A single net position per market per account.

### Bankruptcy assumption (simplified)

Real exchanges use insurance funds, auto-deleveraging and risk tiers. This model
uses one simplification, stated plainly: when a position's loss exceeds its
isolated margin, the position is closed at its **bankruptcy (liquidation) price**,
the wallet pays at most the reserved margin, and the remainder is written off to a
hypothetical insurance fund. The write-off is reported, never hidden in the
balance. Liquidation is evaluated against the worst mark of the step (low for
longs, high for shorts), including the mark series when a provider supplies one.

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

- `slippageBps` is applied to **market-type** fills only, in the adverse
  direction: buys fill higher, sells fill lower. That includes a market entry, a
  discretionary market exit, a stop-loss fill and a post-only-free crossing
  market order.
- Limit-type fills are never slipped: a limit order (resting, marketable on
  placement, or a triggered stop-limit) can never execute worse than its limit
  price. A protected take-profit can never execute worse than its target.
- Slippage can be disabled per account (`slippageEnabled`).

### Funding (perpetual only)

- Funding is booked **only** when the caller supplies a verified funding-rate
  observation. The engine never estimates, scales or interpolates a rate.
- Payment = `qty × markPrice × rate × (long ? +1 : −1)`. Positive amounts are
  charged to the position and deducted from the wallet.
- A **debit is capped at the account's free balance** (`available`). Any part of
  the payment the wallet cannot cover is recorded as `unpaid` on the funding
  entry and is never charged: a funding event cannot produce a negative balance,
  negative free margin or negative equity. The funding total reports what was
  actually paid, so a partial payment is visible rather than hidden. The
  simulation does not liquidate solely because funding was unaffordable; that
  remaining shortfall is a documented limitation.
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
- `priceSource` (`last` / `mark` / `mid`) is a **display and valuation
  preference only**. Execution always uses the last trade price (falling back to
  the mark only when no trade price exists at all), and a limit order is still
  bounded by its limit. Changing the preference cannot change a single simulated
  fill; two accounts with different preferences and the same data produce
  identical fills.
- Every fill records `referencePrice`, `price` and `priceSource` so a user can
  audit exactly what the simulation used. A liquidation records the source that
  was actually used for the mark — it never claims `mark` when the mark had
  fallen back to the last trade.

---

## 5. Order types and execution

| Type | Behaviour |
| --- | --- |
| **Market** | Fills immediately at the last price with adverse slippage, taker fee |
| **Limit** | Rests unless it crosses on placement. Rests at the limit; gaps fill at the open when better |
| **Stop market** | Triggers when the last price reaches the trigger, fills at `max(trigger, open)` for buys / `min(trigger, open)` for sells, plus slippage |
| **Stop limit** | Triggers at the trigger price, then rests as a limit order. It can only fill **on a later simulation step**, never on the trigger candle |

- **Take-profit** orders are protective orders that behave like a protected
  limit: a favourable gap never pays worse than the target, and the target is
  only considered reached when price trades **at or beyond it on the favourable
  side** — above the target for a long, below it for a short.
- **Stop-loss** orders are protective orders that behave like a stop-market: the
  stop is reached when price trades **at or beyond it on the adverse side** —
  below it for a long, above it for a short — and a gapped price is taken as-is.
- A long take-profit at 105 therefore does **not** fill on a candle whose high is
  101; the previous implementation compared it with the candle low and fabricated
  the exit.
- **Reduce-only** orders are clipped to the open position and the clip is
  written back to the order, which then terminates instead of firing again. If
  no opposing position exists they are cancelled with an explicit reason.
- **Protective** orders (`take-profit`, `stop-loss`) never open or increase
  exposure. At execution they require an opposing position of the correct
  direction, are clipped to the remaining quantity, and are cancelled with a
  reason when no compatible position exists (including a bracket whose entry
  never filled). An attached protective order also carries the position id it
  was created for, so it cannot act on a later unrelated position.
- **Post-only** limit orders that would cross are cancelled instead of taking
  liquidity. The order ticket exposes a post-only toggle for limit orders.
- **GTC** (default) and **IOC** are supported per order, and the ticket exposes
  the choice for limit and stop-limit orders (never for market or trigger-only
  protective orders, where it has no meaning).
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
  series, otherwise candle high/low). A non-finite mark field is ignored for that
  field and the candle range is used, so malformed mark data can never disable
  liquidation for the candle.
- A liquidated position closes at its **bankruptcy (liquidation) price, rounded
  against the trader to the instrument tick** — down for a long, up for a short —
  so the fill is never better than the price that triggered it and never claims a
  price the trader could not have been liquidated through. It pays a taker fee,
  and its loss is **capped at the isolated margin**. The remainder is treated as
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
4. A triggered stop-limit may only fill from the **next** simulation step, so it
   can never be triggered and filled optimistically inside one candle. Re-applying
   the same candle (the same timestamp) is the same step and never fills it.
5. **Execution precedence** is: liquidation of positions already open → entry
   stop triggers → resting entry limits → **liquidation of positions opened by
   those entries** → stop-loss → take-profit → a final liquidation sweep for any
   remainder left by a partial protective close. When a candle touches the
   liquidation price and a take-profit (or a stop-loss), **liquidation wins** and
   the position closes at its bankruptcy price; the protective order is
   cancelled. This applies identically to a position opened *inside* the candle:
   its own liquidation check runs before its protective orders, so an ambiguous
   favourable exit can never rescue a bankrupt position. A protective order can
   never close the same position a second time.
6. Gap fills use the open when it is worse than the trigger/limit and the
   trigger/limit when the open is worse for a resting limit (price improvement is
   honoured for limits, not for stops).

The engine never synthesises a tick sequence to justify a fill. A tick supplies a
single price for high and low, so the same precedence is unambiguous there.

---

## 7. Live paper trading

- Prices are fed from the existing live trade and statistics subscriptions for
  the markets a live account still has exposure or open orders in.
- Each trade becomes a degenerate `PriceBar` (`o = h = l = c`), so the same
  matching rules apply.
- Equity is sampled on a **60-second simulated-time budget** rather than once per
  tick, so the sparkline and drawdown stay populated without writing a point per
  trade. The curve is capped at 4,000 points and decimated as it grows.
- Persistence is coalesced: live ticks update memory and the UI immediately but
  write to storage at most every ~800 ms, and always on `pagehide`.
- **Nothing is executed on an exchange.** The panel labels the account
  `SIMULATED`/`PAPER` at all times.
- **Funding in live paper trading is not simulated.** No verified live funding
  observation is fed to the desk, so the account reports `0` and the panel/account
  summary states that this means "not simulated", not "free".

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
  `observeStats` / `observeMark` refuse `kind: 'replay'` accounts, and the live
  subscription effect is disabled while replay is active.
- If the market had no completed candle at the cursor (closure, gap), no
  simulated price exists and orders are refused — the engine will not invent one.
- **Restarting a replay starts from a completely clean ledger.** The previous
  practice session is archived; then fills, orders, positions, funding records,
  equity samples, realised totals, cached last/mark prices and the simulation
  clock are all cleared before the new cursor is anchored. A restarted session
  therefore cannot fill an order using a price or a bar from a later point in
  history, and switching sessions cannot mutate another practice account.
- Exiting archives the session into `ReplayRecord`s (start, end, cursor, trades,
  net PnL) while keeping the account history.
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
- **Instrument compatibility**: the run is validated before a single trade. Cash
  markets (`spot`, `stock`, `etf`, `index`, `forex`, `commodity`) use a
  long-only **spot** account; `perp` and `futures` contracts use an isolated
  **perpetual** account, so a HIP-3 builder-deployed perpetual is simulated as a
  derivative of the referenced asset. Any other contract type is refused with a
  readable reason.
- **Configuration validation**: an unsupported instrument, a quote that cannot
  settle into the account currency, non-positive starting capital, invalid
  leverage, invalid position sizing, or a volume-based strategy on candles with
  no volume produces `status: 'invalid'` with `invalidReason`. The run is **not**
  presented or saved as a completed backtest.
- **Valid but signal-free**: a strategy that simply never triggers reports
  `status: 'ok'`, zero trades and a completed run. It is distinguishable from an
  invalid configuration in the result object and in the UI.
- **Missing data and closures**: candles are used exactly as supplied. A gap
  larger than 1.5× the interval produces a warning; Heartchart never
  interpolates, forwards-fills or synthesises a bar. Bars outside the session
  filter are skipped (they are not trading opportunities).
- **Execution**: fills go through the same `PaperEngine` as paper trading, so
  fees, slippage, margin, stop-loss/take-profit triggers and liquidation match
  the simulator exactly.
- **Sizing**: `fixedNotional`, `percentEquity` (of current equity) or `fixedQty`,
  multiplied by the configured leverage for margin purposes.
- **Maximum simultaneous positions**: one net position per instrument; the
  setting is honoured and documented in the report.
- **Stops/targets**: percentage stop-loss and take-profit are placed as
  reduce-only protective orders at entry, so the documented conservative policy
  and the liquidation-first precedence apply.
- **Funding**: applied only for verified historical funding points supplied by
  the caller. `fundingSimulated` records whether funding was actually charged;
  when it is false the report shows `n/a` with an explanation instead of a
  misleading `0.00`.
- **Direction**: Derivative strategies can run long, short or both with
  independent entry and exit groups. Legacy Both configurations run long-only
  until short rules are supplied. Spot strategies allow long entries only.
- **Reversal**: With next-open reversal enabled, an unambiguous opposing signal
  schedules a reduce-only close followed by the opposite entry at the next
  eligible open. Collateral is released before the new position is sized.
  Fees and slippage apply to both fills. If the reopened position cannot be
  margined the entry is rejected and the account stays flat solvent; it never
  opens unbacked exposure. Conflicting entries leave the position unchanged
  unless an explicit exit is also triggered. Optimizer and walk-forward runs use
  the same path, so every candidate and window inherits the same rule.
- End of data closes any open position at the last close so the reported ending
  equity matches realised results; the exit reason is `end-of-data`.
- **Engine version**: every result carries `engineVersion`. Results produced by
  an older engine are labelled legacy in the report and in the saved-run list,
  are never rewritten, and can be rerun with the current engine.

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
| Profit factor | `grossProfit / grossLoss`; when there are no losses the ratio is unbounded and is shown as `∞` (`profitFactorNoLoss`), never as a finite number |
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

Restore is defensive and **field-level**: accounts, positions, orders, fills,
funding entries, equity samples, replay sessions, strategy configurations,
backtest results and journal entries are parsed and validated individually. A
record with a non-finite quantity, a negative price, an impossible timestamp, an
order type without its required price, or a fill larger than its order is
**dropped**, and a state whose cash balance is not finite is quarantined as an
empty account. Valid records are preserved. Nothing is repaired with invented
balances, prices or PnL.

Every persisted engine state also carries `engineVersion` (§12). States written
before versioning are treated as legacy version `1` and labelled as such; they are
never rewritten.

### Simulation engine version

| Version | Rules |
| --- | --- |
| **1** (implicit, no field) | Original engine: take-profit triggers used the stop-loss comparison, gapped protective exits could overdraw the wallet, liquidation ran after take-profit, crossing limits could slip past their limit, the display price source influenced execution, and timestamps were not validated. |
| **2** | Role-aware protective triggers, isolated-margin loss cap with an insurance ledger, liquidation-first precedence, limit-price-bounded fills, execution/display price separation, validated timestamps, live equity sampling, instrument/config validation and field-level persistence checks. |
| **3** (current) | Independent validation of a reversal's opening portion (clamped, or refused atomically by Reverse), liquidation of same-step entries before protective orders, protective orders that can never open exposure, terminal reduce-only clipping, reservation priced at the trigger/limit, strict later-step stop-limit fills, funding capped at the free balance with a reported `unpaid` remainder, finite action times, and liquidation fills tick-rounded against the trader. |

Every `EngineState` and every `BacktestResult` records `engineVersion`. Records
without one are treated as version 1 (`isLegacySimulation`). Legacy backtest
results are shown with a **legacy engine** badge and the report explains which
rules were wrong; they are never rewritten, and a **Rerun** action re-executes the
saved strategy with the current engine on the current chart (stating the
instrument when it differs). Paper-account histories are preserved as-is and
continue from their stored ledger.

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
  reduce-only; post-only and GTC/IOC controls in the ticket (shown only where the
  engine supports them).
- Isolated-margin loss cap with an explicit simulated-insurance ledger
  (`insuranceAbsorbed`).
- Order cancellation and modification, partial closes, position reversal,
  protective-order clipping after partial closes.
- Funding payments when verified historical data exists.
- Chart overlay: entry price, pending orders, stop-loss, take-profit,
  liquidation price, position direction/size, unrealised PnL and executed-trade
  markers; drag handles modify supported orders.
- Percentage-based sizing, estimated fees and margin, order confirmation.
- Open orders, positions, order history, fill history, account summary and
  equity sparkline.
- Replay trading with candles-only execution and a clean-ledger restart.
- Visual strategy builder, Web-Worker backtests with progress/cancel, instrument
  and configuration validation, full performance report, CSV/JSON export, saved
  strategies and runs.
- Journal with automatic import, manual entries, analytics, filters and
  export/import.
- Simulation-engine versioning with legacy labelling and rerun.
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
  exchanges use risk tiers. Losses beyond the reserved collateral are written off
  to a simulated insurance fund rather than to an auto-deleveraging counterparty.
- Funding is only simulated where verified historical funding data exists. Live
  paper trading receives no funding observations, so its funding figure is
  `0 = not simulated` and the UI says so.
- A funding debit larger than the free balance is only partly collected; the
  uncollected part is recorded on the funding entry as `unpaid` and does not by
  itself liquidate the position. Real venues would draw it from margin or
  liquidate; this simulation reports the shortfall instead of inventing a
  negative balance.
- Backtests over very long ranges hold the candle array in memory; the UI caps a
  run at 60,000 bars and the worker keeps the result bounded.
- Legacy Both configurations with no short entry group run long-only and report
  that configuration (see §9).
- Saved runs are trimmed (metrics + capped equity/trades), not byte-identical to
  the live result.
- Results produced before simulation engine v3 may be unreliable: their
  take-profit triggers, isolated-margin accounting, liquidation precedence and
  rounding, reversal collateral validation, protective-order semantics,
  reduce-only lifecycle, reservation pricing, funding debit cap, limit bounds and
  price provenance are known to be wrong. They are labelled **legacy** in the
  report and saved-run list, never rewritten, and can be rerun. Version-2
  histories keep their stored ledger but are labelled as produced by the earlier
  rules once the current engine differs.
- IndexedDB may be unavailable in private browsing; screenshots and the candle
  cache then degrade gracefully.

---

## 14. Performance measurements

Measured on the development machine (Windows, Node 22.23.5, Vitest 4.1,
`tests/unit/backtest-performance.test.ts`). These are real measurements from the
test run, not estimates:

| Scenario | Time |
| --- | --- |
| 20,000 hourly bars · EMA crossover strategy (2 indicators, fees + slippage) | ~75 ms |
| 50,000 hourly bars · combined four-condition strategy (EMA, RSI, MACD, volume) | ~1.00 s |
| 50,000 bars · indicator cache for 4 series (EMA×2, RSI, ATR, volume SMA) | ~23 ms |
| 50,000 bars · re-resolve a cached series | ~0.0 ms |
| EMA(200) over 5,000 bars | ~0.3 ms |
| EMA(200) over 20,000 bars | ~0.9 ms |
| RSI(14) over 20,000 bars | ~2.5 ms |

The correction work added no measurable regression: the same benchmarks remain
far below their test ceilings, and the engine's per-fill work is still O(1) in
the number of open positions/orders of the traded market.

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

Automated coverage (`tests/unit/`, 54 files / 650 tests at the time of writing,
including the integrated charting, script and replay suites):

- `trading-correctness.test.ts` — the correction suite. Independent expected
  numbers and invariants for: take-profit triggers (never reached, exactly
  reached, exceeded, gapped, ambiguous intrabar, live tick), stop-loss symmetry,
  liquidation-first precedence, isolated-margin caps and the insurance ledger,
  entry-fee reservation, partial closes and reversal, limit-price bounds,
  display-vs-execution price separation, closing slippage, timestamp rejection,
  live equity sampling, backtester instrument/config refusal, funding
  provenance, ledger reconciliation, malformed persisted records, replay restart
  isolation, and a 400-operation randomized invariant sweep (unique fills,
  finite values, non-negative available, limit bounds). 27 of these fail against
  the pre-fix engine.
- `trading-engine-review.test.ts` — independent regressions for the eleven
  findings of `docs/trading-engine-independent-review.md`: reversal opening-leg
  collateral, same-candle entry liquidation precedence, protective orders that
  must not open exposure, terminal reduce-only clips, atomic `reversePosition`,
  reservation-price validation, repeated-candle stop-limits, capped funding with
  a recorded shortfall, malformed mark data, non-finite action times, and
  tick-adverse liquidation rounding. 25 of its 34 tests fail against the
  reviewed engine.
- `replay-integration.test.ts` — replay boundary across transforms, anchored and
  developing profiles, script evaluation and higher-timeframe requests.
- `charting-resources.test.ts` — reference-counted trade tapes, bounded buffers
  and terminated transformation workers.
- `feature-inventory.test.ts` — guards the 17 providers, 62 indicators, 62
  script functions, 23 examples, 13 chart types and drawing tools.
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
  chronological partial-close basis, filters, analytics, unbounded profit factor,
  funding availability, CSV/JSON round trips, corrupt rows.
- Browser tests (`tests/browser/trading.spec.ts`, 9 scenarios) cover the paper
  trading panel, limit modification, replay trading and clean restart, journal
  auto-import, the strategy tester, mobile paper trading, mobile navigation to the
  strategy tester and journal, and post-only/time-in-force gating.

The full browser suite is 59 scenarios across 24 spec files.

---

## 16. Screenshots

Captured from the isolated production preview (`http://127.0.0.1:4175`) with
`node scripts/trading-screenshots.mjs`. The screenshots predate the simulation
correction pass, so the order ticket shown there does not yet include the
post-only and time-in-force controls described in §5; the simulated/paper labels
are unchanged.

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

