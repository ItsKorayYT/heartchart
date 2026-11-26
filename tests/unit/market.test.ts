import { describe, it, expect } from 'vitest'
import {
  validCandle,
  mergeCandles,
  precision,
  intervals,
  intervalMs,
  type Candle,
} from '../../src/lib/market'
import { wilderAtr, sessionVwap } from '../../src/lib/calculations'
import type { Instrument } from '../../src/lib/exchanges/types'

const bar: Candle = {
  timestamp: 3600000,
  open: 100,
  high: 110,
  low: 90,
  close: 99,
  volume: 3,
  trades: 7,
}
describe('exchange adapter', () => {
  it('validates OHLC and rejects malformed candles', () => {
    expect(validCandle(bar)?.close).toBe(99)
    expect(validCandle({ ...bar, high: 80 })).toBeNull()
    expect(validCandle({ ...bar, low: Number.NaN })).toBeNull()
  })
  it('deduplicates, orders and preserves the most complete update', () => {
    const a = bar,
      b = { ...a, timestamp: a.timestamp + 3600000 }
    expect(mergeCandles([b, a], [{ ...a, trades: 5, close: 98 }])).toEqual([
      a,
      b,
    ])
  })
  it('uses five significant figures subject to perpetual decimal precision', () => {
    expect([
      precision(62000, 5),
      precision(90.123, 2),
      precision(0.00012, 2),
      precision(1.12, 5),
    ]).toEqual([0, 3, 4, 1])
    expect(intervals).toHaveLength(14)
    expect(intervalMs['1M']).toBeGreaterThan(intervalMs['1w'])
  })
})
describe('indicators', () => {
  it('seeds Wilder ATR with mean true range and then smooths gaps', () => {
    const rows = [
      { high: 11, low: 9, close: 10 },
      { high: 15, low: 12, close: 13 },
      { high: 16, low: 13, close: 15 },
    ]
    expect(wilderAtr(rows, 2)).toEqual([{}, { atr: 3.5 }, { atr: 3.25 }])
  })
  it('weights typical prices by base volume and resets at UTC midnight', () => {
    const b = (timestamp: number, p: number, volume: number) => ({
      timestamp,
      high: p,
      low: p,
      close: p,
      volume,
    })
    expect(
      sessionVwap([b(0, 10, 0), b(1, 10, 2), b(2, 20, 1), b(86400000, 50, 3)]),
    ).toEqual([{}, { vwap: 10 }, { vwap: 40 / 3 }, { vwap: 50 }])
  })
})
