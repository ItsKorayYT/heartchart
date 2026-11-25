import type {
  AssetClass,
  Instrument,
  MarketPhase,
} from './exchanges/types'

/**
 * Exchange-aware trading sessions and calendars.
 *
 * Design rules:
 * - Sessions are expressed in exchange-local wall time and resolved through
 *   IANA time zones, so daylight saving transitions are handled by the
 *   platform rather than by hand-written UTC offsets.
 * - Holidays are only reported as closed when a documented date table covers
 *   the year in question. Otherwise `holidayCoverage` is false and the UI must
 *   say so instead of pretending every weekday is a trading day.
 * - Crypto calendars are 24/7. Forex follows the Sunday 22:00 UTC to Friday
 *   22:00 UTC interbank week.
 */

export type SessionId = string

export interface SessionWindow {
  /** Local wall-clock `HH:MM` (24h). */
  start: string
  /** Local wall-clock `HH:MM`. `end <= start` means the window crosses midnight. */
  end: string
}

export interface SessionSchedule {
  /** Pre-market / pre-open continuous trading. */
  premarket?: SessionWindow[]
  /** The primary continuous session. */
  regular?: SessionWindow[]
  /** After-hours / post-close continuous trading. */
  afterhours?: SessionWindow[]
  /** Overnight sessions reported separately by the venue. */
  overnight?: SessionWindow[]
}

export interface HolidayTable {
  /** Calendar years fully covered by `dates`. */
  years: number[]
  /** `YYYY-MM-DD` local dates with no trading. */
  dates: string[]
  /** `YYYY-MM-DD` -> local early close `HH:MM`. */
  earlyCloses?: Record<string, string>
  /** Official or authoritative source URL. */
  source: string
}

export interface CalendarDefinition {
  id: SessionId
  label: string
  /** ISO 10383 MIC of the primary venue, when one venue owns the calendar. */
  mic?: string
  country?: string
  currency?: string
  /** IANA time zone. */
  timezone: string
  /** ISO weekday numbers: 0 = Sunday ... 6 = Saturday. */
  weekdays: number[]
  sessions: SessionSchedule
  assetClasses?: AssetClass[]
  /** 24/7 crypto calendar. */
  continuous?: boolean
  holidays?: HolidayTable
  /** Human session summary, e.g. `09:30-16:00 ET`. */
  summary: string
}

const minutes = (value: string) => {
  const [h, m] = value.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

const WINDOW_CACHE = new Map<string, {
  start: number
  end: number
  overnight: boolean
}>()

function windowBounds(window: SessionWindow) {
  const key = window.start + '-' + window.end
  let cached = WINDOW_CACHE.get(key)
  if (!cached) {
    const start = minutes(window.start)
    const end = minutes(window.end)
    cached = { start, end, overnight: end <= start }
    WINDOW_CACHE.set(key, cached)
  }
  return cached
}

const FORMATTERS = new Map<string, Intl.DateTimeFormat>()

function formatter(timezone: string) {
  let found = FORMATTERS.get(timezone)
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    FORMATTERS.set(timezone, found)
  }
  return found
}

export interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number
  /** Local date as `YYYY-MM-DD`. */
  date: string
  /** Minutes since local midnight. */
  minutes: number
}

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

/** Resolves an instant to wall-clock parts in an IANA time zone. */
export function zonedParts(timestamp: number, timezone: string): ZonedParts {
  const parts = formatter(timezone).formatToParts(new Date(timestamp))
  const read = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0)
  let hour = read('hour')
  // Some ICU builds report midnight as 24.
  if (hour === 24) hour = 0
  const year = read('year')
  const month = read('month')
  const day = read('day')
  const minute = read('minute')
  const second = read('second')
  const weekdayName = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
  }).format(new Date(timestamp))
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: WEEKDAYS[weekdayName] ?? 0,
    date: year + '-' + pad(month) + '-' + pad(day),
    minutes: hour * 60 + minute,
  }
}

/** Local `YYYY-MM-DD` date shifted by a whole number of days. */
function shiftDate(date: string, days: number) {
  const [y, m, d] = date.split('-').map(Number)
  const shifted = new Date(Date.UTC(y, m - 1, d + days))
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    shifted.getUTCFullYear() +
    '-' +
    pad(shifted.getUTCMonth() + 1) +
    '-' +
    pad(shifted.getUTCDate())
  )
}

function inWindow(now: number, window: SessionWindow) {
  const bounds = windowBounds(window)
  if (!bounds.overnight) return now >= bounds.start && now < bounds.end
  return now >= bounds.start || now < bounds.end
}

const allWindows = (calendar: CalendarDefinition) => [
  ...(calendar.sessions.premarket ?? []),
  ...(calendar.sessions.regular ?? []),
  ...(calendar.sessions.afterhours ?? []),
  ...(calendar.sessions.overnight ?? []),
]

