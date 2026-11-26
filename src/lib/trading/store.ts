import { parseMarketKey } from '../exchanges/identity'
import type { Instrument } from '../exchanges/types'
import { read, save } from '../storage'
import {
  defaultTradingConfig,
  emptyState,
  engineVersionOf,
  isAccountCurrency,
  isAccountMode,
  type AccountMode,
  type AccountSnapshot,
  type EngineState,
  type EquityPoint,
  type Fill,
  type FundingEntry,
  type InstrumentSnapshot,
  type Order,
  type PaperAccount,
  type Position,
  type PricePoint,
  type ReplayRecord,
  type ReplaySessionRef,
  type TradingConfig,
} from './types'

/** localStorage keys used by the trading subsystem (all backup-compatible). */
export const storageKeys = {
  accounts: 'paperTradingAccounts',
  activeAccount: 'paperTradingActive',
  preferences: 'tradingPreferences',
  replayRecords: 'replayPracticeSessions',
  strategies: 'backtestStrategies',
  backtestRuns: 'backtestRuns',
  journal: 'journalEntries',
  journalFilters: 'journalFilters',
} as const

/** Keeps a single account's history bounded so localStorage cannot overflow. */
export const maxPersistedFills = 2000
/** Saved backtest runs kept per browser. */
export const maxSavedRuns = 20

