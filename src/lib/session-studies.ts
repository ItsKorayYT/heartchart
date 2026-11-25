import { candleEnd } from './replay'
import { rollingAverage } from './technical-studies'
import { volumeMoments } from './calculations'
import { field, line, sourcePrice, type AdvancedContext, type AdvancedStudy, type StudyBar } from './advanced-study-types'

type Period = 'day' | 'week' | 'month'
const day = 86400000
const formatters = new Map<string, Intl.DateTimeFormat>()
export function sessionZone(zone: string) {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone
  } catch {
    return undefined
  }
}

export function sessionCalendar(zone: string, start: number, period: Period) {
  if (zone !== 'UTC' && !formatters.has(zone)) {
    if (formatters.size >= 32) formatters.delete(formatters.keys().next().value!)
    formatters.set(zone, new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }))
  }
  const format = formatters.get(zone)
  function wall(time: number) {
    if (!format) return time - start * 60000
    const parts = Object.fromEntries(format.formatToParts(time).map(({ type, value }) => [type, +value]))
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
      + time % 1000 - start * 60000
  }
  return (time: number) => {
    const value = wall(time), date = new Date(value)
    const midnight = Math.floor(value / day) * day
    const offset = period === 'week' ? (date.getUTCDay() + 6) % 7 : period === 'month' ? date.getUTCDate() - 1 : 0
    const key = midnight - offset * day
    return { key, boundary: value === key }
  }
}

const sessionCache = new WeakMap<StudyBar[], Map<string, ReturnType<typeof calculateSessionBars>>>()
export function sessionBars(bars: StudyBar[], context: AdvancedContext, period: Period) {
  const key = JSON.stringify([context.interval, context.zone, context.sessionStart, period])
  let cached = sessionCache.get(bars)
  if (!cached) { cached = new Map(); sessionCache.set(bars, cached) }
  let rows = cached.get(key)
  if (!rows) {
    rows = calculateSessionBars(bars, context, period)
    if (cached.size >= 32) cached.delete(cached.keys().next().value!)
    cached.set(key, rows)
  }
  return rows
}

function calculateSessionBars(bars: StudyBar[], context: AdvancedContext, period: Period) {
  const calendar = sessionCalendar(context.zone ?? 'UTC', context.sessionStart ?? 0, period)
  let active: { open: number; high: number; low: number; close: number } | undefined
  let previous: typeof active, lastGroup: number | undefined, lastEnd: number | undefined
  const memo = new Map<number, ReturnType<typeof calendar>>()
  const at = (time: number) => {
    let value = memo.get(time)
    if (!value) { value = calendar(time); memo.set(time, value) }
    return value
  }
  return bars.map((bar) => {
    const start = at(bar.timestamp), end = candleEnd(bar.timestamp, context.interval)
    const containsBar = at(end - 1).key === start.key
    const contiguous = lastEnd === bar.timestamp
    if (lastGroup !== start.key) {
      previous = contiguous && start.boundary ? active : undefined
      active = start.boundary ? { open: bar.open, high: bar.high, low: bar.low, close: bar.close } : undefined
    } else if (!contiguous) active = undefined
    if (!containsBar) active = undefined
    if (active) {
      active.high = Math.max(active.high, bar.high)
      active.low = Math.min(active.low, bar.low)
      active.close = bar.close
    }
    lastGroup = start.key
    lastEnd = end
    return { key: start.key, current: active ? { ...active } : undefined, previous: containsBar ? previous : undefined }
  })
}

type PivotType = 'classic' | 'fibonacci' | 'camarilla' | 'woodie' | 'cpr'
export function pivotLevels(kind: PivotType, high: number, low: number, close: number, open: number) {
  const span = high - low
  const p = kind === 'woodie' ? (high + low + 2 * open) / 4 : (high + low + close) / 3
  if (kind === 'cpr') {
    const a = (high + low) / 2, b = 2 * p - a
    return { p, upper: Math.max(a, b), lower: Math.min(a, b) }
  }
  if (kind === 'fibonacci') return { p, r1: p + .382 * span, s1: p - .382 * span,
    r2: p + .618 * span, s2: p - .618 * span, r3: p + span, s3: p - span }
  if (kind === 'camarilla') {
    const a = 1.1 * span, r5 = low ? close * high / low : undefined
    return { p, r1: close + a / 12, s1: close - a / 12, r2: close + a / 6, s2: close - a / 6,
      r3: close + a / 4, s3: close - a / 4, r4: close + a / 2, s4: close - a / 2,
      r5, s5: r5 === undefined ? undefined : 2 * close - r5 }
  }
  const r3 = kind === 'woodie' ? high + 2 * (p - low) : p + 2 * span
  const s3 = kind === 'woodie' ? low - 2 * (high - p) : p - 2 * span
  return { p, r1: 2 * p - low, s1: 2 * p - high, r2: p + span, s2: p - span,
    r3, s3, r4: r3 + span, s4: s3 - span }
}

