import { expect, it } from 'vitest'
import { candleEnd, replayCandles } from '../../src/lib/replay'
import { intervalMs, type Candle } from '../../src/lib/market'

const hour = intervalMs['1h']
function candle(timestamp: number): Candle {
  return { timestamp, open: 1, high: 3, low: 1, close: 2, volume: 1, trades: 1 }
}

it('reveals only candles whose entire interval has elapsed at the shared cursor', () => {
  const rows = [candle(hour), candle(2 * hour), candle(3 * hour)]
  expect(replayCandles(rows, '1h', 3 * hour)).toEqual(rows.slice(0, 2))
  expect(replayCandles(rows, '2h', 3 * hour)).toEqual(rows.slice(0, 1))
  expect(replayCandles(rows, '1h', 4 * hour, 3 * hour)).toEqual(rows.slice(2))
})

it('honors UTC month boundaries including leap February', () => {
  const feb = Date.UTC(2024, 1, 1)
  expect(candleEnd(feb, '1M')).toBe(Date.UTC(2024, 2, 1))
  expect(replayCandles([candle(feb)], '1M', Date.UTC(2024, 1, 29))).toEqual([])
})
