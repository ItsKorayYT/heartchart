import { ExchangeHttp, number, query } from './http'
import {
  bar,
  bybitInterval,
  bybitIntervals,
  candleWindow,
} from './common'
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
  MarketType,
  OrderBook,
  Trade,
} from './types'
import { ChannelSocket, combineStates } from '../stream'
import { BybitBook, snapshotBook } from './book'
import { durationMs, marketName, type Candle, type Interval } from '../market'
import { analyticsDay, analyticsPoint, analyticsRows, olderAnalytics, openInterestPoint, type AnalyticsWindow } from '../analytics'

const REST = 'https://api.bybit.com'
const SPOT_WS = 'wss://stream.bybit.com/v5/public/spot'
const LINEAR_WS = 'wss://stream.bybit.com/v5/public/linear'
const STABLE_QUOTES = new Set(['USDT', 'USDC'])

interface Envelope<T> {
  retCode: number
  retMsg: string
  result: T
}
interface SpotInstrument {
  symbol: string
  baseCoin: string
  quoteCoin: string
  status: string
  lotSizeFilter: {
    basePrecision: string
    minOrderAmt: string
  }
  priceFilter: { tickSize: string }
}
interface LinearInstrument {
  symbol: string
  contractType: string
  status: string
  baseCoin: string
  quoteCoin: string
  priceScale: string
  leverageFilter?: { maxLeverage: string }
  priceFilter?: { tickSize: string }
  lotSizeFilter: {
    qtyStep: string
    minNotionalValue?: string
  }
  fundingInterval?: number
}
interface Ticker {
  symbol: string
  lastPrice: string
  indexPrice?: string
  markPrice?: string
  prevPrice24h: string
  price24hPcnt: string
  highPrice24h?: string
  lowPrice24h?: string
  volume24h: string
  turnover24h: string
  openInterest?: string
  openInterestValue?: string
  fundingRate?: string
  fundingIntervalHour?: string
  nextFundingTime?: string
  bid1Price?: string
  ask1Price?: string
}
interface TradeRow {
  execId: string
  symbol: string
  price: string
  size: string
  side: string
  time: string
}
interface BookRow {
  s: string
  b: [string, string][]
  a: [string, string][]
  ts: number
  u: number
  seq: number
}

