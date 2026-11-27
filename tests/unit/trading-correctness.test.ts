/**
 * Financial-correctness regression and invariant coverage.
 *
 * Every test here is written against an independent expected number or against a
 * documented invariant, never by re-stating the implementation's own formula.
 * The trigger/limit/margin cases fail against the pre-fix engine.
 */
import { describe, expect, it } from 'vitest'
import {
  PaperEngine,
  liquidationPriceFor,
  roundPrice,
} from '../../src/lib/trading/engine'
import {
  defaultTradingConfig,
  dustEpsilon,
  emptyState,
  engineVersionOf,
  isLegacySimulation,
  simulationEngineVersion,
  type EngineState,
  type InstrumentSnapshot,
  type TradingConfig,
} from '../../src/lib/trading/types'
import { parseEngineState, parseReplayRecord } from '../../src/lib/trading/store'
import { runBacktest } from '../../src/lib/backtest/engine'
import { parseSavedBacktestRun } from '../../src/lib/backtest/strategies'
import type { BacktestOptions, ConditionGroup, StrategyConfig } from '../../src/lib/backtest/types'
import type { Candle } from '../../src/lib/market'
import { newReplayRef, resetPracticeEngine } from '../../src/lib/trading/replay-session'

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
) {
  return engine.place({
    instrument: instrument(),
    side,
    type: 'stop-market',
    role,
    qty: 1,
    triggerPrice,
    reduceOnly: true,
    parentPositionId: positionId,
    now: T0 + 2,
  })
}

function exitFills(engine: PaperEngine) {
  return engine.state.fills.filter((fill) => fill.kind !== 'entry')
}

// ---------------------------------------------------------------------------
// 1. Take-profit trigger semantics
// ---------------------------------------------------------------------------
describe('take-profit triggers only on the favourable side', () => {
  it('does not fill a long target the candle never reaches (regression)', () => {
    const engine = perp()
    const position = longAt(engine)
    const tp = protective(engine, position.id, 'sell', 'take-profit', 105)
    expect(tp.ok).toBe(true)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 101, 99, 100))
    expect(exitFills(engine)).toHaveLength(0)
    expect(engine.state.positions).toHaveLength(1)
    expect(tp.order.status).toBe('open')
  })

  it('fills a long target that is exactly reached', () => {
    const engine = perp()
    const position = longAt(engine)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 105, 99, 104))
    const fills = exitFills(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].price).toBe(105)
    expect(fills[0].realizedPnl).toBe(5)
  })

  it('pays the better open price when a long target is exceeded by a gap', () => {
    const engine = perp()
    const position = longAt(engine)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 110, 116, 108, 111))
    const fills = exitFills(engine)
    expect(fills).toHaveLength(1)
    // A protected target never pays worse than 105, and here the gap is better.
    expect(fills[0].price).toBe(110)
    expect(fills[0].price).toBeGreaterThanOrEqual(105)
  })

  it('does not fill a short target the candle never reaches (regression)', () => {
    const engine = perp()
    const position = shortAt(engine)
    protective(engine, position.id, 'buy', 'take-profit', 95)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 101, 99, 100))
    expect(exitFills(engine)).toHaveLength(0)
    expect(engine.state.positions).toHaveLength(1)
  })

  it('fills a short target reached exactly and through a gap', () => {
    const exact = perp()
    const position = shortAt(exact)
    protective(exact, position.id, 'buy', 'take-profit', 95)
    exact.advance(instrument(), bar(T0 + HOUR, 100, 100, 95, 96))
    expect(exitFills(exact)[0].price).toBe(95)
    expect(exitFills(exact)[0].realizedPnl).toBe(5)

    const gapped = perp()
    const other = shortAt(gapped)
    protective(gapped, other.id, 'buy', 'take-profit', 95)
    gapped.advance(instrument(), bar(T0 + HOUR, 90, 92, 85, 88))
    expect(exitFills(gapped)[0].price).toBe(90)
    expect(exitFills(gapped)[0].realizedPnl).toBe(10)
  })

  it('never fills a long target on a repeated lower candle', () => {
    const engine = perp()
    const position = longAt(engine)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    for (let index = 1; index <= 5; index += 1)
      engine.advance(instrument(), bar(T0 + index * HOUR, 100, 101, 98, 99))
    expect(exitFills(engine)).toHaveLength(0)
  })

  it('uses the same rule on the live tick path', () => {
    const engine = perp()
    const position = longAt(engine)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    expect(engine.tick(instrument(), { time: T0 + HOUR, price: 101, source: 'last' })).toBe(true)
    expect(exitFills(engine)).toHaveLength(0)
    engine.tick(instrument(), { time: T0 + 2 * HOUR, price: 105, source: 'last' })
    expect(exitFills(engine)).toHaveLength(1)
    expect(exitFills(engine)[0].price).toBe(105)
  })
})

// ---------------------------------------------------------------------------
// 2. Stop-loss symmetry
// ---------------------------------------------------------------------------
describe('stop-loss triggers on the adverse side and gaps against the trader', () => {
  it('leaves a long stop untouched above its level and fills it at the gap', () => {
    const untouched = perp()
    const a = longAt(untouched)
    protective(untouched, a.id, 'sell', 'stop-loss', 95)
    untouched.advance(instrument(), bar(T0 + HOUR, 100, 100, 96, 97))
    expect(exitFills(untouched)).toHaveLength(0)

    const gapped = perp()
    const b = longAt(gapped)
    protective(gapped, b.id, 'sell', 'stop-loss', 95)
    gapped.advance(instrument(), bar(T0 + HOUR, 90, 91, 88, 89))
    expect(exitFills(gapped)[0].price).toBe(90)
    expect(exitFills(gapped)[0].realizedPnl).toBe(-10)
  })

  it('mirrors the rule for a short stop', () => {
    const engine = perp()
    const position = shortAt(engine)
    protective(engine, position.id, 'buy', 'stop-loss', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 104, 104, 103, 104))
    expect(exitFills(engine)).toHaveLength(0)
    engine.advance(instrument(), bar(T0 + 2 * HOUR, 110, 112, 109, 111))
    expect(exitFills(engine)[0].price).toBe(110)
    expect(exitFills(engine)[0].realizedPnl).toBe(-10)
  })

  it('assumes the stop-loss fills first when both levels are touched', () => {
    const engine = perp()
    const position = longAt(engine)
    const stop = protective(engine, position.id, 'sell', 'stop-loss', 95)
    const target = protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 110, 94, 101))
    expect(exitFills(engine)).toHaveLength(1)
    expect(exitFills(engine)[0].price).toBe(95)
    expect(stop.order.status).toBe('filled')
    expect(target.order.status).toBe('cancelled')
  })
})

