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
import { decimalsFromStep, durationMs, marketName, type Candle, type Interval } from '../market'

/**
 * Coinbase spot market data.
 *
 * REST: api.exchange.coinbase.com (public, CORS `*`, no auth).
 * Live: the public Coinbase Exchange WebSocket. The Advanced Trade REST API is
 * intentionally not used because it sends no CORS headers, and its WebSocket
 * `candles` channel only serves 5-minute buckets, which would silently
 * mislabel 1m/1h live bars. Live candles are therefore aggregated from the
 * public `matches` feed and seeded once from REST history.
 */
const REST = 'https://api.exchange.coinbase.com'
const WS = 'wss://ws-feed.exchange.coinbase.com'

/** Coinbase Exchange native candle granularities, in seconds. */
const restGranularity: Partial<Record<Interval, number>> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '6h': 21600,
  '1d': 86400,
}
export const coinbaseIntervals: Interval[] = Object.keys(restGranularity) as Interval[]

interface CoinbaseProduct {
  id: string
  base_currency: string
  quote_currency: string
  display_name?: string
  status?: string
  trading_disabled?: boolean
  post_only?: boolean
  limit_only?: boolean
  auction_mode?: boolean
  base_increment?: string
  quote_increment?: string
  base_min_size?: string
  base_max_size?: string
  min_market_funds?: string
}

const active = (product: CoinbaseProduct) =>
  (product.status ?? 'online') === 'online' &&
  !product.trading_disabled &&
  !product.auction_mode &&
  !!product.base_currency &&
  !!product.quote_currency

const stepDecimals = (step: string | undefined) =>
  decimalsFromStep(Number(step ?? '1'))