function positiveOr(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/**
 * Projects a live `Instrument` onto the frozen snapshot stored with paper trades.
 *
 * The snapshot is all a simulated order or a historical journal entry needs, so
 * removing a market-data provider later can never rewrite or invalidate them.
 */
export function instrumentSnapshot(instrument: Instrument): InstrumentSnapshot {
  const pricePrecision = Number.isFinite(instrument.pricePrecision) ? instrument.pricePrecision : -1
  const sizePrecision = Number.isFinite(instrument.sizePrecision) ? instrument.sizePrecision : 8
  const tickFallback = pricePrecision >= 0 ? 10 ** -pricePrecision : 10 ** -2
  const stepFallback = 10 ** -Math.min(12, Math.max(0, sizePrecision))
  return {
    key: instrument.key,
    exchange: instrument.exchange,
    type: instrument.type,
    symbol: instrument.symbol,
    base: instrument.base,
    quote: instrument.quote,
    display: instrument.display,
    tickSize: positiveOr(instrument.tickSize, tickFallback),
    stepSize: positiveOr(instrument.stepSize, stepFallback),
    pricePrecision,
    sizePrecision,
    contractSize: positiveOr(instrument.contractSize, 1),
    maxLeverage: instrument.maxLeverage,
    fundingIntervalHours: instrument.fundingIntervalHours,
  }
}

/** True when the market key can still be parsed by the current build. */
export function snapshotMarketKnown(key: string) {
  return parseMarketKey(key) !== undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function number(value: unknown, fallback = 0) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** Finite number or `undefined`; never coerces strings or NaN. */
function finite(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function positive(value: unknown) {
  const numeric = finite(value)
  return numeric !== undefined && numeric > 0 ? numeric : undefined
}

/** Finite and >= 0 (timestamps, counters, non-negative money). */
function nonNegative(value: unknown) {
  const numeric = finite(value)
  return numeric !== undefined && numeric >= 0 ? numeric : undefined
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return typeof value === 'string' && (options as readonly string[]).includes(value)
    ? (value as T)
    : undefined
}

function text(value: unknown) {
  return typeof value === 'string' ? value : ''
}

const orderSides = ['buy', 'sell'] as const
const orderTypes = ['market', 'limit', 'stop-market', 'stop-limit'] as const
const orderRoles = ['entry', 'take-profit', 'stop-loss'] as const
const orderStatuses = ['open', 'filled', 'cancelled', 'rejected'] as const
const orderLifetimes = ['GTC', 'IOC'] as const
const fillKinds = ['entry', 'exit', 'reduce', 'reverse', 'liquidation'] as const
const feeRoles = ['maker', 'taker'] as const
const priceSources = ['last', 'mark', 'mid'] as const

/**
 * Restores one position, or drops it.
 *
 * The financial fields are validated numerically, not just structurally: a NaN
 * or infinite quantity would otherwise propagate into margin, equity and every
 * order-sizing check.
 */
function parsePosition(value: unknown): Position | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const instrument = parseSnapshot(value.instrument)
  const side = oneOf(value.side, ['long', 'short'] as const)
  const qty = positive(value.qty)
  const entryPrice = positive(value.entryPrice)
  const leverage = finite(value.leverage)
  if (!id || !instrument || !side || qty === undefined || entryPrice === undefined) return undefined
  if (leverage === undefined || leverage < 1) return undefined
  return {
    id,
    accountId: text(value.accountId),
    instrument,
    side,
    qty,
    entryPrice,
    leverage,
    marginMode: 'isolated',
    initialMargin: nonNegative(value.initialMargin) ?? 0,
    maintenanceMargin: nonNegative(value.maintenanceMargin) ?? 0,
    liquidationPrice: nonNegative(value.liquidationPrice) ?? 0,
    realizedPnl: finite(value.realizedPnl) ?? 0,
    fees: nonNegative(value.fees) ?? 0,
    funding: finite(value.funding) ?? 0,
    openedAt: nonNegative(value.openedAt) ?? 0,
    updatedAt: nonNegative(value.updatedAt) ?? 0,
  }
}

/** Restores one order, or drops it when a required price or quantity is invalid. */
function parseOrder(value: unknown): Order | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const instrument = parseSnapshot(value.instrument)
  const side = oneOf(value.side, orderSides)
  const type = oneOf(value.type, orderTypes)
  const role = oneOf(value.role, orderRoles) ?? 'entry'
  const status = oneOf(value.status, orderStatuses)
  const qty = positive(value.qty)
  const leverage = finite(value.leverage)
  if (!id || !instrument || !side || !type || !status || qty === undefined) return undefined
  if (leverage === undefined || leverage < 1) return undefined
  const limitPrice = positive(value.limitPrice)
  const triggerPrice = positive(value.triggerPrice)
  if ((type === 'limit' || type === 'stop-limit') && limitPrice === undefined) return undefined
  if ((type === 'stop-market' || type === 'stop-limit') && triggerPrice === undefined)
    return undefined
  const filledQty = nonNegative(value.filledQty) ?? 0
  if (filledQty > qty + 1e-9) return undefined
  const triggeredAt = nonNegative(value.triggeredAt)
  const closedAt = nonNegative(value.closedAt)
  return {
    id,
    accountId: text(value.accountId),
    instrument,
    side,
    type,
    role,
    qty,
    limitPrice: type === 'stop-market' ? undefined : limitPrice,
    triggerPrice: type === 'market' || type === 'limit' ? undefined : triggerPrice,
    reduceOnly: value.reduceOnly === true,
    postOnly: value.postOnly === true,
    leverage,
    timeInForce: oneOf(value.timeInForce, orderLifetimes) ?? 'GTC',
    status,
    reason: typeof value.reason === 'string' ? value.reason : undefined,
    filledQty,
    avgFillPrice: nonNegative(value.avgFillPrice) ?? 0,
    fees: nonNegative(value.fees) ?? 0,
    realizedPnl: finite(value.realizedPnl) ?? 0,
    parentPositionId: typeof value.parentPositionId === 'string' ? value.parentPositionId : undefined,
    triggeredAt,
    createdAt: nonNegative(value.createdAt) ?? 0,
    updatedAt: nonNegative(value.updatedAt) ?? 0,
    closedAt,
  }
}

/** Restores one fill; a fill with an impossible price, size or time is dropped. */
function parseFill(value: unknown): Fill | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const marketKey = text(value.marketKey)
  const time = nonNegative(value.time)
  const side = oneOf(value.side, orderSides)
  const price = positive(value.price)
  const qty = positive(value.qty)
  const feeRole = oneOf(value.feeRole, feeRoles)
  const priceSource = oneOf(value.priceSource, priceSources)
  const kind = oneOf(value.kind, fillKinds)
  if (!id || !marketKey || time === undefined || !side || price === undefined || qty === undefined)
    return undefined
  if (!feeRole || !priceSource || !kind) return undefined
  return {
    id,
    accountId: text(value.accountId),
    orderId: text(value.orderId),
    positionId: typeof value.positionId === 'string' ? value.positionId : undefined,
    marketKey,
    time,
    side,
    price,
    qty,
    notional: nonNegative(value.notional) ?? price * qty,
    fee: nonNegative(value.fee) ?? 0,
    feeRole,
    slippageBps: nonNegative(value.slippageBps) ?? 0,
    referencePrice: positive(value.referencePrice) ?? price,
    priceSource,
    realizedPnl: finite(value.realizedPnl) ?? 0,
    insuranceAbsorbed: nonNegative(value.insuranceAbsorbed),
    kind,
  }
}

