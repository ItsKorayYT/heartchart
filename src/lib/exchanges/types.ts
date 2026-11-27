import type { Candle, Interval } from '../market'
import type { SyntheticDefinition } from '../synthetics'
import type { AnalyticsPoint, AnalyticsWindow } from '../analytics'

/**
 * A market-data provider identity.
 *
 * The original release used one id per crypto exchange (`hyperliquid`,
 * `binance`, `bybit`, `okx`). The global-markets expansion keeps that idea but
 * widens it: some ids are single exchanges, others (Twelve Data, EODHD) are
 * aggregators that expose many listing venues through one adapter. Every
 * instrument therefore also carries `listingExchange` / `mic` metadata that is
 * independent from the provider id.
 *
 * IMPORTANT: existing crypto ids and their market keys are frozen for
 * persistence compatibility. Never rename or remove an id.
 */
export type ExchangeId =
  | 'hyperliquid'
  | 'binance'
  | 'bybit'
  | 'okx'
  // Global crypto expansion (keyless public market data).
  | 'coinbase'
  | 'kraken'
  | 'kraken-futures'
  | 'bitget'
  | 'gate'
  | 'mexc'
  | 'kucoin'
  | 'kucoin-futures'
  | 'deribit'
  | 'cryptocom'
  | 'bitfinex'
  // Traditional market data aggregators (browser key or server proxy needed).
  | 'twelvedata'
  | 'eodhd'

export const exchangeIds: ExchangeId[] = [
  'hyperliquid',
  'binance',
  'bybit',
  'okx',
  'coinbase',
  'kraken',
  'kraken-futures',
  'bitget',
  'gate',
  'mexc',
  'kucoin',
  'kucoin-futures',
  'deribit',
  'cryptocom',
  'bitfinex',
  'twelvedata',
  'eodhd',
]

/**
 * Instrument contract type. The first two values are the original crypto
 * identities and remain byte-for-byte compatible in market keys.
 */
export type MarketType =
  | 'spot'
  | 'perp'
  | 'futures'
  | 'stock'
  | 'etf'
  | 'index'
  | 'forex'
  | 'commodity'

export const marketTypes: MarketType[] = [
  'spot',
  'perp',
  'futures',
  'stock',
  'etf',
  'index',
  'forex',
  'commodity',
]

export type AssetClass =
  | 'crypto'
  | 'equity'
  | 'etf'
  | 'forex'
  | 'commodity'
  | 'index'
  | 'futures'

export const assetClasses: AssetClass[] = [
  'crypto',
  'equity',
  'etf',
  'forex',
  'commodity',
  'index',
  'futures',
]

/** How fresh a provider feed is. Never label delayed data as real time. */
export type DataLatency = 'realtime' | 'delayed' | 'eod' | 'historical' | 'unknown'

/** What a candle's `volume` column actually counts. */
export type VolumeSemantics =
  | 'base'
  | 'quote'
  | 'contracts'
  | 'tick'
  | 'none'
  | 'unknown'

/** Whether historical prices include corporate-action adjustment. */
export type AdjustmentMode = 'adjusted' | 'unadjusted' | 'unknown'

/** Coarse market open/closed state, including session phases. */
export type MarketPhase =
  | 'open'
  | 'closed'
  | 'premarket'
  | 'afterhours'
  | 'break'
  | 'unknown'

export type MarketKey = string
export type FeedState =
  | 'Idle'
  | 'Connecting'
  | 'Connected'
  | 'Reconnecting'
  | 'Offline'
  | 'Disabled'

/**
 * Per-instrument feature overrides. Providers normally describe capabilities
 * once per provider; this lets an individual instrument opt out (for example a
 * cash index with no volume) without weakening the provider-level contract.
 */
export interface InstrumentFeatures {
  candles?: boolean
  liveCandles?: boolean
  stats?: boolean
  liveStats?: boolean
  trades?: boolean
  book?: boolean
  funding?: boolean
  openInterest?: boolean
  /** True when `volume` carries a meaningful quantity. */
  volume?: boolean
}

