import { durationMs, type Candle, type Interval } from './market'

/** UTC instant through which candles have completed. */
export interface ReplayCursor {
  start: number
  through: number
  revision: number
}

export function candleEnd(timestamp: number, interval: Interval) {
  if (interval !== '1M') return timestamp + durationMs(interval)
  const date = new Date(timestamp + 86400000)
  const year = date.getUTCFullYear(), month = date.getUTCMonth()
  return timestamp + Date.UTC(year, month + 1, 1) - Date.UTC(year, month, 1)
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
