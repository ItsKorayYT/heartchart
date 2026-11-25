import { durationMs, isInterval, mergeCandles, type Candle, type Interval } from './market'
import type { Instrument } from './exchanges/types'

export const sourceHistoryLimit = 5000

export function readTimeframes(value: unknown): Interval[] {
  return Array.isArray(value) ? [...new Set(value.filter(isInterval))] : []
}

export function bucketStart(timestamp: number, frame: Interval) {
  const origin = frame.endsWith('w') ? Date.UTC(1970, 0, 5) : 0
  const width = durationMs(frame)
  return origin + Math.floor((timestamp - origin) / width) * width
}

export function timeframeSource(market: Pick<Instrument, 'timeframes' | 'exchange' | 'synthetic'>, frame: Interval, utc = false) {
  const localBoundary = utc && market.exchange === 'okx' && durationMs(frame) > 14400000
  if (market.timeframes.includes(frame) && !localBoundary) return frame
  if (market.synthetic) return frame === '1M' ? undefined : frame
  if (frame === '1M') return undefined
  const width = durationMs(frame)
  return market.timeframes.reduce<Interval | undefined>((best, candidate) => {
    const step = durationMs(candidate)
    // OKX's existing higher-frame series opens at UTC+8. The smaller
    // intervals below tile UTC boundaries exactly.
    const maxStep = market.exchange === 'okx' ? 4 * 3600000 : 86400000
    return step <= maxStep && width <= step * sourceHistoryLimit &&
      width % step === 0 && (!best || step > durationMs(best))
      ? candidate
      : best
  }, undefined)
}

/** Missing source rows leave a gap. Only the current bucket may be incomplete. */
export function aggregateCandles(
  bars: Candle[],
  frame: Interval,
  source: Interval,
  now = Date.now(),
) {
  const width = durationMs(frame), step = durationMs(source)
  const result: Candle[] = []
  let bucket: Candle | undefined
  let next = 0
  function finish() {
    if (bucket && next === Math.min(bucket.timestamp + width, bucketStart(now, source) + step))
      result.push(bucket)
  }
  for (const bar of mergeCandles(bars)) {
    if (bar.timestamp > now) break
    const start = bucketStart(bar.timestamp, frame)
    if (bucket && start !== bucket.timestamp) {
      finish()
      bucket = undefined
    }
    if (bar.timestamp === start) {
      bucket = { ...bar }
      next = bar.timestamp + step
    } else if (bucket && bar.timestamp === next) {
      bucket.high = Math.max(bucket.high, bar.high)
      bucket.low = Math.min(bucket.low, bar.low)
      bucket.close = bar.close
      bucket.volume += bar.volume
      bucket.trades += bar.trades
      if (bucket.buyVolume !== undefined && bar.buyVolume !== undefined) bucket.buyVolume += bar.buyVolume
      else delete bucket.buyVolume
      next += step
    }
  }
  finish()
  return result
}
