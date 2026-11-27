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
import { analyticsPoint, analyticsRows, type AnalyticsPoint, type AnalyticsWindow } from '../analytics'

/**
 * Kraken Derivatives (Kraken Futures) market data.
 *
 * REST: futures.kraken.com (public, keyless).
 * WS:   wss://futures.kraken.com/ws/v1 (ticker / trade / book feeds).
 *
 * The venue does not publish an OHLC WebSocket feed. Live candles are built
 * from the public trade feed and seeded once from the REST chart endpoint, so
 * the first candle of a subscription is anchored on real historical data
 * rather than starting at an arbitrary open.
 */
const REST = 'https://futures.kraken.com/derivatives/api/v3'
const CHARTS = 'https://futures.kraken.com/api/charts/v1'
const WS = 'wss://futures.kraken.com/ws/v1'

const resolution: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '12h': '12h',
  '1d': '1d',
  '1w': '1w',
}
export const krakenFuturesIntervals: Interval[] = Object.keys(
  resolution,
) as Interval[]

interface FuturesInstrument {
  symbol?: string
  type?: string
  tickSize?: number
  contractSize?: number
  tradeable?: boolean
  suspended?: boolean
  isExpired?: boolean
  tradfi?: boolean
  base?: string
  quote?: string
  pair?: string
  isin?: string
  openingDate?: string
  lastTradingTime?: string
  contractValueTradePrecision?: number
  fundingRateCoefficient?: number
}

interface FuturesTicker {
  symbol?: string
  last?: number
  lastTime?: string
  markPrice?: number
  bid?: number
  ask?: number
  bidSize?: number
  askSize?: number
  vol24h?: number
  volumeQuote?: number
  openInterest?: number
  open24h?: number
  high24h?: number
  low24h?: number
  change24h?: number
  relativeFundingRate?: number
  relativeFundingRatePrediction?: number
  indexPrice?: number
  pair?: string
  suspended?: boolean
  tag?: string
}

const typeOf = (instrument: FuturesInstrument) =>
  /^(PF|PI)_/.test(instrument.symbol ?? '') ? ('perp' as const) : ('futures' as const)

/** Parses the `_YYMMDD` expiry suffix used by Kraken's dated futures. */
export function krakenExpiry(symbol: string): number | undefined {
  const match = /_(\d{2})(\d{2})(\d{2})$/.exec(symbol)
  if (!match) return undefined
  const year = 2000 + Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  return Date.UTC(year, month - 1, day, 16, 0)
}

const contractMonth = (expiry: number) => {
  const date = new Date(expiry)
  return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0')
}

export class KrakenFuturesProvider implements ExchangeProvider {
  id = 'kraken-futures' as const
  label = 'Kraken Derivatives'
  docs = 'https://docs.kraken.com/api/docs/futures-api/trading/introduction'
  capabilities = {
    discovery: true,
    candles: true,
    liveCandles: true,
    stats: true,
    liveStats: true,
    trades: false,
    liveTrades: true,
    book: true,
    liveBook: true,
    funding: true,
    openInterest: true,
    fundingHistory: true,
    interestHistory: false,
    pageSize: 2000,
    history: 'Public chart endpoint; Kraken caps multi-year backfills per request.',
    orderBook: 'sequenced' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'restricted' as const,
    credentials: 'none' as const,
    delayed: false,
    notes: 'Public futures REST (futures.kraken.com) returns an empty Access-Control-Allow-Origin header, so web browsers block direct REST requests. Heartchart desktop and mobile apps use scoped native HTTPS for full discovery, historical candles, order book and funding history; WebSocket streams work everywhere. Open-interest history is not published; only current OI.',
  }
  private http = new ExchangeHttp('Kraken Derivatives', 70, 20000)
  private keys = new Map<string, string>()