function parseFundingEntry(value: unknown): FundingEntry | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const positionId = text(value.positionId)
  const marketKey = text(value.marketKey)
  const time = nonNegative(value.time)
  const rate = finite(value.rate)
  const amount = finite(value.amount)
  const markPrice = positive(value.markPrice)
  if (!id || !positionId || !marketKey || time === undefined) return undefined
  if (rate === undefined || amount === undefined || markPrice === undefined) return undefined
  const unpaid = nonNegative(value.unpaid)
  return {
    id,
    accountId: text(value.accountId),
    positionId,
    marketKey,
    time,
    rate,
    amount,
    markPrice,
    source: value.source === 'current' ? 'current' : 'historical',
    ...(unpaid !== undefined && unpaid > 0 ? { unpaid } : {}),
  }
}

function parseEquityPoint(value: unknown): EquityPoint | undefined {
  if (!isRecord(value)) return undefined
  const time = nonNegative(value.time)
  const equity = finite(value.equity)
  const balance = finite(value.balance)
  if (time === undefined || equity === undefined || balance === undefined) return undefined
  return { time, equity, balance }
}

function parsePriceMap(value: unknown): Record<string, PricePoint> {
  if (!isRecord(value)) return {}
  const out: Record<string, PricePoint> = {}
  for (const [key, item] of Object.entries(value)) {
    if (!isRecord(item)) continue
    const price = positive(item.price)
    const time = nonNegative(item.time)
    if (price === undefined || time === undefined) continue
    const source = oneOf(item.source, priceSources) ?? 'last'
    out[key] = { price, time, source }
  }
  return out
}

function rows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function parseConfig(value: unknown): TradingConfig {
  const source = isRecord(value) ? value : {}
  const readNumber = (key: keyof TradingConfig, fallback: number, min = 0) =>
    Math.max(min, number(source[key], fallback))
  return {
    makerFeeBps: readNumber('makerFeeBps', defaultTradingConfig.makerFeeBps),
    takerFeeBps: readNumber('takerFeeBps', defaultTradingConfig.takerFeeBps),
    slippageBps: readNumber('slippageBps', defaultTradingConfig.slippageBps),
    maintenanceMarginRate: Math.min(
      0.5,
      readNumber('maintenanceMarginRate', defaultTradingConfig.maintenanceMarginRate),
    ),
    defaultLeverage: Math.max(1, readNumber('defaultLeverage', defaultTradingConfig.defaultLeverage, 1)),
    priceSource:
      source.priceSource === 'mark' || source.priceSource === 'mid' || source.priceSource === 'last'
        ? source.priceSource
        : defaultTradingConfig.priceSource,
    slippageEnabled: source.slippageEnabled !== false,
  }
}

function parseSnapshot(value: unknown): InstrumentSnapshot | undefined {
  if (!isRecord(value)) return undefined
  const key = typeof value.key === 'string' ? value.key : ''
  const mode = value.type
  if (!key || typeof mode !== 'string') return undefined
  return {
    key,
    exchange: (typeof value.exchange === 'string' ? value.exchange : 'hyperliquid') as InstrumentSnapshot['exchange'],
    type: mode as InstrumentSnapshot['type'],
    symbol: typeof value.symbol === 'string' ? value.symbol : key,
    base: typeof value.base === 'string' ? value.base : '',
    quote: typeof value.quote === 'string' ? value.quote : '',
    display: typeof value.display === 'string' ? value.display : key,
    tickSize: positiveOr(value.tickSize, 0.01),
    stepSize: positiveOr(value.stepSize, 0.0001),
    pricePrecision: number(value.pricePrecision, -1),
    sizePrecision: number(value.sizePrecision, 6),
    contractSize: positiveOr(value.contractSize, 1),
    maxLeverage: typeof value.maxLeverage === 'number' ? value.maxLeverage : undefined,
    fundingIntervalHours:
      typeof value.fundingIntervalHours === 'number' ? value.fundingIntervalHours : undefined,
  }
}

