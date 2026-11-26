/**
 * Deterministic strategy backtesting contracts.
 *
 * The backtester is provider-independent: callers load normalised daily/intraday
 * candles through the existing market hub and hand them in. Nothing in this
 * module may read the clock or the network while a run is in progress, which is
 * what makes results reproducible.
 */
import type { ScriptBacktestSource, ScriptBacktestTrace } from '../script/backtest'
import type { Candle, Interval } from '../market'
import type { MarketKey } from '../exchanges/types'
import type {
  AccountCurrency,
  EquityPoint,
  FundingPoint,
  InstrumentSnapshot,
} from '../trading/types'

export type { FundingPoint }

/** Indicator families available to the visual builder. */
export type IndicatorId =
  | 'price'
  | 'sma'
  | 'ema'
  | 'rsi'
  | 'macd'
  | 'bollinger'
  | 'atr'
  | 'supertrend'
  | 'donchian'
  | 'vwap'
  | 'volume'
  | 'volumeSma'

export type PriceSourceKind = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3'

/** Fully specified indicator reference. Unused fields are ignored per id. */
export interface IndicatorRef {
  id: IndicatorId
  /** Primary lookback (sma, ema, rsi, atr, donchian, volumeSma, vwap rolling). */
  period?: number
  /** Price input for the indicator. */
  source?: PriceSourceKind
  /** MACD fast length. */
  fast?: number
  /** MACD slow length. */
  slow?: number
  /** MACD signal length. */
  signal?: number
  /** Bollinger / supertrend multiplier. */
  multiplier?: number
  /** Bollinger band selector. */
  band?: 'upper' | 'middle' | 'lower' | 'width' | 'percentB'
  /** MACD output selector. */
  line?: 'macd' | 'signal' | 'histogram'
  /** Donchian channel selector. */
  channel?: 'upper' | 'middle' | 'lower'
  /** VWAP anchoring. `session` resets each UTC day, `rolling` uses `period`. */
  anchor?: 'session' | 'rolling'
}

export type ConditionOperator =
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'crossAbove'
  | 'crossBelow'
  | 'rising'
  | 'falling'

export interface Condition {
  id: string
  left: IndicatorRef
  operator: ConditionOperator
  /** Compared against another indicator series when set. */
  right?: IndicatorRef
  /** Constant compared against `left` when `right` is absent. */
  value?: number
}

/**
 * Boolean tree. `logic: 'all'` is AND, `'any'` is OR; groups nest so the visual
 * builder can express `(A AND B) OR (C AND D)`.
 */
export interface ConditionGroup {
  logic: 'all' | 'any'
  conditions: Condition[]
  groups?: ConditionGroup[]
}

export type StrategyDirection = 'long' | 'short' | 'both'

export interface PositionSizing {
  /** `fixedNotional`: quote amount; `percentEquity`: % of equity; `fixedQty`: base units. */
  mode: 'fixedNotional' | 'percentEquity' | 'fixedQty'
  value: number
}

/**
 * Optional market-session filter. Minutes are UTC minutes after midnight so a
 * backtest never depends on the viewer's time zone.
 */
export interface SessionFilter {
  mode: 'any' | 'weekdays' | 'custom'
  /** Weekday numbers, 0 = Sunday. Used by `weekdays`. */
  weekdays?: number[]
  /** Inclusive UTC minute-of-day range for `custom`. */
  startMinute?: number
  endMinute?: number
}

export interface StrategyConfig {
  id: string
  name: string
  notes: string
  direction: StrategyDirection
  entry: ConditionGroup
  exit: ConditionGroup
  shortEntry?: ConditionGroup
  shortExit?: ConditionGroup
  reversal?: 'flat' | 'reverse'
  /** Stop-loss distance as a percentage of entry price, 0/undefined disables. */
  stopLossPct?: number
  /** Take-profit distance as a percentage of entry price. */
  takeProfitPct?: number
  positionSizing: PositionSizing
  leverage: number
  /** Maximum simultaneous positions (1 for a single-instrument strategy). */
  maxPositions: number
  session?: SessionFilter
  /** Bars that must elapse before signals are evaluated. */
  warmup: number
  createdAt: number
  updatedAt: number
}

export interface BacktestOptions {
  instrument: InstrumentSnapshot
  interval: Interval
  /** Already-loaded candles, ascending by timestamp. Never fetched here. */
  bars: Candle[]
  config: StrategyConfig
  startingCapital: number
  currency: AccountCurrency
  fees: { makerFeeBps: number; takerFeeBps: number }
  slippageBps: number
  maintenanceMarginRate: number
  /** Verified historical funding points; omitted means no funding is simulated. */
  funding?: FundingPoint[]
  /** A pinned Heartchart Script revision. Callers supply completed candles. */
  script?: ScriptBacktestSource
  scriptVolumeAvailable?: boolean
  scriptRequested?: import('../script/runtime').ScriptContext['requested']
  /** Earlier supplied candles warm up indicators without executing any orders. */
  tradeFrom?: number
  /** Optional inclusive date bounds. */
  from?: number
  to?: number
}

