import { describe, expect, it, vi } from 'vitest'
import { AdvancedStudyRunner, advancedParams, advancedStudies, trimNativeTrix, validAdvancedParams } from '../../src/lib/advanced-studies'
import type { AdvancedContext, StudyBar } from '../../src/lib/advanced-study-types'
import { pivotLevels, sessionCalendar } from '../../src/lib/session-studies'
import { flowBucket, observeFlow, reportedFlow, TradeFlow } from '../../src/lib/order-flow-studies'
import { aggregateCandles } from '../../src/lib/timeframes'
import type { ExchangeHub } from '../../src/lib/exchanges/hub'
import type { Trade } from '../../src/lib/exchanges/types'
import { BinanceProvider } from '../../src/lib/exchanges/binance'
import type { Instrument } from '../../src/lib/exchanges/types'

const minute = 60000, day = 86400000, open = Date.UTC(2025, 0, 1)
const rows = (prices: number[], span = minute, time = open): StudyBar[] => prices.map((close, i) => ({
  timestamp: time + i * span, open: close, high: close + 1, low: close - 1, close, volume: i + 1,
}))
const run = (name: string, bars: StudyBar[], params: number[], context: AdvancedContext = { interval: '1m' }) =>
  advancedStudies[name].calculate!(bars, params, context)

describe('trend, momentum, and statistics', () => {
  it('uses latest tied extremes and respects Aroon warmup', () => {
    const bars = rows([10, 12, 11, 12])
    expect(run('AROON', bars, [3])[2].up).toBeUndefined()
    expect(run('AROON', bars, [3])[3]).toEqual({ up: 100, down: 0 })
    expect(run('AROONOSC', bars, [3])[3].value).toBe(100)
  })
  it('matches independently computed true ranges and Chandelier levels', () => {
    const bars = rows([10, 11, 10])
    expect(run('CHOP', bars, [3])[2].value).toBeCloseTo(100 * Math.log(2) / Math.log(3))
    expect(run('CHANDELIER', bars, [3, 3])[2]).toEqual({ long: 6, short: 15 })
  })
  it('plots weighted ribbon averages and least-squares residual bands', () => {
    const bars = rows([1, 2, 4])
    expect(run('RIBBON', bars, [2, 3, 4, 5, 6, 7], { interval: '1m', average: 'wma' })[2].ma0).toBeCloseTo(10 / 3)
    expect(run('RIBBON', bars, [2, 3, 4, 5, 6, 7], { interval: '1m', average: 'sma', source: 'high' })[2].ma1).toBeCloseTo(10 / 3)
    const fit = run('LINREG', bars, [3, 2])
    expect(fit[1].middle).toBeUndefined()
    expect(fit[2].middle).toBeCloseTo(23 / 6)
    expect(fit[2].upper).toBeCloseTo(23 / 6 + 2 * Math.sqrt(1 / 18))
    expect(run('LINREG', rows([2, 4, 6, 8]), [3, 2])[3].middle).toBeCloseTo(8)
  })
  it('calculates TSI, Connors RSI and Fisher with valid warmup', () => {
    const tsi = run('TSI', rows([10, 12, 11]), [1, 2, 1])
    expect(tsi[1].value).toBeUndefined()
    expect(tsi[2].value).toBeCloseTo(100 / 3)
    expect(tsi[2].signal).toBe(tsi[2].value)
    const connors = run('CRSI', rows([10, 11, 12, 11, 13]), [1, 1, 2])
    expect(connors[2].value).toBeUndefined()
    expect(connors[3].value).toBe(0)
    expect(connors[4].value).toBe(100)
    const fisher = run('FISHER', rows([10, 12, 10]), [2])
    expect(fisher[1].value).toBeCloseTo(Math.log(1.33 / .67) / 2)
    expect(fisher[2].trigger).toBe(fisher[1].value)
  })
  it('corrects native TRIX warmup and finds a squeeze on a steadily rising range', () => {
    const bars = rows([10, 11, 12, 13])
    const squeeze = run('SQUEEZE', bars, [2, 1, 2, 1.5])
    expect(squeeze[1].value).toBeUndefined()
    expect(squeeze[2]).toMatchObject({ on: 0, value: .5 })
    const native = [{}, {}, {}, { trix: 0 }, { trix: 100 / 3 }, { trix: 25 }]
    const trix = trimNativeTrix(native, 2, 2)
    expect(trix[3].trix).toBeUndefined()
    expect(trix[4].maTrix).toBeUndefined()
    expect(trix[5].maTrix).toBeCloseTo((100 / 3 + 25) / 2)
  })
  it('calculates volatility, z score, Bollinger measures, ATR percentage and deviation', () => {
    expect(run('HVOL', rows([10, 20, 20]), [2, 4])[2].value).toBeCloseTo(100 * Math.log(2))
    const two = rows([10, 12])
    expect(run('ZSCORE', two, [2])[1].value).toBe(1)
    expect(run('BBWIDTH', two, [2, 2])[1].value).toBeCloseTo(400 / 11)
    expect(run('BBP', two, [2, 2])[1].value).toBe(.75)
    expect(run('STDDEV', two, [2])[1].value).toBe(1)
    expect(run('ATRP', rows([10, 11]), [2])[1].value).toBeCloseTo(200 / 11)
    expect(run('BBP', rows([10, 10]), [2, 2])[1].value).toBeUndefined()
    expect(run('HVOL', rows([-1, 0, 10]), [2, 0])[2].value).toBeUndefined()
  })
})

