import { describe, expect, it } from 'vitest'
import {
  PaperEngine,
  applySlippage,
  modeAllowsMarket,
  modeForMarketType,
  feeFor,
  initialMarginFor,
  liquidationPriceFor,
  roundPrice,
  roundQty,
  stepDecimals,
} from '../../src/lib/trading/engine'
import {
  defaultTradingConfig,
  emptyState,
  settlesInto,
  type EngineState,
  type InstrumentSnapshot,
  type Position,
  type TradingConfig,
} from '../../src/lib/trading/types'

const hour = 3_600_000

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

function spotInstrument(overrides: Partial<InstrumentSnapshot> = {}): InstrumentSnapshot {
  return instrument({
    key: 'binance:spot:BTCUSDT',
    type: 'spot',
    symbol: 'BTCUSDT',
    ...overrides,
  })
}

function config(overrides: Partial<TradingConfig> = {}): TradingConfig {
  return { ...defaultTradingConfig, makerFeeBps: 0, takerFeeBps: 0, slippageBps: 0, ...overrides }
}

function perpEngine(balance = 10_000, overrides: Partial<TradingConfig> = {}) {
  const engine = PaperEngine.create('acct', 'perp', 'USDT', balance, config(overrides))
  engine.observePrice(instrument(), { time: 1, price: 100, source: 'last' })
  return engine
}

function spotEngine(balance = 10_000, overrides: Partial<TradingConfig> = {}) {
  const engine = PaperEngine.create('acct', 'spot', 'USDT', balance, config(overrides))
  engine.observePrice(spotInstrument(), { time: 1, price: 100, source: 'last' })
  return engine
}

function bar(timestamp: number, open: number, high: number, low: number, close: number) {
  return { timestamp, open, high, low, close }
}

function closeAll(engine: PaperEngine, at = 1_000) {
  for (const position of [...engine.state.positions]) engine.closePosition(position.id, 1, at)
}

describe('rounding helpers', () => {
  it('derives decimals from a step size', () => {
    expect(stepDecimals(0.1)).toBe(1)
    expect(stepDecimals(0.001)).toBe(3)
    expect(stepDecimals(1)).toBe(0)
    expect(stepDecimals(0)).toBe(0)
  })

  it('rounds prices and floors quantities to the instrument steps', () => {
    const inst = instrument({ tickSize: 0.5, stepSize: 0.01 })
    expect(roundPrice(inst, 100.26)).toBe(100.5)
    expect(roundQty(inst, 1.239)).toBe(1.23)
  })
})

describe('accounting primitives', () => {
  it('computes isolated margin and fees', () => {
    expect(initialMarginFor(1_000, 10)).toBe(100)
    expect(initialMarginFor(1_000, 0)).toBe(1_000)
    expect(feeFor(1_000, 5)).toBe(0.5)
    expect(feeFor(1_000, 2)).toBe(0.2)
  })

  it('applies slippage only in the adverse direction', () => {
    expect(applySlippage(100, 10, 'buy')).toBeCloseTo(100.1, 10)
    expect(applySlippage(100, 10, 'sell')).toBeCloseTo(99.9, 10)
    expect(applySlippage(100, 10, 'buy', false)).toBe(100)
  })

  it('derives the documented isolated liquidation prices', () => {
    // 10x long with 0.5% maintenance margin: (1 - 1/10) / (1 - 0.005) = 0.90452…
    expect(liquidationPriceFor('long', 1, 100, 10, 0.005)).toBeCloseTo(90.4523, 3)
    // 10x short: (1 + 1/10) / (1 + 0.005) = 1.09452…
    expect(liquidationPriceFor('short', 1, 100, 10, 0.005)).toBeCloseTo(109.4527, 3)
    expect(liquidationPriceFor('long', 0, 100, 10, 0.005)).toBe(0)
  })

  it('treats only the USD stablecoin family as interchangeable', () => {
    expect(settlesInto('USDT', 'USD')).toBe(true)
    expect(settlesInto('USDC', 'USDT')).toBe(true)
    expect(settlesInto('EUR', 'USD')).toBe(false)
    expect(settlesInto('USDT', 'EUR')).toBe(false)
  })
})

