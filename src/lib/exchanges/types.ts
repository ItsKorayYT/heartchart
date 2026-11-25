import type { Candle, Interval } from '../market'
import type { SyntheticDefinition } from '../synthetics'
import type { AnalyticsPoint, AnalyticsWindow } from '../analytics'

export type ExchangeId = 'hyperliquid' | 'binance' | 'bybit' | 'okx'
export const exchangeIds: ExchangeId[] = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
]
export type MarketType = 'spot' | 'perp'
export type MarketKey = string
export type FeedState =
  | 'Idle'
  | 'Connecting'
  | 'Connected'
  | 'Reconnecting'
  | 'Offline'
  | 'Disabled'

/** A tradable instrument discovered from an exchange. */
export interface Instrument {
  /** Stable identity: `exchange:type:nativeSymbol`. */
  key: MarketKey
  exchange: ExchangeId
  type: MarketType
  /** Native symbol used by REST and WebSocket APIs. */
  symbol: string
  /** Native symbol when the stream/API identifier differs from the display symbol. */
  apiSymbol?: string
  base: string
  quote: string
  /** Human-readable `BASE/QUOTE`. */
  display: string
  name?: string
  /** Price decimals, or -1 when the exchange derives precision from price magnitude. */
  pricePrecision: number
  /** Quantity decimals in base units. */
  sizePrecision: number
  tickSize: number
  /** Quantity increment in base units. */
  stepSize: number
  /** Base units per contract. 1 when quantities are already base units. */
  contractSize: number
  maxLeverage?: number
  fundingIntervalHours?: number
  timeframes: Interval[]
  minNotional?: number
  synthetic?: SyntheticDefinition
}

export interface MarketStats {
  price?: number
  markPrice?: number
  midPrice?: number
  bidPrice?: number
  askPrice?: number
  high24h?: number
  low24h?: number
  prevDayPrice?: number
  changePct?: number
  baseVolume24h?: number
  quoteVolume24h?: number
  /** Base-asset open interest. */
  openInterest?: number
  /** Notional open interest in quote currency. */
  openInterestValue?: number
  openInterestContracts?: number
  openInterestUsd?: number
  fundingRate?: number
  fundingIntervalHours?: number
  nextFundingAt?: number
  oraclePrice?: number
  indexPrice?: number
  updatedAt: number
}

export interface Trade {
  id: string
  price: number
  /** Size in base units. */
  size: number
  side: 'buy' | 'sell'
  time: number
}

export interface BookLevel {
  price: number
  size: number
  orders?: number
}

export interface OrderBook {
  bids: BookLevel[]
  asks: BookLevel[]
  time: number
}

export interface CandleQuery {
  instrument: Instrument
  interval: Interval
  start: number
  end: number
  /** Maximum bars wanted by the caller. */
  limit: number
}

export interface CandlePage {
  candles: Candle[]
  /** True when bars older than `start` are available. */
  hasMore: boolean
  /** Page capacity enforced by the provider, for diagnostics. */
  pageSize: number
}

export interface Capabilities {
  discovery: boolean
  candles: boolean
  liveCandles: boolean
  stats: boolean
  liveStats: boolean
  trades: boolean
  liveTrades: boolean
  book: boolean
  liveBook: boolean
  funding: boolean
  openInterest: boolean
  /** Native max rows per historical request. */
  pageSize: number
  history: string
  orderBook: 'snapshot' | 'sequenced'
}

export interface Discovery {
  instruments: Instrument[]
  stats: Record<MarketKey, MarketStats>
}

export interface ExchangeProvider {
  id: ExchangeId
  label: string
  docs: string
  capabilities: Capabilities
  discover(signal: AbortSignal): Promise<Discovery>
  /** Refresh market statistics for the given instruments. */
  stats(instruments: Instrument[], signal: AbortSignal): Promise<Record<MarketKey, MarketStats>>
  candles(query: CandleQuery, signal: AbortSignal): Promise<CandlePage>
  fundingHistory?(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal): Promise<AnalyticsPoint[]>
  interestHistory?(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal): Promise<AnalyticsPoint[]>
  trades(instrument: Instrument, limit: number, signal: AbortSignal): Promise<Trade[]>
  book(instrument: Instrument, limit: number, signal: AbortSignal): Promise<OrderBook>
  createFeed(handlers: FeedHandlers): ExchangeFeed
}

export interface FeedHandlers {
  state: (state: FeedState) => void
  /** A socket reconnected and data must be reloaded. */
  recovered: () => void
}

export interface ExchangeFeed {
  state: FeedState
  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ): () => void
  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void): () => void
  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void): () => void
  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void): () => void
  reconnect(): void
  close(): void
}

export const supportsFunding = (instrument: Instrument, provider: ExchangeProvider) =>
  instrument.type === 'perp' && provider.capabilities.funding
export const supportsOpenInterest = (instrument: Instrument, provider: ExchangeProvider) =>
  instrument.type === 'perp' && provider.capabilities.openInterest
