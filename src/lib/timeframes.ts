import { durationMs, isInterval, mergeCandles, reportedBuyVolume, type Candle, type Interval } from './market'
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

export function timeframeSource(market: Pick<Instrument, 'timeframes' | 'exchange' | 'synthetic' | 'reference'>, frame: Interval, utc = false) {
  const localBoundary = utc && market.exchange === 'okx' && durationMs(frame) > 14400000
  if (market.timeframes.includes(frame) && !localBoundary) return frame
  if (market.reference) return undefined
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
    const buyVolume = reportedBuyVolume(bar)
    const start = bucketStart(bar.timestamp, frame)
    if (bucket && start !== bucket.timestamp) {
      finish()
      bucket = undefined
    }
    if (bar.timestamp === start) {
      bucket = { ...bar }
      if (buyVolume === undefined) delete bucket.buyVolume
      next = bar.timestamp + step
    } else if (bucket && bar.timestamp === next) {
      bucket.high = Math.max(bucket.high, bar.high)
      bucket.low = Math.min(bucket.low, bar.low)
      bucket.close = bar.close
      bucket.volume += bar.volume
      bucket.trades += bar.trades
      if (bucket.buyVolume !== undefined && buyVolume !== undefined) bucket.buyVolume += buyVolume
      else delete bucket.buyVolume
      next += step
    }
  }
  finish()
  return result
}

/** Resolves the aggregation anchor for an instrument's session calendar. */
export type AnchorResolver = (timestamp: number) => number | undefined

/**
 * Session-anchored bucket start.
 *
 * Continuous markets fall back to epoch alignment. Exchanges with sessions
 * anchor buckets to the trading day's first open so a 2h candle never straddles
 * the overnight close or a weekend.
 */
export function anchoredBucketStart(
  timestamp: number,
  frame: Interval,
  anchor: AnchorResolver,
) {
  const at = anchor(timestamp)
  if (at === undefined) return bucketStart(timestamp, frame)
  const width = durationMs(frame)
  return at + Math.floor((timestamp - at) / width) * width
}

/**
 * Aggregates source candles into a larger frame without inventing data.
 *
 * Buckets are cut at session openings. Within a trading day a lunch break or a
 * halt simply contributes no rows: the bar keeps real open/high/low/close and
 * the summed volume of the rows that exist. The session's trailing bucket is
 * emitted as-is (a real, shorter trading window) instead of being dropped.
 */
export function aggregateAnchoredCandles(
  bars: Candle[],
  frame: Interval,
  source: Interval,
  anchor: AnchorResolver,
  now = Date.now(),
) {
  const result: Candle[] = []
  let bucket: Candle | undefined
  const flush = () => {
    if (bucket) result.push(bucket)
    bucket = undefined
  }
  for (const bar of mergeCandles(bars)) {
    if (bar.timestamp > now) break
    const buyVolume = reportedBuyVolume(bar)
    const start = anchoredBucketStart(bar.timestamp, frame, anchor)
    if (bucket && start !== bucket.timestamp) flush()
    if (!bucket) {
      bucket = { ...bar, timestamp: start }
      if (buyVolume === undefined) delete bucket.buyVolume
    }
    else {
      bucket.high = Math.max(bucket.high, bar.high)
      bucket.low = Math.min(bucket.low, bar.low)
      bucket.close = bar.close
      bucket.volume += bar.volume
      bucket.trades += bar.trades
      // Never invent aggressor-side volume: the bucket only keeps a reported
      // taker-buy total when every contributing source row reported one.
      if (bucket.buyVolume !== undefined && buyVolume !== undefined)
        bucket.buyVolume += buyVolume
      else delete bucket.buyVolume
    }
  }
  flush()
  return result
}

/** Aggregates using the session anchor when the instrument has sessions. */
export function aggregateForInstrument(
  bars: Candle[],
  frame: Interval,
  source: Interval,
  anchor: AnchorResolver | undefined,
  now = Date.now(),
) {
  return anchor
    ? aggregateAnchoredCandles(bars, frame, source, anchor, now)
    : aggregateCandles(bars, frame, source, now)
}
