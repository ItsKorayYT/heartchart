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
  MarketType,
  OrderBook,
  Trade,
} from './types'
import { ChannelSocket, combineStates } from '../stream'
import { snapshotBook } from './book'
import { decimalsFromStep, durationMs, marketName, type Candle, type Interval } from '../market'
import {
  analyticsPoint,
  analyticsRows,
  openInterestPoint,
  type AnalyticsPoint,
  type AnalyticsWindow,
} from '../analytics'

/**
 * Gate (Gate.io) spot and USDT-margined perpetual market data.
 *
 * REST spot:    api.gateio.ws/api/v4
 * REST futures: fx-api.gateio.ws/api/v4 (also served by api.gateio.ws)
 * WS spot:      wss://api.gateio.ws/ws/v4/
 * WS futures:   wss://fx-ws.gateio.ws/v4/ws/usdt
 *
 * All endpoints are public and keyless and send `Access-Control-Allow-Origin:
 * *`. Gate returns bare arrays/objects (no envelope); timestamps are Unix
 * seconds. Futures sizes are contract counts, converted to base units with the
 * contract's `quanto_multiplier` where the result must be base-denominated.
 */
const SPOT_REST = 'https://api.gateio.ws/api/v4'
const FUTURES_REST = 'https://fx-api.gateio.ws/api/v4'
const SPOT_WS = 'wss://api.gateio.ws/ws/v4/'
const FUTURES_WS = 'wss://fx-ws.gateio.ws/v4/ws/usdt'

/** Gate's native candle intervals (a week is 7d). */
const intervalCode: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '4h': '4h',
  '8h': '8h',
  '1d': '1d',
  '1w': '7d',
}
export const gateIntervals: Interval[] = Object.keys(
  intervalCode,
) as Interval[]

/** Book depth requested from the snapshot feeds. */
const BOOK_DEPTH = 20

interface SpotPair {
  id?: string
  base?: string
  quote?: string
  precision?: number | string
  amount_precision?: number | string
  min_quote_amount?: string
  trade_status?: string
  type?: string
}

interface FuturesContract {
  name?: string
  type?: string
  contract_type?: string
  status?: string
  in_delisting?: boolean
  is_pre_market?: boolean
  enable_decimal?: boolean
  leverage_max?: string | number
  order_price_round?: string
  order_size_min?: string | number
  quanto_multiplier?: string
  funding_interval?: number
  funding_next_apply?: number
}

interface SpotTicker {
  currency_pair?: string
  last?: string
  lowest_ask?: string
  highest_bid?: string
  change_percentage?: string
  base_volume?: string
  quote_volume?: string
  high_24h?: string
  low_24h?: string
}

interface FuturesTicker {
  contract?: string
  last?: string
  lowest_ask?: string
  highest_bid?: string
  change_percentage?: string
  high_24h?: string
  low_24h?: string
  volume_24h?: string
  volume_24h_base?: string
  volume_24h_quote?: string
  total_size?: string
  mark_price?: string
  index_price?: string
  funding_rate?: string
  funding_interval?: number
  funding_next_apply?: number
}

interface SpotTrade {
  id?: number | string
  create_time?: number | string
  create_time_ms?: number | string
  side?: string
  currency_pair?: string
  amount?: string
  price?: string
}

interface FuturesTrade {
  id?: number | string
  create_time?: number | string
  create_time_ms?: number | string
  size?: number
  price?: string
  contract?: string
  side?: string
}

interface SpotOrderBook {
  current?: number
  update?: number
  asks?: [string, string][]
  bids?: [string, string][]
}

interface FuturesLevel {
  p?: string
  s?: number
}

interface FuturesOrderBook {
  current?: number
  update?: number
  asks?: FuturesLevel[]
  bids?: FuturesLevel[]
}

interface FuturesCandle {
  t?: number
  o?: string
  h?: string
  l?: string
  c?: string
  v?: number
  sum?: string
}

interface FundingRow {
  t?: number | string
  r?: string
}

interface ContractStat {
  time?: number | string
  open_interest?: string | number
  open_interest_usd?: string | number
  mark_price?: string
  last_funding_rate?: string
}

interface GateFrame {
  channel?: string
  event?: string
  result?: unknown
  time?: number
}

interface GateCandle {
  t?: string | number
  o?: string
  h?: string
  l?: string
  c?: string
  v?: string | number
  a?: string | number
  n?: string
  w?: boolean
}