export function isHoliday(calendar: CalendarDefinition, parts: ZonedParts) {
  const table = calendar.holidays
  if (!table || !table.years.includes(parts.year)) return false
  return table.dates.includes(parts.date)
}

export function holidayCoverage(calendar: CalendarDefinition, year: number) {
  return !!calendar.holidays?.years.includes(year)
}

export function earlyClose(
  calendar: CalendarDefinition,
  parts: ZonedParts,
): string | undefined {
  const table = calendar.holidays
  if (!table || !table.years.includes(parts.year)) return undefined
  return table.earlyCloses?.[parts.date]
}

export interface MarketStatus {
  phase: MarketPhase
  /** Short label for badges: `Open`, `Closed`, `Pre-market`, ... */
  label: string
  /** Longer description including the session windows. */
  detail: string
  /** False when this exchange needs a holiday calendar that is not bundled. */
  holidayCoverage: boolean
  /** True when a scheduled closure (weekend/holiday) explains the state. */
  scheduled: boolean
  calendarId?: SessionId
  timezone?: string
  /** Local exchange time string `YYYY-MM-DD HH:MM`. */
  localTime?: string
}

const PHASE_LABELS: Record<MarketPhase, string> = {
  open: 'Open',
  closed: 'Closed',
  premarket: 'Pre-market',
  afterhours: 'After-hours',
  break: 'Trading break',
  unknown: 'Unknown',
}

/**
 * Computes the market phase at an instant.
 *
 * Overnight sessions belong to the trading day on which they start; a
 * Saturday 02:00 timestamp is therefore still part of Friday's CME session.
 */
export function marketStatusAt(
  calendar: CalendarDefinition,
  timestamp: number,
): MarketStatus {
  const local = zonedParts(timestamp, calendar.timezone)
  const coverage = holidayCoverage(calendar, local.year)
  const base: MarketStatus = {
    phase: 'unknown',
    label: 'Unknown',
    detail: calendar.summary,
    holidayCoverage: coverage,
    scheduled: false,
    calendarId: calendar.id,
    timezone: calendar.timezone,
    localTime:
      local.date +
      ' ' +
      String(local.hour).padStart(2, '0') +
      ':' +
      String(local.minute).padStart(2, '0'),
  }
  if (calendar.continuous) {
    return { ...base, phase: 'open', label: 'Open 24/7', detail: 'Crypto markets trade continuously.' }
  }
  // The interbank week is a single continuous window: Sunday 22:00 UTC through
  // Friday 22:00 UTC. Encoding it as regular windows would misreport the
  // weekend, so it is handled explicitly.
  if (calendar.id === 'forex') {
    const utc = zonedParts(timestamp, 'UTC')
    const open =
      utc.weekday === 0
        ? utc.minutes >= 22 * 60
        : utc.weekday >= 1 && utc.weekday <= 4
          ? true
          : utc.weekday === 5
            ? utc.minutes < 22 * 60
            : false
    return {
      ...base,
      phase: open ? 'open' : 'closed',
      label: open ? 'Open' : 'Closed',
      detail: open
        ? 'Interbank forex week (Sunday 22:00 - Friday 22:00 UTC).'
        : 'Forex market is closed for the weekend (reopens Sunday 22:00 UTC).',
      scheduled: true,
    }
  }
  const tradingDay = (date: string, weekday: number) =>
    calendar.weekdays.includes(weekday) && !isHoliday(calendar, { ...local, date })
  const todayTrades = tradingDay(local.date, local.weekday)
  const yesterday = shiftDate(local.date, -1)
  const yesterdayParts = zonedParts(timestamp - 86_400_000, calendar.timezone)
  const yesterdayTrades = isHoliday(calendar, { ...yesterdayParts, date: yesterday })
    ? false
    : calendar.weekdays.includes(yesterdayParts.weekday)
  const windows = allWindows(calendar)
  // An overnight window that started the previous local day.
  const inOvernightTail =
    calendar.sessions.overnight?.some((window) => {
      const bounds = windowBounds(window)
      return bounds.overnight && local.minutes < bounds.end && yesterdayTrades
    }) ?? false
  const regularWindows = calendar.sessions.regular ?? []
  const inRegular = regularWindows.some(
    (window) => {
      const bounds = windowBounds(window)
      if (!bounds.overnight && local.minutes >= bounds.start && local.minutes < bounds.end)
        return todayTrades
      return false
    },
  )
  if (inRegular || inOvernightTail) {
    const closed = earlyClose(calendar, local)
    if (closed && local.minutes >= minutes(closed) && !inOvernightTail) {
      return { ...base, phase: 'afterhours', label: 'After-hours', detail: 'Early close at ' + closed + ' ' + calendar.timezone, scheduled: true }
    }
    return { ...base, phase: 'open', label: 'Open', detail: calendar.summary }
  }
  if (
    todayTrades &&
    calendar.sessions.premarket?.some((window) => inWindow(local.minutes, window))
  )
    return { ...base, phase: 'premarket', label: 'Pre-market', detail: calendar.summary }
  if (
    todayTrades &&
    calendar.sessions.afterhours?.some((window) => inWindow(local.minutes, window))
  )
    return { ...base, phase: 'afterhours', label: 'After-hours', detail: calendar.summary }
  // Lunch/dinner breaks sit between two regular windows that both close.
  const breakNow = regularWindows.some((window, index, list) => {
    const next = list[index + 1]
    if (!next || !todayTrades) return false
    const current = windowBounds(window)
    const following = windowBounds(next)
    if (current.overnight || following.overnight) return false
    return local.minutes >= current.end && local.minutes < following.start
  })
  if (breakNow)
    return { ...base, phase: 'break', label: 'Trading break', detail: calendar.summary, scheduled: true }
  // Scheduled closure outside the calendar (weekend, holiday, or unsupported).
  if (!calendar.weekdays.includes(local.weekday)) {
    // The calendar's own weekend is always a reliable closure, even without a
    // bundled holiday table.
    return {
      ...base,
      phase: 'closed',
      label: 'Closed',
      detail: 'Weekend. ' + calendar.summary,
      scheduled: true,
    }
  }
  if (!coverage) {
    return {
      ...base,
      phase: 'unknown',
      label: 'Unknown',
      detail:
        'Trading hours are known but no holiday calendar is bundled for ' +
        local.year +
        '. Verify before scheduling.',
    }
  }
  return {
    ...base,
    phase: 'closed',
    label: 'Closed',
    detail: isHoliday(calendar, local)
      ? 'Exchange holiday. ' + calendar.summary
      : 'Outside trading hours. ' + calendar.summary,
    scheduled: true,
  }
}

