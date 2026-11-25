import { intervalMs, type Candle, type Interval } from './market'

/** UTC instant through which candles have completed. */
export interface ReplayCursor {
  start: number
  through: number
  revision: number
}

export function candleEnd(timestamp: number, interval: Interval) {
  const date = new Date(timestamp)
  return interval === '1M'
    ? Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
    : timestamp + intervalMs[interval]
}

export function replayCandles(
  bars: Candle[],
  interval: Interval,
  through: number,
  after = 0,
) {
  return bars.filter((bar) => {
    const end = candleEnd(bar.timestamp, interval)
    return end <= through && end > after
  })
}
