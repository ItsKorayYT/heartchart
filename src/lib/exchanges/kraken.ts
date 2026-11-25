import { ExchangeHttp, number, query } from './http'
import { bar, candleWindow } from './common'
import { marketKey } from './identity'
import type {
  CandlePage,
  CandleQuery,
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
import { patchLevels, snapshotBook } from './book'
import { decimalsFromStep, marketName, type Candle, type Interval } from '../market'

/**
 * Kraken spot market data (public, keyless, browser CORS enabled).
 *
 * REST: api.kraken.com/0/public
 * WS:   wss://ws.kraken.com/v2 (ohlc, ticker, trade, book channels)
 */
const REST = 'https://api.kraken.com/0/public'
const WS = 'wss://ws.kraken.com/v2'

/** Kraken REST OHLC accepts intervals in minutes. */
const minuteIntervals: Partial<Record<Interval, number>> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
  '1w': 10080,
}
export const krakenIntervals: Interval[] = Object.keys(
  minuteIntervals,
) as Interval[]

const assetNames: Record<string, string> = {
  XXBT: 'BTC',
  XBT: 'BTC',
  XETH: 'ETH',
  XDG: 'DOGE',
  XXDG: 'DOGE',
  XXRP: 'XRP',
  XLTC: 'LTC',
  XMLN: 'MINA',
  XREP: 'REP',
  XZEC: 'ZEC',
  ZUSD: 'USD',
  ZEUR: 'EUR',
  ZGBP: 'GBP',
  ZJPY: 'JPY',
  ZCAD: 'CAD',
  ZAUD: 'AUD',
  ZCHF: 'CHF',
  ZUSDC: 'USDC',
  ZUSDT: 'USDT',
}
const assetLabel = (code: string) => assetNames[code] ?? code

interface KrakenPair {
  altname?: string
  wsname?: string
  aclass_base?: string
  aclass_quote?: string
  base?: string
  quote?: string
  pair_decimals?: number
  lot_decimals?: number
  tick_size?: string
  ordermin?: string
  costmin?: string
  status?: string
}

interface KrakenTicker {
  a?: [string, string, string]
  b?: [string, string, string]
  c?: [string, string]
  v?: [string, string]
  p?: [string, string]
  t?: [number, number]
  l?: [string, string]
  h?: [string, string]
  o?: string
}

interface KrakenTradesResult {
  [pair: string]: [string, string, number, string, string, string, number][]
}

const REST_ERROR = (envelope: { error?: string[] }) =>
  Array.isArray(envelope?.error) && envelope.error.length
    ? envelope.error.join('; ')
    : ''

