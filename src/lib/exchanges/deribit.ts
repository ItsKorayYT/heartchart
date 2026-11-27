import { ExchangeError, ExchangeHttp, number, query } from './http'
import { bar } from './common'
import { marketKey } from './identity'
import { canNativeFetch } from '../platform'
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
import { snapshotBook } from './book'
import {
  decimalsFromStep,
  durationMs,
  marketName,
  mergeCandles,
  type Candle,
  type Interval,
} from '../market'
import {
  analyticsPoint,
  olderAnalytics,
  type AnalyticsPoint,
  type AnalyticsWindow,
} from '../analytics'

/**
 * Deribit public market data.
 *
 * REST: https://www.deribit.com/api/v2 (public, keyless).
 * Live: wss://www.deribit.com/ws/api/v2 (JSON-RPC 2.0).
 *
 * Scope: perpetuals and dated futures for every currency Deribit lists. Options
 * and instrument combos are skipped. Deribit also lists USD-margined inverse
 * contracts (BTC/ETH) and USDC-margined linear contracts, including tokenised
 * equity/commodity products; only crypto underlyings are exposed here because
 * this provider is classified as a crypto venue.
 *
 * Unit conventions verified live against the API:
 * - `public/get_tradingview_chart_data` volume is in base currency.
 * - Inverse (BTC/ETH) trade `amount`, order-book `amount` and `open_interest`
 *   are USD-denominated; they are normalised to base units before returning.
 * - Linear (USDC) trade `amount`, book `amount` and `open_interest` are already
 *   in the base coin. `volume_usd` is provided for notional volume.
 *
 * Browser caveat: `public/get_tradingview_chart_data` is the only Deribit
 * endpoint that does not send `Access-Control-Allow-Origin` (verified with an
 * `Origin: http://127.0.0.1:4174` request), so candle history is not readable
 * from a browser-only client. The market WebSocket is not affected and streams
 * live candles, trades, books and tickers normally.
 */
const REST = 'https://www.deribit.com/api/v2'
const WS = 'wss://www.deribit.com/ws/api/v2'

const HOUR = 3_600_000

/** Deribit TradingView chart resolutions (verified: 240 and 1W are rejected). */
const resolution: Partial<Record<Interval, string>> = {
  '1m': '1',
  '3m': '3',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '1h': '60',
  '2h': '120',
  '6h': '360',
  '12h': '720',
  '1d': '1D',
}
export const deribitIntervals: Interval[] = Object.keys(resolution) as Interval[]

/** Funding history is served hourly; the API caps one response at 744 points. */
const FUNDING_PAGE = 744

const BOOK_DEPTHS = [1, 5, 10, 20, 50, 100, 1000, 10000]
const bookDepth = (limit: number) =>
  BOOK_DEPTHS.find((depth) => depth >= Math.max(1, Math.ceil(limit))) ??
  BOOK_DEPTHS[BOOK_DEPTHS.length - 1]

let requestId = 1
const nextRequestId = () => requestId++

/** Deribit inverse contracts are the USD-quoted BTC/ETH ones. */
const inverse = (instrument: Instrument) => instrument.quote === 'USD'

/** Converts a native Deribit amount (USD for inverse, base coin for linear). */
const baseSize = (instrument: Instrument, price: number, amount: number) =>
  inverse(instrument) && price > 0 ? amount / price : amount

interface DeribitInstrument {
  instrument_name?: string
  kind?: string
  is_active?: boolean
  state?: string
  base_currency?: string
  quote_currency?: string
  counter_currency?: string
  settlement_currency?: string
  instrument_type?: string
  future_type?: string
  underlying_type?: string
  product_group?: string
  settlement_period?: string
  expiration_timestamp?: number
  contract_size?: number
  tick_size?: number
  lot_size?: number
  min_trade_amount?: number
  max_leverage?: number
}

interface DeribitSummary {
  instrument_name?: string
  last?: number
  mid_price?: number
  mark_price?: number
  bid_price?: number
  ask_price?: number
  high?: number
  low?: number
  volume?: number
  volume_usd?: number
  price_change?: number
  open_interest?: number
  creation_timestamp?: number
  estimated_delivery_price?: number
}