describe('market orders', () => {
  it('opens a long and books taker fees and slippage', () => {
    const engine = perpEngine(10_000, { takerFeeBps: 5, slippageBps: 10 })
    const result = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 10,
      now: 100,
    })
    expect(result.ok).toBe(true)
    expect(result.order.status).toBe('filled')
    // Reference 100, buy slippage 10bps → 100.1, rounded to the 0.1 tick.
    expect(result.order.avgFillPrice).toBe(100.1)
    const position = engine.state.positions[0]
    expect(position.side).toBe('long')
    expect(position.qty).toBe(1)
    expect(position.initialMargin).toBeCloseTo(10.01, 6)
    // 0.05% taker fee on 100.1 notional.
    expect(engine.state.feesPaid).toBeCloseTo(0.05005, 8)
    const snapshot = engine.snapshot()
    expect(snapshot.balance).toBeCloseTo(10_000 - 0.05005, 6)
    expect(snapshot.positionMargin).toBeCloseTo(10.01, 6)
    expect(snapshot.available).toBeCloseTo(10_000 - 0.05005 - 10.01, 6)
    expect(snapshot.equity).toBeCloseTo(10_000 - 0.05005 - 0.1, 6)
  })

  it('does not slip limit orders', () => {
    const engine = perpEngine(10_000, { slippageBps: 50, takerFeeBps: 0 })
    const result = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 1,
      now: 100,
    })
    expect(result.order.avgFillPrice).toBeCloseTo(100.5, 6)
  })

  it('rejects orders without available margin', () => {
    const engine = perpEngine(100, { takerFeeBps: 0, slippageBps: 0 })
    const result = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'market',
      qty: 10,
      leverage: 1,
      now: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/margin/i)
    expect(engine.state.positions).toHaveLength(0)
  })

  it('rejects orders before any price is known', () => {
    const engine = PaperEngine.create('acct', 'perp', 'USDT', 10_000, config())
    const result = engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: 5 })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/No simulated price/)
  })

  it('marks realised PnL on close and releases margin', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 130, 100, 120))
    engine.closePosition(engine.state.positions[0].id, 1, 2 * hour)
    const snapshot = engine.snapshot()
    expect(engine.state.positions).toHaveLength(0)
    expect(snapshot.realizedPnl).toBeCloseTo(20, 6)
    expect(snapshot.equity).toBeCloseTo(10_020, 6)
    expect(snapshot.positionMargin).toBe(0)
  })
})

describe('limit orders', () => {
  it('rests, reserves margin and fills at the limit', () => {
    const engine = perpEngine(10_000, { makerFeeBps: 2 })
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 95,
      leverage: 10,
      now: 100,
    })
    expect(placed.ok).toBe(true)
    expect(placed.order.status).toBe('open')
    expect(engine.snapshot().orderMargin).toBeCloseTo(9.5, 6)
    expect(engine.snapshot().available).toBeCloseTo(9_990.5, 6)

    // A bar that never trades at or below 95 must not fill.
    engine.advance(instrument(), bar(hour, 100, 102, 96, 99))
    expect(placed.order.status).toBe('open')

    engine.advance(instrument(), bar(2 * hour, 96, 96, 94, 95))
    expect(placed.order.status).toBe('filled')
    expect(placed.order.avgFillPrice).toBe(95)
    expect(placed.order.fees).toBeCloseTo(feeFor(95, 2), 8)
    expect(engine.snapshot().orderMargin).toBe(0)
  })

  it('fills a gap better than the limit price', () => {
    const engine = perpEngine(10_000)
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 95,
      leverage: 1,
      now: 100,
    })
    engine.advance(instrument(), bar(hour, 90, 91, 88, 89))
    expect(placed.order.avgFillPrice).toBe(90)
  })

  it('treats a crossing limit as a taker fill', () => {
    const engine = perpEngine(10_000, { takerFeeBps: 10, makerFeeBps: 0 })
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 101,
      leverage: 1,
      now: 100,
    })
    expect(placed.order.status).toBe('filled')
    expect(placed.order.avgFillPrice).toBe(100)
    expect(placed.order.fees).toBeCloseTo(feeFor(100, 10), 8)
  })

  it('cancels post-only orders that would cross', () => {
    const engine = perpEngine(10_000)
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 101,
      postOnly: true,
      now: 100,
    })
    expect(placed.ok).toBe(false)
    expect(placed.order.status).toBe('cancelled')
    expect(placed.order.reason).toMatch(/post-only/i)
  })
})

