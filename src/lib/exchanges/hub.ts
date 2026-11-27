import { providers } from '.'
import {
  exchangeIds,
  hasLiveChannels,
  type AssetClass,
  type DataLatency,
  type ExchangeId,
  type CandlePage,
  type ExchangeFeed,
  type ExchangeProvider,
  type FeedState,
  type Instrument,
  type MarketKey,
  type MarketStats,
  type OrderBook,
  type ProviderCredentials,
  type Trade,
} from './types'
import { ExchangeError, extractErrorReason, type ExchangeErrorKind } from './http'
import { bitfinexRestBase } from './bitfinex'
import { isNativeHttpAvailable } from '../platform'
import { hyperliquidIntervals } from './common'
import {
  exchangeMeta,
  hyperliquidPerpKey,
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

export type DiscoveryErrorKind = '' | ExchangeErrorKind

export interface DiscoveryState {
  loading: boolean
  loaded: boolean
  error: string
  detail?: string
  errorKind?: DiscoveryErrorKind
  updatedAt: number
  /** True when instruments were hydrated from or retained from local cache. */
  cached?: boolean
  /** Timestamp when the cached catalog was last refreshed live. */
  cachedAt?: number
  /** True when the displayed catalog is stale or its last refresh failed. */
  stale?: boolean
  /** Consecutive discovery failures since the last successful refresh. */
  failures?: number
  /** Earliest timestamp (ms) before an automatic retry should run. */
  nextRetryAt?: number
  /** True when this runtime cannot call the provider's REST host due to CORS. */
  browserRestricted?: boolean
}

const CATALOG_FRESH_MS = 300_000
const CATALOG_STALE_MS = 1_800_000
const BITFINEX_DIRECT_REST = 'https://api-pub.bitfinex.com/v2'

function discoveryBackoffMs(failures: number): number {
  const base = Math.min(300_000, 5_000 * 2 ** Math.min(6, Math.max(0, failures - 1)))
  const jitter = Math.round(Math.random() * Math.min(2_500, base * 0.25))
  return base + jitter
}

function classifyDiscoveryError(
  label: string,
  error: unknown,
  priorFailures: number,
  browserRestricted: boolean,
): {
  message: string
  detail: string
  kind: DiscoveryErrorKind
  retryAt: number
} {
  if (error instanceof ExchangeError) {
    const failures = priorFailures + 1
    let kind: DiscoveryErrorKind = error.kind
    let message = error.message
    if (
      failures >= 2 &&
      (kind === 'timeout' || kind === 'network' || kind === 'outage')
    ) {
      kind = 'outage'
      message = `${label} appears to be experiencing a temporary outage. Try again shortly.`
    }
    const retryAt =
      error.retryAt > Date.now()
        ? error.retryAt
        : kind === 'cors' || kind === 'credentials'
          ? Date.now() + 3_600_000
          : Date.now() + discoveryBackoffMs(failures)
    return { message, detail: error.detail || error.message, kind, retryAt }
  }
  const raw = error instanceof Error ? error.message : String(error)
  const lower = raw.toLowerCase()
  const failures = priorFailures + 1
  if (browserRestricted || /cors|cross-origin|server proxy/i.test(raw)) {
    return {
      kind: 'cors',
      message: `${label} blocks direct web browser requests (CORS). Available in Heartchart desktop and mobile apps.`,
      detail: raw,
      retryAt: Date.now() + 3_600_000,
    }
  }
  if (/api key|api token|credential|unauthori/i.test(lower)) {
    return {
      kind: 'credentials',
      message: `${label} requires an API key. Configure one in Application settings -> Exchanges.`,
      detail: raw,
      retryAt: Date.now() + 3_600_000,
    }
  }
  if (/rate limit|too many requests|429/i.test(lower)) {
    return {
      kind: 'rate-limit',
      message: `${label} is rate limited. Waiting before retrying.`,
      detail: raw,
      retryAt: Date.now() + Math.max(15_000, discoveryBackoffMs(failures)),
    }
  }
  if (/timeout|timed out|in time/i.test(lower)) {
    return {
      kind: failures >= 2 ? 'outage' : 'timeout',
      message:
        failures >= 2
          ? `${label} appears to be experiencing a temporary outage.`
          : `${label} did not respond in time.`,
      detail: raw,
      retryAt: Date.now() + discoveryBackoffMs(failures),
    }
  }
  const cleaned = extractErrorReason(raw)
  const message =
    cleaned && cleaned.length < raw.length
      ? `${label}: ${cleaned}`
      : raw.startsWith('{') || raw.startsWith('[')
        ? `${label} returned an unexpected error.`
        : raw
  return {
    kind: failures >= 2 ? 'outage' : 'network',
    message,
    detail: raw,
    retryAt: Date.now() + discoveryBackoffMs(failures),
  }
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
  readonly providers: Record<ExchangeId, ExchangeProvider> = providers
  enabled = new Set<ExchangeId>(exchangeIds)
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
  private discoverPromises = new Map<ExchangeId, Promise<void>>()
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
      if (cached?.length) {
        const valid = cached.filter((row) => {
          const parsed = parseMarketKey(row.key)
          return (
            parsed?.exchange === id &&
            Array.isArray(row.timeframes) &&
            row.timeframes.every(isInterval)
          )
        })
        if (valid.length) {
          this.instruments.set(id, valid)
          const meta = read<{ updatedAt?: number } | undefined>(
            'catalogMeta.' + id,
            undefined,
          )
          const cachedAt = typeof meta?.updatedAt === 'number' ? meta.updatedAt : 0
          const stale = !cachedAt || Date.now() - cachedAt > CATALOG_STALE_MS
          this.discovery.set(id, {
            loading: false,
            loaded: false,
            error: '',
            detail: '',
            errorKind: '',
            updatedAt: cachedAt,
            cached: true,
            cachedAt,
            stale,
            failures: 0,
            nextRetryAt: 0,
          })
        }
      }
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
    const synthetic = this.synthetics.get(key)
    if (!synthetic) return this.byKey.get(key)
    const a = this.byKey.get(synthetic.a), b = this.byKey.get(synthetic.b)
    if (!a || !b) return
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

  /**
   * True when the provider can deliver live updates for this concrete market.
   * Providers with mixed coverage override `liveMarket`; everything else follows
   * its declared live-channel capabilities.
   */
  marketLive(instrument: Instrument): boolean {
    const provider = this.providers[instrument.exchange]
    if (!provider || !this.enabled.has(instrument.exchange)) return false
    if (instrument.synthetic) return false
    return provider.liveMarket
      ? provider.liveMarket(instrument)
      : hasLiveChannels(provider.capabilities)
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
        this.moreControllers.get(id)?.abort()
        this.statControllers.get(id)?.abort()
        // Drop the in-flight promise reference so re-enabling starts a fresh
        // discovery instead of waiting on the aborted one.
        this.discoverPromises.delete(id)
        for (const feed of this.derivedFeeds.values())
          if (feed.exchanges.includes(id)) feed.stop()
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
    const list = this.extras.get(instrument.exchange) ?? new Map()
    list.set(instrument.key, instrument)
    this.extras.set(instrument.exchange, list)
    if (this.enabled.has(instrument.exchange)) {
      this.byKey.set(instrument.key, instrument)
      this.onEvent?.({ type: 'markets', exchange: instrument.exchange })
    }
  }

  private isBrowserRestricted(exchange: ExchangeId): boolean {
    if (typeof window === 'undefined' || isNativeHttpAvailable()) return false
    const provider = this.providers[exchange]
    if (!provider || provider.capabilities.browserAccess !== 'restricted')
      return false
    if (exchange === 'bitfinex' && bitfinexRestBase() !== BITFINEX_DIRECT_REST)
      return false
    return true
  }

  async discover(exchange: ExchangeId, force = false): Promise<void> {
    if (this.closed || !this.enabled.has(exchange)) return
    const existing = this.discoverPromises.get(exchange)
    if (existing && !force) return existing
    const current = this.discovery.get(exchange)
    const now = Date.now()
    if (current?.loading && !force) return
    if (current?.loaded && !force && now - current.updatedAt < CATALOG_FRESH_MS)
      return
    // Respect active rate-limit cooldowns even on manual retry to avoid worsening bans.
    if (
      current?.errorKind === 'rate-limit' &&
      current.nextRetryAt &&
      now < current.nextRetryAt
    )
      return
    // Automatic discovery honours backoff / browser-restriction cooldowns.
    if (!force && current?.nextRetryAt && now < current.nextRetryAt) return

    const hasCached = (this.instruments.get(exchange)?.length ?? 0) > 0
    const browserRestricted = this.isBrowserRestricted(exchange)
    const provider = this.providers[exchange]

    // Avoid firing doomed cross-origin requests from a web browser when we
    // already know the provider omits CORS headers; report the limitation cleanly.
    if (browserRestricted && !force) {
      this.discovery.set(exchange, {
        loading: false,
        loaded: current?.loaded ?? false,
        error: `${provider.label} blocks direct web browser requests (CORS). Available in Heartchart desktop and mobile apps.`,
        detail:
          provider.capabilities.notes ||
          `${provider.label} REST endpoints do not send browser CORS headers.`,
        errorKind: 'cors',
        updatedAt: current?.updatedAt ?? now,
        cached: hasCached,
        cachedAt: current?.cachedAt ?? current?.updatedAt ?? 0,
        stale: hasCached,
        failures: (current?.failures ?? 0) + 1,
        nextRetryAt: now + 3_600_000,
        browserRestricted: true,
      })
      this.onEvent?.({ type: 'discovery', exchange })
      return
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.discovery.set(exchange, {
        loading: false,
        loaded: current?.loaded ?? false,
        error: `${provider.label} is offline. Waiting for network reconnection.`,
        detail: 'Browser reports navigator.onLine === false.',
        errorKind: 'offline',
        updatedAt: current?.updatedAt ?? now,
        cached: hasCached,
        cachedAt: current?.cachedAt ?? current?.updatedAt ?? 0,
        stale: hasCached,
        failures: current?.failures ?? 0,
        nextRetryAt: now + 15_000,
        browserRestricted,
      })
      this.onEvent?.({ type: 'discovery', exchange })
      return
    }

    const controller = new AbortController()
    this.controllers.get(exchange)?.abort()
    this.controllers.set(exchange, controller)
    this.discovery.set(exchange, {
      loading: true,
      loaded: current?.loaded ?? false,
      error: '',
      detail: current?.detail ?? '',
      errorKind: '',
      updatedAt: current?.updatedAt ?? 0,
      cached: hasCached,
      cachedAt: current?.cachedAt ?? current?.updatedAt ?? 0,
      stale: current?.stale ?? false,
      failures: current?.failures ?? 0,
      nextRetryAt: 0,
      browserRestricted,
    })
    this.onEvent?.({ type: 'discovery', exchange })

    let run: Promise<void> | undefined
    run = (async () => {
      try {
        const result = await provider.discover(controller.signal)
        if (controller.signal.aborted || this.closed) return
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
        const keys = new Set(merged.map((instrument) => instrument.key))
        for (const key of [...this.stats.keys()])
          if (key.startsWith(exchange + ':') && !keys.has(key))
            this.stats.delete(key)
        for (const [key, value] of Object.entries(result.stats))
          if (keys.has(key))
            this.stats.set(key, mergeStats(this.stats.get(key), value))
        const completedAt = Date.now()
        this.lastRefresh.set(exchange, completedAt)
        this.discovery.set(exchange, {
          loading: false,
          loaded: true,
          error: '',
          detail: '',
          errorKind: '',
          updatedAt: completedAt,
          cached: false,
          cachedAt: completedAt,
          stale: false,
          failures: 0,
          nextRetryAt: 0,
          browserRestricted: false,
        })
        this.rebuildIndex()
        // Persist the merged catalogue so HIP-3/secondary instruments survive an
        // offline reload instead of being dropped by the next primary refresh.
        save('instruments.' + exchange, merged)
        save('catalogMeta.' + exchange, { updatedAt: completedAt })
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
        const prior = this.discovery.get(exchange)
        const cachedPresent = (this.instruments.get(exchange)?.length ?? 0) > 0
        const classified = classifyDiscoveryError(
          provider.label,
          error,
          prior?.failures ?? 0,
          browserRestricted,
        )
        this.discovery.set(exchange, {
          loading: false,
          loaded: prior?.loaded ?? false,
          error: classified.message,
          detail: classified.detail,
          errorKind: classified.kind,
          updatedAt: prior?.updatedAt ?? Date.now(),
          cached: cachedPresent,
          cachedAt: prior?.cachedAt ?? prior?.updatedAt ?? 0,
          stale: cachedPresent,
          failures: (prior?.failures ?? 0) + 1,
          nextRetryAt: classified.retryAt,
          browserRestricted: classified.kind === 'cors' || browserRestricted,
        })
        this.onEvent?.({ type: 'discovery', exchange })
      } finally {
        if (this.discoverPromises.get(exchange) === run)
          this.discoverPromises.delete(exchange)
        // A disabled provider (or a closed hub) aborts the in-flight run before
        // it can settle. Clear the pending flag so a later re-enable is not
        // blocked by a discovery that will never finish.
        if (
          this.controllers.get(exchange) === controller &&
          controller.signal.aborted
        ) {
          const pending = this.discovery.get(exchange)
          if (pending?.loading) {
            this.discovery.set(exchange, {
              ...pending,
              loading: false,
              error: '',
              errorKind: '',
              nextRetryAt: 0,
            })
            this.onEvent?.({ type: 'discovery', exchange })
          }
        }
      }
    })()

    this.discoverPromises.set(exchange, run)
    return run
  }

  /**
   * Retries a single enabled provider immediately (respecting strict 429
   * cooldowns). Browser-CORS-restricted providers are skipped: a forced retry
   * cannot succeed there and would only replace the honest limitation with a
   * generic network error.
   */
  async retryProvider(exchange: ExchangeId): Promise<void> {
    if (this.isBrowserRestricted(exchange)) return
    return this.discover(exchange, true)
  }

  /** Retries all enabled providers that currently have errors or stale caches. */
  async retryFailed(): Promise<void> {
    const targets = [...this.enabled].filter((id) => {
      if (this.isBrowserRestricted(id)) return false
      const state = this.discovery.get(id)
      if (!state) return true
      if (state.loading) return false
      if (state.browserRestricted) return false
      if (state.errorKind === 'rate-limit' && state.nextRetryAt && Date.now() < state.nextRetryAt)
        return false
      return !!state.error || !!state.stale || !state.loaded
    })
    const queue = [...targets]
    const workers = Math.max(1, Math.min(4, queue.length))
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const exchange = queue.shift()
          if (!exchange) return
          await this.discover(exchange, true)
        }
      }),
    )
  }

  /** Clears transient outage/offline cooldowns and re-discovers affected providers after reconnection. */
  async recoverOnline(): Promise<void> {
    if (this.closed) return
    const toRetry: ExchangeId[] = []
    for (const id of this.enabled) {
      const state = this.discovery.get(id)
      if (
        state &&
        (state.errorKind === 'offline' ||
          state.errorKind === 'timeout' ||
          state.errorKind === 'outage' ||
          state.errorKind === 'network' ||
          state.stale)
      ) {
        this.discovery.set(id, {
          ...state,
          nextRetryAt: 0,
          failures: 0,
        })
        toRetry.push(id)
      }
      const feed = this.feeds.get(id)
      if (feed && (feed.state === 'Offline' || feed.state === 'Reconnecting'))
        feed.reconnect()
    }
    const queue = [...toRetry]
    const workers = Math.max(1, Math.min(4, queue.length))
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (;;) {
          const exchange = queue.shift()
          if (!exchange) return
          await this.discover(exchange, true)
        }
      }),
    )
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
      (exchange) => !!this.providers[exchange].discoverMore,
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
    const provider = this.providers[exchange]
    if (!provider.discoverMore) return
    try {
      const extra = await provider.discoverMore(controller.signal)
      if (controller.signal.aborted || this.closed || !this.enabled.has(exchange))
        return
      const current = this.instruments.get(exchange) ?? []
      const keys = new Set(current.map((instrument) => instrument.key))
      const merged = [
        ...current,
        ...extra.instruments.filter((instrument) => !keys.has(instrument.key)),
      ]
      this.instruments.set(exchange, merged)
      for (const [key, value] of Object.entries(extra.stats))
        this.stats.set(key, mergeStats(this.stats.get(key), value))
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

  /** Applies user-supplied provider credentials without persisting them here. */
  configureCredentials(credentials: Partial<Record<ExchangeId, ProviderCredentials>>) {
    for (const [id, values] of Object.entries(credentials)) {
      const provider = this.providers[id as ExchangeId]
      if (!provider?.configure || !values) continue
      try {
        provider.configure(values)
      } catch {
        /* A malformed key must never break the terminal. */
      }
    }
  }

  /** Discovers only the exchange that owns a market reference. */
  async ensureMarket(key: MarketKey) {
    if (isSyntheticKey(key)) {
      const definition = this.synthetics.get(key)
      if (!definition) return
      await Promise.all([this.ensureMarket(definition.a), this.ensureMarket(definition.b)])
      return this.instrument(key)
    }
    if (this.byKey.has(key)) return this.byKey.get(key)
    const exchange = key.split(':')[0] as ExchangeId
    if (!this.enabled.has(exchange)) return undefined
    await this.discover(exchange)
    if (this.byKey.has(key)) return this.byKey.get(key)
    // Large catalogues are searched instead of downloaded; reconstruct the
    // instrument from its key when the provider supports it.
    const resolve = this.providers[exchange].resolve
    if (resolve) {
      try {
        const instrument = await resolve.call(
          this.providers[exchange],
          key,
          new AbortController().signal,
        )
        if (instrument && this.enabled.has(instrument.exchange)) {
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
    // Providers without live channels (end-of-day aggregators) must never open
    // a socket just because a chart subscribed.
    if (!hasLiveChannels(this.providers[exchange].capabilities)) return undefined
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
    utc = false,
  ) {
    const instrument = this.instrument(key)
    if (!instrument) return () => {}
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
    if (!instrument) return { candles: [], hasMore: false, pageSize: 0 }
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

  supportsAnalytics(key: MarketKey, metric: AnalyticsMetric) {
    const instrument = this.byKey.get(key)
    if (!instrument) return false
    const provider = this.providers[instrument.exchange]
    if (instrument.type !== 'perp') return false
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
      for (const assetClass of this.providers[exchange].capabilities
        .assetClasses ?? ['crypto'] as AssetClass[])
        found.add(assetClass)
    return [...found]
  }

  analyticsHistory(key: MarketKey, metric: AnalyticsMetric, range: AnalyticsWindow, signal: AbortSignal) {
    const instrument = this.byKey.get(key)
    if (!instrument || instrument.type !== 'perp') return Promise.resolve([])
    const provider = this.providers[instrument.exchange]
    const load = metric === 'funding' ? provider.fundingHistory : provider.interestHistory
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