function pivot(label: string, kind: PivotType, description: string): AdvancedStudy {
  return {
    label, category: 'Support and resistance', description, overlay: true, session: true, period: true, fields: [],
    figures: kind === 'cpr' ? [line('p', 'Pivot'), line('upper', 'Top'), line('lower', 'Bottom')] :
      [line('p', 'Pivot'), ...Array.from({ length: kind === 'camarilla' ? 5 : kind === 'fibonacci' ? 3 : 4 },
        (_, i) => [line('r' + (i + 1), 'R' + (i + 1)), line('s' + (i + 1), 'S' + (i + 1))]).flat()],
    fill: kind === 'cpr' ? [['upper', 'lower']] : undefined,
    calculate: (bars, _, context) => sessionBars(bars, context, context.pivotPeriod ?? 'day').map(({ previous, current }) =>
      previous && (kind !== 'woodie' || current) ? pivotLevels(kind, previous.high, previous.low, previous.close, current?.open ?? 0) : {}),
  }
}

function previousHighLow(label: string, period: Period): AdvancedStudy {
  return {
    label, category: 'Support and resistance', keywords: 'PDH PDL PWH PWL PMH PML prior range',
    description: 'High and low of the preceding fully observed ' + period + '. Requires candles that fit the session boundary.',
    overlay: true, session: true, fields: [], figures: [line('high', 'Prior high'), line('low', 'Prior low')],
    calculate: (bars, _, context) => sessionBars(bars, context, period)
      .map(({ previous }) => previous ? { high: previous.high, low: previous.low } : {}),
  }
}

const deviations = [1, 2, 3].map((value) => field('Band ' + value + ' deviations (0 = off)', value, { min: 0, decimal: true }))
export const sessionStudies: Record<string, AdvancedStudy> = {
  VWAP: {
    label: 'Session VWAP', category: 'Volume', keywords: 'volume weighted average price VWAP standard deviation bands',
    description: 'Volume-weighted source and weighted deviation bands reset at the configured session boundary. Requires base volume and a complete session prefix.',
    overlay: true, volume: true, source: true, session: true, fields: deviations,
    figures: [line('vwap', 'VWAP'), ...[1, 2, 3].flatMap((n) => [line('u' + n, 'Upper ' + n), line('l' + n, 'Lower ' + n)])],
    fill: [['u1', 'l1']],
    calculate: (bars, bands, context) => {
      const sessions = sessionBars(bars, context, 'day')
      let moments = volumeMoments(), key: number | undefined, valid = false
      return bars.map((bar, i) => {
        const session = sessions[i]
        if (session.key !== key) {
          key = session.key
          moments = volumeMoments()
          valid = true
        }
        if (!session.current || bar.volume === undefined) valid = false
        if (!valid) return {}
        const result = moments(sourcePrice(bar, context.source ?? 'hlc3'), bar.volume!)
        if (!result) return {}
        const { mean, deviation } = result
        return { vwap: mean, ...Object.fromEntries(bands.flatMap((factor, j) => factor === 0 ? [] :
          [['u' + (j + 1), mean + factor * deviation], ['l' + (j + 1), mean - factor * deviation]])) }
      })
    },
  },
  RVOL: {
    label: 'Relative Volume', category: 'Volume', keywords: 'RVOL volume ratio', description: 'Current completed candle volume divided by the mean of the preceding N candles.', volume: true,
    fields: [field('Lookback', 20)], figures: [line('value', 'Relative volume ×')],
    calculate: (bars, [n]) => {
      const prior = rollingAverage(bars.map((b) => b.volume), n)
      return bars.map((b, i) => b.volume !== undefined && prior[i - 1] ? { value: b.volume / prior[i - 1]! } : {})
    },
  },
  PIVOT: pivot('Classic Pivot Points', 'classic', 'Classic pivot and four support and resistance levels from the prior completed period.'),
  FIBPIV: pivot('Fibonacci Pivot Points', 'fibonacci', 'Offsets the classic pivot by 0.382, 0.618 and 1.0 times the prior range.'),
  CAMARILLA: pivot('Camarilla Pivot Points', 'camarilla', 'Offsets the prior close using Camarilla range multipliers and the high/low ratio.'),
  WOODIE: pivot('Woodie Pivot Points', 'woodie', 'Uses the last period’s high and low and twice the current period’s open.'),
  CPR: pivot('Central Pivot Range', 'cpr', 'Shows the classic pivot and the ordered high–low midpoint and its reflection about the pivot.'),
  PDHL: previousHighLow('Previous Day High and Low', 'day'),
  PWHL: previousHighLow('Previous Week High and Low', 'week'),
  PMHL: previousHighLow('Previous Month High and Low', 'month'),
  SESSION: {
    label: 'Session Open, High and Low', category: 'Support and resistance', description: 'Tracks the selected day’s open and extrema from completed candles since the session boundary.',
    overlay: true, session: true, fields: [], figures: [line('open', 'Session open'), line('high', 'Session high'), line('low', 'Session low')],
    calculate: (bars, _, context) => sessionBars(bars, context, 'day').map(({ current }) =>
      current ? { open: current.open, high: current.high, low: current.low } : {}),
  },
}
