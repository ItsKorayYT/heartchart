import type { MarketStats } from '../exchanges/types'
import type { Instrument } from '../exchanges/types'
import { read, save } from '../storage'
import {
  PaperEngine,
  modeForMarketType,
  type ModifyRequest,
  type OrderResult,
  type PlaceRequest,
} from './engine'
import {
  instrumentSnapshot,
  loadAccounts,
  loadActiveAccountId,
  nextAccountName,
  parseAccount,
  parseReplayRecord,
  saveAccounts,
  saveActiveAccountId,
  storageKeys,
  maxSavedRuns,
} from './store'
import {
  defaultTradingConfig,
  type AccountCurrency,
  type AccountMode,
  type AccountSnapshot,
  type Fill,
  type FundingPoint,
  type InstrumentSnapshot,
  type Order,
  type PaperAccount,
  type PositionView,
  type PriceBar,
  type PricePoint,
  type ReplayRecord,
  type TradingConfig,
} from './types'
import { newReplayRef, resetPracticeEngine } from './replay-session'

export interface TradingPreferences {
  defaultMode: AccountMode
  defaultCurrency: AccountCurrency
  defaultBalance: number
  defaultConfig: TradingConfig
  /** Position-size buttons shown by the order ticket, in percent. */
  sizePresets: number[]
}

export const defaultTradingPreferences: TradingPreferences = {
  defaultMode: 'perp',
  defaultCurrency: 'USDT',
  defaultBalance: 10_000,
  defaultConfig: defaultTradingConfig,
  sizePresets: [10, 25, 50, 75, 100],
}

export function parseTradingPreferences(value: unknown): TradingPreferences {
  if (!value || typeof value !== 'object') return defaultTradingPreferences
  const source = value as Partial<TradingPreferences>
  const presets = Array.isArray(source.sizePresets)
    ? source.sizePresets.filter((n) => typeof n === 'number' && n > 0 && n <= 100)
    : []
  return {
    defaultMode: source.defaultMode === 'spot' ? 'spot' : 'perp',
    defaultCurrency:
      source.defaultCurrency === 'USD' ||
      source.defaultCurrency === 'EUR' ||
      source.defaultCurrency === 'USDC'
        ? source.defaultCurrency
        : 'USDT',
    defaultBalance:
      typeof source.defaultBalance === 'number' && Number.isFinite(source.defaultBalance) && source.defaultBalance > 0
        ? source.defaultBalance
        : defaultTradingPreferences.defaultBalance,
    defaultConfig: { ...defaultTradingConfig, ...(source.defaultConfig ?? {}) },
    sizePresets: presets.length ? presets : defaultTradingPreferences.sizePresets,
  }
}

/** How many fills the blotter shows by default. */
export const blotterLimit = 200

/**
 * Reactive facade over all paper trading accounts.
 *
 * One desk per terminal. It owns the engines, persists the accounts, and is the
 * only place that feeds prices into a simulation. Live accounts accept live
 * ticks; replay accounts accept replay candles and nothing else, so a historical
 * practice session can never be moved by a live price.
 */
export class TradingDesk {
  accounts = $state.raw<PaperAccount[]>([])
  activeId = $state('')
  preferences = $state.raw<TradingPreferences>(defaultTradingPreferences)
  replayRecords = $state.raw<ReplayRecord[]>([])
  /** Bumped after every mutation so views can recompute derived snapshots. */
  revision = $state(0)
  /** Set when localStorage rejected the last write. */
  storageWarning = $state('')
  loaded = $state(false)

  private engines = new Map<string, PaperEngine>()
  private autoAligned = false
  private pendingWrite: ReturnType<typeof setTimeout> | undefined

  // -- lifecycle -----------------------------------------------------------

  load() {
    this.accounts = loadAccounts()
    this.activeId = loadActiveAccountId()
    this.preferences = parseTradingPreferences(read<unknown>(storageKeys.preferences, null))
    const records = read<unknown>(storageKeys.replayRecords, [])
    this.replayRecords = Array.isArray(records)
      ? records
          .map((row) => parseReplayRecord(row))
          .filter((row): row is ReplayRecord => !!row)
      : []
    this.engines.clear()
    for (const account of this.accounts) this.engines.set(account.id, new PaperEngine(account.state))
    if (!this.accounts.some((account) => account.id === this.activeId))
      this.activeId = this.accounts[0]?.id ?? ''
    this.loaded = true
    this.bump()
    // Seed a first account so the panel is never empty.
    if (!this.accounts.length) this.createAccount({ kind: 'live' })
    return this
  }

  private bump() {
    this.revision += 1
  }