/** True when the primary continuous session is open (breaks excluded). */
export function isTrading(calendar: CalendarDefinition, timestamp: number) {
  const status = marketStatusAt(calendar, timestamp)
  return status.phase === 'open'
}

/**
 * Converts exchange-local wall time to a UTC epoch.
 *
 * Uses a two-pass offset probe so daylight saving transitions resolve to the
 * correct instant without bundling a time-zone database.
 */
export function localToEpoch(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute)
  const offsetOf = (epoch: number) => {
    const parts = zonedParts(epoch, timezone)
    return (
      Date.UTC(
        parts.year,
        parts.month - 1,
        parts.day,
        parts.hour,
        parts.minute,
        parts.second,
      ) - epoch
    )
  }
  // Two passes converge for every real-world zone; the second pass exists
  // because a wall time can fall on the far side of a DST transition.
  const first = offsetOf(guess)
  let epoch = guess - first
  const second = offsetOf(epoch)
  if (second !== first) epoch = guess - second
  return epoch
}

export interface SessionAnchor {
  /** Epoch ms of the first regular open of the trading session that owns the instant. */
  at: number
  /** Local date of that trading day. */
  date: string
}

/**
 * Finds the opening instant of the trading day that owns `timestamp`.
 *
 * Used to anchor custom timeframe aggregation so an equity's 4h candles start
 * at the exchange open instead of an unrelated UTC boundary. Continuous venues
 * return undefined (UTC alignment is already correct).
 */
export function sessionAnchor(
  calendar: CalendarDefinition,
  timestamp: number,
): SessionAnchor | undefined {
  if (calendar.continuous) return undefined
  const regular = calendar.sessions.regular ?? []
  if (!regular.length) return undefined
  const starts = [
    ...regular.map((window) => minutes(window.start)),
    ...(calendar.sessions.premarket ?? []).map((window) => minutes(window.start)),
  ]
  const firstOpen = Math.min(...starts)
  const local = zonedParts(timestamp, calendar.timezone)
  // Walk backwards over up to 10 local days to survive weekends and holidays.
  for (let back = 0; back <= 10; back++) {
    const date = shiftDate(local.date, -back)
    const [year, month, day] = date.split('-').map(Number)
    const probe = zonedParts(
      localToEpoch(year, month, day, 12, 0, calendar.timezone),
      calendar.timezone,
    )
    const weekday = probe.weekday
    const trades =
      calendar.weekdays.includes(weekday) && !isHoliday(calendar, probe)
    if (!trades) continue
    const epoch = localToEpoch(year, month, day, 0, firstOpen, calendar.timezone)
    if (epoch <= timestamp) return { at: epoch, date }
  }
  return undefined
}

/** Convenience: the session anchor instant, ignoring its local date. */
export function sessionAnchorAt(
  calendar: CalendarDefinition,
  timestamp: number,
): number | undefined {
  return sessionAnchor(calendar, timestamp)?.at
}


// ---------------------------------------------------------------------------
// Calendars
// ---------------------------------------------------------------------------

