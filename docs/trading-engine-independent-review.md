# Heartchart Paper-Trading Engine — Independent Adversarial Numerical Review

- **Checkpoint under review:** `6b4f1083063dd24b3028ca36fad29e57e34b134b` ("Drop unused imports from the correctness suite"), branch `feature/advanced-charting`
- **Review date:** 2026-11-26
- **Scope:** `src/lib/trading/engine.ts`, `types.ts`, `replay-session.ts`, `replay-feed.ts`, the `TradingDesk`/`App.svelte` replay wiring, the backtester's use of the engine, and the named suites (`paper-trading`, `trading-correctness`, `replay-trading`, plus `backtest`/`trading-persistence` for the adjacent contracts).
- **Nature:** independent, read-only, adversarial numerical review. **No engine source, test, or configuration file was modified.** The only file written by this review is this document.
- **Working-tree note:** the worktree carries uncommitted advanced-charting work by other agents (at the time of writing: edits under `src/App.svelte`, `src/lib/chart-*.ts`, `src/lib/desk.ts`, `src/style.css`, `src/ui/Chart*.svelte`, `src/ui/ProfileSettings.svelte`, `src/ui/Sidebar.svelte`, plus new `src/lib/charting/`, `src/ui/charting/` and charting tests). That work is unrelated to this review and may change concurrently. The authoritative check for this review is that `git diff -- src/lib/trading docs/paper-trading.md tests/unit/trading-correctness.test.ts tests/unit/paper-trading.test.ts tests/unit/replay-trading.test.ts` is **empty**: the engine, its documentation and the named suites are unchanged from `6b4f108`.

---

## Executive summary

**11 confirmed defects: 1 critical, 2 high, 5 medium, 3 low.**

| ID | Severity | Area | Defect | Decisive number (expected → actual) |
| --- | --- | --- | --- | --- |
| C-1 | **Critical** | Reversals / collateral | A single fill that reverses a position skips the entry margin check for the new leg; the unbacked margin is then "protected" by the isolated loss cap, which can drive the wallet negative. | 100 USDT account, market sell 20 against long 1: expected reject/cap (available ≥ 0, post-liquidation balance 100 or 5) → actual short 19 with 190 margin, available **−90**, balance after liquidation **−80.5** |
| H-1 | **High** | Same-step entry ordering | The liquidation sweep for positions opened **inside** a candle runs **after** stop-loss/take-profit, so a protective order wins over bankruptcy. Pre-existing positions get liquidation-first; same-step entries do not. | Entry 101, TP 105, candle low 85 (liq 91.4): expected liquidation, balance 990.4 → actual TP at 105, balance **1004**. Tighter SL variant: expected 990.4 → actual **994**. SL beyond bankruptcy: actual fill at 80, insurance 10.9 |
| H-2 | **High** | Protective orders | A stop-loss/take-profit with **no opposing position** executes as an entry and opens an unintended position. | Flat account, sell TP trigger 105: expected cancel, no position → actual **short 1 @ 105**, margin 105. Bracket with an untraded stop-limit: TP opens a short while the entry is still resting |
| M-1 | **Medium** | Partial closes / protect | A clamped reduce-only order keeps its original `qty` and stays `open`; a reduce-only limit (role `entry`) survives the position close and later closes an unrelated new position. | After the first fill: expected terminal order → actual `open`, qty 20, filled 1. Later new long closed by the spent order: expected open, equity 1007 → actual flat, balance **1006** |
| M-2 | **Medium** | Reversals | `reversePosition` is not atomic: it closes the position first and can fail to reopen (spot always; wiped-out perp), leaving the account flat while returning failure. | Spot: expected refusal with position intact → actual position **1 → 0** and `ok:false`. Perp 10 USDT: actual position 0, balance 0, `ok:false` |
| M-3 | **Medium** | Margin usage | Resting-order validation uses the last price while the reservation uses the trigger/limit price, so a placed order can leave `available` negative and then fail to fill. | 100 USDT, buy-stop 9 @ trigger 200, 10×: expected reject or available ≥ 0 → actual available **−80**, order later rejected at the fill |
| M-4 | **Medium** | Duplicate candles | A triggered stop-limit fills when the **same** candle/timestamp is applied twice, violating the documented "later step only" rule and the engine's own idempotency expectation. | First advance: no fill. Same candle again: expected no fill → actual **buy 1 @ 102**, equity 1006 |
| M-5 | **Medium** | Funding / wallet | `applyFunding` deducts the full payment from `balance` without any available-margin check or cap; the wallet and equity can go negative. | 100 USDT, 9 @ 100 at 10×, 15 % funding: expected balance ≥ 0 → actual balance **−35**, available **−125** |
| L-1 | Low | NaN handling | A NaN `bar.mark.high/low` poisons `Math.max/min` in `liquidate`, silently disabling liquidation for the whole candle. | Long 1 @ 100, 10× (liq 90.45), candle low 85 with a NaN mark: expected liquidation at 90.5, balance 990.5 → actual position survives, equity **986** |
| L-2 | Low | Timestamps / NaN | A non-finite `now` on `place` is accepted; it poisons `state.updatedAt` and the order/fill timestamps permanently (JSON serialises them as `null`). | `place({ now: NaN })`: expected reject/fallback → actual `updatedAt` **NaN**, JSON `null` |
| L-3 | Low | Liquidation numerics | The liquidation fill is rounded to the **nearest** tick, which can be better than bankruptcy and even outside the candle's range. | Tick 0.5, raw liq 90.4523, candle low 90.45: expected fill ≤ 90.4523 (tick-down 90.0) → actual **90.5**, balance 990.5 vs 990.0 |

The four highest-impact issues are C-1 (wallet can go negative), H-1 (the liquidation-first guarantee is not applied to positions opened inside a candle), H-2 (a protective order can open exposure), and M-1/M-2 (order/position lifecycle around partial closes and reversals).

---

## 1. Method

1. **Read the implementation end-to-end**: `engine.ts` (all 1,565 lines), `types.ts`, `store.ts`, `replay-session.ts`, `replay-feed.ts`, the desk and `App.svelte` replay wiring, `PositionsTable.svelte`/`OrderTicket.svelte` placement paths, and `backtest/engine.ts`.
2. **Read the documented rules** in `docs/paper-trading.md` (§3 accounting, §4 price selection, §5 order types, §6 margin/liquidation and the documented intrabar precedence, §13 limitations, §15 verification claims).
3. **Compiled the engine outside the repository** with the repo's TypeScript (`tsc --module commonjs --outDir %TEMP%\hc-review\build`), so the exact source could be driven from a plain Node process without modifying or building the app.
4. **Wrote an independent harness** (`%TEMP%\hc-review\adversarial.cjs`, reproduced in Appendix B) that constructs the engine, runs 20 targeted scenarios plus 5 controls, and computes every expected number **from first principles** (its own liquidation formula, tick arithmetic, fee arithmetic and balance identities). The engine's own `liquidationPriceFor`, `roundPrice`, etc. are **not** used to produce expected values.
5. **Ran the existing suites** (189 tests across the five files) to prove the defects are coverage gaps, not known failures. All pass at `6b4f108`.
6. **Verified reachability** separately: the UI ticket exposes a `take-profit`/`stop-loss` type and a reduce-only toggle (blocked while flat), the Reverse button is rendered for every position (including spot), and no UI code clamps an order quantity to `estimate.maxQty`.

### Independent formulas used for expected values

- long liquidation price: `(qty·entry − margin) / (qty·(1 − mmr))`
- short liquidation price: `(qty·entry + margin) / (qty·(1 + mmr))`
- isolated margin: `qty·entry / leverage`
- fee: `notional · bps / 10 000`
- realised PnL: `(exit − entry)·qty·direction`
- wallet identity on a closing fill: `Δbalance = realisedPnl − fee + insuranceAbsorbed` (where `insuranceAbsorbed` is the positive absorbed amount; equivalently `Δbalance = floored = realisedPnl − fee − absorbed` with `absorbed ≤ 0`)

All scenario configs use `makerFeeBps = takerFeeBps = slippageBps = 0` unless fees are the point of the scenario, `maintenanceMarginRate = 0.005`, `tickSize = 0.1` (except L-3), `stepSize = 0.001`, and a 1 000 USDT account unless stated. The base market is `binance:perp:BTCUSDT`.

---

## 2. Direct answer: does the liquidation-first phase still behave conservatively when a candle opens a position and reaches its thresholds?

**It depends on where the position came from, and the answer is "no" for positions opened inside `advance`.**

`runPhases` (`engine.ts:1082-1103`) is:

```ts
const orders = this.openOrders().filter((order) => order.instrument.key === instrument.key)
this.liquidate(instrument, bar, high, low, time)          // 1. pre-existing positions
for (const order of orders)                               // 2. entry stops / stop-limits
  if (order.role === 'entry' && (order.type === 'stop-market' || order.type === 'stop-limit'))
    this.advanceConditional(order, bar, high, low, time)
for (const order of orders) if (order.role === 'entry' && order.type === 'limit')
  this.advanceLimit(order, bar, high, low, time)          // 3. resting entry limits
for (const order of orders) if (order.role === 'stop-loss')
  this.advanceProtective(order, bar, high, low, time)     // 4. stop-loss
for (const order of orders) if (order.role === 'take-profit')
  this.advanceProtective(order, bar, high, low, time)     // 5. take-profit
this.liquidate(instrument, bar, high, low, time)          // 6. sweep for positions opened by this step
```

- **Positions that exist before the step** (including every backtester entry, because the backtester places the entry at the candle open *before* calling `advance` — `backtest/engine.ts:598-660, 700-722`) are liquidated in phase 1, before any protective order. That is correct and conservative; control C1 confirms it (entry stop 101, candle low 85 → liquidation at 91.4, balance 990.4).
- **Positions opened inside the step** by a resting entry stop or entry limit only exist from phase 2/3 onward, so the phase-1 liquidation cannot see them. The dedicated sweep for them is **phase 6, after phases 4 and 5**. If the same candle also reaches the position's stop-loss or take-profit, the protective order consumes the position first and the sweep has nothing left to liquidate.
- Consequences, all measured (see H-1):
  - A pre-placed take-profit **rescues** a position that should have been liquidated: 1004 instead of 990.4.
  - A normal (tighter-than-liquidation) stop-loss books a loss of 6 instead of the conservative 9.6.
  - A stop-loss placed beyond the bankruptcy price fills **below bankruptcy** (80 against a 91.4 liquidation price), which is an impossible fill, and inflates `insuranceAbsorbed` to 10.9 instead of 0.
- Separately (H-2), a protective order with **no position at all** is executed as an entry: the "take-profit" opens a short. That can also happen in the same candle when a stop-limit entry triggers but is not allowed to fill on the trigger candle (S20).

The fix is to run a liquidation sweep **after the entry phases and before the protective phases**, keeping the existing final sweep for the remainder left by a partial protective close. The regression case is S1 below, which currently gives a profit where a liquidation is required.

---

## 3. Confirmed defects

### C-1 — Critical — A single-fill reversal bypasses the entry margin check and can drive the wallet negative

**Area:** reversals, isolated collateral, margin usage.
**Source:** `src/lib/trading/engine.ts:707-718` (`opposing`/`reduceOnly` clamp), `:732` (`closing`), `:758-766` (the check is skipped when `closing`), `:877-881` + `:885-916` (the remainder opens a new position with no check). Entry points: `:507-526` (market and crossing limit) and `:1105-1121` (a triggered stop-market that reverses).

**Minimal reproduction** (zero fees, mmr 0.005):

```ts
const e = PaperEngine.create('acct', 'perp', 'USDT', 100, zeroFeeConfig)
e.observePrice(inst, { time: T0, price: 100, source: 'last' })
e.place({ instrument: inst, side: 'buy',  type: 'market', qty: 1,  leverage: 10, now: T0 + 1 }) // margin 10, available 90
const r = e.place({ instrument: inst, side: 'sell', type: 'market', qty: 20, leverage: 10, now: T0 + 2 })
// r.ok === true
e.snapshot().available            // -90
e.state.positions[0]              // short 19 @ 100, initialMargin 190
e.advance(inst, bar(T0 + HOUR, 100, 120, 100, 120))
e.snapshot().balance              // -80.5
```

**Independent expected result.** A reversal of 20 units against a long of 1 closes 1 and opens 19 short at 100. The short's isolated margin at 10× is `19 × 100 / 10 = 190`, but the account has only 100 USDT and only 90 free after the existing long. The engine should either reject/clamp the excess to what the account can margin (`available × leverage / price = 9`, or 10 units if the released long margin is counted) or reject the order. With a 10-unit cap: margin 100, short liquidation price `(10·100 + 100)/(10·1.005) = 109.4527 → 109.5`; a candle high of 120 liquidates at 109.5, realising `(109.5 − 100) × 10 × −1 = −95`, so balance `100 − 95 = 5`, available `≥ 0`. If the order is rejected outright, balance stays 100. **Either conservative outcome is non-negative.**

**Actual result.** The sell is accepted as a `reverse` fill; the long closes with realised 0 and the short 19 opens with `initialMargin = 190` and zero verification against the wallet. `available = -90`. The subsequent candle liquidates at 109.5; `realisedPnl = −180.5`, `releasedMargin = 190`, so the isolated loss floor (`max(charged, -190)`) never engages and the wallet is charged the full −180.5: **balance = −80.5, equity = −80.5**. This directly contradicts `docs/paper-trading.md:91-97` ("A position can lose at most the collateral it reserved … the account can never go below zero because of one position") because the "collateral" was never actually reserved from the wallet. The same path is reachable with a crossing limit (S6: available −90) and with a stop-limit that fills into a reversal on a later candle.

**Suggested correction.** Do not skip the entry check for the opening portion of a reversing fill. Either (a) split a reversing fill into a closing fill and an opening fill, each with its own fee and margin validation, or (b) compute `openingQty = max(0, qty − position.qty)` inside `execute`, value it at `finalPrice`, and require `initialMarginFor(openingQty·finalPrice, leverage) + allocatedFee ≤ availableExcluding(order) + releasedMargin + dustEpsilon`, clamping or rejecting otherwise. The same logic must apply to spot sell clamps. Add `available >= -dustEpsilon` and `balance >= 0` as hard post-conditions.

**Proposed regression test** (`trading-correctness.test.ts`):

