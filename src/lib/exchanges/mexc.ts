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
import { analyticsPoint, type AnalyticsPoint, type AnalyticsWindow } from '../analytics'
import type {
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
 * MEXC spot + perpetual-futures market data.
 *
 * MEXC runs two independent REST hosts: `api.mexc.com` for spot and
 * `contract.mexc.com` for perpetuals. Both were verified live, but neither
 * sends CORS headers to a third-party browser origin:
 *
 *  - `api.mexc.com` answers with `Access-Control-Expose-Headers` but never an
 *    `Access-Control-Allow-Origin` header.
 *  - `contract.mexc.com` echoes an allow origin only for `https://www.mexc.com`
 *    (and sends `Access-Control-Allow-Credentials: true`); an `OPTIONS`
 *    preflight from another origin returns 204 without an allow origin.
 *
 * A browser-only client therefore cannot read MEXC data. The adapter keeps the
 * full REST implementation for the scoped native HTTPS transport and marks
 * itself restricted. `createFeed` connects the contract socket
 * (`sub.ticker`, `sub.kline`, `sub.deal`, `sub.depth.full`), which works from
 * this project's probe IP. MEXC spot streaming is not implemented: its public
 * spot socket requires protobuf channel decoding and refused subscriptions from
 * the probe IP with `Blocked!`, so spot instruments receive REST snapshots and
 * are explicitly reported as snapshot-only markets (`liveMarket`).
 */
const SPOT = 'https://api.mexc.com'
const CONTRACT = 'https://contract.mexc.com'

/** MEXC spot native kline codes. `1h` is spelled `60m`; `1w`/`1M` are upper-case. */
const spotInterval: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '60m',
  '4h': '4h',
  '8h': '8h',
  '1d': '1d',
  '1w': '1W',
  '1M': '1M',
}
export const mexcSpotIntervals: Interval[] = Object.keys(spotInterval) as Interval[]

/** MEXC contract native kline codes. */
const contractInterval: Partial<Record<Interval, string>> = {
  '1m': 'Min1',
  '5m': 'Min5',
  '15m': 'Min15',
  '30m': 'Min30',
  '1h': 'Min60',
  '4h': 'Hour4',
  '8h': 'Hour8',
  '1d': 'Day1',
  '1w': 'Week1',
  '1M': 'Month1',
}
export const mexcContractIntervals: Interval[] = Object.keys(
  contractInterval,
) as Interval[]

/** Spot klines are capped at 500 bars per request regardless of `limit`. */
const SPOT_PAGE = 500
/** Contract klines return at most 2000 bars per request. */
const CONTRACT_PAGE = 2000
/** Entry limits accepted by the two hosts. MEXC silently caps oversized asks. */
const SPOT_TRADES = 1000
const CONTRACT_DEALS = 100
const FUNDING_HISTORY_PAGE = 100

interface SpotSymbol {
  symbol?: string
  status?: string
  baseAsset?: string
  quoteAsset?: string
  baseAssetPrecision?: number
  quoteAssetPrecision?: number
  baseSizePrecision?: string
  isSpotTradingAllowed?: boolean
  permissions?: string[]
  fullName?: string
}

interface SpotTicker {
  symbol?: string
  lastPrice?: string
  bidPrice?: string
  askPrice?: string
  highPrice?: string
  lowPrice?: string
  openPrice?: string
  volume?: string
  quoteVolume?: string
  priceChangePercent?: string
}

interface ContractSymbol {
  symbol?: string
  baseCoin?: string
  quoteCoin?: string
  settleCoin?: string
  contractSize?: number
  priceUnit?: number
  volUnit?: number
  maxLeverage?: number
  futureType?: number
  state?: number
  apiAllowed?: boolean
  preMarket?: boolean
}