const decimals = (value: unknown) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(12, Math.round(n)))
}

/** Gate's spot `precision` is -1 when the venue derives decimals from price. */
const priceDecimals = (value: unknown) => {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.max(0, Math.min(12, Math.round(n))) : -1
}

const emptyPage = (pageSize: number): CandlePage => ({
  candles: [],
  hasMore: false,
  pageSize,
})

const spotTickerStats = (row: SpotTicker | undefined): MarketStats | undefined => {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: Date.now() }
  stats.price = number(row.last)
  stats.bidPrice = number(row.highest_bid)
  stats.askPrice = number(row.lowest_ask)
  stats.high24h = number(row.high_24h)
  stats.low24h = number(row.low_24h)
  stats.baseVolume24h = number(row.base_volume)
  stats.quoteVolume24h = number(row.quote_volume)
  stats.changePct = number(row.change_percentage)
  if (
    stats.bidPrice !== undefined &&
    stats.askPrice !== undefined &&
    stats.askPrice > 0
  )
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  return Object.keys(stats).length > 1 ? stats : undefined
}

const futuresTickerStats = (
  row: FuturesTicker | undefined,
  contractSize: number,
  fundingIntervalHours?: number,
): MarketStats | undefined => {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: Date.now() }
  stats.price = number(row.last)
  stats.markPrice = number(row.mark_price)
  stats.indexPrice = number(row.index_price)
  stats.bidPrice = number(row.highest_bid)
  stats.askPrice = number(row.lowest_ask)
  stats.high24h = number(row.high_24h)
  stats.low24h = number(row.low_24h)
  stats.baseVolume24h = number(row.volume_24h_base)
  stats.quoteVolume24h = number(row.volume_24h_quote)
  stats.changePct = number(row.change_percentage)
  stats.fundingRate = number(row.funding_rate)
  const interval =
    row.funding_interval !== undefined
      ? row.funding_interval / 3600
      : fundingIntervalHours
  if (interval !== undefined) stats.fundingIntervalHours = interval
  const next = number(row.funding_next_apply)
  if (next !== undefined) stats.nextFundingAt = next * 1000
  if (stats.bidPrice !== undefined && stats.askPrice !== undefined && stats.askPrice > 0)
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  // `total_size` is open interest in contracts; `quanto_multiplier` scales to base.
  const contracts = number(row.total_size)
  if (contracts !== undefined) {
    stats.openInterestContracts = contracts
    stats.openInterest = contracts * contractSize
    const reference = stats.markPrice ?? stats.price
    if (reference !== undefined) stats.openInterestValue = stats.openInterest * reference
  }
  return Object.keys(stats).length > 1 ? stats : undefined
}