// ---------------------------------------------------------------------------
// 3. Liquidation precedence and isolated margin
// ---------------------------------------------------------------------------
describe('liquidation precedes protective orders and respects isolated collateral', () => {
  it('liquidates instead of paying a take-profit when one candle touches both', () => {
    const engine = perp(1_000, { maintenanceMarginRate: 0.005 })
    const position = longAt(engine, 1, 10)
    expect(position.liquidationPrice).toBeCloseTo(90.4523, 3)
    const target = protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 112, 85, 86))
    const fills = exitFills(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    expect(target.order.status).toBe('cancelled')
    expect(engine.state.positions).toHaveLength(0)
  })

  it('liquidates instead of filling a stop-loss when both are touched', () => {
    const engine = perp(1_000)
    const position = longAt(engine, 1, 10)
    const stop = protective(engine, position.id, 'sell', 'stop-loss', 95)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 101, 85, 86))
    const fills = exitFills(engine)
    expect(fills).toHaveLength(1)
    expect(fills[0].kind).toBe('liquidation')
    // Bankruptcy price 90.4523 rounded down to the 0.1 tick (never better).
    expect(fills[0].price).toBe(90.4)
    expect(stop.order.status).toBe('cancelled')
  })

  it('never overdraws the wallet when a protective exit gaps past the margin (regression)', () => {
    // 15 USDT, 10x: the isolated margin is 10. A stop at 95 gapped to 50 used to
    // book the full -50 loss and leave the account at -35.
    const engine = perp(15)
    const position = longAt(engine, 1, 10)
    protective(engine, position.id, 'sell', 'stop-loss', 95)
    engine.advance(instrument(), bar(T0 + HOUR, 50, 50, 50, 50))
    const snapshot = engine.snapshot()
    expect(snapshot.balance).toBeGreaterThanOrEqual(0)
    expect(snapshot.available).toBeGreaterThanOrEqual(-dustEpsilon)
    expect(snapshot.equity).toBeGreaterThanOrEqual(0)
    // Liquidation closes at the tick-rounded bankruptcy price (90.4, rounded
    // against the trader), so the wallet pays 9.6 of its 10 reserved.
    expect(snapshot.balance).toBeCloseTo(5.4, 6)
  })

  it('caps a discretionary close that gaps far beyond the liquidation price', () => {
    const engine = perp(15)
    const position = longAt(engine, 1, 10)
    // No candle is advanced, so no liquidation runs; the user closes at 50.
    engine.observePrice(instrument(), { time: T0 + HOUR, price: 50, source: 'last' })
    engine.closePosition(position.id, 1, T0 + HOUR)
    const snapshot = engine.snapshot()
    expect(snapshot.balance).toBeCloseTo(5, 6)
    expect(snapshot.insuranceAbsorbed).toBeCloseTo(40, 6)
    expect(snapshot.available).toBeGreaterThanOrEqual(-dustEpsilon)
    const fill = engine.state.fills.find((entry) => entry.kind !== 'entry')!
    expect(fill.insuranceAbsorbed).toBeCloseTo(40, 6)
    expect(fill.realizedPnl).toBe(-50)
  })

  it('keeps other positions and their margin intact when one is liquidated', () => {
    const engine = perp(40)
    const eth: InstrumentSnapshot = {
      ...instrument(),
      key: 'binance:perp:ETHUSDT',
      symbol: 'ETHUSDT',
      base: 'ETH',
      display: 'ETH/USDT',
    }
    engine.observePrice(eth, { time: T0, price: 100, source: 'last' })
    longAt(engine, 1, 10)
    engine.place({
      instrument: eth,
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 10,
      now: T0 + 1,
    })
    expect(engine.state.positions).toHaveLength(2)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 101, 80, 81))
    const remaining = engine.state.positions
    expect(remaining).toHaveLength(1)
    expect(remaining[0].instrument.key).toBe(eth.key)
    expect(remaining[0].initialMargin).toBeCloseTo(10, 6)
    expect(engine.snapshot().balance).toBeCloseTo(30.4, 6)
    expect(engine.snapshot().available).toBeCloseTo(20.4, 6)
  })

  it('refuses an entry whose fee would leave a negative free balance', () => {
    const engine = perp(10, { takerFeeBps: 5 })
    const result = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 10,
      now: T0 + 1,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/margin/i)
    expect(engine.snapshot().balance).toBeCloseTo(10, 9)
    expect(engine.snapshot().available).toBeCloseTo(10, 9)
  })

  it('caps a partial close at that slice of the isolated margin', () => {
    const engine = perp(100)
    const position = longAt(engine, 2, 10)
    engine.observePrice(instrument(), { time: T0 + HOUR, price: 50, source: 'last' })
    engine.closePosition(position.id, 0.5, T0 + HOUR)
    const snapshot = engine.snapshot()
    expect(snapshot.insuranceAbsorbed).toBeCloseTo(40, 6)
    expect(snapshot.balance).toBeCloseTo(90, 6)
    expect(engine.state.positions[0].qty).toBeCloseTo(1, 9)
    expect(engine.state.positions[0].initialMargin).toBeCloseTo(10, 6)
    expect(snapshot.available).toBeCloseTo(80, 6)
  })

  it('does not double-charge when the same candle is applied twice', () => {
    const engine = perp(1_000)
    const position = longAt(engine)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    const candle = bar(T0 + HOUR, 100, 106, 99, 105)
    engine.advance(instrument(), candle)
    const after = engine.state.fills.length
    engine.advance(instrument(), candle)
    expect(engine.state.fills.length).toBe(after)
    expect(engine.state.balance).toBeCloseTo(1_005, 6)
  })
})

