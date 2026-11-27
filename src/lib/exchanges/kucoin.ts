import { ExchangeHttp, number, query } from './http'
import { bar, candleWindow } from './common'
import { marketKey } from './identity'
import { snapshotBook } from './book'
import { ChannelSocket } from '../stream'
import {
  decimalsFromStep,
  durationMs,
  marketName,
  type Candle,
  type Interval,
} from '../market'
import type {
  CandlePage,
  CandleQuery,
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

/**
 * KuCoin spot market data.
 *
 * REST: api.kucoin.com (public, keyless). Live: the token WebSocket
 * (`POST /api/v1/bullet-public` + `wss://ws-api-spot.kucoin.com/`) is blocked by
 * CORS for browser callers, but KuCoin's tokenless UTA V2 push socket
 * (`wss://x-push-spot.kucoin.com`) works without a token and streams candles,
 * trades and tickers. Live depth is not implemented on that socket, so the book
 * panel uses the REST level2 snapshot (`liveBook: false`).
 *
 * Verified CORS behaviour: KuCoin answers with an
 * `Access-Control-Allow-Origin` header only for `https://www.kucoin.com`
 * (echoed, with credentials). From any other origin — including a local dev
 * server — public GET responses carry no allow-origin header and
 * `POST /api/v1/bullet-public` fails preflight (the OPTIONS response is 200 but
 * has no CORS headers). The adapter is therefore restricted: REST is fully
 * implemented for the scoped native HTTPS transport, while the UTA V2 socket
 * provides live ticker/candle/trade updates.
 */
const REST = 'https://api.kucoin.com'

/** KuCoin spot native candle types. There is no `3day`; `1month` is native. */
const candleType: Partial<Record<Interval, string>> = {
  '1m': '1min',
  '3m': '3min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1hour',
  '2h': '2hour',
  '4h': '4hour',
  '6h': '6hour',
  '8h': '8hour',
  '12h': '12hour',
  '1d': '1day',
  '1w': '1week',
  '1M': '1month',
}
export const kucoinIntervals: Interval[] = Object.keys(candleType) as Interval[]

/** KuCoin returns at most 1500 candles per request. */
const PAGE = 1500
/** `/market/histories` returns the latest 100 trades and takes no limit. */
const TRADE_HISTORY = 100

interface SymbolRow {
  symbol?: string
  baseCurrency?: string
  quoteCurrency?: string
  baseIncrement?: string
  baseMinSize?: string
  priceIncrement?: string
  minFunds?: string
  enableTrading?: boolean
  market?: string
}

interface TickerRow {
  symbol?: string
  buy?: string
  sell?: string
  last?: string
  high?: string
  low?: string
  open?: string
  vol?: string
  volValue?: string
  changeRate?: string
  averagePrice?: string
}

interface HistoryRow {
  sequence?: string
  tradeId?: string
  price?: string
  size?: string
  side?: string
  time?: number
}

/** Converts exchange timestamps in seconds, ms, µs or ns to milliseconds. */
function toMillis(value: unknown): number | undefined {
  const n = number(value)
  if (n === undefined || n <= 0) return undefined
  if (n > 1e17) return Math.round(n / 1e6)
  if (n > 1e14) return Math.round(n / 1e3)
  if (n > 1e11) return Math.round(n)
  return Math.round(n * 1000)
}

export class KucoinProvider implements ExchangeProvider {
  id = 'kucoin' as const
  label = 'KuCoin'
  docs = 'https://www.kucoin.com/docs-new/introduction'
  capabilities = {
    discovery: true,
    candles: true,
    liveCandles: true,
    stats: true,
    liveStats: true,
    trades: true,
    liveTrades: true,
    book: true,
    liveBook: false,
    funding: false,
    openInterest: false,
    fundingHistory: false,
    interestHistory: false,
    pageSize: PAGE,
    history: '1500 candles per request; spot candles are available back to listing.',
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'restricted' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'CORS: KuCoin only echoes Access-Control-Allow-Origin for https://www.kucoin.com; public GETs from any other origin have no allow-origin header, and POST /api/v1/bullet-public (the public WS token) fails CORS preflight even though the token endpoint itself returns 200 server-side. A browser cannot read KuCoin REST data, so the adapter is restricted and REST is served by the scoped native HTTPS transport. Live candles, trades and tickers use the tokenless UTA V2 push socket (wss://x-push-spot.kucoin.com); live depth is not implemented, so the order book shows the REST level2_20/level2_100 snapshot. Endpoints verified: /api/v1/symbols, /api/v1/market/allTickers, /api/v1/market/candles (1500 bars, native 1min/3min/5min/15min/30min/1hour/2hour/4hour/6hour/8hour/12hour/1day/1week/1month), /api/v1/market/histories (latest 100), /api/v1/market/orderbook/level2_20 and level2_100. Public REST is throttled by the gateway at ~2000 weighted requests per ~30 s per IP (gw-ratelimit-limit/gw-ratelimit-reset headers); ExchangeHttp spaces calls to stay well under it.',
  }
  private http = new ExchangeHttp('KuCoin', 60, 15000)
  private tickers?: { at: number; rows: Map<string, TickerRow> }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const [envelope, tickers] = await Promise.all([
      this.http.json<{ data?: SymbolRow[] }>(REST + '/api/v1/symbols', signal),
      this.allTickers(signal),
    ])
    const instruments: Instrument[] = []
    const stats: Record<MarketKey, MarketStats> = {}
    for (const row of envelope?.data ?? []) {
      if (!row.symbol || row.enableTrading === false) continue
      const base = row.baseCurrency?.toUpperCase()
      const quote = row.quoteCurrency?.toUpperCase()
      if (!base || !quote) continue
      const tickSize = number(row.priceIncrement) ?? 0
      const stepSize = number(row.baseIncrement) ?? 0
      const instrument: Instrument = {
        key: marketKey('kucoin', 'spot', row.symbol),
        exchange: 'kucoin',
        type: 'spot',
        symbol: row.symbol,
        apiSymbol: row.symbol,
        streamSymbol: row.symbol,
        base,
        quote,
        display: base + '/' + quote,
        name: marketName(base) + ' / ' + marketName(quote) + ' spot',
        pricePrecision: tickSize > 0 ? decimalsFromStep(tickSize) : -1,
        sizePrecision: decimalsFromStep(stepSize),
        tickSize,
        stepSize,
        contractSize: 1,
        minNotional: number(row.minFunds) || undefined,
        timeframes: kucoinIntervals,
        assetClass: 'crypto',
        instrumentType: 'Spot pair',
        listingExchange: 'KuCoin',
        executionVenue: 'KuCoin',
        currency: quote,
        quoteCurrency: quote,
        timezone: 'UTC',
        sessionId: 'crypto',
        latency: 'realtime',
        volumeSemantics: 'base',
        adjustment: 'unadjusted',
      }
      instruments.push(instrument)
      const value = statsFromTicker(tickers.get(row.symbol))
      if (value) stats[instrument.key] = value
    }
    return { instruments, stats }
  }

  private async allTickers(signal: AbortSignal) {
    const cached = this.tickers
    if (cached && Date.now() - cached.at < 6000) return cached.rows
    const envelope = await this.http.json<{ data?: { ticker?: TickerRow[] } }>(
      REST + '/api/v1/market/allTickers',
      signal,
    )
    const map = new Map<string, TickerRow>()
    for (const row of envelope?.data?.ticker ?? [])
      if (row?.symbol) map.set(row.symbol, row)
    this.tickers = { at: Date.now(), rows: map }
    return map
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<MarketKey, MarketStats>> {
    const tickers = await this.allTickers(signal)
    const result: Record<MarketKey, MarketStats> = {}
    for (const instrument of instruments) {
      const value = statsFromTicker(tickers.get(instrument.symbol))
      if (value) result[instrument.key] = value
    }
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const type = candleType[query_.interval]
    if (!type)
      return { candles: [], hasMore: false, pageSize: PAGE }
    const step = durationMs(query_.interval)
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: PAGE,
      fetchPage: async (start, end, limit) => {
        // KuCoin keeps the newest bars of the requested window and treats
        // endAt as exclusive, so end one bar past the inclusive caller end and
        // cap the window to exactly `limit` bars for deterministic paging.
        const endMs = Math.min(end + step, start + limit * step)
        const envelope = await this.http.json<{ data?: string[][] }>(
          REST +
            '/api/v1/market/candles?' +
            query({
              symbol: instrument.apiSymbol ?? instrument.symbol,
              type,
              startAt: Math.floor(start / 1000),
              endAt: Math.floor(endMs / 1000),
            }),
          signal,
        )
        const rows = envelope?.data
        if (!Array.isArray(rows)) return []
        return rows
          // [time, open, close, high, low, volume, turnover] — newest first.
          .map((row) =>
            bar(
              Number(row[0]) * 1000,
              row[1],
              row[3],
              row[4],
              row[2],
              row[5],
              0,
            ),
          )
          .filter((row): row is Candle => row !== null)
          .filter((row) => row.timestamp >= start && row.timestamp <= end)
          .sort((a, b) => a.timestamp - b.timestamp)
          .slice(0, limit)
      },
    })
  }

  async trades(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<Trade[]> {
    const envelope = await this.http.json<{ data?: HistoryRow[] }>(
      REST +
        '/api/v1/market/histories?' +
        query({ symbol: instrument.apiSymbol ?? instrument.symbol }),
      signal,
    )
    const rows = (envelope?.data ?? []).flatMap((row) => {
      const price = number(row.price)
      const size = number(row.size)
      // KuCoin history timestamps are nanoseconds.
      const time = toMillis(row.time)
      if (price === undefined || size === undefined || time === undefined)
        return []
      return [
        {
          id: String(row.tradeId ?? row.sequence ?? time + ':' + price),
          price,
          size,
          side: row.side === 'sell' ? ('sell' as const) : ('buy' as const),
          time,
        },
      ]
    })
    return rows
      .sort((a, b) => a.time - b.time)
      .slice(-Math.min(TRADE_HISTORY, Math.max(1, limit)))
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const depth = Math.max(1, limit)
    const envelope = await this.http.json<{
      data?: { bids?: [string, string, string][]; asks?: [string, string, string][] }
    }>(
      REST +
        '/api/v1/market/orderbook/' +
        (depth > 20 ? 'level2_100' : 'level2_20') +
        '?' +
        query({ symbol: instrument.apiSymbol ?? instrument.symbol }),
      signal,
    )
    const book = snapshotBook(
      envelope?.data?.bids,
      envelope?.data?.asks,
      Date.now(),
    )
    return {
      bids: book.bids.slice(0, depth),
      asks: book.asks.slice(0, depth),
      time: book.time,
    }
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new KucoinUtaSpotFeed(handlers)
  }
}

