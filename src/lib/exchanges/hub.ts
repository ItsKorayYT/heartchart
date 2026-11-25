import { providers } from '.'
import {
  exchangeIds,
  type ExchangeId,
  type CandlePage,
  type ExchangeFeed,
  type ExchangeProvider,
  type FeedState,
  type Instrument,
  type MarketKey,
  type MarketStats,
  type OrderBook,
  type Trade,
} from './types'
import { hyperliquidIntervals } from './common'
import { hyperliquidPerpKey, parseMarketKey } from './identity'
import { read, save } from '../storage'
import { durationMs, isInterval, mergeCandles, type Interval, type Candle } from '../market'
import { aggregateCandles, bucketStart, sourceHistoryLimit, timeframeSource } from '../timeframes'

type CandleListener = (bar: Candle) => void

export interface DiscoveryState {
  loading: boolean
  loaded: boolean
  error: string
  updatedAt: number
}

export type HubEvent =
  | { type: 'markets' | 'stats' | 'state'; exchange?: ExchangeId }
  | { type: 'discovery'; exchange: ExchangeId }
  | { type: 'recovered'; exchange: ExchangeId }

export interface HubOptions {
  enabled?: ExchangeId[]
}

export function mergeStats(
  old: MarketStats | undefined,
  patch: MarketStats,
): MarketStats {
  const next: MarketStats = { updatedAt: old?.updatedAt ?? Date.now(), ...old }
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'updatedAt') continue
    if (
      value !== undefined &&
      value !== null &&
      Number.isFinite(value as number)
    )
      (next as unknown as Record<string, number>)[key] = value as number
  }
  if (next.openInterest && next.markPrice)
    next.openInterestValue = next.openInterest * next.markPrice
  else if (next.openInterest && next.price && !next.openInterestValue)
    next.openInterestValue = next.openInterest * next.price
  next.updatedAt = patch.updatedAt || Date.now()
  return next
}

/**
 * Owns exchange providers, lazy discovery, market statistics and one shared
 * feed per exchange. Panes and panels subscribe through this hub so a single
 * instrument/panel never opens its own redundant WebSocket.
 */
export class ExchangeHub {
  readonly providers: Record<ExchangeId, ExchangeProvider> = providers
  enabled = new Set<ExchangeId>(exchangeIds)
  private instruments = new Map<ExchangeId, Instrument[]>()
  private byKey = new Map<MarketKey, Instrument>()
  private stats = new Map<MarketKey, MarketStats>()
  private discovery = new Map<ExchangeId, DiscoveryState>()
  private feeds = new Map<ExchangeId, ExchangeFeed>()
  private states = new Map<ExchangeId, FeedState>()
  private controllers = new Map<ExchangeId, AbortController>()
  private statControllers = new Map<ExchangeId, AbortController>()
  private lastRefresh = new Map<ExchangeId, number>()
  private derivedFeeds = new Map<string, {
    exchange: ExchangeId
    listeners: Set<CandleListener>
    stop: () => void
  }>()
  private historyRequests = new Map<
    string,
    {
      controller: AbortController
      consumers: number
      result: Promise<CandlePage>
    }
  >()
  private closed = false
  onEvent?: (event: HubEvent) => void

  constructor(options: HubOptions = {}) {
    if (options.enabled) this.enabled = new Set(options.enabled)
    for (const id of exchangeIds)
      this.states.set(id, this.enabled.has(id) ? 'Idle' : 'Disabled')
    this.hydrate()
    this.configure([...(options.enabled ?? exchangeIds)])
  }