const decimals = (value: unknown) => {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  const text = n.toFixed(12).replace(/0+$/, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : Math.min(12, text.length - dot - 1)
}

const tickerStats = (row: Ticker, perp: boolean): MarketStats => ({
  price: number(row.lastPrice),
  bidPrice: number(row.bid1Price),
  askPrice: number(row.ask1Price),
  high24h: number(row.highPrice24h),
  low24h: number(row.lowPrice24h),
  markPrice: number(row.markPrice),
  indexPrice: number(row.indexPrice),
  midPrice:
    number(row.bid1Price) !== undefined && number(row.ask1Price) !== undefined
      ? (number(row.bid1Price)! + number(row.ask1Price)!) / 2
      : undefined,
  prevDayPrice: number(row.prevPrice24h),
  changePct:
    number(row.price24hPcnt) !== undefined
      ? number(row.price24hPcnt)! * 100
      : undefined,
  baseVolume24h: number(row.volume24h),
  quoteVolume24h: number(row.turnover24h),
  openInterest: perp ? number(row.openInterest) : undefined,
  openInterestValue: perp ? number(row.openInterestValue) : undefined,
  fundingRate: perp ? number(row.fundingRate) : undefined,
  nextFundingAt: perp ? number(row.nextFundingTime) : undefined,
  fundingIntervalHours: perp
    ? number(row.fundingIntervalHour) ?? undefined
    : undefined,
  updatedAt: Date.now(),
})

interface BybitRawBook extends OrderBook {
  u: number
  seq: number
}

export class BybitProvider implements ExchangeProvider {
  id = 'bybit' as const
  label = 'Bybit'
  docs = 'https://bybit-exchange.github.io/docs/v5/intro'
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
    funding: true,
    openInterest: true,
    pageSize: 1000,
    history: '1,000 candles per request; provider retention applies to older data.',
    orderBook: 'sequenced' as const,
    fundingHistory: true,
    interestHistory: true,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
  }
  private http = new ExchangeHttp('Bybit', 40, 15000)

  private async instruments(category: 'spot' | 'linear', signal: AbortSignal) {
    const rows: (SpotInstrument | LinearInstrument)[] = []
    let cursor = ''
    for (let page = 0; page < 4; page++) {
      const payload = await this.http.json<
        Envelope<{
          category: string
          list: (SpotInstrument | LinearInstrument)[]
          nextPageCursor?: string
        }>
      >(
        REST +
          '/v5/market/instruments-info?' +
          query({ category, limit: 1000, cursor: cursor || undefined }),
        signal,
      )
      rows.push(...payload.result.list)
      cursor = payload.result.nextPageCursor ?? ''
      if (!cursor) break
    }
    return rows
  }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const [spot, linear] = await Promise.all([
      this.instruments('spot', signal),
      this.instruments('linear', signal),
    ])
    const instruments: Instrument[] = []
    for (const row of spot as SpotInstrument[]) {
      if (row.status !== 'Trading' || !STABLE_QUOTES.has(row.quoteCoin)) continue
      instruments.push({
        key: marketKey('bybit', 'spot', row.symbol),
        exchange: 'bybit',
        type: 'spot',
        symbol: row.symbol,
        base: row.baseCoin,
        quote: row.quoteCoin,
        display: row.baseCoin + '/' + row.quoteCoin,
        name: marketName(row.baseCoin) + ' spot',
        pricePrecision: decimals(row.priceFilter.tickSize),
        sizePrecision: decimals(row.lotSizeFilter.basePrecision),
        tickSize: Number(row.priceFilter.tickSize),
        stepSize: Number(row.lotSizeFilter.basePrecision),
        contractSize: 1,
        timeframes: [...bybitIntervals],
        minNotional: Number(row.lotSizeFilter.minOrderAmt) || undefined,
      })
    }
    for (const row of linear as LinearInstrument[]) {
      if (
        row.contractType !== 'LinearPerpetual' ||
        row.status !== 'Trading' ||
        row.quoteCoin !== 'USDT'
      )
        continue
      const tickSize = row.priceFilter?.tickSize ?? ''
      instruments.push({
        key: marketKey('bybit', 'perp', row.symbol),
        exchange: 'bybit',
        type: 'perp',
        symbol: row.symbol,
        base: row.baseCoin,
        quote: row.quoteCoin,
        display: row.baseCoin + '/' + row.quoteCoin,
        name: marketName(row.baseCoin) + ' perpetual',
        pricePrecision: tickSize
          ? decimals(tickSize)
          : Math.max(0, Math.min(12, Number(row.priceScale) || 0)),
        sizePrecision: decimals(row.lotSizeFilter.qtyStep),
        tickSize: Number(tickSize),
        stepSize: Number(row.lotSizeFilter.qtyStep),
        contractSize: 1,
        maxLeverage: number(row.leverageFilter?.maxLeverage),
        fundingIntervalHours: row.fundingInterval
          ? row.fundingInterval / 60
          : undefined,
        timeframes: [...bybitIntervals],
        minNotional: number(row.lotSizeFilter.minNotionalValue),
      })
    }
    const stats: Record<string, MarketStats> = {}
    await Promise.allSettled([
      this.allTickers('spot', signal).then((rows) => {
        for (const row of rows)
          stats[marketKey('bybit', 'spot', row.symbol)] = tickerStats(row, false)
      }),
      this.allTickers('linear', signal).then((rows) => {
        for (const row of rows)
          stats[marketKey('bybit', 'perp', row.symbol)] = tickerStats(row, true)
      }),
    ])
    return { instruments, stats }
  }

  private async allTickers(category: 'spot' | 'linear', signal: AbortSignal) {
    const payload = await this.http.json<Envelope<{ list: Ticker[] }>>(
      REST + '/v5/market/tickers?' + query({ category }),
      signal,
    )
    return payload.result.list
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const result: Record<string, MarketStats> = {}
    for (const category of ['spot', 'linear'] as const) {
      const group = instruments.filter((instrument) =>
        category === 'spot'
          ? instrument.type === 'spot'
          : instrument.type === 'perp',
      )
      if (!group.length) continue
      try {
        if (group.length <= 3) {
          for (const instrument of group) {
            const payload = await this.http.json<Envelope<{ list: Ticker[] }>>(
              REST +
                '/v5/market/tickers?' +
                query({ category, symbol: instrument.symbol }),
              signal,
            )
            const row = payload.result.list[0]
            if (row)
              result[instrument.key] = tickerStats(row, category === 'linear')
          }
        } else {
          const rows = await this.allTickers(category, signal)
          const wanted = new Set(group.map((instrument) => instrument.symbol))
          for (const row of rows)
            if (wanted.has(row.symbol))
              result[marketKey('bybit', category === 'spot' ? 'spot' : 'perp', row.symbol)] =
                tickerStats(row, category === 'linear')
        }
      } catch {
        /* refresh keeps previous statistics */
      }
    }
    return result
  }

  async fundingHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    type Row = { symbol: string; fundingRateTimestamp: string; fundingRate: string }
    return olderAnalytics(range, 200, async (endTime, limit) => {
      const data = await this.http.json<Envelope<{ list: Row[] }>>(
        REST + '/v5/market/funding/history?' + query({
          category: 'linear', symbol: instrument.symbol, startTime: range.start, endTime, limit,
        }), signal,
      )
      if (data.retCode !== 0) throw Error('Bybit funding history: ' + data.retMsg)
      return data.result.list
    }, (row) => row.symbol === instrument.symbol ? analyticsPoint(row.fundingRateTimestamp, row.fundingRate) : undefined)
  }

  async interestHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    const intervalTime = range.end - range.start > analyticsDay * 7 ? '4h' : '1h'
    const data = await this.http.json<Envelope<{ list: { timestamp: string; openInterest: string }[] }>>(
      REST + '/v5/market/open-interest?' + query({ category: 'linear', symbol: instrument.symbol,
        intervalTime, startTime: range.start, endTime: range.end, limit: 200 }), signal,
    )
    if (data.retCode !== 0) throw Error('Bybit open interest history: ' + data.retMsg)
    return analyticsRows(data.result.list, range, (row) => openInterestPoint(row.timestamp, row.openInterest))
  }

  async candles(request: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = request.instrument
    const category = instrument.type === 'spot' ? 'spot' : 'linear'
    const native = bybitInterval[request.interval]
    if (!native) return { candles: [], hasMore: false, pageSize: 1000 }
    return candleWindow({
      start: request.start,
      end: request.end,
      step: durationMs(request.interval),
      pageSize: 1000,
      fetchPage: async (start, end, limit) => {
        const payload = await this.http.json<
          Envelope<{ list: string[][] }>
        >(
          REST +
            '/v5/market/kline?' +
            query({
              category,
              symbol: instrument.symbol,
              interval: native,
              start,
              end,
              limit,
            }),
          signal,
        )
        return (payload.result.list ?? [])
          .map((row) =>
            bar(row[0], row[1], row[2], row[3], row[4], row[5], 0),
          )
          .filter((row): row is Candle => row !== null)
          .filter((row) => row.timestamp >= start && row.timestamp <= end)
          .sort((a, b) => a.timestamp - b.timestamp)
      },
    })
  }

  async trades(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<Trade[]> {
    const payload = await this.http.json<Envelope<{ list: TradeRow[] }>>(
      REST +
        '/v5/market/recent-trade?' +
        query({
          category: instrument.type === 'spot' ? 'spot' : 'linear',
          symbol: instrument.symbol,
          limit: Math.min(1000, Math.max(1, limit)),
        }),
      signal,
    )
    return (payload.result.list ?? []).flatMap((row) => {
      const price = number(row.price)
      const size = number(row.size)
      if (price === undefined || size === undefined) return []
      return [
        {
          id: row.execId,
          price,
          size,
          side: row.side === 'Buy' ? ('buy' as const) : ('sell' as const),
          time: Number(row.time),
        },
      ]
    })
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    return (await this.rawBook(instrument, limit, signal)).book
  }

  private async rawBook(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<{ book: BybitRawBook }> {
    const payload = await this.http.json<Envelope<BookRow>>(
      REST +
        '/v5/market/orderbook?' +
        query({
          category: instrument.type === 'spot' ? 'spot' : 'linear',
          symbol: instrument.symbol,
          limit: Math.min(500, Math.max(5, limit)),
        }),
      signal,
    )
    const row = payload.result
    return {
      book: {
        ...snapshotBook(row.b, row.a, row.ts),
        u: row.u,
        seq: row.seq,
      },
    }
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new BybitFeed(handlers, (instrument, limit, signal) =>
      this.rawBook(instrument, limit, signal),
    )
  }
}

interface WsEnvelope {
  topic?: string
  type?: string
  ts?: number
  data?: unknown
}

const reverseInterval = new Map(
  Object.entries(bybitInterval).map(([canonical, native]) => [native, canonical]),
)

function decode(message: unknown) {
  const msg = message as WsEnvelope
  if (!msg?.topic || !msg.data) return null
  const topic = msg.topic
  if (topic.startsWith('kline.')) {
    const [, native, symbol] = topic.split('.')
    const interval = reverseInterval.get(native)
    return interval ? { key: 'candle:' + symbol + ':' + interval, data: msg.data } : null
  }
  if (topic.startsWith('publicTrade.')) {
    const symbol = topic.split('.').at(-1)!
    return { key: 'trades:' + symbol, data: msg.data }
  }
  if (topic.startsWith('orderbook.')) {
    const symbol = topic.split('.').at(-1)!
    return {
      key: 'book:' + symbol,
      data: { type: msg.type ?? 'delta', ts: msg.ts, data: msg.data },
    }
  }
  if (topic.startsWith('tickers.')) {
    const symbol = topic.split('.').at(-1)!
    return { key: 'stats:' + symbol, data: msg.data }
  }
  return null
}

class BybitFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private sockets = new Map<MarketType, ChannelSocket>()
  constructor(
    private handlers: FeedHandlers,
    private loadBook: (
      instrument: Instrument,
      limit: number,
      signal: AbortSignal,
    ) => Promise<{ book: BybitRawBook }>,
  ) {}

  private emitState() {
    const state = combineStates([...this.sockets.values()].map((s) => s.state))
    if (state !== this.state) {
      this.state = state
      this.handlers.state(state)
    }
  }

  private socket(type: MarketType) {
    let socket = this.sockets.get(type)
    if (socket) return socket
    socket = new ChannelSocket({
      name: type === 'spot' ? 'Bybit Spot' : 'Bybit Perps',
      url: type === 'spot' ? SPOT_WS : LINEAR_WS,
      heartbeatMs: 20000,
      staleMs: 90000,
      batchSize: 10,
      subscribePayload: (natives) => [{ op: 'subscribe', args: natives }],
      unsubscribePayload: (natives) => [{ op: 'unsubscribe', args: natives }],
      heartbeat: () => ({ op: 'ping' }),
      decode,
      onState: () => this.emitState(),
      onRecovered: () => this.handlers.recovered(),
    })
    this.sockets.set(type, socket)
    return socket
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const native = bybitInterval[interval]
    if (!native)
      return () => {}
    return this.socket(instrument.type).subscribe(
      'candle:' + instrument.symbol + ':' + interval,
      'kline.' + native + '.' + instrument.symbol,
      (data) => {
        for (const row of data as {
          start: number
          open: string
          high: string
          low: string
          close: string
          volume: string
        }[]) {
          const candle = bar(
            row.start,
            row.open,
            row.high,
            row.low,
            row.close,
            row.volume,
            0,
          )
          if (candle) cb(candle)
        }
      },
    )
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    return this.socket(instrument.type).subscribe(
      'trades:' + instrument.symbol,
      'publicTrade.' + instrument.symbol,
      (data) => {
        const rows = (data as {
          execId: string
          price: string
          size: string
          side: string
          time: string
        }[]).flatMap((row) => {
          const price = number(row.price)
          const size = number(row.size)
          if (price === undefined || size === undefined || (row.side !== 'Buy' && row.side !== 'Sell')) return []
          return [
            {
              id: row.execId,
              price,
              size,
              side:
                row.side === 'Buy' ? ('buy' as const) : ('sell' as const),
              time: Number(row.time),
            },
          ]
        })
        if (rows.length) cb(rows)
      },
    )
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const reducer = new BybitBook()
    let resyncing = false
    let lastResync = 0
    const emit = (book: OrderBook) => cb(book)
    const resync = () => {
      if (resyncing || Date.now() - lastResync < 2000) return
      resyncing = true
      lastResync = Date.now()
      const controller = new AbortController()
      this.loadBook(instrument, 50, controller.signal)
        .then(({ book }) => {
          reducer.restore(book, book.u, book.seq)
          emit(book)
        })
        .catch(() => {})
        .finally(() => (resyncing = false))
    }
    return this.socket(instrument.type).subscribe(
      'book:' + instrument.symbol,
      'orderbook.50.' + instrument.symbol,
      (data) => {
        const msg = data as {
          type: string
          ts: number
          data: BookRow
        }
        if (msg.type === 'snapshot' || !msg.data?.u) {
          const result = reducer.apply('snapshot', msg.data, msg.ts)
          if (result.book) emit(result.book)
          return
        }
        const result = reducer.apply('delta', msg.data, msg.ts)
        if (result.resync) {
          resync()
          return
        }
        if (result.book) emit(result.book)
      },
    )
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    return this.socket(instrument.type).subscribe(
      'stats:' + instrument.symbol,
      'tickers.' + instrument.symbol,
      (data) => {
        const row = (data as Ticker[])[0] ?? (data as Ticker)
        if (row?.symbol) cb(tickerStats(row, instrument.type === 'perp'))
      },
    )
  }

  reconnect() {
    for (const socket of this.sockets.values()) socket.reconnect()
  }

  close() {
    for (const socket of this.sockets.values()) socket.close()
    this.sockets.clear()
  }
}