describe('conditional orders', () => {
  it('triggers a stop-market on the candle that reaches it', () => {
    const engine = perpEngine(10_000)
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'stop-market',
      qty: 1,
      triggerPrice: 105,
      leverage: 1,
      now: 100,
    })
    expect(placed.ok).toBe(true)
    engine.advance(instrument(), bar(hour, 101, 103, 100, 102))
    expect(placed.order.status).toBe('open')
    engine.advance(instrument(), bar(2 * hour, 102, 107, 101, 106))
    expect(placed.order.status).toBe('filled')
    expect(placed.order.avgFillPrice).toBe(105)
  })

  it('fills a gapped stop-market at the worse open', () => {
    const engine = perpEngine(10_000)
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'stop-market',
      qty: 1,
      triggerPrice: 105,
      leverage: 1,
      now: 100,
    })
    engine.advance(instrument(), bar(hour, 110, 112, 109, 111))
    expect(placed.order.avgFillPrice).toBe(110)
  })

  it('rejects a stop whose trigger is already beyond the last price', () => {
    const engine = perpEngine(10_000)
    const result = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'stop-market',
      qty: 1,
      triggerPrice: 99,
      now: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/trigger must be above/)
  })

  it('only fills a triggered stop-limit on a later simulation step', () => {
    const engine = perpEngine(10_000)
    const placed = engine.place({
      instrument: instrument(),
      side: 'buy',
      type: 'stop-limit',
      qty: 1,
      triggerPrice: 105,
      limitPrice: 106,
      leverage: 1,
      now: 100,
    })
    // Trigger and limit are both inside this candle, but a stop-limit may not
    // trigger and fill on the same candle.
    engine.advance(instrument(), bar(hour, 101, 108, 100, 107))
    expect(placed.order.triggeredAt).toBe(hour)
    expect(placed.order.status).toBe('open')
    engine.advance(instrument(), bar(2 * hour, 107, 107, 105, 106))
    expect(placed.order.status).toBe('filled')
    expect(placed.order.avgFillPrice).toBe(106)
  })
})

describe('protective orders and conservative fills', () => {
  it('fills a stop-loss when price reaches it', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    const position = engine.state.positions[0]
    const stop = engine.place({
      instrument: instrument(),
      side: 'sell',
      type: 'stop-market',
      role: 'stop-loss',
      qty: 1,
      triggerPrice: 95,
      reduceOnly: true,
      parentPositionId: position.id,
      now: 100,
    })
    expect(stop.ok).toBe(true)
    engine.advance(instrument(), bar(hour, 100, 101, 94, 96))
    expect(stop.order.status).toBe('filled')
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.snapshot().realizedPnl).toBeCloseTo(-5, 6)
  })

  it('assumes the stop-loss fills first when a candle touches both levels', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    const position = engine.state.positions[0]
    const stop = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'stop-loss',
      qty: 1, triggerPrice: 95, reduceOnly: true, parentPositionId: position.id, now: 100,
    })
    const target = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit',
      qty: 1, triggerPrice: 105, reduceOnly: true, parentPositionId: position.id, now: 100,
    })
    engine.advance(instrument(), bar(hour, 100, 110, 94, 101))
    expect(stop.order.status).toBe('filled')
    expect(target.order.status).toBe('cancelled')
    expect(engine.snapshot().realizedPnl).toBeCloseTo(-5, 6)
  })

  it('fills a take-profit when only the target is reached', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    const position = engine.state.positions[0]
    const target = engine.place({
      instrument: instrument(), side: 'sell', type: 'stop-market', role: 'take-profit',
      qty: 1, triggerPrice: 105, reduceOnly: true, parentPositionId: position.id, now: 100,
    })
    engine.advance(instrument(), bar(hour, 100, 106, 99, 104))
    expect(target.order.status).toBe('filled')
    expect(engine.snapshot().realizedPnl).toBeCloseTo(5, 6)
  })
})