```ts
it('never opens an unfunded reversal remainder', () => {
  const engine = perp(100)
  engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const result = engine.place({ instrument: instrument(), side: 'sell', type: 'market', qty: 20, leverage: 10, now: T0 + 2 })
  expect(result.ok).toBe(false)                       // or true with a clamped qty
  expect(engine.snapshot().available).toBeGreaterThanOrEqual(-dustEpsilon)
  if (engine.state.positions.length) {
    expect(engine.state.positions[0].initialMargin).toBeLessThanOrEqual(100 + dustEpsilon)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 120, 100, 120))
    expect(engine.snapshot().balance).toBeGreaterThanOrEqual(0)
    expect(engine.snapshot().equity).toBeGreaterThanOrEqual(0)
  }
})
```

Also add the crossing-limit variant (`limitPrice: 99`, qty 20) and a stop-limit variant.

---

### H-1 — High — The liquidation sweep for same-step entries runs after stop-loss/take-profit, so protective orders win over bankruptcy

**Area:** same-candle entry/exit ordering, liquidation precedence, protective orders (the user's specific question).
**Source:** `src/lib/trading/engine.ts:1089-1103`; protective loops `:1096-1099`, final sweep `:1102`. Documented rule: `docs/paper-trading.md:268-273` ("When a candle touches the liquidation price and a take-profit (or a stop-loss), liquidation wins … the protective order is cancelled"). Existing positive coverage only for positions opened *before* the step: `tests/unit/trading-correctness.test.ts:250-273`.

**Minimal reproduction** (S1; zero fees, mmr 0.005, 10×):

```ts
const e = perp(1000)
// resting entry stop and a protective target placed while flat
e.place({ instrument: inst, side: 'buy',  type: 'stop-market', role: 'entry',       qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
e.place({ instrument: inst, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2 })
e.advance(inst, bar(T0 + HOUR, 100, 106, 85, 86))   // entry fills at 101; low 85 breaches liq; high 106 hits TP
```

**Independent expected result.** Entry fills at `max(trigger 101, open 100) = 101`, qty 1, margin `101/10 = 10.1`. Long liquidation price `(101 − 10.1)/0.995 = 91.3567839…`, tick-rounded at the fill to **91.4**. The candle low 85 ≤ 91.35678, so the position is bankrupt. Per the documented precedence, liquidation wins: fill 1 @ 91.4, realised `91.4 − 101 = −9.6`, released margin 10.1, no insurance, **balance 990.4**, TP cancelled. (Control C1 confirms this exact result when no TP is present: liquidation at 91.4, balance 990.4.)

**Actual result.** Phase 5 sees the TP (side sell, `high 106 ≥ 105`) before phase 6, and closes the long at `max(105, open 100) = 105`: realised `+4`, **balance 1004**, TP `filled`, **no liquidation fill at all**. A user-visible profit replaces a liquidation. The same happens with a resting limit entry (S3: entry 95, liq 85.9, low 80 → expected 990.9, actual **1010**) and on the short side (S4: entry 99, liq 108.4, high 115 → expected 990.6, actual **1004**). It is not limited to take-profits:

- **Tighter stop-loss (C3):** entry stop 101, SL sell stop 95, candle low 85. The SL fills at 95 before the sweep: realised −6, balance **994**, whereas the documented liquidation-first rule gives 91.4 and **990.4**. The engine books a loss 3.6 smaller than its own conservative rule.
- **Stop-loss beyond bankruptcy (S2):** entry 101, SL trigger 80, candle low 75. The SL fills at `min(80, open 100) = 80`, realised −21, released margin 10.1, floored to −10.1, `insuranceAbsorbed = 10.9`, balance **989.9**. A fill at 80 is impossible once the bankruptcy price 91.4 has been crossed; the insurance ledger is charged a fictitious 10.9. (The wallet is *over*-charged relative to liquidation, so this variant is conservative for the wallet but wrong in price provenance and insurance accounting.)

**Why it happens.** The final sweep is the only liquidation phase that can see a position created in phases 2/3, and it is sequenced after phases 4/5. `removePosition` cancels the protective order only once the sweep actually runs, so the protective order always gets the first chance.

**Suggested correction.** Move a liquidation sweep between the entry phases and the protective phases:

```ts
// after the entry-limit loop (line 1095), before the stop-loss loop (line 1096)
this.liquidate(instrument, bar, high, low, time)
```

Keep the final sweep at line 1102 for the case where a stop-loss/take-profit **partially** closes the position and the remainder is still beyond bankruptcy. This makes the same-step ordering match the pre-existing-position ordering and the documentation. (Do not reorder only the TP; the SL case is equally wrong.)

**Proposed regression test:**

```ts
it('liquidates a position opened by this candle before its take-profit', () => {
  const engine = perp(1000)
  engine.place({ instrument: instrument(), side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
  const tp = engine.place({ instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2 })
  engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 85, 86))
  const fills = engine.state.fills.filter((f) => f.kind !== 'entry')
  expect(fills).toHaveLength(1)
  expect(fills[0].kind).toBe('liquidation')
  expect(fills[0].price).toBe(91.4)
  expect(engine.snapshot().balance).toBeCloseTo(990.4, 6)
  expect(tp.order.status).toBe('cancelled')
})
```

Add the symmetric limit-entry, short-side, tighter-SL and beyond-bankruptcy-SL variants (S3, S4, C3, S2).

---

### H-2 — High — A protective order with no position executes as an entry and opens an unintended position

**Area:** protective orders, role semantics, order validation.
**Source:** `src/lib/trading/engine.ts:689-807` (`execute` has no `role` check; only `reduceOnly` is guarded at `:708-718`), `:395-549` (`place` accepts a `take-profit`/`stop-loss` role with no position). Documented semantics: `docs/paper-trading.md:194-205`.

**Minimal reproduction** (S19; zero fees):

```ts
const e = perp(1000)                                    // flat
const tp = e.place({ instrument: inst, side: 'sell', type: 'stop-market', role: 'take-profit',
                     qty: 1, triggerPrice: 105, leverage: 1, now: T0 + 1 })  // non-reduceOnly
e.advance(inst, bar(T0 + HOUR, 100, 106, 99, 104))
```

**Independent expected result.** A take-profit is a protective order: with no position to protect it must be cancelled with an explicit reason (exactly as a reduce-only order with no opposing position is cancelled at `engine.ts:708-718`). No position should exist and no fill should be booked.

**Actual result.** Phase 5's `advanceProtective` calls `execute` with `role = 'take-profit'` but `execute` ignores the role. There is no opposing position, so `closing = false` and the sell is treated as an entry: **short 1 @ 105**, `kind: 'entry'`, `initialMargin = 105`, `available = 895`, order `filled`. The account is now short a market it never intended to trade.

**Same defect through a bracket (S20).** Buy stop-limit entry trigger 101 / limit 100, plus a take-profit at 105. The candle opens 100, trades up to 106 and closes 104. The stop-limit **triggers** but is not allowed to fill on the trigger candle (documented), so there is still no position; the take-profit then opens a short 1 @ 105 while the entry order remains resting (`orderMargin = 100`, `available = 795`). When the stop-limit later fills it will close/reverse that short instead of opening the intended long.

**Reachability.** The order ticket exposes a `take-profit`/`stop-loss` type (`OrderTicket.svelte:114-125`) and only blocks the *reduce-only* checkbox while flat (`:215-216`), so a standalone protective order is placed non-reduceOnly. The attached TP/SL fields are safer (`:369-399` places them with `reduceOnly: true` only after the entry has filled), and the backtester always uses `reduceOnly: true` and places protection after the entry (`backtest/engine.ts:535-580`). The defect is therefore the standalone/manual protective path, which the engine API fully allows.

**Suggested correction.** Require an opposing position for any order whose `role !== 'entry'` at execution time; if none exists, cancel it with a reason instead of opening (mirroring the reduce-only branch). Alternatively reject protective roles at placement while flat, or force `reduceOnly` for protective roles. The former also preserves the pre-placed bracket use case: the order rests until a position exists and is cancelled only if its trigger is reached with nothing to protect.

**Proposed regression test:**

```ts
it('never opens a position from a protective order', () => {
  const engine = perp(1000)
  const tp = engine.place({ instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit',
                            qty: 1, triggerPrice: 105, leverage: 1, now: T0 + 1 })
  engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 99, 104))
  expect(engine.state.positions).toHaveLength(0)
  expect(engine.state.fills).toHaveLength(0)
  expect(tp.order.status).toBe('cancelled')
})
```

Add the stop-loss mirror and the S20 stop-limit-bracket variant.

---

### M-1 — Medium — A clamped reduce-only order is never reconciled and can close a later position

**Area:** partial closes, remaining-position protection, reduce-only lifecycle.
**Source:** `src/lib/trading/engine.ts:717` (local `qty` clamp only), `:789-803` (`order.qty`/status update), `:948-958` (`removePosition` cancels only `role !== 'entry'`), `:967-984` (`clipProtectiveOrders` runs only while a position remains and skips role `entry`).

**Minimal reproduction** (S16; zero fees):

```ts
const e = perp(1000)
e.place({ instrument: inst, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })        // long 1 @ 100
const zombie = e.place({ instrument: inst, side: 'sell', type: 'limit', qty: 20, limitPrice: 105,
                         reduceOnly: true, leverage: 10, now: T0 + 2 })
e.advance(inst, bar(T0 + HOUR, 104, 106, 103, 105))   // fill 1, close the long
// zombie.order.status === 'open', qty 20, filledQty 1

e.place({ instrument: inst, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 2 * HOUR }) // new long @ 105
e.advance(inst, bar(T0 + 2 * HOUR, 106, 108, 105, 107))  // the spent order sells 1 @ 106, closing the new long
```

**Independent expected result.** A reduce-only order for 20 units against a position of 1 can only ever fill 1. After that fill the order has performed its entire allowed purpose: it must be **terminal** (either `filled` with `qty` clipped to 1 and `filledQty = 1`, or `cancelled` with "clipped to position size"). The later, unrelated long 1 @ 105 must remain open; at the close 107 it is worth `1005 + 2 = 1007` equity (first close realised +5). The spent order must not fire again.

**Actual result.** After the first fill the order is `status: 'open'`, `qty: 20`, `filledQty: 1`. `removePosition` does not cancel it because its role is `entry` (the ticket maps limit orders to `role: 'entry'` — `OrderTicket.svelte:119`), and `clipProtectiveOrders` is not involved because the position is gone. On the next candle the order's `advanceLimit` runs again (`high 108 ≥ 105`), fills 1 at `max(105, open 106) = 106`, realises +1 and **closes the new long**; the account ends flat with balance **1006** instead of holding a long worth 1007. The order remains open with `filledQty = 2` and can fire on every subsequent position. The same lifecycle bug is visible in control C4 with a reduce-only *market* order (clamped fill 1, but the order still shows `open`, qty 20, filled 1; market orders are inert in `advance`, so the impact there is display/persistence only).

**Suggested correction.** When `execute` clamps `qty` for a reduce-only order, write the clamp back to the order:

```ts
if (order.reduceOnly) {
  if (!opposing || !(position!.qty > 0)) { /* existing cancel */ }
  const clamped = Math.min(qty, position!.qty)
  if (clamped < qty) {
    order.qty = roundQty(instrument, order.filledQty + clamped)   // reconcile the request
    order.reason = 'Reduce-only quantity clipped to the open position.'
  }
  qty = clamped
}
```

Also cancel any remaining reduce-only orders in `removePosition` (treat `order.reduceOnly || order.role !== 'entry'` as protective) as a second line of defence.

**Proposed regression test:**

```ts
it('terminates a reduce-only order clipped to the position', () => {
  const engine = perp(1000)
  engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const zombie = engine.place({ instrument: instrument(), side: 'sell', type: 'limit', qty: 20, limitPrice: 105,
                                reduceOnly: true, leverage: 10, now: T0 + 2 })
  engine.advance(instrument(), bar(T0 + HOUR, 104, 106, 103, 105))
  expect(zombie.order.status).not.toBe('open')
  expect(engine.state.orders.filter((o) => o.status === 'open')).toHaveLength(0)
  expect(engine.state.positions).toHaveLength(0)
  // a new position is not closed by the spent order
  engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 2 * HOUR })
  engine.advance(instrument(), bar(T0 + 2 * HOUR, 106, 108, 105, 107))
  expect(engine.state.positions).toHaveLength(1)
})
```

---

### M-2 — Medium — `reversePosition` is not atomic and can close a position while failing to reopen it

**Area:** reversals, spot/perp mode safety.
**Source:** `src/lib/trading/engine.ts:1426-1453` (close first at `:1432-1442`, return the reopen failure at `:1445-1452`); UI: `src/ui/trading/PositionsTable.svelte:256-265` renders Reverse for every position, regardless of mode.

**Minimal reproduction** (S18):

```ts
// (a) spot: reversal is impossible, but the position is closed first
const spot = PaperEngine.create('acct', 'spot', 'USDT', 1000, zeroFeeConfig)
spot.observePrice(spotInst, { time: T0, price: 100, source: 'last' })
spot.place({ instrument: spotInst, side: 'buy', type: 'market', qty: 1, now: T0 + 1 })
const result = spot.reversePosition(spot.state.positions[0].id, T0 + 2)
// result.ok === false, result.error === 'Spot accounts cannot open short positions.'
// spot.state.positions.length === 0   <-- the position is gone

// (b) perp whose margin was wiped by a gapped close
const p = perp(10)
p.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 }) // margin 10, available 0
p.observePrice(instrument(), { time: T0 + HOUR, price: 50, source: 'last' })                            // no advance
const r = p.reversePosition(p.state.positions[0].id, T0 + HOUR)
// r.ok === false, r.error === 'Insufficient available margin for this fill.'
// p.state.positions.length === 0, balance === 0
```

**Independent expected result.** A reversal is one logical operation: it must either complete (flat → opposite position) or leave the account unchanged. On a spot account, reversal is impossible (`modeAllowsMarket`/spot long-only), so the call must fail **before** closing and the position must remain. In the perp case, the close releases 10 and books the floored loss, leaving `balance 0`; the attempted short 1 @ 50 needs `5` of margin, which cannot fit, so the operation must be refused without closing.

**Actual result.** (a) the reduce-only close succeeds (position 1 → 0), then the non-reduceOnly sell is rejected; the caller sees `ok:false` and the UI displays the engine error (its fallback text is "Reverse rejected"), but the position is already closed. (b) the close succeeds (realised −50 floored to −10, `insuranceAbsorbed = 40`, balance 0), then the reopen is rejected; the account is flat with `ok:false`. In both cases the user loses the position on a reported failure.

**Suggested correction.** Make the reversal atomic. Options, in order of preference:
1. Implement the reversal as a **single reversing order** (side = closing side, qty = position qty, `reduceOnly: false`) and make `execute`/`applyFill` split it into a closing fill and an opening fill, each fee-charged and the opening leg validated as in C-1. Then validation happens before any state changes.
2. Otherwise pre-flight the reopen (account mode, and that the margin at the estimated fill price fits after the close) and refuse before sending the close; or snapshot the engine state and restore it if the second `place` fails.

Add a mode guard in `PositionsTable.svelte` as well (hide Reverse for spot), but the engine fix is the required one.

**Proposed regression test:**

```ts
it('fails a reversal atomically', () => {
  const spot = spotEngine(1000)
  spot.place({ instrument: spotInstrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
  const before = spot.state.positions.length
  const result = spot.reversePosition(spot.state.positions[0].id, 200)
  expect(result?.ok).toBe(false)
  expect(spot.state.positions.length).toBe(before)   // currently 0
})
```

Add the wiped-out perp variant.

---

### M-3 — Medium — Resting-order validation uses the last price while the reservation uses the trigger/limit price

**Area:** margin usage, order reservation.
**Source:** `src/lib/trading/engine.ts:529` (`validateReservation(order, reference.price)`), `:592-611` (validation uses its price argument), `:369-384` (`reservedFor` uses `order.limitPrice`/`order.triggerPrice`).

**Minimal reproduction** (S7; zero fees, 10×):

```ts
const e = perp(100)   // reference 100
const r = e.place({ instrument: inst, side: 'buy', type: 'stop-market', role: 'entry',
                    qty: 9, triggerPrice: 200, leverage: 10, now: T0 + 1 })
// r.ok === true
e.snapshot().orderMargin   // 180
e.snapshot().available     // -80
e.advance(inst, bar(T0 + HOUR, 150, 200, 145, 199))  // trigger reached
// the fill is rejected: margin 180 > availableExcluding (100)
```

**Independent expected result.** The order's own reservation is `9 × 200 / 10 = 180`. With a 100 USDT wallet the order cannot be accepted; the placement must be rejected ("Insufficient available margin", reservation 180 > 100) or the reservation must be the validated `90` (available 10). The same applies to a resting limit placed on the far side of the market (reservation at the limit, validation at the last price).

**Actual result.** `validateReservation` computes `9 × 100 / 10 = 90 ≤ 100` and accepts; `reservedFor` then reserves `9 × 200 / 10 = 180`, so `available = -80`. On the trigger candle `execute` re-checks at the actual fill price and calls `rejectFill` ("Insufficient available margin for this fill"), so the order is accepted, blocks the account with negative available, and then fails. The negative available persists for as long as the order rests and also feeds `snapshot.available`, `marginRatio` and `maxQty`.

**Suggested correction.** Validate against the same price `reservedFor` will use (trigger for stop/stop-limit, limit for limit), plus the fee at that price:

```ts
const reservationPrice = order.type === 'limit'
  ? order.limitPrice
  : order.type === 'stop-limit'
    ? order.limitPrice ?? order.triggerPrice
    : order.triggerPrice
const rejection = this.validateReservation(order, reservationPrice ?? reference.price)
```

or simply validate `this.reservedFor(order) + feeFor(notional, takerFeeBps)`.

**Proposed regression test:**

```ts
it('validates a resting order against the price it reserves', () => {
  const engine = perp(100)
  const result = engine.place({ instrument: instrument(), side: 'buy', type: 'stop-market', role: 'entry',
                                qty: 9, triggerPrice: 200, leverage: 10, now: T0 + 1 })
  expect(result.ok).toBe(false)
  expect(engine.snapshot().available).toBeGreaterThanOrEqual(-dustEpsilon)
})
```

Add the far sell-limit mirror.

---

### M-4 — Medium — Duplicate application of the same candle fills a triggered stop-limit

**Area:** idempotency, stop-limit "next step" rule.
**Source:** `src/lib/trading/engine.ts:1026` (equal timestamps accepted: `bar.timestamp < clock`), `:1107-1111` (a triggered stop-limit is advanced on the next `advance` call regardless of timestamp), docs `docs/paper-trading.md:192` and `:266-267`.

**Minimal reproduction** (S8; zero fees):

```ts
const e = perp(1000)
e.place({ instrument: inst, side: 'buy', type: 'stop-limit', role: 'entry', qty: 1,
          triggerPrice: 105, limitPrice: 106, leverage: 1, now: T0 + 1 })
const candle = bar(T0 + HOUR, 102, 110, 101, 108)
e.advance(inst, candle)
// no fill; order.triggeredAt === T0 + HOUR; clock === T0 + HOUR
e.advance(inst, candle)          // accepted (equal timestamp)
// fill at 102 (min(limit 106, open 102)); long 1, margin 102, available 898, equity 1006
```

**Independent expected result.** A stop-limit may only fill on a **later simulation step**, never on the trigger candle (`docs/paper-trading.md:192`, `:266-267`; `types.ts:157-162`). Re-applying the same candle/timestamp is the same step, so it must not fill; `triggeredAt` stays at `T0 + HOUR` and the order stays open. The engine's own idempotency test (`trading-correctness.test.ts:364-374`) asserts that applying the same candle twice must not double-charge, but it only covers a take-profit that already filled.

**Actual result.** The second `advance` is accepted; `advanceConditional` sees `triggeredAt !== undefined` and immediately calls `advanceLimit` with the same candle. The buy limit's range test passes (`low 101 ≤ 106`) and it fills at `min(106, open 102) = 102`. A brand-new long position appears at the repeated timestamp, equity changes from 1000 to 1006, and the fill is booked. This is a genuine idempotency violation of the engine's public contract.

**Important constraint for the fix.** Equal timestamps are **intentionally** accepted: the replay seed advances the last completed candle and then pins `clock` to the cursor (`replay-session` / `App.svelte:384-389`, tested by `replay-trading.test.ts:125-147`), so the next revealed bar's open time equals the pinned clock. Rejecting `bar.timestamp === clock` wholesale would break replay. The narrow fix is in the stop-limit guard: only advance a triggered stop-limit when the step is strictly later, e.g. `if (order.type === 'stop-limit' && time > order.triggeredAt) this.advanceLimit(...)`. Alternatively track the last processed **bar** timestamp separately from the cursor-pinned clock and reject a bar with the same timestamp and identical OHLC; the trigger-time guard is simpler and sufficient.

**Proposed regression test:**

```ts
it('does not fill a triggered stop-limit on a repeated candle', () => {
  const engine = perp(1000)
  engine.place({ instrument: instrument(), side: 'buy', type: 'stop-limit', role: 'entry', qty: 1,
                 triggerPrice: 105, limitPrice: 106, leverage: 1, now: T0 + 1 })
  const candle = bar(T0 + HOUR, 102, 110, 101, 108)
  engine.advance(instrument(), candle)
  const fills = engine.state.fills.length
  engine.advance(instrument(), candle)
  expect(engine.state.fills.length).toBe(fills)
  expect(engine.state.orders[0].triggeredAt).toBe(T0 + HOUR)
})
```

---

### M-5 — Medium — Funding can overdraw the wallet below zero

**Area:** funding ledger, wallet integrity.
**Source:** `src/lib/trading/engine.ts:1262-1293`, specifically `:1286` (`this.state.balance -= amount`) with no available/margin check and no cap.

**Minimal reproduction** (S13; zero fees):

```ts
const e = perp(100)
e.place({ instrument: inst, side: 'buy', type: 'market', qty: 9, leverage: 10, now: T0 + 1 })
// notional 900, margin 90, balance 100, available 10
e.applyFunding({ time: T0 + 2, rate: 0.15 })   // amount = 9 * mark(100) * 0.15 = 135
// balance -35, equity -35, available -125, position still open
```

**Independent expected result.** A funding payment is a cash debit like a fee. The engine's documented invariant is that the wallet never goes below zero because of a position (`docs/paper-trading.md:91-97`, `:249-252`), and the engine already guards fills against overdrawing (`:756-766`). The funding debit should be capped at what is actually available (balance minus other positions' margins), with any shortfall booked to the insurance ledger or triggering a liquidation; `balance` and `equity` must stay `≥ 0`.