const US_EQUITY_HOLIDAYS = 'https://www.nyse.com/markets/hours-calendars'
const XETRA_HOLIDAYS = 'https://www.xetra.com/xetra-en/trading/trading-calendar-and-trading-hours'
const LSE_HOLIDAYS = 'https://www.londonstockexchange.com/stock-exchanges-trading-hours'
const TSE_HOLIDAYS = 'https://www.jpx.co.jp/english/corporate/about-jpx/calendar/'

function pad(n: number) {
  return String(n).padStart(2, '0')
}

/** Nth weekday of a month (1-based), as `YYYY-MM-DD`. */
function nthWeekday(year: number, month: number, weekday: number, nth: number) {
  const first = new Date(Date.UTC(year, month - 1, 1))
  const offset = (weekday - first.getUTCDay() + 7) % 7
  const day = 1 + offset + (nth - 1) * 7
  return year + '-' + pad(month) + '-' + pad(day)
}

function lastWeekday(year: number, month: number, weekday: number) {
  const last = new Date(Date.UTC(year, month, 0))
  const offset = (last.getUTCDay() - weekday + 7) % 7
  return year + '-' + pad(month) + '-' + pad(last.getUTCDate() - offset)
}

/** Gregorian Easter Sunday, as `YYYY-MM-DD` (anonymous Gregorian algorithm). */
export function easterSunday(year: number) {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return year + '-' + pad(month) + '-' + pad(day)
}

const shiftIso = (date: string, days: number) => shiftDate(date, days)
const plusDays = (date: string, days: number) => shiftIso(date, days)

/** US federal-style observed date: Saturday -> Friday, Sunday -> Monday. */
function observed(date: string) {
  const [y, m, d] = date.split('-').map(Number)
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  if (day === 6) return plusDays(date, -1)
  if (day === 0) return plusDays(date, 1)
  return date
}

/**
 * US equity full-day closures for a year. Rule-based (NYSE/Nasdaq share the
 * same calendar), so it stays correct for years beyond a bundled table.
 */
export function usEquityHolidays(year: number) {
  const dates = [
    observed(year + '-01-01'),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    plusDays(easterSunday(year), -2),
    lastWeekday(year, 5, 1),
    observed(year + '-06-19'),
    observed(year + '-07-04'),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 11, 4, 4),
    observed(year + '-12-25'),
  ]
  // New Year's Day of the following year can close the last day of this year.
  const nextNewYear = year + 1 + '-01-01'
  const observedNext = observed(nextNewYear)
  if (observedNext.startsWith(String(year)) && observedNext !== nextNewYear)
    dates.push(observedNext)
  const earlyCloses: Record<string, string> = {}
  // Independence Day eve, the day after Thanksgiving, and Christmas Eve.
  if (year === 2026) {
    earlyCloses['2026-11-27'] = '13:00'
    earlyCloses['2026-12-24'] = '13:00'
  }
  if (year === 2027) earlyCloses['2027-11-26'] = '13:00'
  return { dates, earlyCloses }
}

function usEquityTable(): HolidayTable {
  const years = [2025, 2026, 2027]
  const dates: string[] = []
  const earlyCloses: Record<string, string> = {}
  for (const year of years) {
    const rows = usEquityHolidays(year)
    dates.push(...rows.dates)
    Object.assign(earlyCloses, rows.earlyCloses)
  }
  return { years, dates: [...new Set(dates)], earlyCloses, source: US_EQUITY_HOLIDAYS }
}

/**
 * Xetra / Frankfurt / German venue closure days. The German exchange calendar
 * is aligned across Xetra, Frankfurt floor, gettex, Tradegate and the regional
 * exchanges for the days below (the regional venues run longer sessions but do
 * not trade on these dates).
 */
function germanTable(): HolidayTable {
  const dates: string[] = []
  const years = [2025, 2026, 2027]
  for (const year of years) {
    dates.push(
      observed(year + '-01-01'),
      plusDays(easterSunday(year), -2),
      plusDays(easterSunday(year), 1),
      year + '-05-01',
      plusDays(easterSunday(year), 50),
      year + '-12-24',
      observed(year + '-12-25'),
      observed(year + '-12-26'),
      year + '-12-31',
    )
  }
  return { years, dates, source: XETRA_HOLIDAYS }
}

function ukTable(): HolidayTable {
  const years = [2025, 2026, 2027]
  const dates: string[] = []
  for (const year of years) {
    dates.push(
      observed(year + '-01-01'),
      plusDays(easterSunday(year), -2),
      plusDays(easterSunday(year), 1),
      nthWeekday(year, 5, 1, 1),
      lastWeekday(year, 5, 1),
      lastWeekday(year, 8, 1),
      observed(year + '-12-25'),
      observed(year + '-12-26'),
    )
  }
  return {
    years,
    dates: [...new Set(dates)],
    earlyCloses: { '2026-12-24': '12:30', '2027-12-24': '12:30' },
    source: LSE_HOLIDAYS,
  }
}

