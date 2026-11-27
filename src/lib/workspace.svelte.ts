import {
  ExchangeHub,
  mergeStats,
  type DiscoveryState,
} from './exchanges/hub'
import {
  exchangeIds,
  type ExchangeId,
  type FeedState,
  type Instrument,
  type MarketKey,
  type MarketStats,
  type Trade,
} from './exchanges/types'
import { isSyntheticKey, parseMarketKey } from './exchanges/identity'

export interface SessionOptions {
  market: MarketKey
  enabled: Record<ExchangeId, boolean>
  batch: number
}

const enabledList = (options: SessionOptions): ExchangeId[] =>
  exchangeIds.filter((id) => options.enabled[id] !== false)

export const EMPTY_DISCOVERY: DiscoveryState = {
  loading: false,
  loaded: false,
  error: '',
  updatedAt: 0,
}

/**
 * Reactive facade over the exchange hub. One session per terminal; every pane
 * and sidebar panel subscribes through it.
 */
export class MarketSession {
  readonly hub: ExchangeHub
  markets = $state.raw<Instrument[]>([])
  stats = $state.raw<Record<MarketKey, MarketStats>>({})
  states = $state.raw<Record<ExchangeId, FeedState>>(
    Object.fromEntries(
      exchangeIds.map((id) => [id, 'Idle' as FeedState]),
    ) as Record<ExchangeId, FeedState>,
  )
  discoveries = $state.raw<Record<ExchangeId, DiscoveryState>>(
    Object.fromEntries(
      exchangeIds.map((id) => [id, EMPTY_DISCOVERY]),
    ) as Record<ExchangeId, DiscoveryState>,
  )
  activeKey = $state('')
  context = $state.raw<MarketStats>()
  trades = $state.raw<Trade[]>([])
  updated = $state(0)
  revisions = $state<Record<ExchangeId, number>>(
    Object.fromEntries(exchangeIds.map((id) => [id, 0])) as Record<
      ExchangeId,
      number
    >,
  )

  private options: SessionOptions
  private stops: (() => void)[] = []
  private pendingKey = ''
  private tracked: MarketKey[] = []
  private nextContext?: MarketStats
  private nextTrades: Trade[] = []
  private batchTimer?: ReturnType<typeof setInterval>
  private pollTimer?: ReturnType<typeof setInterval>
  private discoveryTimer?: ReturnType<typeof setInterval>
  private closed = false
  private lastStates = new Map<ExchangeId, FeedState>()
  /** Providers that have actually been used; only these refresh in the background. */
  private touched = new Set<ExchangeId>()

