import { describe, expect, it } from 'vitest'
import { PaperEngine } from '../../src/lib/trading/engine'
import {
  acceptsLivePrices,
  completedThrough,
  isNewReplayBar,
  replayPriceBars,
  replaySeedBars,
  toPriceBar,
} from '../../src/lib/trading/replay-feed'
import type { Candle } from '../../src/lib/market'
import { defaultTradingConfig, type InstrumentSnapshot } from '../../src/lib/trading/types'

const hour = 3_600_000
const config = { ...defaultTradingConfig, makerFeeBps: 0, takerFeeBps: 0, slippageBps: 0 }
const base = Date.UTC(2024, 0, 1)

function candle(index: number, open: number, close: number): Candle {
  const high = Math.max(open, close) + 0.5
  const low = Math.min(open, close) - 0.5
  return { timestamp: base + index * hour, open, high, low, close, volume: 10, trades: 2 }
}

const bars = [
  candle(0, 100, 101),
  candle(1, 101, 102),
  candle(2, 102, 103),
  candle(3, 103, 104),
  candle(4, 104, 105),
  candle(5, 105, 106),
]

const instrument: InstrumentSnapshot = {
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
  maxLeverage: 20,
  fundingIntervalHours: 8,
}

function engineAt(cursor: number, seedBars: Candle[]) {
  const engine = PaperEngine.create('replay', 'perp', 'USDT', 10_000, config)
  const seeded = replaySeedBars(seedBars, '1h', cursor)
  if (seeded.length) engine.advance(instrument, seeded[0])
  engine.state.clock = Math.max(engine.state.clock, cursor)
  return engine
}

describe('replay cursor to simulation input', () => {
  it('only reveals candles whose entire interval has elapsed', () => {
    // Cursor sits at the close of candle 2.
    const cursor = base + 3 * hour
    const revealed = replayPriceBars(bars, '1h', cursor, 0)
    expect(revealed.map((bar) => bar.timestamp)).toEqual([
      base,
      base + hour,
      base + 2 * hour,
    ])
    // The still-open candle 3 is not revealed.
    expect(revealed.some((bar) => bar.timestamp === base + 3 * hour)).toBe(false)
  })

  it('reveals only the incremental candles after the engine clock', () => {
    const cursor = base + 4 * hour
    const revealed = replayPriceBars(bars, '1h', cursor, base + 2 * hour)
    expect(revealed.map((bar) => bar.timestamp)).toEqual([base + 2 * hour, base + 3 * hour])
  })

  it('seeds a session with exactly one completed candle', () => {
    const seed = replaySeedBars(bars, '1h', base + 3 * hour)
    expect(seed).toHaveLength(1)
    expect(seed[0].timestamp).toBe(base + 2 * hour)
    expect(seed[0].close).toBe(103)
  })

  it('never seeds a candle that is still in progress', () => {
    // Cursor one minute into candle 3: nothing after candle 2 has completed.
    const seed = replaySeedBars(bars, '1h', base + 3 * hour + 60_000)
    expect(seed[0].timestamp).toBe(base + 2 * hour)
  })

  it('rounds a cursor onto completed candle boundaries', () => {
    expect(completedThrough(base + 3 * hour, '1h')).toBe(base + 3 * hour)
    expect(completedThrough(base + 3 * hour + 30_000, '1h')).toBe(base + 3 * hour)
  })

  it('rejects bars that would re-simulate the past', () => {
    expect(isNewReplayBar({ ...toPriceBar(bars[0]), timestamp: base - 1 }, base)).toBe(false)
    expect(isNewReplayBar({ ...toPriceBar(bars[1]), timestamp: base + hour }, base)).toBe(true)
  })
})

describe('replay account isolation', () => {
  it('accepts live prices for live accounts only', () => {
    expect(acceptsLivePrices('live')).toBe(true)
    expect(acceptsLivePrices('replay')).toBe(false)
  })

  it('does not fill an order on candles before the cursor', () => {
    const cursor = base + 3 * hour
    const engine = engineAt(cursor, bars)
    const result = engine.place({
      instrument,
      side: 'buy',
      type: 'market',
      qty: 1,
      leverage: 1,
      now: cursor,
    })
    expect(result.ok).toBe(true)
    // The order fills at the cursor's price (candle 2 close), not a later candle.
    expect(result.order.avgFillPrice).toBe(103)
    expect(result.order.createdAt).toBe(cursor)
  })

  it('only consumes revealed candles when stepping the cursor', () => {
    const engine = engineAt(base + 3 * hour, bars)
    engine.place({
      instrument,
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 102.8,
      leverage: 1,
      now: base + 3 * hour,
    })
    // No rest-of-candle data has been revealed yet, so nothing can fill.
    expect(engine.state.fills).toHaveLength(0)

    const stepOne = replayPriceBars(bars, '1h', base + 4 * hour, base + 3 * hour)
    expect(stepOne).toHaveLength(1)
    for (const bar of stepOne) engine.advance(instrument, bar)
    expect(engine.state.fills).toHaveLength(1)
    expect(engine.state.fills[0].price).toBe(102.8)
    // The engine clock tracks the last bar it processed; the desk then pins it
    // to the replay cursor so nothing earlier can ever be re-simulated.
    expect(engine.state.clock).toBe(base + 3 * hour)
  })

  it('refuses to advance when a stale candle is supplied', () => {
    const engine = engineAt(base + 3 * hour, bars)
    expect(engine.advance(instrument, toPriceBar(bars[0]))).toBe(false)
    expect(engine.state.clock).toBe(base + 3 * hour)
  })

  it('keeps a practice session independent from a live account', () => {
    const practice = engineAt(base + 3 * hour, bars)
    const live = PaperEngine.create('live', 'perp', 'USDT', 10_000, config)
    live.observePrice(instrument, { time: base + 10 * hour, price: 500, source: 'last' })
    live.place({ instrument, side: 'buy', type: 'market', qty: 1, leverage: 1, now: base + 10 * hour })
    practice.place({ instrument, side: 'buy', type: 'market', qty: 1, leverage: 1, now: base + 3 * hour })
    // The live fill at 500 must never appear in the practice account.
    expect(practice.state.fills).toHaveLength(1)
    expect(practice.state.fills[0].price).toBe(103)
    expect(live.state.fills[0].price).toBe(500)
    expect(practice.state.accountId).not.toBe(live.state.accountId)
  })
})