  /** Writes the current engines back into their accounts and persists them. */
  private storeNow() {
    for (const account of this.accounts) {
      const engine = this.engines.get(account.id)
      if (engine) account.state = engine.state
      account.updatedAt = engine?.state.updatedAt ?? account.updatedAt
    }
    saveAccounts(this.accounts)
    saveActiveAccountId(this.activeId)
    save(storageKeys.preferences, this.preferences)
    save(storageKeys.replayRecords, this.replayRecords)
  }

  private commit() {
    this.storeNow()
    this.storageWarning = ''
    this.bump()
  }

  /**
   * Marks state changed without writing storage on every tick.
   *
   * Live price updates can arrive many times a second; persisting each one would
   * block the main thread. The write is coalesced and `flush()` forces it (called
   * on page hide and before any structural change).
   */
  private markDirty() {
    this.bump()
    if (this.pendingWrite) return
    this.pendingWrite = setTimeout(() => {
      this.pendingWrite = undefined
      this.storeNow()
    }, 800)
  }

  /** Forces a pending write immediately (used on unload and export). */
  flush() {
    if (this.pendingWrite) {
      clearTimeout(this.pendingWrite)
      this.pendingWrite = undefined
    }
    this.storeNow()
    this.bump()
  }

  /** Engine for an account, created lazily from its persisted state. */
  engineFor(id = this.activeId) {
    const account = this.accounts.find((row) => row.id === id)
    if (!account) return undefined
    let engine = this.engines.get(id)
    if (!engine) {
      engine = new PaperEngine(account.state)
      this.engines.set(id, engine)
    }
    return engine
  }

  accountFor(id = this.activeId) {
    return this.accounts.find((row) => row.id === id)
  }

  get liveAccounts() {
    return this.accounts.filter((account) => account.kind === 'live')
  }

  get replayAccounts() {
    return this.accounts.filter((account) => account.kind === 'replay')
  }

  // -- account management --------------------------------------------------

  createAccount(input: {
    name?: string
    mode?: AccountMode
    currency?: AccountCurrency
    startingBalance?: number
    config?: Partial<TradingConfig>
    kind?: 'live' | 'replay'
    replay?: PaperAccount['replay']
  } = {}): PaperAccount {
    const mode = input.mode ?? this.preferences.defaultMode
    const currency = input.currency ?? this.preferences.defaultCurrency
    const startingBalance =
      input.startingBalance && input.startingBalance > 0
        ? input.startingBalance
        : this.preferences.defaultBalance
    const kind = input.kind ?? 'live'
    const config: TradingConfig = {
      ...this.preferences.defaultConfig,
      ...(mode === 'spot' ? { defaultLeverage: 1 } : {}),
      ...(input.config ?? {}),
    }
    const id = crypto.randomUUID()
    const state = PaperEngine.create(
      id,
      mode,
      currency,
      startingBalance,
      mode === 'spot' ? { ...config, defaultLeverage: 1 } : config,
    ).state
    const account: PaperAccount = {
      id,
      name: input.name ?? nextAccountName([...this.accounts], kind),
      mode,
      currency,
      startingBalance,
      kind,
      replay: input.replay,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      state,
    }
    this.accounts = [...this.accounts, account]
    this.engines.set(id, new PaperEngine(account.state))
    this.activeId = id
    this.commit()
    return account
  }

  renameAccount(id: string, name: string) {
    const trimmed = name.trim()
    if (!trimmed) return false
    const account = this.accountFor(id)
    if (!account) return false
    account.name = trimmed
    account.updatedAt = Date.now()
    this.commit()
    return true
  }

  removeAccount(id: string) {
    if (!this.accounts.some((account) => account.id === id)) return false
    this.accounts = this.accounts.filter((account) => account.id !== id)
    this.engines.delete(id)
    if (this.activeId === id) this.activeId = this.accounts[0]?.id ?? ''
    if (!this.accounts.length) this.createAccount({ kind: 'live' })
    this.commit()
    return true
  }

  /**
   * Resets the simulation to its starting balance. The caller confirms first.
   * `clearMarketData` also drops cached prices, which a replay restart needs so
   * a previous session's last price can never leak into the new one.
   */
  resetAccount(id: string, startingBalance?: number, clearMarketData = false) {
    const engine = this.engineFor(id)
    const account = this.accountFor(id)
    if (!engine || !account) return false
    const balance =
      startingBalance && startingBalance > 0 ? startingBalance : account.startingBalance
    resetPracticeEngine(engine, balance, clearMarketData)
    account.startingBalance = balance
    account.updatedAt = Date.now()
    this.commit()
    return true
  }