  async discover(signal: AbortSignal): Promise<Discovery> {
    const envelope = await this.http.json<{
      result?: string
      instruments?: FuturesInstrument[]
    }>(REST + '/instruments', signal)
    const instruments: Instrument[] = []
    this.keys.clear()
    for (const row of envelope.instruments ?? []) {
      const symbol = row.symbol
      if (!symbol || row.tradeable === false || row.suspended || row.isExpired)
        continue
      const base = (row.base ?? '').toUpperCase()
      const quote = (row.quote ?? '').toUpperCase()
      if (!base || !quote) continue
      const type = typeOf(row)
      const expiry =
        type === 'futures'
          ? row.lastTradingTime
            ? Date.parse(row.lastTradingTime) || krakenExpiry(symbol)
            : krakenExpiry(symbol)
          : undefined
      const pricePrecision =
        row.tickSize !== undefined && row.tickSize > 0
          ? decimalsFromStep(row.tickSize)
          : 2
      const sizePrecision = Math.max(
        0,
        Math.min(12, row.contractValueTradePrecision ?? 4),
      )
      const key = marketKey('kraken-futures', type, symbol)
      this.keys.set(symbol, key)
      const label =
        type === 'perp'
          ? marketName(base) + ' perpetual'
          : marketName(base) +
            ' ' +
            (expiry ? contractMonth(expiry) : '') +
            ' futures'
      instruments.push({
        key,
        exchange: 'kraken-futures',
        type,
        symbol,
        apiSymbol: symbol,
        streamSymbol: symbol,
        base,
        quote,
        display: base + '/' + quote + (type === 'perp' ? ' PERP' : ' ' + (expiry ? contractMonth(expiry) : 'FUT')),
        name: label,
        pricePrecision,
        sizePrecision,
        tickSize: row.tickSize ?? 0,
        stepSize: Math.pow(10, -sizePrecision),
        contractSize: row.contractSize ?? 1,
        contractMultiplier: row.contractSize ?? 1,
        maxLeverage: row.fundingRateCoefficient
          ? Math.round(100 / (row.fundingRateCoefficient || 1))
          : undefined,
        fundingIntervalHours: type === 'perp' ? 1 : undefined,
        expiration: expiry,
        contractMonth: expiry ? contractMonth(expiry) : undefined,
        settlementPrice: undefined,
        continuous: false,
        timeframes: krakenFuturesIntervals,
        assetClass: 'crypto',
        instrumentType:
          type === 'perp' ? 'Perpetual' : 'Dated futures',
        listingExchange: 'Kraken Derivatives',
        executionVenue: 'Kraken Futures',
        country: 'US',
        currency: quote,
        quoteCurrency: quote,
        timezone: 'UTC',
        sessionId: 'crypto',
        latency: 'realtime',
        volumeSemantics: 'base',
        adjustment: 'unadjusted',
        isin: row.isin,
        derivative: true,
        underlying: base,
      })
    }
    return { instruments, stats: await this.tickerStats(signal) }
  }

