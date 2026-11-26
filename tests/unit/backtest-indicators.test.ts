import { describe, expect, it } from 'vitest'
import {
  atr,
  bollinger,
  canonicalKey,
  createSeriesCache,
  donchian,
  ema,
  emaValues,
  firstDefinedIndex,
  hasVolume,
  macd,
  priceSeries,
  rsi,
  rsiValues,
  sma,
  smaValues,
  supertrend,
  volume,
  volumeSma,
  vwap,
} from '../../src/lib/backtest/indicators'
import type { Candle } from '../../src/lib/market'

/** Flat candle whose close is the supplied value. */
function candleAt(value: number, timestamp = 1, volume = 1): Candle {
  return { timestamp, open: value, high: value, low: value, close: value, volume, trades: 1 }
}

/** Flat-OHLC candle series from the supplied closes (one hour apart). */
function seriesOf(values: number[], start = 1_000, step = 3_600_000): Candle[] {
  return values.map((value, index) => candleAt(value, start + index * step))
}

describe('priceSeries', () => {
  const bar: Candle = { timestamp: 1, open: 10, high: 12, low: 8, close: 11, volume: 5, trades: 2 }

  it('selects the requested OHLC source', () => {
    expect(priceSeries([bar], 'open')).toEqual([10])
    expect(priceSeries([bar], 'high')).toEqual([12])
    expect(priceSeries([bar], 'low')).toEqual([8])
    expect(priceSeries([bar], 'close')).toEqual([11])
    expect(priceSeries([bar], 'hl2')).toEqual([10])
    // (12 + 8 + 11) / 3
    expect(priceSeries([bar], 'hlc3')[0]).toBeCloseTo(10.3333333, 6)
    // Defaults to close.
    expect(priceSeries([bar])).toEqual([11])
  })
})

describe('sma and ema', () => {
  it('computes a known simple moving average with warmup', () => {
    // Closes 1..5, period 3: means 1+2+3 / 3 = 2, 2+3+4 / 3 = 3, 3+4+5 / 3 = 4.
    expect(sma(seriesOf([1, 2, 3, 4, 5]), 3)).toEqual([undefined, undefined, 2, 3, 4])
  })

  it('computes a seeded exponential moving average with warmup', () => {
    // Seed at index 2 = mean(1,2,3) = 2; alpha = 2 / (3 + 1) = 0.5.
    // index 3 = 2 + (4 - 2) * 0.5 = 3; index 4 = 3 + (5 - 3) * 0.5 = 4.
    expect(ema(seriesOf([1, 2, 3, 4, 5]), 3)).toEqual([undefined, undefined, 2, 3, 4])
  })

  it('holds the average across leading undefined input and ignores malformed periods', () => {
    // Seed uses the first two defined values (1 and 2) at index 2.
    expect(emaValues([undefined, 1, 2, 3], 2)).toEqual([
      undefined,
      undefined,
      1.5,
      1.5 + (3 - 1.5) * (2 / 3),
    ])
    // A period of 0 or NaN falls back to a period of 1, which is defined at index 0.
    expect(smaValues([4, 5, 6], 0)).toEqual([4, 5, 6])
    expect(smaValues([4, 5, 6], Number.NaN)).toEqual([4, 5, 6])
  })

  it('returns undefined for every slot shorter than the period', () => {
    expect(smaValues([1, 2], 5)).toEqual([undefined, undefined])
    expect(emaValues([1, 2], 5)).toEqual([undefined, undefined])
  })
})

describe('rsi', () => {
  it('matches hand-computed Wilder values', () => {
    // Closes 10,11,12,11,10,9; period 2.
    // deltas: +1,+1,-1,-1,-1
    // i=2: avgGain=1, avgLoss=0 -> 100
    // i=3: avgGain=0.5, avgLoss=0.5 -> 50
    // i=4: avgGain=0.25, avgLoss=0.75 -> RS=1/3 -> 25
    // i=5: avgGain=0.125, avgLoss=0.875 -> RS=1/7 -> 12.5
    expect(rsi(seriesOf([10, 11, 12, 11, 10, 9]), 2)).toEqual([
      undefined,
      undefined,
      100,
      50,
      25,
      12.5,
    ])
  })

  it('reports 100 for a pure uptrend and stays undefined below the warmup', () => {
    expect(rsi(seriesOf([1, 2, 3, 4]), 3)).toEqual([undefined, undefined, undefined, 100])
    expect(rsiValues([5], 14)).toEqual([undefined])
  })
})