describe('position management', () => {
  it('partially closes a position and keeps the rest open', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 2, leverage: 10, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 110, 100, 110))
    const position = engine.state.positions[0]
    engine.closePosition(position.id, 0.5, 2 * hour)
    expect(engine.state.positions[0].qty).toBeCloseTo(1, 9)
    expect(engine.state.positions[0].initialMargin).toBeCloseTo(10, 6)
    expect(engine.snapshot().realizedPnl).toBeCloseTo(10, 6)
  })

  it('reverses a position, closing it and opening the other side', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 110, 100, 110))
    const position = engine.state.positions[0]
    engine.reversePosition(position.id, 2 * hour)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('short')
    expect(engine.state.positions[0].qty).toBeCloseTo(1, 9)
    expect(engine.state.realizedPnl).toBeCloseTo(10, 6)
  })

  it('reverses when a single fill crosses an existing position', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 120, 100, 120))
    const result = engine.place({
      instrument: instrument(), side: 'sell', type: 'market', qty: 3, leverage: 1, now: 2 * hour,
    })
    expect(result.ok).toBe(true)
    expect(engine.state.positions).toHaveLength(1)
    expect(engine.state.positions[0].side).toBe('short')
    expect(engine.state.positions[0].qty).toBeCloseTo(2, 9)
    expect(result.order.realizedPnl).toBeCloseTo(20, 6)
  })

  it('clips reduce-only orders to the open position', () => {
    const engine = perpEngine(10_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    const position = engine.state.positions[0]
    const result = engine.place({
      instrument: instrument(), side: 'sell', type: 'market', qty: 5, reduceOnly: true,
      parentPositionId: position.id, now: 2 * 100,
    })
    expect(result.ok).toBe(true)
    expect(result.order.filledQty).toBeCloseTo(1, 9)
    expect(engine.state.positions).toHaveLength(0)
  })

  it('cancels a reduce-only order with no position to reduce', () => {
    const engine = perpEngine(10_000)
    const result = engine.place({
      instrument: instrument(), side: 'sell', type: 'market', qty: 1, reduceOnly: true, now: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.order.status).toBe('cancelled')
    expect(engine.state.positions).toHaveLength(0)
  })
})

describe('liquidation', () => {
  it('liquidates a long at its liquidation price with a capped loss', () => {
    const engine = perpEngine(1_000, { maintenanceMarginRate: 0.005 })
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: 100 })
    const position = engine.state.positions[0]
    expect(position.liquidationPrice).toBeCloseTo(90.4523, 3)
    const equityBefore = engine.snapshot().equity
    engine.advance(instrument(), bar(hour, 95, 95, 85, 86))
    expect(engine.state.positions).toHaveLength(0)
    const fill = engine.state.fills.find((f) => f.kind === 'liquidation')!
    expect(fill).toBeDefined()
    expect(fill.price).toBeCloseTo(90.45, 1)
    // Loss is capped at the 10 USDT isolated margin.
    expect(engine.snapshot().equity).toBeGreaterThan(equityBefore - 10.01)
    expect(engine.snapshot().realizedPnl).toBeLessThanOrEqual(0)
  })

  it('liquidates a short on a spike above the liquidation price', () => {
    const engine = perpEngine(1_000)
    engine.place({ instrument: instrument(), side: 'sell', type: 'market', qty: 1, leverage: 10, now: 100 })
    expect(engine.state.positions[0].liquidationPrice).toBeCloseTo(109.4527, 3)
    engine.advance(instrument(), bar(hour, 105, 115, 104, 114))
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.fills.some((f) => f.kind === 'liquidation')).toBe(true)
  })

  it('does not liquidate while the mark stays inside the buffer', () => {
    const engine = perpEngine(1_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 100, 92, 93))
    expect(engine.state.positions).toHaveLength(1)
  })
})