  private async tickerStats(signal: AbortSignal) {
    const envelope = await this.http.json<{
      result?: string
      tickers?: FuturesTicker[]
    }>(REST + '/tickers', signal)
    const result: Record<string, MarketStats> = {}
    const at = Date.now()
    for (const row of envelope.tickers ?? []) {
      const key = row.symbol ? this.keys.get(row.symbol) : undefined
      if (!key) continue
      const stats = statsFromTicker(row, at)
      if (stats) result[key] = stats
    }
    return result
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const wanted = new Set(instruments.map((instrument) => instrument.key))
    const rows = await this.tickerStats(signal)
    return Object.fromEntries(
      Object.entries(rows).filter(([key]) => wanted.has(key)),
    )
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const frame = resolution[query_.interval]
    if (!frame)
      return { candles: [], hasMore: false, pageSize: this.capabilities.pageSize }
    const step = durationMs(query_.interval)
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: this.capabilities.pageSize,
      fetchPage: async (start, end, limit) => {
        const envelope = await this.http.json<{
          candles?: {
            time?: number
            open?: string
            high?: string
            low?: string
            close?: string
            volume?: string
          }[]
        }>(
          CHARTS +
            '/trade/' +
            encodeURIComponent(instrument.apiSymbol ?? instrument.symbol) +
            '/' +
            frame +
            '?' +
            // The chart endpoint takes seconds, unlike its millisecond payload.
            query({ from: Math.floor(start / 1000), to: Math.floor(end / 1000) }),
          signal,
        )
        if (!Array.isArray(envelope.candles)) return []
        return envelope.candles
          .map((row) =>
            bar(row.time, row.open, row.high, row.low, row.close, row.volume, 0),
          )
          .filter((row): row is Candle => row !== null)
          .filter((row) => row.timestamp >= start && row.timestamp <= end)
          .sort((a, b) => a.timestamp - b.timestamp)
          .slice(0, limit)
      },
    })
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    const envelope = await this.http.json<{
      rates?: { timestamp?: string; relativeFundingRate?: number; fundingRate?: number }[]
    }>(
      REST +
        '/historical-funding-rates?' +
        query({ symbol: instrument.apiSymbol ?? instrument.symbol }),
      signal,
    )
    return analyticsRows(
      envelope.rates ?? [],
      range,
      (row) => {
        const time = row.timestamp ? Date.parse(row.timestamp) : NaN
        const rate = number(row.relativeFundingRate)
        return Number.isFinite(time) && rate !== undefined
          ? analyticsPoint(time, rate)
          : undefined
      },
    )
  }

  async trades(): Promise<Trade[]> {
    return []
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const envelope = await this.http.json<{
      orderBook?: { bids?: [number, number][]; asks?: [number, number][] }
    }>(
      REST +
        '/orderbook?' +
        query({ symbol: instrument.apiSymbol ?? instrument.symbol }),
      signal,
    )
    const rows = envelope.orderBook
    return snapshotBook(
      rows?.bids?.map(([price, qty]) => [String(price), String(qty)] as [string, string]),
      rows?.asks?.map(([price, qty]) => [String(price), String(qty)] as [string, string]),
      Date.now(),
    )
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new KrakenFuturesFeed(handlers, (instrument, interval) =>
      this.latestCandle(instrument, interval),
    )
  }

  /** Fetches the current candle so live trade aggregation starts from real OHLC. */
  private async latestCandle(
    instrument: Instrument,
    interval: Interval,
  ): Promise<Candle | undefined> {
    const frame = resolution[interval]
    if (!frame) return undefined
    const step = durationMs(interval)
    const end = Date.now()
    try {
      const page = await this.candles(
        {
          instrument,
          interval,
          start: end - step * 2,
          end,
          limit: 4,
        },
        new AbortController().signal,
      )
      return page.candles.at(-1)
    } catch {
      return undefined
    }
  }
}

// ---------------------------------------------------------------------------
// WebSocket v1
// ---------------------------------------------------------------------------

function statsFromTicker(
  row: FuturesTicker | undefined,
  at: number,
): MarketStats | undefined {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: at }
  stats.price = number(row.last)
  stats.markPrice = number(row.markPrice)
  stats.bidPrice = number(row.bid)
  stats.askPrice = number(row.ask)
  stats.high24h = number(row.high24h)
  stats.low24h = number(row.low24h)
  stats.baseVolume24h = number(row.vol24h)
  stats.quoteVolume24h = number(row.volumeQuote)
  stats.prevDayPrice = number(row.open24h)
  stats.indexPrice = number(row.indexPrice)
  stats.changePct = number(row.change24h)
  const funding = number(row.relativeFundingRate)
  if (funding !== undefined) {
    stats.fundingRate = funding
    stats.fundingIntervalHours = 1
  }
  const oi = number(row.openInterest)
  const reference = stats.markPrice ?? stats.price
  if (oi !== undefined) {
    stats.openInterest = oi
    stats.openInterestContracts = oi
    if (reference !== undefined) stats.openInterestValue = oi * reference
  }
  if (
    stats.price !== undefined &&
    stats.prevDayPrice !== undefined &&
    stats.prevDayPrice > 0
  )
    stats.changePct = (stats.price / stats.prevDayPrice - 1) * 100
  return Object.keys(stats).length > 1 ? stats : undefined
}

// ---------------------------------------------------------------------------
// WebSocket v1
// ---------------------------------------------------------------------------

interface FeedKey {
  feed: 'ticker' | 'trade' | 'book'
  symbol: string
}

