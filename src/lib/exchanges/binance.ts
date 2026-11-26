import { ExchangeHttp, number, query } from './http'
import { bar, binanceIntervals, candleWindow } from './common'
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
import { snapshotBook } from './book'
import { durationMs, marketName, type Candle, type Interval } from '../market'
import { analyticsDay, analyticsPoint, analyticsRows, openInterestPoint, type AnalyticsWindow } from '../analytics'

const SPOT = 'https://data-api.binance.vision'
const FUTURES = 'https://fapi.binance.com'
const SPOT_WS = 'wss://data-stream.binance.vision/stream'
const FUTURES_WS = 'wss://fstream.binance.com/market/stream'
const STABLE_QUOTES = new Set(['USDT', 'USDC', 'FDUSD', 'USD1', 'USD'])

interface Filter {
  filterType: string
  tickSize?: string
  stepSize?: string
  minNotional?: string
  notional?: string
}
interface SpotSymbol {
  symbol: string
  status: string
  baseAsset: string
  quoteAsset: string
  isSpotTradingAllowed?: boolean
  filters: Filter[]
}
interface FuturesSymbol {
  symbol: string
  contractType: string
  status: string
  baseAsset: string
  quoteAsset: string
  marginAsset: string
  pricePrecision: number
  quantityPrecision: number
  filters: Filter[]
}
interface SpotTicker {
  symbol: string
  lastPrice: string
  openPrice: string
  volume: string
  quoteVolume: string
  priceChangePercent: string
  bidPrice?: string
  askPrice?: string
  highPrice?: string
  lowPrice?: string
}
interface FuturesTicker extends SpotTicker {
  lastQty?: string
}
interface Premium {
  symbol: string
  markPrice: string
  indexPrice: string
  lastFundingRate: string
  nextFundingTime: number
}
interface FundingInfo {
  symbol: string
  fundingIntervalHours: number
}

const filter = (symbol: SpotSymbol | FuturesSymbol, type: string) =>
  symbol.filters?.find((f) => f.filterType === type)
const stability = (quote: string) => STABLE_QUOTES.has(quote)

function instrument(
  type: MarketType,
  symbol: string,
  base: string,
  quote: string,
  tickSize: string | undefined,
  stepSize: string | undefined,
  pricePrecision: number,
): Instrument {
  const priceDecimals =
    pricePrecision >= 0
      ? pricePrecision
      : tickSize
        ? Math.max(0, Math.min(12, Math.round(-Math.log10(Number(tickSize)))))
        : -1
  return {
    key: marketKey('binance', type, symbol),
    exchange: 'binance',
    type,
    symbol,
    base,
    quote,
    display: base + '/' + quote,
    name: marketName(base) + (type === 'perp' ? ' perpetual' : ' spot'),
    pricePrecision: priceDecimals,
    sizePrecision: stepSize
      ? Math.max(0, Math.min(12, Math.round(-Math.log10(Number(stepSize)))))
      : 8,
    tickSize: Number(tickSize) || 0,
    stepSize: Number(stepSize) || 0,
    contractSize: 1,
    timeframes: [...binanceIntervals],
  }
}