export class CoinbaseProvider implements ExchangeProvider {
  id = 'coinbase' as const
  label = 'Coinbase'
  docs = 'https://docs.cdp.coinbase.com/exchange/docs/welcome'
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
    pageSize: 300,
    history: '300 candles per request; Coinbase retains several years of granularity.',
    orderBook: 'sequenced' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
    notes: 'Public Coinbase Exchange REST API and Exchange WebSocket feed; no key needed.',
  }
  // Discovery and candle reads are rate-limited, so requests are paced.
  private http = new ExchangeHttp('Coinbase', 90, 20000)

  async discover(signal: AbortSignal): Promise<Discovery> {
    const products = await this.http.json<CoinbaseProduct[]>(
      REST + '/products',
      signal,
    )
    const instruments: Instrument[] = []
    if (!Array.isArray(products)) return { instruments, stats: {} }
    for (const product of products) {
      if (!active(product)) continue
      const base = product.base_currency.toUpperCase()
      const quote = product.quote_currency.toUpperCase()
      const tickSize = Number(product.quote_increment) || 0
      const stepSize = Number(product.base_increment) || 0
      instruments.push({
        key: marketKey('coinbase', 'spot', product.id),
        exchange: 'coinbase',
        type: 'spot',
        symbol: product.id,
        base,
        quote,
        display: base + '/' + quote,
        name: product.display_name ?? marketName(base) + ' spot',
        pricePrecision: -1,
        sizePrecision: stepDecimals(product.base_increment),
        tickSize,
        stepSize,
        contractSize: 1,
        timeframes: coinbaseIntervals,
        minNotional: Number(product.min_market_funds) || undefined,
        assetClass: 'crypto',
        instrumentType: 'Spot pair',
        listingExchange: 'Coinbase',
        executionVenue: 'Coinbase Exchange',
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
    return { instruments, stats: {} }
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const result: Record<string, MarketStats> = {}
    // The public Exchange API exposes 24h statistics per product only. Keep the
    // fan-out bounded; callers refresh at most a few dozen tracked instruments.
    const batch: Instrument[] = []
    for (const instrument of instruments) {
      if (instrument.type !== 'spot') continue
      batch.push(instrument)
      if (batch.length >= 12) {
        await this.statsBatch(batch, result, signal)
        batch.length = 0
      }
    }
    await this.statsBatch(batch, result, signal)
    return result
  }

  private async statsBatch(
    instruments: Instrument[],
    result: Record<string, MarketStats>,
    signal: AbortSignal,
  ) {
    await Promise.all(
      instruments.map(async (instrument) => {
        try {
          const row = await this.http.json<{
            open?: string
            high?: string
            low?: string
            last?: string
            volume?: string
          }>(
            REST +
              '/products/' +
              encodeURIComponent(instrument.symbol) +
              '/stats',
            signal,
          )
          const stats: MarketStats = { updatedAt: Date.now() }
          stats.price = number(row.last)
          stats.prevDayPrice = number(row.open)
          stats.high24h = number(row.high)
          stats.low24h = number(row.low)
          stats.baseVolume24h = number(row.volume)
          if (
            stats.price !== undefined &&
            stats.prevDayPrice !== undefined &&
            stats.prevDayPrice > 0
          )
            stats.changePct = (stats.price / stats.prevDayPrice - 1) * 100
          result[instrument.key] = stats
        } catch {
          /* one failed product must not drop the rest of the batch */
        }
      }),
    )
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const granularity = restGranularity[query_.interval]
    if (!granularity)
      return { candles: [], hasMore: false, pageSize: this.capabilities.pageSize }
    const pageSize = this.capabilities.pageSize
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step: query_.interval === '1d' ? 86_400_000 : granularity * 1000,
      pageSize,
      fetchPage: async (start, end, limit) => {
        const rows = await this.http.json<unknown[][]>(
          REST +
            '/products/' +
            encodeURIComponent(instrument.symbol) +
            '/candles?' +
            query({
              granularity,
              start: new Date(start).toISOString(),
              end: new Date(end).toISOString(),
            }),
          signal,
        )
        if (!Array.isArray(rows)) return []
        return rows
          // [time, low, high, open, close, volume]
          .map((row) =>
            bar(
              Number(row[0]) * 1000,
              row[3],
              row[2],
              row[1],
              row[4],
              row[5],
              0,
            ),
          )
          .filter((row): row is Candle => row !== null)
          .filter((row) => row.timestamp >= start && row.timestamp <= end)
          .sort((a, b) => a.timestamp - b.timestamp)
          .slice(-limit)
      },
    })
  }

  async trades(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<Trade[]> {
    const rows = await this.http.json<
      {
        trade_id?: number | string
        price?: string
        size?: string
        side?: string
        time?: string
      }[]
    >(
      REST +
        '/products/' +
        encodeURIComponent(instrument.symbol) +
        '/trades?' +
        query({ limit: Math.min(1000, Math.max(1, limit)) }),
      signal,
    )
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row) => {
      const price = number(row.price)
      const size = number(row.size)
      const time = row.time ? Date.parse(row.time) : NaN
      if (price === undefined || size === undefined || !Number.isFinite(time))
        return []
      return [
        {
          id: String(row.trade_id ?? time + ':' + price + ':' + size),
          price,
          size,
          side: row.side === 'sell' ? ('sell' as const) : ('buy' as const),
          time,
        },
      ]
    })
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const rows = await this.http.json<{
      bids?: [string, string][]
      asks?: [string, string][]
    }>(
      REST +
        '/products/' +
        encodeURIComponent(instrument.symbol) +
        '/book?' +
        query({ level: 2 }),
      signal,
    )
    return snapshotBook(
      rows?.bids,
      rows?.asks,
      Date.now(),
    )
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new CoinbaseFeed(handlers, (instrument, interval) =>
      this.latestCandle(instrument, interval),
    )
  }

  /** Seeds live candle aggregation from real REST OHLC instead of a guess. */
  private async latestCandle(
    instrument: Instrument,
    interval: Interval,
  ): Promise<Candle | undefined> {
    const step = durationMs(interval)
    if (!step) return undefined
    const end = Date.now()
    try {
      const page = await this.candles(
        { instrument, interval, start: end - step * 2, end, limit: 4 },
        new AbortController().signal,
      )
      return page.candles.at(-1)
    } catch {
      return undefined
    }
  }
}


// ---------------------------------------------------------------------------
// Coinbase Exchange public WebSocket
// ---------------------------------------------------------------------------

