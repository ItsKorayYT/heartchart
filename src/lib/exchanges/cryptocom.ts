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
  MarketType,
  OrderBook,
  Trade,
} from './types'
import { ChannelSocket } from '../stream'
import { snapshotBook } from './book'
import { decimalsFromStep, durationMs, type Candle, type Interval } from '../market'
import {
  analyticsPoint,
  analyticsRows,
  type AnalyticsPoint,
  type AnalyticsWindow,
} from '../analytics'

/**
 * Crypto.com Exchange public market data.
 *
 * REST: https://api.crypto.com/exchange/v1 (public, keyless, CORS enabled).
 * Live: wss://stream.crypto.com/exchange/v1/market (public market channels).
 *
 * This is the Exchange API, not the Crypto.com App/pay API. The Exchange lists
 * spot pairs (`BTC_USDT`), perpetual swaps (`BTCUSD-PERP`) and dated futures
 * (`BTCUSD-261127`). It also lists tokenised equity/commodity perps; they are
 * skipped here because the provider is classified as a crypto venue.
 *
 * Unit conventions verified live: order-book quantity, trade quantity, candle
 * volume and open interest are in the base coin; `vv` is the 24h USD notional.
 * The 24h change field is a fraction (0.0047 = 0.47%).
 */
const REST = 'https://api.crypto.com/exchange/v1'
const WS = 'wss://stream.crypto.com/exchange/v1/market'

/** Verified native candle timeframes (3m/3d/1w are rejected by the venue). */
const timeframe: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '12h': '12h',
  '1d': '1D',
  '1M': '1M',
}
export const cryptocomIntervals: Interval[] = Object.keys(timeframe) as Interval[]

/** Live book channel depth used by the shared feed. */
const STREAM_DEPTH = 50

let requestId = 1
const nextRequestId = () => requestId++

const CRYPTO_PRODUCTS = new Set(['DIGITAL_CURRENCIES', 'CURRENCIES'])
/** Legacy crypto pairs come back without a `product_type`; RWA ones don't. */
const cryptocomProduct = (product: string | undefined) =>
  !product || CRYPTO_PRODUCTS.has(product)

const typeOf = (instType: string | undefined): MarketType | undefined => {
  if (instType === 'CCY_PAIR') return 'spot'
  if (instType === 'PERPETUAL_SWAP') return 'perp'
  if (instType === 'FUTURE') return 'futures'
  return undefined
}

interface CryptocomResponse<T> {
  id?: number
  method?: string
  code?: number
  result?: T
  message?: string
}

interface CryptocomInstrument {
  symbol?: string
  inst_type?: string
  display_name?: string
  base_ccy?: string
  quote_ccy?: string
  quote_decimals?: number
  quantity_decimals?: number
  price_tick_size?: string
  qty_tick_size?: string
  max_leverage?: string
  tradable?: boolean
  expiry_timestamp_ms?: number
  beta_product?: boolean
  underlying_symbol?: string
  contract_size?: string
  product_type?: string
}

interface CryptocomTicker {
  i?: string
  h?: string
  l?: string
  a?: string
  c?: string
  b?: string
  bs?: string
  k?: string
  ks?: string
  v?: string
  vv?: string
  oi?: string
  t?: number
}

interface CryptocomCandle {
  t?: number
  o?: string
  h?: string
  l?: string
  c?: string
  v?: string
  ut?: number
}

interface CryptocomTrade {
  d?: string
  t?: number
  tn?: number
  p?: string
  q?: string
  s?: string
  i?: string
  m?: string
}

interface CryptocomBookRow {
  bids?: [string, string, string][]
  asks?: [string, string, string][]
  t?: number
}

interface CryptocomValuation {
  v?: string
  t?: number
}

const contractMonth = (expiry: number) => {
  const date = new Date(expiry)
  return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0')
}

function statsFromTicker(
  row: CryptocomTicker | undefined,
  instrument: Instrument,
): MarketStats | undefined {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: number(row.t) ?? Date.now() }
  stats.price = number(row.a)
  stats.high24h = number(row.h)
  stats.low24h = number(row.l)
  stats.bidPrice = number(row.b)
  stats.askPrice = number(row.k)
  if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  stats.baseVolume24h = number(row.v)
  stats.quoteVolume24h = number(row.vv)
  const change = number(row.c)
  // Crypto.com reports the 24h change as a fraction (verified against candles).
  if (change !== undefined) stats.changePct = change * 100
  const openInterest = number(row.oi)
  if (instrument.type !== 'spot' && openInterest !== undefined && openInterest > 0) {
    stats.openInterest = openInterest
    stats.openInterestContracts = openInterest
    if (stats.price !== undefined) {
      stats.openInterestValue = openInterest * stats.price
      stats.openInterestUsd = openInterest * stats.price
    }
  }
  return Object.keys(stats).length > 1 ? stats : undefined
}