interface DeribitTicker {
  timestamp?: number
  last_price?: number
  mark_price?: number
  best_bid_price?: number
  best_ask_price?: number
  index_price?: number
  open_interest?: number
  funding_8h?: number
  current_funding?: number
  stats?: {
    high?: number
    low?: number
    volume?: number
    volume_usd?: number
    price_change?: number
  }
}

interface DeribitTrade {
  trade_id?: string | number
  trade_seq?: number
  price?: number
  amount?: number
  direction?: string
  timestamp?: number
}

interface DeribitBook {
  timestamp?: number
  bids?: [number, number][]
  asks?: [number, number][]
}

interface DeribitChart {
  status?: string
  ticks?: number[]
  open?: number[]
  high?: number[]
  low?: number[]
  close?: number[]
  volume?: number[]
}

interface DeribitFunding {
  timestamp?: number
  interest_8h?: number
  interest_1h?: number
  index_price?: number
}

const cryptoUnderlying = (type: string | undefined) =>
  type === undefined || type === 'crypto' || type === 'crypto_index'

const contractMonth = (expiry: number) => {
  const date = new Date(expiry)
  return date.getUTCFullYear() + '-' + String(date.getUTCMonth() + 1).padStart(2, '0')
}

/**
 * Normalises Deribit open interest into the base/quote units used by the app.
 * Inverse contracts report USD notional; linear contracts report base units.
 */
function applyOpenInterest(stats: MarketStats, raw: unknown, instrument: Instrument) {
  const oi = number(raw)
  if (oi === undefined || oi <= 0) return
  const reference = stats.markPrice ?? stats.midPrice ?? stats.price
  const multiplier =
    instrument.contractMultiplier !== undefined && instrument.contractMultiplier > 0
      ? instrument.contractMultiplier
      : 1
  if (inverse(instrument)) {
    stats.openInterestUsd = oi
    stats.openInterestValue = oi
    stats.openInterestContracts = oi / multiplier
    if (reference !== undefined && reference > 0) stats.openInterest = oi / reference
  } else {
    stats.openInterest = oi
    stats.openInterestContracts = oi / multiplier
    if (reference !== undefined) {
      stats.openInterestValue = oi * reference
      stats.openInterestUsd = oi * reference
    }
  }
}

function statsFromSummary(row: DeribitSummary, instrument: Instrument): MarketStats {
  const stats: MarketStats = {
    updatedAt: number(row.creation_timestamp) ?? Date.now(),
  }
  stats.price = number(row.last)
  stats.markPrice = number(row.mark_price)
  stats.midPrice = number(row.mid_price)
  stats.bidPrice = number(row.bid_price)
  stats.askPrice = number(row.ask_price)
  stats.high24h = number(row.high)
  stats.low24h = number(row.low)
  stats.baseVolume24h = number(row.volume)
  stats.quoteVolume24h = number(row.volume_usd)
  // Deribit's `price_change` is already a percentage (verified against candles).
  stats.changePct = number(row.price_change)
  applyOpenInterest(stats, row.open_interest, instrument)
  return stats
}

function statsFromTicker(
  row: DeribitTicker | undefined,
  instrument: Instrument,
): MarketStats | undefined {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: number(row.timestamp) ?? Date.now() }
  stats.price = number(row.last_price)
  stats.markPrice = number(row.mark_price)
  stats.bidPrice = number(row.best_bid_price)
  stats.askPrice = number(row.best_ask_price)
  if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  stats.indexPrice = number(row.index_price)
  const day = row.stats
  if (day) {
    stats.high24h = number(day.high)
    stats.low24h = number(day.low)
    stats.baseVolume24h = number(day.volume)
    stats.quoteVolume24h = number(day.volume_usd)
    stats.changePct = number(day.price_change)
  }
  // Public ticker fields: `funding_8h` is the published 8-hour funding rate.
  const funding = number(row.funding_8h) ?? number(row.current_funding)
  if (funding !== undefined) {
    stats.fundingRate = funding
    stats.fundingIntervalHours = 8
  }
  applyOpenInterest(stats, row.open_interest, instrument)
  return Object.keys(stats).length > 1 ? stats : undefined
}