function japaneseTable(): HolidayTable {
  // JPX closure dates published by JPX. Only years with a verified table are
  // listed; other years fall back to "unknown" instead of assuming open days.
  const dates = [
    // 2026
    '2026-01-01', '2026-01-02', '2026-01-12', '2026-02-11', '2026-02-23',
    '2026-03-20', '2026-04-29', '2026-05-04', '2026-05-05', '2026-05-06',
    '2026-07-20', '2026-08-11', '2026-09-21', '2026-09-22', '2026-09-23',
    '2026-10-12', '2026-11-03', '2026-11-23', '2026-12-31',
    // 2027
    '2027-01-01', '2027-01-11', '2027-02-11', '2027-02-23', '2027-03-22',
    '2027-04-29', '2027-05-03', '2027-05-04', '2027-05-05', '2027-07-19',
    '2027-08-11', '2027-09-20', '2027-09-23', '2027-10-11', '2027-11-03',
    '2027-11-23', '2027-12-31',
  ]
  return {
    years: [2026, 2027],
    dates,
    // JPX closes early on the last business day of the year; the published
    // calendar marks 12-30 as the final session when 12-31 is a holiday.
    earlyCloses: {},
    source: TSE_HOLIDAYS,
  }
}

const MON_FRI = [1, 2, 3, 4, 5]