export class BinanceProvider implements ExchangeProvider {
  id = 'binance' as const
  label = 'Binance'
  docs = 'https://developers.binance.com/docs/binance-spot-api-docs'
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
    history: 'Spot 1,000 and USDT-M 1,500 candles per request; full listing history.',
    orderBook: 'snapshot' as const,
    fundingHistory: true,
    interestHistory: true,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
  }
  private spotHttp = new ExchangeHttp('Binance Spot', 40, 15000)
  private futuresHttp = new ExchangeHttp('Binance Futures', 40, 15000)
  private funding = new Map<string, number>()

  async discover(signal: AbortSignal): Promise<Discovery> {
    const errors: unknown[] = []
    const [spotInfo, futuresInfo] = await Promise.all([
      this.spotHttp
        .json<{ symbols: SpotSymbol[] }>(
          SPOT + '/api/v3/exchangeInfo',
          signal,
        )
        .catch((error) => {
          errors.push(error)
          return undefined
        }),
      this.futuresHttp
        .json<{ symbols: FuturesSymbol[] }>(
          FUTURES + '/fapi/v1/exchangeInfo',
          signal,
        )
        .catch((error) => {
          errors.push(error)
          return undefined
        }),
    ])
    if (!spotInfo && !futuresInfo)
      throw errors[0] instanceof Error
        ? errors[0]
        : Error('Binance market discovery failed.')
    const instruments: Instrument[] = []
    if (spotInfo) {
      for (const symbol of spotInfo.symbols) {
        if (
          symbol.status !== 'TRADING' ||
          !stability(symbol.quoteAsset) ||
          symbol.isSpotTradingAllowed === false
        )
          continue
        const lot = filter(symbol, 'LOT_SIZE')
        const price = filter(symbol, 'PRICE_FILTER')
        const created = instrument(
          'spot',
          symbol.symbol,
          symbol.baseAsset,
          symbol.quoteAsset,
          price?.tickSize,
          lot?.stepSize,
          -1,
        )
        created.minNotional = Number(filter(symbol, 'NOTIONAL')?.minNotional) || undefined
        instruments.push(created)
      }
    }
    if (futuresInfo) {
      for (const symbol of futuresInfo.symbols) {
        if (
          symbol.contractType !== 'PERPETUAL' ||
          symbol.status !== 'TRADING' ||
          symbol.quoteAsset !== 'USDT' ||
          symbol.marginAsset !== 'USDT'
        )
          continue
        const lot = filter(symbol, 'LOT_SIZE')
        const price = filter(symbol, 'PRICE_FILTER')
        const created = instrument(
          'perp',
          symbol.symbol,
          symbol.baseAsset,
          symbol.quoteAsset,
          price?.tickSize,
          lot?.stepSize,
          symbol.pricePrecision,
        )
        created.minNotional =
          Number(filter(symbol, 'MIN_NOTIONAL')?.notional) || undefined
        created.maxLeverage = undefined
        created.fundingIntervalHours = this.funding.get(created.symbol)
        instruments.push(created)
      }
    }
    const stats: Record<string, MarketStats> = {}
    await Promise.allSettled([
      this.spotTickers(signal).then((tickers) =>
        Object.assign(stats, tickers),
      ),
      this.futuresTickers(signal).then((tickers) =>
        Object.assign(stats, tickers),
      ),
      this.fundingInfo(signal),
    ])
    // Funding intervals are instrument metadata; fill them after discovery.
    for (const created of instruments)
      if (created.type === 'perp')
        created.fundingIntervalHours =
          this.funding.get(created.symbol)
    return { instruments, stats }
  }

  private async fundingInfo(signal: AbortSignal) {
    try {
      const rows = await this.futuresHttp.json<FundingInfo[]>(
        FUTURES + '/fapi/v1/fundingInfo',
        signal,
      )
      for (const row of rows)
        if (Number.isFinite(row.fundingIntervalHours))
          this.funding.set(row.symbol, row.fundingIntervalHours)
    } catch {
      /* Standard 8h funding applies when the optional endpoint is unavailable. */
    }
  }

  private async spotTickers(signal: AbortSignal) {
    const rows = await this.spotHttp.json<SpotTicker[]>(
      SPOT + '/api/v3/ticker/24hr',
      signal,
    )
    const result: Record<string, MarketStats> = {}
    for (const row of rows) {
      const key = marketKey('binance', 'spot', row.symbol)
      const stats = tickerStats(row)
      if (stats) result[key] = stats
    }
    return result
  }

  private async futuresTickers(signal: AbortSignal) {
    const [tickers, premium] = await Promise.all([
      this.futuresHttp.json<FuturesTicker[]>(
        FUTURES + '/fapi/v1/ticker/24hr',
        signal,
      ),
      this.futuresHttp
        .json<Premium[]>(FUTURES + '/fapi/v1/premiumIndex', signal)
        .catch(() => [] as Premium[]),
    ])
    const marks = new Map(premium.map((row) => [row.symbol, row]))
    const result: Record<string, MarketStats> = {}
    for (const row of tickers) {
      const key = marketKey('binance', 'perp', row.symbol)
      const stats = tickerStats(row) ?? { updatedAt: Date.now() }
      const mark = marks.get(row.symbol)
      if (mark) {
        stats.markPrice = number(mark.markPrice)
        stats.indexPrice = number(mark.indexPrice)
        stats.fundingRate = number(mark.lastFundingRate)
        stats.nextFundingAt = number(mark.nextFundingTime)
        stats.fundingIntervalHours = this.funding.get(row.symbol)
        stats.oraclePrice = stats.indexPrice
      }
      result[key] = stats
    }
    return result
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const result: Record<string, MarketStats> = {}
    const spot = instruments.filter((i) => i.type === 'spot')
    const perp = instruments.filter((i) => i.type === 'perp')
    await Promise.all([
      this.refreshSpot(spot, signal, result),
      this.refreshFutures(perp, signal, result),
    ])
    return result
  }

  private async refreshSpot(
    instruments: Instrument[],
    signal: AbortSignal,
    result: Record<string, MarketStats>,
  ) {
    for (let i = 0; i < instruments.length; i += 40) {
      const chunk = instruments.slice(i, i + 40)
      const symbols = JSON.stringify(chunk.map((instrument) => instrument.symbol))
      try {
        const rows = await this.spotHttp.json<SpotTicker[]>(
          SPOT + '/api/v3/ticker/24hr?' + query({ symbols }),
          signal,
        )
        for (const row of rows) {
          const stats = tickerStats(row)
          if (stats) result[marketKey('binance', 'spot', row.symbol)] = stats
        }
      } catch {
        /* preserve previous values */
      }
    }
  }

  private async refreshFutures(
    instruments: Instrument[],
    signal: AbortSignal,
    result: Record<string, MarketStats>,
  ) {
    if (!instruments.length) return
    const marks = new Map<string, Premium>()
    try {
      const premium = await this.futuresHttp.json<Premium[]>(
        FUTURES + '/fapi/v1/premiumIndex',
        signal,
      )
      for (const row of premium) marks.set(row.symbol, row)
    } catch {
      /* mark price refresh is best effort */
    }
    for (let i = 0; i < instruments.length; i += 40) {
      const chunk = instruments.slice(i, i + 40)
      const symbols = JSON.stringify(chunk.map((instrument) => instrument.symbol))
      try {
        const rows = await this.futuresHttp.json<FuturesTicker[]>(
          FUTURES + '/fapi/v1/ticker/24hr?' + query({ symbols }),
          signal,
        )
        for (const row of rows) {
          const stats = tickerStats(row) ?? { updatedAt: Date.now() }
          const mark = marks.get(row.symbol)
          if (mark) {
            stats.markPrice = number(mark.markPrice)
            stats.indexPrice = number(mark.indexPrice)
            stats.fundingRate = number(mark.lastFundingRate)
            stats.nextFundingAt = number(mark.nextFundingTime)
            stats.fundingIntervalHours = this.funding.get(row.symbol)
          }
          result[marketKey('binance', 'perp', row.symbol)] = stats
        }
      } catch {
        /* preserve previous values */
      }
    }
    // Open interest is only available per symbol; refresh the requested set.
    for (const instrument of instruments.slice(0, 24)) {
      try {
        const row = await this.futuresHttp.json<{
          openInterest: string
          time: number
        }>(
          FUTURES +
            '/fapi/v1/openInterest?' +
            query({ symbol: instrument.symbol }),
          signal,
        )
        const key = instrument.key
        const stats = result[key] ?? { updatedAt: Date.now() }
        stats.openInterest = number(row.openInterest)
        const price = stats.markPrice ?? stats.price
        if (stats.openInterest && price)
          stats.openInterestValue = stats.openInterest * price
        result[key] = stats
      } catch {
        /* open interest is optional */
      }
    }
  }

  async fundingHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    const rows = await this.futuresHttp.json<{ symbol: string; fundingTime: number; fundingRate: string }[]>(
      FUTURES + '/fapi/v1/fundingRate?' + query({ symbol: instrument.symbol,
        startTime: range.start, endTime: range.end, limit: 1000 }), signal,
    )
    return analyticsRows(rows, range, (row) => row.symbol === instrument.symbol ? analyticsPoint(row.fundingTime, row.fundingRate) : undefined)
  }

  async interestHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    const period = range.end - range.start > analyticsDay * 18 ? '4h' : '1h'
    const startTime = Math.max(range.start, Date.now() - 30 * analyticsDay + 5 * 60000)
    if (startTime > range.end) return []
    const rows = await this.futuresHttp.json<{ symbol: string; timestamp: number; sumOpenInterest: string; sumOpenInterestValue: string }[]>(
      FUTURES + '/futures/data/openInterestHist?' + query({
        symbol: instrument.symbol, period,
        startTime,
        endTime: range.end, limit: 500,
      }), signal,
    )
    return analyticsRows(rows, range, (row) => row.symbol === instrument.symbol
      ? openInterestPoint(row.timestamp, row.sumOpenInterest, { quoteValue: row.sumOpenInterestValue }) : undefined)
  }

  async candles(query: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query.instrument
    const spot = instrument.type === 'spot'
    const pageSize = spot ? 1000 : 1500
    const base = spot ? SPOT + '/api/v3/klines' : FUTURES + '/fapi/v1/klines'
    return candleWindow({
      start: query.start,
      end: query.end,
      step: durationMs(query.interval),
      pageSize,
      fetchPage: async (start, end, limit) => {
        const rows = await (spot ? this.spotHttp : this.futuresHttp).json<
          (string | number)[][]
        >(
          base +
            '?' +
            queryString({
              symbol: instrument.symbol,
              interval: query.interval,
              startTime: start,
              endTime: end,
              limit,
            }),
          signal,
        )
        if (!Array.isArray(rows)) return []
        return rows
          .map((row) => withTakerBuy(bar(row[0], row[1], row[2], row[3], row[4], row[5], row[8]), row[9]))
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
    const spot = instrument.type === 'spot'
    const rows = await (spot ? this.spotHttp : this.futuresHttp).json<
      {
        id: number
        price: string
        qty: string
        time: number
        isBuyerMaker: boolean
      }[]
    >(
      (spot ? SPOT + '/api/v3/trades' : FUTURES + '/fapi/v1/trades') +
        '?' +
        queryString({ symbol: instrument.symbol, limit }),
      signal,
    )
    return (Array.isArray(rows) ? rows : []).flatMap((row) => {
      const price = number(row.price)
      const size = number(row.qty)
      if (price === undefined || size === undefined) return []
      return [
        {
          id: String(row.id),
          price,
          size,
          side: row.isBuyerMaker ? ('sell' as const) : ('buy' as const),
          time: row.time,
        },
      ]
    })
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const spot = instrument.type === 'spot'
    const row = await (spot ? this.spotHttp : this.futuresHttp).json<{
      lastUpdateId?: number
      E?: number
      bids: [string, string][]
      asks: [string, string][]
    }>(
      (spot ? SPOT + '/api/v3/depth' : FUTURES + '/fapi/v1/depth') +
        '?' +
        queryString({
          symbol: instrument.symbol,
          limit: Math.min(spot ? 500 : 500, Math.max(5, limit)),
        }),
      signal,
    )
    return snapshotBook(row.bids, row.asks, row.E ?? Date.now())
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new BinanceFeed(handlers, (symbol) => this.funding.get(symbol))
  }
}

const queryString = (params: Record<string, string | number | undefined>) =>
  query(params as Record<string, string | number | undefined>)

function tickerStats(row: SpotTicker): MarketStats | undefined {
  const price = number(row.lastPrice)
  if (price === undefined) return undefined
  const open = number(row.openPrice)
  return {
    price,
    bidPrice: number(row.bidPrice),
    askPrice: number(row.askPrice),
    high24h: number(row.highPrice),
    low24h: number(row.lowPrice),
    prevDayPrice: open,
    changePct:
      number(row.priceChangePercent) ??
      (open && open > 0 ? (price / open - 1) * 100 : undefined),
    baseVolume24h: number(row.volume),
    quoteVolume24h: number(row.quoteVolume),
    updatedAt: Date.now(),
  }
}

interface Combined<T> {
  stream: string
  data: T
}
interface KlineEvent {
  e: 'kline'
  s: string
  k: {
    t: number
    T: number
    s: string
    i: Interval
    o: string
    h: string
    l: string
    c: string
    v: string
    V?: string
    n: number
  }
}
function withTakerBuy(candle: Candle | null, value: unknown) {
  const buy = number(value)
  if (candle && buy !== undefined && buy >= 0 && buy <= candle.volume)
    candle.buyVolume = buy
  return candle
}
interface AggTrade {
  e: 'aggTrade'
  s: string
  a: number
  p: string
  q: string
  T: number
  m: boolean
}
interface DepthEvent {
  e?: 'depthUpdate'
  s?: string
  E?: number
  lastUpdateId?: number
  b?: [string, string][]
  a?: [string, string][]
  bids?: [string, string][]
  asks?: [string, string][]
}
interface TickerEvent {
  e: '24hrTicker'
  s: string
  c: string
  o: string
  v: string
  q: string
  P: string
  b?: string
  a?: string
  h?: string
  l?: string
}
interface MarkEvent {
  e: 'markPriceUpdate'
  s: string
  p: string
  i: string
  r: string
  T: number
}

function decode(message: unknown) {
  const wrapper = message as Combined<unknown>
  if (!wrapper?.stream || !wrapper.data) return null
  const stream = wrapper.stream
  const data = wrapper.data
  if (stream.includes('@kline_')) {
    const event = data as KlineEvent
    return event?.k
      ? { key: 'candle:' + event.s + ':' + event.k.i, data: event.k }
      : null
  }
  if (stream.includes('@aggTrade')) {
    const event = data as AggTrade
    return event?.s ? { key: 'trades:' + event.s, data: event } : null
  }
  if (stream.includes('@depth')) {
    const event = data as DepthEvent
    const symbol =
      event?.s ??
      (stream.includes('@')
        ? stream.slice(0, stream.indexOf('@')).toUpperCase()
        : '')
    if (!symbol) return null
    return { key: 'book:' + symbol, data: event }
  }
  if (stream.includes('@markPrice')) {
    const event = data as MarkEvent
    return event?.s ? { key: 'stats:' + event.s, data: event } : null
  }
  if (stream.includes('@ticker')) {
    const event = data as TickerEvent
    return event?.s ? { key: 'stats:' + event.s, data: event } : null
  }
  return null
}

class BinanceFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private sockets = new Map<MarketType, ChannelSocket>()
  private id = 1
  constructor(
    private handlers: FeedHandlers,
    private fundingInterval: (symbol: string) => number | undefined,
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
    const spot = type === 'spot'
    socket = new ChannelSocket({
      name: spot ? 'Binance Spot' : 'Binance Futures',
      url: spot ? SPOT_WS : FUTURES_WS,
      heartbeatMs: 30000,
      staleMs: 120000,
      batchSize: 100,
      subscribePayload: (natives) => [
        {
          method: 'SUBSCRIBE',
          params: natives.flatMap((native) => this.streams(native)),
          id: this.id++,
        },
      ],
      unsubscribePayload: (natives) => [
        {
          method: 'UNSUBSCRIBE',
          params: natives.flatMap((native) => this.streams(native)),
          id: this.id++,
        },
      ],
      heartbeat: () => undefined,
      decode,
      onState: () => this.emitState(),
      onRecovered: () => this.handlers.recovered(),
    })
    this.sockets.set(type, socket)
    return socket
  }

  /** Expands a logical native token into Binance stream names. */
  private streams(native: string): string[] {
    const [kind, symbol, extra] = native.split(':')
    const lower = symbol.toLowerCase()
    if (kind === 'candle') return [lower + '@kline_' + extra]
    if (kind === 'trades') return [lower + '@aggTrade']
    if (kind === 'book') return [lower + '@depth20@100ms']
    if (kind === 'stats-spot') return [lower + '@ticker']
    if (kind === 'stats-perp')
      return [lower + '@ticker', lower + '@markPrice@1s']
    return []
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    return this.socket(instrument.type).subscribe(
      'candle:' + instrument.symbol + ':' + interval,
      'candle:' + instrument.symbol + ':' + interval,
      (data) => {
        const kline = data as KlineEvent['k']
        const candle = bar(
          kline.t,
          kline.o,
          kline.h,
          kline.l,
          kline.c,
          kline.v,
          kline.n,
        )
        if (candle) cb(withTakerBuy(candle, kline.V)!)
      },
    )
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    return this.socket(instrument.type).subscribe(
      'trades:' + instrument.symbol,
      'trades:' + instrument.symbol,
      (data) => {
        const trade = data as AggTrade
        const price = number(trade.p)
        const size = number(trade.q)
        if (price === undefined || size === undefined || typeof trade.m !== 'boolean') return
        cb([
          {
            id: String(trade.a),
            price,
            size,
            side: trade.m ? 'sell' : 'buy',
            time: trade.T,
          },
        ])
      },
    )
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    return this.socket(instrument.type).subscribe(
      'book:' + instrument.symbol,
      'book:' + instrument.symbol,
      (data) => {
        const event = data as DepthEvent
        const bids = event.bids ?? event.b
        const asks = event.asks ?? event.a
        if (!bids || !asks) return
        cb(snapshotBook(bids, asks, event.E ?? Date.now()))
      },
    )
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const spot = instrument.type === 'spot'
    return this.socket(instrument.type).subscribe(
      'stats:' + instrument.symbol,
      (spot ? 'stats-spot:' : 'stats-perp:') + instrument.symbol,
      (data) => {
        if ((data as TickerEvent).e === '24hrTicker') {
          const ticker = data as TickerEvent
          const stats = tickerStats({
            symbol: ticker.s,
            lastPrice: ticker.c,
            openPrice: ticker.o,
            volume: ticker.v,
            quoteVolume: ticker.q,
            priceChangePercent: ticker.P,
            bidPrice: ticker.b,
            askPrice: ticker.a,
            highPrice: ticker.h,
            lowPrice: ticker.l,
          })
          if (stats) cb(stats)
          return
        }
        const mark = data as MarkEvent
        cb({
          markPrice: number(mark.p),
          indexPrice: number(mark.i),
          fundingRate: number(mark.r),
          fundingIntervalHours: this.fundingInterval(mark.s),
          nextFundingAt: number(mark.T),
          updatedAt: Date.now(),
        })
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