export class CryptocomProvider implements ExchangeProvider {
  id = 'cryptocom' as const
  label = 'Crypto.com'
  docs = 'https://exchange-developer.crypto.com/exchange/v1/docs'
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
    fundingHistory: true,
    // No historical open-interest method is published by the Exchange API.
    interestHistory: false,
    pageSize: 300,
    history:
      '300 candles per request (start_ts/end_ts paging); 150 trades per request; funding history hourly in public/get-valuations.',
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'Public Crypto.com Exchange REST + market WebSocket, no key needed; every endpoint verifies CORS. Public market-data calls are limited to 100 req/s per method per IP and the market WebSocket to 100 req/s; ExchangeHttp paces REST requests and ChannelSocket batches subscriptions. ' +
      'Candles support 1m,5m,15m,30m,1h,2h,4h,12h,1D,1M natively (3m/3d/1w are rejected). Book depth is capped at 50 on the live channel. ' +
      'Perpetual funding settles hourly; current funding streams on funding.{instrument} and history is read from public/get-valuations?valuation_type=funding_hist. Open interest is a ticker snapshot only. ' +
      'Tokenised equity/commodity perps and prediction-style products are excluded (crypto venue).',
  }
  private http = new ExchangeHttp('Crypto.com', 80, 20000)

  async discover(signal: AbortSignal): Promise<Discovery> {
    const envelope = await this.http.json<
      CryptocomResponse<{ data?: CryptocomInstrument[] }>
    >(REST + '/public/get-instruments', signal)
    const instruments: Instrument[] = []
    for (const row of envelope.result?.data ?? []) {
      const instrument = this.instrument(row)
      if (instrument) instruments.push(instrument)
    }
    let stats: Record<string, MarketStats> = {}
    try {
      const tickers = await this.allTickers(signal)
      stats = this.statsFrom(tickers, instruments)
    } catch (error) {
      if (signal.aborted) throw error
    }
    return { instruments, stats }
  }

  /** Maps one `public/get-instruments` record to the shared instrument shape. */
  private instrument(row: CryptocomInstrument): Instrument | undefined {
    const symbol = row.symbol
    const type = typeOf(row.inst_type)
    if (!symbol || !type || row.tradable === false) return undefined
    if (symbol.includes('@') || !cryptocomProduct(row.product_type)) return undefined
    const base = (row.base_ccy ?? '').toUpperCase()
    const quote = (row.quote_ccy ?? '').toUpperCase()
    if (!base || !quote) return undefined
    const tickSize = number(row.price_tick_size) ?? 0
    const stepSize = number(row.qty_tick_size) ?? 0
    const sizePrecision =
      row.quantity_decimals !== undefined
        ? row.quantity_decimals
        : decimalsFromStep(stepSize)
    const contract = number(row.contract_size) ?? 1
    const expiration =
      type === 'futures' && row.expiry_timestamp_ms
        ? number(row.expiry_timestamp_ms)
        : undefined
    const month = expiration ? contractMonth(expiration) : undefined
    const leverage = type === 'spot' ? undefined : number(row.max_leverage)
    const display = row.display_name ?? base + '/' + quote
    return {
      key: marketKey('cryptocom', type, symbol),
      exchange: 'cryptocom',
      type,
      symbol,
      apiSymbol: symbol,
      streamSymbol: symbol,
      base,
      quote,
      display,
      name: row.display_name ?? display,
      pricePrecision: tickSize > 0 ? decimalsFromStep(tickSize) : -1,
      sizePrecision,
      tickSize,
      stepSize,
      // Quantities are already base units; the native multiplier is documented.
      contractSize: 1,
      contractMultiplier: contract,
      maxLeverage: leverage,
      fundingIntervalHours: type === 'perp' ? 1 : undefined,
      timeframes: cryptocomIntervals,
      assetClass: 'crypto',
      instrumentType:
        type === 'spot'
          ? 'Spot pair'
          : type === 'perp'
            ? 'Perpetual swap'
            : 'Dated futures',
      listingExchange: 'Crypto.com Exchange',
      executionVenue: 'Crypto.com Exchange',
      currency: quote,
      quoteCurrency: quote,
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      volumeSemantics: 'base',
      adjustment: 'unadjusted',
      expiration,
      contractMonth: month,
      continuous: false,
      derivative: type !== 'spot',
      underlying: base,
      docs: 'https://exchange-developer.crypto.com/exchange/v1/docs',
    }
  }

  private async allTickers(signal: AbortSignal): Promise<CryptocomTicker[]> {
    const envelope = await this.http.json<
      CryptocomResponse<{ data?: CryptocomTicker[] }>
    >(REST + '/public/get-tickers', signal)
    return envelope.result?.data ?? []
  }

  private statsFrom(
    tickers: CryptocomTicker[],
    instruments: Instrument[],
  ): Record<string, MarketStats> {
    const bySymbol = new Map<string, Instrument>()
    for (const instrument of instruments) bySymbol.set(instrument.symbol, instrument)
    const result: Record<string, MarketStats> = {}
    for (const row of tickers) {
      const instrument = row.i ? bySymbol.get(row.i) : undefined
      if (!instrument) continue
      const stats = statsFromTicker(row, instrument)
      if (stats) result[instrument.key] = stats
    }
    return result
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const tickers = await this.allTickers(signal)
    return this.statsFrom(tickers, instruments)
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const frame = timeframe[query_.interval]
    const pageSize = this.capabilities.pageSize
    if (!frame) return { candles: [], hasMore: false, pageSize }
    const step = durationMs(query_.interval)
    const symbol = instrument.apiSymbol ?? instrument.symbol
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize,
      fetchPage: async (start, end, limit) => {
        // The venue returns the newest `count` bars inside the range, so the
        // requested window is capped to one page instead of relying on the API.
        const windowEnd = Math.min(end, start + (pageSize - 1) * step)
        const envelope = await this.http.json<
          CryptocomResponse<{ data?: CryptocomCandle[] }>
        >(
          REST +
            '/public/get-candlestick?' +
            query({
              instrument_name: symbol,
              timeframe: frame,
              count: pageSize,
              start_ts: Math.floor(start),
              end_ts: Math.floor(windowEnd),
            }),
          signal,
        )
        if (envelope.code !== 0 || !Array.isArray(envelope.result?.data)) return []
        return envelope.result.data
          .flatMap((row) => {
            const candle = bar(row.t, row.o, row.h, row.l, row.c, row.v, 0)
            return candle && candle.timestamp >= start && candle.timestamp <= end
              ? [candle]
              : []
          })
          .sort((a, b) => a.timestamp - b.timestamp)
          .slice(0, Math.max(1, limit))
      },
    })
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    if (instrument.type !== 'perp') return []
    const envelope = await this.http.json<
      CryptocomResponse<{ data?: CryptocomValuation[] }>
    >(
      REST +
        '/public/get-valuations?' +
        query({
          instrument_name: instrument.apiSymbol ?? instrument.symbol,
          valuation_type: 'funding_hist',
          count: 1000,
          start_ts: Math.floor(range.start),
          end_ts: Math.floor(range.end),
        }),
      signal,
    )
    return analyticsRows(envelope.result?.data ?? [], range, (row) =>
      analyticsPoint(row.t, row.v),
    )
  }

  async trades(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<Trade[]> {
    const count = Math.min(150, Math.max(1, Math.floor(limit)))
    const envelope = await this.http.json<
      CryptocomResponse<{ data?: CryptocomTrade[] }>
    >(
      REST +
        '/public/get-trades?' +
        query({
          instrument_name: instrument.apiSymbol ?? instrument.symbol,
          count,
        }),
      signal,
    )
    return (envelope.result?.data ?? []).flatMap((row) => {
      const price = number(row.p)
      const size = number(row.q)
      const time = number(row.t)
      if (price === undefined || size === undefined || time === undefined || price <= 0)
        return []
      return [
        {
          id: String(row.d ?? row.tn ?? time),
          price,
          size,
          side: row.s === 'SELL' || row.s === 'sell' ? ('sell' as const) : ('buy' as const),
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
    const depth = Math.max(1, Math.min(50, Math.floor(limit) || 50))
    const envelope = await this.http.json<
      CryptocomResponse<{ data?: CryptocomBookRow[] }>
    >(
      REST +
        '/public/get-book?' +
        query({
          instrument_name: instrument.apiSymbol ?? instrument.symbol,
          depth: String(depth),
        }),
      signal,
    )
    const row = envelope.result?.data?.[0]
    return snapshotBook(row?.bids, row?.asks, number(row?.t) ?? Date.now())
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new CryptocomFeed(handlers)
  }
}

// ---------------------------------------------------------------------------
// WebSocket (public market channels)
// ---------------------------------------------------------------------------

/**
 * Decodes a Crypto.com market stream frame.
 *
 * Data frames look like
 * `{"id":-1,"method":"subscribe","code":0,"result":{"instrument_name",
 * "subscription":"candlestick.1m.BTCUSD-PERP","channel":"candlestick",
 * "data":[...]}}`, so the full `subscription` string is the routing key.
 * Server `public/heartbeat` notifications are captured for the 5-second reply;
 * subscribe/unsubscribe acknowledgements and error frames are ignored.
 */
class CryptocomFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket
  private heartbeatId?: number

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'Crypto.com',
      url: WS,
      heartbeatMs: 2000,
      staleMs: 45000,
      batchSize: 10,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      // The server pushes `public/heartbeat` every 30s and requires a reply
      // within 5s; a fast timer flushes the captured id immediately.
      heartbeat: () => {
        const id = this.heartbeatId
        if (id === undefined) return undefined
        this.heartbeatId = undefined
        return { id, method: 'public/respond-heartbeat', params: {} }
      },
      decode: (message) => this.decode(message),
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => this.handlers.recovered(),
    })
  }

  private messages(method: 'subscribe' | 'unsubscribe', natives: string[]) {
    return [{ id: nextRequestId(), method, params: { channels: natives } }]
  }

  private decode(message: unknown): { key: string; data: unknown }[] | null {
    const frame = message as {
      method?: string
      id?: number
      result?: { subscription?: string; data?: unknown }
    }
    if (!frame) return null
    if (frame.method === 'public/heartbeat') {
      if (typeof frame.id === 'number') this.heartbeatId = frame.id
      return null
    }
    const result = frame.result
    if (!result?.subscription || result.data === undefined) return null
    return [{ key: result.subscription, data: result }]
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    const frame = timeframe[interval]
    if (!symbol || !frame) return () => {}
    const channel = 'candlestick.' + frame + '.' + symbol
    return this.socket.subscribe(channel, channel, (data) => {
      const payload = data as { data?: CryptocomCandle[] }
      for (const row of payload.data ?? []) {
        const candle = bar(row.t, row.o, row.h, row.l, row.c, row.v, 0)
        if (candle) cb(candle)
      }
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const channel = 'trade.' + symbol
    return this.socket.subscribe(channel, channel, (data) => {
      const payload = data as { data?: CryptocomTrade[] }
      const trades = (payload.data ?? []).flatMap((row) => {
        const price = number(row.p)
        const size = number(row.q)
        const time = number(row.t)
        if (price === undefined || size === undefined || time === undefined || price <= 0)
          return []
        return [
          {
            id: String(row.d ?? row.tn ?? time),
            price,
            size,
            side:
              row.s === 'SELL' || row.s === 'sell'
                ? ('sell' as const)
                : ('buy' as const),
            time,
          },
        ]
      })
      if (trades.length) cb(trades)
    })
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    // The channel publishes the complete top-N book (snapshot) on every change.
    const channel = 'book.' + symbol + '.' + STREAM_DEPTH
    return this.socket.subscribe(channel, channel, (data) => {
      const payload = data as { data?: CryptocomBookRow[] }
      const row = payload.data?.[0]
      if (!row) return
      cb(snapshotBook(row.bids, row.asks, number(row.t) ?? Date.now()))
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    let latest: MarketStats | undefined
    let fundingRate: number | undefined
    const publish = () => {
      if (!latest) return
      const stats: MarketStats = { ...latest }
      if (fundingRate !== undefined) {
        stats.fundingRate = fundingRate
        stats.fundingIntervalHours = 1
      }
      cb(stats)
    }
    const tickerChannel = 'ticker.' + symbol
    const stopTicker = this.socket.subscribe(tickerChannel, tickerChannel, (data) => {
      const payload = data as { data?: CryptocomTicker[] }
      const stats = statsFromTicker(payload.data?.[0], instrument)
      if (!stats) return
      latest = stats
      publish()
    })
    // Only perpetuals publish a funding channel; dated futures and spot do not.
    const stopFunding =
      instrument.type === 'perp'
        ? this.socket.subscribe(
            'funding.' + symbol,
            'funding.' + symbol,
            (data) => {
              const payload = data as { data?: CryptocomValuation[] }
              const rate = number(payload.data?.[0]?.v)
              if (rate === undefined) return
              fundingRate = rate
              publish()
            },
          )
        : () => {}
    return () => {
      stopTicker()
      stopFunding()
    }
  }

  reconnect() {
    this.socket.reconnect()
  }

  close() {
    this.socket.close()
  }
}