interface ContractTicker {
  symbol?: string
  lastPrice?: number
  bid1?: number
  ask1?: number
  high24Price?: number
  low24Price?: number
  volume24?: number
  amount24?: number
  holdVol?: number
  fundingRate?: number
  indexPrice?: number
  fairPrice?: number
  riseFallRate?: number
  timestamp?: number
}

interface ContractFunding {
  symbol?: string
  fundingRate?: number
  collectCycle?: number
  nextSettleTime?: number
}

interface FundingPoint {
  settleTime?: number
  fundingRate?: number
}

/** MEXC spot `status` is a string: only `1` means normal trading. */
const spotTradable = (row: SpotSymbol) =>
  row.status === '1' &&
  row.isSpotTradingAllowed !== false &&
  (!row.permissions || row.permissions.includes('SPOT'))

/** MEXC contract `state` 0 = enabled; `futureType` 1 = perpetual. */
const contractTradable = (row: ContractSymbol) =>
  !!row.symbol &&
  row.apiAllowed !== false &&
  (row.state === undefined || row.state === 0) &&
  (row.futureType === undefined || row.futureType === 1) &&
  !row.preMarket

/** Depth limits MEXC documents for the spot endpoint. */
const spotDepth = (limit: number) => {
  for (const step of [5, 10, 20, 50, 100, 500, 1000, 5000])
    if (limit <= step) return step
  return 5000
}