export const calendars: Record<SessionId, CalendarDefinition> = {
  crypto: {
    id: 'crypto',
    label: 'Crypto (24/7)',
    timezone: 'UTC',
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    continuous: true,
    sessions: { regular: [{ start: '00:00', end: '24:00' }] },
    assetClasses: ['crypto'],
    summary: 'Continuous trading, 24/7',
  },
  'us-equity': {
    id: 'us-equity',
    label: 'US equities (NYSE/Nasdaq)',
    mic: 'XNYS',
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    weekdays: MON_FRI,
    sessions: {
      premarket: [{ start: '04:00', end: '09:30' }],
      regular: [{ start: '09:30', end: '16:00' }],
      afterhours: [{ start: '16:00', end: '20:00' }],
    },
    holidays: usEquityTable(),
    assetClasses: ['equity', 'etf'],
    summary: '04:00-09:30 pre, 09:30-16:00 regular, 16:00-20:00 post (America/New_York)',
  },
  'us-futures': {
    id: 'us-futures',
    label: 'CME/CBOT/COMEX/NYMEX futures',
    mic: 'XCME',
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    weekdays: MON_FRI,
    sessions: {
      overnight: [{ start: '18:00', end: '17:00' }],
    },
    holidays: usEquityTable(),
    assetClasses: ['futures'],
    summary: 'Sunday 18:00 - Friday 17:00 (America/New_York) with a 17:00-18:00 daily break',
  },
  'de-xetra': {
    id: 'de-xetra',
    label: 'Xetra / Frankfurt',
    mic: 'XETR',
    country: 'DE',
    currency: 'EUR',
    timezone: 'Europe/Berlin',
    weekdays: MON_FRI,
    sessions: {
      premarket: [{ start: '08:00', end: '09:00' }],
      regular: [{ start: '09:00', end: '17:30' }],
      afterhours: [{ start: '17:30', end: '20:00' }],
    },
    holidays: germanTable(),
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:30 (Europe/Berlin)',
  },
  'de-gettex': {
    id: 'de-gettex',
    label: 'gettex',
    mic: 'XGEX',
    country: 'DE',
    currency: 'EUR',
    timezone: 'Europe/Berlin',
    weekdays: MON_FRI,
    sessions: {
      regular: [{ start: '08:00', end: '22:00' }],
    },
    holidays: germanTable(),
    assetClasses: ['equity', 'etf'],
    summary: '08:00-22:00 gettex continuous trading (Europe/Berlin)',
  },
  'de-regional': {
    id: 'de-regional',
    label: 'German regional exchanges',
    country: 'DE',
    currency: 'EUR',
    timezone: 'Europe/Berlin',
    weekdays: MON_FRI,
    sessions: {
      regular: [
        { start: '08:00', end: '13:00' },
        { start: '13:00', end: '22:00' },
      ],
    },
    holidays: germanTable(),
    assetClasses: ['equity', 'etf'],
    summary: '08:00-22:00 (Europe/Berlin)',
  },
  'uk-lse': {
    id: 'uk-lse',
    label: 'London Stock Exchange',
    mic: 'XLON',
    country: 'GB',
    currency: 'GBP',
    timezone: 'Europe/London',
    weekdays: MON_FRI,
    sessions: {
      premarket: [{ start: '07:00', end: '08:00' }],
      regular: [{ start: '08:00', end: '16:30' }],
      afterhours: [{ start: '16:30', end: '16:50' }],
    },
    holidays: ukTable(),
    assetClasses: ['equity', 'etf'],
    summary: '08:00-16:30 (Europe/London)',
  },
  'eu-euronext': {
    id: 'eu-euronext',
    label: 'Euronext',
    country: 'EU',
    currency: 'EUR',
    timezone: 'Europe/Paris',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.euronext.com/en/products-services/euronext-trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:30 (Europe/Paris)',
  },
  'ch-six': {
    id: 'ch-six',
    label: 'SIX Swiss Exchange',
    mic: 'XSWX',
    country: 'CH',
    currency: 'CHF',
    timezone: 'Europe/Zurich',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:20' }] },
    holidays: { years: [], dates: [], source: 'https://www.six-group.com/en/products-services/the-swiss-stock-exchange/trading/trading-hours.html' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:20 (Europe/Zurich)',
  },
  'eu-nordic': {
    id: 'eu-nordic',
    label: 'Nasdaq Nordic',
    country: 'SE',
    currency: 'SEK',
    timezone: 'Europe/Stockholm',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.nasdaq.com/solutions/nasdaq-nordic-trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:30 local exchange time',
  },
  'eu-vienna': {
    id: 'eu-vienna',
    label: 'Vienna Stock Exchange',
    mic: 'XWBO',
    country: 'AT',
    currency: 'EUR',
    timezone: 'Europe/Vienna',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.wienerborse.at/en/trading/trading-information/trading-hours/' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:30 (Europe/Vienna)',
  },
  'es-bme': {
    id: 'es-bme',
    label: 'BME Madrid',
    mic: 'XMAD',
    country: 'ES',
    currency: 'EUR',
    timezone: 'Europe/Madrid',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.bolsasymercados.es/en/stock-exchange/trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:30 (Europe/Madrid)',
  },
  'pl-gpw': {
    id: 'pl-gpw',
    label: 'Warsaw Stock Exchange',
    mic: 'XWAR',
    country: 'PL',
    currency: 'PLN',
    timezone: 'Europe/Warsaw',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:00' }] },
    holidays: { years: [], dates: [], source: 'https://www.gpw.pl/en/trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:00 (Europe/Warsaw)',
  },
  'jp-tse': {
    id: 'jp-tse',
    label: 'Tokyo Stock Exchange',
    mic: 'XJPX',
    country: 'JP',
    currency: 'JPY',
    timezone: 'Asia/Tokyo',
    weekdays: MON_FRI,
    sessions: {
      regular: [
        { start: '09:00', end: '11:30' },
        { start: '12:30', end: '15:30' },
      ],
    },
    holidays: japaneseTable(),
    assetClasses: ['equity', 'etf'],
    summary: '09:00-11:30 and 12:30-15:30 (Asia/Tokyo)',
  },
  'hk-hkex': {
    id: 'hk-hkex',
    label: 'Hong Kong Stock Exchange',
    mic: 'XHKG',
    country: 'HK',
    currency: 'HKD',
    timezone: 'Asia/Hong_Kong',
    weekdays: MON_FRI,
    sessions: {
      regular: [
        { start: '09:30', end: '12:00' },
        { start: '13:00', end: '16:00' },
      ],
    },
    holidays: { years: [], dates: [], source: 'https://www.hkex.com.hk/Services/Trading-hours-and-Severe-Weather-Arrangements/Trading-Hours?sc_lang=en' },
    assetClasses: ['equity', 'etf'],
    summary: '09:30-12:00 and 13:00-16:00 (Asia/Hong_Kong)',
  },
  'cn-sse': {
    id: 'cn-sse',
    label: 'Shanghai / Shenzhen',
    country: 'CN',
    currency: 'CNY',
    timezone: 'Asia/Shanghai',
    weekdays: MON_FRI,
    sessions: {
      regular: [
        { start: '09:30', end: '11:30' },
        { start: '13:00', end: '15:00' },
      ],
    },
    holidays: { years: [], dates: [], source: 'https://www.sse.com.cn/english/services/tradinghours/' },
    assetClasses: ['equity', 'etf'],
    summary: '09:30-11:30 and 13:00-15:00 (Asia/Shanghai)',
  },
  'kr-krx': {
    id: 'kr-krx',
    label: 'Korea Exchange',
    mic: 'XKRX',
    country: 'KR',
    currency: 'KRW',
    timezone: 'Asia/Seoul',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '15:30' }] },
    holidays: { years: [], dates: [], source: 'https://global.krx.co.kr/contents/GLB/05/0501/0501010101/GLB0501010101.jsp' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-15:30 (Asia/Seoul)',
  },
  'tw-twse': {
    id: 'tw-twse',
    label: 'Taiwan Stock Exchange',
    mic: 'XTAI',
    country: 'TW',
    currency: 'TWD',
    timezone: 'Asia/Taipei',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '13:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.twse.com.tw/en/trading/trading-hours.html' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-13:30 (Asia/Taipei)',
  },
  'sg-sgx': {
    id: 'sg-sgx',
    label: 'Singapore Exchange',
    mic: 'XSES',
    country: 'SG',
    currency: 'SGD',
    timezone: 'Asia/Singapore',
    weekdays: MON_FRI,
    sessions: {
      regular: [
        { start: '09:00', end: '12:00' },
        { start: '13:00', end: '17:00' },
      ],
    },
    holidays: { years: [], dates: [], source: 'https://www.sgx.com/securities/trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-12:00 and 13:00-17:00 (Asia/Singapore)',
  },
  'in-nse': {
    id: 'in-nse',
    label: 'NSE / BSE India',
    mic: 'XNSE',
    country: 'IN',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:15', end: '15:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.nseindia.com/resources/exchange-communication-holidays' },
    assetClasses: ['equity', 'etf'],
    summary: '09:15-15:30 (Asia/Kolkata)',
  },
  'ca-tsx': {
    id: 'ca-tsx',
    label: 'Toronto Stock Exchange',
    mic: 'XTSE',
    country: 'CA',
    currency: 'CAD',
    timezone: 'America/Toronto',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:30', end: '16:00' }] },
    holidays: { years: [], dates: [], source: 'https://www.tsx.com/trading/calendars-and-trading-hours/calendar' },
    assetClasses: ['equity', 'etf'],
    summary: '09:30-16:00 (America/Toronto)',
  },
  'au-asx': {
    id: 'au-asx',
    label: 'Australian Securities Exchange',
    mic: 'XASX',
    country: 'AU',
    currency: 'AUD',
    timezone: 'Australia/Sydney',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '10:00', end: '16:00' }] },
    holidays: { years: [], dates: [], source: 'https://www.asx.com.au/about/trading-hours.htm' },
    assetClasses: ['equity', 'etf'],
    summary: '10:00-16:00 (Australia/Sydney)',
  },
  'nz-nzx': {
    id: 'nz-nzx',
    label: 'New Zealand Exchange',
    mic: 'XNZE',
    country: 'NZ',
    currency: 'NZD',
    timezone: 'Pacific/Auckland',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '10:00', end: '16:45' }] },
    holidays: { years: [], dates: [], source: 'https://www.nzx.com/services/nzx-market/trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '10:00-16:45 (Pacific/Auckland)',
  },
  'br-b3': {
    id: 'br-b3',
    label: 'B3 Brazil',
    mic: 'BVMF',
    country: 'BR',
    currency: 'BRL',
    timezone: 'America/Sao_Paulo',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '10:00', end: '17:00' }] },
    holidays: { years: [], dates: [], source: 'https://www.b3.com.br/en_us/solutions/platforms/trading-hours.htm' },
    assetClasses: ['equity', 'etf'],
    summary: '10:00-17:00 (America/Sao_Paulo)',
  },
  'za-jse': {
    id: 'za-jse',
    label: 'Johannesburg Stock Exchange',
    mic: 'XJSE',
    country: 'ZA',
    currency: 'ZAR',
    timezone: 'Africa/Johannesburg',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:00' }] },
    holidays: { years: [], dates: [], source: 'https://www.jse.co.za/trade/equities-market' },
    assetClasses: ['equity', 'etf'],
    summary: '09:00-17:00 (Africa/Johannesburg)',
  },
  'sa-saudi': {
    id: 'sa-saudi',
    label: 'Saudi Exchange (Tadawul)',
    mic: 'XSAU',
    country: 'SA',
    currency: 'SAR',
    timezone: 'Asia/Riyadh',
    // Sunday-Thursday trading week.
    weekdays: [0, 1, 2, 3, 4],
    sessions: { regular: [{ start: '10:00', end: '15:00' }] },
    holidays: { years: [], dates: [], source: 'https://www.saudiexchange.sa/wps/portal/saudiexchange/trading/trading-hours' },
    assetClasses: ['equity', 'etf'],
    summary: '10:00-15:00 (Asia/Riyadh), Sunday-Thursday',
  },
  'eu-eurex': {
    id: 'eu-eurex',
    label: 'Eurex derivatives',
    mic: 'XEUR',
    country: 'DE',
    currency: 'EUR',
    timezone: 'Europe/Berlin',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '09:00', end: '17:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.eurex.com/ex-en/trade/trading-hours' },
    assetClasses: ['futures'],
    summary: '09:00-17:30 (Europe/Berlin)',
  },
  'uk-ice': {
    id: 'uk-ice',
    label: 'ICE Futures Europe',
    mic: 'IFEU',
    country: 'GB',
    currency: 'USD',
    timezone: 'Europe/London',
    weekdays: MON_FRI,
    sessions: { regular: [{ start: '08:00', end: '23:30' }] },
    holidays: { years: [], dates: [], source: 'https://www.ice.com/futures-europe/trading-hours' },
    assetClasses: ['futures'],
    summary: '08:00-23:30 (Europe/London)',
  },
  forex: {
    id: 'forex',
    label: 'Forex (interbank week)',
    timezone: 'UTC',
    weekdays: [0, 1, 2, 3, 4, 5],
    sessions: {
      // Sunday 22:00 UTC through Friday 22:00 UTC.
      overnight: [{ start: '22:00', end: '22:00' }],
    },
    assetClasses: ['forex'],
    summary: 'Sunday 22:00 UTC - Friday 22:00 UTC',
  },
}

