import { ExchangeHttp } from './http'
import { analyticsPoint, analyticsRows, analyticsHour, type AnalyticsWindow } from '../analytics'
import { bar, candleWindow, hyperliquidIntervals } from './common'
import { marketKey, parseMarketKey } from './identity'
import type {
  CandleQuery,
  CandlePage,
  Discovery,
  ExchangeFeed,
  ExchangeProvider,
  FeedHandlers,
  FeedState,
  Instrument,
  MarketKey,
  MarketStats,
  OrderBook,
  Trade,
} from './types'
import { ChannelSocket } from '../stream'
import { snapshotBook } from './book'
import { durationMs, marketName, type Candle, type Interval } from '../market'
import { read, save } from '../storage'
import {
  classifyLinkedAsset,
} from './linked-assets'
import type { AssetClass } from './types'

const INFO = 'https://api.hyperliquid.xyz/info'
const WS = 'wss://api.hyperliquid.xyz/ws'

interface PerpMeta {
  universe: {
    name: string
    szDecimals: number
    maxLeverage: number
    isDelisted?: boolean
    onlyIsolated?: boolean
  }[]
}

/** A Hyperliquid HIP-3 builder-deployed perpetual DEX namespace. */
interface HipDex {
  name?: string
  fullName?: string | null
  deployer?: string
  oracleUpdater?: string | null
  feeRecipient?: string
}

/** Public, serialisable description of one HIP-3 deployment. */
export interface Hip3DexInfo {
  name: string
  fullName?: string
  deployer?: string
  feeRecipient?: string
  /** Markets returned by the namespace during discovery. */
  marketCount: number
  /** False when the namespace could not be queried during discovery. */
  available: boolean
}
interface PerpCtx {
  markPx: string
  midPx: string | null
  prevDayPx: string
  dayNtlVlm: string
  dayBaseVlm?: string
  funding: string
  openInterest: string
  oraclePx: string
}
interface SpotToken {
  name: string
  szDecimals: number
  index: number
  fullName?: string | null
}
interface SpotPair {
  name: string
  tokens: [number, number]
  index: number
  isCanonical?: boolean
}
interface SpotCtx {
  coin: string
  markPx: string
  midPx: string | null
  prevDayPx: string
  dayNtlVlm: string
  dayBaseVlm?: string
}

/** Human words used when naming a linked HIP-3 perpetual. */
const ASSET_CLASS_WORDS: Partial<Record<AssetClass, string>> = {
  equity: 'equity',
  commodity: 'commodity',
  index: 'index',
  forex: 'forex',
  crypto: 'crypto',
  futures: 'futures',
}

/**
 * Maps Hyperliquid's venue-published `perpCategories` strings to asset classes.
 * The venue is authoritative when it classifies a coin; the local heuristic is
 * only a fallback for unclassified markets.
 */
export function categoryToAssetClass(
  category: string,
): AssetClass | undefined {
  const value = category.trim().toLowerCase()
  if (['stock', 'stocks', 'equity', 'equities'].includes(value)) return 'equity'
  if (['index', 'indices', 'indexes'].includes(value)) return 'index'
  if (['commodity', 'commodities'].includes(value)) return 'commodity'
  if (['fx', 'forex', 'currency', 'currencies'].includes(value)) return 'forex'
  if (['crypto', 'cryptocurrency', 'crypto'].includes(value)) return 'crypto'
  if (['rate', 'rates', 'macro'].includes(value)) return undefined
  return undefined
}

const sizePrecision = (decimals: number) => Math.max(0, Math.min(12, decimals))
const step = (decimals: number) => 10 ** -sizePrecision(decimals)

function perpStats(ctx: PerpCtx | undefined, time = Date.now()): MarketStats {
  if (!ctx) return { updatedAt: time }
  return {
    markPrice: Number(ctx.markPx),
    midPrice: ctx.midPx ? Number(ctx.midPx) : undefined,
    price: Number(ctx.markPx),
    prevDayPrice: Number(ctx.prevDayPx),
    quoteVolume24h: Number(ctx.dayNtlVlm),
    baseVolume24h: ctx.dayBaseVlm ? Number(ctx.dayBaseVlm) : undefined,
    openInterest: Number(ctx.openInterest),
    openInterestValue: Number(ctx.openInterest) * Number(ctx.markPx),
    fundingRate: Number(ctx.funding),
    fundingIntervalHours: 1,
    nextFundingAt: (Math.floor(time / analyticsHour) + 1) * analyticsHour,
    oraclePrice: Number(ctx.oraclePx),
    updatedAt: time,
  }
}

