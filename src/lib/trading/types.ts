import type { ExchangeId, MarketKey, MarketType } from '../exchanges/types'

/**
 * Paper trading domain model.
 *
 * Everything here is a *simulation* record. Nothing in this module talks to an
 * exchange, holds credentials, or can place a real order. Records are plain
 * JSON so they can be persisted, exported and restored without classes.
 */

/** How a paper account settles trades. Immutable for the life of an account. */
export type AccountMode = 'spot' | 'perp'

/**
 * Currencies a paper account can hold.
 *
 * `USD`, `USDT` and `USDC` are treated as 1:1 for settlement so a USD account
 * can trade USDT-quoted markets. Any other cross-currency settlement is
 * *refused* rather than converted at an invented rate.
 */
export type AccountCurrency = 'USD' | 'USDT' | 'USDC' | 'EUR'

export const accountCurrencies: AccountCurrency[] = ['USD', 'USDT', 'USDC', 'EUR']

/** Stablecoin family whose members are interchangeable at 1:1 in simulation. */
export const usdFamily: string[] = ['USD', 'USDT', 'USDC']

export type PositionSide = 'long' | 'short'
export type OrderSide = 'buy' | 'sell'
export type MarginMode = 'isolated'

/**
 * Order shape. `stop-market` and `stop-limit` cover both stop-loss and
 * take-profit orders; `role` records which one the user intended so the chart
 * and blotter can label it correctly.
 */
export type OrderType = 'market' | 'limit' | 'stop-market' | 'stop-limit'
export type OrderRole = 'entry' | 'take-profit' | 'stop-loss'
export type OrderStatus = 'open' | 'filled' | 'cancelled' | 'rejected'
export type FeeRole = 'maker' | 'taker'
export type TimeInForce = 'GTC' | 'IOC'

/**
 * Which price a simulated action uses.
 *
 * - `last`: the last traded price. Market orders and stop triggers.
 * - `mark`: the venue mark price when a provider reports one. Used for margin,
 *   liquidation and unrealised PnL when available.
 * - `mid`: the book midpoint. Fallback only when no mark price exists.
 *
 * The engine never silently substitutes one for another: `PriceInput` records
 * the source actually used for every fill.
 */
export type PriceSource = 'last' | 'mark' | 'mid'

/** A price observation for the simulation clock. */
export interface PricePoint {
  time: number
  price: number
  source: PriceSource
}

/** One simulation step: a completed candle, or a single trade. */
export interface PriceBar {
  /** Bar open time (UTC ms). */
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  /** Mark price series when the provider reports one. */
  mark?: { open?: number; high: number; low: number; close: number }
  volume?: number
}

/**
 * Frozen instrument metadata captured when an account first trades a market.
 *
 * Records keep their snapshot forever, so removing a market-data provider can
 * never rewrite historical paper trades. The snapshot is used only for tick
 * rounding and display; no network calls are implied.
 */
export interface InstrumentSnapshot {
  key: MarketKey
  exchange: ExchangeId
  type: MarketType
  symbol: string
  base: string
  quote: string
  display: string
  tickSize: number
  stepSize: number
  pricePrecision: number
  sizePrecision: number
  contractSize: number
  maxLeverage?: number
  fundingIntervalHours?: number
}

/** Simulation knobs shared by an account's orders. */
export interface TradingConfig {
  /** Fee charged for resting (maker) fills, in basis points. */
  makerFeeBps: number
  /** Fee charged for immediate (taker) fills, in basis points. */
  takerFeeBps: number
  /**
   * Adverse price movement applied to market and triggered stop-market fills,
   * in basis points. Limit fills never slip past their limit price.
   */
  slippageBps: number
  /** Maintenance margin rate used by the liquidation model (perp only). */
  maintenanceMarginRate: number
  /** Default leverage offered by the order ticket (perp only). */
  defaultLeverage: number
  /**
   * Price source the account prefers for **display and valuation** reads.
   * Execution never follows this preference: market and trigger orders always
   * use the last trade price, and limit orders never fill worse than their
   * limit. Changing it cannot change a simulated fill.
   */
  priceSource: PriceSource
  /** Apply the configured slippage assumption. Disabled = idealised fills. */
  slippageEnabled: boolean
}