export class KrakenProvider implements ExchangeProvider {
  id = 'kraken' as const
  label = 'Kraken'
  docs = 'https://docs.kraken.com/api/docs/rest-api/get-server-time'
  capabilities = {
    discovery: true,
    candles: true,
    liveCandles: true,
    stats: true,
    liveStats: true,
    trades: true,
    liveTrades: true,
    book: true,
    liveBook: true,
    funding: false,
    openInterest: false,
    fundingHistory: false,
    interestHistory: false,
    pageSize: 720,
    history: 'Latest 720 candles per interval from the public OHLC endpoint.',
    orderBook: 'sequenced' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
    notes: 'Public spot market data; CORS reflects the requesting origin.',
  }
  private http = new ExchangeHttp('Kraken', 80, 20000)
  /** internal pair name -> instrument key (for bulk ticker matching) */
  private pairs = new Map<string, string>()
  private tickerCache?: { at: number; rows: Record<string, KrakenTicker> }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const envelope = await this.http.json<{
      error?: string[]
      result?: Record<string, KrakenPair>
    }>(REST + '/AssetPairs?assetVersion=1', signal)
    const error = REST_ERROR(envelope)
    if (error) throw Error('Kraken: ' + error)
    const instruments: Instrument[] = []
    this.pairs.clear()
    // With `assetVersion=1` the result key is the WebSocket symbol
    // (`BTC/USD`) and base/quote are normalised, while `altname` stays the
    // REST pair code (`XBTUSD`). Both are required: REST only accepts altname,
    // WS v2 only accepts the slashed form.
    for (const [stream, pair] of Object.entries(envelope.result ?? {})) {
      if (!pair?.altname || !stream.includes('/')) continue
      if (pair.status && pair.status !== 'online') continue
      if (pair.aclass_base !== 'currency' || pair.aclass_quote !== 'currency')
        continue
      // Skip tokenised/derivative-style pairs such as `ETH2.SETH`.
      if (pair.altname.includes('.') || stream.includes('.')) continue
      const base = assetLabel(pair.base ?? stream.split('/')[0] ?? '')
      const quote = assetLabel(pair.quote ?? stream.split('/')[1] ?? '')
      if (!base || !quote) continue
      const pricePrecision = Math.max(0, Math.min(12, pair.pair_decimals ?? 8))
      const sizePrecision = Math.max(0, Math.min(12, pair.lot_decimals ?? 8))
      const tickSize =
        Number(pair.tick_size) || Math.pow(10, -pricePrecision)
      const key = marketKey('kraken', 'spot', pair.altname)
      // Ticker requests use `assetVersion=1`, whose keys are the slashed form.
      this.pairs.set(stream, key)
      instruments.push({
        key,
        exchange: 'kraken',
        type: 'spot',
        symbol: pair.altname,
        apiSymbol: pair.altname,
        streamSymbol: stream,
        base,
        quote,
        display: base + '/' + quote,
        name: marketName(base) + ' / ' + marketName(quote) + ' spot',
        pricePrecision,
        sizePrecision,
        tickSize,
        stepSize: Math.pow(10, -sizePrecision),
        contractSize: 1,
        minNotional: Number(pair.costmin) || undefined,
        timeframes: krakenIntervals,
        assetClass: 'crypto',
        instrumentType: 'Spot pair',
        listingExchange: 'Kraken',
        executionVenue: 'Kraken',
        country: 'US',
        currency: quote,
        quoteCurrency: quote,
        timezone: 'UTC',
        sessionId: 'crypto',
        latency: 'realtime',
        volumeSemantics: 'base',
        adjustment: 'unadjusted',
      })
    }
    return { instruments, stats: await this.tickerStats(signal) }
  }

  private async allTickers(signal: AbortSignal) {
    const cached = this.tickerCache
    if (cached && Date.now() - cached.at < 8000) return cached.rows
    const envelope = await this.http.json<{
      error?: string[]
      result?: Record<string, KrakenTicker>
    }>(REST + '/Ticker?assetVersion=1', signal)
    const error = REST_ERROR(envelope)
    if (error) throw Error('Kraken: ' + error)
    const rows = envelope.result ?? {}
    this.tickerCache = { at: Date.now(), rows }
    return rows
  }

  private async tickerStats(signal: AbortSignal) {
    const rows = await this.allTickers(signal)
    const result: Record<string, MarketStats> = {}
    const at = Date.now()
    for (const [internal, ticker] of Object.entries(rows)) {
      const key = this.pairs.get(internal)
      if (!key) continue
      const stats = statsFromTicker(ticker, at)
      if (stats) result[key] = stats
    }
    return result
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const rows = await this.allTickers(signal)
    const wanted = new Set(instruments.map((instrument) => instrument.key))
    const result: Record<string, MarketStats> = {}
    const at = Date.now()
    for (const [internal, ticker] of Object.entries(rows)) {
      const key = this.pairs.get(internal)
      if (!key || !wanted.has(key)) continue
      const stats = statsFromTicker(ticker, at)
      if (stats) result[key] = stats
    }
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const minutes = minuteIntervals[query_.interval]
    const instrument = query_.instrument
    if (!minutes || !instrument.symbol)
      return { candles: [], hasMore: false, pageSize: this.capabilities.pageSize }
    const step = minutes * 60_000
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: this.capabilities.pageSize,
      fetchPage: async (start, end, limit) => {
        const envelope = await this.http.json<{
          error?: string[]
          result?: Record<string, unknown[]>
        }>(
          REST +
            '/OHLC?' +
            query({
              pair: instrument.apiSymbol ?? instrument.symbol,
              interval: minutes,
              since: Math.floor(start / 1000),
            }),
          signal,
        )
        const error = REST_ERROR(envelope)
        if (error) throw Error('Kraken: ' + error)
        const rows = Object.values(envelope.result ?? {}).find(Array.isArray)
        if (!Array.isArray(rows)) return []
        return rows
          .map((row) => {
            const [time, open, high, low, close, , volume, count] = row as [
              number,
              string,
              string,
              string,
              string,
              string,
              string,
              number,
            ]
            return bar(time * 1000, open, high, low, close, volume, count)
          })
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
    const envelope = await this.http.json<{
      error?: string[]
      result?: KrakenTradesResult
    }>(
      REST +
        '/Trades?' +
        query({
          pair: instrument.apiSymbol ?? instrument.symbol,
          count: Math.min(1000, Math.max(1, limit)),
        }),
      signal,
    )
    const error = REST_ERROR(envelope)
    if (error) throw Error('Kraken: ' + error)
    const rows = Object.values(envelope.result ?? {}).find(Array.isArray)
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row) => {
      const [price, volume, time, side] = row as [
        string,
        string,
        number,
        string,
        string,
        string,
        number,
      ]
      const value = Number(price)
      const size = Number(volume)
      const at = Number(time) * 1000
      if (!Number.isFinite(value) || !Number.isFinite(size) || !Number.isFinite(at))
        return []
      const id = String(row[6] ?? time + ':' + price)
      return [
        {
          id,
          price: value,
          size,
          side: side === 's' ? ('sell' as const) : ('buy' as const),
          time: Math.round(at),
        },
      ]
    })
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const envelope = await this.http.json<{
      error?: string[]
      result?: Record<string, { bids?: [string, string][]; asks?: [string, string][] }>
    }>(
      REST +
        '/Depth?' +
        query({
          pair: instrument.apiSymbol ?? instrument.symbol,
          count: Math.min(500, Math.max(1, limit)),
        }),
      signal,
    )
    const error = REST_ERROR(envelope)
    if (error) throw Error('Kraken: ' + error)
    const rows = Object.values(envelope.result ?? {})[0]
    return snapshotBook(
      rows?.bids as unknown as [string, string][],
      rows?.asks as unknown as [string, string][],
      Date.now(),
    )
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new KrakenFeed(handlers)
  }
}

