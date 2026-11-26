import { isMarketKey } from '../exchanges/identity'
import type { Instrument, MarketKey } from '../exchanges/types'
import type { Candle } from '../market'

export type ComparisonMode = 'price' | 'percent' | 'indexed'
export type ComparisonScale = 'primary' | 'shared' | 'independent'

export interface ComparisonSpec {
  id: string
  market: MarketKey
  mode: ComparisonMode
  scale: ComparisonScale
  color: string
  width: number
  visible: boolean
  /** Normalisation start. Absent = first available observation. */
  baseTimestamp?: number
}

export interface ComparisonPoint {
  timestamp: number
  value: number
  raw: number
}

export interface NormalizedComparison {
  spec: ComparisonSpec
  points: ComparisonPoint[]
  base?: { timestamp: number; value: number }
  /** Quote currency of the compared instrument, when known. */
  currency: string
  note?: string
}

const modes: ComparisonMode[] = ['price', 'percent', 'indexed']
const scales: ComparisonScale[] = ['primary', 'shared', 'independent']
const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

export const comparisonModeLabels: Record<ComparisonMode, string> = {
  price: 'Raw price',
  percent: 'Percent change',
  indexed: 'Indexed (100)',
}

export const comparisonScaleLabels: Record<ComparisonScale, string> = {
  primary: 'Primary price scale',
  shared: 'Shared normalized scale',
  independent: 'Independent scale',
}

export function parseComparisons(input: unknown): ComparisonSpec[] {
  if (!Array.isArray(input)) return []
  const list: ComparisonSpec[] = []
  const ids = new Set<string>()
  const markets = new Set<MarketKey>()
  for (const entry of input.slice(0, 8)) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Partial<ComparisonSpec>
    const market = isMarketKey(row.market) ? row.market : null
    if (!market || markets.has(market)) continue
    const id = typeof row.id === 'string' && row.id ? row.id : 'cmp-' + market
    if (ids.has(id)) continue
    const baseTimestamp =
      typeof row.baseTimestamp === 'number' &&
      Number.isFinite(row.baseTimestamp) &&
      row.baseTimestamp > 0
        ? row.baseTimestamp
        : undefined
    list.push({
      id,
      market,
      mode: modes.includes(row.mode as ComparisonMode) ? (row.mode as ComparisonMode) : 'percent',
      scale: scales.includes(row.scale as ComparisonScale) ? (row.scale as ComparisonScale) : 'shared',
      color: hex(row.color) ? row.color : '#8daacc',
      width:
        typeof row.width === 'number' && Number.isFinite(row.width)
          ? Math.max(1, Math.min(6, row.width))
          : 1.4,
      visible: row.visible !== false,
      ...(baseTimestamp ? { baseTimestamp } : {}),
    })
    ids.add(id)
    markets.add(market)
  }
  return list
}

export function comparisonKey(specs: ComparisonSpec[]) {
  return JSON.stringify(specs.map((s) => [s.id, s.market, s.mode, s.scale, s.width, s.visible, s.baseTimestamp]))
}

export function quoteCurrency(instrument: Pick<Instrument, 'quote' | 'quoteCurrency'>) {
  return (instrument.quoteCurrency ?? instrument.quote ?? '').trim().toUpperCase() || 'UNKNOWN'
}

/**
 * Mixing nominal prices from different quote currencies is not a meaningful
 * comparison. Percentage/indexed modes may still be shown, clearly labelled.
 */
export function currencyWarning(primary: Pick<Instrument, 'quote' | 'quoteCurrency'>, compared: Pick<Instrument, 'quote' | 'quoteCurrency'>) {
  const a = quoteCurrency(primary)
  const b = quoteCurrency(compared)
  return a && b && a !== b
    ? `Nominal prices are in different quote currencies (${a} vs ${b}); use percent or indexed comparison.`
    : undefined
}

function clean(candles: Candle[]) {
  const unique = new Map<number, Candle>()
  for (const bar of candles) {
    if (
      !Number.isFinite(bar.timestamp) ||
      bar.timestamp <= 0 ||
      !Number.isFinite(bar.close) ||
      bar.close <= 0
    )
      continue
    unique.set(bar.timestamp, bar)
  }
  return [...unique.values()].sort((a, b) => a.timestamp - b.timestamp)
}