/**
 * Restores an engine state from untrusted storage.
 *
 * Anything malformed is dropped rather than repaired silently: a paper account
 * that cannot be reconstructed must surface as an empty account, never as one
 * with invented balances or prices.
 */
export function parseEngineState(
  value: unknown,
  accountId: string,
  mode: AccountMode,
  currency: EngineState['currency'],
): EngineState {
  const base = emptyState(accountId, mode, currency, 10_000)
  if (!isRecord(value)) return base
  const state = value
  const version = engineVersionOf(state)
  const startingBalance = positiveOr(state.startingBalance, positiveOr(state.balance, 10_000))
  const balance = finite(state.balance)
  // A non-finite cash balance cannot be reconciled with any ledger, so the state
  // is quarantined as an empty account rather than given an invented value. A
  // finite negative balance is preserved: it is real (if unfortunate) history
  // from the older engine, not something this parser should silently rewrite.
  if (balance === undefined) return { ...base, engineVersion: version, startingBalance }
  return {
    ...base,
    engineVersion: version,
    startingBalance,
    config: parseConfig(state.config),
    balance,
    realizedPnl: finite(state.realizedPnl) ?? 0,
    feesPaid: nonNegative(state.feesPaid) ?? 0,
    fundingPaid: finite(state.fundingPaid) ?? 0,
    paidFundingEntries: Math.max(0, Math.floor(nonNegative(state.paidFundingEntries) ?? 0)),
    insuranceAbsorbed: nonNegative(state.insuranceAbsorbed) ?? 0,
    positions: rows(state.positions).map(parsePosition).filter((entry): entry is Position => !!entry),
    orders: rows(state.orders).map(parseOrder).filter((entry): entry is Order => !!entry),
    fills: rows(state.fills).map(parseFill).filter((entry): entry is Fill => !!entry),
    funding: rows(state.funding)
      .map(parseFundingEntry)
      .filter((entry): entry is FundingEntry => !!entry),
    equity: rows(state.equity)
      .map(parseEquityPoint)
      .filter((entry): entry is EquityPoint => !!entry),
    clock: nonNegative(state.clock) ?? 0,
    sequence: nonNegative(state.sequence) ?? 0,
    instruments: isRecord(state.instruments)
      ? Object.fromEntries(
          Object.entries(state.instruments)
            .map(([key, item]) => [key, parseSnapshot(item)] as const)
            .filter((entry): entry is [string, InstrumentSnapshot] => !!entry[1]),
        )
      : {},
    lastPrices: parsePriceMap(state.lastPrices) as EngineState['lastPrices'],
    markPrices: parsePriceMap(state.markPrices) as EngineState['markPrices'],
  }
}

/** Restores a replay session reference, or drops it when it is not usable. */
export function parseReplayRef(value: unknown): ReplaySessionRef | undefined {
  if (!isRecord(value)) return undefined
  const sessionId = text(value.sessionId)
  const marketKey = text(value.marketKey)
  const interval = text(value.interval)
  const startedAt = nonNegative(value.startedAt)
  const cursor = nonNegative(value.cursor)
  if (!sessionId || !marketKey || !interval) return undefined
  if (startedAt === undefined || cursor === undefined) return undefined
  return {
    sessionId,
    marketKey,
    interval,
    startedAt,
    cursor,
    endedAt: nonNegative(value.endedAt),
  }
}