  updateConfig(id: string, patch: Partial<TradingConfig>) {
    const engine = this.engineFor(id)
    if (!engine) return false
    const next = { ...engine.state.config, ...patch }
    if (engine.mode === 'spot') next.defaultLeverage = 1
    next.makerFeeBps = Math.max(0, Math.min(1000, next.makerFeeBps))
    next.takerFeeBps = Math.max(0, Math.min(1000, next.takerFeeBps))
    next.slippageBps = Math.max(0, Math.min(5000, next.slippageBps))
    next.maintenanceMarginRate = Math.max(0, Math.min(0.5, next.maintenanceMarginRate))
    next.defaultLeverage = Math.max(1, Math.min(125, next.defaultLeverage))
    engine.state.config = next
    this.commit()
    return true
  }

  selectAccount(id: string) {
    if (!this.accounts.some((account) => account.id === id)) return false
    this.activeId = id
    saveActiveAccountId(id)
    this.bump()
    return true
  }

  /**
   * Aligns the starter account with the chart market once per session.
   *
   * A fresh terminal creates one empty paper account before any market is known.
   * If the first chart happens to be a cash market (for example an FX reference),
   * silently leaving a perpetual account selected would greet the user with a
   * disabled ticket. Only an empty, untouched account is converted, and only once
   * per session so a deliberate choice is never overridden.
   */
  alignDefaultAccount(type: InstrumentSnapshot['type']) {
    if (this.autoAligned) return false
    if (this.accounts.length !== 1) {
      this.autoAligned = true
      return false
    }
    const account = this.accounts[0]
    const mode = modeForMarketType(type)
    if (account.kind !== 'live' || account.mode === mode) {
      this.autoAligned = true
      return false
    }
    const state = account.state
    if (state.fills.length || state.positions.length || state.orders.length) {
      this.autoAligned = true
      return false
    }
    const config = mode === 'spot' ? { ...state.config, defaultLeverage: 1 } : state.config
    const engine = PaperEngine.create(account.id, mode, account.currency, account.startingBalance, config)
    engine.state.sequence = state.sequence
    engine.state.instruments = { ...state.instruments }
    this.engines.set(account.id, engine)
    account.mode = mode
    account.state = engine.state
    account.startingBalance = account.startingBalance
    this.autoAligned = true
    this.commit()
    return true
  }

  updatePreferences(patch: Partial<TradingPreferences>) {
    this.preferences = { ...this.preferences, ...patch }
    this.commit()
  }

  // -- queries -------------------------------------------------------------

  activeAccount() {
    return this.accountFor(this.activeId)
  }

  snapshot(id = this.activeId): AccountSnapshot | undefined {
    return this.engineFor(id)?.snapshot()
  }

  orders(id = this.activeId): Order[] {
    return this.accountFor(id)?.state.orders.slice().reverse() ?? []
  }

  fills(id = this.activeId, limit = blotterLimit): Fill[] {
    const fills = this.accountFor(id)?.state.fills ?? []
    return fills.slice(-limit).reverse()
  }

  positions(id = this.activeId): PositionView[] {
    return this.engineFor(id)?.positionViews() ?? []
  }

  equity(id = this.activeId) {
    return this.accountFor(id)?.state.equity ?? []
  }

  // -- trading -------------------------------------------------------------

  /** Places an order against the active account. */
  place(request: Omit<PlaceRequest, 'instrument'> & { instrument: Instrument | InstrumentSnapshot }): OrderResult | undefined {
    const engine = this.engineFor()
    if (!engine) return undefined
    const snapshot = normaliseInstrument(request.instrument)
    const result = engine.place({ ...request, instrument: snapshot })
    this.commit()
    return result
  }

  /** Pre-trade estimate for the active account (fees, margin, max size). */
  estimate(request: Omit<PlaceRequest, 'instrument'> & { instrument: Instrument | InstrumentSnapshot }) {
    const engine = this.engineFor()
    if (!engine) return undefined
    return engine.estimate({ ...request, instrument: normaliseInstrument(request.instrument) })
  }

  cancel(orderId: string, reason = 'Cancelled by user.') {
    const engine = this.engineFor()
    if (!engine) return undefined
    const order = engine.cancel(orderId, reason)
    this.commit()
    return order
  }

  cancelAll(marketKey?: string) {
    const engine = this.engineFor()
    if (!engine) return []
    const cancelled = engine.cancelAll(marketKey)
    this.commit()
    return cancelled
  }

  modify(orderId: string, patch: ModifyRequest) {
    const engine = this.engineFor()
    if (!engine) return undefined
    const result = engine.modify(orderId, patch)
    this.commit()
    return result
  }

