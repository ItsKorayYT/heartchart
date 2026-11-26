import { parseMarketKey } from '../exchanges/identity'
import type { Instrument } from '../exchanges/types'
import { read, save } from '../storage'
import {
  defaultTradingConfig,
  emptyState,
  isAccountCurrency,
  isAccountMode,
  type AccountMode,
  type AccountSnapshot,
  type EngineState,
  type InstrumentSnapshot,
  type PaperAccount,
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
  const startingBalance = positiveOr(state.startingBalance, number(state.balance, 10_000))
  return {
    ...base,
    startingBalance,
    config: parseConfig(state.config),
    balance: number(state.balance, startingBalance),
    realizedPnl: number(state.realizedPnl),
    feesPaid: number(state.feesPaid),
    fundingPaid: number(state.fundingPaid),
    paidFundingEntries: number(state.paidFundingEntries),
    positions: Array.isArray(state.positions)
      ? (state.positions.filter(isRecord) as unknown as EngineState['positions'])
      : [],
    orders: Array.isArray(state.orders)
      ? (state.orders.filter(isRecord) as unknown as EngineState['orders'])
      : [],
    fills: Array.isArray(state.fills)
      ? (state.fills.filter(isRecord) as unknown as EngineState['fills'])
      : [],
    funding: Array.isArray(state.funding)
      ? (state.funding.filter(isRecord) as unknown as EngineState['funding'])
      : [],
    equity: Array.isArray(state.equity)
      ? (state.equity.filter(isRecord) as unknown as EngineState['equity'])
      : [],
    clock: number(state.clock),
    sequence: number(state.sequence),
    instruments: isRecord(state.instruments)
      ? Object.fromEntries(
          Object.entries(state.instruments)
            .map(([key, item]) => [key, parseSnapshot(item)] as const)
            .filter((entry): entry is [string, InstrumentSnapshot] => !!entry[1]),
        )
      : {},
    lastPrices: isRecord(state.lastPrices)
      ? (state.lastPrices as EngineState['lastPrices'])
      : {},
    markPrices: isRecord(state.markPrices)
      ? (state.markPrices as EngineState['markPrices'])
      : {},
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
    replay: isRecord(value.replay)
      ? (value.replay as unknown as PaperAccount['replay'])
      : undefined,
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