export class GateProvider implements ExchangeProvider {
  id = 'gate' as const
  label = 'Gate'
  docs = 'https://www.gate.com/docs/developers/apiv4/en/'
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
    interestHistory: true,
    pageSize: 1000,
    history:
      'Spot candlesticks 1,000 rows per request; USDT futures candlesticks by from/to time range.',
    orderBook: 'snapshot',
    assetClasses: ['crypto'],
    latency: 'realtime',
    browserAccess: 'direct',
    credentials: 'none',
    delayed: false,
    notes:
      'Public Gate API v4 market data, no key needed; api.gateio.ws and fx-api.gateio.ws both send Access-Control-Allow-Origin: *. Public endpoints are limited to about 200 requests per 10 s per IP per endpoint, so requests are paced with a 70 ms gap. Futures open interest and funding history come from contract_stats and funding_rate; futures candle volume is contract counts.',
  }
  private spotHttp = new ExchangeHttp('Gate Spot', 70, 15000)
  private futuresHttp = new ExchangeHttp('Gate USDT Futures', 70, 15000)
  /** futures contract -> base units per contract */
  private sizes = new Map<string, number>()
  /** futures contract -> funding interval in hours */
  private funding = new Map<string, number>()
  private cachedStats?: { at: number; rows: Record<string, MarketStats> }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const errors: unknown[] = []
    const [pairs, contracts] = await Promise.all([
      this.spotHttp
        .json<SpotPair[]>(SPOT_REST + '/spot/currency_pairs', signal)
        .catch((error) => {
          errors.push(error)
          return undefined
        }),
      this.futuresHttp
        .json<FuturesContract[]>(FUTURES_REST + '/futures/usdt/contracts', signal)
        .catch((error) => {
          errors.push(error)
          return undefined
        }),
    ])
    if (!pairs && !contracts)
      throw errors[0] instanceof Error
        ? errors[0]
        : Error('Gate market discovery failed.')
    const instruments: Instrument[] = []
    this.sizes.clear()
    this.funding.clear()
    for (const row of pairs ?? []) {
      if (
        !row.id ||
        !row.base ||
        !row.quote ||
        (row.trade_status ?? 'tradable') !== 'tradable' ||
        (row.type ?? 'normal') !== 'normal'
      )
        continue
      const base = row.base.toUpperCase()
      const quote = row.quote.toUpperCase()
      const pricePrecision = priceDecimals(row.precision)
      const sizePrecision = decimals(row.amount_precision)
      instruments.push({
        key: marketKey('gate', 'spot', row.id),
        exchange: 'gate',
        type: 'spot',
        symbol: row.id,
        base,
        quote,
        display: base + '/' + quote,
        name: marketName(base) + ' spot',
        pricePrecision,
        sizePrecision,
        tickSize: pricePrecision >= 0 ? Math.pow(10, -pricePrecision) : 0,
        stepSize: Math.pow(10, -sizePrecision),
        contractSize: 1,
        minNotional: number(row.min_quote_amount) || undefined,
        timeframes: [...gateIntervals],
        assetClass: 'crypto',
        instrumentType: 'Spot pair',
        listingExchange: 'Gate',
        executionVenue: 'Gate Spot',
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
        !row.name ||
        (row.status ?? 'trading') !== 'trading' ||
        row.in_delisting ||
        row.is_pre_market
      )
        continue
      const [rawBase, rawQuote] = row.name.split('_')
      if (!rawBase || rawQuote !== 'USDT') continue
      // The public endpoint also lists tokenised stocks, indices, FX and
      // metals (non-empty contract_type). This provider is crypto-only.
      if ((row.contract_type ?? '').trim()) continue
      const base = rawBase.toUpperCase()
      const contractSize = Number(row.quanto_multiplier)
      if (!Number.isFinite(contractSize) || contractSize <= 0) continue
      const stepSize = contractSize * (row.enable_decimal === true ? 0.1 : 1)
      const funding =
        Number(row.funding_interval) > 0
          ? Number(row.funding_interval) / 3600
          : undefined
      this.sizes.set(row.name, contractSize)
      if (funding !== undefined) this.funding.set(row.name, funding)
      instruments.push({
        key: marketKey('gate', 'perp', row.name),
        exchange: 'gate',
        type: 'perp',
        symbol: row.name,
        base,
        quote: 'USDT',
        display: base + '/USDT PERP',
        name: marketName(base) + ' USDT perpetual',
        pricePrecision: decimalsFromStep(Number(row.order_price_round) || 0),
        sizePrecision: decimalsFromStep(stepSize),
        tickSize: Number(row.order_price_round) || 0,
        stepSize,
        contractSize,
        maxLeverage: number(row.leverage_max),
        fundingIntervalHours: funding,
        timeframes: [...gateIntervals],
        assetClass: 'crypto',
        instrumentType: 'USDT perpetual',
        listingExchange: 'Gate',
        executionVenue: 'Gate USDT Futures',
        currency: 'USDT',
        quoteCurrency: 'USDT',
        timezone: 'UTC',
        sessionId: 'crypto',
        latency: 'realtime',
        // Gate futures candles report volume in contracts.
        volumeSemantics: 'contracts',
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
      this.spotHttp
        .json<SpotTicker[]>(SPOT_REST + '/spot/tickers', signal)
        .then((tickers) => {
          for (const row of tickers ?? []) {
            if (!row.currency_pair) continue
            const stats = spotTickerStats(row)
            if (stats) rows[marketKey('gate', 'spot', row.currency_pair)] = stats
          }
        }),
      this.futuresHttp
        .json<FuturesTicker[]>(FUTURES_REST + '/futures/usdt/tickers', signal)
        .then((tickers) => {
          for (const row of tickers ?? []) {
            if (!row.contract) continue
            const stats = futuresTickerStats(
              row,
              this.sizes.get(row.contract) ?? 1,
              this.funding.get(row.contract),
            )
            if (stats) rows[marketKey('gate', 'perp', row.contract)] = stats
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
    const code = intervalCode[query_.interval]
    if (!code || !instrument.symbol) return emptyPage(this.capabilities.pageSize)
    const spot = instrument.type === 'spot'
    const pageSize = spot ? 1000 : 2000
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step: durationMs(query_.interval),
      pageSize,
      fetchPage: async (start, end, limit) => {
        const from = Math.floor(start / 1000)
        const to = Math.ceil(end / 1000)
        if (spot) {
          const rows = await this.spotHttp.json<unknown[][]>(
            SPOT_REST +
              '/spot/candlesticks?' +
              query({
                currency_pair: instrument.symbol,
                interval: code,
                from,
                to,
                limit: Math.min(limit, 1000),
              }),
            signal,
          )
          if (!Array.isArray(rows)) return []
          return rows
            // [timestamp, quoteVolume, close, high, low, open, baseVolume, closed]
            .map((row) =>
              bar(millis(row?.[0]), row?.[5], row?.[3], row?.[4], row?.[2], row?.[6], 0),
            )
            .filter((row): row is Candle => row !== null)
            .filter((row) => row.timestamp >= start && row.timestamp <= end)
            .sort((a, b) => a.timestamp - b.timestamp)
            .slice(0, limit)
        }
        // Futures candlesticks reject `limit` when from/to are present.
        const rows = await this.futuresHttp.json<FuturesCandle[]>(
          FUTURES_REST +
            '/futures/usdt/candlesticks?' +
            query({ contract: instrument.symbol, interval: code, from, to }),
          signal,
        )
        if (!Array.isArray(rows)) return []
        return rows
          .map((row) =>
            bar(millis(row?.t), row?.o, row?.h, row?.l, row?.c, row?.v, 0),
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
    const count = Math.min(1000, Math.max(1, limit))
    if (instrument.type === 'spot') {
      const rows = await this.spotHttp.json<SpotTrade[]>(
        SPOT_REST +
          '/spot/trades?' +
          query({ currency_pair: instrument.symbol, limit: count }),
        signal,
      )
      if (!Array.isArray(rows)) return []
      return rows.flatMap((row) => {
        const price = number(row.price)
        const size = number(row.amount)
        const time = millis(row.create_time_ms) ?? millis(row.create_time)
        if (price === undefined || size === undefined || time === undefined)
          return []
        return [
          {
            id: String(row.id ?? time + ':' + price + ':' + size),
            price,
            size,
            side: row.side === 'sell' ? ('sell' as const) : ('buy' as const),
            time,
          },
        ]
      })
    }
    const rows = await this.futuresHttp.json<FuturesTrade[]>(
      FUTURES_REST +
        '/futures/usdt/trades?' +
        query({ contract: instrument.symbol, limit: count }),
      signal,
    )
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row) => {
      const price = number(row.price)
      const contracts = number(row.size)
      const time = millis(row.create_time_ms) ?? millis(row.create_time)
      if (
        price === undefined ||
        contracts === undefined ||
        contracts === 0 ||
        time === undefined
      )
        return []
      return [
        {
          id: String(row.id ?? time + ':' + price + ':' + contracts),
          price,
          // Gate futures trades are signed contract counts.
          size: Math.abs(contracts) * instrument.contractSize,
          side: contracts > 0 ? ('buy' as const) : ('sell' as const),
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
    if (instrument.type === 'spot') {
      const row = await this.spotHttp.json<SpotOrderBook>(
        SPOT_REST +
          '/spot/order_book?' +
          query({
            currency_pair: instrument.symbol,
            limit: Math.min(100, Math.max(1, limit)),
          }),
        signal,
      )
      return snapshotBook(row?.bids, row?.asks, number(row?.update) ?? Date.now())
    }
    const row = await this.futuresHttp.json<FuturesOrderBook>(
      FUTURES_REST +
        '/futures/usdt/order_book?' +
        query({
          contract: instrument.symbol,
          limit: Math.min(20, Math.max(1, limit)),
        }),
      signal,
    )
    const side = (levels: FuturesLevel[] | undefined) =>
      (levels ?? []).map(
        (level) => [String(level.p), String(level.s)] as [string, string],
      )
    return snapshotBook(
      side(row?.bids),
      side(row?.asks),
      millis(row?.current) ?? Date.now(),
      instrument.contractSize,
    )
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    const rows = await this.futuresHttp.json<FundingRow[]>(
      FUTURES_REST +
        '/futures/usdt/funding_rate?' +
        query({ contract: instrument.symbol, limit: 1000 }),
      signal,
    )
    return analyticsRows(Array.isArray(rows) ? rows : [], range, (row) => {
      const time = millis(row.t)
      const rate = number(row.r)
      return time !== undefined && rate !== undefined
        ? analyticsPoint(time, rate)
        : undefined
    })
  }

  async interestHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    const rows = await this.futuresHttp.json<ContractStat[]>(
      FUTURES_REST +
        '/futures/usdt/contract_stats?' +
        query({ contract: instrument.symbol, interval: '1h', limit: 1000 }),
      signal,
    )
    const scale = instrument.contractSize || 1
    return analyticsRows(Array.isArray(rows) ? rows : [], range, (row) => {
      const time = millis(row.time)
      const contracts = number(row.open_interest)
      if (time === undefined || contracts === undefined) return undefined
      return openInterestPoint(time, contracts * scale, {
        contracts,
        usdValue: number(row.open_interest_usd),
      })
    })
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new GateFeed(handlers)
  }
}

// ---------------------------------------------------------------------------
// Public WebSocket v4
// ---------------------------------------------------------------------------

const parseCandleName = (value: unknown) => {
  if (typeof value !== 'string') return {}
  const index = value.indexOf('_')
  if (index < 0) return {}
  return { interval: value.slice(0, index), symbol: value.slice(index + 1) }
}

/** Decodes one Gate spot/futures public frame into per-subscription keys. */
export function decodeGate(
  message: unknown,
): { key: string; data: unknown }[] | null {
  const frame = message as GateFrame
  const channel = frame?.channel
  if (!channel || frame.event === 'subscribe' || frame.event === 'unsubscribe')
    return null
  const result = frame.result
  const out: { key: string; data: unknown }[] = []
  if (channel === 'spot.candlesticks') {
    const row = result as GateCandle
    const parsed = parseCandleName(row?.n)
    if (parsed.interval && parsed.symbol)
      out.push({
        key: channel + '|' + parsed.interval + '|' + parsed.symbol,
        data: row,
      })
  } else if (channel === 'futures.candlesticks') {
    for (const row of Array.isArray(result) ? (result as GateCandle[]) : []) {
      const parsed = parseCandleName(row?.n)
      if (parsed.interval && parsed.symbol)
        out.push({
          key: channel + '|' + parsed.interval + '|' + parsed.symbol,
          data: row,
        })
    }
  } else if (channel === 'spot.tickers' || channel === 'spot.order_book') {
    const row = result as { currency_pair?: string; s?: string }
    const symbol = row?.currency_pair ?? row?.s
    if (symbol) out.push({ key: channel + '|' + symbol, data: result })
  } else if (channel === 'spot.trades') {
    const row = result as { currency_pair?: string }
    if (row?.currency_pair)
      out.push({ key: channel + '|' + row.currency_pair, data: result })
  } else if (
    channel === 'futures.tickers' ||
    channel === 'futures.trades' ||
    channel === 'futures.order_book'
  ) {
    const rows = Array.isArray(result) ? result : [result]
    for (const row of rows as { contract?: string }[]) {
      if (row?.contract) out.push({ key: channel + '|' + row.contract, data: row })
    }
  }
  return out.length ? out : null
}

class GateFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private sockets = new Map<MarketType, ChannelSocket>()

  constructor(private handlers: FeedHandlers) {}

  private emitState() {
    const state = combineStates([...this.sockets.values()].map((socket) => socket.state))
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
      name: spot ? 'Gate Spot' : 'Gate USDT Futures',
      url: spot ? SPOT_WS : FUTURES_WS,
      heartbeatMs: 15000,
      staleMs: 60000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages(type, 'subscribe', natives),
      unsubscribePayload: (natives) =>
        this.messages(type, 'unsubscribe', natives),
      // Gate answers channel pings with a matching pong frame.
      heartbeat: () => ({
        time: Math.floor(Date.now() / 1000),
        channel: spot ? 'spot.ping' : 'futures.ping',
      }),
      decode: decodeGate,
      onState: () => this.emitState(),
      onRecovered: () => this.handlers.recovered(),
    })
    this.sockets.set(type, socket)
    return socket
  }

  private messages(
    type: MarketType,
    event: 'subscribe' | 'unsubscribe',
    natives: string[],
  ) {
    const time = Math.floor(Date.now() / 1000)
    const out: unknown[] = []
    for (const value of natives) {
      const [channel, first, second] = value.split('|')
      if (!channel) continue
      if (channel.endsWith('candlesticks')) {
        if (!first || !second) continue
        out.push({ time, channel, event, payload: [first, second] })
      } else if (channel.endsWith('order_book')) {
        if (!first) continue
        out.push({
          time,
          channel,
          event,
          payload: [first, String(BOOK_DEPTH), type === 'spot' ? '100ms' : '0'],
        })
      } else {
        if (!first) continue
        out.push({ time, channel, event, payload: [first] })
      }
    }
    return out
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const code = intervalCode[interval]
    if (!code || !instrument.symbol) return () => {}
    const channel =
      instrument.type === 'spot' ? 'spot.candlesticks' : 'futures.candlesticks'
    const key = channel + '|' + code + '|' + instrument.symbol
    return this.socket(instrument.type).subscribe(key, key, (data) => {
      const row = data as GateCandle
      const time = millis(row?.t)
      if (time === undefined) return
      // Spot candles report base volume in `a`; futures report contracts in `v`.
      const volume = instrument.type === 'spot' ? row.a : row.v
      const candle = bar(time, row.o, row.h, row.l, row.c, volume, 0)
      if (candle) cb(candle)
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    if (!instrument.symbol) return () => {}
    if (instrument.type === 'spot') {
      const key = 'spot.trades|' + instrument.symbol
      return this.socket('spot').subscribe(key, key, (data) => {
        const row = data as SpotTrade
        const price = number(row?.price)
        const size = number(row?.amount)
        const time = millis(row?.create_time_ms) ?? millis(row?.create_time)
        if (price === undefined || size === undefined || time === undefined)
          return
        cb([
          {
            id: String(row.id ?? time + ':' + price + ':' + size),
            price,
            size,
            side: row.side === 'sell' ? 'sell' : 'buy',
            time,
          },
        ])
      })
    }
    const key = 'futures.trades|' + instrument.symbol
    return this.socket('perp').subscribe(key, key, (data) => {
      const row = data as FuturesTrade
      const price = number(row?.price)
      const contracts = number(row?.size)
      const time = millis(row?.create_time_ms) ?? millis(row?.create_time)
      if (
        price === undefined ||
        contracts === undefined ||
        contracts === 0 ||
        time === undefined
      )
        return
      cb([
        {
          id: String(row.id ?? time + ':' + price + ':' + contracts),
          price,
          size: Math.abs(contracts) * instrument.contractSize,
          side: contracts > 0 ? 'buy' : 'sell',
          time,
        },
      ])
    })
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    if (!instrument.symbol) return () => {}
    if (instrument.type === 'spot') {
      const key = 'spot.order_book|' + instrument.symbol
      return this.socket('spot').subscribe(key, key, (data) => {
        const row = data as SpotOrderBook
        if (!row) return
        cb(
          snapshotBook(
            row.bids,
            row.asks,
            number(row.update) ?? Date.now(),
          ),
        )
      })
    }
    const key = 'futures.order_book|' + instrument.symbol
    return this.socket('perp').subscribe(key, key, (data) => {
      const row = data as FuturesOrderBook
      if (!row) return
      const side = (levels: FuturesLevel[] | undefined) =>
        (levels ?? []).map(
          (level) => [String(level.p), String(level.s)] as [string, string],
        )
      cb(
        snapshotBook(
          side(row.bids),
          side(row.asks),
          millis(row.current) ?? Date.now(),
          instrument.contractSize,
        ),
      )
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    if (!instrument.symbol) return () => {}
    if (instrument.type === 'spot') {
      const key = 'spot.tickers|' + instrument.symbol
      return this.socket('spot').subscribe(key, key, (data) => {
        const stats = spotTickerStats(data as SpotTicker)
        if (stats) cb(stats)
      })
    }
    const key = 'futures.tickers|' + instrument.symbol
    return this.socket('perp').subscribe(key, key, (data) => {
      const stats = futuresTickerStats(
        data as FuturesTicker,
        instrument.contractSize,
        instrument.fundingIntervalHours,
      )
      if (stats) cb(stats)
    })
  }

  reconnect() {
    for (const socket of this.sockets.values()) socket.reconnect()
  }

  close() {
    for (const socket of this.sockets.values()) socket.close()
    this.sockets.clear()
  }
}