function spotStats(ctx: SpotCtx | undefined, time = Date.now()): MarketStats {
  if (!ctx) return { updatedAt: time }
  return {
    markPrice: Number(ctx.markPx),
    midPrice: ctx.midPx ? Number(ctx.midPx) : undefined,
    price: Number(ctx.markPx),
    prevDayPrice: Number(ctx.prevDayPx),
    quoteVolume24h: Number(ctx.dayNtlVlm),
    baseVolume24h: ctx.dayBaseVlm ? Number(ctx.dayBaseVlm) : undefined,
    updatedAt: time,
  }
}

export class HyperliquidProvider implements ExchangeProvider {
  id = 'hyperliquid' as const
  label = 'Hyperliquid'
  docs = 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api'
  capabilities = {
    discovery: true,
    candles: true,
    liveCandles: true,
    stats: true,
    liveStats: true,
    trades: false,
    liveTrades: true,
    book: false,
    liveBook: true,
    funding: true,
    openInterest: true,
    fundingHistory: true,
    interestHistory: false,
    pageSize: 5000,
    history: 'Latest 5,000 candles per interval; older history is unavailable.',
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'HIP-3 builder-deployed perpetuals are discovered dynamically from every deployed DEX namespace. They are derivatives of the referenced asset, not the listed equity, futures contract or spot commodity itself.',
  }
  private http = new ExchangeHttp('Hyperliquid', 40, 15000)
  /** Separate pacer so eleven HIP-3 namespace reads do not starve main data. */
  private hipHttp = new ExchangeHttp('Hyperliquid HIP-3', 30, 20000)
  /** Last discovered HIP-3 deployments, exposed for the settings panel/docs. */
  hip3Dexes: Hip3DexInfo[] = []

  private post<T>(body: unknown, signal: AbortSignal): Promise<T> {
    return this.postWith<T>(this.http, body, signal)
  }