const NATIVE = (feed: FeedKey['feed'], symbol: string) => feed + '|' + symbol

function decodeKrakenFutures(
  message: unknown,
): { key: string; data: unknown }[] | null {
  const frame = message as {
    feed?: string
    product_id?: string
    event?: string
  }
  if (!frame || !frame.feed || !frame.product_id) return null
  const symbol = frame.product_id
  switch (frame.feed) {
    case 'ticker':
      return [{ key: NATIVE('ticker', symbol), data: frame }]
    case 'trade':
    case 'trade_snapshot':
      return [{ key: NATIVE('trade', symbol), data: frame }]
    case 'book':
    case 'book_snapshot':
      return [{ key: NATIVE('book', symbol), data: frame }]
    default:
      return null
  }
}

interface WireTrade {
  product_id?: string
  uid?: string
  side?: string
  qty?: number
  price?: number
  time?: number
  seq?: number
  trades?: WireTrade[]
}

interface WireBookFrame {
  product_id?: string
  side?: 'buy' | 'sell'
  price?: number
  qty?: number
  bids?: { price: number; qty: number }[]
  asks?: { price: number; qty: number }[]
  timestamp?: number
}

interface CandleState {
  candle: Candle
  seeded: boolean
  buffer: Trade[]
}

class KrakenFuturesFeed implements ExchangeFeed {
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
      name: 'Kraken Derivatives',
      url: WS,
      heartbeatMs: 20000,
      staleMs: 60000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      // The server pushes a heartbeat feed every few seconds.
      heartbeat: () => undefined,
      decode: decodeKrakenFutures,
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
    const groups = new Map<string, string[]>()
    for (const native of natives) {
      const [feed, symbol] = native.split('|')
      if (!feed || !symbol) continue
      const list = groups.get(feed) ?? []
      list.push(symbol)
      groups.set(feed, list)
    }
    const out: unknown[] = []
    for (const [feed, symbols] of groups)
      out.push({ event: type, feed, product_ids: symbols })
    if (type === 'subscribe' && groups.size)
      out.push({ event: 'subscribe', feed: 'heartbeat' })
    return out
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const symbol = instrument.streamSymbol
    if (!symbol || !resolution[interval]) return () => {}
    const step = durationMs(interval)
    const id = symbol + '|' + interval
    const state = this.candles.get(id) ?? {
      candle: {
        timestamp: Math.floor(Date.now() / step) * step,
        open: NaN,
        high: NaN,
        low: NaN,
        close: NaN,
        volume: 0,
        trades: 0,
      },
      seeded: false,
      buffer: [],
    }
    this.candles.set(id, state)
    void this.seed(instrument, interval).then((seed) => {
      if (!state.seeded) {
        state.seeded = true
        if (seed) {
          const bucket = Math.floor(seed.timestamp / step) * step
          // Reuse the seed only when it is the bucket being built.
          if (bucket === Math.floor(Date.now() / step) * step) state.candle = { ...seed }
        }
        const buffered = state.buffer
        state.buffer = []
        for (const trade of buffered) this.applyTrade(state, trade, step, cb)
      }
    })
    const stopTrade = this.socket.subscribe(NATIVE('trade', symbol), NATIVE('trade', symbol), (data) => {
      const frame = data as WireTrade
      const rows = frame.trades ?? [frame]
      for (const row of rows) {
        const price = number(row.price)
        const size = number(row.qty)
        const time = number(row.time)
        if (price === undefined || size === undefined || time === undefined) continue
        const trade: Trade = {
          id: String(row.uid ?? row.seq ?? time),
          price,
          size,
          side: row.side === 'sell' ? 'sell' : 'buy',
          time,
        }
        if (!state.seeded) {
          state.buffer.push(trade)
          if (state.buffer.length > 2000) state.buffer.shift()
          continue
        }
        this.applyTrade(state, trade, step, cb)
      }
    })
    return () => {
      stopTrade()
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
    if (bucket > candle.timestamp) {
      candle = {
        timestamp: bucket,
        open: trade.price,
        high: trade.price,
        low: trade.price,
        close: trade.price,
        volume: trade.size,
        trades: 1,
      }
    } else if (bucket === candle.timestamp) {
      if (!Number.isFinite(candle.open)) {
        candle = {
          ...candle,
          open: trade.price,
          high: trade.price,
          low: trade.price,
          close: trade.price,
          volume: 0,
          trades: 0,
        }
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
    const symbol = instrument.streamSymbol
    if (!symbol) return () => {}
    return this.socket.subscribe(NATIVE('trade', symbol), NATIVE('trade', symbol), (data) => {
      const frame = data as WireTrade
      const rows = frame.trades ?? [frame]
      const parsed = rows.flatMap((row) => {
        const price = number(row.price)
        const size = number(row.qty)
        const time = number(row.time)
        if (price === undefined || size === undefined || time === undefined) return []
        return [
          {
            id: String(row.uid ?? row.seq ?? time),
            price,
            size,
            side: row.side === 'sell' ? ('sell' as const) : ('buy' as const),
            time,
          },
        ]
      })
      if (parsed.length) cb(parsed)
    })
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const symbol = instrument.streamSymbol
    if (!symbol) return () => {}
    return this.socket.subscribe(NATIVE('book', symbol), NATIVE('book', symbol), (data) => {
      const frame = data as WireBookFrame & { feed?: string }
      const time = Number(frame.timestamp) || Date.now()
      const rows = (list: { price: number; qty: number }[] | undefined) =>
        (list ?? []).map(
          (level) => [String(level.price), String(level.qty)] as [string, string],
        )
      if (frame.feed === 'book_snapshot' || !this.books.get(symbol)) {
        const book = snapshotBook(rows(frame.bids), rows(frame.asks), time)
        this.books.set(symbol, { bids: book.bids, asks: book.asks })
        cb(book)
        return
      }
      const current = this.books.get(symbol)
      if (!current || frame.price === undefined) return
      const change = [[String(frame.price), String(frame.qty ?? 0)] as [string, string]]
      const book = {
        bids:
          frame.side === 'sell'
            ? current.bids
            : patchLevels(current.bids, change, 1, true),
        asks:
          frame.side === 'sell'
            ? patchLevels(current.asks, change, 1, false)
            : current.asks,
        time,
      }
      this.books.set(symbol, { bids: book.bids, asks: book.asks })
      cb(book)
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const symbol = instrument.streamSymbol
    if (!symbol) return () => {}
    return this.socket.subscribe(NATIVE('ticker', symbol), NATIVE('ticker', symbol), (data) => {
      const row = data as {
        last?: number
        markPrice?: number
        bid?: number
        ask?: number
        volume?: number
        volumeQuote?: number
        openInterest?: number
        open?: number
        high?: number
        low?: number
        change?: number
        relative_funding_rate?: number
        index?: number
        next_funding_rate_time?: number
      }
      const stats: MarketStats = { updatedAt: Date.now() }
      stats.price = number(row.last)
      stats.markPrice = number(row.markPrice)
      stats.bidPrice = number(row.bid)
      stats.askPrice = number(row.ask)
      stats.baseVolume24h = number(row.volume)
      stats.quoteVolume24h = number(row.volumeQuote)
      stats.prevDayPrice = number(row.open)
      stats.high24h = number(row.high)
      stats.low24h = number(row.low)
      stats.indexPrice = number(row.index)
      const funding = number(row.relative_funding_rate)
      if (funding !== undefined) {
        stats.fundingRate = funding
        stats.fundingIntervalHours = 1
      }
      const next = number(row.next_funding_rate_time)
      if (next !== undefined) stats.nextFundingAt = next
      const oi = number(row.openInterest)
      if (oi !== undefined) {
        stats.openInterest = oi
        stats.openInterestContracts = oi
        const reference = stats.markPrice ?? stats.price
        if (reference !== undefined) stats.openInterestValue = oi * reference
      }
      if (
        stats.price !== undefined &&
        stats.prevDayPrice !== undefined &&
        stats.prevDayPrice > 0
      )
        stats.changePct = (stats.price / stats.prevDayPrice - 1) * 100
      cb(stats)
    })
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