describe('spot accounts', () => {
  it('buys spot holdings and values equity as cash plus holdings', () => {
    const engine = spotEngine(10_000, { takerFeeBps: 10 })
    const result = engine.place({
      instrument: spotInstrument(), side: 'buy', type: 'market', qty: 2, now: 100,
    })
    expect(result.ok).toBe(true)
    expect(result.order.leverage).toBe(1)
    const snapshot = engine.snapshot()
    expect(snapshot.balance).toBeCloseTo(10_000 - 200 - 0.2, 6)
    expect(snapshot.holdingsValue).toBeCloseTo(200, 6)
    expect(snapshot.equity).toBeCloseTo(10_000 - 0.2, 6)
    expect(snapshot.positionMargin).toBe(0)
    expect(snapshot.available).toBeCloseTo(10_000 - 200 - 0.2, 6)
  })

  it('realises PnL when spot holdings are sold', () => {
    const engine = spotEngine(10_000)
    engine.place({ instrument: spotInstrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
    engine.advance(spotInstrument(), bar(hour, 100, 120, 100, 120))
    const position = engine.state.positions[0]
    engine.place({
      instrument: spotInstrument(), side: 'sell', type: 'market', qty: 1,
      reduceOnly: true, parentPositionId: position.id, now: 2 * hour,
    })
    const snapshot = engine.snapshot()
    expect(engine.state.positions).toHaveLength(0)
    expect(snapshot.balance).toBeCloseTo(10_020, 6)
    expect(snapshot.realizedPnl).toBeCloseTo(20, 6)
    expect(snapshot.equity).toBeCloseTo(10_020, 6)
  })

  it('never opens a short position and rejects over-selling', () => {
    const engine = spotEngine(10_000)
    const result = engine.place({
      instrument: spotInstrument(), side: 'sell', type: 'market', qty: 1, now: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/short/i)
    expect(engine.state.positions).toHaveLength(0)

    engine.place({ instrument: spotInstrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
    const oversell = engine.place({
      instrument: spotInstrument(), side: 'sell', type: 'market', qty: 2, reduceOnly: true, now: 200,
    })
    expect(oversell.order.filledQty).toBeCloseTo(1, 9)
    expect(engine.state.positions).toHaveLength(0)
  })

  it('reserves cash for resting spot buy orders', () => {
    const engine = spotEngine(1_000)
    const placed = engine.place({
      instrument: spotInstrument(), side: 'buy', type: 'limit', qty: 5, limitPrice: 95, now: 100,
    })
    expect(placed.order.status).toBe('open')
    expect(engine.snapshot().orderMargin).toBeCloseTo(475, 6)
    expect(engine.snapshot().available).toBeCloseTo(525, 6)
  })

  it('refuses perpetual markets on a spot account and vice versa', () => {
    const spot = spotEngine(1_000)
    const wrong = spot.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
    expect(wrong.ok).toBe(false)
    expect(wrong.error).toMatch(/spot paper account/i)

    const perp = perpEngine(1_000)
    const alsoWrong = perp.place({ instrument: spotInstrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
    expect(alsoWrong.ok).toBe(false)
    expect(alsoWrong.error).toMatch(/perpetual paper account/i)
  })

  it('only simulates cash markets on spot accounts and derivatives on perpetual accounts', () => {
    // EUR/USD is a cash FX reference: long-only spot holdings, no margin, no funding.
    const fx = spotInstrument({
      key: 'ecb:forex:EURUSD',
      type: 'forex',
      symbol: 'EURUSD',
      base: 'EUR',
      quote: 'USD',
      display: 'EUR/USD',
      tickSize: 0.0001,
      stepSize: 1,
      sizePrecision: 0,
    })
    expect(modeAllowsMarket('spot', 'forex')).toBe(true)
    expect(modeAllowsMarket('perp', 'forex')).toBe(false)
    expect(modeAllowsMarket('perp', 'perp')).toBe(true)
    expect(modeAllowsMarket('spot', 'perp')).toBe(false)
    expect(modeForMarketType('forex')).toBe('spot')
    expect(modeForMarketType('stock')).toBe('spot')
    expect(modeForMarketType('perp')).toBe('perp')
    expect(modeForMarketType('futures')).toBe('perp')

    const spot = spotEngine(10_000)
    spot.observePrice(fx, { time: 1, price: 1.1, source: 'last' })
    const bought = spot.place({ instrument: fx, side: 'buy', type: 'market', qty: 1_000, now: 100 })
    expect(bought.ok).toBe(true)
    expect(spot.snapshot().holdingsValue).toBeCloseTo(1_100, 6)
    expect(spot.snapshot().positionMargin).toBe(0)
    const short = spot.place({ instrument: fx, side: 'sell', type: 'market', qty: 1_000, now: 150 })
    expect(short.ok).toBe(true)
    expect(spot.state.positions).toHaveLength(0)

    const perp = perpEngine(10_000)
    perp.observePrice(fx, { time: 1, price: 1.1, source: 'last' })
    const cashOnPerp = perp.place({ instrument: fx, side: 'buy', type: 'market', qty: 1, now: 100 })
    expect(cashOnPerp.ok).toBe(false)
    expect(cashOnPerp.error).toMatch(/perpetual paper account/i)
  })

  it('refuses settlement into an unrelated currency', () => {
    const engine = perpEngine(1_000)
    const eur = instrument({ key: 'kraken:perp:BTCEUR', quote: 'EUR', symbol: 'BTCEUR' })
    engine.observePrice(eur, { time: 1, price: 100, source: 'last' })
    const result = engine.place({ instrument: eur, side: 'buy', type: 'market', qty: 1, now: 100 })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/invented exchange rate/)
  })
})

describe('funding', () => {
  it('charges longs and credits shorts when the rate is positive', () => {
    const long = perpEngine(1_000)
    long.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    long.advance(instrument(), bar(hour, 100, 100, 100, 100))
    const charged = long.applyFunding({ time: hour, rate: 0.001, source: 'historical' })
    expect(charged).toHaveLength(1)
    expect(charged[0].amount).toBeCloseTo(0.1, 8)
    expect(long.snapshot().balance).toBeCloseTo(999.9, 6)
    expect(long.snapshot().funding).toBeCloseTo(0.1, 8)

    const short = perpEngine(1_000)
    short.place({ instrument: instrument(), side: 'sell', type: 'market', qty: 1, leverage: 1, now: 100 })
    short.advance(instrument(), bar(hour, 100, 100, 100, 100))
    const credited = short.applyFunding({ time: hour, rate: 0.001 })
    expect(credited[0].amount).toBeCloseTo(-0.1, 8)
    expect(short.snapshot().balance).toBeCloseTo(1_000.1, 6)
  })

  it('never books the same funding timestamp twice', () => {
    const engine = perpEngine(1_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 100, 100, 100))
    expect(engine.applyFunding({ time: hour, rate: 0.001 })).toHaveLength(1)
    expect(engine.applyFunding({ time: hour, rate: 0.001 })).toHaveLength(0)
  })

  it('does not invent funding without a rate point', () => {
    const engine = perpEngine(1_000)
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 100, 100, 100))
    expect(engine.state.funding).toHaveLength(0)
    expect(engine.snapshot().funding).toBe(0)
  })

  it('only funds perpetual accounts', () => {
    const engine = spotEngine(1_000)
    engine.place({ instrument: spotInstrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
    expect(engine.applyFunding({ time: hour, rate: 0.01 })).toEqual([])
  })
})

describe('order lifecycle', () => {
  it('cancels resting orders and releases their reservation', () => {
    const engine = perpEngine(1_000)
    const placed = engine.place({
      instrument: instrument(), side: 'buy', type: 'limit', qty: 1, limitPrice: 90, leverage: 1, now: 100,
    })
    expect(engine.snapshot().available).toBeCloseTo(910, 6)
    engine.cancel(placed.order.id, 'test', 200)
    expect(placed.order.status).toBe('cancelled')
    expect(engine.snapshot().available).toBeCloseTo(1_000, 6)
  })

  it('modifies price and quantity while re-checking the reservation', () => {
    const engine = perpEngine(1_000)
    const placed = engine.place({
      instrument: instrument(), side: 'buy', type: 'limit', qty: 1, limitPrice: 90, leverage: 1, now: 100,
    })
    const ok = engine.modify(placed.order.id, { limitPrice: 95, qty: 2 }, 200)
    expect(ok?.ok).toBe(true)
    expect(ok?.order.limitPrice).toBe(95)
    expect(ok?.order.qty).toBe(2)
    const tooBig = engine.modify(placed.order.id, { qty: 100 }, 300)
    expect(tooBig?.ok).toBe(false)
    expect(engine.state.orders.find((o) => o.id === placed.order.id)?.qty).toBe(2)
  })

  it('rejects modifying an inactive order', () => {
    const engine = perpEngine(1_000)
    const placed = engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, now: 100 })
    const result = engine.modify(placed.order.id, { qty: 2 }, 200)
    expect(result?.ok).toBe(false)
  })

  it('cancels all orders for one market only', () => {
    const engine = perpEngine(10_000)
    const a = engine.place({ instrument: instrument(), side: 'buy', type: 'limit', qty: 1, limitPrice: 90, now: 100 })
    const other = instrument({ key: 'bybit:perp:ETHUSDT', symbol: 'ETHUSDT', display: 'ETH/USDT', base: 'ETH' })
    engine.observePrice(other, { time: 1, price: 50, source: 'last' })
    const b = engine.place({ instrument: other, side: 'buy', type: 'limit', qty: 1, limitPrice: 40, now: 100 })
    engine.cancelAll('binance:perp:BTCUSDT', 'test', 200)
    expect(a.order.status).toBe('cancelled')
    expect(b.order.status).toBe('open')
  })

  it('ignores candles that move the clock backwards', () => {
    const engine = perpEngine(1_000)
    expect(engine.advance(instrument(), bar(10 * hour, 100, 100, 100, 100))).toBe(true)
    expect(engine.advance(instrument(), bar(5 * hour, 100, 100, 100, 100))).toBe(false)
    expect(engine.state.clock).toBe(10 * hour)
  })
})

describe('determinism and persistence', () => {
  function run(): EngineState {
    const engine = perpEngine(5_000, { takerFeeBps: 4, slippageBps: 2 })
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 0.5, leverage: 5, now: 1000 })
    for (let index = 0; index < 20; index += 1) {
      const base = 100 + index
      engine.advance(instrument(), bar((index + 1) * hour, base, base + 2, base - 2, base + 1))
    }
    engine.closePosition(engine.state.positions[0].id, 0.5, 40 * hour)
    return engine.state
  }

  it('replays identical input to identical results', () => {
    const a = run()
    const b = run()
    const slice = (state: EngineState) => ({
      balance: state.balance,
      positions: state.positions,
      fills: state.fills,
      orders: state.orders,
      equity: state.equity,
      realizedPnl: state.realizedPnl,
      feesPaid: state.feesPaid,
    })
    expect(slice(a)).toEqual(slice(b))
  })

  it('survives a JSON round trip', () => {
    const state = run()
    const restored = new PaperEngine(JSON.parse(JSON.stringify(state)))
    expect(restored.snapshot().equity).toBeCloseTo(new PaperEngine(state).snapshot().equity, 9)
    expect(restored.state.fills).toHaveLength(state.fills.length)
  })

  it('resets the simulation while keeping its settings', () => {
    const engine = perpEngine(5_000, { takerFeeBps: 7 })
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 2, now: 100 })
    engine.reset(5_000)
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.state.fills).toHaveLength(0)
    expect(engine.state.balance).toBe(5_000)
    expect(engine.state.startingBalance).toBe(5_000)
    expect(engine.state.config.takerFeeBps).toBe(7)
    expect(engine.snapshot().equity).toBe(5_000)
  })

  it('keeps a bounded equity curve for long simulations', () => {
    const engine = perpEngine(5_000)
    for (let index = 0; index < 9_000; index += 1)
      engine.advance(instrument(), bar((index + 1) * hour, 100, 100, 100, 100))
    expect(engine.state.equity.length).toBeLessThanOrEqual(4_001)
    expect(engine.state.equity.at(-1)?.time).toBe(9_000 * hour)
  })

  it('creates independent empty state with each account', () => {
    const state = emptyState('a', 'perp', 'USD', 1_000)
    const other = emptyState('b', 'spot', 'USDT', 500)
    expect(state.accountId).toBe('a')
    expect(other.balance).toBe(500)
    expect(state.positions).not.toBe(other.positions)
  })
})