  closePosition(positionId: string, fraction = 1) {
    const engine = this.engineFor()
    if (!engine) return undefined
    const result = engine.closePosition(positionId, fraction)
    this.commit()
    return result
  }

  reversePosition(positionId: string) {
    const engine = this.engineFor()
    if (!engine) return undefined
    const result = engine.reversePosition(positionId)
    this.commit()
    return result
  }

  applyFunding(point: FundingPoint, id = this.activeId) {
    const engine = this.engineFor(id)
    if (!engine) return []
    const created = engine.applyFunding(point)
    if (created.length) this.commit()
    return created
  }

  // -- price feeds ---------------------------------------------------------

  /**
   * Feeds a live price point into a **live** account.
   *
   * Replay accounts are deliberately ignored: a practice session must never be
   * moved by a live market print.
   */
  onTick(instrument: Instrument | InstrumentSnapshot, point: PricePoint, id = this.activeId) {
    const account = this.accountFor(id)
    if (!account || account.kind !== 'live') return false
    const engine = this.engineFor(id)
    if (!engine) return false
    const changed = engine.tick(normaliseInstrument(instrument), point)
    if (changed) this.markDirty()
    return changed
  }

  /** Feeds mark/mid observations without triggering order matching. */
  observeMark(instrument: Instrument | InstrumentSnapshot, point: PricePoint, id = this.activeId) {
    const account = this.accountFor(id)
    if (!account || account.kind !== 'live') return false
    const engine = this.engineFor(id)
    if (!engine) return false
    engine.observeMark(normaliseInstrument(instrument), point)
    this.bump()
    return true
  }

  /** Derives a last-trade point from a market statistics update. */
  observeStats(instrument: Instrument | InstrumentSnapshot, stats: MarketStats, id = this.activeId) {
    const account = this.accountFor(id)
    if (!account || account.kind !== 'live') return false
    const engine = this.engineFor(id)
    if (!engine) return false
    const snapshot = normaliseInstrument(instrument)
    const last = stats.price ?? stats.markPrice ?? stats.midPrice
    const source: PricePoint['source'] =
      stats.price !== undefined ? 'last' : stats.markPrice !== undefined ? 'mark' : 'mid'
    if (last !== undefined && Number.isFinite(last) && last > 0)
      engine.tick(snapshot, { time: stats.updatedAt, price: last, source })
    if (stats.markPrice !== undefined && Number.isFinite(stats.markPrice))
      engine.observeMark(snapshot, { time: stats.updatedAt, price: stats.markPrice, source: 'mark' })
    this.markDirty()
    return true
  }

  // -- replay --------------------------------------------------------------

  /** Candidate replay account for the active practice session. */
  activeReplayAccount() {
    const current = this.activeAccount()
    if (current?.kind === 'replay') return current
    return this.replayAccounts.at(-1)
  }

  /** Creates a dedicated replay account for a practice session. */
  beginReplaySession(input: {
    marketKey: string
    interval: string
    through: number
    startingBalance?: number
    currency?: AccountCurrency
    mode?: AccountMode
  }) {
    const sessionId = crypto.randomUUID()
    const account = this.createAccount({
      kind: 'replay',
      mode: input.mode ?? (this.preferences.defaultMode),
      currency: input.currency ?? this.preferences.defaultCurrency,
      startingBalance: input.startingBalance ?? this.preferences.defaultBalance,
      replay: newReplayRef({
        sessionId,
        marketKey: input.marketKey,
        interval: input.interval,
        through: input.through,
      }),
    })
    return account
  }

  /**
   * Starts a replay practice session from a completely clean slate.
   *
   * Any previous practice session is archived first, then its ledger (fills,
   * orders, funding, equity samples) and every cached price is cleared and the
   * simulation clock is returned to zero. The new cursor is anchored at
   * `through` afterwards. A restarted session therefore owns no position, no
   * pending order and no price from a later point in history.
   */
  startReplaySession(input: {
    marketKey: string
    interval: string
    through: number
    startingBalance?: number
    currency?: AccountCurrency
    mode?: AccountMode
  }) {
    const previous = this.activeReplayAccount()
    let account: PaperAccount
    if (previous) {
      if (previous.state.fills.length > 0 || previous.state.orders.length > 0)
        this.finishReplaySession('Restarted replay session')
      this.resetAccount(previous.id, previous.startingBalance, true)
      account = previous
    } else {
      account = this.createAccount({
        kind: 'replay',
        mode: input.mode ?? this.preferences.defaultMode,
        currency: input.currency ?? this.preferences.defaultCurrency,
        startingBalance: input.startingBalance ?? this.preferences.defaultBalance,
      })
    }
    account.replay = newReplayRef({
      sessionId: crypto.randomUUID(),
      marketKey: input.marketKey,
      interval: input.interval,
      through: input.through,
    })
    account.updatedAt = Date.now()
    this.activeId = account.id
    this.commit()
    return account
  }

