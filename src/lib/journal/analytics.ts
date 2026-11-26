/**
 * Journal analytics: hand-computable, deterministic statistics over journal
 * entries.
 *
 * Every number in `JournalAnalytics` is guaranteed finite — `NaN`, `Infinity`
 * and `-Infinity` are normalised to 0 in a final pass — so the UI can format the
 * result without defensive checks.
 *
 * Conventions (documented because the contract leaves them to the module), kept
 * consistent with `src/lib/backtest/metrics.ts` so the terminal renders both
 * report types with the same formatting:
 *
 *  - `winRate` is a **percentage** in 0..100 (e.g. 60 for three wins in five
 *    trades). A trade is a win when `pnl > 0` and a loss when `pnl < 0`;
 *    break-even trades count as trades but are neither wins nor losses.
 *  - `profitFactor` is `grossProfit / grossLoss` when losses exist. With no
 *    losses it is `profitFactorNoLossCap` when there is profit (mathematically
 *    infinite, capped to stay displayable) and 0 when there is none.
 *  - `averageLoss` is negative (the mean of the losing trades), so
 *    `averageWin > 0 > averageLoss` reads naturally.
 *  - Sessions bucket **exit time** in UTC:
 *      Asia       00:00–07:59
 *      London     08:00–12:59
 *      New York   13:00–20:59
 *      Off-hours  21:00–23:59
 *    Only buckets that contain trades are returned, keyed by the readable name.
 *  - Weekdays are also UTC, 0 = Sunday; `GroupStats.key` is the weekday name
 *    (`'Monday'`) so it is directly displayable.
 *  - The equity curve cumulates PnL in exit-time order starting from 0 and has
 *    one point per trade; an empty journal yields an empty curve. Drawdown is a
 *    **percentage** relative to the running peak and 0 whenever the peak is not
 *    positive.
 *  - Group arrays only contain buckets that have trades, and are ordered
 *    deterministically: instruments and strategies alphabetically, sessions and
 *    weekdays in their documented order, sources as manual/paper/replay.
 *    `longVsShort` always reports both directions, even at zero.
 *    Instruments and strategies are keyed by the values stored on the entries
 *    (display string / label), never by a provider lookup.
 *  - Frequency extrapolates from the observed span (earliest entry to latest
 *    exit) with fixed 7-day weeks and 30-day months. The span is clamped to at
 *    least one day, so a single-trade or single-day journal produces a finite,
 *    documented rate instead of dividing by zero.
 */
import type {
  GroupStats,
  JournalAnalytics,
  JournalStreaks,
  JournalTotals,
  JournalTrade,
} from './types'

const dayMs = 86_400_000
/** Frequency basis: fixed 7-day weeks and 30-day months (documented above). */
export const journalWeekMs = 7 * dayMs
export const journalMonthMs = 30 * dayMs
/** Finite stand-in for an infinite profit factor (no losing trades). */
export const profitFactorNoLossCap = 999
/** Key used for entries with an empty strategy label. */
export const unlabelledGroupKey = 'Unlabelled'

/** UTC session buckets, keyed by the readable label used in analytics. */
export const sessionBuckets = [
  { key: 'Asia', from: 0, to: 7 },
  { key: 'London', from: 8, to: 12 },
  { key: 'New York', from: 13, to: 20 },
  { key: 'Off-hours', from: 21, to: 23 },
] as const

/** 0 = Sunday, matching `Date#getUTCDay`. */
export const weekdayNames = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const

const journalSources = ['manual', 'paper', 'replay'] as const

function finite(value: number) {
  return Number.isFinite(value) && value !== 0 ? value : 0
}

function compareText(a: string, b: string) {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0
}

/** Readable UTC session bucket for a point in time. */
export function sessionBucketFor(time: number) {
  if (!Number.isFinite(time)) return sessionBuckets[sessionBuckets.length - 1].key
  const hour = new Date(time).getUTCHours()
  for (const bucket of sessionBuckets) if (hour >= bucket.from && hour <= bucket.to) return bucket.key
  return sessionBuckets[sessionBuckets.length - 1].key
}

