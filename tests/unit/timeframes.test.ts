import { expect, it } from 'vitest'
import { aggregateCandles, bucketStart, readTimeframes, timeframeSource } from '../../src/lib/timeframes'
import type { Candle } from '../../src/lib/market'

const minute = 60000
function row(timestamp: number, price: number, volume: number): Candle {
  return { timestamp, open: price, high: price + 2, low: price - 1, close: price + 1, volume, trades: 1 }
}

it('uses a native frame or the largest exact and aligned source', () => {
  const venue = { exchange: 'binance' as const, timeframes: ['1m', '3m', '5m', '15m', '4h', '1d', '6h'] as const }
  const market = { ...venue, timeframes: [...venue.timeframes] }
  expect(timeframeSource(market, '6h')).toBe('6h')
  expect(timeframeSource(market, '7m')).toBe('1m')
  expect(timeframeSource(market, '45m')).toBe('15m')
  expect(timeframeSource(market, '2d')).toBe('1d')
  expect(timeframeSource({ ...market, exchange: 'okx' }, '2d')).toBe('4h')
  expect(timeframeSource({ ...market, timeframes: ['5m'] }, '7m')).toBeUndefined()
})

it('preserves first open, extrema and last close and sums unique source bars', () => {
  const rows = [row(2 * minute, 10, 2), row(3 * minute, 12, 5)]
  expect(aggregateCandles([rows[1], ...rows], '2m', '1m', 5 * minute)).toEqual([
    { timestamp: 2 * minute, open: 10, high: 14, low: 9, close: 13, volume: 7, trades: 2 },
  ])
})

it('omits gaps and keeps the contiguous unfinished bucket', () => {
  const rows = [row(3 * minute, 10, 2), row(5 * minute, 12, 5), row(6 * minute, 13, 1)]
  expect(aggregateCandles(rows, '3m', '1m', 6.5 * minute)).toEqual([rows[2]])
  expect(aggregateCandles(rows, '3m', '1m', 7.5 * minute)).toEqual([])
})

it('aligns UTC weeks on Monday and sanitizes saved preferences', () => {
  expect(bucketStart(Date.UTC(2026, 10, 25), '1w')).toBe(Date.UTC(2026, 10, 23))
  expect(bucketStart(17 * minute, '7m')).toBe(14 * minute)
  expect(readTimeframes(['7m', '0m', '07m', '7m', '2d', '1.5h', '2M'])).toEqual(['7m', '2d'])
})
