import { admittedIds, providerFor, providers } from '.'
import {
  hasLiveChannels,
  type AssetClass,
  type DataLatency,
  type ExchangeId,
  type CandlePage,
  type ExchangeFeed,
  type FeedState,
  type Instrument,
  type MarketKey,
  type MarketStats,
  type OrderBook,
  type ReferencePoint,
  type Trade,
} from './types'
import {
  exchangeMeta,
  isSyntheticKey,
  parseMarketKey,
} from './identity'
import { read, save } from '../storage'
import { durationMs, intervals, isInterval, mergeCandles, type Interval, type Candle } from '../market'
import {
  aggregateAnchoredCandles,
  aggregateForInstrument,
  anchoredBucketStart,
  bucketStart,
  sourceHistoryLimit,
  timeframeSource,
  type AnchorResolver,
} from '../timeframes'
import { calendarFor, sessionAnchorAt } from '../sessions'
import { joinSynthetic, syntheticCandle, syntheticLabel, type SyntheticDefinition } from '../synthetics'
import { AnalyticsHistory, type AnalyticsMetric, type AnalyticsWindow } from '../analytics'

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
  const reference = next.markPrice ?? next.price
  if (patch.openInterestValue === undefined && next.openInterest !== undefined && reference !== undefined &&
    (next.openInterestValue === undefined || patch.markPrice !== undefined || patch.price !== undefined || patch.openInterest !== undefined))
    next.openInterestValue = next.openInterest * reference
  next.updatedAt = patch.updatedAt || Date.now()
  return next
}

/**
 * Owns exchange providers, lazy discovery, market statistics and one shared
 * feed per exchange. Panes and panels subscribe through this hub so a single
 * instrument/panel never opens its own redundant WebSocket.
 */
export class ExchangeHub {
  readonly providers = providers
  private allowed = new Set<ExchangeId>()

