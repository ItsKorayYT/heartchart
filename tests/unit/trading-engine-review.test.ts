/**
 * Independent regressions for the eleven confirmed findings in
 * `docs/trading-engine-independent-review.md`.
 *
 * Every expected number here is derived from the documented rules and from the
 * review's first-principles reproductions, not by restating engine internals.
 * The suite is written to fail against the reviewed engine. Where the review's
 * expected value assumed nearest-tick liquidation rounding (finding L-3), the
 * expectation below uses the conservative tick-rounded value and says so.
 */
import { describe, expect, it } from 'vitest'
import { PaperEngine, initialMarginFor } from '../../src/lib/trading/engine'
import {
  defaultTradingConfig,
  dustEpsilon,
  emptyState,
  isLegacySimulation,
  simulationEngineVersion,
  type InstrumentSnapshot,
  type TradingConfig,
} from '../../src/lib/trading/types'
import { runBacktest } from '../../src/lib/backtest/engine'
import type { BacktestOptions, ConditionGroup, StrategyConfig } from '../../src/lib/backtest/types'
import type { Candle } from '../../src/lib/market'

const HOUR = 3_600_000
const T0 = Date.UTC(2024, 2, 1, 12)

function instrument(overrides: Partial<InstrumentSnapshot> = {}): InstrumentSnapshot {
  return {
    key: 'binance:perp:BTCUSDT',
    exchange: 'binance',
    type: 'perp',
    symbol: 'BTCUSDT',
    base: 'BTC',
    quote: 'USDT',
    display: 'BTC/USDT',
    tickSize: 0.1,
    stepSize: 0.001,
    pricePrecision: 1,
    sizePrecision: 3,
    contractSize: 1,
    maxLeverage: 50,
    fundingIntervalHours: 8,
    ...overrides,
  }
}

function config(overrides: Partial<TradingConfig> = {}): TradingConfig {
  return { ...defaultTradingConfig, makerFeeBps: 0, takerFeeBps: 0, slippageBps: 0, ...overrides }
}

function bar(timestamp: number, open: number, high: number, low: number, close: number) {
  return { timestamp, open, high, low, close }
}

function perp(balance = 1_000, overrides: Partial<TradingConfig> = {}, price = 100) {
  const engine = PaperEngine.create('acct', 'perp', 'USDT', balance, config(overrides))
  engine.observePrice(instrument(), { time: T0, price, source: 'last' })
  return engine
}

function longAt(engine: PaperEngine, qty = 1, leverage = 1) {
  const result = engine.place({
    instrument: instrument(),
    side: 'buy',
    type: 'market',
    qty,
    leverage,
    now: T0 + 1,
  })
  expect(result.ok).toBe(true)
  return engine.state.positions[0]
}

function shortAt(engine: PaperEngine, qty = 1, leverage = 1) {
  const result = engine.place({
    instrument: instrument(),
    side: 'sell',
    type: 'market',
    qty,
    leverage,
    now: T0 + 1,
  })
  expect(result.ok).toBe(true)
  return engine.state.positions[0]
}

function protective(
  engine: PaperEngine,
  positionId: string,
  side: 'buy' | 'sell',
  role: 'take-profit' | 'stop-loss',
  triggerPrice: number,
  qty = 1,
) {
  return engine.place({
    instrument: instrument(),
    side,
    type: 'stop-market',
    role,
    qty,
    triggerPrice,
    reduceOnly: true,
    parentPositionId: positionId,
    now: T0 + 2,
  })
}

const exits = (engine: PaperEngine) => engine.state.fills.filter((fill) => fill.kind !== 'entry')

function solvent(engine: PaperEngine) {
  const snapshot = engine.snapshot()
  expect(snapshot.available).toBeGreaterThanOrEqual(-dustEpsilon)
  expect(snapshot.balance).toBeGreaterThanOrEqual(-dustEpsilon)
  expect(snapshot.positionMargin).toBeLessThanOrEqual(snapshot.balance + dustEpsilon)
}