describe('sessions and support and resistance', () => {
  it('uses each documented pivot formula and never requires the current close', () => {
    expect(pivotLevels('classic', 14, 8, 11, 10)).toMatchObject({ p: 11, r1: 14, s2: 5, r3: 23, s4: -7 })
    expect(pivotLevels('fibonacci', 14, 8, 11, 10)).toMatchObject({ p: 11, r3: 17, s3: 5 })
    expect(pivotLevels('camarilla', 14, 8, 11, 10).r4).toBeCloseTo(14.3)
    expect(pivotLevels('camarilla', 14, 8, 11, 10).r5).toBe(19.25)
    expect(pivotLevels('woodie', 14, 8, 11, 10).p).toBe(10.5)
    expect(pivotLevels('cpr', 14, 8, 9, 10)).toMatchObject({ upper: 11 })
    const bars = rows([10, 12, 16], day / 2)
    for (const name of ['PIVOT', 'FIBPIV', 'CAMARILLA', 'WOODIE', 'CPR']) {
      expect(run(name, bars, [], { interval: '12h' })[1]).toEqual({})
      expect(run(name, bars, [], { interval: '12h' })[2].p).toBe(name === 'WOODIE' ? 13.5 : 34 / 3)
    }
  })
  it('requires full prior days, weeks and months and follows the configured IANA boundary', () => {
    expect(run('PDHL', rows([10, 12, 16], day / 2), [], { interval: '12h' })[2]).toEqual({ high: 13, low: 9 })
    const week = rows([1, 2, 3, 4, 5, 6, 7, 8], day, Date.UTC(2025, 0, 6))
    expect(run('PWHL', week, [], { interval: '1d' })[7]).toEqual({ high: 8, low: 0 })
    const month = rows(Array.from({ length: 32 }, (_, n) => n + 2), day)
    expect(run('PMHL', month, [], { interval: '1d' })[31]).toEqual({ high: 33, low: 1 })
    expect(run('PDHL', rows([10, 12], day / 2, open + day / 2), [], { interval: '12h' })[1]).toEqual({})
    const ny = sessionCalendar('America/New_York', 0, 'day')
    expect(ny(Date.UTC(2026, 2, 8, 5)).boundary).toBe(true)
    expect(ny(Date.UTC(2026, 2, 9, 4)).boundary).toBe(true)
    expect(ny(Date.UTC(2026, 2, 9, 5)).boundary).toBe(false)
    expect(sessionCalendar('UTC', 90, 'day')(open + 90 * minute).boundary).toBe(true)
  })
  it('uses base-volume weights, resets daily, and excludes current volume from the RVOL baseline', () => {
    const bars = rows([10, 14, 18], day / 2)
    bars[1].volume = 3
    bars[2].volume = 8
    const result = run('VWAP', bars, [1, 0, 0], { interval: '12h' })
    expect(result[1].vwap).toBe(13)
    expect(result[1].u1).toBeCloseTo(13 + Math.sqrt(3))
    expect(result[1].u2).toBeUndefined()
    expect(result[2].vwap).toBe(18)
    expect(run('RVOL', bars, [2])[2].value).toBe(4)
    expect(run('SESSION', bars, [], { interval: '12h' })[1]).toEqual({ open: 10, high: 15, low: 9 })
    expect(run('SESSION', bars, [], { interval: '12h' })[2]).toEqual({ open: 18, high: 19, low: 17 })
  })
})

