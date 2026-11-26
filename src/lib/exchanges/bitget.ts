import { ExchangeHttp, number, query } from './http'
import { bar, candleWindow, millis } from './common'
import { marketKey } from './identity'
import type {
  Capabilities,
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
import { snapshotBook } from './book'
import { decimalsFromStep, durationMs, marketName, type Candle, type Interval } from '../market'
import {
  analyticsPoint,
  analyticsRows,
  type AnalyticsPoint,
  type AnalyticsWindow,
} from '../analytics'

/**
 * Bitget spot and USDT-margined perpetual market data.
 *
 * REST:  api.bitget.com/api/v2 (public v2 market endpoints, CORS `*`)
 * WS:    wss://ws.bitget.com/v2/ws/public (one socket for SPOT and USDT-FUTURES)
 *
 * Both REST and the public WebSocket are keyless. Request bodies use the
 * `{ code: '00000', data }` envelope; candles are returned oldest-first as
 * `[startTime, open, high, low, close, baseVolume, quoteVolume, ...]` arrays.
 */
const REST = 'https://api.bitget.com/api/v2'
const WS = 'wss://ws.bitget.com/v2/ws/public'
const USDT_FUTURES = 'USDT-FUTURES'

/** Native REST granularity codes. Spot and futures use different spellings. */
const spotGranularity: Partial<Record<Interval, string>> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1h',
  '4h': '4h',
  '6h': '6h',
  '12h': '12h',
  '1d': '1day',
  '3d': '3day',
  '1w': '1week',
  '1M': '1M',
}
const futuresGranularity: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '4h': '4H',
  '6h': '6H',
  '12h': '12H',
  '1d': '1D',
  '3d': '3D',
  '1w': '1W',
  '1M': '1M',
}
export const bitgetSpotIntervals: Interval[] = Object.keys(
  spotGranularity,
) as Interval[]
export const bitgetFuturesIntervals: Interval[] = Object.keys(
  futuresGranularity,
) as Interval[]

/** WebSocket candle channel suffix. Both instTypes share these codes. */
const candleChannel: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1H',
  '4h': '4H',
  '6h': '6H',
  '12h': '12H',
  '1d': '1D',
  '3d': '3D',
  '1w': '1W',
  '1M': '1M',
}

interface Envelope<T> {
  code?: string
  msg?: string
  data?: T
}

interface SpotSymbol {
  symbol?: string
  baseCoin?: string
  quoteCoin?: string
  pricePrecision?: string
  quantityPrecision?: string
  status?: string
  minTradeUSDT?: string
}

interface FuturesContract {
  symbol?: string
  baseCoin?: string
  quoteCoin?: string
  symbolType?: string
  symbolStatus?: string
  offTime?: string
  pricePlace?: string
  priceEndStep?: string
  volumePlace?: string
  sizeMultiplier?: string
  minTradeUSDT?: string
  maxLever?: string
  fundInterval?: string
}

interface TickerRow {
  symbol?: string
  lastPr?: string
  bidPr?: string
  askPr?: string
  high24h?: string
  low24h?: string
  open?: string
  open24h?: string
  change24h?: string
  baseVolume?: string
  quoteVolume?: string
  usdtVolume?: string
  markPrice?: string
  indexPrice?: string
  fundingRate?: string
  nextFundingTime?: string | number
  holdingAmount?: string
  ts?: string
}

interface FillRow {
  tradeId?: string
  price?: string
  size?: string
  side?: string
  ts?: string | number
  symbol?: string
}

interface TradeRow {
  tradeId?: string
  price?: string
  size?: string
  side?: string
  ts?: string | number
}

interface FundingRow {
  symbol?: string
  fundingRate?: string
  fundingTime?: string | number
}

interface BookRow {
  bids?: [string, string][]
  asks?: [string, string][]
  ts?: string | number
}

/** Native symbol columns differ between spot (8) and futures (7). */
type CandleRow = (string | number)[]

const decimals = (value: unknown) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(12, Math.round(n)))
}

