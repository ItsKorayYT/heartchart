import {
  mergeCandles,
  validCandle,
  intervals,
  type Candle,
  type Interval,
} from '../market'
import type { CandlePage, ExchangeFeed, FeedHandlers } from './types'

/** Every canonical timeframe, in menu order. */
export const allIntervals: Interval[] = [...intervals]
export const binanceIntervals: Interval[] = [...intervals, '6h']
export const hyperliquidIntervals: Interval[] = [...intervals]
export const bybitIntervals: Interval[] = [...intervals.filter(
  (i) => i !== '8h' && i !== '3d',
), '6h']
export const okxIntervals: Interval[] = [...intervals.filter((i) => i !== '8h'), '6h', '2d']

export const bybitInterval: Partial<Record<Interval, string>> = {
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '4h': '240',
  '6h': '360',
  '12h': '720',
  '1d': 'D',
  '1w': 'W',
  '1M': 'M',
}

export const okxInterval: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '2h': '2H',
  '4h': '4H',
  '6h': '6H',
  '12h': '12H',
  '1d': '1D',
  '2d': '2D',
  '3d': '3D',
  '1w': '1W',
  '1M': '1M',
}

export function bar(
  timestamp: unknown,
  open: unknown,
  high: unknown,
  low: unknown,
  close: unknown,
  volume: unknown,
  trades: unknown = 0,
): Candle | null {
  const values = [timestamp, open, high, low, close, volume].map(Number)
  if (values.some((v) => !Number.isFinite(v))) return null
  const count = Number(trades)
  return validCandle({
    timestamp: values[0],
    open: values[1],
    high: values[2],
    low: values[3],
    close: values[4],
    volume: Math.max(0, values[5]),
    trades: Number.isFinite(count) ? count : 0,
  })
}

export interface WindowOptions {
  start: number
  end: number
  step: number
  pageSize: number
  /** Returns up to `limit` bars ascending, beginning at `start`. */
  fetchPage: (start: number, end: number, limit: number) => Promise<Candle[]>
}

/**
 * Collects a candle window from an exchange page API and probes one bar
 * before `start` so the chart knows whether older history exists.
 */
export async function candleWindow(options: WindowOptions): Promise<CandlePage> {
  const { start, end, step, pageSize, fetchPage } = options
  const bars: Candle[] = []
  let cursor = start
  for (let page = 0; page < 8 && cursor <= end; page++) {
    const rows = (
      await fetchPage(cursor, end, pageSize)
    ).filter((row) => row.timestamp >= start && row.timestamp <= end)
    if (!rows.length) break
    bars.push(...rows)
    const next = rows[rows.length - 1].timestamp + step
    if (next <= cursor) break
    cursor = next
  }
  const candles = mergeCandles(bars).filter(
    (row) => row.timestamp >= start && row.timestamp <= end,
  )
  let hasMore = false
  if (candles.length) {
    try {
      const probe = await fetchPage(start - step, start - 1, 5)
      hasMore = probe.some(
        (row) => row.timestamp >= start - step && row.timestamp < start,
      )
    } catch {
      hasMore = false
    }
  }
  return { candles, hasMore, pageSize }
}

/** Converts a provider timestamp to milliseconds without assuming units. */
export function millis(value: unknown): number | undefined {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return undefined
  return n < 1e12 ? Math.round(n * 1000) : Math.round(n)
}

/** Native step size in quote currency from an exchange tick size. */
export function stepDecimals(step: unknown): number {
  const n = Number(step)
  if (!Number.isFinite(n) || n <= 0) return 0
  const text = n.toFixed(12).replace(/0+$/, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : Math.min(12, text.length - dot - 1)
}

/**
 * Feed for providers that only offer REST snapshots (end-of-day aggregators).
 * Every subscription is a safe no-op so charts keep working with polling.
 */
export class StaticFeed implements ExchangeFeed {
  state = 'Idle' as const
  constructor(private handlers?: FeedHandlers) {}
  subscribeCandles() {
    return () => {}
  }
  subscribeTrades() {
    return () => {}
  }
  subscribeBook() {
    return () => {}
  }
  subscribeStats() {
    return () => {}
  }
  reconnect() {
    this.handlers?.state('Idle')
  }
  close() {}
}