  /** Restores the last discovery result so charts can load from cache offline. */
  private hydrate() {
    const legacy = read<
      {
        symbol: string
        sizeDecimals?: number
        maxLeverage?: number
        context?: Record<string, string>
      }[]
    >('markets', [])
    if (legacy.length && !this.instruments.get('hyperliquid')?.length) {
      const instruments: Instrument[] = []
      const stats: Record<MarketKey, MarketStats> = {}
      for (const row of legacy) {
        if (!row?.symbol) continue
        const base = row.symbol.split(':').at(-1) ?? row.symbol
        const sizePrecision = Math.max(0, Math.min(12, row.sizeDecimals ?? 5))
        const key = hyperliquidPerpKey(row.symbol)
        instruments.push({
          key,
          exchange: 'hyperliquid',
          type: 'perp',
          symbol: row.symbol,
          base,
          quote: 'USD',
          display: base + '/USD',
          name: base + ' perpetual',
          pricePrecision: -1,
          sizePrecision,
          tickSize: 0,
          stepSize: 10 ** -sizePrecision,
          contractSize: 1,
          maxLeverage: row.maxLeverage,
          fundingIntervalHours: 1,
          timeframes: [...hyperliquidIntervals],
        })
        const ctx = row.context
        const price = Number(ctx?.markPx)
        if (Number.isFinite(price))
          stats[key] = {
            markPrice: price,
            price,
            midPrice: ctx?.midPx ? Number(ctx.midPx) : undefined,
            prevDayPrice: ctx?.prevDayPx ? Number(ctx.prevDayPx) : undefined,
            quoteVolume24h: ctx?.dayNtlVlm ? Number(ctx.dayNtlVlm) : undefined,
            fundingRate: ctx?.funding ? Number(ctx.funding) : undefined,
            openInterest: ctx?.openInterest
              ? Number(ctx.openInterest)
              : undefined,
            openInterestValue:
              ctx?.openInterest && Number.isFinite(price)
                ? Number(ctx.openInterest) * price
                : undefined,
            oraclePrice: ctx?.oraclePx ? Number(ctx.oraclePx) : undefined,
            fundingIntervalHours: 1,
            updatedAt: Date.now(),
          }
      }
      if (instruments.length) {
        this.instruments.set('hyperliquid', instruments)
        for (const [key, value] of Object.entries(stats))
          this.stats.set(key, value)
        save('instruments.hyperliquid', instruments)
        save('stats.hyperliquid', stats)
      }
    }
    for (const id of exchangeIds) {
      const cached = read<Instrument[] | undefined>(
        'instruments.' + id,
        undefined,
      )
      if (cached?.length)
        this.instruments.set(
          id,
          cached.filter((row) => {
            const parsed = parseMarketKey(row.key)
            return (
              parsed?.exchange === id &&
              Array.isArray(row.timeframes) &&
              row.timeframes.every(isInterval)
            )
          }),
        )
      const stats = read<Record<MarketKey, MarketStats>>('stats.' + id, {})
      for (const [key, value] of Object.entries(stats)) {
        const parsed = parseMarketKey(key)
        if (parsed?.exchange === id) this.stats.set(key, value)
      }
    }
  }

  get instrumentList(): Instrument[] {
    return [...this.byKey.values()]
  }

  instrumentsFor(exchange: ExchangeId): Instrument[] {
    return this.instruments.get(exchange) ?? []
  }

  instrument(key: MarketKey): Instrument | undefined {
    return this.byKey.get(key)
  }

  statsFor(key: MarketKey): MarketStats | undefined {
    return this.stats.get(key)
  }

  allStats(): Record<MarketKey, MarketStats> {
    return Object.fromEntries(this.stats)
  }

  discoveryState(exchange: ExchangeId): DiscoveryState {
    return (
      this.discovery.get(exchange) ?? {
        loading: false,
        loaded: false,
        error: '',
        updatedAt: 0,
      }
    )
  }

  state(exchange: ExchangeId): FeedState {
    return this.enabled.has(exchange)
      ? (this.states.get(exchange) ?? 'Idle')
      : 'Disabled'
  }