const instTypeOf = (instrument: Instrument) =>
  instrument.type === 'spot' ? 'SPOT' : USDT_FUTURES

const emptyPage = (pageSize: number): CandlePage => ({
  candles: [],
  hasMore: false,
  pageSize,
})

async function request<T>(
  http: ExchangeHttp,
  url: string,
  signal: AbortSignal,
): Promise<T | undefined> {
  const payload = await http.json<Envelope<T>>(url, signal)
  if (!payload || payload.code !== '00000')
    throw Error('Bitget: ' + (payload?.msg ?? 'request failed'))
  return payload.data
}

function tickerStats(
  row: TickerRow | undefined,
  fundingIntervalHours?: number,
): MarketStats | undefined {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: Date.now() }
  stats.price = number(row.lastPr)
  stats.bidPrice = number(row.bidPr)
  stats.askPrice = number(row.askPr)
  stats.high24h = number(row.high24h)
  stats.low24h = number(row.low24h)
  stats.baseVolume24h = number(row.baseVolume)
  stats.quoteVolume24h = number(row.quoteVolume) ?? number(row.usdtVolume)
  stats.prevDayPrice = number(row.open24h) ?? number(row.open)
  const change = number(row.change24h)
  if (change !== undefined) stats.changePct = change * 100
  if (
    stats.bidPrice !== undefined &&
    stats.askPrice !== undefined &&
    stats.askPrice > 0
  )
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  stats.markPrice = number(row.markPrice)
  stats.indexPrice = number(row.indexPrice)
  if (stats.indexPrice !== undefined) stats.oraclePrice = stats.indexPrice
  stats.fundingRate = number(row.fundingRate)
  if (fundingIntervalHours !== undefined)
    stats.fundingIntervalHours = fundingIntervalHours
  const next = number(row.nextFundingTime)
  if (next !== undefined) stats.nextFundingAt = next
  // `holdingAmount` is open interest denominated in the base coin.
  const held = number(row.holdingAmount)
  if (held !== undefined) {
    stats.openInterest = held
    const reference = stats.markPrice ?? stats.price
    if (reference !== undefined) stats.openInterestValue = held * reference
  }
  return Object.keys(stats).length > 1 ? stats : undefined
}

