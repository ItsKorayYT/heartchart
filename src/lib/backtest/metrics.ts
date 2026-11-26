/**
 * Backtest performance metrics.
 *
 * Pure functions over already-computed trades and equity samples; no clock, no
 * randomness, no rounding beyond what is documented. The engine calls these
 * once at the end of a run.
 */
import type { Candle } from '../market'
import type { EquityPoint } from '../trading/types'
import type {
  BacktestMetrics,
  BacktestTrade,
  MonthlyReturn,
  ReturnBucket,
} from './types'

/**
 * Profit factor is capped at this finite value when there are no losing trades.
 * `Infinity` does not survive JSON transport (worker -> UI -> saved run), so a
 * documented sentinel is used instead of an unbounded ratio.
 */
const PROFIT_FACTOR_NO_LOSSES = 999

/** Trades whose net PnL is within this tolerance are reported as break-even. */
const BREAK_EVEN_EPSILON = 1e-9

/** Mean Gregorian year; used to annualise per-trade returns. */
const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000

export interface MetricsInput {
  startingEquity: number
  /** Simulation candles, accepted for API completeness / future bases. */
  bars: Candle[]
  /** Bars during which a position was held. */
  exposureBars: number
  /** Bars that were actually simulated. */
  totalBars: number
}

export interface DrawdownPoint {
  time: number
  pct: number
}

function finiteOr(value: number | undefined, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** Equity at `time`, using the last sample at or before it, else the fallback. */
function equityAt(equity: EquityPoint[], time: number, fallback: number) {
  let low = 0
  let high = equity.length - 1
  let found = fallback
  while (low <= high) {
    const middle = (low + high) >> 1
    const point = equity[middle]
    if (point.time <= time) {
      found = point.equity
      low = middle + 1
    } else high = middle - 1
  }
  return found
}

/** Drawdown percentage series relative to the running equity peak. */
export function computeDrawdown(equity: EquityPoint[]): DrawdownPoint[] {
  let peak = -Infinity
  return equity.map((point) => {
    const value = Number.isFinite(point.equity) ? point.equity : 0
    if (value > peak) peak = value
    const pct = peak > 0 ? ((peak - value) / peak) * 100 : 0
    return { time: point.time, pct: Number.isFinite(pct) ? pct : 0 }
  })
}

function sampleStandardDeviation(values: number[]) {
  if (values.length < 2) return 0
  const mean = values.reduce((total, value) => total + value, 0) / values.length
  const variance =
    values.reduce((total, value) => total + (value - mean) * (value - mean), 0) /
    (values.length - 1)
  return Math.sqrt(Math.max(0, variance))
}

/**
 * Computes the full metric block from realised trades and the equity curve.
 *
 * Conventions (documented so the UI can label them honestly):
 *  - `averageLoss` is the mean losing trade PnL, so it is <= 0.
 *  - Trade returns for Sharpe/Sortino are `pnl / equity at the trade's entry`
 *    (falling back to the starting equity when the entry precedes the curve),
 *    annualised with `tradesPerYear = MS_PER_YEAR / averageTradeDurationMs`.
 *    This treats the strategy as continuously deployed at its average holding
 *    time; it is a documented approximation, not a claim about calendar time.
 *  - Sharpe uses the sample (n-1) standard deviation. Sortino uses the downside
 *    deviation against a zero target. With fewer than two returns, zero
 *    deviation, or a non-positive average duration the ratio is 0 and
 *    `ratiosUnavailable` is true instead of inventing a number.
 *  - `profitFactor` is 999 when there are profits but no losses (finite because
 *    results are serialised as JSON) and 0 when there are neither.
 */
export function computeMetrics(
  trades: BacktestTrade[],
  equity: EquityPoint[],
  input: MetricsInput,
): BacktestMetrics {
  const startingEquity = finiteOr(input.startingEquity)
  const endingEquity = finiteOr(equity.at(-1)?.equity, startingEquity)
  const netProfit = endingEquity - startingEquity
  const returnPct = startingEquity !== 0 ? (netProfit / startingEquity) * 100 : 0

  let wins = 0
  let losses = 0
  let breakEven = 0
  let grossProfit = 0
  let grossLoss = 0
  let totalFees = 0
  let totalFunding = 0
  let longTrades = 0
  let shortTrades = 0
  let longPnl = 0
  let shortPnl = 0
  let totalDuration = 0
  const returns: number[] = []

  for (const trade of trades) {
    const pnl = finiteOr(trade.pnl)
    totalFees += finiteOr(trade.fees)
    totalFunding += finiteOr(trade.funding)
    totalDuration += Math.max(0, finiteOr(trade.durationMs))
    if (trade.side === 'long') {
      longTrades += 1
      longPnl += pnl
    } else {
      shortTrades += 1
      shortPnl += pnl
    }
    if (Math.abs(pnl) <= BREAK_EVEN_EPSILON) breakEven += 1
    else if (pnl > 0) {
      wins += 1
      grossProfit += pnl
    } else {
      losses += 1
      grossLoss += -pnl
    }
    const entryEquity = equityAt(equity, finiteOr(trade.entryTime, 0), startingEquity)
    returns.push(entryEquity !== 0 ? pnl / entryEquity : 0)
  }

  const totalTrades = trades.length
  const profitFactor =
    grossLoss > 0
      ? grossProfit / grossLoss
      : grossProfit > 0
        ? PROFIT_FACTOR_NO_LOSSES
        : 0
  const averageWin = wins > 0 ? grossProfit / wins : 0
  const averageLoss = losses > 0 ? -grossLoss / losses : 0
  const averageTradeDurationMs = totalTrades > 0 ? totalDuration / totalTrades : 0

  const drawdown = computeDrawdown(equity)
  let maxDrawdown = 0
  let maxDrawdownPct = 0
  let peak = -Infinity
  for (const point of equity) {
    const value = finiteOr(point.equity)
    if (value > peak) peak = value
    const absolute = peak > 0 ? peak - value : 0
    if (absolute > maxDrawdown) maxDrawdown = absolute
  }
  for (const point of drawdown) if (point.pct > maxDrawdownPct) maxDrawdownPct = point.pct

  let sharpe = 0
  let sortino = 0
  let ratiosUnavailable = true
  if (returns.length >= 2 && averageTradeDurationMs > 0) {
    const mean = returns.reduce((total, value) => total + value, 0) / returns.length
    const deviation = sampleStandardDeviation(returns)
    const downside = returns.map((value) => Math.min(value, 0))
    const downsideDeviation = Math.sqrt(
      downside.reduce((total, value) => total + value * value, 0) / downside.length,
    )
    const tradesPerYear = MS_PER_YEAR / averageTradeDurationMs
    const annualisation = Number.isFinite(tradesPerYear) && tradesPerYear > 0
      ? Math.sqrt(tradesPerYear)
      : 0
    if (deviation > 0 && annualisation > 0) {
      sharpe = (mean / deviation) * annualisation
      ratiosUnavailable = false
    }
    if (downsideDeviation > 0 && annualisation > 0) {
      sortino = (mean / downsideDeviation) * annualisation
    } else {
      // No downside sample means Sortino is not honestly computable; hide both
      // ratios rather than present a half-defined pair.
      ratiosUnavailable = true
    }
    if (!Number.isFinite(sharpe)) sharpe = 0
    if (!Number.isFinite(sortino)) sortino = 0
  }

  const totalBars = input.totalBars > 0 ? input.totalBars : input.bars.length
  const exposurePct =
    totalBars > 0 ? Math.max(0, Math.min(100, (input.exposureBars / totalBars) * 100)) : 0

  return {
    startingEquity,
    endingEquity,
    netProfit,
    returnPct,
    totalTrades,
    wins,
    losses,
    breakEven,
    winRate: totalTrades > 0 ? (wins / totalTrades) * 100 : 0,
    profitFactor,
    profitFactorNoLoss: grossProfit > 0 && grossLoss <= 0,
    averageWin,
    averageLoss,
    maxDrawdown,
    maxDrawdownPct,
    averageTradeDurationMs,
    sharpe,
    sortino,
    totalFees,
    totalFunding,
    exposurePct,
    longTrades,
    shortTrades,
    longPnl,
    shortPnl,
    ratiosUnavailable,
  }
}

/** `YYYY-MM` for a UTC instant. */
export function utcMonth(timestamp: number) {
  const date = new Date(timestamp)
  const month = date.getUTCMonth() + 1
  return `${date.getUTCFullYear()}-${month < 10 ? '0' : ''}${month}`
}

/**
 * Realised trade PnL grouped by the UTC month of the trade's exit, expressed as
 * a percentage of the equity sampled at (or immediately before) the month start.
 */
export function computeMonthlyReturns(
  trades: BacktestTrade[],
  equity: EquityPoint[],
  startingEquity: number,
): MonthlyReturn[] {
  const buckets = new Map<string, { pnl: number; trades: number }>()
  for (const trade of trades) {
    const month = utcMonth(finiteOr(trade.exitTime, finiteOr(trade.entryTime, 0)))
    const bucket = buckets.get(month) ?? { pnl: 0, trades: 0 }
    bucket.pnl += finiteOr(trade.pnl)
    bucket.trades += 1
    buckets.set(month, bucket)
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, bucket]) => {
      const [year, monthNumber] = month.split('-').map(Number)
      const monthStart = Date.UTC(year, monthNumber - 1, 1)
      // The sample at (or before) the last instant before the month starts.
      const base = equityAt(equity, monthStart - 1, finiteOr(startingEquity))
      return {
        month,
        returnPct: base !== 0 ? (bucket.pnl / base) * 100 : 0,
        trades: bucket.trades,
      }
    })
}

