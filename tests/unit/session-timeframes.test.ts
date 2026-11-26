import { describe, expect, it } from 'vitest'
import {
  aggregateAnchoredCandles,
  aggregateCandles,
  aggregateForInstrument,
  anchoredBucketStart,
  bucketStart,
  timeframeSource,
} from '../../src/lib/timeframes'
import { calendars, sessionAnchorAt } from '../../src/lib/sessions'
import type { Candle } from '../../src/lib/market'
import type { Instrument } from '../../src/lib/exchanges/types'

const candle = (timestamp: number, open: number, close: number, volume = 1): Candle => ({
  timestamp,
  open,
  high: Math.max(open, close) + 1,
  low: Math.min(open, close) - 1,
  close,
  volume,
  trades: 1,
})

const hour = 3_600_000

describe('session-anchored aggregation', () => {
  const usEquity = calendars['us-equity']
  const anchor = (timestamp: number) => sessionAnchorAt(usEquity, timestamp)

  it('anchors buckets to the exchange session open, not UTC', () => {
    const timestamp = Date.UTC(2026, 10, 25, 15, 30) // 10:30 ET
    const anchored = anchoredBucketStart(timestamp, '4h', anchor)
    // 04:00 ET pre-market anchor (09:00 UTC); 10:30 ET falls in the second
    // four-hour window, which opens at 13:00 UTC.
    expect(anchored).toBe(Date.UTC(2026, 10, 25, 13, 0))
    // A UTC-aligned bucket would be a different, arbitrary boundary.
    expect(anchored).not.toBe(bucketStart(timestamp, '4h'))
  })

  it('never merges candles across an overnight close', () => {
    const bars: Candle[] = []
    let price = 100
    for (let index = 0; index < 6; index++) {
      // 14:30..19:30 UTC = 09:30..14:30 ET (regular session).
      const timestamp = Date.UTC(2026, 10, 25, 14, 30) + index * hour
      bars.push(candle(timestamp, price, price + 1))
      price += 1
    }
    // Next day's 14:30 UTC row must start a new bucket.
    bars.push(candle(Date.UTC(2026, 10, 26, 14, 30), 500, 501))
    const result = aggregateAnchoredCandles(
      bars,
      '4h',
      '1h',
      anchor,
      Date.UTC(2026, 11, 1),
    )
    expect(result.map((bar) => bar.timestamp)).toEqual([
      Date.UTC(2026, 10, 25, 13, 0),
      Date.UTC(2026, 10, 25, 17, 0),
      Date.UTC(2026, 10, 26, 13, 0),
    ])
    expect(result[2].open).toBe(500)
    // No synthetic rows are inserted for the closed period.
    expect(result.every((bar) => Number.isFinite(bar.open))).toBe(true)
  })

  it('keeps real OHLC when a session has a gap', () => {
    const bars = [
      candle(Date.UTC(2026, 10, 25, 14, 30), 100, 101),
      candle(Date.UTC(2026, 10, 25, 15, 30), 101, 102),
      // lunch/halt gap, then trading resumes inside a later anchored window
      candle(Date.UTC(2026, 10, 25, 18, 30), 90, 91),
    ]
    const result = aggregateAnchoredCandles(bars, '4h', '1h', anchor)
    expect(result).toHaveLength(2)
    expect(result[0].open).toBe(100)
    expect(result[0].close).toBe(102)
    expect(result[0].high).toBe(Math.max(102, 103))
    expect(result[0].volume).toBe(2)
    expect(result[1].open).toBe(90)
    expect(result[1].close).toBe(91)
  })

  it('does not invent candles for an empty closed session', () => {
    const bars = Array.from({ length: 4 }, (_, index) =>
      candle(Date.UTC(2026, 10, 25, 14, 30) + index * hour, 100 + index, 101 + index),
    )
    const result = aggregateAnchoredCandles(bars, '1d', '1h', anchor)
    expect(result.length).toBe(1)
    expect(result[0].timestamp).toBe(Date.UTC(2026, 10, 25, 9, 0))
  })

  it('falls back to epoch bucketing for continuous markets', () => {
    const bars = [candle(Date.UTC(2026, 10, 25, 1, 0), 1, 2), candle(Date.UTC(2026, 10, 25, 2, 0), 2, 3)]
    expect(
      aggregateForInstrument(bars, '4h', '1h', undefined),
    ).toEqual(aggregateCandles(bars, '4h', '1h'))
    expect(bucketStart(Date.UTC(2026, 10, 25, 2, 0), '4h')).toBe(
      Date.UTC(2026, 10, 25, 0, 0),
    )
  })

  it('selects a native source interval that tiles the requested frame', () => {
    const instrument: Pick<Instrument, 'timeframes' | 'exchange' | 'synthetic'> = {
      timeframes: ['1m', '5m', '15m', '1h', '1d'],
      exchange: 'coinbase',
    }
    expect(timeframeSource(instrument, '4h')).toBe('1h')
    expect(timeframeSource(instrument, '3d')).toBe('1d')
    expect(timeframeSource(instrument, '1M')).toBeUndefined()
  })
})