interface WireTicker {
  type?: string
  product_id?: string
  price?: string
  open_24h?: string
  volume_24h?: string
  low_24h?: string
  high_24h?: string
  best_bid?: string
  best_ask?: string
}
interface WireMatch {
  type?: string
  product_id?: string
  trade_id?: number
  side?: string
  size?: string
  price?: string
  time?: string
}
interface WireSnapshot {
  type?: string
  product_id?: string
  bids?: [string, string][]
  asks?: [string, string][]
}
interface WireL2Update {
  type?: string
  product_id?: string
  changes?: [string, string, string][]
}
interface CandleState {
  candle: Candle
  seeded: boolean
  buffer: Trade[]
}

export function decodeCoinbase(
  message: unknown,
): { key: string; data: unknown }[] | null {
  const frame = message as {
    type?: string
    product_id?: string
  }
  if (!frame || typeof frame.type !== 'string' || !frame.product_id) return null
  switch (frame.type) {
    case 'ticker':
      return [{ key: 'ticker|' + frame.product_id, data: frame }]
    case 'match':
    case 'last_match':
      return [{ key: 'matches|' + frame.product_id, data: frame }]
    case 'snapshot':
    case 'l2update':
      return [{ key: 'book|' + frame.product_id, data: frame }]
    default:
      return null
  }
}

const NOOP = () => {}

class CoinbaseFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket
  private books = new Map<
    string,
    { bids: { price: number; size: number }[]; asks: { price: number; size: number }[] }
  >()
  private candles = new Map<string, CandleState>()

  constructor(
    private handlers: FeedHandlers,
    private seed: (instrument: Instrument, interval: Interval) => Promise<Candle | undefined>,
  ) {
    this.socket = new ChannelSocket({
      name: 'Coinbase',
      url: WS,
      heartbeatMs: 20000,
      staleMs: 45000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      // The server pushes heartbeat frames while subscribed.
      heartbeat: () => undefined,
      decode: decodeCoinbase,
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => {
        this.books.clear()
        this.candles.clear()
        this.handlers.recovered()
      },
    })
  }

  private messages(type: 'subscribe' | 'unsubscribe', natives: string[]) {
    const channels = new Map<string, string[]>()
    for (const native of natives) {
      const [prefix, product] = native.split('|')
      if (!prefix || !product) continue
      const channel = prefix === 'book' ? 'level2_batch' : prefix
      const list = channels.get(channel) ?? []
      list.push(product)
      channels.set(channel, list)
    }
    const out: unknown[] = []
    for (const [channel, productIds] of channels) {
      out.push({ type, product_ids: productIds, channels: [channel] })
      if (type === 'subscribe' && channel !== 'heartbeat')
        out.push({ type: 'subscribe', product_ids: productIds, channels: ['heartbeat'] })
    }
    return out
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const step = durationMs(interval)
    const symbol = instrument.symbol
    const id = symbol + '|' + interval
    if (!step) return NOOP
    const state = this.candles.get(id) ?? {
      candle: {
        timestamp: Math.floor(Date.now() / step) * step,
        open: Number.NaN,
        high: Number.NaN,
        low: Number.NaN,
        close: Number.NaN,
        volume: 0,
        trades: 0,
      },
      seeded: false,
      buffer: [],
    }
    this.candles.set(id, state)
    void this.seed(instrument, interval).then((seed) => {
      if (state.seeded) return
      state.seeded = true
      const bucket = Math.floor(Date.now() / step) * step
      if (seed && Math.floor(seed.timestamp / step) * step === bucket)
        state.candle = { ...seed }
      const buffered = state.buffer
      state.buffer = []
      for (const trade of buffered) this.applyTrade(state, trade, step, cb)
    })
    const stop = this.socket.subscribe(
      'matches|' + symbol,
      'matches|' + symbol,
      (data) => {
        const frame = data as WireMatch
        const trade = matchToTrade(frame)
        if (!trade) return
        if (!state.seeded) {
          state.buffer.push(trade)
          if (state.buffer.length > 2000) state.buffer.shift()
          return
        }
        this.applyTrade(state, trade, step, cb)
      },
    )
    return () => {
      stop()
      setTimeout(() => {
        const live = this.candles.get(id)
        if (live && !live.buffer.length) this.candles.delete(id)
      }, 4000)
    }
  }

  private applyTrade(
    state: CandleState,
    trade: Trade,
    step: number,
    cb: (candle: Candle) => void,
  ) {
    const bucket = Math.floor(trade.time / step) * step
    let candle = state.candle
    if (bucket > candle.timestamp)
      candle = {
        timestamp: bucket,
        open: trade.price,
        high: trade.price,
        low: trade.price,
        close: trade.price,
        volume: trade.size,
        trades: 1,
      }
    else if (bucket === candle.timestamp) {
      if (!Number.isFinite(candle.open))
        candle = {
          ...candle,
          open: trade.price,
          high: trade.price,
          low: trade.price,
          close: trade.price,
          volume: 0,
          trades: 0,
        }
      candle.high = Math.max(candle.high, trade.price)
      candle.low = Math.min(candle.low, trade.price)
      candle.close = trade.price
      candle.volume += trade.size
      candle.trades += 1
    } else return
    state.candle = candle
    if (Number.isFinite(candle.open)) cb({ ...candle })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    return this.socket.subscribe(
      'matches|' + instrument.symbol,
      'matches|' + instrument.symbol,
      (data) => {
        const trade = matchToTrade(data as WireMatch)
        if (trade) cb([trade])
      },
    )
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    return this.socket.subscribe(
      'book|' + instrument.symbol,
      'book|' + instrument.symbol,
      (data) => {
        const frame = data as WireSnapshot & WireL2Update
        const product = frame.product_id ?? instrument.symbol
        const time = Date.now()
        if (frame.type === 'snapshot' || !this.books.get(product)) {
          const book = snapshotBook(frame.bids, frame.asks, time)
          this.books.set(product, { bids: book.bids, asks: book.asks })
          cb(book)
          return
        }
        const current = this.books.get(product)
        if (!current) return
        const changes = frame.changes ?? []
        const bidChanges = changes
          .filter((change) => change[0] === 'buy')
          .map((change) => [change[1], change[2]] as [string, string])
        const askChanges = changes
          .filter((change) => change[0] === 'sell')
          .map((change) => [change[1], change[2]] as [string, string])
        const book = {
          bids: patchLevels(current.bids, bidChanges, 1, true),
          asks: patchLevels(current.asks, askChanges, 1, false),
          time,
        }
        this.books.set(product, { bids: book.bids, asks: book.asks })
        cb(book)
      },
    )
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    return this.socket.subscribe(
      'ticker|' + instrument.symbol,
      'ticker|' + instrument.symbol,
      (data) => {
        const row = data as WireTicker
        if (!row || row.type !== 'ticker') return
        const stats: MarketStats = { updatedAt: Date.now() }
        stats.price = number(row.price)
        stats.prevDayPrice = number(row.open_24h)
        stats.high24h = number(row.high_24h)
        stats.low24h = number(row.low_24h)
        stats.baseVolume24h = number(row.volume_24h)
        stats.bidPrice = number(row.best_bid)
        stats.askPrice = number(row.best_ask)
        if (
          stats.price !== undefined &&
          stats.prevDayPrice !== undefined &&
          stats.prevDayPrice > 0
        )
          stats.changePct = (stats.price / stats.prevDayPrice - 1) * 100
        if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
          stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
        cb(stats)
      },
    )
  }

  reconnect() {
    this.books.clear()
    this.candles.clear()
    this.socket.reconnect()
  }

  close() {
    this.books.clear()
    this.candles.clear()
    this.socket.close()
  }
}

/**
 * Coinbase reports the *maker* side on match messages, so the aggressor side is
 * the opposite one. A match without a side is not turned into a fake direction.
 */
export function matchToTrade(frame: WireMatch | undefined): Trade | undefined {
  if (!frame) return undefined
  const price = number(frame.price)
  const size = number(frame.size)
  const time = frame.time ? Date.parse(frame.time) : Number.NaN
  if (price === undefined || size === undefined || !Number.isFinite(time))
    return undefined
  return {
    id: String(frame.trade_id ?? time + ':' + price + ':' + size),
    price,
    size,
    side: frame.side === 'buy' ? 'sell' : 'buy',
    time,
  }
}
