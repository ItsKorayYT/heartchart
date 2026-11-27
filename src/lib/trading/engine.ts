/**
 * Paper trading simulation engine.
 *
 * Pure, deterministic accounting for a single simulated account. The engine has
 * no network access and no exchange-specific behaviour: it consumes normalised
 * `PriceBar`s (completed candles) or single price points, which is why the same
 * code can drive live paper trading, historical replay and backtesting.
 *
 * Invariants:
 *  - `state.balance` is the wallet balance. Margin is *reserved* against it, not
 *    moved out of it, so `available = balance - positionMargin - orderMargin`.
 *  - Spot accounts keep cash in `balance` and holdings in `positions`; equity is
 *    `balance + holdingsValue`.
 *  - Perp accounts mark positions to market; equity is `balance + unrealizedPnl`.
 *  - Every fee and funding payment is booked exactly once, in `applyFill`,
 *    `liquidate` or `applyFunding`.
 *
 * See `docs/paper-trading.md` for the documented execution rules.
 */
import { durationMs, type Interval } from '../market'
import type { MarketKey } from '../exchanges/types'
import {
  dustEpsilon,
  emptyState,
  settlesInto,
  type AccountCurrency,
  type AccountMode,
  type AccountSnapshot,
  type EngineState,
  type FeeRole,
  type Fill,
  type FundingEntry,
  type FundingPoint,
  type InstrumentSnapshot,
  type Order,
  type OrderRole,
  type OrderSide,
  type OrderType,
  type PaperAccount,
  type Position,
  type PositionSide,
  type PositionView,
  type PriceBar,
  type PricePoint,
  type PriceSource,
  type TimeInForce,
  type TradingConfig,
} from './types'

export type { FundingPoint }

/**
 * Minimum simulated-time gap between equity samples for tick-driven accounts.
 * Candle-driven replay and backtests sample every bar so drawdowns stay exact.
 */
const liveEquitySampleMs = 60_000

// ---------------------------------------------------------------------------
// Rounding helpers
// ---------------------------------------------------------------------------

