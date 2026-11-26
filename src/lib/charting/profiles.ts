import type { Candle } from '../market'
import { sessionCalendar } from '../session-studies'
import { calculateVolumeProfile, type VolumeBin } from '../volume-profile'

export type SessionPeriod = 'day' | 'week' | 'month'

export interface SessionProfileSettings {
  enabled: boolean
  period: SessionPeriod
  /** IANA zone; the UI resolves `exchange` to the instrument timezone. */
  zone: string
  /** Session boundary as minutes after midnight (e.g. 570 = 09:30). */
  startMinutes: number
  bins: number
  area: number
  opacity: number
  color: string
  areaColor: string
  pocColor: string
  /** Number of completed sessions to draw behind the current one. */
  history: number
  /** Draw POC/VAH/VAL for every historical session. */
  extendedLevels: boolean
  /** Draw developing POC/VAH/VAL for the active session. */
  developing: boolean
  /** Width of a session histogram in pixels. */
  width: number
}

export interface AnchoredProfileSettings {
  id: string
  anchor: number
  bins: number
  area: number
  opacity: number
  color: string
  areaColor: string
  pocColor: string
  visible: boolean
  developing: boolean
  width: number
  label: string
}

export interface ProfileSuite {
  session: SessionProfileSettings
  anchored: AnchoredProfileSettings[]
  /** `estimated` uses OHLCV candles; `trades` uses actual trade observations. */
  method: 'estimated' | 'trades'
  tradeBins: number
  tradeArea: number
  tradeOpacity: number
  showLabels: boolean
}

export const defaultProfileSuite: ProfileSuite = {
  session: {
    enabled: false,
    period: 'day',
    zone: 'UTC',
    startMinutes: 0,
    bins: 36,
    area: 70,
    opacity: 38,
    color: '#77729a',
    areaColor: '#a995f0',
    pocColor: '#f4bb75',
    history: 1,
    extendedLevels: true,
    developing: true,
    width: 90,
  },
  anchored: [],
  method: 'estimated',
  tradeBins: 40,
  tradeArea: 70,
  tradeOpacity: 48,
  showLabels: true,
}

const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const number = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback
const integer = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
const period = (value: unknown): SessionPeriod =>
  value === 'week' || value === 'month' ? value : 'day'
const zone = (value: unknown) =>
  typeof value === 'string' && value.length > 1 && value.length < 64 ? value : 'UTC'

/** Validates persisted session/anchored profile settings. */
export function parseProfileSuite(input: unknown): ProfileSuite {
  const value = (input && typeof input === 'object' ? input : {}) as Partial<ProfileSuite>
  const session = (value.session && typeof value.session === 'object' ? value.session : {}) as Partial<
    SessionProfileSettings
  >
  const d = defaultProfileSuite
  const anchored: AnchoredProfileSettings[] = []
  if (Array.isArray(value.anchored))
    for (const entry of value.anchored.slice(0, 12)) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Partial<AnchoredProfileSettings>
      const anchor =
        typeof row.anchor === 'number' && Number.isFinite(row.anchor) && row.anchor > 0
          ? row.anchor
          : undefined
      if (!anchor) continue
      const id = typeof row.id === 'string' && row.id ? row.id : 'anchored-' + anchor
      if (anchored.some((item) => item.id === id)) continue
      anchored.push({
        id,
        anchor,
        bins: integer(row.bins, 4, 200, 36),
        area: number(row.area, 1, 100, 70),
        opacity: number(row.opacity, 1, 100, 48),
        color: hex(row.color) ? row.color : '#77729a',
        areaColor: hex(row.areaColor) ? row.areaColor : '#a995f0',
        pocColor: hex(row.pocColor) ? row.pocColor : '#f4bb75',
        visible: row.visible !== false,
        developing: row.developing !== false,
        width: number(row.width, 20, 320, 90),
        label: typeof row.label === 'string' ? row.label.slice(0, 40) : '',
      })
    }
  return {
    session: {
      enabled: session.enabled === true,
      period: period(session.period),
      zone: zone(session.zone),
      startMinutes: integer(session.startMinutes, 0, 1439, 0),
      bins: integer(session.bins, 4, 200, d.session.bins),
      area: number(session.area, 1, 100, d.session.area),
      opacity: number(session.opacity, 1, 100, d.session.opacity),
      color: hex(session.color) ? session.color : d.session.color,
      areaColor: hex(session.areaColor) ? session.areaColor : d.session.areaColor,
      pocColor: hex(session.pocColor) ? session.pocColor : d.session.pocColor,
      history: integer(session.history, 0, 20, d.session.history),
      extendedLevels: session.extendedLevels !== false,
      developing: session.developing !== false,
      width: number(session.width, 20, 320, d.session.width),
    },
    anchored,
    method: value.method === 'trades' ? 'trades' : 'estimated',
    tradeBins: integer(value.tradeBins, 4, 200, d.tradeBins),
    tradeArea: number(value.tradeArea, 1, 100, d.tradeArea),
    tradeOpacity: number(value.tradeOpacity, 1, 100, d.tradeOpacity),
    showLabels: value.showLabels !== false,
  }
}