export class BitgetProvider implements ExchangeProvider {
  id = 'bitget' as const
  label = 'Bitget'
  docs = 'https://www.bitget.com/api-doc/common/intro'
  capabilities: Capabilities = {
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
    fundingHistory: true,
    interestHistory: false,
    pageSize: 1000,
    history:
      'Spot and USDT-M futures candlesticks, 1,000 rows per request; full listing history.',
    orderBook: 'snapshot',
    assetClasses: ['crypto'],
    latency: 'realtime',
    browserAccess: 'direct',
    credentials: 'none',
    delayed: false,
    notes:
      'Public v2 market data only, no key needed; api.bitget.com sends Access-Control-Allow-Origin: *. Public endpoints allow roughly 5-20 requests/second per IP, so requests are paced with a shared 100 ms gap. Funding history is capped at the latest 100 settlements; the public API does not publish open-interest history.',
  }
  private http = new ExchangeHttp('Bitget', 100, 15000)
  /** perp symbol -> funding interval in hours */
  private funding = new Map<string, number>()
  private cachedStats?: { at: number; rows: Record<string, MarketStats> }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const errors: unknown[] = []
    const [spotSymbols, contracts] = await Promise.all([
      request<SpotSymbol[]>(this.http, REST + '/spot/public/symbols', signal).catch(
        (error) => {
          errors.push(error)
          return undefined
        },
      ),
      request<FuturesContract[]>(
        this.http,
        REST + '/mix/market/contracts?' + query({ productType: USDT_FUTURES }),
        signal,
      ).catch((error) => {
        errors.push(error)
        return undefined
      }),
    ])
    if (!spotSymbols && !contracts)
      throw errors[0] instanceof Error
        ? errors[0]
        : Error('Bitget market discovery failed.')
    const instruments: Instrument[] = []
    this.funding.clear()
    for (const row of spotSymbols ?? []) {
      if (
        !row.symbol ||
        !row.baseCoin ||
        !row.quoteCoin ||
        (row.status ?? 'online') !== 'online'
      )
        continue
      const base = row.baseCoin.toUpperCase()
      const quote = row.quoteCoin.toUpperCase()
      const pricePrecision = decimals(row.pricePrecision)
      const sizePrecision = decimals(row.quantityPrecision)
      instruments.push({
        key: marketKey('bitget', 'spot', row.symbol),
        exchange: 'bitget',
        type: 'spot',
        symbol: row.symbol,
        base,
        quote,
        display: base + '/' + quote,
        name: marketName(base) + ' spot',
        pricePrecision,
        sizePrecision,
        tickSize: Math.pow(10, -pricePrecision),
        stepSize: Math.pow(10, -sizePrecision),
        contractSize: 1,
        minNotional: number(row.minTradeUSDT) || undefined,
        timeframes: [...bitgetSpotIntervals],
        assetClass: 'crypto',
        instrumentType: 'Spot pair',
        listingExchange: 'Bitget',
        executionVenue: 'Bitget Spot',
        currency: quote,
        quoteCurrency: quote,
        timezone: 'UTC',
        sessionId: 'crypto',
        latency: 'realtime',
        volumeSemantics: 'base',
        adjustment: 'unadjusted',
      })
    }
    for (const row of contracts ?? []) {
      if (
        !row.symbol ||
        !row.baseCoin ||
        row.symbolType !== 'perpetual' ||
        row.quoteCoin !== 'USDT' ||
        (row.symbolStatus ?? 'normal') !== 'normal' ||
        Number(row.offTime) > 0
      )
        continue
      const base = row.baseCoin.toUpperCase()
      const pricePlace = decimals(row.pricePlace)
      const priceEndStep = number(row.priceEndStep) ?? 1
      const tickSize = priceEndStep * Math.pow(10, -pricePlace)
      const stepSize =
        number(row.sizeMultiplier) ??
        Math.pow(10, -decimals(row.volumePlace))
      const funding = number(row.fundInterval)
      if (funding !== undefined && funding > 0)
        this.funding.set(row.symbol, funding)
      instruments.push({
        key: marketKey('bitget', 'perp', row.symbol),
        exchange: 'bitget',
        type: 'perp',
        symbol: row.symbol,
        base,
        quote: 'USDT',
        display: base + '/USDT PERP',
        name: marketName(base) + ' USDT perpetual',
        pricePrecision: pricePlace,
        sizePrecision: decimalsFromStep(stepSize),
        tickSize,
        stepSize,
        contractSize: 1,
        maxLeverage: number(row.maxLever),
        fundingIntervalHours: funding,
        minNotional: number(row.minTradeUSDT) || undefined,
        timeframes: [...bitgetFuturesIntervals],
        assetClass: 'crypto',
        instrumentType: 'USDT perpetual',
        listingExchange: 'Bitget',
        executionVenue: 'Bitget USDT-M Futures',
        currency: 'USDT',
        quoteCurrency: 'USDT',
        timezone: 'UTC',
        sessionId: 'crypto',
        latency: 'realtime',
        volumeSemantics: 'base',
        adjustment: 'unadjusted',
        derivative: true,
        underlying: base,
      })
    }
    return { instruments, stats: await this.allStats(signal) }
  }

  /** Bulk snapshots (one request per market type) are cached for 8 seconds. */
  private async allStats(signal: AbortSignal) {
    const cached = this.cachedStats
    if (cached && Date.now() - cached.at < 8000) return cached.rows
    const rows: Record<string, MarketStats> = {}
    await Promise.allSettled([
      request<TickerRow[]>(this.http, REST + '/spot/market/tickers', signal).then(
        (tickers) => {
          for (const row of tickers ?? []) {
            if (!row.symbol) continue
            const stats = tickerStats(row)
            if (stats) rows[marketKey('bitget', 'spot', row.symbol)] = stats
          }
        },
      ),
      request<TickerRow[]>(
        this.http,
        REST + '/mix/market/tickers?' + query({ productType: USDT_FUTURES }),
        signal,
      ).then((tickers) => {
        for (const row of tickers ?? []) {
          if (!row.symbol) continue
          const stats = tickerStats(row, this.funding.get(row.symbol))
          if (stats) rows[marketKey('bitget', 'perp', row.symbol)] = stats
        }
      }),
    ])
    this.cachedStats = { at: Date.now(), rows }
    return rows
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const rows = await this.allStats(signal)
    const wanted = new Set(instruments.map((instrument) => instrument.key))
    const result: Record<string, MarketStats> = {}
    for (const [key, value] of Object.entries(rows))
      if (wanted.has(key)) result[key] = value
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const spot = instrument.type === 'spot'
    const granularity = (spot ? spotGranularity : futuresGranularity)[
      query_.interval
    ]
    if (!granularity || !instrument.symbol)
      return emptyPage(this.capabilities.pageSize)
    const pageSize = this.capabilities.pageSize
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step: durationMs(query_.interval),
      pageSize,
      fetchPage: async (start, end, limit) => {
        const rows = await request<CandleRow[]>(
          this.http,
          REST +
            (spot ? '/spot/market/candles' : '/mix/market/candles') +
            '?' +
            query({
              symbol: instrument.symbol,
              ...(spot ? {} : { productType: USDT_FUTURES }),
              granularity,
              startTime: start,
              endTime: end,
              limit,
            }),
          signal,
        )
        if (!Array.isArray(rows)) return []
        return rows
          // [startTime, open, high, low, close, baseVolume, quoteVolume, ...]
          .map((row) =>
            bar(row[0], row[1], row[2], row[3], row[4], row[5], 0),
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
    const spot = instrument.type === 'spot'
    const rows = await request<FillRow[]>(
      this.http,
      REST +
        (spot ? '/spot/market/fills' : '/mix/market/fills') +
        '?' +
        query({
          symbol: instrument.symbol,
          ...(spot ? {} : { productType: USDT_FUTURES }),
          limit: Math.min(100, Math.max(1, limit)),
        }),
      signal,
    )
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row) => {
      const price = number(row.price)
      const size = number(row.size)
      const time = millis(row.ts)
      if (price === undefined || size === undefined || time === undefined)
        return []
      return [
        {
          id: String(row.tradeId ?? time + ':' + price + ':' + size),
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
    const spot = instrument.type === 'spot'
    const row = await request<BookRow>(
      this.http,
      REST +
        (spot ? '/spot/market/orderbook' : '/mix/market/orderbook') +
        '?' +
        query({
          symbol: instrument.symbol,
          ...(spot ? { type: 'step0' } : { productType: USDT_FUTURES }),
          limit: Math.min(spot ? 150 : 50, Math.max(1, limit)),
        }),
      signal,
    )
    return snapshotBook(row?.bids, row?.asks, number(row?.ts) ?? Date.now())
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    const rows = await request<FundingRow[]>(
      this.http,
      REST +
        '/mix/market/history-fund-rate?' +
        query({
          symbol: instrument.symbol,
          productType: USDT_FUTURES,
          pageSize: 100,
        }),
      signal,
    )
    return analyticsRows(rows ?? [], range, (row) => {
      if (row.symbol !== instrument.symbol) return undefined
      const time = millis(row.fundingTime)
      const rate = number(row.fundingRate)
      return time !== undefined && rate !== undefined
        ? analyticsPoint(time, rate)
        : undefined
    })
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new BitgetFeed(handlers, (symbol) => this.funding.get(symbol))
  }
}

// ---------------------------------------------------------------------------
// Public WebSocket v2
// ---------------------------------------------------------------------------

interface WireFrame {
  event?: string
  action?: string
  arg?: { instType?: string; channel?: string; instId?: string }
  data?: unknown
  ts?: string | number
}

const native = (channel: string, instType: string, instId: string) =>
  channel + '|' + instType + '|' + instId

/** Decodes one Bitget public frame into per-subscription keys. */
export function decodeBitget(
  message: unknown,
): { key: string; data: unknown }[] | null {
  const frame = message as WireFrame
  const arg = frame?.arg
  if (!arg?.channel || !arg.instType || !arg.instId) return null
  return [{ key: native(arg.channel, arg.instType, arg.instId), data: frame }]
}

const parseNative = (value: string) => {
  const [channel, instType, instId] = value.split('|')
  return { channel, instType, instId }
}

interface WireTrade {
  tradeId?: string
  price?: string
  size?: string
  side?: string
  ts?: string
}

interface WireBook {
  bids?: [string, string][]
  asks?: [string, string][]
  ts?: string
}

class BitgetFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket

  constructor(
    private handlers: FeedHandlers,
    private fundingInterval: (symbol: string) => number | undefined,
  ) {
    this.socket = new ChannelSocket({
      name: 'Bitget',
      url: WS,
      heartbeatMs: 20000,
      staleMs: 60000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      // Bitget answers a literal "ping" with "pong"; the socket ignores
      // non-JSON frames but still counts them as liveness.
      heartbeat: () => 'ping',
      decode: decodeBitget,
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => this.handlers.recovered(),
    })
  }

  private messages(type: 'subscribe' | 'unsubscribe', natives: string[]) {
    const args = natives.flatMap((value) => {
      const parsed = parseNative(value)
      if (!parsed.channel || !parsed.instType || !parsed.instId) return []
      return [
        {
          instType: parsed.instType,
          channel: parsed.channel,
          instId: parsed.instId,
        },
      ]
    })
    return args.length ? [{ op: type, args }] : []
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const code = candleChannel[interval]
    if (!code || !instrument.symbol) return () => {}
    const key = native('candle' + code, instTypeOf(instrument), instrument.symbol)
    return this.socket.subscribe(key, key, (data) => {
      const frame = data as WireFrame
      const rows = Array.isArray(frame?.data) ? (frame.data as CandleRow[]) : []
      for (const row of rows) {
        if (!Array.isArray(row)) continue
        // WS rows carry base volume in slot 5 for both spot and futures.
        const candle = bar(row[0], row[1], row[2], row[3], row[4], row[5], 0)
        if (candle) cb(candle)
      }
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    if (!instrument.symbol) return () => {}
    const key = native('trade', instTypeOf(instrument), instrument.symbol)
    return this.socket.subscribe(key, key, (data) => {
      const frame = data as WireFrame
      const rows = Array.isArray(frame?.data)
        ? (frame.data as WireTrade[])
        : []
      const parsed = rows.flatMap((row) => {
        const price = number(row.price)
        const size = number(row.size)
        const time = number(row.ts)
        if (price === undefined || size === undefined || time === undefined)
          return []
        return [
          {
            id: String(row.tradeId ?? time + ':' + price + ':' + size),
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
    if (!instrument.symbol) return () => {}
    const key = native('books5', instTypeOf(instrument), instrument.symbol)
    return this.socket.subscribe(key, key, (data) => {
      const frame = data as WireFrame
      const row = Array.isArray(frame?.data)
        ? (frame.data as WireBook[])[0]
        : undefined
      if (!row) return
      cb(snapshotBook(row.bids, row.asks, number(row.ts) ?? Date.now()))
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    if (!instrument.symbol) return () => {}
    const key = native('ticker', instTypeOf(instrument), instrument.symbol)
    return this.socket.subscribe(key, key, (data) => {
      const frame = data as WireFrame
      const row = Array.isArray(frame?.data)
        ? (frame.data as TickerRow[])[0]
        : undefined
      const stats = tickerStats(
        row,
        instrument.type === 'spot'
          ? undefined
          : this.fundingInterval(instrument.symbol),
      )
      if (stats) cb(stats)
    })
  }

  reconnect() {
    this.socket.reconnect()
  }

  close() {
    this.socket.close()
  }
}
