import { number } from './exchanges/http'
import { candleEnd } from './replay'
import type { Interval } from './market'

export type AnalyticsMetric = 'funding' | 'interest'
export const analyticsTitles = { funding: 'Funding rate', interest: 'Open interest' } as const
export interface AnalyticsWindow { start: number; end: number }
export interface AnalyticsPoint {
  timestamp: number
  value: number
  contracts?: number
  quoteValue?: number
  usdValue?: number
}
export type WorkspaceAnalytics = Partial<Record<AnalyticsMetric, boolean>>
export const analyticsHour = 3600000
export const analyticsDay = 24 * analyticsHour

export function analyticsWindow(days: number, now = Date.now()): AnalyticsWindow {
  const end = Math.floor(now / (5 * 60000)) * 5 * 60000
  return { start: end - days * analyticsDay, end }
}

export function parseWorkspaceAnalytics(value: unknown): WorkspaceAnalytics {
  if (!value || typeof value !== 'object') return {}
  const settings = value as WorkspaceAnalytics
  return { funding: settings.funding === true, interest: settings.interest === true }
}

export function fundingChange8h(points: AnalyticsPoint[]) {
  const current = points.at(-1), previous = points.at(-2), first = points.at(-3)
  if (!current || !previous || !first) return
  const interval = current.timestamp - previous.timestamp, prior = previous.timestamp - first.timestamp
  if (interval < analyticsHour / 2 || interval > analyticsDay || prior < analyticsHour / 2 || prior > analyticsDay) return
  return (current.value / interval - previous.value / prior) * 800 * analyticsHour
}

export function analyticsPoint(timestamp: unknown, value: unknown): AnalyticsPoint | undefined {
  const time = number(timestamp), data = number(value)
  if (time === undefined || time <= 0 || data === undefined) return
  return { timestamp: time, value: data }
}

export function openInterestPoint(timestamp: unknown, base: unknown,
  other: { contracts?: unknown; quoteValue?: unknown; usdValue?: unknown } = {}) {
  const point = analyticsPoint(timestamp, base)
  if (!point || point.value < 0) return
  const nonnegative = (value: unknown) => {
    const data = number(value)
    return data !== undefined && data >= 0 ? data : undefined
  }
  return { ...point, contracts: nonnegative(other.contracts), quoteValue: nonnegative(other.quoteValue), usdValue: nonnegative(other.usdValue) }
}

export function analyticsRows<T>(input: T[], range: AnalyticsWindow, parse: (item: T) => AnalyticsPoint | undefined) {
  const points = new Map<number, AnalyticsPoint>()
  for (const row of input) {
    const point = parse(row)
    if (point && point.timestamp >= range.start && point.timestamp <= range.end)
      points.set(point.timestamp, point)
  }
  return [...points.values()].sort((a, b) => a.timestamp - b.timestamp)
}

export async function olderAnalytics<T>(range: AnalyticsWindow, pageSize: number,
  fetch: (end: number, limit: number) => Promise<T[]>, parse: (row: T) => AnalyticsPoint | undefined) {
  const points = new Map<number, AnalyticsPoint>()
  let end = range.end
  for (let page = 0; page < 8 && end >= range.start; page++) {
    const raw = await fetch(end, pageSize)
    const rows = analyticsRows(raw, { start: range.start, end }, parse)
    for (const point of rows) points.set(point.timestamp, point)
    if (raw.length < pageSize || !rows.length) break
    end = rows[0].timestamp - 1
  }
  return [...points.values()].sort((a, b) => a.timestamp - b.timestamp)
}

/** Shows only the latest observation actually published by each bar's close. */
export function alignAnalytics(bars: { timestamp: number }[], interval: Interval, points: AnalyticsPoint[],
  metric: AnalyticsMetric, cutoff = Date.now()) {
  let index = -1
  const last = points.at(-1), previous = points.at(-2)
  const observedCadence = last && previous ? last.timestamp - previous.timestamp : analyticsHour
  const allowance = Math.max(60000, Math.min(analyticsDay, observedCadence))
  return bars.map((bar) => {
    const end = Math.min(candleEnd(bar.timestamp, interval), cutoff)
    while (index + 1 < points.length && points[index + 1].timestamp <= end) index++
    const point = points[index]
    if (!point || (index === points.length - 1 && end > point.timestamp + allowance) || bar.timestamp > cutoff) return {}
    return { value: metric === 'funding' ? point.value * 100 : point.value }
  })
}

type Request<Point> = { controller: AbortController; consumers: number; result: Promise<Point[]> }
export class AnalyticsHistory<Point = AnalyticsPoint> {
  private pending = new Map<string, Request<Point>>()
  private cache = new Map<string, { expires: number; points: Point[] }>()

  async get(key: string, load: (signal: AbortSignal) => Promise<Point[]>, signal: AbortSignal) {
    signal.throwIfAborted()
    const cached = this.cache.get(key)
    if (cached && cached.expires > Date.now()) return cached.points
    let request = this.pending.get(key)
    if (!request) {
      const controller = new AbortController()
      const result = load(controller.signal).then((points) => {
        if (!controller.signal.aborted) {
          if (this.cache.size >= 80) this.cache.delete(this.cache.keys().next().value!)
          this.cache.set(key, { expires: Date.now() + 90000, points })
        }
        return points
      })
      request = { controller, consumers: 0, result }
      this.pending.set(key, request)
    }
    const active = request
    active.consumers++
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--active.consumers === 0) {
        if (this.pending.get(key) === active) this.pending.delete(key)
        active.controller.abort()
      }
    }
    signal.addEventListener('abort', release, { once: true })
    try {
      const result = await active.result
      signal.throwIfAborted()
      return result
    } finally {
      signal.removeEventListener('abort', release)
      release()
    }
  }
  close() {
    for (const request of this.pending.values()) request.controller.abort()
    this.pending.clear()
    this.cache.clear()
  }
}