export interface ProfileLevels {
  poc: number
  vah: number
  val: number
  point: number
  from: number
  to: number
  total: number
}

export interface ProfileBins extends ProfileLevels {
  bins: VolumeBin[]
}

/** Contiguous value area around the POC, expanded by the larger neighbour. */
export function valueArea(bins: { volume: number }[], percent: number) {
  if (!bins.length) return { point: 0, from: 0, to: 0, total: 0 }
  let point = 0
  let total = 0
  for (let index = 0; index < bins.length; index++) {
    total += bins[index].volume
    if (bins[index].volume > bins[point].volume) point = index
  }
  let from = point
  let to = point
  let included = bins[point].volume
  const target = (total * Math.max(0, Math.min(100, percent))) / 100
  while (included < target && (from > 0 || to < bins.length - 1)) {
    const below = bins[from - 1]?.volume ?? -1
    const above = bins[to + 1]?.volume ?? -1
    if (below >= above) included += bins[--from].volume
    else included += bins[++to].volume
  }
  return { point, from, to, total }
}

export function profileForBars(bars: Pick<Candle, 'low' | 'high' | 'volume'>[], bins: number, area: number): ProfileBins | undefined {
  const result = calculateVolumeProfile(bars, bins, area)
  if (!result) return undefined
  return {
    bins: result.bins,
    point: result.point,
    from: result.from,
    to: result.to,
    total: result.total,
    poc: result.poc,
    vah: result.vah,
    val: result.val,
  }
}

export function resolveSessionZone(zoneSetting: string, exchangeZone?: string, localZone?: string) {
  if (zoneSetting === 'exchange') return exchangeZone || 'UTC'
  if (zoneSetting === 'local') return localZone || 'UTC'
  return zoneSetting || 'UTC'
}

export interface SessionGroup {
  key: number
  start: number
  end: number
  bars: Candle[]
  profile?: ProfileBins
}

/**
 * Groups source candles by exchange-local (or selected) session. A candle that
 * starts inside a session belongs to that session; a bar spanning a boundary is
 * not split, which is documented on the profile label.
 */
export function groupSessions(
  input: Candle[],
  options: Pick<SessionProfileSettings, 'zone' | 'period' | 'startMinutes' | 'bins' | 'area'>,
  interval: number,
): SessionGroup[] {
  const calendar = sessionCalendar(options.zone, options.startMinutes, options.period)
  const groups = new Map<number, Candle[]>()
  for (const bar of input) {
    if (!Number.isFinite(bar.timestamp)) continue
    const key = calendar(bar.timestamp).key
    const rows = groups.get(key)
    if (rows) rows.push(bar)
    else groups.set(key, [bar])
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, bars]) => {
      const last = bars.at(-1)!
      return {
        key,
        start: bars[0].timestamp,
        end: last.timestamp + interval,
        bars,
        profile: profileForBars(bars, options.bins, options.area),
      }
    })
}

/**
 * Developing POC/VAH/VAL. Every level at row i is calculated exclusively from
 * bars[0..i] of that session, so no later observation can leak backwards.
 */
export function developingLevels(
  bars: Candle[],
  bins: number,
  area: number,
  maxSteps = 400,
) {
  const output: { timestamp: number; levels: ProfileLevels }[] = []
  if (!bars.length) return output
  // Each sampled timestamp still uses every observation up to that timestamp,
  // so no sampled level can see the future. Sampling only bounds draw cost.
  const step = Math.max(1, Math.ceil(bars.length / Math.max(1, maxSteps)))
  for (let index = 0; index < bars.length; index += step) {
    const prefix = bars.slice(0, index + 1)
    const row = profileForBars(prefix, bins, area)
    if (row) output.push({ timestamp: bars[index].timestamp, levels: { ...row } })
  }
  const last = bars.length - 1
  if (last >= 0 && output.at(-1)?.timestamp !== bars[last].timestamp) {
    const row = profileForBars(bars.slice(0, last + 1), bins, area)
    if (row) output.push({ timestamp: bars[last].timestamp, levels: { ...row } })
  }
  return output
}