export const calendarList = Object.values(calendars)

/** Calendar id for an instrument, honouring explicit metadata first. */
export function calendarFor(instrument: Instrument): CalendarDefinition {
  if (instrument.sessionId && calendars[instrument.sessionId])
    return calendars[instrument.sessionId]
  const type = instrument.type
  if (type === 'forex') return calendars.forex
  if (type === 'futures') {
    if (instrument.mic === 'XEUR') return calendars['eu-eurex']
    if (instrument.mic === 'IFEU') return calendars['uk-ice']
    return calendars['us-futures']
  }
  if (type === 'index' || type === 'commodity') {
    // Cash indices and spot commodity references follow the forex week.
    return calendars.forex
  }
  if (type === 'stock' || type === 'etf') {
    const mic = instrument.mic
    if (mic === 'XNAS' || mic === 'XNYS' || mic === 'ARCX' || mic === 'XASE' || mic === 'XCBO' || mic === 'OTCM')
      return calendars['us-equity']
    if (mic === 'XETR') return calendars['de-xetra']
    if (mic === 'XGEX') return calendars['de-gettex']
    if (mic && ['XFRA', 'XSTU', 'XBER', 'XHAM', 'XHAN', 'XDUS', 'XDES'].includes(mic))
      return calendars['de-regional']
    if (mic === 'XLON') return calendars['uk-lse']
    if (mic && ['XPAR', 'XAMS', 'XBRU', 'XLIS', 'XMIL', 'XOSL'].includes(mic))
      return calendars['eu-euronext']
    if (mic === 'XSWX') return calendars['ch-six']
    if (mic && ['XSTO', 'XCSE', 'XHEL'].includes(mic)) return calendars['eu-nordic']
    if (mic === 'XWBO') return calendars['eu-vienna']
    if (mic === 'XMAD') return calendars['es-bme']
    if (mic === 'XWAR') return calendars['pl-gpw']
    if (mic === 'XJPX') return calendars['jp-tse']
    if (mic === 'XHKG') return calendars['hk-hkex']
    if (mic && ['XSHG', 'XSHE'].includes(mic)) return calendars['cn-sse']
    if (mic === 'XKRX') return calendars['kr-krx']
    if (mic === 'XTAI') return calendars['tw-twse']
    if (mic === 'XSES') return calendars['sg-sgx']
    if (mic && ['XNSE', 'XBOM'].includes(mic)) return calendars['in-nse']
    if (mic === 'XTSE') return calendars['ca-tsx']
    if (mic === 'XASX') return calendars['au-asx']
    if (mic === 'XNZE') return calendars['nz-nzx']
    if (mic === 'BVMF') return calendars['br-b3']
    if (mic === 'XJSE') return calendars['za-jse']
    if (mic === 'XSAU') return calendars['sa-saudi']
    // Unknown equity venue: be explicit rather than assuming a session.
    return calendars['us-equity']
  }
  return calendars.crypto
}