/** A tradable or quotable instrument discovered from a provider. */
export interface Instrument {
  /** Stable identity: `provider:type:nativeSymbol`. */
  key: MarketKey
  exchange: ExchangeId
  type: MarketType
  /** Native symbol used by REST and WebSocket APIs. */
  symbol: string
  /** Native symbol when the stream/API identifier differs from the display symbol. */
  apiSymbol?: string
  /** Symbol/identifier used by the provider's WebSocket API, when different. */
  streamSymbol?: string
  base: string
  quote: string
  /** Human-readable `BASE/QUOTE` or instrument label. */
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

  // ---- Global market metadata (all optional, additive) -------------------
  /** Asset class. Absent means `crypto` for backward-compatible records. */
  assetClass?: AssetClass
  /** Human label for the instrument type when `type` alone is not enough. */
  instrumentType?: string
  /** Listing venue for this instrument (may differ from the provider). */
  listingExchange?: string
  /** Execution venue when it differs from the listing venue. */
  executionVenue?: string
  /** ISO 10383 Market Identifier Code of the listing venue. */
  mic?: string
  /** ISO 3166-1 alpha-2 country of the listing venue. */
  country?: string
  /** Trading currency of the instrument (price currency). */
  currency?: string
  /** Settlement/quote currency when it differs from the trading currency. */
  quoteCurrency?: string
  /** IANA time zone of the listing venue, e.g. `America/New_York`. */
  timezone?: string
  /** Registry id of the trading calendar that governs this instrument. */
  sessionId?: string
  /** Freshness of the data this provider serves for this instrument. */
  latency?: DataLatency
  /** What the candle volume column counts. */
  volumeSemantics?: VolumeSemantics
  /** Corporate-action adjustment state of historical prices. */
  adjustment?: AdjustmentMode
  /** ISIN when the provider exposes it. */
  isin?: string
  /** Contract multiplier for futures (underlying units per contract). */
  contractMultiplier?: number
  /** Expiry as Unix ms for futures/expiring perps (0/absent = perpetual). */
  expiration?: number
  /** Human contract month label, e.g. `2026-03`. */
  contractMonth?: string
  /** Settlement price when the provider reports one. */
  settlementPrice?: number
  /** True for a continuous/synthetic futures series rather than one contract. */
  continuous?: boolean
  /** Documented rollover/adjustment note for a continuous series. */
  rollNote?: string
  /** Underlying asset or reference for derivatives (e.g. `TSLA`, `XAU`). */
  underlying?: string
  /** Underlying asset class for linked derivatives (HIP-3 etc.). */
  linkedAssetClass?: AssetClass
  /** True when the instrument is a derivative, not the underlying itself. */
  derivative?: boolean
  /** Provider page or documentation URL for this instrument. */
  docs?: string
  /** Per-instrument capability overrides. */
  features?: InstrumentFeatures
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
  /** Provider-reported market phase, when available. */
  phase?: MarketPhase
  /** Exchange-local timestamp of the statistics. */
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

/** Credential handling mode for a provider. */
export type CredentialMode =
  /** No credentials of any kind are needed. */
  | 'none'
  /** Works without a key; an optional key raises limits/coverage. */
  | 'optional-key'
  /** A user-supplied key is required for the browser adapter. */
  | 'required-key'
  /** Needs a confidential server-side credential; never expose it client-side. */
  | 'server-side'

/** A provider setting the user may supply locally. Never ship secrets. */
export interface CredentialField {
  key: string
  label: string
  placeholder?: string
  required?: boolean
  /** Hint shown under the field. */
  help?: string
  /** Official page where the user obtains the credential. */
  docs?: string
  /** True when the value must be treated as sensitive (still stored locally). */
  secret?: boolean
}

export interface ProviderCredentials {
  [key: string]: string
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