  get enabled(): ReadonlySet<ExchangeId> {
    return this.allowed
  }
  private instruments = new Map<ExchangeId, Instrument[]>()
  private byKey = new Map<MarketKey, Instrument>()
  /** Instruments resolved on demand (provider search, saved workspaces). */
  private extras = new Map<ExchangeId, Map<MarketKey, Instrument>>()
  private synthetics = new Map<MarketKey, SyntheticDefinition>()
  private stats = new Map<MarketKey, MarketStats>()
  private discovery = new Map<ExchangeId, DiscoveryState>()
  private feeds = new Map<ExchangeId, ExchangeFeed>()
  private states = new Map<ExchangeId, FeedState>()
  private controllers = new Map<ExchangeId, AbortController>()
  private moreControllers = new Map<ExchangeId, AbortController>()
  private secondaryLoadedAt = new Map<ExchangeId, number>()
  private statControllers = new Map<ExchangeId, AbortController>()
  private lastRefresh = new Map<ExchangeId, number>()
  private derivedFeeds = new Map<string, {
    exchanges: ExchangeId[]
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
  private analytics = new AnalyticsHistory()
  private references = new AnalyticsHistory<ReferencePoint>()
  private closed = false
  onEvent?: (event: HubEvent) => void

  constructor(options: HubOptions = {}) {
    this.allowed = new Set((options.enabled ?? admittedIds).filter((id) => !!providerFor(id)))
    for (const id of admittedIds)
      this.states.set(id, this.enabled.has(id) ? 'Idle' : 'Disabled')
    this.hydrate()
    this.configure([...(options.enabled ?? admittedIds)])
  }

  /** Restores the last discovery result so charts can load from cache offline. */
  private hydrate() {
    for (const id of admittedIds) {
      if (providerFor(id)?.capabilities.references) continue
      const cached = read<Instrument[]>('instruments.' + id, [])
      if (Array.isArray(cached))
        this.instruments.set(
          id,
          cached.filter((row) => {
            const parsed = parseMarketKey(row?.key)
            return (
              parsed?.exchange === id && row.exchange === id && parsed.type === row.type &&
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
    return this.enabled.has(exchange) ? this.instruments.get(exchange) ?? [] : []
  }

  instrument(key: MarketKey): Instrument | undefined {
    const synthetic = this.synthetics.get(key)
    if (!synthetic) return this.byKey.get(key)
    const a = this.byKey.get(synthetic.a), b = this.byKey.get(synthetic.b)
    if (!a || !b || a.features?.candles === false || b.features?.candles === false) return
    const utc = a.exchange !== b.exchange
    const timeframes = [...new Set<Interval>([...intervals, ...a.timeframes, ...b.timeframes])]
      .filter((frame) => timeframeSource(a, frame, utc) && timeframeSource(b, frame, utc))
    return {
      key, exchange: a.exchange, type: a.type, symbol: syntheticLabel(synthetic, a, b),
      base: a.base, quote: '', display: syntheticLabel(synthetic, a, b), name: 'Synthetic close-based series',
      pricePrecision: synthetic.operation === 'ratio' ? 8 : 4, sizePrecision: 0,
      tickSize: 0, stepSize: 0, contractSize: 1, timeframes, synthetic,
    }
  }

  configureSynthetics(definitions: SyntheticDefinition[]) {
    this.synthetics = new Map(definitions.map((value) => [value.key, value]))
    this.onEvent?.({ type: 'markets' })
  }

  statsFor(key: MarketKey): MarketStats | undefined {
    return this.byKey.has(key) ? this.stats.get(key) : undefined
  }

  allStats(): Record<MarketKey, MarketStats> {
    return Object.fromEntries([...this.stats].filter(([key]) => this.byKey.has(key)))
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
    const next = new Set(enabled.filter((id) => admittedIds.includes(id)))
    for (const id of admittedIds) {
      if (next.has(id) && !this.enabled.has(id)) {
        this.states.set(id, 'Idle')
        this.onEvent?.({ type: 'state', exchange: id })
      }
      if (!next.has(id) && this.enabled.has(id)) {
        this.controllers.get(id)?.abort()
        this.moreControllers.get(id)?.abort()
        this.statControllers.get(id)?.abort()
        for (const feed of this.derivedFeeds.values())
          if (feed.exchanges.includes(id)) feed.stop()
        this.feeds.get(id)?.close()
        this.feeds.delete(id)
        this.states.set(id, 'Disabled')
        this.onEvent?.({ type: 'state', exchange: id })
      }
    }
    this.allowed = next
    this.rebuildIndex()
    this.onEvent?.({ type: 'markets' })
  }

  private rebuildIndex() {
    this.byKey.clear()
    for (const [exchange, list] of this.instruments) {
      if (!this.enabled.has(exchange)) continue
      for (const instrument of list) this.byKey.set(instrument.key, instrument)
    }
    for (const [exchange, list] of this.extras) {
      if (!this.enabled.has(exchange)) continue
      for (const instrument of list.values())
        this.byKey.set(instrument.key, instrument)
    }
  }

  /**
   * Adds an instrument that was resolved outside discovery (provider search or
   * a restored workspace) so charts, statistics and subscriptions can use it.
   */
  registerInstrument(instrument: Instrument) {
    if (!this.enabled.has(instrument.exchange) || !this.admitsInstrument(instrument, instrument.exchange)) return
    const list = this.extras.get(instrument.exchange) ?? new Map()
    list.set(instrument.key, instrument)
    this.extras.set(instrument.exchange, list)
    if (this.enabled.has(instrument.exchange)) {
      this.byKey.set(instrument.key, instrument)
      this.onEvent?.({ type: 'markets', exchange: instrument.exchange })
    }
  }

  private admitsInstrument(instrument: Instrument, exchange: ExchangeId) {
    const parsed = parseMarketKey(instrument?.key)
    return !!providerFor(exchange) && instrument?.exchange === exchange &&
      parsed?.exchange === exchange && parsed.type === instrument.type
  }

  async discover(exchange: ExchangeId, force = false) {
    const provider = providerFor(exchange)
    if (!provider || this.closed || !this.enabled.has(exchange)) return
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
      const discovered = await provider.discover(controller.signal)
      if (controller.signal.aborted || this.closed) return
      const result = {
        ...discovered,
        instruments: discovered.instruments.filter((row) => this.admitsInstrument(row, exchange)),
      }
      // Keep on-demand instruments that were resolved before this refresh, and
      // keep a provider's secondary instruments (HIP-3) while they refresh in
      // the background instead of briefly dropping them from the UI.
      const extra = this.extras.get(exchange)
      const previous = provider.discoverMore
        ? (this.instruments.get(exchange) ?? []).filter(
            (instrument) =>
              !result.instruments.some((row) => row.key === instrument.key),
          )
        : []
      const merged = [
        ...result.instruments,
        ...previous,
        ...(extra?.size
          ? [...extra.values()].filter(
              (instrument) =>
                !result.instruments.some((row) => row.key === instrument.key) &&
                !previous.some((row) => row.key === instrument.key),
            )
          : []),
      ]
      this.instruments.set(exchange, merged)
      const keys = new Set(
        merged.map((instrument) => instrument.key),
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
      if (!provider.capabilities.references) {
        save('instruments.' + exchange, result.instruments)
        save('stats.' + exchange, {
          ...read<Record<MarketKey, MarketStats>>('stats.' + exchange, {}),
          ...Object.fromEntries(
            Object.entries(result.stats).filter(([key]) => keys.has(key)),
          ),
        })
      }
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

  /**
   * Loads secondary instrument groups (e.g. Hyperliquid HIP-3 namespaces).
   *
   * Kept out of the boot path on purpose: a builder-deployed DEX fan-out costs a
   * dozen info requests, and doing that on every page load triggers venue rate
   * limits. Market search and explicit refreshes call this instead.
   */
  async ensureSecondary(force = false) {
    if (this.closed) return
    const targets = [...this.enabled].filter(
      (exchange) => !!providerFor(exchange)?.discoverMore,
    )
    await Promise.all(
      targets.map(async (exchange) => {
        const last = this.secondaryLoadedAt.get(exchange) ?? 0
        if (!force && Date.now() - last < 300_000) return
        if (this.moreControllers.has(exchange)) return
        const controller = new AbortController()
        this.moreControllers.set(exchange, controller)
        try {
          await this.discoverSecondary(exchange, controller)
          this.secondaryLoadedAt.set(exchange, Date.now())
        } finally {
          this.moreControllers.delete(exchange)
        }
      }),
    )
  }

  /** Merges a provider's secondary instrument groups (HIP-3 namespaces, …). */
  private async discoverSecondary(
    exchange: ExchangeId,
    controller: AbortController,
  ) {
    const provider = providerFor(exchange)
    if (!provider?.discoverMore) return
    try {
      const extra = await provider.discoverMore(controller.signal)
      if (controller.signal.aborted || this.closed || !this.enabled.has(exchange))
        return
      const current = this.instruments.get(exchange) ?? []
      const keys = new Set(current.map((instrument) => instrument.key))
      const merged = [
        ...current,
        ...extra.instruments.filter((instrument) => !keys.has(instrument.key) && this.admitsInstrument(instrument, exchange)),
      ]
      this.instruments.set(exchange, merged)
      const admittedKeys = new Set(merged.map((row) => row.key))
      for (const [key, value] of Object.entries(extra.stats))
        if (admittedKeys.has(key)) this.stats.set(key, mergeStats(this.stats.get(key), value))
      this.rebuildIndex()
      save('instruments.' + exchange, merged)
      this.onEvent?.({ type: 'markets', exchange })
      this.onEvent?.({ type: 'stats', exchange })
    } catch {
      /* Secondary groups are optional; failures never break main data. */
    }
  }

  /**
   * Discovers every enabled provider with bounded concurrency so opening the
   * global market search does not fire twenty multi-megabyte requests at once.
   */
  async discoverEnabled(force = false) {
    const queue = [...this.enabled]
    const workers = Math.max(1, Math.min(4, queue.length))
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const exchange = queue.shift()
          if (!exchange) return
          await this.discover(exchange, force)
        }
      }),
    )
  }

  /** Discovers only the exchange that owns a market reference. */
  async ensureMarket(key: MarketKey) {
    if (isSyntheticKey(key)) {
      const definition = this.synthetics.get(key)
      if (!definition) return
      if ([definition.a, definition.b].some((leg) => {
        const exchange = parseMarketKey(leg)?.exchange
        return !exchange || !this.enabled.has(exchange) || !providerFor(exchange)?.capabilities.candles
      })) return
      await Promise.all([this.ensureMarket(definition.a), this.ensureMarket(definition.b)])
      return this.instrument(key)
    }
    if (this.byKey.has(key)) return this.byKey.get(key)
    const exchange = parseMarketKey(key)?.exchange
    const provider = providerFor(exchange)
    if (!exchange || !provider || !this.enabled.has(exchange)) return undefined
    await this.discover(exchange)
    if (this.byKey.has(key)) return this.byKey.get(key)
    // Large catalogues are searched instead of downloaded; reconstruct the
    // instrument from its key when the provider supports it.
    const resolve = provider.resolve
    if (resolve) {
      try {
        const instrument = await resolve.call(
          provider,
          key,
          new AbortController().signal,
        )
        if (instrument?.key === key && this.enabled.has(exchange) && this.admitsInstrument(instrument, exchange)) {
          this.registerInstrument(instrument)
          return instrument
        }
      } catch {
        /* fall through to the discovery error state */
      }
    }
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
        const provider = providerFor(exchange)
        if (!provider) return
        const last = this.lastRefresh.get(exchange) ?? 0
        if (!force && Date.now() - last < 20000) return
        this.lastRefresh.set(exchange, Date.now())
        const controller = new AbortController()
        this.statControllers.get(exchange)?.abort()
        this.statControllers.set(exchange, controller)
        try {
          const result = await provider.stats(
            list,
            controller.signal,
          )
          if (controller.signal.aborted || this.closed) return
          for (const [key, value] of Object.entries(result))
            if (this.byKey.get(key)?.exchange === exchange)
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
    const provider = providerFor(instrument.exchange)
    if (!provider?.capabilities.trades) return []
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
    const provider = providerFor(instrument.exchange)
    if (!provider?.capabilities.book) return undefined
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
    // Providers without live channels (end-of-day aggregators) must never open
    // a socket just because a chart subscribed.
    const provider = providerFor(exchange)
    if (!provider || !hasLiveChannels(provider.capabilities)) return undefined
    let feed = this.feeds.get(exchange)
    if (feed) return feed
    feed = provider.createFeed({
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
    utc = false,
  ) {
    const instrument = this.instrument(key)
    if (!instrument || instrument.features?.candles === false) return () => {}
    if (instrument.synthetic)
      return this.subscribeSynthetic(instrument.synthetic, interval, cb)
    const source = timeframeSource(instrument, interval, utc)
    if (!source) return () => {}
    if (source !== interval)
      return this.subscribeDerived(instrument, interval, source, cb)
    const feed = this.feed(instrument.exchange)
    return feed?.subscribeCandles(instrument, interval, cb) ?? (() => {})
  }

  private subscribeSynthetic(definition: SyntheticDefinition, frame: Interval, listener: CandleListener) {
    const id = JSON.stringify([definition.key, frame])
    let entry = this.derivedFeeds.get(id)
    if (!entry) {
      const a = this.byKey.get(definition.a), b = this.byKey.get(definition.b)
      if (!a || !b) return () => {}
      const utc = a.exchange !== b.exchange
      const listeners = new Set<CandleListener>()
      const left = new Map<number, Candle>(), right = new Map<number, Candle>()
      const accept = (target: Map<number, Candle>, row: Candle) => {
        target.set(row.timestamp, row)
        if (target.size > 3) target.delete(Math.min(...target.keys()))
        const first = left.get(row.timestamp), second = right.get(row.timestamp)
        const bar = first && second && syntheticCandle(definition, frame, first, second)
        if (bar) for (const callback of listeners) callback(bar)
      }
      const stopLeft = this.subscribeCandles(definition.a, frame, (row) => accept(left, row), utc)
      const stopRight = this.subscribeCandles(definition.b, frame, (row) => accept(right, row), utc)
      entry = {
        exchanges: [a.exchange, b.exchange], listeners,
        stop: () => {
          stopLeft()
          stopRight()
          listeners.clear()
          this.derivedFeeds.delete(id)
        },
      }
      this.derivedFeeds.set(id, entry)
    }
    const active = entry
    active.listeners.add(listener)
    return () => {
      if (active.listeners.delete(listener) && !active.listeners.size) active.stop()
    }
  }

  private async syntheticHistory(definition: SyntheticDefinition, frame: Interval,
    start: number, end: number, limit: number, signal: AbortSignal): Promise<CandlePage> {
    const utc = parseMarketKey(definition.a)?.exchange !== parseMarketKey(definition.b)?.exchange
    const [a, b] = await Promise.all([
      this.candles(definition.a, frame, start, end, limit, signal, utc),
      this.candles(definition.b, frame, start, end, limit, signal, utc),
    ])
    return { candles: joinSynthetic(definition, frame, a.candles, b.candles),
      hasMore: a.hasMore && b.hasMore, pageSize: Math.min(a.pageSize, b.pageSize) }
  }

  private subscribeDerived(instrument: Instrument, frame: Interval, source: Interval, cb: CandleListener) {
    const id = JSON.stringify([instrument.key, frame])
    let entry = this.derivedFeeds.get(id)
    if (!entry) {
      const controller = new AbortController()
      const listeners = new Set<CandleListener>()
      // Session venues anchor buckets to the session open instead of UTC.
      const calendar = calendarFor(instrument)
      const anchor: AnchorResolver | undefined = calendar.continuous
        ? undefined
        : (timestamp) => sessionAnchorAt(calendar, timestamp)
      const bucketAt = (timestamp: number) =>
        anchor
          ? anchoredBucketStart(timestamp, frame, anchor)
          : bucketStart(timestamp, frame)
      let start = bucketAt(Date.now())
      let rows: Candle[] = []
      const publish = () => {
        const bar = aggregateAnchoredCandles(
          rows,
          frame,
          source,
          anchor ?? (() => undefined),
        ).at(-1)
        if (bar) for (const listener of listeners) listener(bar)
      }
      const unsubscribe = this.subscribeCandles(instrument.key, source, (bar) => {
        const bucket = bucketAt(bar.timestamp)
        if (bucket < start || controller.signal.aborted) return
        if (bucket > start) {
          start = bucket
          rows = []
        }
        rows = mergeCandles(rows, [bar])
        publish()
      })
      entry = {
        exchanges: [instrument.exchange],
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
    const calendar = calendarFor(instrument)
    const anchor: AnchorResolver | undefined = calendar.continuous
      ? undefined
      : (timestamp) => sessionAnchorAt(calendar, timestamp)
    const sourceStart = Math.max(0, anchor ? anchoredBucketStart(Math.max(start, end - width * limit), frame, anchor) : bucketStart(Math.max(start, end - width * limit), frame),
      end - step * sourceHistoryLimit + 1)
    const page = await this.candles(instrument.key, source, sourceStart, end, sourceHistoryLimit, signal)
    const now = Date.now()
    const candles = aggregateForInstrument(page.candles, frame, source, anchor, Math.min(now, end))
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
    utc = false,
  ): Promise<CandlePage> {
    const instrument = this.instrument(key)
    const provider = providerFor(instrument?.exchange)
    if (!instrument || !provider?.capabilities.candles || instrument.features?.candles === false)
      return { candles: [], hasMore: false, pageSize: 0 }
    const source = timeframeSource(instrument, interval, utc)
    if (!source) return { candles: [], hasMore: false, pageSize: 0 }
    signal.throwIfAborted()
    const id = JSON.stringify([key, interval, start, end, limit, source])
    let request = this.historyRequests.get(id)
    if (!request) {
      const controller = new AbortController()
      const result = instrument.synthetic
        ? this.syntheticHistory(instrument.synthetic, interval, start, end, limit, controller.signal)
        : source === interval
        ? provider.candles({ instrument, interval, start, end, limit }, controller.signal)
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

  referencePoints(key: MarketKey, signal: AbortSignal) {
    const instrument = this.byKey.get(key)
    const provider = providerFor(instrument?.exchange)
    if (!instrument?.reference || !provider?.referencePoints) return Promise.resolve([])
    const version = this.stats.get(key)?.updatedAt
    return this.references.get(JSON.stringify([key, version]),
      (request) => provider.referencePoints!(instrument, request), signal)
  }

  supportsAnalytics(key: MarketKey, metric: AnalyticsMetric) {
    const instrument = this.byKey.get(key)
    if (!instrument) return false
    const provider = providerFor(instrument.exchange)
    if (!provider || instrument.type !== 'perp') return false
    return metric === 'funding'
      ? (provider.capabilities.fundingHistory ?? !!provider.fundingHistory) &&
          instrument.features?.funding !== false
      : (provider.capabilities.interestHistory ?? !!provider.interestHistory) &&
          instrument.features?.openInterest !== false
  }

  /** Provider-declared freshness for an instrument (realtime by default). */
  latencyFor(instrument: Instrument): DataLatency {
    return (
      instrument.latency ??
      this.providers[instrument.exchange]?.capabilities.latency ??
      exchangeMeta[instrument.exchange]?.latency ??
      'unknown'
    )
  }

  /** Asset classes actually covered by the enabled providers. */
  assetClassesEnabled(): AssetClass[] {
    const found = new Set<AssetClass>()
    for (const exchange of this.enabled)
      for (const assetClass of providerFor(exchange)?.capabilities.assetClasses ?? ['crypto'] as AssetClass[])
        found.add(assetClass)
    return [...found]
  }

  analyticsHistory(key: MarketKey, metric: AnalyticsMetric, range: AnalyticsWindow, signal: AbortSignal) {
    const instrument = this.byKey.get(key)
    if (!instrument || instrument.type !== 'perp') return Promise.resolve([])
    const provider = providerFor(instrument.exchange)
    const load = metric === 'funding' ? provider?.fundingHistory : provider?.interestHistory
    return load ? this.analytics.get(JSON.stringify([key, metric, range.start, range.end]),
      (request) => load.call(provider, instrument, range, request), signal) : Promise.resolve([])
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
    this.analytics.close()
    this.references.close()
    for (const feed of this.derivedFeeds.values()) feed.stop()
    for (const request of this.historyRequests.values())
      request.controller.abort()
    this.historyRequests.clear()
    for (const controller of this.controllers.values()) controller.abort()
    for (const controller of this.moreControllers.values()) controller.abort()
    this.moreControllers.clear()
    this.secondaryLoadedAt.clear()
    for (const controller of this.statControllers.values()) controller.abort()
    for (const feed of this.feeds.values()) feed.close()
    this.feeds.clear()
  }
}