/** `YYYY-MM` UTC bucket for a point in time. */
export function utcMonthKey(time: number) {
  if (!Number.isFinite(time)) return ''
  const date = new Date(time)
  const month = date.getUTCMonth() + 1
  return date.getUTCFullYear() + '-' + (month < 10 ? '0' + month : String(month))
}

function groupStats(key: string, trades: JournalTrade[]): GroupStats {
  let wins = 0
  let losses = 0
  let netPnl = 0
  for (const trade of trades) {
    const pnl = finite(trade.pnl)
    netPnl += pnl
    if (pnl > 0) wins += 1
    else if (pnl < 0) losses += 1
  }
  const count = trades.length
  return {
    key,
    trades: count,
    wins,
    losses,
    winRate: count ? (wins / count) * 100 : 0,
    netPnl,
    averagePnl: count ? netPnl / count : 0,
  }
}

function groupBy(trades: JournalTrade[], keyFor: (trade: JournalTrade) => string) {
  const groups = new Map<string, JournalTrade[]>()
  for (const trade of trades) {
    const key = keyFor(trade)
    const bucket = groups.get(key)
    if (bucket) bucket.push(trade)
    else groups.set(key, [trade])
  }
  return groups
}

/** Groups sorted alphabetically by key (instrument and strategy tables). */
function statsAlphabetical(trades: JournalTrade[], keyFor: (trade: JournalTrade) => string) {
  return [...groupBy(trades, keyFor).entries()]
    .sort((a, b) => compareText(a[0], b[0]))
    .map(([key, rows]) => groupStats(key, rows))
}

/** Groups emitted in a fixed order, skipping buckets without trades. */
function statsInOrder(
  trades: JournalTrade[],
  keyFor: (trade: JournalTrade) => string,
  order: readonly string[],
) {
  const groups = groupBy(trades, keyFor)
  return order
    .filter((key) => (groups.get(key)?.length ?? 0) > 0)
    .map((key) => groupStats(key, groups.get(key)!))
}

function totalsFor(trades: JournalTrade[]): JournalTotals {
  let wins = 0
  let losses = 0
  let grossProfit = 0
  let grossLoss = 0
  let netPnl = 0
  let totalFees = 0
  let holdMs = 0
  for (const trade of trades) {
    const pnl = finite(trade.pnl)
    netPnl += pnl
    totalFees += finite(trade.fees)
    if (pnl > 0) {
      wins += 1
      grossProfit += pnl
    } else if (pnl < 0) {
      losses += 1
      grossLoss += -pnl
    }
    holdMs += Math.max(0, finite(trade.exitTime) - finite(trade.entryTime))
  }
  const count = trades.length
  const profitFactor =
    grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? profitFactorNoLossCap : 0
  return {
    trades: count,
    wins,
    losses,
    winRate: count ? (wins / count) * 100 : 0,
    netPnl,
    averagePnl: count ? netPnl / count : 0,
    averageWin: wins ? grossProfit / wins : 0,
    averageLoss: losses ? -grossLoss / losses : 0,
    profitFactor,
    totalFees,
    averageHoldMs: count ? holdMs / count : 0,
  }
}

function streaksFor(chronological: JournalTrade[]): JournalStreaks {
  let maxWins = 0
  let maxLosses = 0
  let runSide: 'win' | 'loss' | 'none' = 'none'
  let runLength = 0
  for (const trade of chronological) {
    const pnl = finite(trade.pnl)
    // Break-even trades neither extend nor break a streak.
    if (pnl === 0) continue
    const side: 'win' | 'loss' = pnl > 0 ? 'win' : 'loss'
    if (side === runSide) runLength += 1
    else {
      runSide = side
      runLength = 1
    }
    if (side === 'win') maxWins = Math.max(maxWins, runLength)
    else maxLosses = Math.max(maxLosses, runLength)
  }
  return { maxWins, maxLosses, current: runSide, currentLength: runLength }
}

