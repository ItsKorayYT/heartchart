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
import { analyticsPoint, olderAnalytics, type AnalyticsPoint, type AnalyticsWindow } from '../analytics'
import type {
  AssetClass,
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
 * KuCoin perpetual-futures market data.
 *
 * REST: api-futures.kucoin.com (public, keyless). Live: the token WebSocket
 * (`POST /api/v1/bullet-public` + `wss://ws-api-futures.kucoin.com/`) is blocked
 * by CORS for browser callers, but KuCoin's tokenless UTA V2 push socket
 * (`wss://x-push-futures.kucoin.com`) works without a token and streams candles,
 * trades and tickers. Live depth is not implemented on that socket, so the book
 * panel uses the REST level2 snapshot (`liveBook: false`).
 *
 * Verified CORS behaviour: KuCoin returns an `Access-Control-Allow-Origin`
 * header only when the request origin is `https://www.kucoin.com`; from any
 * other origin public GETs have no allow-origin header and the token POST fails
 * CORS preflight (OPTIONS answers 200 without CORS headers). The adapter is
 * therefore restricted: REST is served by the scoped native HTTPS transport,
 * while the UTA V2 socket provides live updates.
 *
 * KuCoin quotes contract sizes in contracts. `multiplier` is the base-asset
 * amount per contract for linear (USDT-margined) contracts; inverse contracts
 * expose `multiplier: -1` because one contract is a 1 USD notional, so base
 * sizes there are obtained by dividing the contract count by the price.
 */
const REST = 'https://api-futures.kucoin.com'

/** KuCoin futures native kline granularities, in minutes (no 6h, no 3d). */
const granularity: Partial<Record<Interval, number>> = {
  '1m': 1,
  '3m': 3,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '2h': 120,
  '4h': 240,
  '8h': 480,
  '12h': 720,
  '1d': 1440,
  '1w': 10080,
  '1M': 43200,
}
export const kucoinFuturesIntervals: Interval[] = Object.keys(
  granularity,
) as Interval[]

/** `GET /api/v1/kline/query` returns at most 200 candles. */
const PAGE = 200
/** `/trade/history` returns the latest trades without a limit parameter. */
const TRADE_HISTORY = 100

interface ContractRow {
  symbol?: string
  type?: string
  expireDate?: number | null
  status?: string
  marketStage?: string
  assetClass?: string
  marketType?: string
  baseCurrency?: string
  quoteCurrency?: string
  settleCurrency?: string
  tickSize?: number
  lotSize?: number
  multiplier?: number
  maxLeverage?: number
  isInverse?: boolean
  fundingRateGranularity?: number | null
  currentFundingRateGranularity?: number | null
  fundingFeeRate?: number | null
  nextFundingRateDateTime?: number | null
  openInterest?: number | string | null
  volumeOf24h?: number | null
  turnoverOf24h?: number | null
  lastTradePrice?: number | null
  markPrice?: number | null
  indexPrice?: number | null
  highPrice?: number | null
  lowPrice?: number | null
  priceChgPct?: number | null
}

interface TradeRow {
  sequence?: number | string
  tradeId?: string
  ts?: number
  size?: number
  price?: number | string
  side?: string
}

interface FundingRow {
  fundingRate?: number
  timepoint?: number
}

interface LevelRow {
  price?: number
  size?: number
}

interface DepthRow {
  sequence?: number
  symbol?: string
  bids?: [number, number][]
  asks?: [number, number][]
}

/** KuCoin names Bitcoin `XBT`; show the canonical asset ticker. */
const assetAliases: Record<string, string> = { XBT: 'BTC' }
const assetLabel = (code: string) => assetAliases[code] ?? code

/**
 * Underlying class for tokenised stock/metal/commodity perpetuals. The venue
 * and settlement stay crypto, so `assetClass` remains `crypto` and the linked
 * class is reported separately.
 */
const linkedClass = (value: string | undefined): AssetClass | undefined => {
  switch (value) {
    case 'STOCK':
      return 'equity'
    case 'METAL':
    case 'COMMODITY':
      return 'commodity'
    default:
      return undefined
  }
}

const contractTradable = (row: ContractRow) =>
  !!row.symbol &&
  row.status === 'Open' &&
  !row.expireDate &&
  row.marketStage !== 'PRE_MARKET'

/** Inverse contracts carry `multiplier: -1`; linear ones carry base units. */
const isInverse = (row: ContractRow) =>
  row.isInverse === true || (number(row.multiplier) ?? 0) < 0

/** Instrument-level inverse flag (`contractMultiplier` is -1 for inverse). */
const inverseOf = (instrument: Instrument) =>
  (number(instrument.contractMultiplier) ?? 1) < 0

/** Base units per contract for a linear contract (1 for inverse). */
const multiplierOf = (instrument: Instrument) =>
  instrument.contractSize > 0 ? instrument.contractSize : 1

/** Contract count -> base-asset size. */
const toBase = (instrument: Instrument, contracts: number, price: number) =>
  inverseOf(instrument) ? contracts / price : contracts * multiplierOf(instrument)

export class KucoinFuturesProvider implements ExchangeProvider {
  id = 'kucoin-futures' as const
  label = 'KuCoin Futures'
  docs =
    'https://www.kucoin.com/docs-new/api-visible-to-all/rest/futures/'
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
    funding: true,
    openInterest: true,
    fundingHistory: true,
    interestHistory: false,
    pageSize: PAGE,
    history:
      '200 candles per request from the public kline endpoint; the venue keeps full per-contract history.',
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'restricted' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'CORS: KuCoin only sends Access-Control-Allow-Origin for https://www.kucoin.com. Public GETs from any other origin carry no allow-origin header, and POST /api/v1/bullet-public (the WS token) fails CORS preflight although it returns a token server-side. A browser cannot read KuCoin Futures REST data, so the adapter is restricted and REST is served by the scoped native HTTPS transport. Live candles, trades and tickers use the tokenless UTA V2 push socket (wss://x-push-futures.kucoin.com); live depth is not implemented, so the order book shows the REST level2 snapshot. Endpoints verified: /api/v1/contracts/active, /api/v1/contracts/{symbol}, /api/v1/ticker, /api/v1/kline/query (native granularities 1/3/5/15/30/60/120/240/480/720/1440/10080/43200 minutes, max 200 bars), /api/v1/level2/snapshot, /api/v1/trade/history, /api/v1/contract/funding-rates. Current funding, funding interval (1/4/8h from fundingRateGranularity) and open interest come from the contracts/active snapshot; open-interest history is not published. Inverse contracts (ETHUSDM, XBTUSDM, ...) are included; their base size is contract count / price. Public REST is throttled at ~2000 weighted requests per ~30 s per IP (gw-ratelimit-* headers); calls are paced by ExchangeHttp.',
  }
  private http = new ExchangeHttp('KuCoin Futures', 60, 15000)
  private cache?: { at: number; rows: Map<string, ContractRow> }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const contracts = await this.contracts(signal)
    const instruments: Instrument[] = []
    const stats: Record<MarketKey, MarketStats> = {}
    for (const row of contracts.values()) {
      if (!contractTradable(row)) continue
      const instrument = this.instrument(row)
      if (!instrument) continue
      instruments.push(instrument)
      const value = statsFromContract(instrument, row)
      if (value) stats[instrument.key] = value
    }
    return { instruments, stats }
  }

  private async contracts(signal: AbortSignal) {
    const cached = this.cache
    if (cached && Date.now() - cached.at < 6000) return cached.rows
    const envelope = await this.http.json<{ data?: ContractRow[] }>(
      REST + '/api/v1/contracts/active',
      signal,
    )
    const map = new Map<string, ContractRow>()
    for (const row of envelope?.data ?? [])
      if (row?.symbol) map.set(row.symbol, row)
    this.cache = { at: Date.now(), rows: map }
    return map
  }

  private instrument(row: ContractRow): Instrument | undefined {
    const symbol = row.symbol
    const base = row.baseCurrency?.toUpperCase()
    const quote = row.quoteCurrency?.toUpperCase()
    if (!symbol || !base || !quote) return undefined
    const display = assetLabel(base)
    const tickSize = number(row.tickSize) ?? 0
    const stepSize = number(row.lotSize) ?? 1
    const inverse = isInverse(row)
    const multiplier = number(row.multiplier) ?? 0
    const contractSize = inverse ? 1 : multiplier > 0 ? multiplier : 1
    const rawInterval =
      number(row.fundingRateGranularity) ??
      number(row.currentFundingRateGranularity)
    const fundingIntervalHours =
      rawInterval !== undefined && rawInterval > 0
        ? rawInterval / 3_600_000
        : undefined
    return {
      key: marketKey('kucoin-futures', 'perp', symbol),
      exchange: 'kucoin-futures',
      type: 'perp',
      symbol,
      apiSymbol: symbol,
      streamSymbol: symbol,
      base: display,
      quote,
      display: display + '/' + quote + ' PERP',
      name: marketName(display) + ' perpetual',
      pricePrecision: tickSize > 0 ? decimalsFromStep(tickSize) : -1,
      sizePrecision: decimalsFromStep(stepSize),
      tickSize,
      stepSize,
      contractSize,
      contractMultiplier: inverse ? -1 : contractSize,
      maxLeverage: number(row.maxLeverage),
      fundingIntervalHours,
      timeframes: kucoinFuturesIntervals,
      assetClass: 'crypto',
      instrumentType: inverse ? 'Inverse perpetual' : 'Perpetual',
      listingExchange: 'KuCoin Futures',
      executionVenue: 'KuCoin Futures',
      currency: quote,
      quoteCurrency: quote,
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      volumeSemantics: 'contracts',
      adjustment: 'unadjusted',
      derivative: true,
      underlying: display,
      linkedAssetClass: linkedClass(row.assetClass),
    }
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<MarketKey, MarketStats>> {
    const contracts = await this.contracts(signal)
    const result: Record<MarketKey, MarketStats> = {}
    for (const instrument of instruments) {
      const value = statsFromContract(
        instrument,
        contracts.get(instrument.symbol),
      )
      if (value) result[instrument.key] = value
    }
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const frame = granularity[query_.interval]
    if (!frame) return { candles: [], hasMore: false, pageSize: PAGE }
    const step = durationMs(query_.interval)
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: PAGE,
      fetchPage: async (start, end, limit) => {
        // The endpoint starts at `from` and caps at 200 rows; cap the window so
        // the returned page always begins at the requested cursor.
        const endMs = Math.min(end, start + limit * step - 1)
        const envelope = await this.http.json<{ data?: number[][] }>(
          REST +
            '/api/v1/kline/query?' +
            query({
              symbol: instrument.apiSymbol ?? instrument.symbol,
              granularity: frame,
              from: Math.floor(start),
              to: Math.floor(endMs),
            }),
          signal,
        )
        const rows = envelope?.data
        if (!Array.isArray(rows)) return []
        return rows
          // [startTime, open, high, low, close, volume(contracts), turnover]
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
    const envelope = await this.http.json<{ data?: TradeRow[] }>(
      REST +
        '/api/v1/trade/history?' +
        query({ symbol: instrument.apiSymbol ?? instrument.symbol }),
      signal,
    )
    const rows = (envelope?.data ?? []).flatMap((row) => {
      const price = number(row.price)
      const contracts = number(row.size)
      // KuCoin futures trade timestamps are nanoseconds.
      const time = nanoseconds(row.ts)
      if (price === undefined || contracts === undefined || time === undefined)
        return []
      return [
        {
          id: String(row.tradeId ?? row.sequence ?? time),
          price,
          size: toBase(instrument, contracts, price),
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
    const envelope = await this.http.json<{ data?: DepthRow }>(
      REST +
        '/api/v1/level2/snapshot?' +
        query({ symbol: instrument.apiSymbol ?? instrument.symbol }),
      signal,
    )
    const rows = envelope?.data
    const inverse = inverseOf(instrument)
    const scale = multiplierOf(instrument)
    const sideRows = (levels: [number, number][] | undefined) =>
      (levels ?? []).map(([price, contracts]) => {
        const base = inverse && price > 0 ? contracts / price : contracts * scale
        return [String(price), String(base)] as [string, string]
      })
    const book = snapshotBook(
      sideRows(rows?.bids),
      sideRows(rows?.asks),
      Date.now(),
    )
    return {
      bids: book.bids.slice(0, depth),
      asks: book.asks.slice(0, depth),
      time: book.time,
    }
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    if (instrument.type !== 'perp') return []
    return olderAnalytics(
      range,
      100,
      async (end) => {
        const envelope = await this.http.json<{ data?: FundingRow[] }>(
          REST +
            '/api/v1/contract/funding-rates?' +
            query({
              symbol: instrument.apiSymbol ?? instrument.symbol,
              from: Math.floor(range.start),
              to: Math.floor(end),
            }),
          signal,
        )
        return envelope?.data ?? []
      },
      (row) => analyticsPoint(row.timepoint, row.fundingRate),
    )
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new KucoinUtaFuturesFeed(handlers)
  }
}

function nanoseconds(value: unknown): number | undefined {
  const n = number(value)
  if (n === undefined || n <= 0) return undefined
  return n > 1e17 ? Math.round(n / 1e6) : n > 1e14 ? Math.round(n / 1e3) : n
}

function statsFromContract(
  instrument: Instrument,
  row: ContractRow | undefined,
): MarketStats | undefined {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: Date.now() }
  stats.price = number(row.lastTradePrice)
  stats.markPrice = number(row.markPrice)
  stats.indexPrice = number(row.indexPrice)
  stats.high24h = number(row.highPrice)
  stats.low24h = number(row.lowPrice)
  const change = number(row.priceChgPct)
  if (change !== undefined) stats.changePct = change * 100
  stats.quoteVolume24h = number(row.turnoverOf24h)
  stats.baseVolume24h = number(row.volumeOf24h)
  const inverse = inverseOf(instrument)
  if (inverse) {
    // Inverse contracts count 24h volume in USD notional and turnover in base.
    stats.quoteVolume24h = number(row.volumeOf24h)
    stats.baseVolume24h = number(row.turnoverOf24h)
  }
  const rate = number(row.fundingFeeRate)
  if (rate !== undefined) {
    stats.fundingRate = rate
    stats.fundingIntervalHours = instrument.fundingIntervalHours
  }
  const next = number(row.nextFundingRateDateTime)
  if (next !== undefined) stats.nextFundingAt = next
  const openInterest = number(row.openInterest)
  const reference = stats.markPrice ?? stats.price
  if (openInterest !== undefined) {
    stats.openInterestContracts = openInterest
    if (inverse) {
      if (reference !== undefined && reference > 0) {
        stats.openInterest = openInterest / reference
        stats.openInterestValue = openInterest
        stats.openInterestUsd = openInterest
      }
    } else {
      const base = openInterest * multiplierOf(instrument)
      stats.openInterest = base
      if (reference !== undefined) {
        stats.openInterestValue = base * reference
        stats.openInterestUsd = base * reference
      }
    }
  }
  return Object.keys(stats).length > 1 ? stats : undefined
}

const UTA_FUTURES_WS = 'wss://x-push-futures.kucoin.com'
let utaFuturesId = 1

const utaInterval: Partial<Record<Interval, string>> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1hour',
  '2h': '2hour',
  '4h': '4hour',
  '8h': '8hour',
  '12h': '12hour',
  '1d': '1day',
  '1w': '1week',
}

/**
 * KuCoin UTA V2 tokenless public futures WebSocket (`wss://x-push-futures.kucoin.com`).
 * Works without a `bullet-public` token POST in both browsers and native apps.
 */
class KucoinUtaFuturesFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'KuCoin Futures',
      url: UTA_FUTURES_WS,
      heartbeatMs: 15000,
      staleMs: 45000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('subscribe', natives),
      unsubscribePayload: (natives) => this.messages('unsubscribe', natives),
      heartbeat: () => ({ id: String(utaFuturesId++), op: 'ping', timestamp: Date.now() }),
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
        id: String(utaFuturesId++),
        action,
        channel,
        symbol,
        tradeType: 'FUTURES',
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
    const code = utaInterval[interval]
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
      const contracts = number(row.q)
      const time = nanoseconds(row.M) ?? Date.now()
      if (price === undefined || contracts === undefined || price <= 0) return
      cb([
        {
          id: String(row.E ?? time + ':' + price),
          price,
          size: toBase(instrument, contracts, price),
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
      const stats: MarketStats = { updatedAt: nanoseconds(row.M) ?? Date.now() }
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