export function anchoredProfile(
  bars: Candle[],
  anchor: number,
  bins: number,
  area: number,
  through?: number,
): ProfileBins | undefined {
  // `through` is the latest bar timestamp (or replay cursor) that is eligible
  // for the profile; later bars are never included.
  const rows = bars.filter(
    (bar) => bar.timestamp >= anchor && (through === undefined || bar.timestamp <= through),
  )
  if (!rows.length) return undefined
  return profileForBars(rows, bins, area)
}

export interface TradeLevelVolume {
  low: number
  high: number
  volume: number
  buy: number
  sell: number
  unknown: number
  delta: number
  trades: number
}

export interface TradeProfile extends ProfileLevels {
  bins: TradeLevelVolume[]
  method: 'trades'
  coverage: { from?: number; to?: number; count: number; sides: boolean }
}

/**
 * Aggregates actual trade observations into price bins. No candle interpolation
 * is involved. `side` is only treated as aggressor information when the venue
 * explicitly supplied buy/sell; anything else is counted as unknown.
 */
export function tradeProfile(
  trades: readonly {
    id: string
    time: number
    price: number
    size: number
    side?: string
  }[],
  bins: number,
  area: number,
  through?: number,
): TradeProfile | undefined {
  const rows = trades.filter(
    (trade) =>
      Number.isFinite(trade.price) &&
      trade.price > 0 &&
      Number.isFinite(trade.size) &&
      trade.size > 0 &&
      (through === undefined || trade.time <= through),
  )
  if (!rows.length) return undefined
  let minimum = Infinity
  let maximum = -Infinity
  let from = Infinity
  let to = -Infinity
  let sided = false
  for (const trade of rows) {
    minimum = Math.min(minimum, trade.price)
    maximum = Math.max(maximum, trade.price)
    from = Math.min(from, trade.time)
    to = Math.max(to, trade.time)
    if (trade.side === 'buy' || trade.side === 'sell') sided = true
  }
  const count = Math.max(1, Math.min(400, Math.floor(bins) || 40))
  const width = maximum === minimum ? 0 : (maximum - minimum) / count
  const cells: TradeLevelVolume[] = Array.from({ length: count }, (_, index) => ({
    low: width ? minimum + index * width : minimum,
    high: width ? minimum + (index + 1) * width : minimum,
    volume: 0,
    buy: 0,
    sell: 0,
    unknown: 0,
    delta: 0,
    trades: 0,
  }))
  for (const trade of rows) {
    const index =
      width > 0
        ? Math.max(0, Math.min(count - 1, Math.floor((trade.price - minimum) / width)))
        : 0
    const cell = cells[index]
    cell.volume += trade.size
    cell.trades++
    if (trade.side === 'buy') cell.buy += trade.size
    else if (trade.side === 'sell') cell.sell += trade.size
    else cell.unknown += trade.size
    cell.delta = cell.buy - cell.sell
  }
  const levels = valueArea(cells, area)
  return {
    bins: cells,
    point: levels.point,
    from: levels.from,
    to: levels.to,
    total: levels.total,
    poc: (cells[levels.point].low + cells[levels.point].high) / 2,
    vah: cells[levels.to].high,
    val: cells[levels.from].low,
    method: 'trades',
    coverage: { from: Number.isFinite(from) ? from : undefined, to: Number.isFinite(to) ? to : undefined, count: rows.length, sides: sided },
  }
}

/** Label used everywhere an estimated candle profile is shown. */
export const estimatedProfileNote =
  'Estimated OHLCV distribution: each candle volume is spread uniformly across its low-high range. This is not traded volume at price.'

export function sessionProfileNote(settings: SessionProfileSettings) {
  return `Estimated candle profile · ${settings.period} session in ${settings.zone} starting ${String(
    Math.floor(settings.startMinutes / 60),
  ).padStart(2, '0')}:${String(settings.startMinutes % 60).padStart(2, '0')}.`
}