// ---------------------------------------------------------------------------
// C-1 — a reversing fill must validate its opening portion
// ---------------------------------------------------------------------------
describe('C-1 reversing fills never open unbacked exposure', () => {
  it('clamps the opening portion of a long-to-short reversal to affordable margin', () => {
    const engine = perp(100)
    longAt(engine, 1, 10)
    expect(engine.snapshot().available).toBeCloseTo(90, 6)

    const result = engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'market',
      qty: 20,
      leverage: 10,
      now: T0 + 2,
    })

    // 100 USDT cannot margin a 19-unit short at 10x (190). The affordable
    // remainder is 10 units (margin 100); the rest is cancelled.
    expect(result.ok).toBe(true)
    expect(result.order.status).toBe('cancelled')
    expect(result.order.reason).toMatch(/margin|clipped/i)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('short')
    expect(engine.state.positions[0].qty).toBeCloseTo(10, 9)
    expect(engine.state.positions[0].initialMargin).toBeCloseTo(100, 6)
    solvent(engine)
    expect(engine.snapshot().available).toBeCloseTo(0, 6)

    engine.advance(instrument(), bar(T0 + HOUR, 100, 120, 100, 120))
    expect(engine.state.positions).toHaveLength(0)
    const liquidation = exits(engine).find((fill) => fill.kind === 'liquidation')!
    expect(liquidation.price).toBeCloseTo(109.5, 6)
    // (109.5 - 100) * 10 against the trader, floored at the 100 margin.
    expect(engine.snapshot().balance).toBeCloseTo(5, 6)
    solvent(engine)
  })

  it('mirrors the clamp for a short-to-long reversal', () => {
    const engine = perp(100)
    shortAt(engine, 1, 10)
    engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 20,
      leverage: 10,
      now: T0 + 2,
    })
    expect(engine.state.positions[0].side).toBe('long')
    expect(engine.state.positions[0].qty).toBeCloseTo(10, 9)
    solvent(engine)

    engine.advance(instrument(), bar(T0 + HOUR, 100, 100, 80, 80))
    const liquidation = exits(engine).find((fill) => fill.kind === 'liquidation')!
    expect(liquidation.price).toBeCloseTo(90.4, 6)
    expect(engine.snapshot().balance).toBeCloseTo(4, 6)
    solvent(engine)
  })

  it('applies the same validation to a crossing limit that reverses', () => {
    const engine = perp(100)
    longAt(engine, 1, 10)
    const result = engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'limit',
      qty: 20,
      limitPrice: 99,
      leverage: 10,
      now: T0 + 2,
    })
    expect(result.ok).toBe(true)
    expect(engine.state.positions[0].side).toBe('short')
    expect(engine.state.positions[0].qty).toBeCloseTo(10, 9)
    solvent(engine)
  })

  it('validates a triggered stop that reverses after an adverse gap', () => {
    const engine = perp(100)
    shortAt(engine, 1, 10)
    // The order reserves margin at its 100.1 trigger, which fits the 90 free.
    const stop = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'stop-market',
      role: 'entry',
      qty: 8.9,
      triggerPrice: 100.1,
      leverage: 10,
      now: T0 + 2,
    })
    expect(stop.ok).toBe(true)
    // A gap to 109.4 fills the reversal at a price the reservation did not
    // cover; the opening portion must be clipped rather than left unbacked.
    engine.advance(instrument(), bar(T0 + HOUR, 109.4, 109.4, 109.4, 109.4))
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('long')
    expect(engine.state.positions[0].qty).toBeLessThan(8.9)
    expect(engine.state.positions[0].initialMargin).toBeLessThanOrEqual(
      engine.snapshot().balance + dustEpsilon,
    )
    solvent(engine)
  })

  it('leaves unrelated isolated collateral untouched during a reversal', () => {
    const engine = perp(100)
    const eth: InstrumentSnapshot = {
      ...instrument(),
      key: 'binance:perp:ETHUSDT',
      symbol: 'ETHUSDT',
      base: 'ETH',
      display: 'ETH/USDT',
    }
    engine.observePrice(eth, { time: T0, price: 100, source: 'last' })
    longAt(engine, 1, 10)
    const ethOrder = engine.place({
      instrument: eth,
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 10,
      now: T0 + 1,
    })
    expect(ethOrder.ok).toBe(true)
    expect(engine.state.positions).toHaveLength(2)

    engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'market',
      qty: 20,
      leverage: 10,
      now: T0 + 2,
    })
    const ethPosition = engine.state.positions.find((p) => p.instrument.key === eth.key)!
    expect(ethPosition.initialMargin).toBeCloseTo(10, 6)
    solvent(engine)
  })
})