  configure(enabled: ExchangeId[]) {
    const next = new Set(enabled.filter((id) => exchangeIds.includes(id)))
    if (!next.size) next.add('hyperliquid')
    for (const id of exchangeIds) {
      if (next.has(id) && !this.enabled.has(id)) {
        this.states.set(id, 'Idle')
        this.onEvent?.({ type: 'state', exchange: id })
      }
      if (!next.has(id) && this.enabled.has(id)) {
        this.controllers.get(id)?.abort()
        this.statControllers.get(id)?.abort()
        for (const feed of this.derivedFeeds.values())
          if (feed.exchange === id) feed.stop()
        this.feeds.get(id)?.close()
        this.feeds.delete(id)
        this.states.set(id, 'Disabled')
        this.onEvent?.({ type: 'state', exchange: id })
      }
    }
    this.enabled = next
    this.rebuildIndex()
    this.onEvent?.({ type: 'markets' })
  }

  private rebuildIndex() {
    this.byKey.clear()
    for (const [exchange, list] of this.instruments) {
      if (!this.enabled.has(exchange)) continue
      for (const instrument of list) this.byKey.set(instrument.key, instrument)
    }
  }

  async discover(exchange: ExchangeId, force = false) {
    if (this.closed || !this.enabled.has(exchange)) return
    const current = this.discovery.get(exchange)
    if (current?.loading) return
    if (current?.loaded && !force && Date.now() - current.updatedAt < 300000)
      return
    const controller = new AbortController()
    this.controllers.get(exchange)?.abort()
    this.controllers.set(exchange, controller)
    this.discovery.set(exchange, {
      loading: true,
      loaded: current?.loaded ?? false,
      error: '',
      updatedAt: current?.updatedAt ?? 0,
    })
    this.onEvent?.({ type: 'discovery', exchange })
    try {
      const result = await this.providers[exchange].discover(controller.signal)
      if (controller.signal.aborted || this.closed) return
      this.instruments.set(exchange, result.instruments)
      const keys = new Set(
        result.instruments.map((instrument) => instrument.key),
      )
      for (const key of [...this.stats.keys()])
        if (key.startsWith(exchange + ':') && !keys.has(key))
          this.stats.delete(key)
      for (const [key, value] of Object.entries(result.stats))
        if (keys.has(key))
          this.stats.set(key, mergeStats(this.stats.get(key), value))
      this.lastRefresh.set(exchange, Date.now())
      this.discovery.set(exchange, {
        loading: false,
        loaded: true,
        error: '',
        updatedAt: Date.now(),
      })
      this.rebuildIndex()
      save('instruments.' + exchange, result.instruments)
      save('stats.' + exchange, {
        ...read<Record<MarketKey, MarketStats>>('stats.' + exchange, {}),
        ...Object.fromEntries(
          Object.entries(result.stats).filter(([key]) => keys.has(key)),
        ),
      })
      this.onEvent?.({ type: 'discovery', exchange })
      this.onEvent?.({ type: 'markets', exchange })
      this.onEvent?.({ type: 'stats', exchange })
    } catch (error) {
      if (controller.signal.aborted || this.closed) return
      this.discovery.set(exchange, {
        loading: false,
        loaded: current?.loaded ?? false,
        error: error instanceof Error ? error.message : String(error),
        updatedAt: current?.updatedAt ?? Date.now(),
      })
      this.onEvent?.({ type: 'discovery', exchange })
    }
  }

  async discoverEnabled(force = false) {
    await Promise.all(
      [...this.enabled].map((exchange) => this.discover(exchange, force)),
    )
  }

  /** Discovers only the exchange that owns a market reference. */
  async ensureMarket(key: MarketKey) {
    if (this.byKey.has(key)) return this.byKey.get(key)
    const exchange = key.split(':')[0] as ExchangeId
    if (!this.enabled.has(exchange)) return undefined
    await this.discover(exchange)
    return this.byKey.get(key)
  }

