/**
 * Pure helpers that turn a replay cursor into simulation input.
 *
 * These are the only functions allowed to decide which candles a practice
 * account may see. Keeping them pure makes the no-look-ahead guarantee testable
 * without a browser or a chart.
 */
import { replayCandles } from '../replay'
import { durationMs, type Candle, type Interval } from '../market'
import type { PriceBar } from './types'

/** Converts a normalised candle into the engine's price bar. */
export function toPriceBar(bar: Candle): PriceBar {
  return {
    timestamp: bar.timestamp,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  }
}

/** Rounds a replay cursor back to the close of a completed candle. */
export function completedThrough(cursor: number, interval: Interval) {
  if (interval === '1M') {
    const date = new Date(cursor)
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
  }
  const size = durationMs(interval)
  return size > 0 ? Math.floor(cursor / size) * size : cursor
}

/**
 * Bars revealed by moving the cursor from `after` to `cursor`.
 *
 * A bar is only revealed once its **entire** interval has elapsed at the cursor,
 * so an in-progress candle can never inform a simulated order.
 */
export function replayPriceBars(
  bars: Candle[],
  interval: Interval,
  cursor: number,
  after: number,
): PriceBar[] {
  return replayCandles(bars, interval, cursor, after).map(toPriceBar)
}

/**
 * The single completed candle used to seed a fresh practice session so the
 * account has a last price at the cursor. Older candles are irrelevant (the
 * account starts flat) and later candles must never be used.
 */
export function replaySeedBars(bars: Candle[], interval: Interval, cursor: number): PriceBar[] {
  return replayCandles(bars, interval, cursor, 0).slice(-1).map(toPriceBar)
}

/**
 * True when a price observation may reach an account of this kind.
 *
 * Live accounts accept live ticks. Replay accounts accept replay candles only,
 * which is what keeps a historical practice session isolated from the market.
 */
export function acceptsLivePrices(kind: 'live' | 'replay') {
  return kind === 'live'
}

/** True when the bar is at or after the engine clock (never re-simulate the past). */
export function isNewReplayBar(bar: PriceBar, clock: number) {
  return Number.isFinite(bar.timestamp) && bar.timestamp >= clock
}