// ---------------------------------------------------------------------------
// H-1 — liquidation of a same-candle entry precedes protective orders
// ---------------------------------------------------------------------------
describe('H-1 same-candle entries are liquidated before protective orders', () => {
  it('liquidates instead of paying a take-profit on a position opened this candle', () => {
    const engine = perp(1_000)
    engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-market', role: 'entry', qty: 1,
      triggerPrice: 101, leverage: 10, now: T0 + 1,
    })
    const target = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1,
      triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 85, 86))

    const fills = exits(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    // Bankruptcy price (101 - 10.1) / 0.995 = 91.3568, rounded down to the tick.
    expect(fills[0].price).toBe(91.3)
    expect(engine.snapshot().balance).toBeCloseTo(990.3, 6)
    expect(target.order.status).toBe('cancelled')
    expect(engine.state.positions).toHaveLength(0)
  })

  it('liquidates instead of filling a tighter stop-loss on a same-candle entry', () => {
    const engine = perp(1_000)
    engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-market', role: 'entry', qty: 1,
      triggerPrice: 101, leverage: 10, now: T0 + 1,
    })
    const stop = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'stop-loss', qty: 1,
      triggerPrice: 95, reduceOnly: true, leverage: 10, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 85, 86))
    const fills = exits(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    expect(fills[0].price).toBe(91.3)
    expect(engine.snapshot().balance).toBeCloseTo(990.3, 6)
    expect(stop.order.status).toBe('cancelled')
  })

  it('never fills a stop-loss below bankruptcy for a same-candle entry', () => {
    const engine = perp(1_000)
    engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-market', role: 'entry', qty: 1,
      triggerPrice: 101, leverage: 10, now: T0 + 1,
    })
    const stop = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'stop-loss', qty: 1,
      triggerPrice: 80, reduceOnly: true, leverage: 10, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 75, 76))
    const fills = exits(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    expect(fills[0].price).toBe(91.3)
    // The loss stays inside the 10.1 reserved margin: no fictitious insurance charge.
    expect(engine.snapshot().insuranceAbsorbed).toBe(0)
    expect(engine.snapshot().balance).toBeCloseTo(990.3, 6)
    expect(stop.order.status).toBe('cancelled')
  })

  it('liquidates a position opened by a resting entry limit before its target', () => {
    const engine = perp(1_000)
    engine.place({
      instrument: instrument(), side: 'buy', type: 'limit', qty: 1, limitPrice: 95,
      leverage: 10, now: T0 + 1,
    })
    const target = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1,
      triggerPrice: 105, reduceOnly: true, leverage: 10, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 80, 81))
    const fills = exits(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    expect(fills[0].price).toBeCloseTo(85.9, 6)
    expect(engine.snapshot().balance).toBeCloseTo(990.9, 6)
    expect(target.order.status).toBe('cancelled')
  })

  it('mirrors the rule for a short opened this candle', () => {
    const engine = perp(1_000)
    engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'entry', qty: 1,
      triggerPrice: 99, leverage: 10, now: T0 + 1,
    })
    const target = engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-market', role: 'take-profit', qty: 1,
      triggerPrice: 95, reduceOnly: true, leverage: 10, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 115, 94, 102))
    const fills = exits(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    expect(fills[0].price).toBeCloseTo(108.4, 6)
    expect(engine.snapshot().balance).toBeCloseTo(990.6, 6)
    expect(target.order.status).toBe('cancelled')
  })

  it('keeps an existing position liquidating before its target as before', () => {
    const engine = perp(1_000)
    const position = longAt(engine, 1, 10)
    const target = protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 112, 85, 86))
    const fills = exits(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    expect(target.order.status).toBe('cancelled')
  })

  it('applies the same precedence when a backtest enters at the next open', () => {
    const alwaysTrue: ConditionGroup = {
      logic: 'all',
      conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 0 }],
    }
    const empty: ConditionGroup = { logic: 'all', conditions: [] }
    const strategy: StrategyConfig = {
      id: 'h1', name: 'H1', notes: '', direction: 'long',
      entry: alwaysTrue, exit: empty,
      positionSizing: { mode: 'fixedQty', value: 1 }, leverage: 10,
      maxPositions: 1, warmup: 0, stopLossPct: 5, takeProfitPct: 5,
      createdAt: 0, updatedAt: 0,
    }
    const candles: Candle[] = [
      { timestamp: T0, open: 100, high: 101, low: 99, close: 100, volume: 10, trades: 1 },
      { timestamp: T0 + HOUR, open: 100, high: 106, low: 85, close: 86, volume: 10, trades: 1 },
      { timestamp: T0 + 2 * HOUR, open: 86, high: 87, low: 85, close: 86, volume: 10, trades: 1 },
    ]
    const options: BacktestOptions = {
      instrument: instrument(), interval: '1h', bars: candles, config: strategy,
      startingCapital: 1_000, currency: 'USDT', fees: { makerFeeBps: 0, takerFeeBps: 0 },
      slippageBps: 0, maintenanceMarginRate: 0.005,
    }
    const result = runBacktest(options)
    expect(result.trades.length).toBeGreaterThan(0)
    const trade = result.trades[0]
    // The entry at the candle-1 open was already open when the candle's worst
    // price arrived, so bankruptcy wins over the +5% target at 105.
    expect(trade.exitPrice).toBeCloseTo(90.4, 6)
    expect(trade.exitReason).toBe('liquidation')
    expect(result.metrics.endingEquity).toBeLessThan(1_000)
  })
})