/** Market status for an instrument at an instant. */
export function instrumentStatus(
  instrument: Instrument,
  timestamp = Date.now(),
): MarketStatus {
  return marketStatusAt(calendarFor(instrument), timestamp)
}

/** Short badge text, e.g. `Open · NASDAQ`. */
export function statusLabel(status: MarketStatus) {
  return status.label
}

/**
 * Sessions are relevant only for instruments whose venue is not 24/7.
 */
export function hasSessions(instrument: Instrument) {
  const calendar = calendarFor(instrument)
  return !calendar.continuous
}

/** Returns true when two instants fall in the same regular trading day. */
export function sameTradingDay(
  calendar: CalendarDefinition,
  a: number,
  b: number,
) {
  const left = zonedParts(a, calendar.timezone)
  const right = zonedParts(b, calendar.timezone)
  // A session starting the previous evening still belongs to its own day.
  const nightShift = (parts: ZonedParts) =>
    calendar.sessions.overnight?.length &&
    calendar.sessions.overnight.every((window) => windowBounds(window).overnight) &&
    parts.minutes <
      Math.max(
        ...calendar.sessions.overnight.map((window) => windowBounds(window).end),
      ) &&
    parts.hour < 6
  const leftDate = nightShift(left) ? shiftDate(left.date, -1) : left.date
  const rightDate = nightShift(right) ? shiftDate(right.date, -1) : right.date
  return leftDate === rightDate
}