// ---------------------------------------------------------------------------
// 4. Limit-price bounds and execution price source
// ---------------------------------------------------------------------------
describe('limit orders never execute through their own price', () => {
  it('caps a crossing buy limit despite an adverse slippage assumption', () => {
    const engine = perp(10_000, { takerFeeBps: 0, slippageBps: 500 })
    const result = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 100.1,
      leverage: 1,
      now: T0 + 1,
    })
    expect(result.ok).toBe(true)
    const fill = engine.state.fills[0]
    expect(fill.price).toBeLessThanOrEqual(100.1)
    expect(fill.price).toBeLessThanOrEqual(100)
    expect(fill.referencePrice).toBe(100)
  })

  it('floors a crossing sell limit despite an adverse slippage assumption', () => {
    const engine = perp(10_000, { takerFeeBps: 0, slippageBps: 500 })
    const result = engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'limit',
      qty: 1,
      limitPrice: 99.9,
      reduceOnly: false,
      leverage: 1,
      now: T0 + 1,
    })
    // A sell without a position cannot open a short only when the position book
    // would be flat in a spot account; a perp account may open it.
    expect(result.ok).toBe(true)
    const fill = engine.state.fills[0]
    expect(fill.price).toBeGreaterThanOrEqual(99.9)
  })

  it('honours price improvement for a resting limit in a gap', () => {
    const buy = perp()
    buy.place({
      instrument: instrument(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 90,
      leverage: 1,
      now: T0 + 1,
    })
    expect(buy.state.fills).toHaveLength(0)
    buy.advance(instrument(), bar(T0 + HOUR, 88, 95, 87, 94))
    expect(buy.state.fills[0].price).toBe(88)

    const sell = perp()
    const position = longAt(sell)
    sell.place({
      instrument: instrument(),
      side: 'sell',
      type: 'limit',
      qty: 1,
      limitPrice: 110,
      reduceOnly: true,
      parentPositionId: position.id,
      leverage: 1,
      now: T0 + 2,
    })
    expect(sell.state.fills).toHaveLength(1)
    sell.advance(instrument(), bar(T0 + HOUR, 115, 116, 114, 115))
    expect(sell.state.fills.at(-1)!.price).toBe(115)
  })

  it('never fills a stop-limit before a later simulation step', () => {
    const engine = perp()
    engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'stop-limit',
      qty: 1,
      triggerPrice: 105,
      limitPrice: 106,
      leverage: 1,
      now: T0 + 1,
    })
    engine.advance(instrument(), bar(T0 + HOUR, 102, 110, 101, 108))
    expect(engine.state.fills).toHaveLength(0)
    expect(engine.state.orders[0].triggeredAt).toBe(T0 + HOUR)
    engine.advance(instrument(), bar(T0 + 2 * HOUR, 108, 109, 105, 106))
    expect(engine.state.fills).toHaveLength(1)
    expect(engine.state.fills[0].price).toBeLessThanOrEqual(106)
  })
})

describe('execution price is independent from the display preference', () => {
  it('executes market orders at the last price even when mark is preferred for display', () => {
    const engine = PaperEngine.create('acct', 'perp', 'USDT', 1_000, config({ priceSource: 'mark' }))
    engine.observePrice(instrument(), { time: T0, price: 100, source: 'last' })
    engine.observeMark(instrument(), { time: T0, price: 200, source: 'mark' })
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: T0 + 1 })
    const fill = engine.state.fills[0]
    expect(fill.price).toBe(100)
    expect(fill.priceSource).toBe('last')
  })

  it('records mark provenance when the mark price is the only observation', () => {
    const engine = PaperEngine.create('acct', 'perp', 'USDT', 1_000, config())
    engine.observeMark(instrument(), { time: T0, price: 200, source: 'mark' })
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: T0 + 1 })
    const fill = engine.state.fills[0]
    expect(fill.price).toBe(200)
    expect(fill.priceSource).toBe('mark')
  })

  it('produces identical fills for two different display preferences', () => {
    const run = (priceSource: TradingConfig['priceSource']) => {
      const engine = PaperEngine.create('acct', 'perp', 'USDT', 1_000, config({ priceSource }))
      engine.observePrice(instrument(), { time: T0, price: 100, source: 'last' })
      engine.observeMark(instrument(), { time: T0, price: 101, source: 'mark' })
      engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: T0 + 1 })
      engine.advance(instrument(), bar(T0 + HOUR, 100, 103, 99, 102))
      return engine.state.fills.map((fill) => ({
        time: fill.time,
        price: fill.price,
        qty: fill.qty,
        fee: fill.fee,
        source: fill.priceSource,
      }))
    }
    expect(run('last')).toEqual(run('mark'))
  })

  it('records the actual liquidation source instead of always claiming mark', () => {
    const engine = perp(1_000)
    const position = longAt(engine, 1, 10)
    protective(engine, position.id, 'sell', 'stop-loss', 95)
    engine.advance(instrument(), bar(T0 + HOUR, 95, 95, 85, 86))
    const fill = engine.state.fills.find((entry) => entry.kind === 'liquidation')!
    expect(fill).toBeDefined()
    // Only a last price was ever observed, so the provenance is `last`.
    expect(fill.priceSource).toBe('last')
  })
})