// ---------------------------------------------------------------------------
// H-2 — protective orders never open exposure
// ---------------------------------------------------------------------------
describe('H-2 protective orders never open exposure', () => {
  it('cancels a take-profit with no position instead of shorting', () => {
    const engine = perp(1_000)
    const target = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1,
      triggerPrice: 105, leverage: 1, now: T0 + 1,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 99, 104))
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.fills).toHaveLength(0)
    expect(target.order.status).toBe('cancelled')
    expect(target.order.reason).toMatch(/position/i)
  })

  it('cancels a stop-loss with no position instead of buying', () => {
    const engine = perp(1_000)
    const stop = engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-market', role: 'stop-loss', qty: 1,
      triggerPrice: 105, leverage: 1, now: T0 + 1,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 99, 104))
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.fills).toHaveLength(0)
    expect(stop.order.status).toBe('cancelled')
  })

  it('does not let a bracket target open a short before its entry fills', () => {
    const engine = perp(1_000)
    const entry = engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-limit', role: 'entry', qty: 1,
      triggerPrice: 101, limitPrice: 100, leverage: 1, now: T0 + 1,
    })
    const target = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit', qty: 1,
      triggerPrice: 105, reduceOnly: true, leverage: 1, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 99, 104))
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.fills).toHaveLength(0)
    expect(entry.order.status).toBe('open')
    expect(target.order.status).toBe('cancelled')
  })

  it('never lets a stale protective order close a different position', () => {
    const engine = perp(1_000)
    const first = longAt(engine, 1, 10)
    const stale = protective(engine, first.id, 'sell', 'take-profit', 110)
    engine.closePosition(first.id, 1, T0 + 2)
    expect(stale.order.status).toBe('cancelled')

    const second = longAt(engine, 1, 10)
    expect(second.id).not.toBe(first.id)
    // A protective order that somehow survived cannot touch the new position.
    engine.advance(instrument(), bar(T0 + HOUR, 100, 120, 100, 119))
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].id).toBe(second.id)
  })
})