**Actual result.** `amount = 9 × 100 × 0.15 = 135` is subtracted unconditionally: `balance = -35`, `equity = -35`, `available = -125`, the position remains open at margin 90, and `insuranceAbsorbed` stays 0. The negative balance then propagates into `equity`, `netPnl`, drawdown and the persisted account.

**Reachability.** Funding is only booked from caller-supplied verified points (`:1262-1265`); live paper trading never feeds funding, but replay/backtest do. High leverage makes notional much larger than equity, so a large historical rate can overdraw an otherwise healthy account.

**Suggested correction.** Debit `min(amount, availableBalance())` and record the shortfall separately (insurance/`fundingShortfall`), or treat a shortfall as a liquidation trigger. Never let `balance`/`available` become negative.

**Proposed regression test:**

```ts
it('never lets funding overdraw the wallet', () => {
  const engine = perp(100)
  engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 9, leverage: 10, now: T0 + 1 })
  engine.applyFunding({ time: T0 + 2, rate: 0.15 })
  expect(engine.snapshot().balance).toBeGreaterThanOrEqual(0)
  expect(engine.snapshot().equity).toBeGreaterThanOrEqual(0)
})
```

---

### L-1 — Low — A NaN mark high/low silently disables liquidation for the candle

**Area:** NaN handling / mark-series support.
**Source:** `src/lib/trading/engine.ts:1027` (validates `bar.open/high/low/close`, not `bar.mark`), `:1169-1170` (`Math.max(high, bar.mark.high)` / `Math.min(low, bar.mark.low)`).

**Minimal reproduction** (S9; zero fees):

```ts
const e = perp(1000)
e.place({ instrument: inst, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
e.advance(inst, bar(T0 + HOUR, 100, 101, 85, 86, { high: NaN, low: NaN, close: NaN }))
```

**Independent expected result.** The candle low 85 is below the long liquidation price 90.4523, so the position must be liquidated at the tick-rounded 90.5, realising −9.5 and leaving balance 990.5. A malformed mark series must not suppress the candle's own liquidation test; `bar.mark` should be validated or each field guarded.

**Actual result.** `observeMark` refuses the NaN close, but `liquidate` computes `markHigh = Math.max(101, NaN) = NaN` and `markLow = Math.min(85, NaN) = NaN`; both `breached` comparisons are false, so no liquidation occurs. The position survives, marked at the last price 86, with equity **986** and `positionMargin = 10`.

**Reachability.** `PriceBar.mark` is documented (`docs/paper-trading.md:113-114`, `:246-248`) but no current feed constructs it: `toPriceBar` drops `mark` (`replay-feed.ts:13-22`) and no source file builds `bar.mark`, so this path is only reachable from a direct caller/future provider. That does not make the guard optional, because the engine advertises mark-series support.

**Suggested correction.** Extend the `advance` validation to reject non-finite `mark.high/low/close` (or ignore the malformed mark and fall back to candle high/low):

```ts
const markHigh = bar.mark && Number.isFinite(bar.mark.high) ? Math.max(high, bar.mark.high) : high
const markLow  = bar.mark && Number.isFinite(bar.mark.low)  ? Math.min(low,  bar.mark.low)  : low
```

**Proposed regression test:**

```ts
it('ignores a malformed mark series when liquidating', () => {
  const engine = perp(1000)
  engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  engine.advance(instrument(), bar(T0 + HOUR, 100, 101, 85, 86, { high: NaN, low: NaN, close: NaN }))
  expect(engine.state.positions).toHaveLength(0)
  expect(engine.snapshot().balance).toBeCloseTo(990.5, 6)
})
```

---

### L-2 — Low — A non-finite `now` on `place` poisons persisted timestamps

**Area:** timestamp validation / NaN handling.
**Source:** `src/lib/trading/engine.ts:286-288` (`now(explicit)` returns the explicit value unchecked), `:277-279` (`touch` uses `Math.max(updatedAt, time)`), `:397` (`place` uses `now(request.now)`).

**Minimal reproduction** (S10):

```ts
const e = perp(1000)
const r = e.place({ instrument: inst, side: 'buy', type: 'market', qty: 1, leverage: 10, now: Number.NaN })
// r.ok === true
// r.order.createdAt === NaN, e.state.fills[0].time === NaN, e.state.updatedAt === NaN
JSON.parse(JSON.stringify(e.state)).updatedAt   // null
```

**Independent expected result.** `advance` and `tick` both reject non-finite/non-positive timestamps (`:1024-1026`, `:1044-1048`) precisely because a NaN clock disables monotonic guards. `place` should apply the same rule: reject the action or fall back to the simulation clock (`this.state.clock` when positive). No persisted money record should carry a NaN timestamp.

**Actual result.** `NaN` is not nullish, so `now()` returns it; `touch(NaN)` evaluates `Math.max(updatedAt, NaN) = NaN` and permanently poisons `state.updatedAt` (subsequent finite `touch` calls also evaluate `Math.max(NaN, t) = NaN`). The order's `createdAt` and the fill's `time` are NaN too. JSON serialisation writes `null`, which `store.ts` will treat as a malformed/absent field on reload; sorting, journal import and replay cursor comparisons can then misbehave.

**Suggested correction.** Validate in `now()`/`place`: `if (!Number.isFinite(time) || time <= 0) return this.fail(...)` (or use the clock fallback). Make `touch` ignore non-finite times: `if (Number.isFinite(time)) this.state.updatedAt = Math.max(...)`. Apply the same to `fail`, `cancel`, `modify` and `closePosition`.

**Proposed regression test:**

```ts
it('rejects a non-finite action time', () => {
  const engine = perp(1000)
  const result = engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: Number.NaN })
  expect(result.ok).toBe(false)
  expect(Number.isFinite(engine.state.updatedAt)).toBe(true)
  expect(engine.state.fills).toHaveLength(0)
})
```