  constructor(options: SessionOptions) {
    this.options = { ...options, enabled: { ...options.enabled } }
    this.hub = new ExchangeHub({ enabled: enabledList(options) })
    this.hub.onEvent = (event) => this.handle(event)
    this.syncStates()
    this.markets = this.hub.instrumentList
    this.stats = this.hub.allStats()
    this.setBatch(options.batch)
    this.pollTimer = setInterval(() => {
      if (navigator.onLine === false) return
      const keys = [...this.tracked, this.activeKey].filter(Boolean)
      if (keys.length) void this.hub.refreshStats(keys)
    }, 30000)
    // Only providers the user has actually touched are re-discovered. This keeps
    // fifteen enabled exchanges from downloading their full catalogues every
    // five minutes while still refreshing live coverage.
    this.discoveryTimer = setInterval(() => {
      if (navigator.onLine === false) return
      for (const exchange of this.touched) void this.hub.discover(exchange)
    }, 300000)
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', this.handleOnline)
    }
    const preferred = parseMarketKey(options.market)?.exchange
    const initial = preferred && this.hub.enabled.has(preferred) ? preferred : 'hyperliquid'
    this.touched.add(initial)
    void this.hub.discover(initial)
    if (options.market) this.select(options.market)
  }

  private handleOnline = () => {
    if (this.closed) return
    void this.hub.recoverOnline()
    const keys = [...this.tracked, this.activeKey].filter(Boolean)
    if (keys.length) void this.hub.refreshStats(keys, true)
  }

  get activeInstrument(): Instrument | undefined {
    return this.hub.instrument(this.activeKey)
  }

  get activeExchange(): ExchangeId | undefined {
    return parseMarketKey(this.activeKey)?.exchange
  }

  get state(): FeedState {
    const exchange = this.activeExchange
    return exchange ? (this.states[exchange] ?? 'Idle') : 'Idle'
  }

  get connected() {
    return this.state === 'Connected'
  }

  stateFor(exchange: ExchangeId): FeedState {
    return this.states[exchange] ?? 'Idle'
  }

  statsFor(key: MarketKey): MarketStats | undefined {
    return this.stats[key] ?? this.hub.statsFor(key)
  }

  instrument(key: MarketKey): Instrument | undefined {
    return this.hub.instrument(key)
  }

  setBatch(delay: number) {
    clearInterval(this.batchTimer)
    this.batchTimer = setInterval(() => this.flush(), Math.max(80, delay))
  }

  configure(options: SessionOptions) {
    const before = enabledList(this.options).join(',')
    const batch = this.options.batch
    this.options = { ...options, enabled: { ...options.enabled } }
    if (batch !== options.batch) this.setBatch(options.batch)
    const after = enabledList(options).join(',')
    if (before !== after) {
      this.hub.configure(enabledList(options))
      this.markets = this.hub.instrumentList
      this.stats = this.hub.allStats()
      this.syncStates()
      for (const id of exchangeIds)
        if (options.enabled[id] !== false) void this.hub.discover(id)
      if (this.activeExchange && !this.hub.enabled.has(this.activeExchange))
        this.select(this.activeKey, true)
    }
  }

  ensureDiscovery(exchange?: ExchangeId) {
    if (exchange) {
      this.touched.add(exchange)
      void this.hub.discover(exchange)
    } else {
      for (const id of exchangeIds)
        if (this.hub.enabled.has(id)) this.touched.add(id)
      void this.hub.discoverEnabled()
    }
  }

  track(keys: MarketKey[]) {
    this.tracked = [...new Set(keys.filter(Boolean))]
    void this.hub.refreshStats(this.tracked)
  }

  select(key: MarketKey, force = false) {
    if (!key) return
    if (!force && key === this.activeKey && this.stops.length) return
    this.stops.forEach((stop) => stop())
    this.stops = []
    this.activeKey = key
    this.context = undefined
    this.nextContext = undefined
    this.trades = []
    this.nextTrades = []
    if (isSyntheticKey(key)) {
      this.pendingKey = ''
      void this.hub.ensureMarket(key)
      return
    }
    const instrument = this.hub.instrument(key)
    if (!instrument) {
      this.pendingKey = key
      void this.hub.ensureMarket(key)
      return
    }
    this.pendingKey = ''
    if (!this.hub.enabled.has(instrument.exchange)) return
    this.touched.add(instrument.exchange)
    this.stops.push(
      this.hub.subscribeStats(key, (stats) => {
        if (this.activeKey !== key) return
        this.nextContext = mergeStats(this.nextContext ?? this.context, stats)
      }),
    )
    this.stops.push(
      this.hub.subscribeTrades(key, (rows) => {
        if (this.activeKey !== key) return
        this.nextTrades.push(...rows)
      }),
    )
    void this.hub.refreshStats([key], true)
    const provider = this.hub.providers[instrument.exchange]
    if (provider.capabilities.trades)
      void this.hub.trades(key, 40).then((rows) => {
        if (this.activeKey === key && rows.length) this.nextTrades.push(...rows)
      })
    const stored = this.hub.statsFor(key)
    if (stored) this.context = stored
  }

  reconnect(exchange: ExchangeId) {
    this.hub.reconnect(exchange)
    if (exchange === this.activeExchange && this.activeKey)
      void this.hub.refreshStats([this.activeKey], true)
  }

  /** Forces mounted charts of one exchange (or the active one) to reload history. */
  reload(exchange: ExchangeId | undefined = this.activeExchange) {
    if (!exchange) return
    this.revisions = {
      ...this.revisions,
      [exchange]: (this.revisions[exchange] ?? 0) + 1,
    }
  }

  retryDiscovery(exchange?: ExchangeId) {
    if (exchange) {
      this.touched.add(exchange)
      void this.hub.retryProvider(exchange)
    } else {
      void this.hub.retryFailed()
    }
  }

  reconnectAll() {
    this.hub.reconnectAll()
  }

  close() {
    this.closed = true
    clearInterval(this.batchTimer)
    clearInterval(this.pollTimer)
    clearInterval(this.discoveryTimer)
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('online', this.handleOnline)
    }
    this.stops.forEach((stop) => stop())
    this.hub.close()
  }

  private syncStates() {
    this.states = Object.fromEntries(
      exchangeIds.map((id) => [id, this.hub.state(id)]),
    ) as Record<ExchangeId, FeedState>
    for (const id of exchangeIds) this.lastStates.set(id, this.hub.state(id))
    this.discoveries = Object.fromEntries(
      exchangeIds.map((id) => [id, this.hub.discoveryState(id)]),
    ) as Record<ExchangeId, DiscoveryState>
  }

  private handle(event: import('./exchanges/hub').HubEvent) {
    if (this.closed) return
    if (event.type === 'markets') {
      this.markets = this.hub.instrumentList
      if (this.pendingKey && this.hub.instrument(this.pendingKey)) {
        const key = this.pendingKey
        this.pendingKey = ''
        this.activeKey = ''
        this.select(key, true)
      }
    } else if (event.type === 'stats') {
      this.stats = this.hub.allStats()
      if (this.activeKey) {
        const stats = this.hub.statsFor(this.activeKey)
        if (stats)
          this.nextContext = mergeStats(this.nextContext ?? this.context, stats)
      }
    } else if (event.type === 'state') {
      const exchange = event.exchange
      if (exchange) {
        const previous = this.lastStates.get(exchange)
        const next = this.hub.state(exchange)
        if (
          next === 'Connected' &&
          (previous === 'Offline' || previous === 'Reconnecting')
        ) {
          this.reload(exchange)
          if (this.activeKey) void this.hub.refreshStats([this.activeKey], true)
        }
        this.lastStates.set(exchange, next)
      }
      this.syncStates()
    } else if (event.type === 'discovery') {
      this.discoveries = {
        ...this.discoveries,
        [event.exchange]: this.hub.discoveryState(event.exchange),
      }
    } else if (event.type === 'recovered') {
      this.reload(event.exchange)
      if (this.activeKey) void this.hub.refreshStats([this.activeKey], true)
    }
  }

  private flush() {
    let changed = false
    if (this.nextContext) {
      this.context = this.nextContext
      if (this.activeKey)
        this.stats = {
          ...this.stats,
          [this.activeKey]: this.nextContext,
        }
      this.nextContext = undefined
      changed = true
    }
    if (this.nextTrades.length) {
      const rows = new Map(this.trades.map((trade) => [trade.id, trade]))
      for (const trade of this.nextTrades) rows.set(trade.id, trade)
      this.nextTrades = []
      this.trades = [...rows.values()]
        .sort((a, b) => b.time - a.time)
        .slice(0, 80)
      changed = true
    }
    if (changed) this.updated = Date.now()
  }
}