describe('confirmed price structure', () => {
  it('confirms swings before labeling HH/LL, BOS and CHoCH', () => {
    const bars = rows([9, 12, 10, 8, 15, 12, 6, 10]).map((bar, i) => ({
      ...bar, high: [10, 14, 12, 13, 16, 15, 8, 11][i], low: [8, 10, 9, 7, 11, 9, 5, 8][i],
    }))
    expect(run('SWING', bars.slice(0, 2), [1, 1])[1].marks).toBeUndefined()
    expect(run('SWING', bars, [1, 1])[2].marks).toContainEqual({ value: 14, text: 'SH' })
    expect(run('HHLL', bars, [1, 1])[5].marks).toContainEqual({ value: 16, text: 'HH' })
    expect(run('HHLL', bars, [1, 1])[7].marks).toContainEqual({ value: 5, text: 'LL', down: true })
    expect(run('BOS', bars, [1, 1])[4].marks).toContainEqual({ value: 14, text: 'BOS', down: false })
    expect(run('CHOCH', bars, [1, 1])[6].marks).toContainEqual({ value: 7, text: 'CHoCH', down: true })
    const equal = rows([10, 14, 10, 14.1, 10])
    expect(run('EQUAL', equal, [1, 1, 1])[4].marks).toContainEqual({ value: 15.1, text: 'EQH' })
    expect(run('EQUAL', equal, [1, 1, .1])[4].marks).toBeUndefined()
  })
  it('creates gaps after the third close and distinguishes touch from fill', () => {
    const bars = rows([9, 12, 14, 12, 10])
    const result = run('FVG', bars, [0, 10])
    expect(result[1].bullHigh).toBeUndefined()
    expect(result[2]).toMatchObject({ bullHigh: 13, bullLow: 10 })
    expect(result[3].bullHigh).toBe(13)
    expect(result[4].bullHigh).toBeUndefined()
    expect(run('FVG', bars, [0, 10], { interval: '1m', mitigation: 'touch' })[3].bullHigh).toBeUndefined()
  })
})