export interface Order {
  id: string
  accountId: string
  instrument: InstrumentSnapshot
  side: OrderSide
  type: OrderType
  role: OrderRole
  /** Requested base quantity. */
  qty: number
  /** Limit price for `limit` and `stop-limit` orders. */
  limitPrice?: number
  /** Trigger price for `stop-market` and `stop-limit` orders. */
  triggerPrice?: number
  reduceOnly: boolean
  /** Post-only limit orders are cancelled instead of taking liquidity. */
  postOnly?: boolean
  leverage: number
  timeInForce: TimeInForce
  status: OrderStatus
  /** Why a rejected/cancelled order stopped being active. */
  reason?: string
  /** Quantity filled so far (base units). */
  filledQty: number
  /** Volume-weighted average fill price. */
  avgFillPrice: number
  /** Fees paid by this order's fills. */
  fees: number
  /** Realised PnL booked by this order's fills. */
  realizedPnl: number
  /** Position this order was attached to, for bracket orders. */
  parentPositionId?: string
  /**
   * Time a stop/stop-limit order's trigger condition first became true.
   * A triggered stop-limit order waits for the *next* simulation step before it
   * can fill, so a candle can never both trigger and fill it optimistically.
   */
  triggeredAt?: number
  createdAt: number
  updatedAt: number
  /** Time the order stopped being active. */
  closedAt?: number
}

export interface Fill {
  id: string
  accountId: string
  orderId: string
  positionId?: string
  marketKey: MarketKey
  time: number
  side: OrderSide
  price: number
  qty: number
  notional: number
  fee: number
  feeRole: FeeRole
  /** Slippage actually applied, in basis points of the reference price. */
  slippageBps: number
  /** Reference price before slippage. */
  referencePrice: number
  priceSource: PriceSource
  /**
   * Realised PnL booked by this fill, before its own fee and before any loss
   * the isolated margin could not cover. `0` for a pure entry.
   */
  realizedPnl: number
  /**
   * Loss this fill would have caused beyond the position's isolated margin,
   * absorbed by the simulated insurance fund. Present only when the isolated
   * collateral was exhausted, so the wallet never pays another position's risk.
   */
  insuranceAbsorbed?: number
  kind: 'entry' | 'exit' | 'reduce' | 'reverse' | 'liquidation'
}

export interface Position {
  id: string
  accountId: string
  instrument: InstrumentSnapshot
  side: PositionSide
  /** Base quantity. Always positive; `side` gives the direction. */
  qty: number
  entryPrice: number
  leverage: number
  marginMode: MarginMode
  /** Margin reserved for this position in account currency. */
  initialMargin: number
  /** Maintenance margin requirement at the current mark. */
  maintenanceMargin: number
  liquidationPrice: number
  realizedPnl: number
  fees: number
  funding: number
  openedAt: number
  updatedAt: number
}

/** A funding payment booked against a perpetual position. */
export interface FundingEntry {
  id: string
  accountId: string
  positionId: string
  marketKey: MarketKey
  time: number
  /** Funding rate for the interval, as a fraction of notional. */
  rate: number
  /** Positive = charged to the position, negative = credited. */
  amount: number
  /**
   * Part of a debit the free balance could not cover. It is reported here and
   * never charged to the wallet, so a funding event can never make the balance
   * or free margin negative.
   */
  unpaid?: number
  /** Mark price used to value the position for the payment. */
  markPrice: number
  source: 'historical' | 'current'
}

/** A verified funding-rate observation supplied to the simulation. */
export interface FundingPoint {
  time: number
  rate: number
  source?: FundingEntry['source']
}

/** Mark-to-market view of a position at a reference price. */
export interface PositionView {
  position: Position
  markPrice: number
  priceSource: PriceSource
  notional: number
  unrealizedPnl: number
  /** Unrealised PnL as a percentage of the position margin. */
  returnOnMargin: number
  /** Equity the position would return if closed at `markPrice`. */
  equity: number
  /** Distance to the liquidation price, in percent of mark. */
  liquidationDistancePct: number
}

export interface AccountSnapshot {
  balance: number
  /** Margin held by open positions (perp). */
  positionMargin: number
  /** Margin reserved by resting orders. */
  orderMargin: number
  reservedMargin: number
  available: number
  equity: number
  unrealizedPnl: number
  realizedPnl: number
  fees: number
  funding: number
  /** Total account value change since inception, in account currency. */
  netPnl: number
  netPnlPct: number
  /** Value of open spot holdings at the mark price. */
  holdingsValue: number
  positions: PositionView[]
  openOrders: Order[]
  /** True when equity would be wiped out by the reserved margin. */
  marginCall: boolean
  /** Free margin divided by total equity, 0..1 (perp accounts only). */
  marginRatio: number
  /**
   * Cumulative loss the isolated-margin model could not charge to any position
   * and that a hypothetical insurance fund absorbed instead. The wallet never
   * paid it, so it is reported separately rather than hidden in the balance.
   */
  insuranceAbsorbed: number
}

export interface EquityPoint {
  time: number
  equity: number
  balance: number
}