const RETURN_BUCKETS: { bucket: string; fromPct: number; toPct: number }[] = [
  { bucket: '< -5%', fromPct: -Infinity, toPct: -5 },
  { bucket: '-5%..-2%', fromPct: -5, toPct: -2 },
  { bucket: '-2%..-1%', fromPct: -2, toPct: -1 },
  { bucket: '-1%..0%', fromPct: -1, toPct: 0 },
  { bucket: '0%..1%', fromPct: 0, toPct: 1 },
  { bucket: '1%..2%', fromPct: 1, toPct: 2 },
  { bucket: '2%..5%', fromPct: 2, toPct: 5 },
  { bucket: '>= 5%', fromPct: 5, toPct: Infinity },
]

/**
 * Histogram of per-trade returns (`BacktestTrade.pnlPct`, i.e. net PnL as a
 * percentage of entry notional). Buckets are `[fromPct, toPct)`.
 */
export function computeReturnDistribution(trades: BacktestTrade[]): ReturnBucket[] {
  const buckets = RETURN_BUCKETS.map((entry) => ({ ...entry, count: 0 }))
  for (const trade of trades) {
    const pct = finiteOr(trade.pnlPct)
    const bucket = buckets.find((entry) => pct >= entry.fromPct && pct < entry.toPct)
    if (bucket) bucket.count += 1
  }
  return buckets
}