/** Restores an archived replay session, or drops it when its numbers are invalid. */
export function parseReplayRecord(value: unknown): ReplayRecord | undefined {
  if (!isRecord(value)) return undefined
  const id = text(value.id)
  const accountId = text(value.accountId)
  const marketKey = text(value.marketKey)
  const interval = text(value.interval)
  const startedAt = nonNegative(value.startedAt)
  const endedAt = nonNegative(value.endedAt)
  const cursor = nonNegative(value.cursor)
  const startingBalance = positive(value.startingBalance)
  const endingEquity = finite(value.endingEquity)
  const netPnl = finite(value.netPnl)
  const netPnlPct = finite(value.netPnlPct)
  const trades = nonNegative(value.trades)
  if (!id || !accountId || !marketKey || !interval) return undefined
  if (startedAt === undefined || endedAt === undefined || cursor === undefined) return undefined
  if (startingBalance === undefined || endingEquity === undefined) return undefined
  if (netPnl === undefined || netPnlPct === undefined || trades === undefined) return undefined
  if (!isAccountCurrency(value.currency) || !isAccountMode(value.mode)) return undefined
  return {
    id,
    accountId,
    accountName: text(value.accountName) || 'Replay practice',
    marketKey,
    instrumentDisplay: text(value.instrumentDisplay) || marketKey,
    interval,
    startedAt,
    endedAt,
    cursor,
    startingBalance,
    endingEquity,
    currency: value.currency,
    mode: value.mode,
    trades: Math.floor(trades),
    netPnl,
    netPnlPct,
    notes: typeof value.notes === 'string' ? value.notes : undefined,
  }
}

export function parseAccount(value: unknown): PaperAccount | undefined {
  if (!isRecord(value)) return undefined
  const id = typeof value.id === 'string' ? value.id : ''
  if (!id) return undefined
  if (!isAccountMode(value.mode)) return undefined
  if (!isAccountCurrency(value.currency)) return undefined
  const startingBalance = positiveOr(value.startingBalance, 10_000)
  const state = parseEngineState(value.state, id, value.mode, value.currency)
  return {
    id,
    name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : 'Paper account',
    mode: value.mode,
    currency: value.currency,
    startingBalance,
    kind: value.kind === 'replay' ? 'replay' : 'live',
    replay: parseReplayRef(value.replay),
    createdAt: number(value.createdAt, Date.now()),
    updatedAt: number(value.updatedAt, Date.now()),
    state,
  }
}

/** Loads every persisted paper account, dropping records that cannot be trusted. */
export function loadAccounts() {
  const stored = read<unknown>(storageKeys.accounts, [])
  if (!Array.isArray(stored)) return []
  const accounts: PaperAccount[] = []
  const seen = new Set<string>()
  for (const entry of stored) {
    const account = parseAccount(entry)
    if (!account || seen.has(account.id)) continue
    seen.add(account.id)
    accounts.push(account)
  }
  return accounts
}

/**
 * Persists accounts, trimming the oldest fills per account so the payload stays
 * within the localStorage budget while keeping every ledger total intact.
 */
export function saveAccounts(accounts: PaperAccount[]) {
  const trimmed = accounts.map((account) => {
    const fills = account.state.fills
    if (fills.length <= maxPersistedFills) return account
    return {
      ...account,
      state: { ...account.state, fills: fills.slice(-maxPersistedFills) },
    }
  })
  save(storageKeys.accounts, trimmed)
}

export function loadActiveAccountId() {
  const stored = read<unknown>(storageKeys.activeAccount, '')
  return typeof stored === 'string' ? stored : ''
}

export function saveActiveAccountId(id: string) {
  save(storageKeys.activeAccount, id)
}

/** Default name for the next paper account. */
export function nextAccountName(accounts: PaperAccount[], kind: 'live' | 'replay') {
  const base = kind === 'replay' ? 'Replay practice' : 'Paper account'
  const existing = new Set(accounts.map((account) => account.name))
  if (!existing.has(base)) return base
  for (let index = 2; index < 500; index += 1)
    if (!existing.has(`${base} ${index}`)) return `${base} ${index}`
  return `${base} ${Date.now()}`
}

export function accountSnapshotLabel(snapshot: AccountSnapshot | undefined) {
  if (!snapshot) return '—'
  return snapshot.netPnlPct.toFixed(2) + '%'
}