describe('macd', () => {
  it('computes known line, signal and histogram values', () => {
    // closes 1..5, fast 2 / slow 3 / signal 2.
    // fast EMA(2): [u, 1.5, 2.5, 3.5, 4.5]
    // slow EMA(3): [u, u, 2, 3, 4]
    // macd:      [u, u, 0.5, 0.5, 0.5]
    // signal(2): [u, u, u, 0.5, 0.5]
    // histogram: [u, u, u, 0, 0]
    const result = macd(seriesOf([1, 2, 3, 4, 5]), 2, 3, 2)
    expect(result.macd).toEqual([undefined, undefined, 0.5, 0.5, 0.5])
    expect(result.signal).toEqual([undefined, undefined, undefined, 0.5, 0.5])
    expect(result.histogram).toEqual([undefined, undefined, undefined, 0, 0])
  })
})

describe('bollinger', () => {
  it('computes middle, bands, width and percentB for an arithmetic series', () => {
    // closes 1..6, period 3, multiplier 2. Every window is an arithmetic step of
    // one, so population sd = sqrt(2/3) = 0.8164966 and percentB = 0.806186…
    const result = bollinger(seriesOf([1, 2, 3, 4, 5, 6]), 3, 2)
    expect(result.middle).toEqual([undefined, undefined, 2, 3, 4, 5])
    expect(result.upper[2]).toBeCloseTo(2 + 2 * Math.sqrt(2 / 3), 9)
    expect(result.lower[2]).toBeCloseTo(2 - 2 * Math.sqrt(2 / 3), 9)
    expect(result.width[2]).toBeCloseTo((4 * Math.sqrt(2 / 3) / 2) * 100, 6)
    expect(result.percentB[2]).toBeCloseTo(
      (3 - (2 - 2 * Math.sqrt(2 / 3))) / (4 * Math.sqrt(2 / 3)),
      9,
    )
    // PercentB of this evenly spaced series is constant.
    expect(result.percentB[5]).toBeCloseTo(result.percentB[2]!, 9)
  })
})

describe('atr', () => {
  it('matches hand-computed Wilder ATR values', () => {
    const bars: Candle[] = [
      { timestamp: 1, open: 10, high: 12, low: 8, close: 11, volume: 1, trades: 1 },
      { timestamp: 2, open: 11, high: 14, low: 9, close: 10, volume: 1, trades: 1 },
      { timestamp: 3, open: 10, high: 12, low: 6, close: 7, volume: 1, trades: 1 },
    ]
    // true ranges: 4, 5, 6; period 2 (shared wilderAtr semantics):
    // i=0: seed accumulates 4/2 = 2 (still warmup)
    // i=1: seed = 2 + 5/2 = 4.5   (first defined slot)
    // i=2: (4.5 * 1 + 6) / 2 = 5.25
    expect(atr(bars, 2)).toEqual([undefined, 4.5, 5.25])
  })
})

describe('supertrend', () => {
  it('ratchets bands and flips direction on a close through the band', () => {
    const bars: Candle[] = [
      { timestamp: 1, open: 10, high: 12, low: 8, close: 10, volume: 1, trades: 1 },
      { timestamp: 2, open: 10, high: 13, low: 9, close: 11, volume: 1, trades: 1 },
      { timestamp: 3, open: 11, high: 12, low: 5, close: 6, volume: 1, trades: 1 },
      { timestamp: 4, open: 6, high: 6, low: 4, close: 5, volume: 1, trades: 1 },
    ]
    // period 1 / multiplier 1 (ATR equals the true range):
    // i=0: atr 4, bands 14/6, starts up; line 6
    // i=1: atr 4, bands 15/7 -> ratcheted 14/7, still up; line 7
    // i=2: atr 7, bands 15.5/1.5 -> ratcheted 14/7, close 6 breaks lower; line 14, down
    // i=3: atr 2, bands 7/3 -> ratcheted 7/3, still down; line 7
    const result = supertrend(bars, 1, 1)
    expect(result.direction).toEqual([1, 1, -1, -1])
    expect(result.line).toEqual([6, 7, 14, 7])
  })
})

describe('donchian', () => {
  it('computes rolling highest high, lowest low and the middle', () => {
    const bars = [5, 6, 7, 8].map((high, index) => ({
      timestamp: index + 1,
      open: high,
      high,
      low: high - 4,
      close: high,
      volume: 1,
      trades: 1,
    }))
    // highs 5,6,7,8 and lows 1,2,3,4 with period 3.
    const result = donchian(bars, 3)
    expect(result.upper).toEqual([undefined, undefined, 7, 8])
    expect(result.lower).toEqual([undefined, undefined, 1, 2])
    expect(result.middle).toEqual([undefined, undefined, 4, 5])
  })
})