---

### L-3 — Low — Liquidation fill rounded to the nearest tick can be better than bankruptcy and outside the candle

**Area:** liquidation numerics / tick rounding.
**Source:** `src/lib/trading/engine.ts:1182` (`const price = roundPrice(position.instrument, position.liquidationPrice)`), `:70-75` (`roundToStep` uses `Math.round` for both sides).

**Minimal reproduction** (S17; instrument tick 0.5, zero fees, mmr 0.005, 10×):

```ts
const coarse = { ...instrument(), tickSize: 0.5 }
const e = eng({ instrument: coarse })
e.place({ instrument: coarse, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
e.advance(coarse, bar(T0 + HOUR, 90.45, 90.45, 90.45, 90.45))
```

**Independent expected result.** Entry 100, margin 10, raw liquidation `(100 − 10)/0.995 = 90.452261…`. The candle low 90.45 breaches the raw price, so a liquidation is due. A conservative bankruptcy fill must be **at or below** the raw liquidation price for a long; rounding **down** to the tick gives 90.0, realising −10.0 and leaving balance 990.0. Filling at the raw price would give 990.4523. Either is defensible; filling **above** the liquidation price is not.

**Actual result.** `roundToStep(90.4523, 0.5) = 90.5`, which is **above** the raw liquidation price and **above the candle's low** (90.45). The fill realises `90.5 − 100 = −9.5`, leaving balance **990.5** — 0.5 better than the conservative tick-down and a price the market never traded in that candle. The same nearest-rounding is optimistic for a short when it rounds down.

**Suggested correction.** Round the liquidation fill against the trader: for a long, `floorToStep(liquidationPrice, tickSize)`; for a short, `ceilToStep(liquidationPrice, tickSize)`. Alternatively fill at the unrounded bankruptcy price (it is a synthetic price, not a quoted one) and keep tick alignment only for limits/stops.

**Proposed regression test:**

```ts
it('never fills a liquidation better than the bankruptcy price', () => {
  const coarse = { ...instrument(), tickSize: 0.5 }
  const engine = new PaperEngine(emptyState('acct', 'perp', 'USDT', 1000, config()))
  engine.observePrice(coarse, { time: T0, price: 100, source: 'last' })
  engine.place({ instrument: coarse, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  engine.advance(coarse, bar(T0 + HOUR, 90.45, 90.45, 90.45, 90.45))
  const fill = engine.state.fills.find((f) => f.kind === 'liquidation')!
  expect(fill.price).toBeLessThanOrEqual(90.45226131)
})
```

---

## 4. Non-defects, controls, and documented simulation limitations

These were tested or read specifically to separate real defects from intentional modelling choices.

| Control | Scenario | Result | Verdict |
| --- | --- | --- | --- |
| C1 | Same entry stop 101 with **no** protective order; candle low 85 | Liquidation fill at 91.4, realised −9.6, balance 990.4 | Correct — the sweep does catch a same-step position when no protective order steals the fill |
| C2 | Same entry stop + TP 105; candle low 92 (no liquidation breach) | TP at 105, realised +4, balance 1004 | Correct — both rules agree when bankruptcy is not reached |
| C3 | Same entry stop + SL 95; candle low 85 | SL at 95, balance 994 (liquidation-first would give 990.4) | Defect H-1 (optimistic vs the documented rule) |
| C4 | Reduce-only **market** sell 20 against long 1 | Fill clamped to 1, position closed, but order stays `open` qty 20 filled 1 | Defect M-1 (lifecycle; inert for market orders) |
| C5 | Normal `reversePosition` (two market orders) with 5 bps taker fee | Fees 0.05 + 0.055 + 0.055 = 0.16; realised +10; balance 1009.84; short margin 11; available 998.84 | Correct — the two-order reversal books fees and collateral correctly when the reopen fits |
| S11 | Long 2 @ 100 10×, TP 2 @ 120, partial close 50 % at 110 | Position qty 1, margin 10, TP clipped to qty 1; TP then fills 1 @ 120; realised 10 + 20 = 30; balance 1030; flat | Correct — partial-close margin release and remaining-position protection work |
| S12 | Buy stop-limit 105/106 gapped to open 100; buy stop-market 101 gapped to open 110 | Stop-limit fills at 100 (price improvement), stop-market at 110 (adverse gap) | Correct — documented gap rules |
| S14 | Long 1 @ 100 10×, 5 bps taker, candle low 85 | Liquidation at 90.5, realised −9.5, fee 0.04525, balance 990.40475; identity `1000 − 9.5 − 0.09525` holds; insurance 0 | Correct — liquidation fee and insurance identity reconcile |
| S15 | Full replay ledger, then `resetPracticeEngine(..., true)` | Fills/positions/funding/equity cleared, clock 0, last/mark prices `{}`, balance restored, stale-price placement refused with "No simulated price" | Correct — replay restart isolation |

Additional non-defects / limitations:

- **Transformed chart prices do not leak into fills.** The Heikin-Ashi/Renko/etc. transforms are a display layer (`src/lib/charting/transforms.ts`); the chart capability table marks transformed charts `rawPriceOverlay: false` and the UI explicitly hides simulated levels ("transformed prices are not execution prices", `src/lib/charting/types.ts:322-350`). Replay feeds build `PriceBar`s from the raw `page.candles` (`App.svelte:384, 422` → `replay-feed.ts:13-22`), `toPriceBar` carries only `open/high/low/close/volume`, and `TradingDesk.onTick/observeStats/observeMark` refuse replay accounts (`desk.svelte.ts:461-498`). No code path passes a transformed bar to `advance`/`place`. This is a non-defect.
- **Futures contract multiplier is an assumption, not currently a bug.** `contractSize` is copied into the frozen snapshot (`store.ts:70`) but never read by `engine.ts`: notional, margin, fees, PnL and liquidation all use `qty × price`. That is correct **only because** the exchange adapters normalize sizes to base-asset units (`docs/exchanges.md:100-102`; Gate `quanto_multiplier`, OKX `ctVal`, MEXC, Deribit inverse, etc. are all converted; Binance/Bybit linear sizes are already base). Kraken Futures is the one venue where `contractSize` is passed through from the venue (`kraken-futures.ts:196-199`) and the size fields were not independently verified against live data in this review. Treat "qty is base units" as a documented engine contract; if a future adapter ever supplies contract-denominated sizes, every monetary value is wrong by `contractSize`. Recommend an assertion or normalization at the snapshot boundary and a line in `docs/paper-trading.md`.
- **Equal timestamps in `advance` are intentional.** The replay cursor pins `clock` to the cursor, and the next revealed bar opens at exactly that timestamp (`App.svelte:384-389`; `replay-trading.test.ts:125-147`). Do not "fix" idempotency by rejecting `bar.timestamp === clock`; fix the stop-limit step comparison (M-4).
- **`orderId: 'liquidation'` sentinel.** Every liquidation fill shares `orderId: 'liquidation'` and no `Order` record is pushed. Fill ids are unique and no consumer groups by `orderId` (grep found only the assignment), so this is an observation, not a defect; a future journal/report grouping by `orderId` would conflate liquidations.
- **Perp `orderMargin` excludes the entry fee.** Placement validates `margin + fee` (`validateReservation:607`), but `reservedFor` returns margin only (`:383`), so the displayed `orderMargin`/`available` understate the fee reservation. The fill-time check prevents negative available (except C-1), but two resting orders can make the second fill reject. Documentation/display nuance, not counted as a confirmed defect.
- **`maintenanceMarginRate` clamp asymmetry.** `liquidationPriceFor` clamps mmr to `[0, 0.9]` (`:120`) while `refreshPosition` computes `maintenanceMargin` with the raw config (`:993`). The UI clamps to `[0, 0.5]` (`desk.svelte.ts:updateConfig`), so this is not reachable through the UI; noted as a robustness observation.
- **Backtester determinism.** `backtest.test.ts` includes "is deterministic for identical input" (41 tests pass) and `trading-correctness.test.ts` covers it too. The backtester's entries are market-at-open placed **before** `advance`, so they get phase-1 liquidation precedence and are not affected by H-1. The engine's `emptyState` does stamp `createdAt/updatedAt = Date.now()`, but the backtest result does not include those fields; the financial result is deterministic.
- **Display price source does not move fills.** `executionQuote` ignores `config.priceSource` (`:306-317`); the existing tests at `trading-correctness.test.ts:472-519` and the S1-independent run confirm identical fills for `last` vs `mark` preferences. Non-defect.

---

## 5. Why the existing tests missed these

The suites are strong on the documented happy paths, but each defect sits in a gap between two tested behaviours:

| Defect | Existing coverage | Gap |
| --- | --- | --- |
| C-1 | `paper-trading.test.ts:427-439` reverses with ample margin; `trading-correctness.test.ts:1108-1185` random sweep uses qty ≤ 0.01 on a 5 000 balance | No reversal whose new leg exceeds free margin; no negative-wallet assertion after liquidation of a reversed position |
| H-1 | `trading-correctness.test.ts:250-273` liquidation-first only for positions **already open**; `:233-243` SL-first when both levels are touched on an open position | No entry stop/limit that fills *during* the same candle and then reaches both its protective level and liquidation |
| H-2 | Attached protective orders are always `reduceOnly` (`OrderTicket.svelte:382-392`; backtest `:551-576`) | No standalone protective order placed while flat |
| M-1 | `paper-trading.test.ts:441-452` checks `filledQty` of a clamped market order but not `status`; no re-entry afterwards | No reduce-only **limit** that survives the position close and fires on a later position |
| M-2 | `paper-trading.test.ts:415-425` reverses a healthy position | No spot reverse, no failed reopen |
| M-3 | `paper-trading.test.ts:201-227` rests a limit close to the market | No order whose trigger/limit is far from the last price |
| M-4 | `trading-correctness.test.ts:364-374` applies the same candle twice but only after a TP already filled | No triggered stop-limit on the repeated candle |
| M-5 | Funding tests (`paper-trading.test.ts:619-659`) use small rates on large balances | No funding larger than free margin |
| L-1 | No test constructs `bar.mark` anywhere in the repository | The documented mark-series path is untested |
| L-2 | Timestamp tests cover `advance`/`tick` (`trading-correctness.test.ts:561-581`) | No non-finite `place({ now })` |
| L-3 | Liquidation tests use tick 0.1 and prices where nearest rounding happens to be conservative (`trading-correctness.test.ts:1083-1092`) | No coarse tick / round-up case |

---

## 6. Recommended priority

1. **C-1** — fix the reversal margin bypass first; it is the only finding that can take the wallet below zero through ordinary order entry, and it is a one-line guard away from being safe.
2. **H-1** — move the same-step liquidation sweep before the protective phases; this restores the documented conservative guarantee and the consistency between pre-existing and same-step positions.
3. **H-2** — refuse to execute a protective order with no opposing position; the current behaviour opens exposure from a "close" order.
4. **M-1/M-2** — reconcile clamped reduce-only orders and make `reversePosition` atomic; both are order-lifecycle bugs that can surprise a user with a position they did not intend to open or close.
5. **M-3/M-4/M-5** — validation/reservation consistency, the stop-limit step guard, and the funding cap.
6. **L-1/L-2/L-3** — defensive NaN/timestamp guards and side-aware liquidation rounding.

---

## Appendix A — Exact commands