function statsFromTicker(ticker: TickerRow | undefined): MarketStats | undefined {
  if (!ticker) return undefined
  const stats: MarketStats = { updatedAt: Date.now() }
  stats.price = number(ticker.last)
  stats.bidPrice = number(ticker.buy)
  stats.askPrice = number(ticker.sell)
  stats.high24h = number(ticker.high)
  stats.low24h = number(ticker.low)
  stats.prevDayPrice = number(ticker.open)
  stats.baseVolume24h = number(ticker.vol)
  stats.quoteVolume24h = number(ticker.volValue)
  if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  const change = number(ticker.changeRate)
  if (change !== undefined) stats.changePct = change * 100
  return Object.keys(stats).length > 1 ? stats : undefined
}

const UTA_SPOT_WS = 'wss://x-push-spot.kucoin.com'
let utaSpotId = 1

/**
 * KuCoin UTA V2 tokenless public spot WebSocket (`wss://x-push-spot.kucoin.com`).
 * Works without a `bullet-public` token POST in both browsers and native apps.
 */
class KucoinUtaSpotFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'KuCoin',
      url: UTA_SPOT_WS,
      heartbeatMs: 15000,
      staleMs: 45000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      heartbeat: () => ({ id: String(utaSpotId++), op: 'ping', timestamp: Date.now() }),
      decode: (message) => this.decode(message),
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => this.handlers.recovered(),
    })
  }

  private messages(action: 'subscribe' | 'unsubscribe', natives: string[]) {
    return natives.flatMap((native) => {
      const [channel, symbol, interval] = native.split('|')
      if (!channel || !symbol) return []
      const payload: Record<string, unknown> = {
        id: String(utaSpotId++),
        action,
        channel,
        symbol,
        tradeType: 'SPOT',
      }
      if (interval) payload.interval = interval
      return [payload]
    })
  }

  private decode(message: unknown): { key: string; data: unknown }[] | null {
    const frame = message as { T?: string; d?: Record<string, unknown> }
    if (!frame?.T || !frame.d || typeof frame.d !== 'object') return null
    const data = frame.d
    const symbol = typeof data.s === 'string' ? data.s : ''
    if (!symbol) return null
    if (frame.T.startsWith('ticker.')) return [{ key: `ticker|${symbol}`, data }]
    if (frame.T.startsWith('kline.')) {
      const interval = typeof data.i === 'string' ? data.i : ''
      return interval ? [{ key: `kline|${symbol}|${interval}`, data }] : null
    }
    if (frame.T.startsWith('trade.')) return [{ key: `trade|${symbol}`, data }]
    return null
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    const code = candleType[interval]
    if (!symbol || !code) return () => {}
    const native = `kline|${symbol}|${code}`
    return this.socket.subscribe(native, native, (raw) => {
      const row = raw as {
        O?: unknown
        o?: unknown
        h?: unknown
        l?: unknown
        c?: unknown
        v?: unknown
      }
      const openSec = number(row.O)
      const candle =
        openSec !== undefined
          ? bar(openSec * 1000, row.o, row.h, row.l, row.c, row.v, 0)
          : null
      if (candle) cb(candle)
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const native = `trade|${symbol}`
    return this.socket.subscribe(native, native, (raw) => {
      const row = raw as {
        p?: unknown
        q?: unknown
        S?: string
        M?: unknown
        E?: unknown
      }
      const price = number(row.p)
      const size = number(row.q)
      const time = toMillis(row.M) ?? Date.now()
      if (price === undefined || size === undefined) return
      cb([
        {
          id: String(row.E ?? time + ':' + price),
          price,
          size,
          side: row.S?.toLowerCase() === 'sell' ? 'sell' : 'buy',
          time,
        },
      ])
    })
  }

  // The tokenless UTA push socket has no depth channel implemented here; the
  // depth panel falls back to the REST level2 snapshot (liveBook is false).
  subscribeBook() {
    return () => {}
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const native = `ticker|${symbol}`
    return this.socket.subscribe(native, native, (raw) => {
      const row = raw as {
        l?: unknown
        b?: unknown
        a?: unknown
        M?: unknown
      }
      const stats: MarketStats = { updatedAt: toMillis(row.M) ?? Date.now() }
      stats.price = number(row.l)
      stats.bidPrice = number(row.b)
      stats.askPrice = number(row.a)
      if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
        stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
      if (Object.keys(stats).length > 1) cb(stats)
    })
  }

  reconnect() {
    this.socket.reconnect()
  }

  close() {
    this.socket.close()
  }
}