export class MexcProvider implements ExchangeProvider {
  id = 'mexc' as const
  label = 'MEXC'
  docs = 'https://mexcdevelop.github.io/apidocs/spot_v3_en/'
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
    interestHistory: false,
    // Provider-level value is the smaller native cap; perp pages report 2000.
    pageSize: SPOT_PAGE,
    history:
      'Spot klines: 500 bars per request; contract klines: 2000 bars per request. Both are deep enough for multi-year backfills.',
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'restricted' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'CORS: api.mexc.com (spot) emits no Access-Control-Allow-Origin at all and contract.mexc.com only echoes https://www.mexc.com, so no MEXC REST host is readable from another browser origin; an OPTIONS preflight from a foreign origin returns 204 without an allow origin. The adapter is marked restricted and is served by the scoped native HTTPS transport. Live streaming covers perpetual contracts only: the contract WS (contract.mexc.com/edge) delivers ticker/kline/deal/depth pushes, while MEXC spot has no implemented live channel (its public spot socket requires protobuf decoding and refused subscriptions from the probe IP with "Blocked!"), so spot markets are labelled snapshot-only and refreshed through REST. Native intervals: spot 1m/5m/15m/30m/60m/4h/8h/1d/1W/1M, contract Min1/Min5/Min15/Min30/Min60/Hour4/Hour8/Day1/Week1/Month1. Funding interval varies per contract (1/4/8/24h) and is read from the bulk funding-rate endpoint. Requests are paced by ExchangeHttp (~16/s) because MEXC documents per-IP request limits and sends no Retry-After header.',
  }
  /** Only MEXC perpetual contracts have an implemented live stream. */
  liveMarket(instrument: Instrument) {
    return instrument.type === 'perp'
  }
  private http = new ExchangeHttp('MEXC', 60, 15000)
  private spotCache?: { at: number; rows: Map<string, SpotTicker> }
  private contractCache?: { at: number; rows: Map<string, ContractTicker> }
  private fundingCache?: { at: number; rows: Map<string, ContractFunding> }

  async discover(signal: AbortSignal): Promise<Discovery> {
    const instruments: Instrument[] = []
    const stats: Record<MarketKey, MarketStats> = {}
    const failures: unknown[] = []

    await Promise.all([
      (async () => {
        try {
          const [info, tickers] = await Promise.all([
            this.http.json<{ symbols?: SpotSymbol[] }>(
              SPOT + '/api/v3/exchangeInfo',
              signal,
            ),
            this.spotTickers(signal),
          ])
          for (const row of info?.symbols ?? []) {
            if (!spotTradable(row)) continue
            const instrument = this.spotInstrument(row)
            if (!instrument) continue
            instruments.push(instrument)
            const ticker = row.symbol ? tickers.get(row.symbol) : undefined
            const value = this.spotStatsFrom(ticker)
            if (value) stats[instrument.key] = value
          }
        } catch (error) {
          if (signal.aborted) throw error
          failures.push(error)
        }
      })(),
      (async () => {
        try {
          const [detail, tickers, funding] = await Promise.all([
            this.http.json<{ data?: ContractSymbol[] }>(
              CONTRACT + '/api/v1/contract/detail',
              signal,
            ),
            this.contractTickers(signal),
            this.fundingRates(signal),
          ])
          for (const row of detail?.data ?? []) {
            if (!contractTradable(row)) continue
            const symbol = row.symbol as string
            const instrument = this.contractInstrument(
              row,
              funding.get(symbol)?.collectCycle,
            )
            if (!instrument) continue
            instruments.push(instrument)
            const value = this.contractStatsFrom(
              instrument,
              tickers.get(symbol),
              funding.get(symbol),
            )
            if (value) stats[instrument.key] = value
          }
        } catch (error) {
          if (signal.aborted) throw error
          failures.push(error)
        }
      })(),
    ])

    if (!instruments.length && failures.length)
      throw new Error(
        failures[0] instanceof Error
          ? failures[0].message
          : 'MEXC discovery failed: ' + String(failures[0]),
      )
    return { instruments, stats }
  }

  private spotInstrument(row: SpotSymbol): Instrument | undefined {
    const symbol = row.symbol
    const base = row.baseAsset?.toUpperCase()
    const quote = row.quoteAsset?.toUpperCase()
    if (!symbol || !base || !quote) return undefined
    const quotePrecision = number(row.quoteAssetPrecision)
    const tickSize =
      quotePrecision !== undefined && quotePrecision >= 0
        ? Math.pow(10, -quotePrecision)
        : 0
    const basePrecision = number(row.baseAssetPrecision)
    const rawStep = number(row.baseSizePrecision)
    const stepSize =
      rawStep !== undefined && rawStep > 0
        ? rawStep
        : basePrecision !== undefined
          ? Math.pow(10, -basePrecision)
          : 0
    return {
      key: marketKey('mexc', 'spot', symbol),
      exchange: 'mexc',
      type: 'spot',
      symbol,
      apiSymbol: symbol,
      streamSymbol: symbol,
      base,
      quote,
      display: base + '/' + quote,
      name: marketName(base) + ' / ' + marketName(quote) + ' spot',
      pricePrecision: tickSize > 0 ? decimalsFromStep(tickSize) : -1,
      sizePrecision: stepSize > 0 ? decimalsFromStep(stepSize) : 0,
      tickSize,
      stepSize,
      contractSize: 1,
      timeframes: mexcSpotIntervals,
      assetClass: 'crypto',
      instrumentType: 'Spot pair',
      listingExchange: 'MEXC',
      executionVenue: 'MEXC Spot',
      currency: quote,
      quoteCurrency: quote,
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      volumeSemantics: 'base',
      adjustment: 'unadjusted',
    }
  }

  private contractInstrument(
    row: ContractSymbol,
    fundingIntervalHours: unknown,
  ): Instrument | undefined {
    const symbol = row.symbol
    const base = row.baseCoin?.toUpperCase()
    const quote = row.quoteCoin?.toUpperCase()
    if (!symbol || !base || !quote) return undefined
    const tickSize = number(row.priceUnit) ?? 0
    const stepSize = number(row.volUnit) ?? 1
    const contractSize = number(row.contractSize) ?? 0
    const interval = number(fundingIntervalHours)
    return {
      key: marketKey('mexc', 'perp', symbol),
      exchange: 'mexc',
      type: 'perp',
      symbol,
      apiSymbol: symbol,
      streamSymbol: symbol,
      base,
      quote,
      display: base + '/' + quote + ' PERP',
      name: marketName(base) + ' perpetual',
      pricePrecision: tickSize > 0 ? decimalsFromStep(tickSize) : -1,
      sizePrecision: decimalsFromStep(stepSize),
      tickSize,
      stepSize,
      contractSize,
      contractMultiplier: contractSize,
      maxLeverage: number(row.maxLeverage),
      fundingIntervalHours:
        interval !== undefined && interval > 0 ? interval : undefined,
      timeframes: mexcContractIntervals,
      assetClass: 'crypto',
      instrumentType: 'Perpetual',
      listingExchange: 'MEXC',
      executionVenue: 'MEXC Futures',
      currency: quote,
      quoteCurrency: quote,
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      volumeSemantics: 'contracts',
      adjustment: 'unadjusted',
      derivative: true,
      underlying: base,
    }
  }

  private async spotTickers(signal: AbortSignal) {
    const cached = this.spotCache
    if (cached && Date.now() - cached.at < 6000) return cached.rows
    const rows = await this.http.json<SpotTicker[]>(
      SPOT + '/api/v3/ticker/24hr',
      signal,
    )
    const map = new Map<string, SpotTicker>()
    for (const row of Array.isArray(rows) ? rows : [])
      if (row?.symbol) map.set(row.symbol, row)
    this.spotCache = { at: Date.now(), rows: map }
    return map
  }

  private async contractTickers(signal: AbortSignal) {
    const cached = this.contractCache
    if (cached && Date.now() - cached.at < 6000) return cached.rows
    const envelope = await this.http.json<{ data?: ContractTicker[] }>(
      CONTRACT + '/api/v1/contract/ticker',
      signal,
    )
    const map = new Map<string, ContractTicker>()
    for (const row of envelope?.data ?? [])
      if (row?.symbol) map.set(row.symbol, row)
    this.contractCache = { at: Date.now(), rows: map }
    return map
  }

  private async fundingRates(signal: AbortSignal) {
    const cached = this.fundingCache
    if (cached && Date.now() - cached.at < 60000) return cached.rows
    const envelope = await this.http.json<{ data?: ContractFunding[] }>(
      CONTRACT + '/api/v1/contract/funding_rate',
      signal,
    )
    const map = new Map<string, ContractFunding>()
    for (const row of envelope?.data ?? [])
      if (row?.symbol) map.set(row.symbol, row)
    this.fundingCache = { at: Date.now(), rows: map }
    return map
  }

  private spotStatsFrom(ticker: SpotTicker | undefined): MarketStats | undefined {
    if (!ticker) return undefined
    const stats: MarketStats = { updatedAt: Date.now() }
    stats.price = number(ticker.lastPrice)
    stats.bidPrice = number(ticker.bidPrice)
    stats.askPrice = number(ticker.askPrice)
    stats.high24h = number(ticker.highPrice)
    stats.low24h = number(ticker.lowPrice)
    stats.prevDayPrice = number(ticker.openPrice)
    stats.baseVolume24h = number(ticker.volume)
    stats.quoteVolume24h = number(ticker.quoteVolume)
    if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
      stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
    const change = number(ticker.priceChangePercent)
    if (change !== undefined) stats.changePct = change * 100
    return Object.keys(stats).length > 1 ? stats : undefined
  }

  private contractStatsFrom(
    instrument: Instrument,
    ticker: ContractTicker | undefined,
    funding: ContractFunding | undefined,
  ): MarketStats | undefined {
    if (!ticker) return undefined
    const at = number(ticker.timestamp) ?? Date.now()
    const stats: MarketStats = { updatedAt: at }
    stats.price = number(ticker.lastPrice)
    stats.markPrice = number(ticker.fairPrice)
    stats.indexPrice = number(ticker.indexPrice)
    stats.bidPrice = number(ticker.bid1)
    stats.askPrice = number(ticker.ask1)
    stats.high24h = number(ticker.high24Price)
    stats.low24h = number(ticker.low24Price)
    const change = number(ticker.riseFallRate)
    if (change !== undefined) stats.changePct = change * 100
    const multiplier = instrument.contractSize > 0 ? instrument.contractSize : 1
    // MEXC reports 24h turnover as contracts; quote value is already in quote.
    const volume = number(ticker.volume24)
    if (volume !== undefined) stats.baseVolume24h = volume * multiplier
    stats.quoteVolume24h = number(ticker.amount24)
    const rate = number(ticker.fundingRate)
    if (rate !== undefined) {
      stats.fundingRate = rate
      stats.fundingIntervalHours = number(funding?.collectCycle) ?? instrument.fundingIntervalHours
    }
    const next = number(funding?.nextSettleTime)
    if (next !== undefined) stats.nextFundingAt = next
    const hold = number(ticker.holdVol)
    if (hold !== undefined) {
      const base = hold * multiplier
      stats.openInterestContracts = hold
      stats.openInterest = base
      const reference = stats.markPrice ?? stats.price
      if (reference !== undefined) {
        stats.openInterestValue = base * reference
        stats.openInterestUsd = base * reference
      }
    }
    return Object.keys(stats).length > 1 ? stats : undefined
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<MarketKey, MarketStats>> {
    const result: Record<MarketKey, MarketStats> = {}
    const spot = instruments.filter((instrument) => instrument.type === 'spot')
    const perp = instruments.filter((instrument) => instrument.type === 'perp')
    if (spot.length) {
      try {
        const tickers = await this.spotTickers(signal)
        for (const instrument of spot) {
          const value = this.spotStatsFrom(tickers.get(instrument.symbol))
          if (value) result[instrument.key] = value
        }
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
    if (perp.length) {
      try {
        const [tickers, funding] = await Promise.all([
          this.contractTickers(signal),
          this.fundingRates(signal),
        ])
        for (const instrument of perp) {
          const value = this.contractStatsFrom(
            instrument,
            tickers.get(instrument.symbol),
            funding.get(instrument.symbol),
          )
          if (value) result[instrument.key] = value
        }
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    return query_.instrument.type === 'perp'
      ? this.contractCandles(query_, signal)
      : this.spotCandles(query_, signal)
  }

  private spotCandles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const code = spotInterval[query_.interval]
    if (!code)
      return Promise.resolve({
        candles: [],
        hasMore: false,
        pageSize: SPOT_PAGE,
      })
    const step = durationMs(query_.interval)
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: SPOT_PAGE,
      fetchPage: async (start, end, limit) => {
        // The spot endpoint treats endTime as exclusive and answers with the
        // first `limit` bars from startTime. Push the bound one millisecond past
        // the inclusive caller end (capped to a full page) so the last bar is
        // not dropped at an exact window boundary.
        const endMs = Math.min(end + 1, start + limit * step)
        const rows = await this.http.json<unknown[][]>(
          SPOT +
            '/api/v3/klines?' +
            query({
              symbol: instrument.apiSymbol ?? instrument.symbol,
              interval: code,
              startTime: start,
              endTime: endMs,
              limit,
            }),
          signal,
        )
        if (!Array.isArray(rows)) return []
        return rows
          // [openTime, open, high, low, close, volume, closeTime, quoteVolume]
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

  private contractCandles(
    query_: CandleQuery,
    signal: AbortSignal,
  ): Promise<CandlePage> {
    const instrument = query_.instrument
    const code = contractInterval[query_.interval]
    if (!code)
      return Promise.resolve({
        candles: [],
        hasMore: false,
        pageSize: CONTRACT_PAGE,
      })
    const step = durationMs(query_.interval)
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: CONTRACT_PAGE,
      fetchPage: async (start, end, limit) => {
        const endMs = Math.min(end, start + limit * step - 1)
        const envelope = await this.http.json<{
          data?: {
            time?: number[]
            open?: number[]
            close?: number[]
            high?: number[]
            low?: number[]
            vol?: number[]
          }
        }>(
          CONTRACT +
            '/api/v1/contract/kline/' +
            encodeURIComponent(instrument.apiSymbol ?? instrument.symbol) +
            '?' +
            query({
              interval: code,
              // This endpoint takes seconds even though it answers in ms.
              start: Math.floor(start / 1000),
              end: Math.floor(endMs / 1000),
            }),
          signal,
        )
        const data = envelope?.data
        const times = data?.time ?? []
        const out: Candle[] = []
        for (let index = 0; index < times.length; index++) {
          const candle = bar(
            Number(times[index]) * 1000,
            data?.open?.[index],
            data?.high?.[index],
            data?.low?.[index],
            data?.close?.[index],
            data?.vol?.[index],
            0,
          )
          if (candle) out.push(candle)
        }
        return out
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
    const symbol = instrument.apiSymbol ?? instrument.symbol
    if (instrument.type === 'perp') {
      const envelope = await this.http.json<{
        data?: {
          p?: number
          v?: number
          T?: number
          t?: number
          i?: string
        }[]
      }>(
        CONTRACT +
          '/api/v1/contract/deals/' +
          encodeURIComponent(symbol) +
          '?' +
          query({ limit: Math.min(CONTRACT_DEALS, Math.max(1, limit)) }),
        signal,
      )
      const multiplier = instrument.contractSize > 0 ? instrument.contractSize : 1
      const rows = (envelope?.data ?? []).flatMap((row) => {
        const price = number(row.p)
        const size = number(row.v)
        const time = number(row.t)
        if (price === undefined || size === undefined || time === undefined)
          return []
        return [
          {
            id: String(row.i ?? time),
            price,
            // Contracts -> base units.
            size: size * multiplier,
            side: row.T === 1 ? ('buy' as const) : ('sell' as const),
            time,
          },
        ]
      })
      return rows.sort((a, b) => a.time - b.time).slice(-Math.max(1, limit))
    }
    const rows = await this.http.json<
      {
        id?: string | number | null
        price?: string
        qty?: string
        time?: number
        isBuyerMaker?: boolean
      }[]
    >(
      SPOT +
        '/api/v3/trades?' +
        query({ symbol, limit: Math.min(SPOT_TRADES, Math.max(1, limit)) }),
      signal,
    )
    if (!Array.isArray(rows)) return []
    const out: Trade[] = []
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]
      const price = number(row.price)
      const size = number(row.qty)
      const time = number(row.time)
      if (price === undefined || size === undefined || time === undefined)
        continue
      out.push({
        id: row.id != null ? String(row.id) : time + ':' + index + ':' + price,
        price,
        size,
        // isBuyerMaker=true means the taker was the seller.
        side: row.isBuyerMaker ? 'sell' : 'buy',
        time,
      })
    }
    return out.sort((a, b) => a.time - b.time).slice(-Math.max(1, limit))
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const depth = Math.max(1, limit)
    const symbol = instrument.apiSymbol ?? instrument.symbol
    if (instrument.type === 'perp') {
      const envelope = await this.http.json<{
        data?: { bids?: [number, number, number][]; asks?: [number, number, number][] }
      }>(
        CONTRACT +
          '/api/v1/contract/depth/' +
          encodeURIComponent(symbol) +
          '?' +
          query({ limit: Math.min(5000, depth) }),
        signal,
      )
      const rows = envelope?.data
      const multiplier = instrument.contractSize > 0 ? instrument.contractSize : 1
      const book = snapshotBook(
        rows?.bids?.map(
          ([price, size]) => [String(price), String(size)] as [string, string],
        ),
        rows?.asks?.map(
          ([price, size]) => [String(price), String(size)] as [string, string],
        ),
        Date.now(),
        multiplier,
      )
      return {
        bids: book.bids.slice(0, depth),
        asks: book.asks.slice(0, depth),
        time: book.time,
      }
    }
    const rows = await this.http.json<{
      bids?: [string, string][]
      asks?: [string, string][]
      timestamp?: number
    }>(
      SPOT +
        '/api/v3/depth?' +
        query({ symbol, limit: spotDepth(depth) }),
      signal,
    )
    const book = snapshotBook(rows?.bids, rows?.asks, number(rows?.timestamp) ?? Date.now())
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
    const points = new Map<number, AnalyticsPoint>()
    for (let page = 1; page <= 8; page++) {
      const envelope = await this.http.json<{
        data?: { resultList?: FundingPoint[] }
      }>(
        CONTRACT +
          '/api/v1/contract/funding_rate/history?' +
          query({
            symbol: instrument.apiSymbol ?? instrument.symbol,
            page_num: page,
            page_size: FUNDING_HISTORY_PAGE,
          }),
        signal,
      )
      const rows = envelope?.data?.resultList ?? []
      if (!rows.length) break
      let oldest = Number.POSITIVE_INFINITY
      for (const row of rows) {
        const time = number(row.settleTime)
        const value = number(row.fundingRate)
        if (time === undefined || value === undefined) continue
        oldest = Math.min(oldest, time)
        if (time < range.start || time > range.end) continue
        const point = analyticsPoint(time, value)
        if (point) points.set(point.timestamp, point)
      }
      if (!Number.isFinite(oldest) || oldest < range.start) break
    }
    return [...points.values()].sort((a, b) => a.timestamp - b.timestamp)
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new MexcContractFeed(handlers)
  }
}

const CONTRACT_WS = 'wss://contract.mexc.com/edge'

/**
 * Live WebSocket feed for MEXC perpetual contracts (`wss://contract.mexc.com/edge`).
 * Spot subscriptions remain safe no-ops because MEXC spot WS market channels
 * require protobuf binary decoding. Spot markets are therefore reported as
 * snapshot-only (see `liveMarket`); their statistics still refresh through the
 * session's REST polling.
 */
class MexcContractFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'MEXC',
      url: CONTRACT_WS,
      heartbeatMs: 15000,
      staleMs: 45000,
      batchSize: 20,
      subscribePayload: (natives) => this.messages('sub', natives),
      unsubscribePayload: (natives) => this.messages('unsub', natives),
      heartbeat: () => ({ method: 'ping' }),
      decode: (message) => this.decode(message),
      onState: (state) => {
        this.state = state
        this.handlers.state(state)
      },
      onRecovered: () => this.handlers.recovered(),
    })
  }

  private messages(prefix: 'sub' | 'unsub', natives: string[]) {
    return natives.flatMap((native) => {
      const [kind, symbol, extra] = native.split('|')
      if (!kind || !symbol) return []
      if (kind === 'kline' && extra)
        return [{ method: `${prefix}.kline`, param: { symbol, interval: extra } }]
      if (kind === 'depth.full')
        return [{ method: `${prefix}.depth.full`, param: { symbol, limit: 20 } }]
      return [{ method: `${prefix}.${kind}`, param: { symbol } }]
    })
  }

  private decode(message: unknown): { key: string; data: unknown }[] | null {
    const frame = message as {
      channel?: string
      symbol?: string
      data?: Record<string, unknown> | unknown[]
    }
    if (!frame?.channel || !frame.symbol || !frame.data) return null
    switch (frame.channel) {
      case 'push.ticker':
        return [{ key: `ticker|${frame.symbol}`, data: frame.data }]
      case 'push.deal':
        return [{ key: `deal|${frame.symbol}`, data: frame.data }]
      case 'push.depth.full':
        return [{ key: `depth.full|${frame.symbol}`, data: frame.data }]
      case 'push.kline': {
        const interval =
          !Array.isArray(frame.data) && typeof frame.data.interval === 'string'
            ? frame.data.interval
            : ''
        return interval
          ? [{ key: `kline|${frame.symbol}|${interval}`, data: frame.data }]
          : null
      }
      default:
        return null
    }
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    if (instrument.type !== 'perp') return () => {}
    const symbol = instrument.streamSymbol ?? instrument.symbol
    const code = contractInterval[interval]
    if (!symbol || !code) return () => {}
    const native = `kline|${symbol}|${code}`
    return this.socket.subscribe(native, native, (raw) => {
      const row = raw as {
        t?: unknown
        o?: unknown
        h?: unknown
        l?: unknown
        c?: unknown
        q?: unknown
      }
      const sec = number(row.t)
      const candle =
        sec !== undefined
          ? bar(sec * 1000, row.o, row.h, row.l, row.c, row.q, 0)
          : null
      if (candle) cb(candle)
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    if (instrument.type !== 'perp') return () => {}
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const multiplier = instrument.contractSize > 0 ? instrument.contractSize : 1
    const native = `deal|${symbol}`
    return this.socket.subscribe(native, native, (raw) => {
      const rows = Array.isArray(raw) ? raw : [raw]
      const trades: Trade[] = []
      for (const item of rows) {
        const row = item as {
          p?: unknown
          v?: unknown
          T?: unknown
          t?: unknown
          i?: unknown
        }
        const price = number(row.p)
        const size = number(row.v)
        const time = number(row.t)
        if (price === undefined || size === undefined || time === undefined)
          continue
        trades.push({
          id: String(row.i ?? time + ':' + price),
          price,
          size: size * multiplier,
          side: row.T === 1 ? 'buy' : 'sell',
          time,
        })
      }
      if (trades.length) cb(trades)
    })
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    if (instrument.type !== 'perp') return () => {}
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const multiplier = instrument.contractSize > 0 ? instrument.contractSize : 1
    const native = `depth.full|${symbol}`
    return this.socket.subscribe(native, native, (raw) => {
      const row = raw as {
        bids?: [number, number, number][]
        asks?: [number, number, number][]
        timestamp?: number
      }
      cb(
        snapshotBook(
          row.bids?.map(([p, s]) => [String(p), String(s)] as [string, string]),
          row.asks?.map(([p, s]) => [String(p), String(s)] as [string, string]),
          number(row.timestamp) ?? Date.now(),
          multiplier,
        ),
      )
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    if (instrument.type !== 'perp') return () => {}
    const symbol = instrument.streamSymbol ?? instrument.symbol
    if (!symbol) return () => {}
    const multiplier = instrument.contractSize > 0 ? instrument.contractSize : 1
    const native = `ticker|${symbol}`
    return this.socket.subscribe(native, native, (raw) => {
      const row = raw as ContractTicker & { lower24Price?: number }
      const stats: MarketStats = { updatedAt: number(row.timestamp) ?? Date.now() }
      stats.price = number(row.lastPrice)
      stats.markPrice = number(row.fairPrice)
      stats.indexPrice = number(row.indexPrice)
      stats.bidPrice = number(row.bid1)
      stats.askPrice = number(row.ask1)
      stats.high24h = number(row.high24Price)
      stats.low24h = number(row.low24Price ?? row.lower24Price)
      const change = number(row.riseFallRate)
      if (change !== undefined) stats.changePct = change * 100
      const vol = number(row.volume24)
      if (vol !== undefined) stats.baseVolume24h = vol * multiplier
      stats.quoteVolume24h = number(row.amount24)
      stats.fundingRate = number(row.fundingRate)
      const hold = number(row.holdVol)
      if (hold !== undefined) {
        const base = hold * multiplier
        stats.openInterestContracts = hold
        stats.openInterest = base
        const ref = stats.markPrice ?? stats.price
        if (ref !== undefined) {
          stats.openInterestValue = base * ref
          stats.openInterestUsd = base * ref
        }
      }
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