  // ---- Global market metadata (all optional, additive) -------------------
  /** Historical funding-rate points are available. */
  fundingHistory?: boolean
  /** Historical open-interest points are available. */
  interestHistory?: boolean
  /** Asset classes this provider actually serves right now. */
  assetClasses?: AssetClass[]
  /** Human names of listing venues this provider verifiably covers. */
  exchangeCoverage?: string[]
  /** ISO countries touched by `exchangeCoverage`. */
  countries?: string[]
  /** Freshness label for the provider's market data. */
  latency?: DataLatency
  /** How the browser obtains data from this provider. */
  browserAccess?: 'direct' | 'restricted'
  /** Credential requirement description. */
  credentials?: CredentialMode
  /** Fields the user can configure locally (shown in Market data settings). */
  credentialFields?: CredentialField[]
  /** True when data is delayed and the UI must say so. */
  delayed?: boolean
  /** Known provider limitation or licensing note for the settings panel. */
  notes?: string
  /** Provider-side search is supported. */
  search?: boolean
}

export interface Discovery {
  instruments: Instrument[]
  stats: Record<MarketKey, MarketStats>
}

export interface ProviderSearchResult {
  instruments: Instrument[]
  /** True when more results exist beyond the requested page. */
  hasMore: boolean
}

export interface ExchangeProvider {
  id: ExchangeId
  label: string
  docs: string
  capabilities: Capabilities
  discover(signal: AbortSignal): Promise<Discovery>
  /** Loads optional extra instruments after the initial discovery (HIP-3). */
  discoverMore?(signal: AbortSignal): Promise<Discovery>
  /** Refresh market statistics for the given instruments. */
  stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<MarketKey, MarketStats>>
  candles(query: CandleQuery, signal: AbortSignal): Promise<CandlePage>
  fundingHistory?(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]>
  interestHistory?(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]>
  trades(instrument: Instrument, limit: number, signal: AbortSignal): Promise<Trade[]>
  book(instrument: Instrument, limit: number, signal: AbortSignal): Promise<OrderBook>
  createFeed(handlers: FeedHandlers): ExchangeFeed
  /** Applies user-supplied provider credentials at runtime. */
  configure?(credentials: ProviderCredentials): void
  /** Provider-side symbol search for large catalogs. */
  search?(
    query: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<ProviderSearchResult>
  /**
   * True when this concrete market receives live updates. Providers default to
   * their live-channel capabilities; a provider whose live coverage differs by
   * market type (for example spot snapshots but live perpetuals) overrides it so
   * the terminal never labels a static chart as a live feed.
   */
  liveMarket?(instrument: Instrument): boolean
  /**
   * Reconstructs an instrument from a market key. Needed for aggregators whose
   * global catalogue is too large to download: a saved workspace or a search
   * hit may reference an instrument that was never part of `discover()`.
   */
  resolve?(key: MarketKey, signal: AbortSignal): Promise<Instrument | undefined>
  /** Local (cached) filter helper used when the provider search is absent. */
  supports?(instrument: Instrument, feature: keyof InstrumentFeatures): boolean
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

/** Asset class inferred for a legacy instrument record. */
export function assetClassOf(instrument: Instrument): AssetClass {
  if (instrument.assetClass) return instrument.assetClass
  if (instrument.type === 'stock') return 'equity'
  if (instrument.type === 'etf') return 'etf'
  if (instrument.type === 'forex') return 'forex'
  if (instrument.type === 'index') return 'index'
  if (instrument.type === 'futures') return 'futures'
  if (instrument.type === 'commodity') return 'commodity'
  return 'crypto'
}

/** Default instrument type implied by a provider's legacy market key. */
export function defaultAssetClassFor(type: MarketType): AssetClass {
  switch (type) {
    case 'stock':
      return 'equity'
    case 'etf':
      return 'etf'
    case 'forex':
      return 'forex'
    case 'index':
      return 'index'
    case 'futures':
      return 'futures'
    case 'commodity':
      return 'commodity'
    default:
      return 'crypto'
  }
}

export const supportsFunding = (
  instrument: Instrument,
  provider: ExchangeProvider,
) =>
  instrument.type === 'perp' &&
  provider.capabilities.funding &&
  instrument.features?.funding !== false

export const supportsOpenInterest = (
  instrument: Instrument,
  provider: ExchangeProvider,
) =>
  instrument.type === 'perp' &&
  provider.capabilities.openInterest &&
  instrument.features?.openInterest !== false

/**
 * True when `Candle.volume` carries a meaningful quantity for the instrument.
 * Cash indices, FX references and some commodity references do not report
 * volume, so volume-derived indicators must stay unavailable rather than render
 * a provider's zero fill as a real reading.
 */
export const supportsVolume = (instrument: Instrument) =>
  instrument.features?.volume !== false && instrument.volumeSemantics !== 'none'

/** True when the provider can stream at least one live channel. */
export const hasLiveChannels = (capabilities: Capabilities) =>
  capabilities.liveCandles ||
  capabilities.liveStats ||
  capabilities.liveTrades ||
  capabilities.liveBook