All commands were run from `C:\Users\koray\Documents\heartchart-charting` (the worktree at `6b4f108`) on Windows, using the portable Node `C:\Users\koray\AppData\Local\heartchart-tools\node-v22.23.5-win-x64\node.exe` (the `node` on `PATH` is v21.6.1 and cannot run Vitest 4's `node:util.styleText` dependency).

```powershell
# 0. Checkpoint / cleanliness
git rev-parse --abbrev-ref HEAD            # feature/advanced-charting
git rev-parse HEAD                         # 6b4f1083063dd24b3028ca36fad29e57e34b134b
git diff --name-only -- src/lib/trading docs/paper-trading.md tests/unit/trading-correctness.test.ts tests/unit/paper-trading.test.ts tests/unit/replay-trading.test.ts
# (empty: trading engine, docs and the named suites are unmodified)

# 1. Compile the engine outside the repo (CommonJS, so Node can require the
#    extensionless TS imports without touching the repo build)
$env:TEMP = 'C:\Users\koray\AppData\Local\Temp'
node node_modules/typescript/bin/tsc --ignoreConfig --module commonjs --target es2022 `
  --moduleResolution node --skipLibCheck --esModuleInterop --ignoreDeprecations 6.0 `
  --outDir "$env:TEMP\hc-review\build" --rootDir . `
  src/lib/trading/engine.ts src/lib/trading/replay-session.ts

# 2. Run the independent adversarial harness (20 scenarios + 5 controls)
node "$env:TEMP\hc-review\adversarial.cjs"      # writes adversarial.json and prints JSON

# 3. Generate the compact results table used in Appendix C
node "$env:TEMP\hc-review\table.cjs"

# 4. Existing suites (baseline: all pass)
node node_modules/vitest/vitest.mjs run tests/unit/trading-correctness.test.ts
node node_modules/vitest/vitest.mjs run tests/unit/paper-trading.test.ts tests/unit/replay-trading.test.ts
node node_modules/vitest/vitest.mjs run tests/unit/backtest.test.ts tests/unit/trading-persistence.test.ts
```

Observed suite results:

```text
tests/unit/trading-correctness.test.ts                  64 passed
tests/unit/paper-trading.test.ts + replay-trading.test.ts 53 + 11 passed
tests/unit/backtest.test.ts + trading-persistence.test.ts 41 + 20 passed
Total: 189 passed, 0 failed
```

---

## Appendix B — Independent harness (exact script)

The script below is byte-for-byte the one that produced the numbers in this document (it writes `adversarial.json` next to itself and then prints the same JSON). It lives outside the repository; the only repository write in this review is this document.

```js
/**
 * Independent adversarial numerical review harness for the Heartchart paper engine.
 * Runs the compiled engine from %TEMP%\hc-review\build (source at checkpoint 6b4f108).
 * Expected values are computed here from first principles; the engine's own
 * rounding/liquidation helpers are NOT used for expected numbers.
 */
const { PaperEngine } = require('./build/src/lib/trading/engine.js')
const { defaultTradingConfig } = require('./build/src/lib/trading/types.js')
const { resetPracticeEngine } = require('./build/src/lib/trading/replay-session.js')

const HOUR = 3_600_000
const T0 = Date.UTC(2024, 2, 1, 12)
const INST = {
  key: 'binance:perp:BTCUSDT', exchange: 'binance', type: 'perp', symbol: 'BTCUSDT',
  base: 'BTC', quote: 'USDT', display: 'BTC/USDT', tickSize: 0.1, stepSize: 0.001,
  pricePrecision: 1, sizePrecision: 3, contractSize: 1, maxLeverage: 50, fundingIntervalHours: 8,
}
const cfg = (o = {}) => ({
  ...defaultTradingConfig, makerFeeBps: 0, takerFeeBps: 0, slippageBps: 0,
  maintenanceMarginRate: 0.005, ...o,
})
const eng = ({ balance = 1000, mode = 'perp', over = {}, price = 100, instrument = INST } = {}) => {
  const e = PaperEngine.create('acct', mode, 'USDT', balance, cfg(over))
  e.observePrice(instrument, { time: T0, price, source: 'last' })
  return e
}
const bar = (ts, o, h, l, c, mark) => ({ timestamp: ts, open: o, high: h, low: l, close: c, ...(mark ? { mark } : {}) })
const usd = (v) => (Math.round(v * 1e8) / 1e8)
// Independent tick rounding (tick 0.1), matching a nearest-tick fill.
const tick = (v) => usd(Math.round(v / 0.1) * 0.1)
const liqPx = (side, qty, entry, margin, mmr = 0.005) =>
  side === 'long'
    ? (qty * entry - margin) / (qty * (1 - mmr))
    : (qty * entry + margin) / (qty * (1 + mmr))
const fillSummary = (e) => e.state.fills.map((f) => ({
  kind: f.kind, side: f.side, price: f.price, qty: f.qty, fee: usd(f.fee),
  realizedPnl: usd(f.realizedPnl), insuranceAbsorbed: f.insuranceAbsorbed === undefined ? 0 : usd(f.insuranceAbsorbed),
}))
const stateSummary = (e) => {
  const s = e.snapshot()
  return {
    balance: usd(s.balance), equity: usd(s.equity), available: usd(s.available),
    positionMargin: usd(s.positionMargin), orderMargin: usd(s.orderMargin),
    realizedPnl: usd(s.realizedPnl), fees: usd(s.fees), insuranceAbsorbed: usd(s.insuranceAbsorbed),
    positions: e.state.positions.map((p) => ({ side: p.side, qty: p.qty, entry: p.entryPrice, margin: usd(p.initialMargin), liq: usd(p.liquidationPrice) })),
    orders: e.state.orders.map((o) => ({ id: o.id, type: o.type, role: o.role, status: o.status, qty: o.qty, filledQty: o.filledQty, filled: o.status === 'filled' })),
  }
}
const results = {}
function scenario(name, expected, actual, note) {
  results[name] = { expected, actual, note }
}

// ---------------------------------------------------------------------------
// S1. Same candle: new entry-stop position + TP trigger + liquidation breach.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  const entry = e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
  const tp = e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 85, 86))
  const entryPx = Math.max(101, 100)
  const margin = (1 * entryPx) / 10
  const liq = tick(liqPx('long', 1, entryPx, margin))
  const liqLoss = liq - entryPx
  scenario('S1_same_candle_entry_stop_TP_vs_liquidation', {
    placementOk: [entry.ok, tp.ok],
    conservativeFillKind: 'liquidation', conservativeFillPrice: liq,
    conservativeBalance: usd(1000 + liqLoss), conservativeTpStatus: 'cancelled',
    why: `entry ${entryPx}, margin ${margin}, liq ${usd(liqPx('long',1,entryPx,margin))} -> tick ${liq}, candle low 85 <= liq`,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S2. Same candle: new entry-stop position + stop-loss beyond bankruptcy.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'stop-loss', qty: 1, triggerPrice: 80, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 75, 76))
  const entryPx = 101, margin = 10.1, liq = tick(liqPx('long', 1, entryPx, margin))
  scenario('S2_same_candle_entry_stop_SL_beyond_liquidation', {
    conservativeFillKind: 'liquidation', conservativeFillPrice: liq,
    conservativeBalance: usd(1000 + (liq - entryPx)), conservativeInsurance: 0,
    why: `liq ${liq} is above the SL trigger 80; liquidation must win`,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S3. Same candle: new *limit* entry position + TP + liquidation breach.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'limit', role: 'entry', qty: 1, limitPrice: 95, leverage: 10, now: T0 + 1 })
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 80, 81))
  const entryPx = Math.min(95, 100), margin = 9.5, liq = tick(liqPx('long', 1, entryPx, margin))
  scenario('S3_same_candle_entry_limit_TP_vs_liquidation', {
    conservativeFillKind: 'liquidation', conservativeFillPrice: liq,
    conservativeBalance: usd(1000 + (liq - entryPx)), conservativeTpStatus: 'cancelled',
    why: `limit fills at ${entryPx}, liq ${liq}, candle low 80 <= liq`,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S4. Same defect on the short side.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 99, leverage: 10, now: T0 + 1 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 95, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 115, 94, 114))
  const entryPx = Math.min(99, 100), margin = 9.9, liq = tick(liqPx('short', 1, entryPx, margin))
  scenario('S4_same_candle_short_entry_TP_vs_liquidation', {
    conservativeFillKind: 'liquidation', conservativeFillPrice: liq,
    conservativeBalance: usd(1000 + (entryPx - liq)), conservativeTpStatus: 'cancelled',
    why: `entry ${entryPx}, liq ${liq}, candle high 115 >= liq`,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S5. Market-order reversal opens an unfunded remainder (no margin check).
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 100 })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const before = stateSummary(e)
  const rev = e.place({ instrument: INST, side: 'sell', type: 'market', qty: 20, leverage: 10, now: T0 + 2 })
  const afterRev = stateSummary(e)
  const revQty = 19, margin = 190, entryPx = 100
  const liq = tick(liqPx('short', revQty, entryPx, margin))
  e.advance(INST, bar(T0 + HOUR, 100, 120, 100, 120))
  // Correct cap: the maximum short the 100 balance can margin at 10x is 10 units.
  const cappedLiq = tick(liqPx('short', 10, 100, 100))
  scenario('S5_market_reversal_opens_unfunded_remainder', {
    placementAcceptedBeforeReversal: before.available,
    correctReversal: 'reject the excess (or cap to 10 units): available must stay >= 0',
    correctBalanceAfterLiquidationIfCappedTo10: usd(100 + (100 - cappedLiq) * 10),
    correctAvailableAtAllTimes: '>= 0',
  }, {
    reversalOk: rev.ok, afterReversal: afterRev,
    afterLiquidation: { ...stateSummary(e), fills: fillSummary(e) },
    note: `short ${revQty} opened with margin ${margin} on a 100 balance; liquidation at ${liq}`,
  })
}

// ---------------------------------------------------------------------------
// S6. Crossing limit that reverses takes the same unchecked path.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 100 })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const rev = e.place({ instrument: INST, side: 'sell', type: 'limit', qty: 20, limitPrice: 99, leverage: 10, now: T0 + 2 })
  scenario('S6_crossing_limit_reversal_unchecked', {
    correct: 'reject or cap the 19-unit short remainder; available >= 0',
  }, { reversalOk: rev.ok, reversalFillPrice: rev.order.avgFillPrice, ...stateSummary(e) })
}

// ---------------------------------------------------------------------------
// S7. Resting buy-stop reserves at trigger while placement validated at last.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 100 })
  const r = e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 9, triggerPrice: 200, leverage: 10, now: T0 + 1 })
  const afterPlace = stateSummary(e)
  const adv = e.advance(INST, bar(T0 + HOUR, 150, 200, 145, 199))
  scenario('S7_resting_buy_stop_over_reserves', {
    placement: 'reject: reservation 180 > 100 available (or reserve 90 and available 10)',
    availableAfterPlace: '>= 0',
  }, {
    placementOk: r.ok, afterPlace,
    fillAttempt: { advanced: adv, ...stateSummary(e), fills: fillSummary(e) },
  })
}

// ---------------------------------------------------------------------------
// S8. Duplicate candle: a triggered stop-limit fills on the repeated timestamp.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-limit', role: 'entry', qty: 1, triggerPrice: 105, limitPrice: 106, leverage: 1, now: T0 + 1 })
  const candle = bar(T0 + HOUR, 102, 110, 101, 108)
  e.advance(INST, candle)
  const afterFirst = { fills: fillSummary(e), triggeredAt: e.state.orders[0].triggeredAt, clock: e.state.clock }
  const accepted = e.advance(INST, candle)
  scenario('S8_duplicate_candle_fills_stop_limit', {
    secondAdvance: 'reject the duplicate timestamp (clock is monotonic)',
    fillsAfterSecond: 'none; triggered stop-limit may only fill on a later step',
  }, { afterFirst, duplicateAccepted: accepted, afterSecond: { ...stateSummary(e), fills: fillSummary(e) } })
}

// ---------------------------------------------------------------------------
// S9. A NaN mark high/low silently disables liquidation for the whole candle.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const liq = tick(liqPx('long', 1, 100, 10))
  const ok = e.advance(INST, bar(T0 + HOUR, 100, 101, 85, 86, { high: NaN, low: NaN, close: NaN }))
  scenario('S9_nan_mark_disables_liquidation', {
    correct: `liquidate at ${liq} despite the malformed mark series (reject/ignore it)`,
    correctBalance: usd(1000 + (liq - 100)),
  }, { advanceAccepted: ok, ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S10. NaN `now` on place poisons the persisted updatedAt.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  const r = e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: Number.NaN })
  scenario('S10_nan_place_time_poisons_updatedAt', {
    correct: 'reject the timestamp or fall back to the simulation clock',
  }, {
    ok: r.ok, orderCreatedAt: r.order.createdAt, fillTime: e.state.fills[0]?.time,
    updatedAt: e.state.updatedAt, updatedAtIsFinite: Number.isFinite(e.state.updatedAt),
    jsonUpdatedAt: JSON.parse(JSON.stringify(e.state)).updatedAt,
  })
}

// ---------------------------------------------------------------------------
// S11. Partial close clips remaining protection (expected-correct control).
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  const pos = e.place({ instrument: INST, side: 'buy', type: 'market', qty: 2, leverage: 10, now: T0 + 1 }).order
  const p = e.state.positions[0]
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 2, triggerPrice: 120, reduceOnly: true, parentPositionId: p.id, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 110, 110, 110, 110))
  e.closePosition(p.id, 0.5, T0 + 2 * HOUR)
  const afterPartial = { qty: e.state.positions[0]?.qty, margin: usd(e.state.positions[0]?.initialMargin ?? 0), tpQty: e.state.orders.find((o) => o.role === 'take-profit').qty }
  e.advance(INST, bar(T0 + 2 * HOUR, 115, 125, 114, 121))
  scenario('S11_partial_close_clips_remaining_protection', {
    afterPartial: { qty: 1, margin: 10, tpQty: 1 },
    finalRealized: 30, finalBalance: 1030, positionClosed: true,
    note: `partial close at 110 (+10) then clipped TP sells 1 at 120 (+20)`,
  }, { afterPartial, ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S12. Stop-limit and stop-market gap behaviour (expected-correct control).
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-limit', role: 'entry', qty: 1, triggerPrice: 105, limitPrice: 106, leverage: 1, now: T0 + 1 })
  e.advance(INST, bar(T0 + HOUR, 102, 110, 101, 108))
  e.advance(INST, bar(T0 + 2 * HOUR, 100, 105, 99, 104))
  const stopLimitFill = e.state.fills.at(-1)?.price

  const g = eng({ balance: 1000 })
  g.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 1, now: T0 + 1 })
  g.advance(INST, bar(T0 + HOUR, 110, 112, 108, 111))
  const stopMarketFill = g.state.fills.at(-1)?.price
  scenario('S12_stop_limit_and_stop_market_gaps', {
    stopLimitFillAfterBetterGapOpen: 100,
    stopMarketFillOnGapOpen: 110,
  }, { stopLimitFill, stopMarketFill })
}

// ---------------------------------------------------------------------------
// S13. Funding can overdraw the wallet (no cap, no margin check).
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 100 })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 9, leverage: 10, now: T0 + 1 })
  const before = stateSummary(e)
  e.applyFunding({ time: T0 + 2, rate: 0.15 })
  scenario('S13_funding_can_overdraw_wallet', {
    correct: 'debit available/margin only, or liquidate; balance and equity must stay >= 0',
    expectedAmount: usd(9 * 100 * 0.15),
  }, { before, after: { ...stateSummary(e), funding: e.state.funding.map((f) => ({ amount: usd(f.amount), rate: f.rate })) } })
}

// ---------------------------------------------------------------------------
// S14. Normal liquidation with fees: ledger identity control case.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000, over: { takerFeeBps: 5 } })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const entryFee = usd(100 * 0.0005)
  e.advance(INST, bar(T0 + HOUR, 95, 95, 85, 86))
  const liq = tick(liqPx('long', 1, 100, 10))
  const realized = usd(liq - 100)
  const liqFee = usd(liq * 0.0005)
  const s = e.snapshot()
  scenario('S14_liquidation_fee_ledger_identity', {
    fillKind: 'liquidation', fillPrice: liq, realizedPnl: realized, liquidationFee: liqFee,
    balance: usd(1000 + entryFee * -1 + realized - liqFee), insurance: 0,
    identity: 'balance = start + realizedPnl - fees + insuranceAbsorbed',
  }, {
    balance: usd(s.balance), realizedPnl: usd(s.realizedPnl), fees: usd(s.fees),
    insuranceAbsorbed: usd(s.insuranceAbsorbed),
    identityLhs: usd(1000 + s.realizedPnl - s.fees + s.insuranceAbsorbed),
    fills: fillSummary(e),
  })
}