const bookRows = (
  rows: [number, number][] | undefined,
  scaleToBase: boolean,
): [string, string][] =>
  (rows ?? []).flatMap(([price, amount]) => {
    if (!Number.isFinite(price) || !Number.isFinite(amount) || price <= 0) return []
    const size = scaleToBase ? amount / price : amount
    return [[String(price), String(size)] as [string, string]]
  })

export class DeribitProvider implements ExchangeProvider {
  id = 'deribit' as const
  label = 'Deribit'
  docs = 'https://docs.deribit.com/'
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
    // Deribit publishes only a current open-interest snapshot; no history method.
    interestHistory: false,
    pageSize: 5000,
    history:
      '5000 bars per TradingView chart request; funding history is hourly with 744 points per request.',
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'Public REST and JSON-RPC 2.0 WebSocket, no key needed. Rate limits: 20 req/s sustained (burst 100) for most public methods; public/get_instruments is 1 req/s. public/ticker + public/get_order_book share a 5 req/s pool. ' +
      'Candle history (public/get_tradingview_chart_data) lacks REST CORS headers in web browsers, so browser clients request chart history directly over Deribit\'s documented JSON-RPC WebSocket (wss://www.deribit.com/ws/api/v2) while native apps use scoped native HTTPS. ' +
      'Inverse BTC/ETH contracts are USD-denominated and are normalised to base units; USDC linear contracts are base-denominated. Deribit candles for 3h/6h/12h/1D anchor to its 08:00 UTC settlement day. ' +
      'Tokenised equity/commodity USDC perps are excluded (crypto venue). Open interest is a current snapshot only.',
  }
  private http = new ExchangeHttp('Deribit', 70, 20000)
  private wsRpc = new DeribitWsRpc(WS)

  async discover(signal: AbortSignal): Promise<Discovery> {
    const envelope = await this.http.json<{ result?: DeribitInstrument[] }>(
      REST +
        '/public/get_instruments?' +
        query({ currency: 'any', kind: 'future', expired: 'false' }),
      signal,
    )
    const instruments: Instrument[] = []
    for (const row of envelope.result ?? []) {
      const instrument = this.instrument(row)
      if (instrument) instruments.push(instrument)
    }
    let stats: Record<string, MarketStats> = {}
    if (instruments.length) {
      try {
        stats = await this.summaryStats(instruments, signal)
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
    return { instruments, stats }
  }

  /** Maps one `public/get_instruments` record to the shared instrument shape. */
  private instrument(row: DeribitInstrument): Instrument | undefined {
    const symbol = row.instrument_name
    if (!symbol || row.kind !== 'future' || row.is_active === false) return undefined
    if (row.state !== undefined && row.state !== 'open') return undefined
    if (!cryptoUnderlying(row.underlying_type)) return undefined
    const base = (row.base_currency ?? '').toUpperCase()
    const quote = (row.quote_currency ?? '').toUpperCase()
    if (!base || !quote) return undefined
    const reversed = quote === 'USD'
    const perpetual = row.settlement_period === 'perpetual'
    const type = perpetual ? ('perp' as const) : ('futures' as const)
    const tickSize = number(row.tick_size) ?? 0
    const contract = number(row.contract_size) ?? 1
    const minTrade = number(row.min_trade_amount)
    // Native base-unit step: linear minimum trade size is expressed in the base
    // coin. Inverse minimums are USD notional, so a small base step is used.
    const stepSize =
      reversed ? 0.00000001 : minTrade !== undefined && minTrade > 0 ? minTrade : 0
    const sizePrecision = reversed
      ? 8
      : stepSize > 0
        ? decimalsFromStep(stepSize)
        : 0
    const expiration =
      !perpetual && row.expiration_timestamp
        ? number(row.expiration_timestamp)
        : undefined
    const month = expiration ? contractMonth(expiration) : undefined
    const settlement = (row.settlement_currency ?? quote).toUpperCase()
    const instrumentType = perpetual
      ? reversed
        ? 'Inverse perpetual'
        : 'Linear perpetual'
      : reversed
        ? 'Inverse dated futures'
        : 'Linear dated futures'
    return {
      key: marketKey('deribit', type, symbol),
      exchange: 'deribit',
      type,
      symbol,
      apiSymbol: symbol,
      streamSymbol: symbol,
      base,
      quote,
      display: base + '/' + quote + (perpetual ? ' PERP' : ' ' + (month ?? 'FUT')),
      name:
        marketName(base) +
        (perpetual ? ' perpetual' : ' ' + (month ?? '') + ' futures'),
      pricePrecision: tickSize > 0 ? decimalsFromStep(tickSize) : -1,
      sizePrecision,
      tickSize,
      stepSize,
      // Reported sizes are base units; the native contract size is kept in
      // `contractMultiplier` (USD notional per contract for inverse products).
      contractSize: 1,
      contractMultiplier: contract,
      maxLeverage: number(row.max_leverage),
      fundingIntervalHours: perpetual ? 8 : undefined,
      timeframes: deribitIntervals,
      minNotional: reversed && minTrade !== undefined ? minTrade : undefined,
      assetClass: 'crypto',
      instrumentType,
      listingExchange: 'Deribit',
      executionVenue: 'Deribit',
      currency: quote,
      quoteCurrency: settlement,
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      volumeSemantics: 'base',
      adjustment: 'unadjusted',
      expiration,
      contractMonth: month,
      continuous: false,
      derivative: true,
      underlying: base,
      docs: 'https://docs.deribit.com/',
    }
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    return this.summaryStats(instruments, signal)
  }

  /**
   * One bulk call per traded currency (`public/get_book_summary_by_currency`)
   * covers 24h statistics and open interest for every listed future.
   */
  private async summaryStats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const bySymbol = new Map<string, Instrument>()
    for (const instrument of instruments) bySymbol.set(instrument.symbol, instrument)
    const currencies = new Set<string>()
    for (const instrument of instruments) {
      if (!bySymbol.has(instrument.symbol)) continue
      const currency = instrument.quote === 'USDC' ? 'USDC' : instrument.base
      if (currency) currencies.add(currency)
    }
    const result: Record<string, MarketStats> = {}
    for (const currency of [...currencies].slice(0, 6)) {
      let rows: DeribitSummary[] = []
      try {
        const envelope = await this.http.json<{ result?: DeribitSummary[] }>(
          REST +
            '/public/get_book_summary_by_currency?' +
            query({ currency, kind: 'future' }),
          signal,
        )
        rows = envelope.result ?? []
      } catch (error) {
        if (signal.aborted) throw error
        continue
      }
      for (const row of rows) {
        const instrument = row.instrument_name
          ? bySymbol.get(row.instrument_name)
          : undefined
        if (instrument) result[instrument.key] = statsFromSummary(row, instrument)
      }
    }
    return result
  }

  private async chartData(
    params: {
      instrument_name: string
      start_timestamp: number
      end_timestamp: number
      resolution: string
    },
    signal: AbortSignal,
  ): Promise<DeribitChart | undefined> {
    const restUrl =
      REST + '/public/get_tradingview_chart_data?' + query(params)
    // Native apps can call REST directly via scoped native HTTP; web browsers
    // use Deribit's documented JSON-RPC WebSocket because the REST chart
    // endpoint omits Access-Control-Allow-Origin headers.
    if (canNativeFetch(restUrl) || typeof WebSocket === 'undefined') {
      const envelope = await this.http.json<{ result?: DeribitChart }>(
        restUrl,
        signal,
      )
      return envelope.result
    }
    return this.wsRpc.call<DeribitChart>(
      'public/get_tradingview_chart_data',
      params,
      signal,
    )
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const frame = resolution[query_.interval]
    const pageSize = this.capabilities.pageSize
    if (!frame) return { candles: [], hasMore: false, pageSize }
    const step = durationMs(query_.interval)
    const symbol = instrument.apiSymbol ?? instrument.symbol
    const bars: Candle[] = []
    // The endpoint always returns the newest bars inside the requested range
    // (max 5000), so the window itself must be capped instead of relying on a
    // continuation token. This is why a custom loop is used here.
    const perPage = Math.max(1, pageSize - 1)
    let cursor = Math.max(0, query_.start)
    for (let page = 0; page < 8 && cursor <= query_.end; page++) {
      const windowEnd = Math.min(query_.end, cursor + perPage * step)
      const result = await this.chartData(
        {
          instrument_name: symbol,
          start_timestamp: Math.floor(cursor),
          end_timestamp: Math.floor(windowEnd),
          resolution: frame,
        },
        signal,
      )
      if (!result || !Array.isArray(result.ticks) || !result.ticks.length) break
      const ticks = result.ticks
      for (let i = 0; i < ticks.length; i++) {
        const candle = bar(
          ticks[i],
          result.open?.[i],
          result.high?.[i],
          result.low?.[i],
          result.close?.[i],
          result.volume?.[i],
          0,
        )
        if (candle && candle.timestamp >= query_.start && candle.timestamp <= query_.end)
          bars.push(candle)
      }
      const next = Number(ticks[ticks.length - 1]) + step
      if (!Number.isFinite(next) || next <= cursor) break
      cursor = next
    }
    const candles = mergeCandles(bars).filter(
      (row) => row.timestamp >= query_.start && row.timestamp <= query_.end,
    )
    let hasMore = false
    const probeStart = query_.start - step
    if (candles.length && probeStart > 0) {
      try {
        const probe = await this.chartData(
          {
            instrument_name: symbol,
            start_timestamp: Math.floor(probeStart),
            end_timestamp: Math.floor(query_.start - 1),
            resolution: frame,
          },
          signal,
        )
        hasMore = (probe?.ticks ?? []).some((tick) => {
          const time = Number(tick)
          return time >= probeStart && time < query_.start
        })
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
    return { candles, hasMore, pageSize }
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    if (instrument.type !== 'perp') return []
    const symbol = instrument.apiSymbol ?? instrument.symbol
    return olderAnalytics(
      range,
      FUNDING_PAGE,
      async (end, limit) => {
        const start = end - Math.min(FUNDING_PAGE, Math.max(1, limit)) * HOUR
        const envelope = await this.http.json<{ result?: DeribitFunding[] }>(
          REST +
            '/public/get_funding_rate_history?' +
            query({
              instrument_name: symbol,
              start_timestamp: Math.floor(start),
              end_timestamp: Math.floor(end),
            }),
          signal,
        )
        return envelope.result ?? []
      },
      (row) => {
        const time = number(row.timestamp)
        // `interest_8h` is the published 8-hour funding rate.
        const rate = number(row.interest_8h)
        return time !== undefined && rate !== undefined
          ? analyticsPoint(time, rate)
          : undefined
      },
    )
  }

  async trades(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<Trade[]> {
    const symbol = instrument.apiSymbol ?? instrument.symbol
    const count = Math.min(1000, Math.max(1, Math.floor(limit)))
    const envelope = await this.http.json<{ result?: { trades?: DeribitTrade[] } }>(
      REST +
        '/public/get_last_trades_by_instrument?' +
        query({ instrument_name: symbol, count, sorting: 'desc' }),
      signal,
    )
    return (envelope.result?.trades ?? []).flatMap((row) => {
      const price = number(row.price)
      const amount = number(row.amount)
      const time = number(row.timestamp)
      if (price === undefined || amount === undefined || time === undefined || price <= 0)
        return []
      return [
        {
          id: String(row.trade_id ?? row.trade_seq ?? time),
          price,
          size: baseSize(instrument, price, amount),
          side: row.direction === 'sell' ? ('sell' as const) : ('buy' as const),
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
    const envelope = await this.http.json<{ result?: DeribitBook }>(
      REST +
        '/public/get_order_book?' +
        query({
          instrument_name: instrument.apiSymbol ?? instrument.symbol,
          depth: bookDepth(limit),
        }),
      signal,
    )
    const result = envelope.result
    const scaleToBase = inverse(instrument)
    return snapshotBook(
      bookRows(result?.bids, scaleToBase),
      bookRows(result?.asks, scaleToBase),
      number(result?.timestamp) ?? Date.now(),
    )
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new DeribitFeed(handlers)
  }
}

// ---------------------------------------------------------------------------
// WebSocket (JSON-RPC 2.0)
// ---------------------------------------------------------------------------

/**
 * Decodes a Deribit JSON-RPC frame.
 *
 * Subscriptions arrive as
 * `{"jsonrpc":"2.0","method":"subscription","params":{"channel","data"}}`.
 * Responses and the server's `heartbeat`/`test_request` messages are not data
 * and are ignored. Heartbeats are answered by sending an unsolicited
 * `public/test` request on a timer (verified: the server replies with `ok` and
 * the connection stays open).
 */
function decodeDeribit(message: unknown): { key: string; data: unknown }[] | null {
  const frame = message as {
    method?: string
    params?: { channel?: string; data?: unknown }
  }
  if (!frame || frame.method !== 'subscription') return null
  const channel = frame.params?.channel
  if (!channel) return null
  return [{ key: channel, data: frame.params?.data }]
}

class DeribitFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'Deribit',
      url: WS,
      heartbeatMs: 20000,
      staleMs: 45000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('public/subscribe', natives),
      unsubscribePayload: (natives) => this.messages('public/unsubscribe', natives),
      // Keep the JSON-RPC session alive and answer server test requests.
      heartbeat: () => ({
        jsonrpc: '2.0',
        id: nextRequestId(),
        method: 'public/test',
        params: {},
      }),
      decode: decodeDeribit,
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => this.handlers.recovered(),
    })
  }

  private messages(method: 'public/subscribe' | 'public/unsubscribe', natives: string[]) {
    return [
      {
        jsonrpc: '2.0',
        id: nextRequestId(),
        method,
        params: { channels: natives },
      },
    ]
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    const frame = resolution[interval]
    if (!symbol || !frame) return () => {}
    const channel = 'chart.trades.' + symbol + '.' + frame
    return this.socket.subscribe(channel, channel, (data) => {
      for (const row of Array.isArray(data) ? data : [data]) {
        const candle = row as {
          tick?: unknown
          open?: unknown
          high?: unknown
          low?: unknown
          close?: unknown
          volume?: unknown
        }
        const result = bar(
          candle.tick,
          candle.open,
          candle.high,
          candle.low,
          candle.close,
          candle.volume,
          0,
        )
        if (result) cb(result)
      }
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const channel = 'trades.' + symbol + '.100ms'
    return this.socket.subscribe(channel, channel, (data) => {
      const rows = Array.isArray(data) ? (data as DeribitTrade[]) : []
      const trades = rows.flatMap((row) => {
        const price = number(row.price)
        const amount = number(row.amount)
        const time = number(row.timestamp)
        if (
          price === undefined ||
          amount === undefined ||
          time === undefined ||
          price <= 0
        )
          return []
        return [
          {
            id: String(row.trade_id ?? row.trade_seq ?? time),
            price,
            size: baseSize(instrument, price, amount),
            side: row.direction === 'sell' ? ('sell' as const) : ('buy' as const),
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
    // The grouped channel publishes full top-10 snapshots with a change id.
    const channel = 'book.' + symbol + '.none.10.100ms'
    return this.socket.subscribe(channel, channel, (data) => {
      const frame = data as DeribitBook
      const scaleToBase = inverse(instrument)
      cb(
        snapshotBook(
          bookRows(frame.bids, scaleToBase),
          bookRows(frame.asks, scaleToBase),
          number(frame.timestamp) ?? Date.now(),
        ),
      )
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const channel = 'ticker.' + symbol + '.100ms'
    return this.socket.subscribe(channel, channel, (data) => {
      const stats = statsFromTicker(data as DeribitTicker, instrument)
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

/**
 * Lightweight pooled JSON-RPC 2.0 WebSocket client for Deribit public RPC
 * methods (such as `public/get_tradingview_chart_data`) whose REST counterparts
 * omit CORS headers in web browsers. Closes automatically after idle time.
 */
class DeribitWsRpc {
  private socket?: WebSocket
  private openPromise?: Promise<WebSocket>
  private idleTimer?: ReturnType<typeof setTimeout>
  private pending = new Map<
    number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(private url: string, private timeoutMs = 15000) {}

  async call<T>(
    method: string,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<T> {
    if (signal.aborted) throw signal.reason
    const ws = await this.connect(signal)
    if (signal.aborted) throw signal.reason
    const id = nextRequestId()
    return new Promise<T>((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener('abort', onAbort)
        const entry = this.pending.get(id)
        if (entry) {
          clearTimeout(entry.timer)
          this.pending.delete(id)
        }
        this.scheduleIdle()
      }
      const onAbort = () => {
        cleanup()
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        cleanup()
        reject(
          new ExchangeError(
            'Deribit did not respond in time.',
            0,
            0,
            'timeout',
            `WebSocket JSON-RPC timeout for ${method}`,
          ),
        )
      }, this.timeoutMs)
      this.pending.set(id, {
        resolve: (value) => {
          cleanup()
          resolve(value as T)
        },
        reject: (error) => {
          cleanup()
          reject(error)
        },
        timer,
      })
      clearTimeout(this.idleTimer)
      try {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      } catch (error) {
        cleanup()
        reject(
          new ExchangeError(
            'Deribit WebSocket connection interrupted.',
            0,
            0,
            'network',
            String(error),
          ),
        )
      }
    })
  }

  private connect(signal: AbortSignal): Promise<WebSocket> {
    clearTimeout(this.idleTimer)
    if (this.socket?.readyState === 1) return Promise.resolve(this.socket)
    if (this.openPromise) return this.openPromise
    this.openPromise = new Promise<WebSocket>((resolve, reject) => {
      let settled = false
      const ws = new WebSocket(this.url)
      this.socket = ws
      const fail = (error: Error) => {
        if (settled) return
        settled = true
        this.openPromise = undefined
        if (this.socket === ws) this.socket = undefined
        try {
          ws.close()
        } catch {}
        reject(error)
      }
      const timer = setTimeout(
        () =>
          fail(
            new ExchangeError(
              'Deribit did not respond in time.',
              0,
              0,
              'timeout',
              `Timed out opening ${this.url}`,
            ),
          ),
        10000,
      )
      const onAbort = () => {
        clearTimeout(timer)
        fail(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      ws.onopen = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (settled) return
        settled = true
        this.openPromise = undefined
        resolve(ws)
      }
      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return
        let frame: {
          id?: number
          result?: unknown
          error?: { code?: number; message?: string }
        }
        try {
          frame = JSON.parse(event.data)
        } catch {
          return
        }
        if (typeof frame.id !== 'number') return
        const entry = this.pending.get(frame.id)
        if (!entry) return
        if (frame.error) {
          const code = frame.error.code
          const kind = code === 10028 ? 'rate-limit' : 'http'
          entry.reject(
            new ExchangeError(
              code === 10028
                ? 'Deribit is rate limited. Please wait before retrying.'
                : `Deribit rejected the request: ${frame.error.message ?? 'unknown error'}`,
              code === 10028 ? 429 : 400,
              code === 10028 ? Date.now() + 10000 : 0,
              kind,
              `WS JSON-RPC error ${code ?? ''}: ${frame.error.message ?? ''}`,
            ),
          )
        } else {
          entry.resolve(frame.result)
        }
      }
      ws.onerror = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        fail(
          new ExchangeError(
            'Deribit WebSocket could not be reached.',
            0,
            0,
            'network',
            `WebSocket error on ${this.url}`,
          ),
        )
      }
      ws.onclose = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (this.socket === ws) this.socket = undefined
        this.openPromise = undefined
        if (!settled) {
          fail(
            new ExchangeError(
              'Deribit WebSocket closed unexpectedly.',
              0,
              0,
              'network',
              `WebSocket closed before opening ${this.url}`,
            ),
          )
        }
        for (const [id, entry] of [...this.pending]) {
          this.pending.delete(id)
          clearTimeout(entry.timer)
          entry.reject(
            new ExchangeError(
              'Deribit WebSocket connection closed.',
              0,
              0,
              'network',
            ),
          )
        }
      }
    })
    return this.openPromise
  }

  private scheduleIdle() {
    if (this.pending.size) return
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (this.pending.size) return
      const ws = this.socket
      this.socket = undefined
      try {
        ws?.close()
      } catch {}
    }, 25000)
  }
}