  /** Advances a replay account by completed candles, and by nothing else. */
  advanceReplay(bars: PriceBar[], instrument: Instrument | InstrumentSnapshot, id = this.activeId) {
    const account = this.accountFor(id)
    if (!account || account.kind !== 'replay') return 0
    const engine = this.engineFor(id)
    if (!engine) return 0
    const snapshot = normaliseInstrument(instrument)
    let applied = 0
    for (const bar of bars) if (engine.advance(snapshot, bar)) applied += 1
    if (applied) {
      if (account.replay) {
        account.replay.cursor = Math.max(account.replay.cursor, engine.state.clock)
        account.replay.marketKey = snapshot.key
      }
      this.commit()
    }
    return applied
  }

  /**
   * Anchors a replay account's simulation clock to the replay cursor.
   *
   * Seeding a session advances the engine over already-completed candles; this
   * pins the clock to the cursor so no later candle is ever processed twice and
   * no earlier one can fill an order.
   */
  setReplayCursor(through: number, id = this.activeId) {
    const account = this.accountFor(id)
    if (!account || account.kind !== 'replay') return false
    const engine = this.engineFor(id)
    if (!engine || !Number.isFinite(through) || through <= 0) return false
    engine.state.clock = Math.max(engine.state.clock, through)
    if (account.replay) account.replay.cursor = engine.state.clock
    this.bump()
    return true
  }

  /** Restarts the active replay with a fresh account at the same cursor. */
  restartReplay(startingBalance?: number) {
    const account = this.activeReplayAccount()
    if (!account) return false
    const cursor = account.replay?.startedAt
    if (!this.resetAccount(account.id, startingBalance, true)) return false
    if (account.replay) account.replay.cursor = cursor ?? account.replay.cursor
    this.commit()
    return true
  }

  /** Archives a finished practice session so it can be reviewed later. */
  finishReplaySession(note = '') {
    const account = this.activeReplayAccount()
    if (!account?.replay) return undefined
    const snapshot = this.snapshot(account.id)
    if (!snapshot) return undefined
    const record: ReplayRecord = {
      id: account.replay.sessionId,
      accountId: account.id,
      accountName: account.name,
      marketKey: account.replay.marketKey,
      instrumentDisplay:
        account.state.instruments[account.replay.marketKey]?.display ?? account.replay.marketKey,
      interval: account.replay.interval,
      startedAt: account.replay.startedAt,
      endedAt: Date.now(),
      cursor: account.replay.cursor,
      startingBalance: account.startingBalance,
      endingEquity: snapshot.equity,
      currency: account.currency,
      mode: account.mode,
      trades: account.state.fills.filter((fill) => fill.kind !== 'entry').length,
      netPnl: snapshot.netPnl,
      netPnlPct: snapshot.netPnlPct,
      notes: note,
    }
    account.replay.endedAt = record.endedAt
    this.replayRecords = [record, ...this.replayRecords.filter((row) => row.id !== record.id)].slice(0, 200)
    this.commit()
    return record
  }

  removeReplayRecord(id: string) {
    this.replayRecords = this.replayRecords.filter((row) => row.id !== id)
    this.commit()
  }

  // -- maintenance ---------------------------------------------------------

  /** Re-imports accounts from storage; used after a backup restore. */
  reload() {
    if (this.pendingWrite) clearTimeout(this.pendingWrite)
    this.pendingWrite = undefined
    this.engines.clear()
    this.accounts = []
    this.load()
  }

  /** Drops a saved backtest run list entry count guard. */
  trimSavedRuns<T>(runs: T[]) {
    return runs.slice(0, maxSavedRuns)
  }

  toJSON() {
    return { accounts: this.accounts, activeId: this.activeId, preferences: this.preferences }
  }
}

function normaliseInstrument(instrument: Instrument | InstrumentSnapshot): InstrumentSnapshot {
  return 'timeframes' in instrument ? instrumentSnapshot(instrument as Instrument) : instrument
}

/** Shared desk for the terminal. */
export const tradingDesk = new TradingDesk()

/** Restores a desk from an untrusted object (backup compatibility tests). */
export function accountFromBackup(value: unknown) {
  return parseAccount(value)
}