// ---------------------------------------------------------------------------
// M-1 — a clamped reduce-only order is terminal
// ---------------------------------------------------------------------------
describe('M-1 clamped reduce-only orders cannot fire twice', () => {
  it('terminates a reduce-only limit clipped to the open position', () => {
    const engine = perp(1_000)
    longAt(engine, 1, 10)
    const zombie = engine.place({
      instrument: instrument(), side: 'sell', type: 'limit', qty: 20, limitPrice: 105,
      reduceOnly: true, leverage: 10, now: T0 + 2,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 104, 106, 103, 105))
    expect(zombie.order.status).toBe('filled')
    expect(zombie.order.qty).toBeCloseTo(1, 9)
    expect(zombie.order.filledQty).toBeCloseTo(1, 9)
    expect(engine.state.orders.filter((order) => order.status === 'open')).toHaveLength(0)
    expect(engine.state.positions).toHaveLength(0)

    const fresh = engine.place({
      instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10,
      now: T0 + 2 * HOUR,
    })
    expect(fresh.ok).toBe(true)
    engine.advance(instrument(), bar(T0 + 2 * HOUR, 106, 108, 105, 107))
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('long')
  })

  it('terminates a reduce-only market order clipped to the position', () => {
    const engine = perp(1_000)
    const position = longAt(engine, 1, 1)
    const clipped = engine.place({
      instrument: instrument(), side: 'sell', type: 'market', qty: 20, reduceOnly: true,
      parentPositionId: position.id, leverage: 1, now: T0 + 2,
    })
    expect(clipped.order.status).toBe('filled')
    expect(clipped.order.filledQty).toBeCloseTo(1, 9)
    expect(clipped.order.qty).toBeCloseTo(1, 9)
  })

  it('cancels every protective order when the position closes', () => {
    const engine = perp(1_000)
    const position = longAt(engine, 1, 10)
    protective(engine, position.id, 'sell', 'stop-loss', 95)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.closePosition(position.id, 1, T0 + 2)
    expect(engine.state.orders.filter((order) => order.status === 'open')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// M-2 — reversePosition is atomic
// ---------------------------------------------------------------------------
describe('M-2 reversePosition either completes or leaves the account unchanged', () => {
  function spotEngine(balance = 1_000) {
    const instrumentSpot = instrument({
      key: 'binance:spot:BTCUSDT', type: 'spot', display: 'BTC/USDT',
    })
    const engine = PaperEngine.create('acct', 'spot', 'USDT', balance, config())
    engine.observePrice(instrumentSpot, { time: T0, price: 100, source: 'last' })
    return { engine, instrumentSpot }
  }

  it('refuses a spot reversal without closing the position', () => {
    const { engine, instrumentSpot } = spotEngine()
    engine.place({ instrument: instrumentSpot, side: 'buy', type: 'market', qty: 1, now: T0 + 1 })
    expect(engine.state.positions).toHaveLength(1)
    const balance = engine.snapshot().balance
    const result = engine.reversePosition(engine.state.positions[0].id, T0 + 2)
    expect(result?.ok).toBe(false)
    expect(result?.error).toMatch(/spot/i)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.snapshot().balance).toBeCloseTo(balance, 9)
  })

  it('refuses a perp reversal whose reopening margin no longer fits', () => {
    const engine = perp(10)
    longAt(engine, 1, 10)
    expect(engine.snapshot().available).toBeCloseTo(0, 6)
    engine.observePrice(instrument(), { time: T0 + HOUR, price: 50, source: 'last' })
    const result = engine.reversePosition(engine.state.positions[0].id, T0 + HOUR)
    expect(result?.ok).toBe(false)
    expect(result?.error).toMatch(/margin/i)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('long')
    expect(engine.snapshot().balance).toBeCloseTo(10, 6)
    // Only the original entry fill exists: the refusal changed nothing.
    expect(engine.state.fills).toHaveLength(1)
  })

  it('still completes a funded reversal with both fees', () => {
    const engine = perp(1_000, { takerFeeBps: 5 })
    longAt(engine, 1, 10)
    engine.advance(instrument(), bar(T0 + HOUR, 110, 110, 110, 110))
    const result = engine.reversePosition(engine.state.positions[0].id, T0 + 2 * HOUR)
    expect(result?.ok).toBe(true)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('short')
    // 10 realised minus the three 5 bps fees (entry 0.05, close 0.055, reopen 0.055).
    expect(engine.snapshot().balance).toBeCloseTo(1_009.84, 6)
    expect(engine.snapshot().available).toBeCloseTo(998.84, 6)
  })
})

// ---------------------------------------------------------------------------
// M-3 — a resting order is validated against the price it reserves
// ---------------------------------------------------------------------------
describe('M-3 resting orders are validated against their reservation price', () => {
  it('rejects a stop whose trigger price cannot be margined', () => {
    const engine = perp(100)
    const result = engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-market', role: 'entry', qty: 9,
      triggerPrice: 200, leverage: 10, now: T0 + 1,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/margin/i)
    expect(engine.snapshot().available).toBeCloseTo(100, 6)
    expect(engine.state.orders.filter((order) => order.status === 'open')).toHaveLength(0)
  })

  it('rejects a far resting sell limit whose reservation exceeds the wallet', () => {
    const engine = perp(100)
    const result = engine.place({
      instrument: instrument(), side: 'sell', type: 'limit', qty: 9, limitPrice: 200,
      leverage: 10, now: T0 + 1,
    })
    expect(result.ok).toBe(false)
    expect(engine.snapshot().available).toBeCloseTo(100, 6)
  })
})

// ---------------------------------------------------------------------------
// M-4 — duplicate candles cannot fill a triggered stop-limit
// ---------------------------------------------------------------------------
describe('M-4 a repeated candle is the same simulation step', () => {
  it('does not fill a triggered stop-limit when the same candle is applied again', () => {
    const engine = perp(1_000)
    engine.place({
      instrument: instrument(), side: 'buy', type: 'stop-limit', role: 'entry', qty: 1,
      triggerPrice: 105, limitPrice: 106, leverage: 1, now: T0 + 1,
    })
    const candle = bar(T0 + HOUR, 102, 110, 101, 108)
    engine.advance(instrument(), candle)
    expect(engine.state.fills).toHaveLength(0)
    expect(engine.state.orders[0].triggeredAt).toBe(T0 + HOUR)
    engine.advance(instrument(), candle)
    expect(engine.state.fills).toHaveLength(0)
    expect(engine.state.orders[0].status).toBe('open')

    engine.advance(instrument(), bar(T0 + 2 * HOUR, 103, 107, 100, 106))
    expect(engine.state.fills).toHaveLength(1)
    expect(engine.state.fills[0].price).toBeCloseTo(103, 6)
    expect(engine.state.positions).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// M-5 — funding cannot overdraw the wallet
// ---------------------------------------------------------------------------
describe('M-5 funding is capped at the free balance and the shortfall is reported', () => {
  it('never books a funding debit the account cannot pay', () => {
    const engine = perp(100)
    longAt(engine, 9, 10)
    expect(engine.snapshot().available).toBeCloseTo(10, 6)
    const entries = engine.applyFunding({ time: T0 + 2, rate: 0.15 })
    expect(entries).toHaveLength(1)
    // Nominal payment 9 * 100 * 0.15 = 135; only the 10 free units are collectable.
    expect(entries[0].amount).toBeCloseTo(10, 6)
    expect(entries[0].unpaid).toBeCloseTo(125, 6)
    const snapshot = engine.snapshot()
    expect(snapshot.balance).toBeCloseTo(90, 6)
    expect(snapshot.available).toBeCloseTo(0, 6)
    expect(snapshot.equity).toBeCloseTo(90, 6)
    expect(snapshot.funding).toBeCloseTo(10, 6)
    expect(engine.state.positions).toHaveLength(1)
  })

  it('still credits a negative payment in full', () => {
    const engine = perp(100)
    shortAt(engine, 9, 10)
    const entries = engine.applyFunding({ time: T0 + 2, rate: 0.15 })
    expect(entries[0].amount).toBeCloseTo(-135, 6)
    expect(engine.snapshot().balance).toBeCloseTo(235, 6)
    expect(engine.snapshot().available).toBeCloseTo(145, 6)
  })
})

// ---------------------------------------------------------------------------
// L-1 — malformed mark data cannot disable liquidation
// ---------------------------------------------------------------------------
describe('L-1 a malformed mark series cannot suppress liquidation', () => {
  it('falls back to the candle range when the mark is not finite', () => {
    const engine = perp(1_000)
    longAt(engine, 1, 10)
    engine.advance(instrument(), {
      timestamp: T0 + HOUR,
      open: 100, high: 101, low: 85, close: 86,
      mark: { close: Number.NaN, high: Number.NaN, low: Number.NaN },
    })
    expect(engine.state.positions).toHaveLength(0)
    const liquidation = exits(engine)[0]
    expect(liquidation.kind).toBe('liquidation')
    expect(liquidation.price).toBeCloseTo(90.4, 6)
    expect(engine.snapshot().balance).toBeCloseTo(990.4, 6)
  })
})

// ---------------------------------------------------------------------------
// L-2 — a non-finite action time cannot poison persisted records
// ---------------------------------------------------------------------------
describe('L-2 non-finite action times are rejected', () => {
  it('rejects a placement with a non-finite time and keeps the ledger finite', () => {
    const engine = perp(1_000)
    const result = engine.place({
      instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10,
      now: Number.NaN,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/time/i)
    expect(engine.state.fills).toHaveLength(0)
    expect(Number.isFinite(engine.state.updatedAt)).toBe(true)
    expect(Number.isFinite(result.order.createdAt)).toBe(true)
    expect(JSON.stringify(engine.state)).not.toContain('"updatedAt":null')
    expect(JSON.stringify(engine.state)).not.toContain('"createdAt":null')
  })

  it('ignores a non-finite time on cancel and modify', () => {
    const engine = perp(1_000)
    const placed = engine.place({
      instrument: instrument(), side: 'buy', type: 'limit', qty: 1, limitPrice: 90,
      leverage: 1, now: T0 + 1,
    })
    engine.cancel(placed.order.id, 'test', Number.NaN)
    expect(Number.isFinite(placed.order.closedAt!)).toBe(true)
    expect(Number.isFinite(engine.state.updatedAt)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// L-3 — a liquidation never fills better than bankruptcy
// ---------------------------------------------------------------------------
describe('L-3 liquidation fills are rounded against the trader', () => {
  it('floors a long liquidation to the tick at or below the bankruptcy price', () => {
    const coarse = { ...instrument(), tickSize: 0.5 }
    const engine = new PaperEngine(emptyState('acct', 'perp', 'USDT', 1_000, config()))
    engine.observePrice(coarse, { time: T0, price: 100, source: 'last' })
    engine.place({ instrument: coarse, side: 'buy', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
    engine.advance(coarse, bar(T0 + HOUR, 90.45, 90.45, 90.45, 90.45))
    const fill = engine.state.fills.find((entry) => entry.kind === 'liquidation')!
    expect(fill.price).toBeCloseTo(90, 6)
    expect(fill.price).toBeLessThanOrEqual(90.45226131)
    expect(engine.snapshot().balance).toBeCloseTo(990, 6)
  })

  it('ceils a short liquidation to the tick at or above the bankruptcy price', () => {
    const coarse = { ...instrument(), tickSize: 0.5 }
    const engine = perp(1_000)
    engine.observePrice(coarse, { time: T0, price: 100, source: 'last' })
    engine.place({ instrument: coarse, side: 'sell', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
    engine.advance(coarse, bar(T0 + HOUR, 110, 110, 110, 110))
    const fill = engine.state.fills.find((entry) => entry.kind === 'liquidation')!
    expect(fill.price).toBeCloseTo(109.5, 6)
    expect(fill.price).toBeGreaterThanOrEqual(109.45226131)
  })

  it('ceils a short liquidation on a coarse tick instead of rounding toward the trader', () => {
    // With tickSize 1, nearest-tick rounding (the reviewed defect) fills at 109,
    // which is better than the 109.4527 bankruptcy price. The corrected engine
    // must fill at 110. This assertion therefore fails against the pre-fix code.
    const coarse = { ...instrument(), tickSize: 1 }
    const engine = perp(1_000)
    engine.observePrice(coarse, { time: T0, price: 100, source: 'last' })
    engine.place({ instrument: coarse, side: 'sell', type: 'market', qty: 1, leverage: 10, now: T0 + 1 })
    engine.advance(coarse, bar(T0 + HOUR, 110, 110, 110, 110))
    const fill = engine.state.fills.find((entry) => entry.kind === 'liquidation')!
    expect(fill.price).toBe(110)
    expect(fill.price).toBeGreaterThanOrEqual(109.45226131)
  })
})

// ---------------------------------------------------------------------------
// Engine version / provenance
// ---------------------------------------------------------------------------
describe('simulation engine version', () => {
  it('advances to v3 and labels earlier saved results legacy', () => {
    expect(simulationEngineVersion).toBe(3)
    expect(isLegacySimulation({ engineVersion: 2 })).toBe(true)
    expect(isLegacySimulation({ engineVersion: 3 })).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Higher-level path: a strategy reversal that cannot reopen ends flat and solvent
// ---------------------------------------------------------------------------
describe('strategy reversal paths share the engine guarantees', () => {
  it('leaves a wiped-out script strategy flat instead of reopening unbacked', async () => {
    const { scriptConfig } = await import('../../src/lib/script/backtest')
    const source = [
      'strategy("reverse", size=1, size_mode="fixedQty", leverage=10, reversal="reverse")',
      'if bar_index == 0',
      '    strategy.entry("p", direction.long)',
      'if bar_index == 1',
      '    strategy.entry("p", direction.short)',
    ].join('\n')
    const script = { documentId: 's', version: 'v', source, inputs: {} }
    const bars: Candle[] = [100, 100, 50, 48].map((close, index) => ({
      timestamp: T0 + index * HOUR,
      open: close,
      high: close,
      low: close,
      close,
      volume: 10,
      trades: 1,
    }))
    const result = runBacktest({
      script,
      config: scriptConfig(script),
      interval: '1h',
      startingCapital: 10,
      currency: 'USDT',
      fees: { makerFeeBps: 0, takerFeeBps: 0 },
      slippageBps: 0,
      maintenanceMarginRate: 0.005,
      bars,
      instrument: instrument(),
    })
    expect(result.status).toBe('ok')
    // The close at 50 wipes the 10 USDT margin; the short 1 at 50 needs 5 USDT
    // that no longer exists, so the strategy ends flat rather than unbacked.
    expect(result.metrics.endingEquity).toBeGreaterThanOrEqual(0)
    expect(result.metrics.endingEquity).toBeLessThanOrEqual(10)
    expect(result.trades).toHaveLength(1)
  })
})