  async refreshStats(keys: MarketKey[], force = false) {
    if (this.closed) return
    const groups = new Map<ExchangeId, Instrument[]>()
    for (const key of new Set(keys)) {
      const instrument = this.byKey.get(key)
      if (!instrument || !this.enabled.has(instrument.exchange)) continue
      const list = groups.get(instrument.exchange) ?? []
      list.push(instrument)
      groups.set(instrument.exchange, list)
    }
    await Promise.all(
      [...groups].map(async ([exchange, list]) => {
        const last = this.lastRefresh.get(exchange) ?? 0
        if (!force && Date.now() - last < 20000) return
        this.lastRefresh.set(exchange, Date.now())
        const controller = new AbortController()
        this.statControllers.get(exchange)?.abort()
        this.statControllers.set(exchange, controller)
        try {
          const result = await this.providers[exchange].stats(
            list,
            controller.signal,
          )
          if (controller.signal.aborted || this.closed) return
          for (const [key, value] of Object.entries(result))
            if (this.byKey.has(key))
              this.stats.set(key, mergeStats(this.stats.get(key), value))
          this.onEvent?.({ type: 'stats', exchange })
        } catch {
          /* keep the last known statistics */
        }
      }),
    )
  }

  async trades(key: MarketKey, limit = 40): Promise<Trade[]> {
    const instrument = this.byKey.get(key)
    if (!instrument) return []
    const provider = this.providers[instrument.exchange]
    if (!provider.capabilities.trades) return []
    const controller = new AbortController()
    try {
      return await provider.trades(instrument, limit, controller.signal)
    } catch {
      return []
    }
  }

  async book(key: MarketKey, limit = 50): Promise<OrderBook | undefined> {
    const instrument = this.byKey.get(key)
    if (!instrument) return undefined
    const provider = this.providers[instrument.exchange]
    if (!provider.capabilities.book) return undefined
    try {
      return await provider.book(
        instrument,
        limit,
        new AbortController().signal,
      )
    } catch {
      return undefined
    }
  }

  private feed(exchange: ExchangeId): ExchangeFeed | undefined {
    if (!this.enabled.has(exchange)) return undefined
    let feed = this.feeds.get(exchange)
    if (feed) return feed
    feed = this.providers[exchange].createFeed({
      state: (state) => {
        this.states.set(exchange, state)
        this.onEvent?.({ type: 'state', exchange })
      },
      recovered: () => this.onEvent?.({ type: 'recovered', exchange }),
    })
    this.feeds.set(exchange, feed)
    return feed
  }

  subscribeCandles(
    key: MarketKey,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const instrument = this.byKey.get(key)
    if (!instrument) return () => {}
    const source = timeframeSource(instrument, interval)
    if (!source) return () => {}
    if (source !== interval)
      return this.subscribeDerived(instrument, interval, source, cb)
    const feed = this.feed(instrument.exchange)
    return feed?.subscribeCandles(instrument, interval, cb) ?? (() => {})
  }

  private subscribeDerived(instrument: Instrument, frame: Interval, source: Interval, cb: CandleListener) {
    const id = JSON.stringify([instrument.key, frame])
    let entry = this.derivedFeeds.get(id)
    if (!entry) {
      const controller = new AbortController()
      const listeners = new Set<CandleListener>()
      let start = bucketStart(Date.now(), frame)
      let rows: Candle[] = []
      const publish = () => {
        const bar = aggregateCandles(rows, frame, source).at(-1)
        if (bar) for (const listener of listeners) listener(bar)
      }
      const unsubscribe = this.subscribeCandles(instrument.key, source, (bar) => {
        const bucket = bucketStart(bar.timestamp, frame)
        if (bucket < start || controller.signal.aborted) return
        if (bucket > start) {
          start = bucket
          rows = []
        }
        rows = mergeCandles(rows, [bar])
        publish()
      })
      entry = {
        exchange: instrument.exchange,
        listeners,
        stop: () => {
          controller.abort()
          unsubscribe()
          listeners.clear()
          this.derivedFeeds.delete(id)
        },
      }
      this.derivedFeeds.set(id, entry)
      const seedStart = start
      const now = Date.now()
      if (now - seedStart < durationMs(source) * sourceHistoryLimit)
        void this.candles(instrument.key, source, seedStart, now, sourceHistoryLimit, controller.signal)
          .then((page) => {
            if (controller.signal.aborted || start !== seedStart) return
            rows = mergeCandles(page.candles, rows)
            publish()
          })
          .catch(() => {})
    }
    const active = entry
    active.listeners.add(cb)
    return () => {
      if (active.listeners.delete(cb) && !active.listeners.size) active.stop()
    }
  }