// ---------------------------------------------------------------------------
// 5. Slippage on closing fills
// ---------------------------------------------------------------------------
describe('slippage is applied to market exits symmetrically', () => {
  it('slips a discretionary close in the adverse direction', () => {
    const engine = perp(1_000, { slippageBps: 50 })
    const position = longAt(engine)
    engine.closePosition(position.id, 1, T0 + 2)
    const fill = engine.state.fills.at(-1)!
    expect(fill.price).toBeCloseTo(99.5, 6)
  })

  it('never slips a take-profit past its target', () => {
    const engine = perp(1_000, { slippageBps: 50 })
    const position = longAt(engine)
    protective(engine, position.id, 'sell', 'take-profit', 105)
    engine.advance(instrument(), bar(T0 + HOUR, 100, 106, 99, 105))
    const fill = exitFills(engine)[0]
    expect(fill.price).toBe(105)
  })

  it('slips a stop-loss against the trader on both sides', () => {
    const long = perp(1_000, { slippageBps: 50 })
    const a = longAt(long)
    protective(long, a.id, 'sell', 'stop-loss', 95)
    long.advance(instrument(), bar(T0 + HOUR, 100, 100, 94, 95))
    expect(exitFills(long)[0].price).toBe(94.5)

    const short = perp(1_000, { slippageBps: 50 })
    const b = shortAt(short)
    protective(short, b.id, 'buy', 'stop-loss', 105)
    short.advance(instrument(), bar(T0 + HOUR, 100, 106, 100, 105))
    expect(exitFills(short)[0].price).toBe(105.5)
  })
})