describe('account snapshots', () => {
  it('reports margin, fees and PnL consistently', () => {
    const engine = perpEngine(2_000, { takerFeeBps: 2, makerFeeBps: 1, slippageBps: 0 })
    engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 2, leverage: 4, now: 100 })
    engine.place({ instrument: instrument(), side: 'buy', type: 'limit', qty: 1, limitPrice: 80, leverage: 4, now: 100 })
    engine.advance(instrument(), bar(hour, 100, 110, 100, 108))
    const snapshot = engine.snapshot()
    const position: Position = engine.state.positions[0]
    expect(snapshot.positionMargin).toBeCloseTo(position.initialMargin, 9)
    expect(snapshot.orderMargin).toBeCloseTo(20, 6)
    expect(snapshot.reservedMargin).toBeCloseTo(position.initialMargin + 20, 6)
    expect(snapshot.unrealizedPnl).toBeCloseTo(16, 6)
    expect(snapshot.equity).toBeCloseTo(snapshot.balance + 16, 6)
    expect(snapshot.netPnl).toBeCloseTo(snapshot.equity - 2_000, 6)
    expect(snapshot.openOrders).toHaveLength(1)
    expect(snapshot.marginCall).toBe(false)
  })

  it('book-keeps total fees across many fills', () => {
    const engine = perpEngine(10_000, { takerFeeBps: 3, slippageBps: 0 })
    for (let index = 0; index < 4; index += 1) {
      engine.place({ instrument: instrument(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 100 + index })
      const position = engine.state.positions[0]
      engine.closePosition(position.id, 1, 200 + index)
    }
    const totalFees = engine.state.fills.reduce((total, fill) => total + fill.fee, 0)
    expect(totalFees).toBeCloseTo(feeFor(100, 3) * 8, 8)
    expect(engine.snapshot().fees).toBeCloseTo(totalFees, 8)
    expect(engine.state.positions).toHaveLength(0)
    expect(engine.snapshot().equity).toBeCloseTo(10_000 - totalFees, 6)
  })
})