  private async derivedHistory(instrument: Instrument, frame: Interval, source: Interval,
    start: number, end: number, limit: number, signal: AbortSignal): Promise<CandlePage> {
    const width = durationMs(frame), step = durationMs(source)
    const sourceStart = Math.max(0, bucketStart(Math.max(start, end - width * limit), frame),
      end - step * sourceHistoryLimit + 1)
    const page = await this.candles(instrument.key, source, sourceStart, end, sourceHistoryLimit, signal)
    const now = Date.now()
    const candles = aggregateCandles(page.candles, frame, source, Math.min(now, end))
      .filter((bar) => end >= now - step || bar.timestamp + width <= end)
      .slice(-limit)
    return { ...page, candles, pageSize: Math.floor(page.pageSize * step / width) }
  }

  async candles(
    key: MarketKey,
    interval: Interval,
    start: number,
    end: number,
    limit: number,
    signal: AbortSignal,
  ) {
    const instrument = this.byKey.get(key)
    if (!instrument) return { candles: [], hasMore: false, pageSize: 0 }
    const source = timeframeSource(instrument, interval)
    if (!source) return { candles: [], hasMore: false, pageSize: 0 }
    signal.throwIfAborted()
    const id = JSON.stringify([key, interval, start, end, limit])
    let request = this.historyRequests.get(id)
    if (!request) {
      const controller = new AbortController()
      const result = source === interval
        ? this.providers[instrument.exchange].candles({ instrument, interval, start, end, limit }, controller.signal)
        : this.derivedHistory(instrument, interval, source, start, end, limit, controller.signal)
      request = { controller, consumers: 0, result }
      this.historyRequests.set(id, request)
    }
    const shared = request
    shared.consumers++
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--shared.consumers === 0) {
        if (this.historyRequests.get(id) === shared)
          this.historyRequests.delete(id)
        shared.controller.abort()
      }
    }
    signal.addEventListener('abort', release, { once: true })
    try {
      return await shared.result
    } finally {
      signal.removeEventListener('abort', release)
      release()
    }
  }

  subscribeTrades(key: MarketKey, cb: (trades: Trade[]) => void) {
    const instrument = this.byKey.get(key)
    if (!instrument) return () => {}
    const feed = this.feed(instrument.exchange)
    return feed?.subscribeTrades(instrument, cb) ?? (() => {})
  }

  subscribeBook(key: MarketKey, cb: (book: OrderBook) => void) {
    const instrument = this.byKey.get(key)
    if (!instrument) return () => {}
    const feed = this.feed(instrument.exchange)
    return feed?.subscribeBook(instrument, cb) ?? (() => {})
  }

  subscribeStats(key: MarketKey, cb: (stats: MarketStats) => void) {
    const instrument = this.byKey.get(key)
    if (!instrument) return () => {}
    const feed = this.feed(instrument.exchange)
    return feed?.subscribeStats(instrument, cb) ?? (() => {})
  }

  reconnect(exchange: ExchangeId) {
    const feed = this.feeds.get(exchange)
    if (feed) feed.reconnect()
    if (!feed || feed.state === 'Idle') {
      void this.discover(exchange, true)
    }
  }

  reconnectAll() {
    for (const exchange of this.enabled) this.reconnect(exchange)
  }

  close() {
    this.closed = true
    for (const feed of this.derivedFeeds.values()) feed.stop()
    for (const request of this.historyRequests.values())
      request.controller.abort()
    this.historyRequests.clear()
    for (const controller of this.controllers.values()) controller.abort()
    for (const controller of this.statControllers.values()) controller.abort()
    for (const feed of this.feeds.values()) feed.close()
    this.feeds.clear()
  }
}