// ---------------------------------------------------------------------------
// S15. Replay restart clears the ledger, prices and clock.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 10000 })
  e.advance(INST, bar(T0, 100, 100, 100, 100))
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 1, now: T0 + 1 })
  e.applyFunding({ time: T0 + 2, rate: 0.001 })
  e.advance(INST, bar(T0 + HOUR, 120, 130, 110, 125))
  const before = { fills: e.state.fills.length, positions: e.state.positions.length, funding: e.state.funding.length, equity: e.state.equity.length, clock: e.state.clock, lastPrices: Object.keys(e.state.lastPrices).length, balance: usd(e.state.balance) }
  resetPracticeEngine(e, 10000, true)
  const after = { fills: e.state.fills.length, positions: e.state.positions.length, funding: e.state.funding.length, equity: e.state.equity.length, clock: e.state.clock, lastPrices: Object.keys(e.state.lastPrices).length, markPrices: Object.keys(e.state.markPrices).length, balance: usd(e.state.balance) }
  const refused = e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 1, now: T0 })
  scenario('S15_replay_restart_isolation', {
    after: { fills: 0, positions: 0, funding: 0, equity: 0, clock: 0, lastPrices: 0, markPrices: 0, balance: 10000 },
    stalePricePlacement: 'refused with "No simulated price"',
  }, { before, after, stalePlacementOk: refused.ok, stalePlacementError: refused.error })
}

// ---------------------------------------------------------------------------
// S/series controls: isolate the cause of the same-step ordering defect.
// ---------------------------------------------------------------------------
{
  // Control C1: the same entry stop with no protective order does liquidate.
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 85, 86))
  scenario('C1_control_entry_stop_no_protection_liquidates', {
    fillKind: 'liquidation', fillPrice: 91.4, balance: 990.4,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}
{
  // Control C2: liquidation not breached -> TP fill is correct for both rules.
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 92, 104))
  scenario('C2_control_same_step_TP_without_liq_breach', {
    fillKind: 'reduce', fillPrice: 105, realizedPnl: 4, balance: 1004,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}
{
  // Control C3: a normal (tighter-than-liq) SL on a same-step entry is taken
  // before bankruptcy, i.e. a SMALLER loss than the documented conservative rule.
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-market', role: 'entry', qty: 1, triggerPrice: 101, leverage: 10, now: T0 + 1 })
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'stop-loss', qty: 1, triggerPrice: 95, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 85, 86))
  scenario('C3_control_same_step_SL_tighter_than_liq', {
    conservativeRule: 'liquidation wins: fill 91.4, balance 990.4',
    actualRule: 'stop-loss before sweep: fill 95, balance 994 (3.6 better than conservative)',
  }, { ...stateSummary(e), fills: fillSummary(e) })
}
{
  // Control C4: reduce-only clamps the same oversized sell safely.
  const e = eng({ balance: 100 })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const p = e.state.positions[0]
  const r = e.place({ instrument: INST, side: 'sell', type: 'market', qty: 20, reduceOnly: true, parentPositionId: p.id, leverage: 10, now: T0 + 2 })
  scenario('C4_control_reduce_only_clamps_oversized_sell', {
    filledQty: 1, positions: 0, available: 100,
  }, { ok: r.ok, ...stateSummary(e) })
}

// ---------------------------------------------------------------------------
// S16. A clamped reduce-only LIMIT order stays open and later closes an
// unrelated new position (its qty/filledQty are never reconciled).
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const zombie = e.place({ instrument: INST, side: 'sell', type: 'limit', qty: 20, limitPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 104, 106, 103, 105))
  const afterFirstFill = {
    orderStatus: zombie.order.status, orderQty: zombie.order.qty, filledQty: zombie.order.filledQty,
    requiredDust: zombie.order.qty - zombie.order.filledQty, hasPosition: e.state.positions.length,
  }
  // A brand-new, unrelated long is opened at the new last price.
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 2 * HOUR })
  e.advance(INST, bar(T0 + 2 * HOUR, 106, 108, 105, 107))
  scenario('S16_clamped_reduce_only_limit_refires_on_later_position', {
    afterFirstFill: { orderStatus: 'filled', orderQty: 1, filledQty: 1, requiredDust: 0, hasPosition: 0 },
    laterPosition: 'stays open; the spent reduce-only order must not fire again',
  }, { afterFirstFill, afterLaterCandle: { ...stateSummary(e), fills: fillSummary(e) } })
}