function statsFromTicker(
  ticker: KrakenTicker | undefined,
  at: number,
): MarketStats | undefined {
  if (!ticker) return undefined
  const stats: MarketStats = { updatedAt: at }
  stats.price = number(ticker.c?.[0])
  stats.bidPrice = number(ticker.b?.[0])
  stats.askPrice = number(ticker.a?.[0])
  stats.high24h = number(ticker.h?.[1])
  stats.low24h = number(ticker.l?.[1])
  stats.baseVolume24h = number(ticker.v?.[1])
  stats.prevDayPrice = number(ticker.o)
  // Kraken reports volume-weighted average price, not quote volume.
  const vwap = number(ticker.p?.[1])
  if (vwap !== undefined && stats.baseVolume24h !== undefined)
    stats.quoteVolume24h = vwap * stats.baseVolume24h
  if (
    stats.price !== undefined &&
    stats.prevDayPrice !== undefined &&
    stats.prevDayPrice > 0
  )
    stats.changePct = (stats.price / stats.prevDayPrice - 1) * 100
  return Object.keys(stats).length > 1 ? stats : undefined
}

// ---------------------------------------------------------------------------
// WebSocket v2
// ---------------------------------------------------------------------------

interface Subscription {
  channel: 'ohlc' | 'ticker' | 'trade' | 'book'
  symbol: string
  interval?: number
  depth?: number
}

const subscriptionKey = (subscription: Subscription) =>
  subscription.channel +
  '|' +
  subscription.symbol +
  (subscription.interval ? '|' + subscription.interval : '') +
  (subscription.depth ? '|' + subscription.depth : '')

const parseNative = (native: string): Subscription & { key: string } => {
  const [channel, symbol, extra] = native.split('|')
  return {
    channel: channel as Subscription['channel'],
    symbol,
    interval: channel === 'ohlc' ? Number(extra) : undefined,
    depth: channel === 'book' ? Number(extra) : undefined,
    key: native,
  }
}

/** Depth subscribed by the terminal. Kraken echoes no depth in updates. */
const BOOK_DEPTH = 10

function decodeKraken(message: unknown) {
  const frame = message as {
    channel?: string
    type?: string
    data?: unknown[]
    method?: string
  }
  if (!frame || !frame.channel || !Array.isArray(frame.data)) return null
  const out: { key: string; data: unknown }[] = []
  if (frame.channel === 'ohlc') {
    for (const row of frame.data as { symbol: string; interval: number }[]) {
      const key = 'ohlc|' + row.symbol + '|' + row.interval
      out.push({ key, data: row })
    }
  } else if (frame.channel === 'ticker') {
    for (const row of frame.data as { symbol: string }[])
      out.push({ key: 'ticker|' + row.symbol, data: row })
  } else if (frame.channel === 'trade') {
    for (const row of frame.data as { symbol: string }[])
      out.push({ key: 'trade|' + row.symbol, data: row })
  } else if (frame.channel === 'book') {
    for (const row of frame.data as { symbol: string }[])
      out.push({
        key: 'book|' + row.symbol + '|' + BOOK_DEPTH,
        data: { ...row, type: frame.type },
      })
  }
  return out.length ? out : null
}

interface WireOhlc {
  symbol: string
  open: number
  high: number
  low: number
  close: number
  trades: number
  volume: number
  interval_begin: string
  interval: number
}
interface WireTicker {
  symbol: string
  bid: number
  bid_qty: number
  ask: number
  ask_qty: number
  last: number
  volume: number
  vwap: number
  low: number
  high: number
  change: number
  change_pct: number
  trades: number
}
interface WireTrade {
  symbol: string
  side: 'buy' | 'sell'
  price: number
  qty: number
  trade_id: number
  timestamp: string
}
interface WireLevel {
  price: number
  qty: number
}
interface WireBook {
  symbol: string
  bids?: WireLevel[]
  asks?: WireLevel[]
  type?: string
  timestamp?: string
}

class KrakenFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket
  private books = new Map<
    string,
    { bids: { price: number; size: number }[]; asks: { price: number; size: number }[] }
  >()

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'Kraken',
      url: WS,
      heartbeatMs: 15000,
      staleMs: 60000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      heartbeat: () => ({ method: 'ping' }),
      decode: decodeKraken,
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => {
        this.books.clear()
        this.handlers.recovered()
      },
    })
  }

  private messages(type: 'subscribe' | 'unsubscribe', natives: string[]) {
    const groups = new Map<string, Subscription[]>()
    for (const native of natives) {
      const subscription = parseNative(native)
      const group =
        subscription.channel +
        (subscription.interval ? '|' + subscription.interval : '') +
        (subscription.depth ? '|' + subscription.depth : '')
      const list = groups.get(group) ?? []
      list.push(subscription)
      groups.set(group, list)
    }
    const out: unknown[] = []
    for (const list of groups.values()) {
      const params: Record<string, unknown> = {
        channel: list[0].channel,
        symbol: list.map((entry) => entry.symbol),
      }
      if (list[0].interval !== undefined) params.interval = list[0].interval
      if (list[0].depth !== undefined) params.depth = list[0].depth
      out.push({ method: type, params })
    }
    return out
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const minutes = minuteIntervals[interval]
    const symbol = instrument.streamSymbol
    if (!minutes || !symbol) return () => {}
    const native = 'ohlc|' + symbol + '|' + minutes
    return this.socket.subscribe(native, native, (data) => {
      const row = data as WireOhlc
      if (!row || row.interval !== minutes) return
      const stamp = Date.parse(row.interval_begin)
      const candle = bar(stamp, row.open, row.high, row.low, row.close, row.volume, row.trades)
      if (candle) cb(candle)
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    const symbol = instrument.streamSymbol
    if (!symbol) return () => {}
    const native = 'trade|' + symbol
    return this.socket.subscribe(native, native, (data) => {
      const row = data as WireTrade
      const time = Date.parse(row.timestamp)
      if (
        !row ||
        !Number.isFinite(row.price) ||
        !Number.isFinite(row.qty) ||
        !Number.isFinite(time)
      )
        return
      cb([
        {
          id: String(row.trade_id),
          price: row.price,
          size: row.qty,
          side: row.side === 'sell' ? 'sell' : 'buy',
          time,
        },
      ])
    })
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const symbol = instrument.streamSymbol
    if (!symbol) return () => {}
    const native = 'book|' + symbol + '|' + BOOK_DEPTH
    return this.socket.subscribe(native, native, (data) => {
      const row = data as WireBook
      if (!row) return
      const levelsToRows = (rows: WireLevel[] | undefined) =>
        (rows ?? []).map(
          (level) => [String(level.price), String(level.qty)] as [string, string],
        )
      const time = Date.now()
      if (row.type === 'snapshot' || !this.books.get(symbol)) {
        const book = snapshotBook(levelsToRows(row.bids), levelsToRows(row.asks), time)
        this.books.set(symbol, { bids: book.bids, asks: book.asks })
        cb(book)
        return
      }
      const current = this.books.get(symbol)
      if (!current) return
      const book = {
        bids: patchLevels(current.bids, levelsToRows(row.bids), 1, true),
        asks: patchLevels(current.asks, levelsToRows(row.asks), 1, false),
        time,
      }
      this.books.set(symbol, { bids: book.bids, asks: book.asks })
      cb(book)
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const symbol = instrument.streamSymbol
    if (!symbol) return () => {}
    const native = 'ticker|' + symbol
    return this.socket.subscribe(native, native, (data) => {
      const row = data as WireTicker
      if (!row) return
      const stats: MarketStats = { updatedAt: Date.now() }
      stats.price = row.last
      stats.bidPrice = row.bid
      stats.askPrice = row.ask
      stats.high24h = row.high
      stats.low24h = row.low
      stats.baseVolume24h = row.volume
      stats.changePct = row.change_pct
      if (Number.isFinite(row.vwap) && Number.isFinite(row.volume))
        stats.quoteVolume24h = row.vwap * row.volume
      if (row.bid > 0 && row.ask > 0) stats.midPrice = (row.bid + row.ask) / 2
      cb(stats)
    })
  }

  reconnect() {
    this.books.clear()
    this.socket.reconnect()
  }

  close() {
    this.books.clear()
    this.socket.close()
  }
}

export const krakenPairStep = (pair: KrakenPair) =>
  decimalsFromStep(Number(pair.tick_size))