/** Decimal places implied by a step size, capped at 12. */
export function stepDecimals(step: number) {
  if (!Number.isFinite(step) || step <= 0) return 0
  const text = step.toFixed(12).replace(/0+$/, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : Math.min(12, text.length - dot - 1)
}

export function roundToStep(value: number, step: number) {
  if (!Number.isFinite(value)) return Number.NaN
  if (!Number.isFinite(step) || step <= 0) return value
  const rounded = Math.round(value / step) * step
  return Number(rounded.toFixed(stepDecimals(step)))
}

export function floorToStep(value: number, step: number) {
  if (!Number.isFinite(value)) return Number.NaN
  if (!Number.isFinite(step) || step <= 0) return value
  const rounded = Math.floor(value / step) * step
  return Number(rounded.toFixed(stepDecimals(step)))
}

export function ceilToStep(value: number, step: number) {
  if (!Number.isFinite(value)) return Number.NaN
  if (!Number.isFinite(step) || step <= 0) return value
  const rounded = Math.ceil(value / step) * step
  return Number(rounded.toFixed(stepDecimals(step)))
}

export function roundQty(instrument: InstrumentSnapshot, qty: number) {
  return floorToStep(qty, instrument.stepSize)
}

export function roundPrice(instrument: InstrumentSnapshot, value: number) {
  return roundToStep(value, instrument.tickSize)
}

// ---------------------------------------------------------------------------
// Margin, fee and liquidation formulas (documented in docs/paper-trading.md)
// ---------------------------------------------------------------------------

/** Isolated initial margin for `notional` at `leverage`. */
export function initialMarginFor(notional: number, leverage: number) {
  const l = Number.isFinite(leverage) && leverage >= 1 ? leverage : 1
  return notional / l
}

/**
 * Isolated liquidation price.
 *
 * Equity of an isolated position is `margin + qty * (mark - entry)` for longs,
 * and the position is liquidated once equity falls to the maintenance
 * requirement `qty * mark * mmr`:
 *
 *   long:  (qty*entry - margin) / (qty * (1 - mmr))
 *   short: (qty*entry + margin) / (qty * (1 + mmr))
 */
export function liquidationPriceFor(
  side: PositionSide,
  qty: number,
  entry: number,
  margin: number,
  maintenanceMarginRate: number,
) {
  if (!(qty > 0) || !(entry > 0)) return 0
  const mmr = Math.max(0, Math.min(0.9, maintenanceMarginRate))
  return side === 'long'
    ? Math.max(0, (qty * entry - margin) / (qty * (1 - mmr)))
    : (qty * entry + margin) / (qty * (1 + mmr))
}

/** Fee charged on a notional amount, in account currency. */
export function feeFor(notional: number, bps: number) {
  if (!Number.isFinite(notional) || !Number.isFinite(bps)) return 0
  return (notional * bps) / 10000
}

/**
 * Applies an adverse slippage assumption. Buys fill higher, sells fill lower.
 * Only market-type fills may slip; limit fills are protected by their limit.
 */
export function applySlippage(
  price: number,
  bps: number,
  side: OrderSide,
  enabled = true,
) {
  if (!enabled || !Number.isFinite(bps) || bps === 0) return price
  const factor = bps / 10000
  return side === 'buy' ? price * (1 + factor) : price * (1 - factor)
}

/** Signed position direction: +1 for long, -1 for short. */
export const sideSign = (side: PositionSide) => (side === 'long' ? 1 : -1)

const orderSideSign = (side: OrderSide) => (side === 'buy' ? 1 : -1)

/** Bars between funding timestamps for a timeframe. */
export function fundingBarCount(interval: Interval, fundingIntervalHours = 8) {
  const hours = fundingIntervalHours > 0 ? fundingIntervalHours : 8
  return Math.max(1, Math.round((hours * 3600000) / durationMs(interval)))
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export interface PlaceRequest {
  instrument: InstrumentSnapshot
  side: OrderSide
  type: OrderType
  role?: OrderRole
  qty: number
  limitPrice?: number
  triggerPrice?: number
  reduceOnly?: boolean
  postOnly?: boolean
  leverage?: number
  timeInForce?: TimeInForce
  parentPositionId?: string
  /**
   * Policy for the opening portion of a fill that reverses an existing
   * position. `clamp` (default) fills the affordable part and cancels the
   * remainder; `reject` refuses the whole reversal without closing the
   * position. Used by `reversePosition` so an explicit reverse is atomic.
   */
  openingPolicy?: OpeningPolicy
  /** Simulation time for the order; defaults to the engine clock. */
  now?: number
}

export type OpeningPolicy = 'clamp' | 'reject'

export interface ModifyRequest {
  limitPrice?: number
  triggerPrice?: number
  qty?: number
  reduceOnly?: boolean
}

/** Result of placing an order; rejected orders carry a human-readable reason. */
export interface OrderResult {
  order: Order
  ok: boolean
  error?: string
}

/** Pre-trade estimate shown by the order ticket and the chart overlay. */
export interface OrderEstimate {
  /** Reference price the estimate used. */
  price: number
  priceSource: PriceSource
  /** Price after the configured slippage assumption. */
  effectivePrice: number
  notional: number
  /** Fee role this fill would pay. */
  feeRole: FeeRole
  fee: number
  /** Margin or cash the position would reserve. */
  margin: number
  /** Largest quantity the account could open at this price. */
  maxQty: number
  /** Liquidation price if the order opened an isolated position now. */
  liquidationPrice?: number
  error?: string
}

/** Contract types a spot account can hold (delivered assets). */
export const spotMarketTypes = ['spot', 'stock', 'etf', 'index', 'forex', 'commodity'] as const

/**
 * True when an account mode can simulate this market type.
 *
 * A spot account holds delivered assets, so it trades spot and cash markets
 * long-only. A perpetual account only simulates leveraged derivatives; letting
 * it trade a cash FX reference would invent margin behaviour the market does not
 * have.
 */
export function modeAllowsMarket(mode: AccountMode, type: InstrumentSnapshot['type']) {
  const cash = (spotMarketTypes as readonly string[]).includes(type)
  return mode === 'spot' ? cash : !cash
}

/** Account mode that can simulate a market type. */
export function modeForMarketType(type: InstrumentSnapshot['type']): AccountMode {
  return (spotMarketTypes as readonly string[]).includes(type) ? 'spot' : 'perp'
}

const inactive = (order: Order) =>
  order.status === 'filled' || order.status === 'cancelled' || order.status === 'rejected'

export class PaperEngine {
  state: EngineState
  /** Order whose fill is currently being applied (never cancelled mid-fill). */
  private filling?: Order

  constructor(state: EngineState) {
    this.state = state
  }

  static create(
    accountId: string,
    mode: AccountMode,
    currency: AccountCurrency,
    startingBalance: number,
    config?: TradingConfig,
  ) {
    return new PaperEngine(emptyState(accountId, mode, currency, startingBalance, config))
  }

  static fromAccount(account: PaperAccount) {
    return new PaperEngine(account.state)
  }

  get mode() {
    return this.state.mode
  }

  get currency() {
    return this.state.currency
  }

  get configuration() {
    return this.state.config
  }

  // -- ids -----------------------------------------------------------------

  private nextId(prefix: string) {
    this.state.sequence += 1
    return `${prefix}-${String(this.state.sequence).padStart(5, '0')}`
  }

  private touch(time = this.state.clock) {
    if (Number.isFinite(time)) this.state.updatedAt = Math.max(this.state.updatedAt, time)
  }

  /**
   * Simulation time for an action. Once the clock has been set by a replay or
   * backtest, wall-clock time is never mixed in, which keeps results
   * bit-for-bit reproducible. A non-finite explicit time is refused rather
   * than allowed to poison persisted timestamps.
   */
  private now(explicit?: number) {
    const value = explicit ?? (this.state.clock > 0 ? this.state.clock : Date.now())
    return Number.isFinite(value) && value > 0 ? value : Number.NaN
  }

  /** Finite action time, falling back to the simulation clock. */
  private safeTime(explicit?: number) {
    const value = this.now(explicit)
    if (Number.isFinite(value)) return value
    return Number.isFinite(this.state.clock) && this.state.clock > 0 ? this.state.clock : Date.now()
  }

  // -- prices --------------------------------------------------------------

  observePrice(instrument: InstrumentSnapshot, point: PricePoint) {
    if (!Number.isFinite(point.price) || point.price <= 0) return
    const time = this.observationTime(point)
    if (time === undefined) return
    const observation = { ...point, time }
    const previous = this.state.lastPrices[instrument.key]
    if (previous && previous.time > time) return
    this.state.lastPrices[instrument.key] = observation
  }

  observeMark(instrument: InstrumentSnapshot, point: PricePoint) {
    if (!Number.isFinite(point.price) || point.price <= 0) return
    const time = this.observationTime(point)
    if (time === undefined) return
    const observation = { ...point, time }
    const previous = this.state.markPrices[instrument.key]
    if (previous && previous.time > time) return
    this.state.markPrices[instrument.key] = observation
  }

  /**
   * Falls back to the simulation clock when a provider observation carries a
   * malformed timestamp. Never stores `NaN`, which would serialise as `null` and
   * silence the monotonic guard.
   */
  private observationTime(point: PricePoint): number | undefined {
    if (Number.isFinite(point.time)) return point.time
    if (Number.isFinite(this.state.clock) && this.state.clock > 0) return this.state.clock
    const now = Date.now()
    return Number.isFinite(now) ? now : undefined
  }

  /**
   * Price an order may execute against: the last traded price, falling back to
   * the mark only when a provider reports no trade price at all.
   *
   * Execution deliberately ignores `config.priceSource`; that preference is a
   * display choice and must never move a fill.
   */
  executionQuote(market: MarketKey): PricePoint | undefined {
    const last = this.state.lastPrices[market]
    const mark = this.state.markPrices[market]
    return last ?? mark
  }

  /** Price the account prefers for valuation and chart labels (display only). */
  displayQuote(market: MarketKey): PricePoint | undefined {
    const last = this.state.lastPrices[market]
    const mark = this.state.markPrices[market]
    return this.state.config.priceSource === 'last' ? last ?? mark : mark ?? last
  }

  /** Mark price used for margin, liquidation and unrealised PnL. */
  markFor(market: MarketKey): PricePoint | undefined {
    return this.state.markPrices[market] ?? this.state.lastPrices[market]
  }

  private settleable(instrument: InstrumentSnapshot) {
    return settlesInto(instrument.quote, this.state.currency)
  }

  // -- positions -----------------------------------------------------------

  positionFor(market: MarketKey) {
    return this.state.positions.find((p) => p.instrument.key === market)
  }

  openOrders() {
    return this.state.orders.filter((order) => !inactive(order))
  }

  positionMargin() {
    return this.state.positions.reduce(
      (total, p) => total + (this.state.mode === 'perp' ? p.initialMargin : 0),
      0,
    )
  }

  orderMargin() {
    return this.openOrders().reduce((total, order) => total + this.reservedFor(order), 0)
  }

  /** Wallet balance minus margin reserved by positions and resting orders. */
  availableBalance() {
    return this.state.balance - this.positionMargin() - this.orderMargin()
  }

  /** Base quantity already committed to resting sell orders for a market. */
  reservedBase(market: MarketKey, excludeOrderId?: string) {
    return this.openOrders()
      .filter(
        (order) =>
          order.instrument.key === market &&
          order.side === 'sell' &&
          order.id !== excludeOrderId,
      )
      .reduce((total, order) => total + (order.qty - order.filledQty), 0)
  }

  /** Margin or cash a resting order holds, in account currency. */
  reservedFor(order: Order) {
    if (inactive(order)) return 0
    if (order.reduceOnly) return 0
    if (this.state.mode === 'spot' && order.side === 'sell') return 0
    const reference =
      order.type === 'limit'
        ? order.limitPrice
        : order.type === 'stop-limit'
          ? order.limitPrice ?? order.triggerPrice
          : order.triggerPrice
    const price = reference ?? this.executionQuote(order.instrument.key)?.price
    if (price === undefined || !(price > 0)) return 0
    const notional = (order.qty - order.filledQty) * price
    if (this.state.mode === 'spot') return notional + feeFor(notional, this.state.config.takerFeeBps)
    return initialMarginFor(notional, order.leverage)
  }

  /** Free balance with this order's own reservation excluded. */
  private availableExcluding(order: Order) {
    const tracked = this.state.orders.some((o) => o.id === order.id && !inactive(o))
    const own = tracked ? this.reservedFor(order) : 0
    return this.state.balance - this.positionMargin() - (this.orderMargin() - own)
  }

  // -- placing orders ------------------------------------------------------

  place(request: PlaceRequest): OrderResult {
    const instrument = request.instrument
    const time = this.now(request.now)
    if (!Number.isFinite(time))
      return this.fail(
        request,
        'A finite simulation time is required for this order.',
        this.safeTime(request.now),
      )
    if (!modeAllowsMarket(this.state.mode, instrument.type)) {
      return this.fail(
        request,
        this.state.mode === 'spot'
          ? `This is a spot paper account. Switch to a perpetual account to trade ${instrument.type} markets.`
          : `This is a perpetual paper account. Switch to a spot account to trade ${instrument.type} markets.`,
        time,
      )
    }
    if (!this.settleable(instrument)) {
      return this.fail(
        request,
        `Cannot simulate settlement of ${instrument.quote} into ${this.state.currency} without an invented exchange rate.`,
        time,
      )
    }
    const qty = roundQty(instrument, request.qty)
    if (!Number.isFinite(qty) || qty <= 0) {
      return this.fail(request, 'Quantity must be greater than zero.', time)
    }
    const leverage = this.normaliseLeverage(request.leverage ?? this.state.config.defaultLeverage, instrument)
    if (leverage === undefined) {
      return this.fail(request, 'Leverage must be between 1 and the instrument maximum.', time)
    }
    const type = request.type
    const limitPrice =
      request.limitPrice === undefined ? undefined : roundPrice(instrument, request.limitPrice)
    const triggerPrice =
      request.triggerPrice === undefined ? undefined : roundPrice(instrument, request.triggerPrice)
    if ((type === 'limit' || type === 'stop-limit') && !(limitPrice! > 0)) {
      return this.fail(request, 'A limit price is required for limit orders.', time)
    }
    if ((type === 'stop-market' || type === 'stop-limit') && !(triggerPrice! > 0)) {
      return this.fail(request, 'A trigger price is required for stop orders.', time)
    }
    const reference = this.executionQuote(instrument.key)
    if (!reference) {
      return this.fail(request, `No simulated price is available for ${instrument.display} yet.`, time)
    }
    const role: OrderRole = request.role ?? 'entry'
    const position = this.positionFor(instrument.key)
    if (!request.reduceOnly && this.state.mode === 'spot' && request.side === 'sell') {
      const held = position?.qty ?? 0
      if (held <= 0) return this.fail(request, 'Spot accounts cannot open short positions.', time)
      const reserved = this.reservedBase(instrument.key)
      if (qty > held - reserved + dustEpsilon) {
        return this.fail(
          request,
          `Only ${this.trim(held - reserved)} ${instrument.base} is available to sell.`,
          time,
        )
      }
    }
    if (type === 'stop-market' || type === 'stop-limit') {
      // An entry stop sits on the adverse side of the market (a buy-stop above
      // the last price); a take-profit sits on the favourable side. A trigger on
      // the wrong side would fire instantly, so reject it instead.
      const wrongSide =
        role === 'take-profit'
          ? request.side === 'buy'
            ? triggerPrice! >= reference.price
            : triggerPrice! <= reference.price
          : request.side === 'buy'
            ? triggerPrice! <= reference.price
            : triggerPrice! >= reference.price
      if (wrongSide) {
        const label =
          role === 'take-profit' ? 'Take-profit' : role === 'stop-loss' ? 'Stop-loss' : 'Stop'
        const relation =
          role === 'take-profit'
            ? request.side === 'buy'
              ? 'below'
              : 'above'
            : request.side === 'buy'
              ? 'above'
              : 'below'
        return this.fail(
          request,
          `${label} trigger must be ${relation} the last price (${this.trim(reference.price)}).`,
          time,
        )
      }
    }

    const order: Order = {
      id: this.nextId('ord'),
      accountId: this.state.accountId,
      instrument,
      side: request.side,
      type,
      role,
      qty,
      limitPrice: type === 'stop-market' ? undefined : limitPrice,
      triggerPrice: type === 'market' || type === 'limit' ? undefined : triggerPrice,
      reduceOnly: request.reduceOnly === true,
      postOnly: request.postOnly === true,
      leverage,
      timeInForce: request.timeInForce ?? 'GTC',
      status: 'open',
      filledQty: 0,
      avgFillPrice: 0,
      fees: 0,
      realizedPnl: 0,
      parentPositionId: request.parentPositionId,
      createdAt: time,
      updatedAt: time,
    }
    this.state.instruments[instrument.key] = instrument

    if (type === 'market') {
      return this.execute(
        order,
        reference.price,
        reference.price,
        'taker',
        time,
        reference.source,
        request.openingPolicy,
      )
    }
    if (type === 'limit') {
      const marketable =
        request.side === 'buy' ? limitPrice! >= reference.price : limitPrice! <= reference.price
      if (marketable) {
        if (order.postOnly) {
          order.status = 'cancelled'
          order.reason = 'Post-only order would take liquidity and was cancelled.'
          order.closedAt = time
          this.state.orders.push(order)
          this.touch(time)
          return { order, ok: false, error: order.reason }
        }
        const price = request.side === 'buy'
          ? Math.min(limitPrice!, reference.price)
          : Math.max(limitPrice!, reference.price)
        return this.execute(
          order,
          price,
          price,
          'taker',
          time,
          reference.source,
          request.openingPolicy,
        )
      }
    }

    // A resting order reserves margin at the price it will trigger or rest at,
    // so validate against that same price. Validating at the last price would
    // accept an order whose own reservation then leaves a negative balance.
    const reservationPrice =
      type === 'limit' || type === 'stop-limit'
        ? limitPrice ?? triggerPrice
        : type === 'stop-market'
          ? triggerPrice
          : undefined
    const rejection = this.validateReservation(order, reservationPrice ?? reference.price)
    if (rejection) {
      order.status = 'rejected'
      order.reason = rejection
      order.closedAt = time
      this.state.orders.push(order)
      this.touch(time)
      return { order, ok: false, error: rejection }
    }
    if (order.timeInForce === 'IOC') {
      order.status = 'cancelled'
      order.reason = 'Immediate-or-cancel order did not fill immediately.'
      order.closedAt = time
      this.state.orders.push(order)
      this.touch(time)
      return { order, ok: false, error: order.reason }
    }
    this.state.orders.push(order)
    this.touch(time)
    return { order, ok: true }
  }

  private fail(request: PlaceRequest, reason: string, time: number): OrderResult {
    const order: Order = {
      id: this.nextId('ord'),
      accountId: this.state.accountId,
      instrument: request.instrument,
      side: request.side,
      type: request.type,
      role: request.role ?? 'entry',
      qty: request.qty,
      limitPrice: request.limitPrice,
      triggerPrice: request.triggerPrice,
      reduceOnly: request.reduceOnly === true,
      leverage: request.leverage ?? this.state.config.defaultLeverage,
      timeInForce: request.timeInForce ?? 'GTC',
      status: 'rejected',
      reason,
      filledQty: 0,
      avgFillPrice: 0,
      fees: 0,
      realizedPnl: 0,
      parentPositionId: request.parentPositionId,
      createdAt: time,
      updatedAt: time,
      closedAt: time,
    }
    this.state.orders.push(order)
    this.touch(time)
    return { order, ok: false, error: reason }
  }

  private normaliseLeverage(value: number, instrument: InstrumentSnapshot) {
    if (this.state.mode === 'spot') return 1
    const max = instrument.maxLeverage && instrument.maxLeverage > 0 ? instrument.maxLeverage : 100
    if (!Number.isFinite(value) || value < 1) return undefined
    return Math.min(max, Math.max(1, value))
  }

  private trim(value: number) {
    return Number.isFinite(value) ? Number(value.toFixed(8)).toString() : '0'
  }

  private validateReservation(order: Order, price: number) {
    const notional = order.qty * price
    if (this.state.mode === 'spot') {
      if (order.side === 'buy') {
        const cost = notional + feeFor(notional, this.state.config.takerFeeBps)
        if (cost > this.availableBalance() + dustEpsilon)
          return 'Insufficient available balance for this order.'
      }
      return undefined
    }
    if (order.reduceOnly) return undefined
    const margin = initialMarginFor(notional, order.leverage)
    // The entry fee leaves the wallet immediately, so it has to fit as well;
    // otherwise a fill could reserve all the margin and leave a negative free
    // balance behind it.
    const fee = feeFor(notional, this.state.config.takerFeeBps)
    if (margin + fee > this.availableBalance() + dustEpsilon)
      return 'Insufficient available margin for this order.'
    return undefined
  }

  // -- cancel / modify -----------------------------------------------------

  cancel(orderId: string, reason = 'Cancelled by user.', time = this.now()): Order | undefined {
    const order = this.state.orders.find((o) => o.id === orderId)
    if (!order || inactive(order)) return undefined
    const at = this.safeTime(time)
    order.status = 'cancelled'
    order.reason = reason
    order.closedAt = at
    order.updatedAt = at
    this.touch(at)
    return order
  }

  cancelAll(marketKey?: MarketKey, reason = 'Cancelled by user.', time = this.now()) {
    const cancelled: Order[] = []
    for (const order of [...this.openOrders()])
      if (!marketKey || order.instrument.key === marketKey) {
        const done = this.cancel(order.id, reason, time)
        if (done) cancelled.push(done)
      }
    return cancelled
  }

  modify(orderId: string, patch: ModifyRequest, time = this.now()): OrderResult | undefined {
    const order = this.state.orders.find((o) => o.id === orderId)
    if (!order) return undefined
    if (inactive(order)) return { order, ok: false, error: 'Order is no longer active.' }
    const at = this.safeTime(time)
    const instrument = order.instrument
    const next: Order = { ...order }
    if (patch.qty !== undefined) {
      const qty = roundQty(instrument, patch.qty)
      if (!(qty > 0)) return { order, ok: false, error: 'Quantity must be greater than zero.' }
      if (qty < order.filledQty) return { order, ok: false, error: 'Quantity is below the filled quantity.' }
      next.qty = qty
    }
    if (patch.limitPrice !== undefined) {
      if (order.type !== 'limit' && order.type !== 'stop-limit')
        return { order, ok: false, error: 'This order type has no limit price.' }
      const price = roundPrice(instrument, patch.limitPrice)
      if (!(price > 0)) return { order, ok: false, error: 'Limit price must be greater than zero.' }
      next.limitPrice = price
    }
    if (patch.triggerPrice !== undefined) {
      if (order.type !== 'stop-market' && order.type !== 'stop-limit')
        return { order, ok: false, error: 'This order type has no trigger price.' }
      const price = roundPrice(instrument, patch.triggerPrice)
      if (!(price > 0)) return { order, ok: false, error: 'Trigger price must be greater than zero.' }
      next.triggerPrice = price
      next.triggeredAt = undefined
    }
    if (patch.reduceOnly !== undefined) next.reduceOnly = patch.reduceOnly
    next.updatedAt = at
    const needed = this.reservedFor(next)
    if (needed > this.availableExcluding(order) + dustEpsilon)
      return { order, ok: false, error: 'Not enough available balance for the modified order.' }
    const index = this.state.orders.findIndex((o) => o.id === order.id)
    this.state.orders[index] = next
    this.touch(at)
    return { order: next, ok: true }
  }

  // -- execution -----------------------------------------------------------

  /**
   * Keeps a fill inside the price the order actually offered.
   *
   * A buy limit can never pay more than its limit and a sell limit can never
   * receive less, whatever the reference price or slippage assumption says.
   */
  private boundToOrderPrice(order: Order, price: number) {
    const limit = order.limitPrice
    if (limit === undefined || !(limit > 0)) return price
    if (order.type !== 'limit' && order.type !== 'stop-limit') return price
    return order.side === 'buy' ? Math.min(price, limit) : Math.max(price, limit)
  }

  private execute(
    order: Order,
    referencePrice: number,
    fillPrice: number,
    feeRole: FeeRole,
    time: number,
    priceSource: PriceSource,
    openingPolicy: OpeningPolicy = 'clamp',
  ): OrderResult {
    if (inactive(order)) return { order, ok: false, error: 'Order is not active.' }
    const instrument = order.instrument
    let qty = roundQty(instrument, order.qty - order.filledQty)
    if (!(qty > 0)) {
      order.status = 'cancelled'
      order.reason = 'Nothing left to fill.'
      order.closedAt = time
      return { order, ok: false, error: order.reason }
    }
    const position = this.positionFor(instrument.key)
    const opposing = !!position && sideSign(position.side) === -orderSideSign(order.side)
    // A protective order protects an existing position. It may never open or
    // increase exposure, even when the bracket was placed while flat.
    if (order.role !== 'entry') {
      if (!opposing || !(position!.qty > dustEpsilon))
        return this.cancelOrder(order, 'No open position for this protective order.', time)
      if (order.parentPositionId && order.parentPositionId !== position!.id)
        return this.cancelOrder(order, 'Protective order belonged to a different position.', time)
      qty = Math.min(qty, position!.qty)
    }
    if (order.reduceOnly) {
      if (!opposing || !(position!.qty > dustEpsilon))
        return this.cancelOrder(order, 'Reduce-only order had no position to reduce.', time)
      const clamped = Math.min(qty, position!.qty)
      // A reduce-only order can never fill more than the position. Reconcile the
      // request too, so a spent order becomes terminal instead of firing again
      // against a later, unrelated position.
      if (clamped < qty - dustEpsilon) {
        order.qty = roundQty(instrument, order.filledQty + clamped)
        order.reason = 'Reduce-only quantity clipped to the open position.'
      }
      qty = clamped
    }
    if (this.state.mode === 'spot' && order.side === 'sell') {
      const held = position?.qty ?? 0
      if (!(held > 0))
        return this.cancelOrder(order, 'Spot accounts cannot open short positions.', time)
      // Base units already reserved by other resting sells cannot be delivered
      // by a discretionary close; otherwise a resting order would later fire
      // against a re-entry and silently reduce the new holding.
      const reserved = this.reservedBase(instrument.key, order.id)
      const available = Math.max(0, held - reserved)
      if (!(available > dustEpsilon))
        return this.cancelOrder(
          order,
          `Only ${this.trim(available)} ${instrument.base} is available to sell; ${this.trim(reserved)} is reserved by resting orders.`,
          time,
        )
      const requested = roundQty(instrument, order.qty - order.filledQty)
      if (available < requested - dustEpsilon) {
        // Reconcile the spent order so a clipped spot sell becomes terminal
        // instead of staying open and firing again later.
        order.qty = roundQty(instrument, order.filledQty + available)
        order.reason = 'Spot sell clipped to the unreserved holding.'
      }
      qty = Math.min(qty, available)
    }

    const closing = !!opposing
    // Slippage belongs to market-type execution only. A limit order (resting or
    // crossing on placement) and a protected take-profit never fill worse than
    // their own price, so they are never slipped.
    const marketLike =
      order.type === 'market' ||
      (order.type === 'stop-market' && order.role !== 'take-profit')
    const slipped =
      marketLike && this.state.config.slippageEnabled
        ? applySlippage(fillPrice, this.state.config.slippageBps, order.side, true)
        : fillPrice
    const finalPrice = this.boundToOrderPrice(order, roundPrice(instrument, slipped))
    if (!(finalPrice > 0)) {
      order.status = 'rejected'
      order.reason = 'Slippage assumption produced an invalid price.'
      order.closedAt = time
      this.state.orders.push(order)
      this.touch(time)
      return { order, ok: false, error: order.reason }
    }

    const closingQty = closing ? Math.min(qty, position!.qty) : 0
    const openingQty = roundQty(instrument, qty - closingQty)
    // A single fill that both closes and opens settles as two validated legs.
    // The opening portion may never be funded by margin the account does not
    // hold; it is clamped (or the whole reversal refused) before any state
    // changes.
    if (closingQty > dustEpsilon && openingQty > dustEpsilon)
      return this.executeReversal(
        order,
        position!,
        closingQty,
        openingQty,
        finalPrice,
        feeRole,
        time,
        priceSource,
        referencePrice,
        openingPolicy,
      )

    const leg = this.applyExecutionLeg(
      order,
      qty,
      finalPrice,
      feeRole,
      time,
      priceSource,
      referencePrice,
      closingQty > dustEpsilon,
    )
    if (!leg.ok) return { order, ok: false, error: leg.error }
    return this.finishOrder(order, time)
  }

  /**
   * Applies one fill leg: cash, position and order aggregation.
   *
   * A closing leg needs no margin. An opening leg is validated against the free
   * balance exactly as it will be reserved, so the caller can settle a closing
   * leg first and validate the reopening against the post-close balance.
   */
  private applyExecutionLeg(
    order: Order,
    qty: number,
    finalPrice: number,
    feeRole: FeeRole,
    time: number,
    priceSource: PriceSource,
    referencePrice: number,
    closing: boolean,
  ): { ok: boolean; error?: string } {
    const instrument = order.instrument
    const notional = qty * finalPrice
    const feeBps = feeRole === 'maker' ? this.state.config.makerFeeBps : this.state.config.takerFeeBps
    const fee = feeFor(notional, feeBps)

    // Keep the accounting honest: a fill may never overdraw the free balance.
    // `availableExcluding` already adds this order's own reservation back.
    if (!closing) {
      const available = this.availableExcluding(order)
      if (this.state.mode === 'spot') {
        if (order.side === 'buy' && notional + fee > available + dustEpsilon) {
          const error = 'Insufficient available balance for this fill.'
          this.rejectFill(order, error, time)
          return { ok: false, error }
        }
      } else if (initialMarginFor(notional, order.leverage) + fee > available + dustEpsilon) {
        const error = 'Insufficient available margin for this fill.'
        this.rejectFill(order, error, time)
        return { ok: false, error }
      }
    }

    const fill: Fill = {
      id: this.nextId('fill'),
      accountId: this.state.accountId,
      orderId: order.id,
      marketKey: instrument.key,
      time,
      side: order.side,
      price: finalPrice,
      qty,
      notional,
      fee,
      feeRole,
      slippageBps: referencePrice > 0 ? Math.abs((finalPrice / referencePrice - 1) * 10000) : 0,
      referencePrice,
      priceSource,
      realizedPnl: 0,
      kind: 'entry',
    }
    this.filling = order
    try {
      fill.realizedPnl = this.applyFill(fill, order)
    } finally {
      this.filling = undefined
    }
    this.state.fills.push(fill)

    order.filledQty = roundQty(instrument, order.filledQty + qty)
    order.avgFillPrice = order.filledQty > 0
      ? (order.avgFillPrice * (order.filledQty - fill.qty) + finalPrice * fill.qty) / order.filledQty
      : finalPrice
    order.fees += fee
    order.realizedPnl += fill.realizedPnl
    order.updatedAt = time
    return { ok: true }
  }

  /**
   * Settles a reversing fill as a closing leg followed by an opening leg.
   *
   * The opening portion is valued after the close releases its isolated
   * collateral and books realised PnL and the closing fee. If it cannot be
   * margined the fill is either clamped to the affordable quantity (`clamp`) or
   * refused before anything changes (`reject`). A reversal therefore never
   * leaves unbacked exposure or a partially updated position.
   */
  private executeReversal(
    order: Order,
    position: Position,
    closingQty: number,
    openingQty: number,
    price: number,
    feeRole: FeeRole,
    time: number,
    priceSource: PriceSource,
    referencePrice: number,
    openingPolicy: OpeningPolicy,
  ): OrderResult {
    const instrument = order.instrument
    const feeBps = feeRole === 'maker' ? this.state.config.makerFeeBps : this.state.config.takerFeeBps
    const closingFee = feeFor(closingQty * price, feeBps)
    const gross = (price - position.entryPrice) * closingQty * sideSign(position.side)
    const releasedMargin = position.initialMargin * Math.min(1, closingQty / position.qty)
    const projectedWallet = this.state.balance + Math.max(gross - closingFee, -releasedMargin)
    const projectedPositionMargin = this.positionMargin() - releasedMargin
    const own = this.state.orders.some((entry) => entry.id === order.id && !inactive(entry))
      ? this.reservedFor(order)
      : 0
    const projectedAvailable =
      projectedWallet - projectedPositionMargin - (this.orderMargin() - own)
    const perUnit = price * (1 / order.leverage + feeBps / 10000)
    const affordable =
      perUnit > 0 ? roundQty(instrument, Math.max(0, projectedAvailable) / perUnit) : 0
    const openQty = Math.min(openingQty, affordable)
    if (openQty < openingQty - dustEpsilon && openingPolicy === 'reject')
      return this.rejectFill(
        order,
        'Insufficient available margin to reopen this position after the close.',
        time,
      )

    const closed = this.applyExecutionLeg(
      order,
      closingQty,
      price,
      feeRole,
      time,
      priceSource,
      referencePrice,
      true,
    )
    if (!closed.ok) return { order, ok: false, error: closed.error }
    if (openQty > dustEpsilon) {
      const opened = this.applyExecutionLeg(
        order,
        openQty,
        price,
        feeRole,
        time,
        priceSource,
        referencePrice,
        false,
      )
      if (!opened.ok) {
        // Pre-flight and leg validation use identical arithmetic. If they ever
        // disagree, report the partial state rather than hiding it.
        this.cancelOrder(order, opened.error ?? 'Reversal opening leg was rejected.', time)
        return { order, ok: false, error: opened.error }
      }
    }
    const remainder = roundQty(instrument, order.qty - order.filledQty)
    if (remainder > dustEpsilon) {
      order.status = 'cancelled'
      order.reason =
        openQty > dustEpsilon
          ? 'Reversal opening portion was clipped to the available margin.'
          : 'Reversal executed close-only: the opening portion was unaffordable.'
      order.closedAt = time
      order.updatedAt = time
      if (!this.state.orders.includes(order)) this.state.orders.push(order)
      this.touch(time)
      return { order, ok: true }
    }
    return this.finishOrder(order, time)
  }

  /** Terminal status for an order whose legs have all been applied. */
  private finishOrder(order: Order, time: number): OrderResult {
    if (order.status === 'open') {
      if (order.filledQty >= order.qty - dustEpsilon) {
        order.status = 'filled'
        order.closedAt = time
      } else if (order.timeInForce === 'IOC') {
        order.status = 'cancelled'
        order.reason = 'Immediate-or-cancel remainder cancelled.'
        order.closedAt = time
      }
    }
    if (!this.state.orders.includes(order)) this.state.orders.push(order)
    this.touch(time)
    return { order, ok: order.status !== 'rejected' }
  }

  /** Cancels an order with an explicit reason, recording it if necessary. */
  private cancelOrder(order: Order, reason: string, time: number): OrderResult {
    order.status = 'cancelled'
    order.reason = reason
    order.closedAt = time
    order.updatedAt = time
    if (!this.state.orders.includes(order)) this.state.orders.push(order)
    this.touch(time)
    return { order, ok: false, error: reason }
  }

  private rejectFill(order: Order, reason: string, time: number): OrderResult {
    order.status = 'rejected'
    order.reason = reason
    order.closedAt = time
    if (!this.state.orders.includes(order)) this.state.orders.push(order)
    this.touch(time)
    return { order, ok: false, error: reason }
  }

  /**
   * Applies one fill to the position book and the wallet.
   *
   * The only place cash moves. Returns realised PnL booked by this fill.
   *
   * Isolated margin invariant: a position can lose at most the collateral it
   * reserved. A closing fill whose loss (including its own fee) would exceed the
   * released margin is floored at that margin; the difference is absorbed by the
   * simulated insurance fund and recorded on the fill and the account, so the
   * wallet never pays for risk another position did not reserve.
   */
  private applyFill(fill: Fill, order: Order): number {
    const instrument = order.instrument
    const existing = this.positionFor(fill.marketKey)
    const existingSign = existing ? sideSign(existing.side) : 0
    const fillSign = orderSideSign(fill.side)
    let remaining = fill.qty
    let realized = 0
    let closedQty = 0
    let releasedMargin = 0

    if (existing && existingSign !== fillSign) {
      const closingQty = Math.min(remaining, existing.qty)
      const result = this.reducePosition(existing, closingQty, fill.price, fill.time, fill.kind)
      realized = result.gross
      closedQty = closingQty
      releasedMargin = result.releasedMargin
      remaining = roundQty(instrument, remaining - closingQty)
      if (fill.kind !== 'liquidation')
        fill.kind = closedQty > 0 && remaining > dustEpsilon ? 'reverse' : 'reduce'
      if (existing.qty <= dustEpsilon) this.removePosition(existing.id)
      else this.clipProtectiveOrders(fill.marketKey)
    }

    // Cash movements: spot trades move notional; perpetual trades only move fees
    // and realised PnL (margin is reserved against the wallet, never removed).
    if (this.state.mode === 'spot') {
      if (fill.side === 'buy') this.state.balance -= fill.notional
      else this.state.balance += fill.notional
      this.state.balance -= fill.fee
      this.state.feesPaid += fill.fee
      this.state.realizedPnl += realized
    } else if (closedQty > 0) {
      const charged = realized - fill.fee
      const floored = Math.max(charged, -releasedMargin)
      const absorbed = charged - floored
      this.state.balance += floored
      this.state.realizedPnl += realized
      this.state.feesPaid += fill.fee
      if (absorbed < -dustEpsilon) {
        fill.insuranceAbsorbed = -absorbed
        this.state.insuranceAbsorbed += -absorbed
      }
    } else {
      // Pure entry: only the fee leaves the wallet; margin stays reserved.
      this.state.balance -= fill.fee
      this.state.feesPaid += fill.fee
    }

    if (remaining > dustEpsilon) {
      const current = this.positionFor(fill.marketKey)
      if (current) this.increasePosition(current, remaining, fill.price, fill.time, order)
      else this.openPosition(instrument, fillSign > 0 ? 'long' : 'short', remaining, fill.price, fill.time, order)
    }
    return realized
  }

  private openPosition(
    instrument: InstrumentSnapshot,
    side: PositionSide,
    qty: number,
    price: number,
    time: number,
    order: Order,
  ) {
    const margin = this.state.mode === 'perp' ? initialMarginFor(qty * price, order.leverage) : 0
    const position: Position = {
      id: this.nextId('pos'),
      accountId: this.state.accountId,
      instrument,
      side,
      qty,
      entryPrice: price,
      leverage: this.state.mode === 'perp' ? order.leverage : 1,
      marginMode: 'isolated',
      initialMargin: margin,
      maintenanceMargin: 0,
      liquidationPrice: 0,
      realizedPnl: 0,
      fees: 0,
      funding: 0,
      openedAt: time,
      updatedAt: time,
    }
    this.refreshPosition(position, price)
    this.state.positions.push(position)
    if (!order.parentPositionId && order.role === 'entry') order.parentPositionId = position.id
    return position
  }

  private increasePosition(position: Position, qty: number, price: number, time: number, order: Order) {
    const addedMargin = this.state.mode === 'perp' ? initialMarginFor(qty * price, order.leverage) : 0
    const total = position.qty + qty
    position.entryPrice = (position.entryPrice * position.qty + price * qty) / total
    position.qty = roundQty(position.instrument, total)
    position.initialMargin += addedMargin
    position.updatedAt = time
    this.refreshPosition(position, price)
  }

  /** Reduces a position; returns gross PnL and the margin released. */
  private reducePosition(
    position: Position,
    qty: number,
    price: number,
    time: number,
    kind: Fill['kind'],
  ) {
    const sign = sideSign(position.side)
    const gross = (price - position.entryPrice) * qty * sign
    const closedFraction = Math.min(1, qty / position.qty)
    const releasedMargin = Math.max(0, position.initialMargin * closedFraction)
    position.realizedPnl += gross
    position.qty = roundQty(position.instrument, Math.max(0, position.qty - qty))
    position.initialMargin = Math.max(0, position.initialMargin - releasedMargin)
    position.updatedAt = time
    if (kind !== 'liquidation') this.refreshPosition(position, price)
    return { gross, releasedMargin }
  }

  private removePosition(id: string) {
    const position = this.state.positions.find((p) => p.id === id)
    if (!position) return
    const market = position.instrument.key
    this.state.positions = this.state.positions.filter((p) => p.id !== id)
    // One net position per market: every remaining protective order for it is
    // now meaningless and would otherwise be able to close a future position.
    for (const order of [...this.openOrders()])
      if (
        order !== this.filling &&
        order.instrument.key === market &&
        (order.reduceOnly || order.role !== 'entry')
      )
        this.cancel(order.id, 'Position closed.', this.state.clock)
  }

  /**
   * Resizes protective orders after a partial close.
   *
   * A bracket attached to a 2 BTC position must not keep trying to sell 2 BTC
   * once half of it has been closed; an order larger than the remainder would
   * otherwise open an unintended opposite position.
   */
  private clipProtectiveOrders(market: MarketKey) {
    const position = this.positionFor(market)
    const qty = position?.qty ?? 0
    const protective = (order: Order) =>
      order !== this.filling &&
      order.instrument.key === market &&
      (order.reduceOnly || order.role !== 'entry')
    if (!(qty > dustEpsilon)) {
      for (const order of [...this.openOrders()]) if (protective(order))
        this.cancel(order.id, 'Position closed.', this.state.clock)
      return
    }
    for (const order of this.openOrders()) {
      if (!protective(order)) continue
      const remaining = order.qty - order.filledQty
      if (remaining > qty + dustEpsilon) {
        order.qty = roundQty(order.instrument, qty + order.filledQty)
        order.updatedAt = this.state.clock
      }
    }
  }

  private refreshPosition(position: Position, reference: number) {
    if (this.state.mode !== 'perp') {
      position.maintenanceMargin = 0
      position.liquidationPrice = 0
      return
    }
    const price = this.markFor(position.instrument.key)?.price ?? reference
    position.maintenanceMargin = position.qty * price * this.state.config.maintenanceMarginRate
    position.liquidationPrice = liquidationPriceFor(
      position.side,
      position.qty,
      position.entryPrice,
      position.initialMargin,
      this.state.config.maintenanceMarginRate,
    )
  }

  // -- simulation clock ----------------------------------------------------

  /**
   * Advances the simulation by one completed candle.
   *
   * Every price available for execution comes from the supplied bar, so a replay
   * can never see the future. When only OHLC data exists the intrabar order is
   * unknowable, so a fixed conservative precedence is used (worst outcome first):
   *
   *   1. liquidation of positions that were already open
   *   2. entry stop / stop-limit triggers
   *   3. resting entry limit orders
   *   4. liquidation of positions opened by steps 2-3
   *   5. attached stop-loss orders
   *   6. attached take-profit orders
   *   7. liquidation sweep for any position a partial protective close left
   *   8. equity sample
   *
   * Steps 4 and 7 apply the documented liquidation-first precedence to a
   * position created inside this candle, so an ambiguous favourable exit can
   * never bypass bankruptcy. The order is fixed and deterministic: no tick
   * sequence is invented.
   *
   * A tick supplies one price for both high and low, so the same sequence is
   * unambiguous there.
   */
  advance(instrument: InstrumentSnapshot, bar: PriceBar) {
    if (!Number.isFinite(bar.timestamp) || bar.timestamp <= 0) return false
    if (!Number.isFinite(this.state.clock)) this.state.clock = 0
    if (bar.timestamp < this.state.clock) return false
    if (![bar.open, bar.high, bar.low, bar.close].every((v) => Number.isFinite(v) && v > 0)) return false
    const high = Math.max(bar.high, bar.open, bar.close)
    const low = Math.min(bar.low, bar.open, bar.close)
    const time = bar.timestamp
    this.state.clock = Math.max(this.state.clock, time)
    this.state.instruments[instrument.key] = instrument
    this.observePrice(instrument, { time, price: bar.close, source: 'last' })
    if (bar.mark) this.observeMark(instrument, { time, price: bar.mark.close, source: 'mark' })
    this.runPhases(instrument, bar, high, low, time)
    this.sampleEquity(time)
    this.touch(time)
    return true
  }

  /** Applies a single trade/price observation (live paper trading). */
  tick(instrument: InstrumentSnapshot, point: PricePoint) {
    if (!Number.isFinite(point.price) || point.price <= 0) return false
    // A malformed timestamp must never reach the clock: a NaN would disable the
    // monotonic guard and let stale or future bars in forever.
    if (!Number.isFinite(point.time) || point.time <= 0) return false
    if (!Number.isFinite(this.state.clock)) this.state.clock = 0
    if (point.time < this.state.clock) return false
    this.state.instruments[instrument.key] = instrument
    this.observePrice(instrument, point)
    if (point.source === 'mark' || point.source === 'mid') this.observeMark(instrument, point)
    this.state.clock = Math.max(this.state.clock, point.time)
    const bar: PriceBar = {
      timestamp: point.time,
      open: point.price,
      high: point.price,
      low: point.price,
      close: point.price,
    }
    this.runPhases(instrument, bar, point.price, point.price, point.time)
    // Live accounts are tick-driven, so their equity curve is sampled on a time
    // budget rather than once per observed trade.
    this.sampleEquity(point.time, liveEquitySampleMs)
    this.touch(point.time)
    return true
  }

  /**
   * True when an order's trigger condition has been reached.
   *
   * A take-profit sits on the favourable side of the market (a long target above
   * the entry, a short target below it) and a stop sits on the adverse side.
   * Applying one comparison to both is exactly the inversion this model fixes.
   */
  private triggerReached(order: Order, high: number, low: number) {
    const trigger = order.triggerPrice!
    if (order.role === 'take-profit')
      return order.side === 'buy' ? low <= trigger : high >= trigger
    return order.side === 'buy' ? high >= trigger : low <= trigger
  }

  private runPhases(
    instrument: InstrumentSnapshot,
    bar: PriceBar,
    high: number,
    low: number,
    time: number,
  ) {
    const orders = this.openOrders().filter((order) => order.instrument.key === instrument.key)
    this.liquidate(instrument, bar, high, low, time)
    for (const order of orders)
      if (order.role === 'entry' && (order.type === 'stop-market' || order.type === 'stop-limit'))
        this.advanceConditional(order, bar, high, low, time)
    for (const order of orders) if (order.role === 'entry' && order.type === 'limit')
      this.advanceLimit(order, bar, high, low, time)
    // A position created by this step's entry has only existed since phases 2-3,
    // so it must be tested against the same worst price before any protective
    // order can claim an ambiguous favourable exit.
    this.liquidate(instrument, bar, high, low, time)
    for (const order of orders) if (order.role === 'stop-loss')
      this.advanceProtective(order, bar, high, low, time)
    for (const order of orders) if (order.role === 'take-profit')
      this.advanceProtective(order, bar, high, low, time)
    // Retained for a remainder a protective order left behind; the position was
    // already tested above, but its quantity and released margin changed.
    this.liquidate(instrument, bar, high, low, time)
  }

  private advanceConditional(order: Order, bar: PriceBar, high: number, low: number, time: number) {
    if (inactive(order)) return
    if (order.triggeredAt !== undefined) {
      // A triggered stop-limit may only fill from a strictly later simulation
      // step. Re-applying the same candle is the same step, so the trigger time
      // itself is not enough.
      if (order.type === 'stop-limit' && time > order.triggeredAt)
        this.advanceLimit(order, bar, high, low, time)
      return
    }
    const trigger = order.triggerPrice!
    if (!(trigger > 0)) return
    if (!this.triggerReached(order, high, low)) return
    order.triggeredAt = time
    order.updatedAt = time
    if (order.type === 'stop-market') {
      const reference = order.side === 'buy' ? Math.max(trigger, bar.open) : Math.min(trigger, bar.open)
      this.execute(order, reference, reference, 'taker', time, 'last')
    }
  }

  private advanceLimit(order: Order, bar: PriceBar, high: number, low: number, time: number) {
    if (inactive(order)) return
    const limit = order.limitPrice!
    if (!(limit > 0)) return
    let reference: number | undefined
    if (order.side === 'buy') {
      if (low <= limit) reference = Math.min(limit, bar.open)
    } else if (high >= limit) {
      reference = Math.max(limit, bar.open)
    }
    if (reference === undefined) return
    const price = roundPrice(order.instrument, reference)
    this.execute(order, price, price, 'maker', time, 'last')
  }

  private advanceProtective(order: Order, bar: PriceBar, high: number, low: number, time: number) {
    if (inactive(order)) return
    if (order.type === 'limit') {
      this.advanceLimit(order, bar, high, low, time)
      return
    }
    if (order.type === 'stop-limit') {
      this.advanceConditional(order, bar, high, low, time)
      return
    }
    const trigger = order.triggerPrice
    if (!trigger || !(trigger > 0)) return
    if (!this.triggerReached(order, high, low)) return
    // A take-profit is protected like a limit: a favourable gap pays no worse.
    // A stop-loss behaves like a stop-market and takes the gapped price.
    const reference =
      order.role === 'take-profit'
        ? order.side === 'buy'
          ? Math.min(trigger, bar.open)
          : Math.max(trigger, bar.open)
        : order.side === 'buy'
          ? Math.max(trigger, bar.open)
          : Math.min(trigger, bar.open)
    this.execute(order, reference, reference, 'taker', time, 'last')
  }

  private liquidate(instrument: InstrumentSnapshot, bar: PriceBar, high: number, low: number, time: number) {
    if (this.state.mode !== 'perp') return
    for (const position of [...this.state.positions]) {
      if (position.instrument.key !== instrument.key) continue
      if (!(position.liquidationPrice > 0)) continue
      // A malformed mark field must not poison Math.max/min and silently switch
      // liquidation off for the candle: fall back to the candle range per field.
      const markHigh =
        bar.mark && Number.isFinite(bar.mark.high) ? Math.max(high, bar.mark.high) : high
      const markLow =
        bar.mark && Number.isFinite(bar.mark.low) ? Math.min(low, bar.mark.low) : low
      const breached =
        position.side === 'long'
          ? markLow <= position.liquidationPrice
          : markHigh >= position.liquidationPrice
      if (!breached) continue
      const qty = position.qty
      // The documented isolated model closes a breached position at its
      // bankruptcy price: that is the bankruptcy price of the reserved
      // collateral, not a claim that the market traded there. The fill is
      // rounded *against* the trader so it is never better than the price that
      // triggered it, and the loss is floored at the released margin by
      // `applyFill`; any remainder is absorbed by the simulated insurance fund.
      const tick = position.instrument.tickSize
      const aligned =
        position.side === 'long'
          ? floorToStep(position.liquidationPrice, tick)
          : ceilToStep(position.liquidationPrice, tick)
      const price = aligned > 0 ? aligned : position.liquidationPrice
      const mark = this.markFor(position.instrument.key)
      const fee = feeFor(qty * price, this.state.config.takerFeeBps)
      const order: Order = {
        id: 'liquidation',
        accountId: this.state.accountId,
        instrument: position.instrument,
        side: position.side === 'long' ? 'sell' : 'buy',
        type: 'market',
        role: 'entry',
        qty,
        reduceOnly: true,
        leverage: position.leverage,
        timeInForce: 'IOC',
        status: 'open',
        filledQty: 0,
        avgFillPrice: 0,
        fees: 0,
        realizedPnl: 0,
        parentPositionId: position.id,
        createdAt: time,
        updatedAt: time,
      }
      const fill: Fill = {
        id: this.nextId('fill'),
        accountId: this.state.accountId,
        orderId: 'liquidation',
        positionId: position.id,
        marketKey: position.instrument.key,
        time,
        side: order.side,
        price,
        qty,
        notional: qty * price,
        fee,
        feeRole: 'taker',
        slippageBps: 0,
        referencePrice: price,
        // Provenance is the source actually used for the liquidation mark,
        // never a hardcoded claim that a mark price existed.
        priceSource: mark?.source ?? 'last',
        realizedPnl: 0,
        kind: 'liquidation',
      }
      fill.realizedPnl = this.applyFill(fill, order)
      fill.kind = 'liquidation'
      this.state.fills.push(fill)
      this.touch(time)
    }
  }

  private sampleEquity(time: number, minGapMs = 0) {
    if (!Number.isFinite(time) || time <= 0) return
    const equity = this.equityAt()
    if (!Number.isFinite(equity) || !Number.isFinite(this.state.balance)) return
    const points = this.state.equity
    const last = points.at(-1)
    if (last && last.time === time) {
      last.equity = equity
      last.balance = this.state.balance
      return
    }
    // Live accounts are tick-driven; sampling every tick would be pure churn.
    if (last && minGapMs > 0 && time - last.time < minGapMs) return
    points.push({ time, equity, balance: this.state.balance })
    if (points.length > 4000) {
      const kept = points.filter((_, index) => index % 2 === 0)
      if (kept.at(-1) !== points.at(-1)) kept.push(points.at(-1)!)
      this.state.equity = kept
    }
  }

  // -- funding -------------------------------------------------------------

  /**
   * Books a funding payment for every open perpetual position.
   *
   * Only called when the caller has a verified funding-rate point, so the engine
   * never invents funding. Returns the entries it created.
   */
  applyFunding(point: FundingPoint) {
    if (this.state.mode !== 'perp') return []
    if (!Number.isFinite(point.rate) || !Number.isFinite(point.time) || point.time <= 0) return []
    const created: FundingEntry[] = []
    for (const position of this.state.positions) {
      const mark = this.markFor(position.instrument.key)
      if (!mark) continue
      const previous = this.state.funding.filter((f) => f.positionId === position.id).at(-1)
      if (previous && previous.time >= point.time) continue
      const nominal = position.qty * mark.price * point.rate * (position.side === 'long' ? 1 : -1)
      // A funding debit is cash and may not overdraw the wallet. Charge at most
      // the free balance and report the uncollected remainder on the entry
      // instead of inventing a negative balance or negative free margin.
      const paid = nominal > 0 ? Math.min(nominal, Math.max(0, this.availableBalance())) : nominal
      const unpaid = nominal - paid
      const entry: FundingEntry = {
        id: this.nextId('fund'),
        accountId: this.state.accountId,
        positionId: position.id,
        marketKey: position.instrument.key,
        time: point.time,
        rate: point.rate,
        amount: paid,
        markPrice: mark.price,
        source: point.source ?? 'historical',
      }
      if (unpaid > dustEpsilon) entry.unpaid = unpaid
      this.state.funding.push(entry)
      this.state.fundingPaid += paid
      this.state.paidFundingEntries += 1
      this.state.balance -= paid
      position.funding += paid
      position.updatedAt = point.time
      created.push(entry)
    }
    if (created.length) this.touch(point.time)
    return created
  }

  // -- position controls ---------------------------------------------------

  /** Closes (part of) a position with a market order at the last trade price. */
  closePosition(positionId: string, fraction = 1, time = this.now()): OrderResult | undefined {
    const position = this.state.positions.find((p) => p.id === positionId)
    if (!position) return undefined
    const at = this.safeTime(time)
    const qty = roundQty(
      position.instrument,
      Math.abs(position.qty * Math.min(1, Math.max(0, fraction))),
    )
    if (!(qty > 0)) return undefined
    return this.place({
      instrument: position.instrument,
      side: position.side === 'long' ? 'sell' : 'buy',
      type: 'market',
      qty,
      reduceOnly: true,
      leverage: position.leverage,
      parentPositionId: position.id,
      now: at,
    })
  }

  /**
   * Estimates the cost of an order without mutating the simulation.
   *
   * Uses the same reference-price, fee-role and slippage rules as `place`, so the
   * ticket, the chart overlay and the executor never disagree.
   */
  estimate(request: PlaceRequest): OrderEstimate {
    const instrument = request.instrument
    const empty: OrderEstimate = {
      price: 0,
      priceSource: 'last',
      effectivePrice: 0,
      notional: 0,
      feeRole: 'taker',
      fee: 0,
      margin: 0,
      maxQty: 0,
    }
    if (!this.settleable(instrument))
      return { ...empty, error: `Cannot settle ${instrument.quote} into ${this.state.currency}.` }
    if (!modeAllowsMarket(this.state.mode, instrument.type))
      return {
        ...empty,
        error:
          this.state.mode === 'spot'
            ? 'Spot account cannot trade this market.'
            : 'Perpetual account cannot trade cash markets.',
      }
    const reference = this.executionQuote(instrument.key)
    if (!reference) return { ...empty, error: 'No simulated price available yet.' }
    const qty = roundQty(instrument, Math.max(0, request.qty))
    const leverage = Math.max(
      1,
      Math.min(
        this.state.mode === 'spot' ? 1 : instrument.maxLeverage ?? 100,
        request.leverage ?? this.state.config.defaultLeverage,
      ),
    )
    const type = request.type
    const price =
      type === 'limit' || type === 'stop-limit'
        ? request.limitPrice ?? reference.price
        : type === 'stop-market'
          ? request.triggerPrice ?? reference.price
          : reference.price
    if (!(price > 0)) return { ...empty, error: 'Enter a valid price.' }
    const position = this.positionFor(instrument.key)
    const closing =
      request.reduceOnly === true &&
      !!position &&
      sideSign(position.side) === -orderSideSign(request.side)
    const crossingLimit =
      type === 'limit' &&
      (request.side === 'buy' ? (request.limitPrice ?? 0) >= reference.price : (request.limitPrice ?? 0) <= reference.price)
    const feeRole: FeeRole = type === 'market' || type === 'stop-market' || crossingLimit ? 'taker' : 'maker'
    // The estimate mirrors execution: market-type fills slip adversely, limit
    // and protected take-profit fills stay inside their own price, and closing
    // an existing position does not opt out of the slippage assumption.
    const marketLike =
      type === 'market' || (type === 'stop-market' && request.role !== 'take-profit')
    const slipped =
      marketLike && this.state.config.slippageEnabled
        ? applySlippage(price, this.state.config.slippageBps, request.side, true)
        : price
    const bounded =
      type === 'limit' || type === 'stop-limit'
        ? request.side === 'buy'
          ? Math.min(slipped, request.limitPrice ?? slipped)
          : Math.max(slipped, request.limitPrice ?? slipped)
        : slipped
    const effectivePrice = roundPrice(instrument, bounded)
    const notional = qty * effectivePrice
    const fee = feeFor(notional, feeRole === 'maker' ? this.state.config.makerFeeBps : this.state.config.takerFeeBps)
    const margin = this.state.mode === 'spot' ? notional + fee : initialMarginFor(notional, leverage)
    const available = this.availableBalance()
    const maxQty =
      effectivePrice > 0
        ? roundQty(
            instrument,
            this.state.mode === 'spot'
              ? available / (effectivePrice * (1 + this.state.config.takerFeeBps / 10000))
              : (available * leverage) / effectivePrice,
          )
        : 0
    const liquidationPrice =
      this.state.mode === 'perp' && !closing
        ? liquidationPriceFor(
            request.side === 'buy' ? 'long' : 'short',
            Math.max(qty, 1e-12),
            effectivePrice,
            initialMarginFor(Math.max(qty, 1e-12) * effectivePrice, leverage),
            this.state.config.maintenanceMarginRate,
          )
        : undefined
    return {
      price,
      priceSource: reference.source,
      effectivePrice,
      notional,
      feeRole,
      fee,
      margin,
      maxQty,
      liquidationPrice: liquidationPrice && liquidationPrice > 0 ? liquidationPrice : undefined,
      error: qty > 0 ? undefined : 'Enter a quantity.',
    }
  }

  /**
   * Reverses a position through a single reversing order.
   *
   * The order closes the position and opens the same size the other way. The
   * opening leg is validated after the close settles; if it cannot be margined
   * the whole reversal is refused and the original position is left untouched
   * (`openingPolicy: 'reject'`), so a reported failure never closes a position.
   */
  reversePosition(positionId: string, time = this.now()): OrderResult | undefined {
    const position = this.state.positions.find((p) => p.id === positionId)
    if (!position || !(position.qty > dustEpsilon)) return undefined
    const at = this.safeTime(time)
    const side: OrderSide = position.side === 'long' ? 'sell' : 'buy'
    if (this.state.mode !== 'perp')
      return this.fail(
        {
          instrument: position.instrument,
          side,
          type: 'market',
          qty: position.qty,
          leverage: position.leverage,
          now: at,
        },
        'Spot accounts cannot open short positions.',
        at,
      )
    return this.place({
      instrument: position.instrument,
      side,
      type: 'market',
      qty: roundQty(position.instrument, position.qty * 2),
      leverage: position.leverage,
      openingPolicy: 'reject',
      now: at,
    })
  }

  // -- views ---------------------------------------------------------------

  positionViews(): PositionView[] {
    return this.state.positions.map((position) => {
      const mark = this.markFor(position.instrument.key)
      const price = mark?.price ?? position.entryPrice
      const sign = sideSign(position.side)
      const notional = position.qty * price
      const unrealized = (price - position.entryPrice) * position.qty * (this.state.mode === 'spot' ? 1 : sign)
      const margin = this.state.mode === 'spot' ? position.entryPrice * position.qty : position.initialMargin
      return {
        position,
        markPrice: price,
        priceSource: mark?.source ?? 'last',
        notional,
        unrealizedPnl: unrealized,
        returnOnMargin: margin > 0 ? unrealized / margin : 0,
        equity: this.state.mode === 'spot' ? notional : position.initialMargin + unrealized,
        liquidationDistancePct:
          position.liquidationPrice > 0 && price > 0
            ? ((position.liquidationPrice - price) / price) * 100
            : 0,
      }
    })
  }

  holdingsValue() {
    let value = 0
    for (const position of this.state.positions) {
      const price = this.markFor(position.instrument.key)?.price ?? position.entryPrice
      value += position.qty * price
    }
    return value
  }

  unrealizedPnl() {
    let total = 0
    for (const position of this.state.positions) {
      const price = this.markFor(position.instrument.key)?.price ?? position.entryPrice
      total +=
        (price - position.entryPrice) *
        position.qty *
        (this.state.mode === 'spot' ? 1 : sideSign(position.side))
    }
    return total
  }

  equityAt() {
    return this.state.mode === 'spot'
      ? this.state.balance + this.holdingsValue()
      : this.state.balance + this.unrealizedPnl()
  }

  snapshot(): AccountSnapshot {
    const positions = this.positionViews()
    const unrealized = positions.reduce((total, view) => total + view.unrealizedPnl, 0)
    const holdingsValue = this.state.mode === 'spot' ? this.holdingsValue() : 0
    const positionMargin = this.positionMargin()
    const orderMargin = this.orderMargin()
    const reserved = positionMargin + orderMargin
    const equity = this.equityAt()
    return {
      balance: this.state.balance,
      positionMargin,
      orderMargin,
      reservedMargin: reserved,
      available: this.state.balance - reserved,
      equity,
      unrealizedPnl: unrealized,
      realizedPnl: this.state.realizedPnl,
      fees: this.state.feesPaid,
      funding: this.state.fundingPaid,
      netPnl: equity - this.state.startingBalance,
      netPnlPct:
        this.state.startingBalance > 0
          ? ((equity - this.state.startingBalance) / this.state.startingBalance) * 100
          : 0,
      holdingsValue,
      positions,
      openOrders: this.openOrders(),
      marginCall: reserved > 0 && equity <= reserved * 0.5,
      marginRatio: equity > 0 ? Math.max(0, Math.min(1, 1 - reserved / equity)) : 0,
      insuranceAbsorbed: this.state.insuranceAbsorbed,
    }
  }

  /** Replaces the account with a fresh simulation while keeping its settings. */
  reset(startingBalance = this.state.startingBalance) {
    const previous = this.state
    this.state = emptyState(
      previous.accountId,
      previous.mode,
      previous.currency,
      startingBalance,
      previous.config,
    )
    this.state.sequence = previous.sequence
    this.state.instruments = { ...previous.instruments }
    this.state.lastPrices = { ...previous.lastPrices }
    this.state.markPrices = { ...previous.markPrices }
  }

  toJSON(): EngineState {
    return this.state
  }
}

/** Fills for one market, used by the journal importer. */
export function fillsForMarket(state: EngineState, market: MarketKey) {
  return state.fills.filter((fill) => fill.marketKey === market)
}