// ---------------------------------------------------------------------------
// S17. Liquidation price is rounded to the nearest tick, which can be a better
// price than bankruptcy (and even outside the candle range).
// ---------------------------------------------------------------------------
{
  const coarse = { ...INST, tickSize: 0.5 }
  const e = eng({ balance: 1000, instrument: coarse })
  e.place({ instrument: coarse, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  const liqRaw = liqPx('long', 1, 100, 10)
  const liqNearest = usd(Math.round(liqRaw / 0.5) * 0.5)
  const liquidateAt = Math.floor(liqRaw / 0.5) * 0.5 // conservative tick-down price
  e.advance(coarse, bar(T0 + HOUR, 90.45, 90.45, 90.45, 90.45))
  scenario('S17_liquidation_tick_rounding_can_be_optimistic', {
    rawLiquidationPrice: usd(liqRaw), candleLow: 90.45,
    conservativeFillAtOrBelow: usd(liquidateAt), nearestTickFill: liqNearest,
    conservativeBalance: usd(1000 + (liquidateAt - 100)),
    note: 'nearest-tick round-up fills above the candle low and books a smaller loss',
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// C5 (control). reversePosition (two market orders) books fees and collateral
// correctly.
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000, over: { takerFeeBps: 5 } })
  e.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  e.advance(INST, bar(T0 + HOUR, 110, 110, 110, 110))
  e.reversePosition(e.state.positions[0].id, T0 + 2 * HOUR)
  scenario('C5_control_reverse_position_fees_and_collateral', {
    entryFee: 0.05, closeFee: 0.055, openFee: 0.055, realizedPnl: 10,
    balance: 1009.84, positionSide: 'short', positionMargin: 11, available: 998.84,
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

// ---------------------------------------------------------------------------
// S18. reversePosition is not atomic: the close succeeds, the reopen fails, and
// the caller/UI only sees "Reverse rejected" while the position is gone.
// ---------------------------------------------------------------------------
{
  // (a) Spot: reversal is impossible, but the position is closed first.
  const SPOT = {
    ...INST, key: 'binance:spot:BTCUSDT', type: 'spot', symbol: 'BTCUSDT', display: 'BTC/USDT',
    maxLeverage: undefined,
  }
  const spot = PaperEngine.create('acct', 'spot', 'USDT', 1000, cfg())
  spot.observePrice(SPOT, { time: T0, price: 100, source: 'last' })
  spot.place({ instrument: SPOT, side: 'buy', type: 'market', qty: 1, now: T0 + 1 })
  const spotBefore = spot.state.positions.length
  const spotResult = spot.reversePosition(spot.state.positions[0].id, T0 + 2)
  const spotAfter = spot.state.positions.length

  // (b) Perp whose isolated margin was wiped by a gapped close.
  const perpE = eng({ balance: 10 })
  perpE.place({ instrument: INST, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
  perpE.observePrice(INST, { time: T0 + HOUR, price: 50, source: 'last' })
  const perpResult = perpE.reversePosition(perpE.state.positions[0].id, T0 + HOUR)
  scenario('S18_reverse_position_not_atomic', {
    spotReverse: 'fail before closing (spot cannot short); position stays open',
    perpReverse: 'fail atomically; position unchanged if the reopen cannot be margined',
  }, {
    spotReverse: { ok: spotResult?.ok, error: spotResult?.error, positionsBefore: spotBefore, positionsAfter: spotAfter },
    perpReverse: {
      ok: perpResult?.ok, error: perpResult?.error,
      positions: perpE.state.positions.length, balance: usd(perpE.state.balance),
      fills: fillSummary(perpE),
    },
  })
}

// ---------------------------------------------------------------------------
// S19. A "protective" order with no position is executed as an ENTRY and opens
// an unintended position (perp accounts; the UI blocks reduce-only while flat).
// ---------------------------------------------------------------------------
{
  const e = eng({ balance: 1000 })
  const tp = e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, leverage: 1, now: T0 + 1 })
  const before = stateSummary(e)
  e.advance(INST, bar(T0 + HOUR, 100, 106, 99, 104))
  scenario('S19_standalone_take_profit_opens_short', {
    placementOk: tp.ok, positionBefore: 0,
    correct: 'a take-profit/stop-loss with no opposing position must be cancelled, never open a position',
  }, { before: { positions: before.positions.length }, after: { ...stateSummary(e), fills: fillSummary(e) } })
}
{
  // The same defect can fire when the entry is a stop-limit that triggers but
  // cannot fill on the candle, leaving the TP to run with no position.
  const e = eng({ balance: 1000 })
  e.place({ instrument: INST, side: 'buy', type: 'stop-limit', role: 'entry', qty: 1, triggerPrice: 101, limitPrice: 100, leverage: 1, now: T0 + 1 })
  e.place({ instrument: INST, side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1, triggerPrice: 105, leverage: 1, now: T0 + 2 })
  e.advance(INST, bar(T0 + HOUR, 100, 106, 99, 104))
  scenario('S20_bracket_with_untraded_entry_opens_short_via_TP', {
    correct: 'entry stop-limit triggers but does not fill; TP must not open a short',
    actual: 'TP sells 1 with no long and opens a short',
  }, { ...stateSummary(e), fills: fillSummary(e) })
}

require('fs').writeFileSync(require('path').join(__dirname, 'adversarial.json'), JSON.stringify(results, null, 2))
console.log(JSON.stringify(results, null, 2))
```

---

## Appendix C — Scenario results

The table is generated from the harness's `adversarial.json`; `expected` is the independent first-principles calculation, `actual` is the engine's state after the scenario. All monetary values are in USDT; `fees`/`insuranceAbsorbed` are cumulative. In S15's `before` object, `equity` is the number of equity samples, not an equity value (the harness logs `e.state.equity.length` there).

| # | Scenario | Expected (independent) | Actual (key fields) |
| --- | --- | --- | --- |
| 1 | `S1_same_candle_entry_stop_TP_vs_liquidation` | {"placementOk":[true,true],"conservativeFillKind":"liquidation","conservativeFillPrice":91.4,"conservativeBalance":990.4,"conservativeTpStatus":"cancelled","why":"entry 101, margin 10.1, liq 91.35678392 -> tick 91.4, candle low 85 <= liq"} | balance=1004<br>equity=1004<br>available=1004<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=4<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@101x1 pnl=0 ins=0`<br>`reduce sell@105x1 pnl=4 ins=0` |
| 2 | `S2_same_candle_entry_stop_SL_beyond_liquidation` | {"conservativeFillKind":"liquidation","conservativeFillPrice":91.4,"conservativeBalance":990.4,"conservativeInsurance":0,"why":"liq 91.4 is above the SL trigger 80; liquidation must win"} | balance=989.9<br>equity=989.9<br>available=989.9<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=-21<br>fees=0<br>insuranceAbsorbed=10.9<br>fills=<br>`entry buy@101x1 pnl=0 ins=0`<br>`reduce sell@80x1 pnl=-21 ins=10.9` |
| 3 | `S3_same_candle_entry_limit_TP_vs_liquidation` | {"conservativeFillKind":"liquidation","conservativeFillPrice":85.9,"conservativeBalance":990.9,"conservativeTpStatus":"cancelled","why":"limit fills at 95, liq 85.9, candle low 80 <= liq"} | balance=1010<br>equity=1010<br>available=1010<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=10<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@95x1 pnl=0 ins=0`<br>`reduce sell@105x1 pnl=10 ins=0` |
| 4 | `S4_same_candle_short_entry_TP_vs_liquidation` | {"conservativeFillKind":"liquidation","conservativeFillPrice":108.4,"conservativeBalance":990.6,"conservativeTpStatus":"cancelled","why":"entry 99, liq 108.4, candle high 115 >= liq"} | balance=1004<br>equity=1004<br>available=1004<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=4<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry sell@99x1 pnl=0 ins=0`<br>`reduce buy@95x1 pnl=4 ins=0` |
| 5 | `S5_market_reversal_opens_unfunded_remainder` | {"placementAcceptedBeforeReversal":90,"correctReversal":"reject the excess (or cap to 10 units): available must stay >= 0","correctBalanceAfterLiquidationIfCappedTo10":5,"correctAvailableAtAllTimes":">= 0"} | afterReversal={"balance":100,"equity":100,"available":-90,"positionMargin":190,"orderMargin":0,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":["short 19@100 m=190 liq=109.45273632"]}<br>afterLiquidation={"balance":-80.5,"equity":-80.5,"available":-80.5,"positionMargin":0,"orderMargin":0,"realizedPnl":-180.5,"fees":0,"insuranceAbsorbed":0,"positions":[],"fills":["entry buy@100x1 pnl=0 ins=0","reverse sell@100x20 pnl=0 ins=0","liquidation buy@109.5x19 pnl=-180.5 ins=0"]} |
| 6 | `S6_crossing_limit_reversal_unchecked` | {"correct":"reject or cap the 19-unit short remainder; available >= 0"} | balance=100<br>equity=100<br>available=-90<br>positionMargin=190<br>orderMargin=0<br>realizedPnl=0<br>fees=0<br>insuranceAbsorbed=0 |
| 7 | `S7_resting_buy_stop_over_reserves` | {"placement":"reject: reservation 180 > 100 available (or reserve 90 and available 10)","availableAfterPlace":">= 0"} | afterPlace={"balance":100,"equity":100,"available":-80,"positionMargin":0,"orderMargin":180,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":[]}<br>fillAttempt={"balance":100,"equity":100,"available":100,"positionMargin":0,"orderMargin":0,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":[],"fills":[]} |
| 8 | `S8_duplicate_candle_fills_stop_limit` | {"secondAdvance":"reject the duplicate timestamp (clock is monotonic)","fillsAfterSecond":"none; triggered stop-limit may only fill on a later step"} | duplicateAccepted=true<br>afterFirst={"fills":[]}<br>afterSecond={"balance":1000,"equity":1006,"available":898,"positionMargin":102,"orderMargin":0,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":["long 1@102 m=102 liq=0"],"fills":["entry buy@102x1 pnl=0 ins=0"]} |
| 9 | `S9_nan_mark_disables_liquidation` | {"correct":"liquidate at 90.5 despite the malformed mark series (reject/ignore it)","correctBalance":990.5} | balance=1000<br>equity=986<br>available=990<br>positionMargin=10<br>orderMargin=0<br>realizedPnl=0<br>fees=0<br>insuranceAbsorbed=0<br>advanceAccepted=true<br>fills=<br>`entry buy@100x1 pnl=0 ins=0` |
| 10 | `S10_nan_place_time_poisons_updatedAt` | {"correct":"reject the timestamp or fall back to the simulation clock"} | ok=true<br>updatedAtIsFinite=false<br>jsonUpdatedAt=null |
| 11 | `S11_partial_close_clips_remaining_protection` | {"afterPartial":{"qty":1,"margin":10,"tpQty":1},"finalRealized":30,"finalBalance":1030,"positionClosed":true,"note":"partial close at 110 (+10) then clipped TP sells 1 at 120 (+20)"} | balance=1030<br>equity=1030<br>available=1030<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=30<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@100x2 pnl=0 ins=0`<br>`reduce sell@110x1 pnl=10 ins=0`<br>`reduce sell@120x1 pnl=20 ins=0`<br>afterPartial={} |
| 12 | `S12_stop_limit_and_stop_market_gaps` | {"stopLimitFillAfterBetterGapOpen":100,"stopMarketFillOnGapOpen":110} | stopLimitFill=100<br>stopMarketFill=110 |
| 13 | `S13_funding_can_overdraw_wallet` | {"correct":"debit available/margin only, or liquidate; balance and equity must stay >= 0","expectedAmount":135} | before={"balance":100,"equity":100,"available":10,"positionMargin":90,"orderMargin":0,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":["long 9@100 m=90 liq=90.45226131"]}<br>after={"balance":-35,"equity":-35,"available":-125,"positionMargin":90,"orderMargin":0,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":["long 9@100 m=90 liq=90.45226131"]} |
| 14 | `S14_liquidation_fee_ledger_identity` | {"fillKind":"liquidation","fillPrice":90.5,"realizedPnl":-9.5,"liquidationFee":0.04525,"balance":990.40475,"insurance":0,"identity":"balance = start + realizedPnl - fees + insuranceAbsorbed"} | balance=990.40475<br>realizedPnl=-9.5<br>fees=0.09525<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@100x1 pnl=0 ins=0`<br>`liquidation sell@90.5x1 pnl=-9.5 ins=0` |
| 15 | `S15_replay_restart_isolation` | {"after":{"fills":0,"positions":0,"funding":0,"equity":0,"clock":0,"lastPrices":0,"markPrices":0,"balance":10000},"stalePricePlacement":"refused with \"No simulated price\""} | stalePlacementOk=false<br>stalePlacementError=No simulated price is available for BTC/USDT yet.<br>before={"balance":9999.9,"equity":2}<br>after={"balance":10000,"equity":0} |
| 16 | `C1_control_entry_stop_no_protection_liquidates` | {"fillKind":"liquidation","fillPrice":91.4,"balance":990.4} | balance=990.4<br>equity=990.4<br>available=990.4<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=-9.6<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@101x1 pnl=0 ins=0`<br>`liquidation sell@91.4x1 pnl=-9.6 ins=0` |
| 17 | `C2_control_same_step_TP_without_liq_breach` | {"fillKind":"reduce","fillPrice":105,"realizedPnl":4,"balance":1004} | balance=1004<br>equity=1004<br>available=1004<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=4<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@101x1 pnl=0 ins=0`<br>`reduce sell@105x1 pnl=4 ins=0` |
| 18 | `C3_control_same_step_SL_tighter_than_liq` | {"conservativeRule":"liquidation wins: fill 91.4, balance 990.4","actualRule":"stop-loss before sweep: fill 95, balance 994 (3.6 better than conservative)"} | balance=994<br>equity=994<br>available=994<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=-6<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@101x1 pnl=0 ins=0`<br>`reduce sell@95x1 pnl=-6 ins=0` |
| 19 | `C4_control_reduce_only_clamps_oversized_sell` | {"filledQty":1,"positions":0,"available":100} | ok=true<br>balance=100<br>equity=100<br>available=100<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=0<br>fees=0<br>insuranceAbsorbed=0 |
| 20 | `S16_clamped_reduce_only_limit_refires_on_later_position` | {"afterFirstFill":{"orderStatus":"filled","orderQty":1,"filledQty":1,"requiredDust":0,"hasPosition":0},"laterPosition":"stays open; the spent reduce-only order must not fire again"} | afterFirstFill={}<br>afterLaterCandle={"balance":1006,"equity":1006,"available":1006,"positionMargin":0,"orderMargin":0,"realizedPnl":6,"fees":0,"insuranceAbsorbed":0,"positions":[],"fills":["entry buy@100x1 pnl=0 ins=0","reduce sell@105x1 pnl=5 ins=0","entry buy@105x1 pnl=0 ins=0","reduce sell@106x1 pnl=1 ins=0"]} |
| 21 | `S17_liquidation_tick_rounding_can_be_optimistic` | {"rawLiquidationPrice":90.45226131,"candleLow":90.45,"conservativeFillAtOrBelow":90,"nearestTickFill":90.5,"conservativeBalance":990,"note":"nearest-tick round-up fills above the candle low and books a smaller loss"} | balance=990.5<br>equity=990.5<br>available=990.5<br>positionMargin=0<br>orderMargin=0<br>realizedPnl=-9.5<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@100x1 pnl=0 ins=0`<br>`liquidation sell@90.5x1 pnl=-9.5 ins=0` |
| 22 | `C5_control_reverse_position_fees_and_collateral` | {"entryFee":0.05,"closeFee":0.055,"openFee":0.055,"realizedPnl":10,"balance":1009.84,"positionSide":"short","positionMargin":11,"available":998.84} | balance=1009.84<br>equity=1009.84<br>available=998.84<br>positionMargin=11<br>orderMargin=0<br>realizedPnl=10<br>fees=0.16<br>insuranceAbsorbed=0<br>fills=<br>`entry buy@100x1 pnl=0 ins=0`<br>`reduce sell@110x1 pnl=10 ins=0`<br>`entry sell@110x1 pnl=0 ins=0` |
| 23 | `S18_reverse_position_not_atomic` | {"spotReverse":"fail before closing (spot cannot short); position stays open","perpReverse":"fail atomically; position unchanged if the reopen cannot be margined"} | spotReverse={}<br>perpReverse={"balance":0,"fills":["entry buy@100x1 pnl=0 ins=0","reduce sell@50x1 pnl=-50 ins=40"]} |
| 24 | `S19_standalone_take_profit_opens_short` | {"placementOk":true,"positionBefore":0,"correct":"a take-profit/stop-loss with no opposing position must be cancelled, never open a position"} | before={}<br>after={"balance":1000,"equity":1001,"available":895,"positionMargin":105,"orderMargin":0,"realizedPnl":0,"fees":0,"insuranceAbsorbed":0,"positions":["short 1@105 m=105 liq=208.95522388"],"fills":["entry sell@105x1 pnl=0 ins=0"]} |
| 25 | `S20_bracket_with_untraded_entry_opens_short_via_TP` | {"correct":"entry stop-limit triggers but does not fill; TP must not open a short","actual":"TP sells 1 with no long and opens a short"} | balance=1000<br>equity=1001<br>available=795<br>positionMargin=105<br>orderMargin=100<br>realizedPnl=0<br>fees=0<br>insuranceAbsorbed=0<br>fills=<br>`entry sell@105x1 pnl=0 ins=0` |

---

## Appendix D — Raw harness output

The full JSON emitted by `adversarial.cjs` (also written to `%TEMP%\hc-review\adversarial.json`), for auditability. It contains the expected object and the full post-scenario engine state for every scenario.

```json
{
  "S1_same_candle_entry_stop_TP_vs_liquidation": {
    "expected": {
      "placementOk": [
        true,
        true
      ],
      "conservativeFillKind": "liquidation",
      "conservativeFillPrice": 91.4,
      "conservativeBalance": 990.4,
      "conservativeTpStatus": "cancelled",
      "why": "entry 101, margin 10.1, liq 91.35678392 -> tick 91.4, candle low 85 <= liq"
    },
    "actual": {
      "balance": 1004,
      "equity": 1004,
      "available": 1004,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": 4,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "take-profit",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 101,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 105,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 4,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S2_same_candle_entry_stop_SL_beyond_liquidation": {
    "expected": {
      "conservativeFillKind": "liquidation",
      "conservativeFillPrice": 91.4,
      "conservativeBalance": 990.4,
      "conservativeInsurance": 0,
      "why": "liq 91.4 is above the SL trigger 80; liquidation must win"
    },
    "actual": {
      "balance": 989.9,
      "equity": 989.9,
      "available": 989.9,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": -21,
      "fees": 0,
      "insuranceAbsorbed": 10.9,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "stop-loss",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 101,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 80,
          "qty": 1,
          "fee": 0,
          "realizedPnl": -21,
          "insuranceAbsorbed": 10.9
        }
      ]
    }
  },
  "S3_same_candle_entry_limit_TP_vs_liquidation": {
    "expected": {
      "conservativeFillKind": "liquidation",
      "conservativeFillPrice": 85.9,
      "conservativeBalance": 990.9,
      "conservativeTpStatus": "cancelled",
      "why": "limit fills at 95, liq 85.9, candle low 80 <= liq"
    },
    "actual": {
      "balance": 1010,
      "equity": 1010,
      "available": 1010,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": 10,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "limit",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "take-profit",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 95,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 105,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 10,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S4_same_candle_short_entry_TP_vs_liquidation": {
    "expected": {
      "conservativeFillKind": "liquidation",
      "conservativeFillPrice": 108.4,
      "conservativeBalance": 990.6,
      "conservativeTpStatus": "cancelled",
      "why": "entry 99, liq 108.4, candle high 115 >= liq"
    },
    "actual": {
      "balance": 1004,
      "equity": 1004,
      "available": 1004,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": 4,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "take-profit",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "sell",
          "price": 99,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "buy",
          "price": 95,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 4,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S5_market_reversal_opens_unfunded_remainder": {
    "expected": {
      "placementAcceptedBeforeReversal": 90,
      "correctReversal": "reject the excess (or cap to 10 units): available must stay >= 0",
      "correctBalanceAfterLiquidationIfCappedTo10": 5,
      "correctAvailableAtAllTimes": ">= 0"
    },
    "actual": {
      "reversalOk": true,
      "afterReversal": {
        "balance": 100,
        "equity": 100,
        "available": -90,
        "positionMargin": 190,
        "orderMargin": 0,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [
          {
            "side": "short",
            "qty": 19,
            "entry": 100,
            "margin": 190,
            "liq": 109.45273632
          }
        ],
        "orders": [
          {
            "id": "ord-00001",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 1,
            "filledQty": 1,
            "filled": true
          },
          {
            "id": "ord-00004",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 20,
            "filledQty": 20,
            "filled": true
          }
        ]
      },
      "afterLiquidation": {
        "balance": -80.5,
        "equity": -80.5,
        "available": -80.5,
        "positionMargin": 0,
        "orderMargin": 0,
        "realizedPnl": -180.5,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [],
        "orders": [
          {
            "id": "ord-00001",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 1,
            "filledQty": 1,
            "filled": true
          },
          {
            "id": "ord-00004",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 20,
            "filledQty": 20,
            "filled": true
          }
        ],
        "fills": [
          {
            "kind": "entry",
            "side": "buy",
            "price": 100,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          },
          {
            "kind": "reverse",
            "side": "sell",
            "price": 100,
            "qty": 20,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          },
          {
            "kind": "liquidation",
            "side": "buy",
            "price": 109.5,
            "qty": 19,
            "fee": 0,
            "realizedPnl": -180.5,
            "insuranceAbsorbed": 0
          }
        ]
      },
      "note": "short 19 opened with margin 190 on a 100 balance; liquidation at 109.5"
    }
  },
  "S6_crossing_limit_reversal_unchecked": {
    "expected": {
      "correct": "reject or cap the 19-unit short remainder; available >= 0"
    },
    "actual": {
      "reversalOk": true,
      "reversalFillPrice": 100,
      "balance": 100,
      "equity": 100,
      "available": -90,
      "positionMargin": 190,
      "orderMargin": 0,
      "realizedPnl": 0,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [
        {
          "side": "short",
          "qty": 19,
          "entry": 100,
          "margin": 190,
          "liq": 109.45273632
        }
      ],
      "orders": [
        {
          "id": "ord-00001",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00004",
          "type": "limit",
          "role": "entry",
          "status": "filled",
          "qty": 20,
          "filledQty": 20,
          "filled": true
        }
      ]
    }
  },
  "S7_resting_buy_stop_over_reserves": {
    "expected": {
      "placement": "reject: reservation 180 > 100 available (or reserve 90 and available 10)",
      "availableAfterPlace": ">= 0"
    },
    "actual": {
      "placementOk": true,
      "afterPlace": {
        "balance": 100,
        "equity": 100,
        "available": -80,
        "positionMargin": 0,
        "orderMargin": 180,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [],
        "orders": [
          {
            "id": "ord-00001",
            "type": "stop-market",
            "role": "entry",
            "status": "open",
            "qty": 9,
            "filledQty": 0,
            "filled": false
          }
        ]
      },
      "fillAttempt": {
        "advanced": true,
        "balance": 100,
        "equity": 100,
        "available": 100,
        "positionMargin": 0,
        "orderMargin": 0,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [],
        "orders": [
          {
            "id": "ord-00001",
            "type": "stop-market",
            "role": "entry",
            "status": "rejected",
            "qty": 9,
            "filledQty": 0,
            "filled": false
          }
        ],
        "fills": []
      }
    }
  },
  "S8_duplicate_candle_fills_stop_limit": {
    "expected": {
      "secondAdvance": "reject the duplicate timestamp (clock is monotonic)",
      "fillsAfterSecond": "none; triggered stop-limit may only fill on a later step"
    },
    "actual": {
      "afterFirst": {
        "fills": [],
        "triggeredAt": 1709298000000,
        "clock": 1709298000000
      },
      "duplicateAccepted": true,
      "afterSecond": {
        "balance": 1000,
        "equity": 1006,
        "available": 898,
        "positionMargin": 102,
        "orderMargin": 0,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [
          {
            "side": "long",
            "qty": 1,
            "entry": 102,
            "margin": 102,
            "liq": 0
          }
        ],
        "orders": [
          {
            "id": "ord-00001",
            "type": "stop-limit",
            "role": "entry",
            "status": "filled",
            "qty": 1,
            "filledQty": 1,
            "filled": true
          }
        ],
        "fills": [
          {
            "kind": "entry",
            "side": "buy",
            "price": 102,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          }
        ]
      }
    }
  },
  "S9_nan_mark_disables_liquidation": {
    "expected": {
      "correct": "liquidate at 90.5 despite the malformed mark series (reject/ignore it)",
      "correctBalance": 990.5
    },
    "actual": {
      "advanceAccepted": true,
      "balance": 1000,
      "equity": 986,
      "available": 990,
      "positionMargin": 10,
      "orderMargin": 0,
      "realizedPnl": 0,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [
        {
          "side": "long",
          "qty": 1,
          "entry": 100,
          "margin": 10,
          "liq": 90.45226131
        }
      ],
      "orders": [
        {
          "id": "ord-00001",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 100,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S10_nan_place_time_poisons_updatedAt": {
    "expected": {
      "correct": "reject the timestamp or fall back to the simulation clock"
    },
    "actual": {
      "ok": true,
      "orderCreatedAt": null,
      "fillTime": null,
      "updatedAt": null,
      "updatedAtIsFinite": false,
      "jsonUpdatedAt": null
    }
  },
  "S11_partial_close_clips_remaining_protection": {
    "expected": {
      "afterPartial": {
        "qty": 1,
        "margin": 10,
        "tpQty": 1
      },
      "finalRealized": 30,
      "finalBalance": 1030,
      "positionClosed": true,
      "note": "partial close at 110 (+10) then clipped TP sells 1 at 120 (+20)"
    },
    "actual": {
      "afterPartial": {
        "qty": 1,
        "margin": 10,
        "tpQty": 1
      },
      "balance": 1030,
      "equity": 1030,
      "available": 1030,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": 30,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 2,
          "filledQty": 2,
          "filled": true
        },
        {
          "id": "ord-00004",
          "type": "stop-market",
          "role": "take-profit",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00005",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 100,
          "qty": 2,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 110,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 10,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 120,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 20,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S12_stop_limit_and_stop_market_gaps": {
    "expected": {
      "stopLimitFillAfterBetterGapOpen": 100,
      "stopMarketFillOnGapOpen": 110
    },
    "actual": {
      "stopLimitFill": 100,
      "stopMarketFill": 110
    }
  },
  "S13_funding_can_overdraw_wallet": {
    "expected": {
      "correct": "debit available/margin only, or liquidate; balance and equity must stay >= 0",
      "expectedAmount": 135
    },
    "actual": {
      "before": {
        "balance": 100,
        "equity": 100,
        "available": 10,
        "positionMargin": 90,
        "orderMargin": 0,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [
          {
            "side": "long",
            "qty": 9,
            "entry": 100,
            "margin": 90,
            "liq": 90.45226131
          }
        ],
        "orders": [
          {
            "id": "ord-00001",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 9,
            "filledQty": 9,
            "filled": true
          }
        ]
      },
      "after": {
        "balance": -35,
        "equity": -35,
        "available": -125,
        "positionMargin": 90,
        "orderMargin": 0,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [
          {
            "side": "long",
            "qty": 9,
            "entry": 100,
            "margin": 90,
            "liq": 90.45226131
          }
        ],
        "orders": [
          {
            "id": "ord-00001",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 9,
            "filledQty": 9,
            "filled": true
          }
        ],
        "funding": [
          {
            "amount": 135,
            "rate": 0.15
          }
        ]
      }
    }
  },
  "S14_liquidation_fee_ledger_identity": {
    "expected": {
      "fillKind": "liquidation",
      "fillPrice": 90.5,
      "realizedPnl": -9.5,
      "liquidationFee": 0.04525,
      "balance": 990.40475,
      "insurance": 0,
      "identity": "balance = start + realizedPnl - fees + insuranceAbsorbed"
    },
    "actual": {
      "balance": 990.40475,
      "realizedPnl": -9.5,
      "fees": 0.09525,
      "insuranceAbsorbed": 0,
      "identityLhs": 990.40475,
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 100,
          "qty": 1,
          "fee": 0.05,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "liquidation",
          "side": "sell",
          "price": 90.5,
          "qty": 1,
          "fee": 0.04525,
          "realizedPnl": -9.5,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S15_replay_restart_isolation": {
    "expected": {
      "after": {
        "fills": 0,
        "positions": 0,
        "funding": 0,
        "equity": 0,
        "clock": 0,
        "lastPrices": 0,
        "markPrices": 0,
        "balance": 10000
      },
      "stalePricePlacement": "refused with \"No simulated price\""
    },
    "actual": {
      "before": {
        "fills": 1,
        "positions": 1,
        "funding": 1,
        "equity": 2,
        "clock": 1709298000000,
        "lastPrices": 1,
        "balance": 9999.9
      },
      "after": {
        "fills": 0,
        "positions": 0,
        "funding": 0,
        "equity": 0,
        "clock": 0,
        "lastPrices": 0,
        "markPrices": 0,
        "balance": 10000
      },
      "stalePlacementOk": false,
      "stalePlacementError": "No simulated price is available for BTC/USDT yet."
    }
  },
  "C1_control_entry_stop_no_protection_liquidates": {
    "expected": {
      "fillKind": "liquidation",
      "fillPrice": 91.4,
      "balance": 990.4
    },
    "actual": {
      "balance": 990.4,
      "equity": 990.4,
      "available": 990.4,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": -9.6,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 101,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "liquidation",
          "side": "sell",
          "price": 91.4,
          "qty": 1,
          "fee": 0,
          "realizedPnl": -9.6,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "C2_control_same_step_TP_without_liq_breach": {
    "expected": {
      "fillKind": "reduce",
      "fillPrice": 105,
      "realizedPnl": 4,
      "balance": 1004
    },
    "actual": {
      "balance": 1004,
      "equity": 1004,
      "available": 1004,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": 4,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "take-profit",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 101,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 105,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 4,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "C3_control_same_step_SL_tighter_than_liq": {
    "expected": {
      "conservativeRule": "liquidation wins: fill 91.4, balance 990.4",
      "actualRule": "stop-loss before sweep: fill 95, balance 994 (3.6 better than conservative)"
    },
    "actual": {
      "balance": 994,
      "equity": 994,
      "available": 994,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": -6,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "stop-loss",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 101,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 95,
          "qty": 1,
          "fee": 0,
          "realizedPnl": -6,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "C4_control_reduce_only_clamps_oversized_sell": {
    "expected": {
      "filledQty": 1,
      "positions": 0,
      "available": 100
    },
    "actual": {
      "ok": true,
      "balance": 100,
      "equity": 100,
      "available": 100,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": 0,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00004",
          "type": "market",
          "role": "entry",
          "status": "open",
          "qty": 20,
          "filledQty": 1,
          "filled": false
        }
      ]
    }
  },
  "S16_clamped_reduce_only_limit_refires_on_later_position": {
    "expected": {
      "afterFirstFill": {
        "orderStatus": "filled",
        "orderQty": 1,
        "filledQty": 1,
        "requiredDust": 0,
        "hasPosition": 0
      },
      "laterPosition": "stays open; the spent reduce-only order must not fire again"
    },
    "actual": {
      "afterFirstFill": {
        "orderStatus": "open",
        "orderQty": 20,
        "filledQty": 1,
        "requiredDust": 19,
        "hasPosition": 0
      },
      "afterLaterCandle": {
        "balance": 1006,
        "equity": 1006,
        "available": 1006,
        "positionMargin": 0,
        "orderMargin": 0,
        "realizedPnl": 6,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [],
        "orders": [
          {
            "id": "ord-00001",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 1,
            "filledQty": 1,
            "filled": true
          },
          {
            "id": "ord-00004",
            "type": "limit",
            "role": "entry",
            "status": "open",
            "qty": 20,
            "filledQty": 2,
            "filled": false
          },
          {
            "id": "ord-00006",
            "type": "market",
            "role": "entry",
            "status": "filled",
            "qty": 1,
            "filledQty": 1,
            "filled": true
          }
        ],
        "fills": [
          {
            "kind": "entry",
            "side": "buy",
            "price": 100,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          },
          {
            "kind": "reduce",
            "side": "sell",
            "price": 105,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 5,
            "insuranceAbsorbed": 0
          },
          {
            "kind": "entry",
            "side": "buy",
            "price": 105,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          },
          {
            "kind": "reduce",
            "side": "sell",
            "price": 106,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 1,
            "insuranceAbsorbed": 0
          }
        ]
      }
    }
  },
  "S17_liquidation_tick_rounding_can_be_optimistic": {
    "expected": {
      "rawLiquidationPrice": 90.45226131,
      "candleLow": 90.45,
      "conservativeFillAtOrBelow": 90,
      "nearestTickFill": 90.5,
      "conservativeBalance": 990,
      "note": "nearest-tick round-up fills above the candle low and books a smaller loss"
    },
    "actual": {
      "balance": 990.5,
      "equity": 990.5,
      "available": 990.5,
      "positionMargin": 0,
      "orderMargin": 0,
      "realizedPnl": -9.5,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [],
      "orders": [
        {
          "id": "ord-00001",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 100,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "liquidation",
          "side": "sell",
          "price": 90.5,
          "qty": 1,
          "fee": 0,
          "realizedPnl": -9.5,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "C5_control_reverse_position_fees_and_collateral": {
    "expected": {
      "entryFee": 0.05,
      "closeFee": 0.055,
      "openFee": 0.055,
      "realizedPnl": 10,
      "balance": 1009.84,
      "positionSide": "short",
      "positionMargin": 11,
      "available": 998.84
    },
    "actual": {
      "balance": 1009.84,
      "equity": 1009.84,
      "available": 998.84,
      "positionMargin": 11,
      "orderMargin": 0,
      "realizedPnl": 10,
      "fees": 0.16,
      "insuranceAbsorbed": 0,
      "positions": [
        {
          "side": "short",
          "qty": 1,
          "entry": 110,
          "margin": 11,
          "liq": 120.39800995
        }
      ],
      "orders": [
        {
          "id": "ord-00001",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00004",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        },
        {
          "id": "ord-00006",
          "type": "market",
          "role": "entry",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "buy",
          "price": 100,
          "qty": 1,
          "fee": 0.05,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "reduce",
          "side": "sell",
          "price": 110,
          "qty": 1,
          "fee": 0.055,
          "realizedPnl": 10,
          "insuranceAbsorbed": 0
        },
        {
          "kind": "entry",
          "side": "sell",
          "price": 110,
          "qty": 1,
          "fee": 0.055,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        }
      ]
    }
  },
  "S18_reverse_position_not_atomic": {
    "expected": {
      "spotReverse": "fail before closing (spot cannot short); position stays open",
      "perpReverse": "fail atomically; position unchanged if the reopen cannot be margined"
    },
    "actual": {
      "spotReverse": {
        "ok": false,
        "error": "Spot accounts cannot open short positions.",
        "positionsBefore": 1,
        "positionsAfter": 0
      },
      "perpReverse": {
        "ok": false,
        "error": "Insufficient available margin for this fill.",
        "positions": 0,
        "balance": 0,
        "fills": [
          {
            "kind": "entry",
            "side": "buy",
            "price": 100,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          },
          {
            "kind": "reduce",
            "side": "sell",
            "price": 50,
            "qty": 1,
            "fee": 0,
            "realizedPnl": -50,
            "insuranceAbsorbed": 40
          }
        ]
      }
    }
  },
  "S19_standalone_take_profit_opens_short": {
    "expected": {
      "placementOk": true,
      "positionBefore": 0,
      "correct": "a take-profit/stop-loss with no opposing position must be cancelled, never open a position"
    },
    "actual": {
      "before": {
        "positions": 0
      },
      "after": {
        "balance": 1000,
        "equity": 1001,
        "available": 895,
        "positionMargin": 105,
        "orderMargin": 0,
        "realizedPnl": 0,
        "fees": 0,
        "insuranceAbsorbed": 0,
        "positions": [
          {
            "side": "short",
            "qty": 1,
            "entry": 105,
            "margin": 105,
            "liq": 208.95522388
          }
        ],
        "orders": [
          {
            "id": "ord-00001",
            "type": "stop-market",
            "role": "take-profit",
            "status": "filled",
            "qty": 1,
            "filledQty": 1,
            "filled": true
          }
        ],
        "fills": [
          {
            "kind": "entry",
            "side": "sell",
            "price": 105,
            "qty": 1,
            "fee": 0,
            "realizedPnl": 0,
            "insuranceAbsorbed": 0
          }
        ]
      }
    }
  },
  "S20_bracket_with_untraded_entry_opens_short_via_TP": {
    "expected": {
      "correct": "entry stop-limit triggers but does not fill; TP must not open a short",
      "actual": "TP sells 1 with no long and opens a short"
    },
    "actual": {
      "balance": 1000,
      "equity": 1001,
      "available": 795,
      "positionMargin": 105,
      "orderMargin": 100,
      "realizedPnl": 0,
      "fees": 0,
      "insuranceAbsorbed": 0,
      "positions": [
        {
          "side": "short",
          "qty": 1,
          "entry": 105,
          "margin": 105,
          "liq": 208.95522388
        }
      ],
      "orders": [
        {
          "id": "ord-00001",
          "type": "stop-limit",
          "role": "entry",
          "status": "open",
          "qty": 1,
          "filledQty": 0,
          "filled": false
        },
        {
          "id": "ord-00002",
          "type": "stop-market",
          "role": "take-profit",
          "status": "filled",
          "qty": 1,
          "filledQty": 1,
          "filled": true
        }
      ],
      "fills": [
        {
          "kind": "entry",
          "side": "sell",
          "price": 105,
          "qty": 1,
          "fee": 0,
          "realizedPnl": 0,
          "insuranceAbsorbed": 0
        }
      ]
    }
  }
}
```

---

## Appendix E — Attestation

- Engine source, tests and configuration were **not modified**. `git diff` over `src/lib/trading/`, `docs/paper-trading.md` and the three named trading test files is empty.
- The only file created inside the repository by this review is `docs/trading-engine-independent-review.md`.
- All temporary artifacts (`hc-review\build`, `adversarial.cjs`, `adversarial.json`, `table.cjs`, `table.md`) live under `%TEMP%` and are not part of the repository.
- The pre-existing uncommitted advanced-charting work in the worktree is unrelated to this review and was left untouched.