/** Serialisable engine state. */
export interface EngineState {
  accountId: string
  /**
   * Version of the simulation rules that produced this state. States written
   * before the correctness fixes carry no version and are treated as legacy.
   */
  engineVersion?: number
  mode: AccountMode
  currency: AccountCurrency
  startingBalance: number
  config: TradingConfig
  /** Wallet balance: realised cash before unrealised PnL. */
  balance: number
  realizedPnl: number
  feesPaid: number
  fundingPaid: number
  paidFundingEntries: number
  /** Cumulative loss absorbed by the simulated insurance fund (never charged). */
  insuranceAbsorbed: number
  positions: Position[]
  orders: Order[]
  fills: Fill[]
  funding: FundingEntry[]
  equity: EquityPoint[]
  /** Monotonic simulation clock (highest timestamp processed). */
  clock: number
  /** Sequence counter so ids stay deterministic in replay/backtests. */
  sequence: number
  /** Instruments seen by this account, keyed by market key. */
  instruments: Record<MarketKey, InstrumentSnapshot>
  /** Last known price per market, used for mark-to-market between updates. */
  lastPrices: Record<MarketKey, PricePoint>
  markPrices: Record<MarketKey, PricePoint>
  createdAt: number
  updatedAt: number
}

export interface PaperAccount {
  id: string
  name: string
  mode: AccountMode
  currency: AccountCurrency
  startingBalance: number
  /** `live` accounts follow live data, `replay` accounts follow a replay cursor. */
  kind: 'live' | 'replay'
  /** Set for replay accounts; ties the account to one practice session. */
  replay?: ReplaySessionRef
  createdAt: number
  updatedAt: number
  state: EngineState
}

/** Identity of the replay session a practice account belongs to. */
export interface ReplaySessionRef {
  sessionId: string
  marketKey: MarketKey
  interval: string
  /** Cursor the session started at. */
  startedAt: number
  /** Highest candle close processed by the session. */
  cursor: number
  endedAt?: number
}

/** An archived replay practice session. */
export interface ReplayRecord {
  id: string
  accountId: string
  accountName: string
  marketKey: MarketKey
  instrumentDisplay: string
  interval: string
  startedAt: number
  endedAt: number
  cursor: number
  startingBalance: number
  endingEquity: number
  currency: AccountCurrency
  mode: AccountMode
  trades: number
  netPnl: number
  netPnlPct: number
  notes?: string
}

export const defaultTradingConfig: TradingConfig = {
  makerFeeBps: 2,
  takerFeeBps: 5,
  slippageBps: 5,
  maintenanceMarginRate: 0.005,
  defaultLeverage: 1,
  priceSource: 'last',
  slippageEnabled: true,
}

/** Anything below this is treated as dust and rounded away. */
export const dustEpsilon = 1e-9

/**
 * Version of the paper-trading execution and accounting rules.
 *
 * - `1` (implicit, no field): the original engine. Take-profit triggers were
 *   inverted, gapped protective exits could overdraw the wallet, liquidation
 *   was evaluated after take-profit, and limit/price-source provenance was
 *   loose. Results produced by it are marked legacy in the UI.
 * - `2`: role-aware protective triggers, isolated-margin loss cap with an
 *   explicit insurance ledger, liquidation precedence, limit-price-bounded
 *   fills, execution/display price separation and validated timestamps.
 */
export const simulationEngineVersion = 3

/** Version of a persisted state, with pre-versioning states treated as legacy. */
export function engineVersionOf(value: { engineVersion?: number } | undefined) {
  const version = value?.engineVersion
  return typeof version === 'number' && Number.isFinite(version) ? version : 1
}

/** True when a persisted result predates the current correctness fixes. */
export function isLegacySimulation(value: { engineVersion?: number } | undefined) {
  return engineVersionOf(value) < simulationEngineVersion
}

export function emptyState(
  accountId: string,
  mode: AccountMode,
  currency: AccountCurrency,
  startingBalance: number,
  config: TradingConfig = defaultTradingConfig,
): EngineState {
  const now = Date.now()
  return {
    accountId,
    engineVersion: simulationEngineVersion,
    mode,
    currency,
    startingBalance,
    config: { ...config },
    balance: startingBalance,
    realizedPnl: 0,
    feesPaid: 0,
    fundingPaid: 0,
    paidFundingEntries: 0,
    insuranceAbsorbed: 0,
    positions: [],
    orders: [],
    fills: [],
    funding: [],
    equity: [],
    clock: 0,
    sequence: 0,
    instruments: {},
    lastPrices: {},
    markPrices: {},
    createdAt: now,
    updatedAt: now,
  }
}

export function isAccountCurrency(value: unknown): value is AccountCurrency {
  return typeof value === 'string' && (accountCurrencies as string[]).includes(value)
}

export function isAccountMode(value: unknown): value is AccountMode {
  return value === 'spot' || value === 'perp'
}

/** True when a quote currency can settle into the account currency at 1:1. */
export function settlesInto(quote: string, currency: AccountCurrency) {
  if (quote === currency) return true
  return usdFamily.includes(quote) && usdFamily.includes(currency)
}