describe('aggressor-side volume', () => {
  it('uses published sides, reconciles live buckets and excludes them during replay', () => {
    const bars = rows([10, 11, 13])
    Object.assign(bars[0], { volume: 8, buyVolume: 6 })
    Object.assign(bars[1], { volume: 8, buyVolume: 3 })
    const live = new Map([[bars[2].timestamp, { buy: 1, sell: 2 }]])
    expect(run('TAKER', bars, [])[0]).toEqual({ buy: 6, sell: -2 })
    expect(run('VDELTA', bars, []).map((result) => result.value)).toEqual([4, -2, undefined])
    expect(run('CVD', bars, [], { interval: '1m', flow: live }).map((result) => result.value)).toEqual([4, 2, 1])
    expect(run('CVD', bars, [], { interval: '1m', flow: live, through: open + 3 * minute })[2]).toEqual({})
    expect(reportedFlow(bars[2], { buy: 2, sell: 2 })).toBeUndefined()
    expect(reportedFlow({ ...bars[2], buyVolume: 0 })).toEqual({ buy: 0, sell: 3 })
  })
  it('deduplicates live trades and releases a shared observer only after its last consumer', () => {
    const flow = new TradeFlow('1m', open, open)
    const trade = (id: string, time: number, size: number, side: Trade['side'] = 'buy'): Trade => ({ id, time, size, side, price: 10 })
    const start = trade('0', open + 100, 3), buy = trade('1', open + minute + 100, 7)
    flow.accept([start, buy, buy])
    flow.accept([trade('2', open + minute + 200, 2, 'sell')])
    expect(flow.bins.get(open)).toBeUndefined()
    expect(flow.bins.get(open + minute)).toEqual({ buy: 7, sell: 2 })
    expect(flowBucket(Date.UTC(2025, 1, 1), '1M', open - 8 * 3600000)).toBe(Date.UTC(2025, 0, 31, 16))
    const stop = vi.fn(), subscribeTrades = vi.fn(() => stop)
    const hub = { subscribeTrades } as unknown as ExchangeHub
    const first = observeFlow(hub, 'key', '1m', 0), second = observeFlow(hub, 'key', '1m', 0)
    expect(first.series).toBe(second.series)
    expect(subscribeTrades).toHaveBeenCalledTimes(1)
    first.close()
    expect(stop).not.toHaveBeenCalled()
    second.close()
    expect(stop).toHaveBeenCalledTimes(1)
  })
  it('aggregates the taker field only when all underlying custom-timeframe buckets have it', () => {
    const bars = rows([10, 12], minute, open).map((bar, i) => ({ ...bar, trades: 1, volume: 3, buyVolume: i + 1 }))
    expect(aggregateCandles(bars, '2m', '1m', open + 2 * minute)[0].buyVolume).toBe(3)
    const missing = bars.map(({ buyVolume, ...bar }, i) => i ? bar : { ...bar, buyVolume })
    expect(aggregateCandles(missing, '2m', '1m', open + 2 * minute)[0].buyVolume).toBeUndefined()
  })
  it('reads the Binance taker-buy base field for spot and linear futures and rejects an invalid value', async () => {
    const sample = (timestamp: number, taker: string) => [timestamp, '10', '12', '9', '11', '5', timestamp + minute - 1, '55', 12, taker, '25', '0']
    const response = [sample(open, '2'), sample(open + minute, '7')]
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(response)))
    try {
      for (const type of ['spot', 'perp'] as const) {
        const instrument = { type, symbol: 'BTCUSDT' } as Instrument
        const page = await new BinanceProvider().candles({
          instrument, interval: '1m', start: open, end: open + 2 * minute - 1, limit: 10,
        }, new AbortController().signal)
        expect(page.candles.map((bar) => bar.buyVolume)).toEqual([2, undefined])
        expect(reportedFlow(page.candles[0])).toEqual({ buy: 2, sell: 3 })
      }
    } finally { vi.unstubAllGlobals() }
  })
})

it('reuses completed results across updates and cuts replay and gap windows correctly', () => {
  const engine = new AdvancedStudyRunner()
  const bars = rows([10, 12, 100])
  const context = { interval: '1m' as const }
  const initial = engine.calculate('STDDEV', bars, [2], context, 0, undefined, open + 2 * minute + 10)
  expect(initial).toEqual([{}, { value: 1 }, {}])
  bars[2] = { ...bars[2], close: 9000 }
  expect(engine.calculate('STDDEV', bars, [2], context, 0, undefined, open + 2 * minute + 50)).toBe(initial)
  expect(engine.evaluations).toBe(1)
  engine.retain(new Set())
  expect(engine.calculate('STDDEV', bars, [2], context, 0, undefined, open + 2 * minute + 70)).toEqual(initial)
  expect(engine.evaluations).toBe(2)
  expect(engine.calculate('STDDEV', bars, [2], context, 0, undefined, open + 3 * minute)[2].value).toBeGreaterThan(100)
  expect(engine.calculate('STDDEV', bars, [2], { ...context, through: open + 2 * minute })[2]).toEqual({})
  const gapped = [bars[0], bars[1], { ...bars[2], timestamp: open + 5 * minute }]
  expect(engine.calculate('STDDEV', gapped, [2], context, 0, undefined, open + 6 * minute)[2]).toEqual({})
  const prices = rows([8, 13, 9])
  expect(engine.calculate('SWING', prices, [1, 1], { ...context, through: open + 2 * minute })[2].marks).toBeUndefined()
  expect(engine.calculate('SWING', prices, [1, 1], { ...context, through: open + 3 * minute })[2].marks).toHaveLength(1)
})

it('keeps compatible stored VWAP parameters and validates numeric bounds', () => {
  expect(advancedParams('VWAP', [])).toEqual([0, 0, 0])
  expect(validAdvancedParams('CHOP', [1])).toBe(false)
  expect(validAdvancedParams('LINREG', [20, 1.5])).toBe(true)
})