export type TradeExitReason =
  | 'signal'
  | 'stop-loss'
  | 'take-profit'
  | 'liquidation'
  | 'end-of-data'

export interface BacktestTrade {
  id: string
  marketKey: MarketKey
  instrumentDisplay: string
  side: 'long' | 'short'
  entryTime: number
  exitTime: number
  entryPrice: number
  exitPrice: number
  qty: number
  notional: number
  leverage: number
  pnl: number
  pnlPct: number
  fees: number
  funding: number
  durationMs: number
  exitReason: TradeExitReason
  /** Maximum adverse / favourable excursion as percentages of entry price. */
  maePct: number
  mfePct: number
}

export interface BacktestMetrics {
  startingEquity: number
  endingEquity: number
  netProfit: number
  returnPct: number
  totalTrades: number
  wins: number
  losses: number
  breakEven: number
  winRate: number
  profitFactor: number
  averageWin: number
  averageLoss: number
  maxDrawdown: number
  maxDrawdownPct: number
  averageTradeDurationMs: number
  /** Annualised ratio, or 0 when fewer than two return samples exist. */
  sharpe: number
  /** Annualised ratio, or 0 when no downside deviation exists. */
  sortino: number
  totalFees: number
  totalFunding: number
  exposurePct: number
  longTrades: number
  shortTrades: number
  longPnl: number
  shortPnl: number
  /** True when the annualisation basis could not be computed honestly. */
  ratiosUnavailable: boolean
  /**
   * True when there were profits and no losing trades, so the profit factor is
   * mathematically unbounded. The numeric field then carries the internal
   * sentinel; this flag is what the UI and exports must use to show `∞` instead
   * of pretending the sentinel is a computed ratio.
   */
  profitFactorNoLoss: boolean
}

export interface MonthlyReturn {
  /** `YYYY-MM` in UTC. */
  month: string
  returnPct: number
  trades: number
}

export interface ReturnBucket {
  /** Human label such as `-5%..-2%`. */
  bucket: string
  fromPct: number
  toPct: number
  count: number
}

export interface BacktestResult {
  id: string
  strategyId: string
  strategyName: string
  instrumentKey: MarketKey
  instrumentDisplay: string
  interval: Interval
  currency: AccountCurrency
  from: number
  to: number
  bars: number
  metrics: BacktestMetrics
  equity: EquityPoint[]
  drawdown: { time: number; pct: number }[]
  trades: BacktestTrade[]
  monthlyReturns: MonthlyReturn[]
  returnDistribution: ReturnBucket[]
  exposure: { time: number; inMarket: boolean }[]
  /** Non-fatal data problems (gaps, closures, missing volume). */
  warnings: string[]
  /** Simulation assumptions that apply to this run. */
  assumptions: string[]
  /**
   * `ok` — the configuration was simulated (even if it produced no trades).
   * `invalid` — the run was refused because the instrument, data or settings
   * cannot be simulated honestly. Never used for "the strategy had no signals".
   */
  status: 'ok' | 'invalid'
  /** Human-readable reason when `status` is `invalid`. */
  invalidReason?: string
  script?: ScriptBacktestTrace
  /** Version of the simulation rules that produced these numbers. */
  engineVersion?: number
  /**
   * True when verified historical funding points were supplied and charged.
   * When false, `metrics.totalFunding` being 0 means "not simulated", not "free".
   */
  fundingSimulated?: boolean
  createdAt: number
}

export interface BacktestProgress {
  phase: 'preparing' | 'indicators' | 'simulating' | 'finalising'
  completed: number
  total: number
  message: string
}

export type BacktestWorkerRequest =
  | { kind: 'run'; requestId: string; options: BacktestOptions }
  | { kind: 'cancel'; requestId: string }

export type BacktestWorkerMessage =
  | { kind: 'progress'; requestId: string; progress: BacktestProgress }
  | { kind: 'done'; requestId: string; result: BacktestResult }
  | { kind: 'error'; requestId: string; error: string }
  | { kind: 'cancelled'; requestId: string }

/** Saved backtest runs keep a compact copy; the worker result is the full one. */
export const backtestAssumptions: string[] = [
  'Signals are evaluated on a completed candle and executed at the next candle open.',
  'Candle-only data cannot reveal intrabar order; protective orders use the documented conservative policy.',
  'Slippage is applied to market-type fills only, in the adverse direction.',
  'Fees use the maker rate for resting limit fills and the taker rate for market fills.',
  'Funding is charged only for verified historical funding points supplied by the caller.',
  'Gaps in the source data are never filled or interpolated; a missing candle is a missing trading opportunity.',
]