  private postWith<T>(
    client: ExchangeHttp,
    body: unknown,
    signal: AbortSignal,
  ): Promise<T> {
    return client.json<T>(INFO, signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async discover(signal: AbortSignal): Promise<Discovery> {
    // Main perps + spot only. HIP-3 namespaces load in the background via
    // `discoverMore` so the terminal becomes interactive immediately.
    const [perp, spot] = await Promise.all([
      this.post<[PerpMeta, PerpCtx[]]>({ type: 'metaAndAssetCtxs' }, signal),
      this.post<[{ tokens: SpotToken[]; universe: SpotPair[] }, SpotCtx[]]>(
        { type: 'spotMetaAndAssetCtxs' },
        signal,
      ),
    ])
    const instruments: Instrument[] = []
    const stats: Record<string, MarketStats> = {}
    const [perpMeta, perpContexts] = perp
    perpMeta.universe.forEach((market, index) => {
      if (market.isDelisted || !perpContexts[index]) return
      const base = market.name.split(':').at(-1) ?? market.name
      const quote = 'USD'
      const key = marketKey('hyperliquid', 'perp', market.name)
      instruments.push({
        key,
        exchange: 'hyperliquid',
        type: 'perp',
        symbol: market.name,
        base,
        quote,
        display: base + '/' + quote,
        name: marketName(base) + ' perpetual',
        pricePrecision: -1,
        sizePrecision: sizePrecision(market.szDecimals),
        tickSize: 0,
        stepSize: step(market.szDecimals),
        contractSize: 1,
        maxLeverage: market.maxLeverage,
        fundingIntervalHours: 1,
        timeframes: hyperliquidIntervals,
      })
      stats[key] = perpStats(perpContexts[index])
    })
    const [spotMeta, spotContexts] = spot
    const tokens = new Map(spotMeta.tokens.map((token) => [token.index, token]))
    const spotByCoin = new Map(spotContexts.map((ctx) => [ctx.coin, ctx]))
    spotMeta.universe.forEach((pair) => {
      const baseToken = tokens.get(pair.tokens[0])
      const quoteToken = tokens.get(pair.tokens[1])
      const ctx = spotByCoin.get(pair.name)
      // Contexts only exist for live pairs.
      if (!baseToken || !quoteToken || !ctx) return
      const display = baseToken.name + '/' + quoteToken.name
      const key = marketKey('hyperliquid', 'spot', display)
      instruments.push({
        key,
        exchange: 'hyperliquid',
        type: 'spot',
        symbol: display,
        apiSymbol: pair.name,
        base: baseToken.name,
        quote: quoteToken.name,
        display,
        name:
          (baseToken.fullName ?? marketName(baseToken.name)) +
          ' spot · ' +
          (pair.isCanonical ? 'canonical pair' : 'HIP-1 pair'),
        pricePrecision: -1,
        sizePrecision: sizePrecision(baseToken.szDecimals),
        tickSize: 0,
        stepSize: step(baseToken.szDecimals),
        contractSize: 1,
        timeframes: hyperliquidIntervals,
      })
      stats[key] = spotStats(ctx)
    })
    return { instruments, stats }
  }

  /**
   * Loads every deployed HIP-3 namespace after the main DEX so first paint is
   * not blocked by builder-deployed markets. The hub merges the result and
   * emits a markets update.
   */
  async discoverMore(signal: AbortSignal): Promise<Discovery> {
    // HIP-3 discovery fans out to every deployed namespace, which is expensive
    // and hits Hyperliquid's info rate limit if repeated on every page load.
    // Results are cached for ten minutes; a forced reconnect refreshes them.
    const cached = this.readHip3Cache()
    if (cached) {
      this.hip3Dexes = cached.dexes
      return { instruments: cached.instruments, stats: cached.stats }
    }
    const [dexes, categories] = await Promise.all([
      this.post<(HipDex | null)[]>({ type: 'perpDexs' }, signal).catch(
        () => [] as (HipDex | null)[],
      ),
      this.post<[string, string][]>({ type: 'perpCategories' }, signal).catch(
        () => [] as [string, string][],
      ),
    ])
    const categoryOf = new Map<string, string>(
      (Array.isArray(categories) ? categories : []).filter(
        (row): row is [string, string] =>
          Array.isArray(row) &&
          typeof row[0] === 'string' &&
          typeof row[1] === 'string',
      ),
    )
    const deployed = (Array.isArray(dexes) ? dexes : []).filter(
      (dex): dex is HipDex => !!dex?.name,
    )
    const namespaces = await Promise.all(
      deployed.map(async (dex) => {
        try {
          const page = await this.postWith<[PerpMeta, PerpCtx[]]>(
            this.hipHttp,
            { type: 'metaAndAssetCtxs', dex: dex.name },
            signal,
          )
          return { dex, page }
        } catch {
          return { dex, page: undefined as [PerpMeta, PerpCtx[]] | undefined }
        }
      }),
    )
    const instruments: Instrument[] = []
    const stats: Record<string, MarketStats> = {}
    this.hip3Dexes = []
    for (const { dex, page } of namespaces) {
      const name = dex.name as string
      const [meta, contexts] = page ?? [undefined, undefined]
      let marketCount = 0
      if (meta && contexts)
        meta.universe.forEach((market, index) => {
          const ctx = contexts[index]
          if (market.isDelisted || !ctx || !market.name.includes(':')) return
          const instrument = this.hip3Instrument(
            dex,
            market,
            categoryOf.get(market.name),
          )
          instruments.push(instrument)
          stats[instrument.key] = perpStats(ctx)
          marketCount++
        })
      this.hip3Dexes.push({
        name,
        fullName: dex.fullName ?? undefined,
        deployer: dex.deployer,
        feeRecipient: dex.feeRecipient,
        marketCount,
        available: !!page,
      })
    }
    this.writeHip3Cache({
      instruments,
      stats,
      dexes: this.hip3Dexes,
    })
    return { instruments, stats }
  }

  private static readonly HIP3_CACHE_KEY = 'hip3Discovery'
  private static readonly HIP3_CACHE_MS = 10 * 60_000

  private readHip3Cache():
    | { instruments: Instrument[]; stats: Record<string, MarketStats>; dexes: Hip3DexInfo[] }
    | undefined {
    try {
      const row = read<{
        at?: number
        instruments?: Instrument[]
        stats?: Record<string, MarketStats>
        dexes?: Hip3DexInfo[]
      }>(HyperliquidProvider.HIP3_CACHE_KEY, {})
      if (
        !row ||
        typeof row.at !== 'number' ||
        Date.now() - row.at > HyperliquidProvider.HIP3_CACHE_MS ||
        !Array.isArray(row.instruments) ||
        !row.instruments.length
      )
        return undefined
      const instruments = row.instruments.filter(
        (instrument) =>
          instrument?.exchange === 'hyperliquid' &&
          typeof instrument.key === 'string' &&
          instrument.key.includes(':'),
      )
      if (!instruments.length) return undefined
      return {
        instruments,
        stats: row.stats ?? {},
        dexes: Array.isArray(row.dexes) ? row.dexes : [],
      }
    } catch {
      return undefined
    }
  }

  private writeHip3Cache(value: {
    instruments: Instrument[]
    stats: Record<string, MarketStats>
    dexes: Hip3DexInfo[]
  }) {
    try {
      save(HyperliquidProvider.HIP3_CACHE_KEY, {
        at: Date.now(),
        ...value,
      })
    } catch {
      /* storage may be unavailable */
    }
  }

  private hip3Instrument(
    dex: HipDex,
    market: { name: string; szDecimals: number; maxLeverage: number },
    category?: string,
  ): Instrument {
    const name = dex.name as string
    const bare = market.name.split(':').slice(1).join(':')
    const link = classifyLinkedAsset(bare)
    const venueCategory = category ? categoryToAssetClass(category) : undefined
    const effectiveClass = venueCategory ?? link.assetClass
    const classLabel =
      effectiveClass === 'unknown'
        ? link.label
        : ASSET_CLASS_WORDS[effectiveClass] ?? link.label
    const label = marketName(bare)
    return {
      key: marketKey('hyperliquid', 'perp', market.name),
      exchange: 'hyperliquid',
      type: 'perp',
      symbol: market.name,
      apiSymbol: market.name,
      streamSymbol: market.name,
      base: bare,
      quote: 'USD',
      display: bare + '/USD',
      name:
        label +
        ' · ' +
        (dex.fullName || name) +
        ' ' +
        (effectiveClass === 'unknown'
          ? 'HIP-3 linked perpetual'
          : classLabel + '-linked HIP-3 perpetual'),
      pricePrecision: -1,
      sizePrecision: sizePrecision(market.szDecimals),
      tickSize: 0,
      stepSize: step(market.szDecimals),
      contractSize: 1,
      maxLeverage: market.maxLeverage,
      fundingIntervalHours: 1,
      timeframes: hyperliquidIntervals,
      assetClass: 'crypto',
      instrumentType: 'HIP-3 perpetual',
      listingExchange: 'Hyperliquid HIP-3 (' + name + ')',
      executionVenue: 'Hyperliquid',
      country: 'Decentralised',
      currency: 'USD',
      quoteCurrency: 'USD',
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      volumeSemantics: 'base',
      adjustment: 'unadjusted',
      derivative: true,
      underlying: link.underlying,
      linkedAssetClass:
        effectiveClass === 'unknown' ? undefined : effectiveClass,
      docs: 'https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals',
    }
  }

  /** Reconstructs a HIP-3 instrument for a market key that is not loaded yet. */
  async resolve(key: MarketKey, signal: AbortSignal): Promise<Instrument | undefined> {
    const parsed = parseMarketKey(key)
    if (
      !parsed ||
      parsed.exchange !== 'hyperliquid' ||
      !parsed.symbol.includes(':')
    )
      return undefined
    const dexName = parsed.symbol.slice(0, parsed.symbol.indexOf(':'))
    try {
      const [meta, contexts] = await this.postWith<[PerpMeta, PerpCtx[]]>(
        this.hipHttp,
        { type: 'metaAndAssetCtxs', dex: dexName },
        signal,
      )
      const index = meta.universe.findIndex((row) => row.name === parsed.symbol)
      if (index < 0) return undefined
      const known = this.hip3Dexes.find((row) => row.name === dexName)
      return this.hip3Instrument(
        { name: dexName, fullName: known?.fullName },
        meta.universe[index],
      )
    } catch {
      return undefined
    }
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const perps = instruments.filter((instrument) => instrument.type === 'perp')
    // Main-DEX perps are unqualified; HIP-3 markets are `dex:ASSET`.
    const wantsMainPerp = perps.some((instrument) => !instrument.symbol.includes(':'))
    const wantsSpot = instruments.some((i) => i.type === 'spot')
    const result: Record<string, MarketStats> = {}
    if (wantsMainPerp) {
      const [meta, contexts] = await this.post<[PerpMeta, PerpCtx[]]>(
        { type: 'metaAndAssetCtxs' },
        signal,
      )
      meta.universe.forEach((market, index) => {
        if (!contexts[index] || market.name.includes(':')) return
        result[marketKey('hyperliquid', 'perp', market.name)] = perpStats(
          contexts[index],
        )
      })
    }
    // Refresh HIP-3 statistics per namespace, only for namespaces in use.
    const namespaces = new Map<string, Instrument[]>()
    for (const instrument of perps) {
      const colon = instrument.symbol.indexOf(':')
      if (colon <= 0) continue
      const dex = instrument.symbol.slice(0, colon)
      const list = namespaces.get(dex) ?? []
      list.push(instrument)
      namespaces.set(dex, list)
    }
    await Promise.all(
      [...namespaces.entries()].map(async ([dex, list]) => {
        const wanted = new Set(list.map((instrument) => instrument.symbol))
        try {
          const [meta, contexts] = await this.postWith<[PerpMeta, PerpCtx[]]>(
            this.hipHttp,
            { type: 'metaAndAssetCtxs', dex },
            signal,
          )
          meta.universe.forEach((market, index) => {
            if (!contexts[index] || !wanted.has(market.name)) return
            result[marketKey('hyperliquid', 'perp', market.name)] = perpStats(
              contexts[index],
            )
          })
        } catch {
          /* keep the previous statistics for this namespace */
        }
      }),
    )
    if (wantsSpot) {
      const [meta, contexts] = await this.post<
        [{ tokens: SpotToken[]; universe: SpotPair[] }, SpotCtx[]]
      >({ type: 'spotMetaAndAssetCtxs' }, signal)
      const tokens = new Map(meta.tokens.map((token) => [token.index, token]))
      const spotByCoin = new Map(contexts.map((ctx) => [ctx.coin, ctx]))
      meta.universe.forEach((pair) => {
        const base = tokens.get(pair.tokens[0])
        const quote = tokens.get(pair.tokens[1])
        const ctx = spotByCoin.get(pair.name)
        if (!base || !quote || !ctx) return
        result[marketKey('hyperliquid', 'spot', base.name + '/' + quote.name)] =
          spotStats(ctx)
      })
    }
    return Object.fromEntries(
      Object.entries(result).filter(([key]) =>
        instruments.some((instrument) => instrument.key === key),
      ),
    )
  }

  async fundingHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    type Row = { coin: string; fundingRate: string; time: number }
    const rows: Row[] = []
    const capacity = 499 * analyticsHour
    for (let start = range.start; start <= range.end; start += capacity) {
      const page = await this.post<Row[]>({ type: 'fundingHistory', coin: instrument.symbol,
        startTime: start, endTime: Math.min(range.end, start + capacity - 1) }, signal)
      if (Array.isArray(page)) rows.push(...page)
    }
    return analyticsRows(rows, range, (row) => row.coin === instrument.symbol ? analyticsPoint(row.time, row.fundingRate) : undefined)
  }

  async candles(query: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query.instrument
    const coin = instrument.apiSymbol ?? instrument.symbol
    const stepMs = durationMs(query.interval)
    const pageSize = this.capabilities.pageSize
    return candleWindow({
      start: query.start,
      end: query.end,
      step: stepMs,
      pageSize,
      fetchPage: async (start, end, limit) => {
        const rows = await this.post<
          {
            t: number
            T: number
            s: string
            i: string
            o: string
            h: string
            l: string
            c: string
            v: string
            n: number
          }[]
        >(
          {
            type: 'candleSnapshot',
            req: { coin, interval: query.interval, startTime: start, endTime: end },
          },
          signal,
        )
        if (!Array.isArray(rows)) return []
        return rows
          .filter(
            (row) =>
              row.s === coin &&
              row.i === query.interval &&
              row.t <= end,
          )
          .map((row) =>
            bar(row.t, row.o, row.h, row.l, row.c, row.v, row.n),
          )
          .filter((row): row is Candle => row !== null)
          .sort((a, b) => a.timestamp - b.timestamp)
          .slice(-limit)
      },
    })
  }

  async trades(): Promise<Trade[]> {
    return []
  }

  async book(): Promise<OrderBook> {
    return { bids: [], asks: [], time: Date.now() }
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new HyperliquidFeed(handlers)
  }
}

interface WireBookLevel {
  px: string
  sz: string
  n: number
}
interface WireCandle {
  t: number
  T: number
  s: string
  i: string
  o: string
  h: string
  l: string
  c: string
  v: string
  n: number
}
interface WireTrade {
  coin: string
  side: 'B' | 'A'
  px: string
  sz: string
  time: number
  tid: number
}

function decode(message: unknown) {
  if (!message || typeof message !== 'object') return null
  const msg = message as { channel?: string; data?: unknown }
  if (msg.channel === 'candle') {
    const candles = Array.isArray(msg.data) ? msg.data : [msg.data]
    const first = candles[0] as WireCandle | undefined
    if (!first?.s || !first.i) return null
    return { key: 'candle:' + first.s + ':' + first.i, data: candles }
  }
  if (msg.channel === 'trades') {
    const trades = msg.data as WireTrade[]
    const coin = trades?.[0]?.coin
    return coin ? { key: 'trades:' + coin, data: trades } : null
  }
  if (msg.channel === 'l2Book') {
    const data = msg.data as { coin?: string; time?: number; levels?: [WireBookLevel[], WireBookLevel[]] }
    return data?.coin ? { key: 'book:' + data.coin, data } : null
  }
  if (msg.channel === 'activeAssetCtx' || msg.channel === 'activeSpotAssetCtx') {
    const data = msg.data as { coin?: string; ctx?: Record<string, string> }
    return data?.coin ? { key: 'stats:' + data.coin, data } : null
  }
  return null
}

class HyperliquidFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket
  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'Hyperliquid',
      url: WS,
      heartbeatMs: 15000,
      staleMs: 65000,
      batchSize: 1,
      subscribePayload: (natives) =>
        natives.map((native) => ({
          method: 'subscribe',
          subscription: JSON.parse(native),
        })),
      unsubscribePayload: (natives) =>
        natives.map((native) => ({
          method: 'unsubscribe',
          subscription: JSON.parse(native),
        })),
      heartbeat: () => ({ method: 'ping' }),
      decode,
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => this.handlers.recovered(),
    })
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const coin = instrument.apiSymbol ?? instrument.symbol
    return this.socket.subscribe(
      'candle:' + coin + ':' + interval,
      JSON.stringify({ type: 'candle', coin, interval }),
      (data) => {
        for (const row of data as WireCandle[]) {
          const candle = bar(row.t, row.o, row.h, row.l, row.c, row.v, row.n)
          if (candle) cb(candle)
        }
      },
    )
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    const coin = instrument.apiSymbol ?? instrument.symbol
    return this.socket.subscribe(
      'trades:' + coin,
      JSON.stringify({ type: 'trades', coin }),
      (data) => {
        const rows = (data as WireTrade[]).flatMap((trade) => {
          const price = Number(trade.px)
          const size = Number(trade.sz)
          if (!Number.isFinite(price) || !Number.isFinite(size) || (trade.side !== 'B' && trade.side !== 'A')) return []
          return [
            {
              id: String(trade.tid),
              price,
              size,
              side: trade.side === 'B' ? ('buy' as const) : ('sell' as const),
              time: trade.time,
            },
          ]
        })
        if (rows.length) cb(rows)
      },
    )
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const coin = instrument.apiSymbol ?? instrument.symbol
    return this.socket.subscribe(
      'book:' + coin,
      JSON.stringify({ type: 'l2Book', coin }),
      (data) => {
        const wire = data as {
          coin: string
          time: number
          levels: [WireBookLevel[], WireBookLevel[]]
        }
        if (!wire.levels || wire.levels.length !== 2) return
        cb(
          snapshotBook(
            wire.levels[0].map((l) => [l.px, l.sz, '0', String(l.n)] as [string, string, string, string]),
            wire.levels[1].map((l) => [l.px, l.sz, '0', String(l.n)] as [string, string, string, string]),
            wire.time || Date.now(),
          ),
        )
      },
    )
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const coin = instrument.apiSymbol ?? instrument.symbol
    return this.socket.subscribe(
      'stats:' + coin,
      JSON.stringify({ type: 'activeAssetCtx', coin }),
      (data) => {
        const wire = data as { ctx: Record<string, string> }
        if (!wire.ctx) return
        const ctx = wire.ctx as unknown as PerpCtx & SpotCtx
        const now = Date.now()
        cb(
          instrument.type === 'perp'
            ? perpStats(ctx, now)
            : spotStats({ ...ctx, coin }, now),
        )
      },
    )
  }

  reconnect() {
    this.socket.reconnect()
  }

  close() {
    this.socket.close()
  }
}