/**
 * Normalises a comparison instrument. No forward filling is performed: missing
 * source observations simply produce missing points.
 */
export function normalizeComparison(
  spec: ComparisonSpec,
  candles: Candle[],
  currency = 'UNKNOWN',
): NormalizedComparison {
  const rows = clean(candles)
  if (!rows.length) return { spec, points: [], currency, note: 'No candles available.' }
  const baseRow =
    spec.baseTimestamp !== undefined
      ? rows.find((row) => row.timestamp >= spec.baseTimestamp!)
      : rows[0]
  if (!baseRow)
    return {
      spec,
      points: [],
      currency,
      note: 'The configured normalization start is not covered by available history.',
    }
  const base = baseRow.close
  const round = (value: number) => Math.round(value * 1e10) / 1e10
  const points: ComparisonPoint[] = rows.map((row) => ({
    timestamp: row.timestamp,
    raw: row.close,
    value:
      spec.mode === 'price'
        ? row.close
        : spec.mode === 'indexed'
          ? round((row.close / base) * 100)
          : round((row.close / base - 1) * 100),
  }))
  return {
    spec,
    points,
    base: { timestamp: baseRow.timestamp, value: base },
    currency,
    note:
      spec.mode === 'price'
        ? 'Raw nominal prices; only directly comparable when quote currencies match.'
        : spec.mode === 'indexed'
          ? 'Indexed to 100 at the normalization start.'
          : 'Percentage performance from the normalization start.',
  }
}

/** Returns the visible slice without introducing points for absent timestamps. */
export function visiblePoints(
  points: ComparisonPoint[],
  from: number,
  to: number,
  maxPoints = 2000,
) {
  if (!points.length || !(to > from)) return []
  const start = lowerBound(points, from)
  const end = lowerBound(points, to + 1)
  const slice = points.slice(start, end)
  if (slice.length <= maxPoints) return slice
  const step = Math.ceil(slice.length / maxPoints)
  const sampled: ComparisonPoint[] = []
  for (let i = 0; i < slice.length; i += step) sampled.push(slice[i])
  if (sampled.at(-1) !== slice.at(-1)) sampled.push(slice.at(-1)!)
  return sampled
}

function lowerBound(points: ComparisonPoint[], timestamp: number) {
  let low = 0
  let high = points.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (points[mid].timestamp < timestamp) low = mid + 1
    else high = mid
  }
  return low
}

/** Combined domain across comparable normalized series (ignores price mode). */
export function normalizedDomain(
  series: { spec: ComparisonSpec; points: ComparisonPoint[] }[],
  from: number,
  to: number,
) {
  let min = Infinity
  let max = -Infinity
  for (const entry of series) {
    if (entry.spec.mode === 'price') continue
    for (const point of visiblePoints(entry.points, from, to)) {
      min = Math.min(min, point.value)
      max = Math.max(max, point.value)
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined
  if (max === min) return { min: min - 1, max: max + 1 }
  return { min, max }
}

export function seriesDomain(points: ComparisonPoint[], from: number, to: number) {
  let min = Infinity
  let max = -Infinity
  for (const point of visiblePoints(points, from, to)) {
    min = Math.min(min, point.value)
    max = Math.max(max, point.value)
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined
  return max === min ? { min: min - 1, max: max + 1 } : { min, max }
}

/**
 * Gaps inside a comparison line. A gap is only rendered when an expected
 * interval is missing; this keeps genuine market closures visible instead of
 * silently connecting across them.
 */
export function seriesSegments(points: ComparisonPoint[], interval: number) {
  if (points.length < 2) return points.length ? [[points[0]]] : []
  const tolerance = Math.max(1, interval * 1.6)
  const segments: ComparisonPoint[][] = [[points[0]]]
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]
    if (points[i].timestamp - previous.timestamp > tolerance) segments.push([])
    segments.at(-1)!.push(points[i])
  }
  return segments
}

export function formatComparisonValue(point: ComparisonPoint | undefined, spec: ComparisonSpec) {
  if (!point) return '—'
  if (spec.mode === 'percent') return (point.value >= 0 ? '+' : '') + point.value.toFixed(2) + '%'
  if (spec.mode === 'indexed') return point.value.toFixed(2)
  return point.value.toPrecision(7)
}