function frequencyFor(trades: JournalTrade[]): JournalAnalytics['frequency'] {
  const count = trades.length
  if (!count) return { perWeek: 0, perMonth: 0, averageHoldMs: 0 }
  let earliestEntry = Number.POSITIVE_INFINITY
  let latestExit = Number.NEGATIVE_INFINITY
  let holdMs = 0
  for (const trade of trades) {
    const entryTime = finite(trade.entryTime)
    const exitTime = finite(trade.exitTime)
    earliestEntry = Math.min(earliestEntry, entryTime)
    latestExit = Math.max(latestExit, exitTime)
    holdMs += Math.max(0, exitTime - entryTime)
  }
  // Single-day spans (and a single instantaneous trade) would divide by zero.
  const span = Number.isFinite(latestExit - earliestEntry)
    ? Math.max(latestExit - earliestEntry, dayMs)
    : dayMs
  return {
    perWeek: count / (span / journalWeekMs),
    perMonth: count / (span / journalMonthMs),
    averageHoldMs: holdMs / count,
  }
}

function monthlyFor(trades: JournalTrade[]) {
  const months = new Map<string, { trades: number; netPnl: number; wins: number }>()
  for (const trade of trades) {
    const month = utcMonthKey(trade.exitTime)
    if (!month) continue
    const bucket = months.get(month) ?? { trades: 0, netPnl: 0, wins: 0 }
    bucket.trades += 1
    bucket.netPnl += finite(trade.pnl)
    if (finite(trade.pnl) > 0) bucket.wins += 1
    months.set(month, bucket)
  }
  return [...months.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([month, bucket]) => ({
      month,
      trades: bucket.trades,
      netPnl: bucket.netPnl,
      winRate: bucket.trades ? (bucket.wins / bucket.trades) * 100 : 0,
    }))
}

/** Recursively replaces every non-finite number with 0 (final safety net). */
function normaliseNumbers(value: unknown): unknown {
  if (typeof value === 'number') return finite(value)
  if (Array.isArray(value)) return value.map(normaliseNumbers)
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        normaliseNumbers(item),
      ]),
    )
  return value
}

/**
 * Computes the full journal analytics snapshot.
 *
 * The input is not mutated; the result is ordered deterministically (exit time,
 * id) and every number is finite.
 */
export function computeJournalAnalytics(entries: JournalTrade[]): JournalAnalytics {
  const trades = Array.isArray(entries) ? entries : []
  const chronological = trades
    .slice()
    .sort(
      (a, b) =>
        finite(a.exitTime) - finite(b.exitTime) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )

  let equity = 0
  let peak = 0
  const equityCurve: JournalAnalytics['equity'] = []
  const drawdown: JournalAnalytics['drawdown'] = []
  for (const trade of chronological) {
    equity = finite(equity + finite(trade.pnl))
    peak = Math.max(peak, equity)
    equityCurve.push({ time: finite(trade.exitTime), equity })
    drawdown.push({
      time: finite(trade.exitTime),
      pct: peak > 0 ? ((peak - equity) / peak) * 100 : 0,
    })
  }

  const byDirection = groupBy(trades, (trade) => trade.direction)
  const analytics: JournalAnalytics = {
    totals: totalsFor(trades),
    byInstrument: statsAlphabetical(
      trades,
      (trade) => trade.instrumentDisplay || unlabelledGroupKey,
    ),
    byStrategy: statsAlphabetical(
      trades,
      (trade) => trade.strategy.trim() || unlabelledGroupKey,
    ),
    bySession: statsInOrder(
      trades,
      (trade) => sessionBucketFor(trade.exitTime),
      sessionBuckets.map((bucket) => bucket.key),
    ),
    byWeekday: statsInOrder(
      trades,
      (trade) =>
        weekdayNames[new Date(finite(trade.exitTime)).getUTCDay()] ?? unlabelledGroupKey,
      weekdayNames,
    ),
    longVsShort: {
      long: groupStats('Long', byDirection.get('long') ?? []),
      short: groupStats('Short', byDirection.get('short') ?? []),
    },
    sourceBreakdown: statsInOrder(
      trades,
      (trade) => trade.source,
      journalSources,
    ),
    streaks: streaksFor(chronological),
    equity: equityCurve,
    drawdown,
    monthly: monthlyFor(trades),
    frequency: frequencyFor(trades),
  }
  return normaliseNumbers(analytics) as JournalAnalytics
}