describe('vwap and volume', () => {
  const DAY = 86_400_000

  function typical(price: number, timestamp: number, volume: number): Candle {
    return { timestamp, open: price, high: price, low: price, close: price, volume, trades: 1 }
  }

  it('anchors session VWAP to the UTC day', () => {
    const bars = [typical(1, 1_000, 10), typical(3, 2_000, 30), typical(10, DAY + 500, 5)]
    // Day one: (1*10 + 3*30) / 40 = 2.5. Day two resets to 10.
    const result = vwap(bars, { anchor: 'session' })
    expect(result[0]).toBeCloseTo(1, 9)
    expect(result[1]).toBeCloseTo(2.5, 9)
    expect(result[2]).toBeCloseTo(10, 9)
  })

  it('computes a rolling volume-weighted average over the window', () => {
    const bars = [typical(1, 1_000, 10), typical(3, 2_000, 30), typical(10, 3_000, 5)]
    // index 1: (1*10 + 3*30) / 40 = 2.5
    // index 2: (3*30 + 10*5) / 35 = 4
    const result = vwap(bars, { anchor: 'rolling', period: 2 })
    expect(result[0]).toBeUndefined()
    expect(result[1]).toBeCloseTo(2.5, 9)
    expect(result[2]).toBeCloseTo(4, 9)
  })

  it('treats all-zero volume as absent data instead of fake zeros', () => {
    const bars = [typical(1, 1_000, 0), typical(2, 2_000, 0)]
    expect(hasVolume(bars)).toBe(false)
    expect(volume(bars)).toEqual([undefined, undefined])
    expect(volumeSma(bars, 2)).toEqual([undefined, undefined])
    expect(vwap(bars, { anchor: 'session' })).toEqual([undefined, undefined])
  })

  it('passes real volume through and averages it', () => {
    const bars = [typical(1, 1_000, 5), typical(2, 2_000, 0), typical(3, 3_000, 10)]
    expect(hasVolume(bars)).toBe(true)
    expect(volume(bars)).toEqual([5, 0, 10])
    // period 2: means of (5,0) and (0,10).
    expect(volumeSma(bars, 2)).toEqual([undefined, 2.5, 5])
  })
})

describe('series cache', () => {
  it('memoises by canonical ref so equivalent refs share one array', () => {
    const bars = seriesOf([1, 2, 3, 4, 5])
    const cache = createSeriesCache(bars)
    const first = cache.resolve({ id: 'ema', period: 3 })
    const second = cache.resolve({ id: 'ema', period: 3, source: 'close' })
    expect(second).toBe(first)
    expect(cache.size).toBe(1)
    expect(canonicalKey({ id: 'ema', period: 3 })).toBe(
      canonicalKey({ id: 'ema', period: 3, source: 'close' }),
    )

    cache.resolve({ id: 'sma', period: 3 })
    expect(cache.size).toBe(2)
    cache.clear()
    expect(cache.size).toBe(0)
  })

  it('resolves every indicator id to a candle-aligned series', () => {
    const bars = seriesOf([1, 2, 3, 4, 5, 6])
    const cache = createSeriesCache(bars)
    expect(cache.resolve({ id: 'price', source: 'open' })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'sma', period: 2 })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'rsi', period: 2 })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'macd', line: 'histogram' })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'bollinger', band: 'width' })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'atr', period: 2 })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'supertrend', period: 2, multiplier: 2 })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'donchian', period: 2, channel: 'lower' })).toHaveLength(bars.length)
    // All zero-volume: VWAP resolves to an all-undefined series rather than NaN.
    expect(cache.resolve({ id: 'vwap' })).toHaveLength(bars.length)
    expect(
      cache
        .resolve({ id: 'vwap' })
        .every((value) => value === undefined || Number.isFinite(value)),
    ).toBe(true)
    expect(cache.resolve({ id: 'volume' })).toHaveLength(bars.length)
    expect(cache.resolve({ id: 'volumeSma', period: 2 })).toHaveLength(bars.length)
  })

  it('reports the first defined index for warmup accounting', () => {
    expect(firstDefinedIndex([undefined, undefined, 3, 4])).toBe(2)
    expect(firstDefinedIndex([undefined, undefined])).toBe(-1)
  })

  it('never leaks NaN or Infinity into a resolved series', () => {
    const flat = seriesOf([5, 5, 5, 5, 5])
    const cache = createSeriesCache(flat)
    const refs = [
      { id: 'sma' as const, period: 2 },
      { id: 'rsi' as const, period: 2 },
      { id: 'bollinger' as const, band: 'percentB' as const },
      { id: 'bollinger' as const, band: 'width' as const },
      { id: 'macd' as const },
    ]
    for (const ref of refs) {
      for (const value of cache.resolve(ref))
        expect(value === undefined || Number.isFinite(value)).toBe(true)
    }
  })
})
