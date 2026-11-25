import { ExchangeHttp } from './http'
import { analyticsPoint, analyticsRows, analyticsHour, type AnalyticsWindow } from '../analytics'
import { bar, candleWindow, hyperliquidIntervals } from './common'
import { marketKey } from './identity'
import type {
  CandleQuery,
  CandlePage,
  Discovery,
  ExchangeFeed,
  ExchangeProvider,
  FeedHandlers,
  FeedState,
  Instrument,
  MarketStats,
  OrderBook,
  Trade,
} from './types'
import { ChannelSocket } from '../stream'
import { snapshotBook } from './book'
import { durationMs, marketName, type Candle, type Interval } from '../market'

const INFO = 'https://api.hyperliquid.xyz/info'
const WS = 'wss://api.hyperliquid.xyz/ws'

interface PerpMeta {
  universe: {
    name: string
    szDecimals: number
    maxLeverage: number
    isDelisted?: boolean
  }[]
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
    pageSize: 5000,
    history: 'Latest 5,000 candles per interval; older history is unavailable.',
    orderBook: 'snapshot' as const,
  }
  private http = new ExchangeHttp('Hyperliquid', 40, 15000)

  private post<T>(body: unknown, signal: AbortSignal) {
    return this.http.json<T>(INFO, signal, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const [perp, spot] = await Promise.all([
      this.post<[PerpMeta, PerpCtx[]]>({ type: 'metaAndAssetCtxs' }, signal),
      this.post<
        [{ tokens: SpotToken[]; universe: SpotPair[] }, SpotCtx[]]
      >({ type: 'spotMetaAndAssetCtxs' }, signal),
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

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const wantsPerp = instruments.some((i) => i.type === 'perp')
    const wantsSpot = instruments.some((i) => i.type === 'spot')
    const result: Record<string, MarketStats> = {}
    if (wantsPerp) {
      const [meta, contexts] = await this.post<[PerpMeta, PerpCtx[]]>(
        { type: 'metaAndAssetCtxs' },
        signal,
      )
      meta.universe.forEach((market, index) => {
        if (!contexts[index]) return
        result[marketKey('hyperliquid', 'perp', market.name)] = perpStats(
          contexts[index],
        )
      })
    }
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