// ---------------------------------------------------------------------------
// 6. Timestamp validation
// ---------------------------------------------------------------------------
describe('malformed timestamps cannot corrupt the clock', () => {
  it('rejects non-finite, non-positive and out-of-order ticks', () => {
    const engine = perp()
    engine.advance(instrument(), bar(T0 + HOUR, 100, 100, 100, 100))
    expect(engine.state.clock).toBe(T0 + HOUR)
    expect(engine.tick(instrument(), { time: Number.NaN, price: 100, source: 'last' })).toBe(false)
    expect(engine.tick(instrument(), { time: 0, price: 100, source: 'last' })).toBe(false)
    expect(engine.tick(instrument(), { time: -5, price: 100, source: 'last' })).toBe(false)
    expect(engine.tick(instrument(), { time: T0, price: 100, source: 'last' })).toBe(false)
    expect(engine.state.clock).toBe(T0 + HOUR)
    expect(Number.isFinite(engine.state.clock)).toBe(true)
  })

  it('rejects an advance with an invalid timestamp or price', () => {
    const engine = perp()
    expect(engine.advance(instrument(), bar(Number.NaN, 100, 100, 100, 100))).toBe(false)
    expect(engine.advance(instrument(), bar(0, 100, 100, 100, 100))).toBe(false)
    expect(engine.advance(instrument(), bar(T0, 100, Number.NaN, 100, 100))).toBe(false)
    expect(engine.state.clock).toBe(0)
    expect(JSON.stringify(engine.state)).not.toContain('"clock":null')
  })

  it('keeps every ledger value finite through extreme volatility', () => {
    const engine = perp(1_000)
    longAt(engine)
    for (const [index, price] of [1e-6, 1e6, 0.0001, 250_000].entries())
      engine.advance(instrument(), bar(T0 + (index + 1) * HOUR, price, price, price, price))
    const snapshot = engine.snapshot()
    for (const value of [
      snapshot.balance,
      snapshot.equity,
      snapshot.available,
      snapshot.positionMargin,
      snapshot.unrealizedPnl,
      snapshot.realizedPnl,
    ])
      expect(Number.isFinite(value)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 7. Live equity sampling
// ---------------------------------------------------------------------------
describe('live accounts sample equity on a time budget', () => {
  it('records one sample per simulated minute rather than one per tick', () => {
    const engine = perp(1_000)
    engine.tick(instrument(), { time: T0 + 1, price: 100, source: 'last' })
    engine.tick(instrument(), { time: T0 + 1_000, price: 101, source: 'last' })
    engine.tick(instrument(), { time: T0 + 30_000, price: 102, source: 'last' })
    expect(engine.state.equity).toHaveLength(1)
    engine.tick(instrument(), { time: T0 + 61_000, price: 103, source: 'last' })
    expect(engine.state.equity).toHaveLength(2)
    expect(engine.state.equity.every((point) => Number.isFinite(point.equity))).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// 8. Backtester instrument compatibility
// ---------------------------------------------------------------------------
const alwaysTrue: ConditionGroup = {
  logic: 'all',
  conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 0 }],
}
const neverTrue: ConditionGroup = {
  logic: 'all',
  conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 1e12 }],
}
const emptyGroup: ConditionGroup = { logic: 'all', conditions: [] }

function btBar(index: number, close: number, volume = 100): Candle {
  return {
    timestamp: T0 + index * HOUR,
    open: close,
    high: close + 1,
    low: close - 1,
    close,
    volume,
    trades: 5,
  }
}

function strategy(overrides: Partial<StrategyConfig> = {}): StrategyConfig {
  return {
    id: 'correctness',
    name: 'Correctness',
    notes: '',
    direction: 'long',
    entry: alwaysTrue,
    exit: emptyGroup,
    positionSizing: { mode: 'fixedQty', value: 1 },
    leverage: 1,
    maxPositions: 1,
    warmup: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

function btOptions(overrides: Partial<BacktestOptions> = {}): BacktestOptions {
  return {
    instrument: instrument(),
    interval: '1h',
    bars: [btBar(0, 100), btBar(1, 101), btBar(2, 102), btBar(3, 103)],
    config: strategy(),
    startingCapital: 10_000,
    currency: 'USDT',
    fees: { makerFeeBps: 0, takerFeeBps: 0 },
    slippageBps: 0,
    maintenanceMarginRate: 0.005,
    ...overrides,
  }
}

describe('backtester refuses what it cannot simulate', () => {
  it('simulates a cash-market instrument with a spot account instead of a perp account', () => {
    const stock = instrument({
      key: 'eodhd:stock:AAPL',
      exchange: 'eodhd',
      type: 'stock',
      symbol: 'AAPL',
      base: 'AAPL',
      quote: 'USD',
      display: 'AAPL',
    })
    const result = runBacktest(
      btOptions({ instrument: stock, currency: 'USD', bars: [btBar(0, 100), btBar(1, 105), btBar(2, 110)] }),
    )
    expect(result.status).toBe('ok')
    expect(result.trades.length).toBeGreaterThan(0)
    expect(result.trades[0].side).toBe('long')
    expect(result.engineVersion).toBe(simulationEngineVersion)
  })

  it('refuses an unknown instrument type with a readable reason', () => {
    const unknown = instrument({ type: 'option' as InstrumentSnapshot['type'] })
    const result = runBacktest(btOptions({ instrument: unknown }))
    expect(result.status).toBe('invalid')
    expect(result.invalidReason).toMatch(/option/)
    expect(result.trades).toHaveLength(0)
  })

  it('refuses a volume strategy when the candles carry no volume', () => {
    const volumeEntry: ConditionGroup = {
      logic: 'all',
      conditions: [{ id: 'v', left: { id: 'volume' }, operator: 'gt', value: 10 }],
    }
    const result = runBacktest(
      btOptions({
        config: strategy({ entry: volumeEntry }),
        bars: [btBar(0, 100, 0), btBar(1, 101, 0), btBar(2, 102, 0)],
      }),
    )
    expect(result.status).toBe('invalid')
    expect(result.invalidReason).toMatch(/volume/i)
  })

  it('refuses a currency that cannot settle without an invented rate', () => {
    const result = runBacktest(btOptions({ currency: 'EUR' }))
    expect(result.status).toBe('invalid')
    expect(result.invalidReason).toMatch(/settle/i)
  })

  it('refuses invalid leverage on a perpetual instrument', () => {
    const result = runBacktest(btOptions({ config: strategy({ leverage: 0 }) }))
    expect(result.status).toBe('invalid')
    expect(result.invalidReason).toMatch(/leverage/i)
  })

  it('keeps a valid strategy with no signals distinguishable from an invalid one', () => {
    const result = runBacktest(btOptions({ config: strategy({ entry: neverTrue }) }))
    expect(result.status).toBe('ok')
    expect(result.invalidReason).toBeUndefined()
    expect(result.trades).toHaveLength(0)
    expect(result.bars).toBeGreaterThan(0)
  })

  it('simulates a HIP-3 perpetual as a derivative', () => {
    const hip3 = instrument({
      key: 'hyperliquid:perp:xyz:TSLA',
      exchange: 'hyperliquid',
      type: 'perp',
      symbol: 'xyz:TSLA',
      base: 'TSLA',
      quote: 'USD',
      display: 'TSLA · XYZ HIP-3',
    })
    const result = runBacktest(
      btOptions({ instrument: hip3, currency: 'USD', bars: [btBar(0, 100), btBar(1, 105), btBar(2, 110)] }),
    )
    expect(result.status).toBe('ok')
    expect(result.assumptions.some((line) => /HIP-3/.test(line))).toBe(true)
  })

  it('is deterministic for identical input', () => {
    const run = () => runBacktest(btOptions())
    const a = run()
    const b = run()
    expect(a.metrics).toEqual(b.metrics)
    expect(a.trades).toEqual(b.trades)
    expect(a.equity).toEqual(b.equity)
  })

  it('shares the corrected take-profit rule with the backtester', () => {
    // Entry fills at the bar-1 open (100) with a 5% target at 105.
    const notReached = runBacktest(
      btOptions({
        config: strategy({ takeProfitPct: 5 }),
        bars: [btBar(0, 100), btBar(1, 100), btBar(2, 101), btBar(3, 102)],
      }),
    )
    expect(notReached.trades.length).toBeGreaterThan(0)
    expect(notReached.trades.some((trade) => trade.exitReason === 'take-profit')).toBe(false)

    const reached = runBacktest(
      btOptions({
        config: strategy({ takeProfitPct: 5 }),
        bars: [btBar(0, 100), btBar(1, 100), btBar(2, 110), btBar(3, 110)],
      }),
    )
    expect(reached.trades.some((trade) => trade.exitReason === 'take-profit')).toBe(true)
  })
})

describe('backtest metrics reconcile with the ledger', () => {
  it('includes liquidation fees in the trade and in the totals', () => {
    const result = runBacktest(
      btOptions({
        config: strategy({ leverage: 20 }),
        fees: { makerFeeBps: 0, takerFeeBps: 10 },
        bars: [btBar(0, 100), btBar(1, 100), btBar(2, 60), btBar(3, 60)],
      }),
    )
    const trade = result.trades[0]
    expect(trade).toBeDefined()
    expect(trade.exitReason).toBe('liquidation')
    const tradeFees = result.trades.reduce((total, entry) => total + entry.fees, 0)
    expect(trade.fees).toBeGreaterThan(0)
    expect(result.metrics.totalFees).toBeCloseTo(tradeFees, 6)
  })

  it('marks funding as unsimulated when no verified points exist', () => {
    const result = runBacktest(btOptions({ bars: [btBar(0, 100), btBar(1, 101), btBar(2, 102), btBar(3, 103), btBar(4, 104)] }))
    expect(result.fundingSimulated).toBe(false)
  })

  it('simulates funding only from supplied verified points', () => {
    const result = runBacktest(
      btOptions({
        funding: [{ time: T0 + HOUR, rate: 0.001 }],
        bars: [btBar(0, 100), btBar(1, 100), btBar(2, 100), btBar(3, 100)],
      }),
    )
    expect(result.fundingSimulated).toBe(true)
    expect(Math.abs(result.metrics.totalFunding)).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// 9. Persistence validation
// ---------------------------------------------------------------------------
describe('persistence rejects corrupt financial records', () => {
  function baseline(): EngineState {
    const engine = perp(1_000)
    longAt(engine)
    return JSON.parse(JSON.stringify(engine.state)) as EngineState
  }

  it('drops a corrupt position but keeps the valid ones', () => {
    const state = baseline()
    const broken = { ...state.positions[0], qty: Number.NaN }
    const parsed = parseEngineState(
      { ...state, positions: [broken, state.positions[0]] },
      'acct',
      'perp',
      'USDT',
    )
    expect(parsed.positions).toHaveLength(1)
    expect(parsed.positions[0].qty).toBe(1)
  })

  it('drops orders with impossible prices, fills with impossible sizes and bad equity samples', () => {
    const state = baseline()
    const parsed = parseEngineState(
      {
        ...state,
        orders: [
          { ...state.orders[0], type: 'limit', limitPrice: undefined },
          { ...state.orders[0] },
        ],
        fills: [
          { ...state.fills[0], price: -1 },
          { ...state.fills[0], qty: Number.POSITIVE_INFINITY },
          { ...state.fills[0] },
        ],
        equity: [
          { time: 1, equity: Number.NaN, balance: 1 },
          { time: 2, equity: 1_000, balance: 1_000 },
        ],
        funding: [{ id: 'f', positionId: 'p', marketKey: 'm', time: 0, rate: 0, amount: Number.NaN, markPrice: 0 }],
      },
      'acct',
      'perp',
      'USDT',
    )
    expect(parsed.orders).toHaveLength(1)
    expect(parsed.fills).toHaveLength(1)
    expect(parsed.equity).toHaveLength(1)
    expect(parsed.funding).toHaveLength(0)
  })

  it('quarantines a non-finite balance instead of inventing one', () => {
    const parsed = parseEngineState({ balance: Number.NaN, positions: [] }, 'acct', 'perp', 'USDT')
    expect(parsed.balance).toBe(10_000)
    expect(Number.isFinite(parsed.balance)).toBe(true)
    expect(parsed.positions).toHaveLength(0)
  })

  it('marks pre-versioning states as legacy and new states as current', () => {
    const legacy = parseEngineState({ balance: 500 }, 'acct', 'perp', 'USDT')
    expect(engineVersionOf(legacy)).toBe(1)
    expect(isLegacySimulation(legacy)).toBe(true)
    expect(engineVersionOf(emptyState('new', 'perp', 'USDT', 500))).toBe(simulationEngineVersion)
    expect(isLegacySimulation(emptyState('new', 'perp', 'USDT', 500))).toBe(false)
  })

  it('validates archived replay sessions', () => {
    const valid = {
      id: 'r1',
      accountId: 'a1',
      accountName: 'Replay practice',
      marketKey: 'binance:perp:BTCUSDT',
      instrumentDisplay: 'BTC/USDT',
      interval: '1h',
      startedAt: T0,
      endedAt: T0 + HOUR,
      cursor: T0 + HOUR,
      startingBalance: 10_000,
      endingEquity: 10_100,
      currency: 'USDT',
      mode: 'perp',
      trades: 2,
      netPnl: 100,
      netPnlPct: 1,
    }
    expect(parseReplayRecord(valid)?.id).toBe('r1')
    expect(parseReplayRecord({ ...valid, cursor: Number.NaN })).toBeUndefined()
    expect(parseReplayRecord({ ...valid, currency: 'XYZ' })).toBeUndefined()
  })

  it('keeps saved-run compatibility and labels legacy runs', () => {
    const legacyRun = {
      id: 'run-1',
      strategyId: 's1',
      strategyName: 'Old run',
      interval: '1h',
      metrics: { endingEquity: 1, losses: 0, profitFactor: 999 },
      createdAt: 0,
    }
    const parsed = parseSavedBacktestRun(legacyRun)!
    expect(parsed).toBeDefined()
    expect(parsed.engineVersion).toBe(1)
    expect(isLegacySimulation({ engineVersion: parsed.engineVersion })).toBe(true)
    expect(parsed.status).toBe('ok')
  })
})

// ---------------------------------------------------------------------------
// 10. Replay restart isolation
// ---------------------------------------------------------------------------
describe('replay restart starts from a clean ledger', () => {
  function tradedEngine() {
    const engine = perp(10_000)
    engine.advance(instrument(), bar(T0, 100, 100, 100, 100))
    expect(
      engine.place({
        instrument: instrument(),
        side: 'buy',
        type: 'market',
        qty: 1,
        leverage: 1,
        now: T0 + 1,
      }).ok,
    ).toBe(true)
    engine.applyFunding({ time: T0 + 2, rate: 0.001 })
    engine.advance(instrument(), bar(T0 + HOUR, 120, 130, 110, 125))
    return engine
  }

  it('clears fills, orders, funding, equity, prices and the clock', () => {
    const engine = tradedEngine()
    expect(engine.state.fills.length).toBeGreaterThan(0)
    expect(engine.state.positions.length).toBeGreaterThan(0)
    expect(engine.state.funding.length).toBeGreaterThan(0)
    expect(engine.state.equity.length).toBeGreaterThan(0)
    expect(engine.state.clock).toBeGreaterThan(0)
    expect(Object.keys(engine.state.lastPrices).length).toBeGreaterThan(0)

    resetPracticeEngine(engine, 10_000, true)

    expect(engine.state.fills).toHaveLength(0)
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.orders).toHaveLength(0)
    expect(engine.state.funding).toHaveLength(0)
    expect(engine.state.equity).toHaveLength(0)
    expect(engine.state.clock).toBe(0)
    expect(engine.state.lastPrices).toEqual({})
    expect(engine.state.markPrices).toEqual({})
    expect(engine.state.balance).toBe(10_000)
    expect(engine.state.realizedPnl).toBe(0)
    expect(engine.state.feesPaid).toBe(0)
    expect(engine.state.fundingPaid).toBe(0)
    expect(engine.state.insuranceAbsorbed).toBe(0)
    expect(engine.snapshot().equity).toBe(10_000)
    expect(engine.state.engineVersion).toBe(simulationEngineVersion)
  })

  it('cannot execute at a price left over from the previous session', () => {
    const engine = tradedEngine()
    resetPracticeEngine(engine, 10_000, true)
    const refused = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 1,
      now: T0,
    })
    expect(refused.ok).toBe(false)
    expect(refused.error).toMatch(/No simulated price/i)
    expect(engine.state.fills).toHaveLength(0)
  })

  it('accepts only newly revealed replay bars after the restart', () => {
    const engine = tradedEngine()
    resetPracticeEngine(engine, 10_000, true)
    expect(engine.advance(instrument(), bar(T0 - HOUR, 90, 90, 90, 90))).toBe(true)
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 1,
      now: T0,
    })
    expect(placed.ok).toBe(true)
    expect(placed.order.avgFillPrice).toBe(90)
    expect(engine.state.fills).toHaveLength(1)
  })

  it('rebuilds the session identity at the chosen cursor', () => {
    const ref = newReplayRef({
      sessionId: 'session-2',
      marketKey: 'binance:perp:BTCUSDT',
      interval: '1h',
      through: T0 + HOUR,
    })
    expect(ref.sessionId).toBe('session-2')
    expect(ref.startedAt).toBe(T0 + HOUR)
    expect(ref.cursor).toBe(T0 + HOUR)
    expect(ref.endedAt).toBeUndefined()
  })

  it('leaves another practice account untouched', () => {
    const first = tradedEngine()
    const second = tradedEngine()
    expect(second.state.fills).toHaveLength(1)
    resetPracticeEngine(first, 10_000, true)
    expect(first.state.fills).toHaveLength(0)
    expect(second.state.fills).toHaveLength(1)
    expect(second.state.balance).not.toBe(10_000)
  })
})

// ---------------------------------------------------------------------------
// 11. Independent accounting reference cases
// ---------------------------------------------------------------------------
describe('accounting reference cases', () => {
  it('books long and short PnL from the price difference, not a formula replay', () => {
    const long = perp(1_000)
    const a = longAt(long, 2)
    long.closePosition(a.id, 0.5, T0 + 2)
    expect(long.state.realizedPnl).toBe(0)
    long.advance(instrument(), bar(T0 + HOUR, 110, 110, 110, 110))
    long.closePosition(long.state.positions[0].id, 1, T0 + 2 * HOUR)
    expect(long.state.realizedPnl).toBeCloseTo(10, 6)
    expect(long.snapshot().balance).toBeCloseTo(1_010, 6)

    const short = perp(1_000)
    const b = shortAt(short, 2)
    short.closePosition(b.id, 0.5, T0 + 2)
    short.advance(instrument(), bar(T0 + HOUR, 90, 90, 90, 90))
    short.closePosition(short.state.positions[0].id, 1, T0 + 2 * HOUR)
    expect(short.state.realizedPnl).toBeCloseTo(10, 6)
    expect(short.snapshot().balance).toBeCloseTo(1_010, 6)
  })

  it('reserves and releases isolated margin exactly', () => {
    const engine = perp(1_000)
    longAt(engine, 1, 10)
    expect(engine.snapshot().positionMargin).toBeCloseTo(10, 6)
    expect(engine.snapshot().available).toBeCloseTo(990, 6)
    engine.closePosition(engine.state.positions[0].id, 1, T0 + 2)
    expect(engine.snapshot().positionMargin).toBeCloseTo(0, 6)
    expect(engine.snapshot().available).toBeCloseTo(1_000, 6)
  })

  it('bookends a partial close and a reversal with the correct wallet', () => {
    const engine = perp(1_000)
    longAt(engine, 2)
    engine.advance(instrument(), bar(T0 + HOUR, 120, 120, 120, 120))
    engine.closePosition(engine.state.positions[0].id, 0.5, T0 + 2 * HOUR)
    expect(engine.state.realizedPnl).toBeCloseTo(20, 6)
    expect(engine.state.positions[0].qty).toBeCloseTo(1, 9)
    engine.reversePosition(engine.state.positions[0].id, T0 + 3 * HOUR)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('short')
    expect(engine.state.positions[0].qty).toBeCloseTo(1, 9)
    expect(engine.state.realizedPnl).toBeCloseTo(40, 6)
    expect(engine.snapshot().balance).toBeCloseTo(1_040, 6)
  })

  it('computes the documented liquidation price and caps the loss there', () => {
    expect(liquidationPriceFor('long', 1, 100, 10, 0.005)).toBeCloseTo(90.4523, 3)
    expect(liquidationPriceFor('short', 1, 100, 10, 0.005)).toBeCloseTo(109.4527, 3)
    const engine = perp(1_000)
    longAt(engine, 1, 10)
    engine.advance(instrument(), bar(T0 + HOUR, 95, 95, 85, 86))
    const fill = engine.state.fills.find((entry) => entry.kind === 'liquidation')!
    expect(fill.price).toBe(90.4)
    expect(engine.snapshot().balance).toBeGreaterThan(1_000 - 10.01)
  })

  it('charges entry and exit fees separately and keeps them finite', () => {
    const engine = perp(1_000, { takerFeeBps: 10 })
    longAt(engine)
    expect(engine.state.feesPaid).toBeCloseTo(0.1, 9)
    engine.closePosition(engine.state.positions[0].id, 1, T0 + 2)
    expect(engine.state.feesPaid).toBeCloseTo(0.2, 9)
    expect(engine.snapshot().balance).toBeCloseTo(999.8, 9)
  })
})

// ---------------------------------------------------------------------------
// 12. Randomized invariants
// ---------------------------------------------------------------------------
describe('randomized invariant sweep', () => {
  it('keeps the ledger consistent across 400 random operations', () => {
    let seed = 0x2f6e2b1
    const random = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 2 ** 32
    }
    const engine = perp(5_000, { takerFeeBps: 4, slippageBps: 3 })
    const seenFillIds = new Set<string>()
    let processedFills = 0
    let price = 100
    let time = T0

    for (let step = 0; step < 400; step += 1) {
      time += 60_000
      price = Math.max(0.5, price * (1 + (random() - 0.5) * 0.02))
      const rounded = roundPrice(instrument(), price)
      engine.tick(instrument(), { time, price: rounded, source: 'last' })

      const roll = random()
      if (roll < 0.45) {
        const side = random() < 0.5 ? 'buy' : 'sell'
        const type = random() < 0.5 ? 'market' : 'limit'
        const qty = Math.max(0.001, Math.round(random() * 0.01 * 1000) / 1000)
        engine.place({
          instrument: instrument(),
          side,
          type,
          qty,
          ...(type === 'limit'
            ? { limitPrice: roundPrice(instrument(), rounded * (side === 'buy' ? 0.995 : 1.005)) }
            : {}),
          leverage: 5,
          now: time,
        })
      } else if (roll < 0.7) {
        const position = engine.state.positions[0]
        if (position) engine.closePosition(position.id, Math.min(1, random() + 0.1), time)
      } else if (roll < 0.85) {
        const order = engine.openOrders()[0]
        if (order) engine.cancel(order.id, 'random cancel', time)
      } else {
        const position = engine.state.positions[0]
        if (position) engine.reversePosition(position.id, time)
      }

      const snapshot = engine.snapshot()
      for (const value of [
        snapshot.balance,
        snapshot.equity,
        snapshot.available,
        snapshot.positionMargin,
        snapshot.orderMargin,
        snapshot.realizedPnl,
        snapshot.fees,
        snapshot.netPnl,
      ])
        expect(Number.isFinite(value)).toBe(true)
      expect(snapshot.available).toBeGreaterThanOrEqual(-1e-6)
      expect(snapshot.balance).toBeGreaterThanOrEqual(-1e-6)
      for (const position of engine.state.positions) {
        expect(position.qty).toBeGreaterThan(0)
        expect(Number.isFinite(position.initialMargin)).toBe(true)
        expect(position.initialMargin).toBeGreaterThanOrEqual(0)
        expect(Number.isFinite(position.entryPrice)).toBe(true)
      }
      for (const fill of engine.state.fills.slice(processedFills)) {
        expect(seenFillIds.has(fill.id)).toBe(false)
        seenFillIds.add(fill.id)
        const order = engine.state.orders.find((entry) => entry.id === fill.orderId)
        if (order && (order.type === 'limit' || order.type === 'stop-limit') && order.limitPrice) {
          if (fill.side === 'buy') expect(fill.price).toBeLessThanOrEqual(order.limitPrice + 1e-9)
          else expect(fill.price).toBeGreaterThanOrEqual(order.limitPrice - 1e-9)
        }
      }
      processedFills = engine.state.fills.length
    }
    expect(engine.state.fills.length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// 12b. Spot reservations and malformed observation timestamps
// ---------------------------------------------------------------------------
describe('spot sells never spend base reserved by resting orders', () => {
  it('clips a full close to the unreserved holding and keeps the resting sell backed', () => {
    const spot = {
      ...instrument(),
      key: 'binance:spot:BTCUSDT' as const,
      type: 'spot' as const,
      tickSize: 0.01,
    }
    const engine = PaperEngine.create('spot-close', 'spot', 'USDT', 1_000, config())
    engine.observePrice(spot, { time: T0, price: 100, source: 'last' })
    expect(
      engine.place({
        instrument: spot,
        side: 'buy',
        type: 'market',
        qty: 2,
        now: T0 + 1,
      }).ok,
    ).toBe(true)
    expect(
      engine.place({
        instrument: spot,
        side: 'sell',
        type: 'limit',
        qty: 1,
        limitPrice: 110,
        now: T0 + 2,
      }).ok,
    ).toBe(true)
    const position = engine.state.positions[0]
    const close = engine.closePosition(position.id, 1, T0 + 3)!
    expect(close.ok).toBe(true)
    // One unit is reserved by the resting sell, so the close can deliver one.
    expect(close.order.filledQty).toBeCloseTo(1, 9)
    expect(engine.state.positions[0].qty).toBeCloseTo(1, 9)
    expect(engine.reservedBase(spot.key)).toBeCloseTo(1, 9)
    // Filling the resting sell later leaves the account flat, never negative.
    engine.advance(spot, bar(T0 + HOUR, 110, 110, 110, 110))
    expect(engine.state.positions.at(-1)?.qty ?? 0).toBeGreaterThanOrEqual(-dustEpsilon)
    expect(engine.openOrders()).toHaveLength(0)
    expect(engine.snapshot().balance).toBeGreaterThan(0)
  })
})

describe('malformed observation timestamps never poison persisted state', () => {
  it('falls back to the simulation clock instead of storing NaN', () => {
    const engine = perp(1_000)
    engine.observePrice(instrument(), { time: Number.NaN, price: 101, source: 'last' })
    engine.observeMark(instrument(), { time: Number.POSITIVE_INFINITY, price: 102, source: 'mark' })
    for (const observation of [
      engine.state.lastPrices[instrument().key],
      engine.state.markPrices[instrument().key],
    ]) {
      expect(observation).toBeDefined()
      expect(Number.isFinite(observation!.time)).toBe(true)
    }
    const serialised = JSON.parse(JSON.stringify(engine.state))
    expect(serialised.lastPrices[instrument().key].time).not.toBeNull()
    expect(serialised.markPrices[instrument().key].time).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 13. Reduce-only cannot increase exposure
// ---------------------------------------------------------------------------
describe('reduce-only orders can only shrink exposure', () => {
  it('clips a reduce-only order to the open position', () => {
    const engine = perp(1_000)
    const position = longAt(engine, 1)
    const result = engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'market',
      qty: 5,
      reduceOnly: true,
      parentPositionId: position.id,
      leverage: 1,
      now: T0 + 2,
    })
    expect(result.ok).toBe(true)
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.fills.at(-1)!.qty).toBeCloseTo(1, 9)
  })

  it('cancels a reduce-only order with no opposing position', () => {
    const engine = perp(1_000)
    const result = engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'market',
      qty: 1,
      reduceOnly: true,
      leverage: 1,
      now: T0 + 1,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/no position/i)
  })
})
