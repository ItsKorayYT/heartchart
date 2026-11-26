import {
  assetClasses,
  exchangeIds,
  marketTypes,
  type AssetClass,
  type DataLatency,
  type ExchangeId,
  type MarketKey,
  type MarketType,
} from './types'

export interface ProviderMeta {
  label: string
  short: string
  docs: string
  color: string
  /** `exchange` = a single venue, `aggregator` = many venues behind one API. */
  kind: 'exchange' | 'aggregator' | 'reference'
  /** Data freshness usually served by the provider. */
  latency: DataLatency
  /** Crypto, equities, ... — used for badges and search filters. */
  assetClasses: AssetClass[]
}

/**
 * Provider catalogue. `label`, `short`, `docs` and `color` keep the original
 * shape used by the terminal UI; the additional fields drive the market-data
 * settings panel and search filters.
 */
export const exchangeMeta: Record<ExchangeId, ProviderMeta> = {
  ecb: {
    label: 'European Central Bank', short: 'ECB', docs: 'https://data.ecb.europa.eu/help/api/data',
    color: '#93baff', kind: 'reference', latency: 'eod', assetClasses: ['forex'],
  },
  hyperliquid: {
    label: 'Hyperliquid',
    short: 'HL',
    docs: '',
    color: '#8fe2d3',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  binance: {
    label: 'Binance',
    short: 'BN',
    docs: '',
    color: '#f3ba2f',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  bybit: {
    label: 'Bybit',
    short: 'BB',
    docs: '',
    color: '#f7a600',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  okx: {
    label: 'OKX',
    short: 'OK',
    docs: '',
    color: '#b7b7c7',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  coinbase: {
    label: 'Coinbase',
    short: 'CB',
    docs: '',
    color: '#0052ff',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  kraken: {
    label: 'Kraken',
    short: 'KR',
    docs: '',
    color: '#5741d9',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  'kraken-futures': {
    label: 'Kraken Derivatives',
    short: 'KF',
    docs: '',
    color: '#7b68ee',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  bitget: {
    label: 'Bitget',
    short: 'BG',
    docs: '',
    color: '#00f0ff',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  gate: {
    label: 'Gate',
    short: 'GT',
    docs: '',
    color: '#2354e6',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  mexc: {
    label: 'MEXC',
    short: 'MX',
    docs: '',
    color: '#00b897',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  kucoin: {
    label: 'KuCoin',
    short: 'KC',
    docs: '',
    color: '#24ae8f',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  'kucoin-futures': {
    label: 'KuCoin Futures',
    short: 'KCF',
    docs: '',
    color: '#1f8f77',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  deribit: {
    label: 'Deribit',
    short: 'DB',
    docs: '',
    color: '#00b0f0',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  cryptocom: {
    label: 'Crypto.com',
    short: 'CDC',
    docs: '',
    color: '#1199fa',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  bitfinex: {
    label: 'Bitfinex',
    short: 'BFX',
    docs: '',
    color: '#16b157',
    kind: 'exchange',
    latency: 'unknown',
    assetClasses: ['crypto'],
  },
  twelvedata: {
    label: 'Twelve Data',
    short: 'TD',
    docs: '',
    color: '#7c5cff',
    kind: 'aggregator',
    latency: 'unknown',
    assetClasses: ['equity', 'etf', 'forex', 'commodity', 'index', 'crypto'],
  },
  eodhd: {
    label: 'EODHD',
    short: 'EOD',
    docs: '',
    color: '#f2a33a',
    kind: 'aggregator',
    latency: 'unknown',
    assetClasses: ['equity', 'etf', 'forex', 'commodity', 'index'],
  },
}

const validExchange = new Set<string>(exchangeIds)
const validType = new Set<string>(marketTypes)
const keyPattern = /^([a-z][a-z0-9-]*):([a-z]+):(.+)$/

export interface ParsedMarket {
  exchange: ExchangeId
  type: MarketType
  symbol: string
}

export function marketKey(
  exchange: ExchangeId,
  type: MarketType,
  symbol: string,
): MarketKey {
  return exchange + ':' + type + ':' + symbol
}

export function parseMarketKey(value: unknown): ParsedMarket | null {
  if (typeof value !== 'string') return null
  const match = keyPattern.exec(value)
  if (!match || !validExchange.has(match[1]) || !validType.has(match[2]))
    return null
  return {
    exchange: match[1] as ExchangeId,
    type: match[2] as MarketType,
    symbol: match[3],
  }
}

export const isSyntheticKey = (value: unknown): value is `synthetic:${string}` =>
  typeof value === 'string' &&
  /^synthetic:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  )

export const isMarketKey = (value: unknown): value is MarketKey =>
  isSyntheticKey(value) || parseMarketKey(value) !== null

/** Builds the market identity for a Hyperliquid perpetual. */
export const hyperliquidPerpKey = (symbol: string): MarketKey =>
  marketKey('hyperliquid', 'perp', symbol)

/**
 * Accepts a current identity or a legacy bare Hyperliquid symbol.
 * Returns null for malformed input.
 */
export function migrateMarketKey(
  value: unknown,
  fallbackExchange: ExchangeId = 'hyperliquid',
): MarketKey | null {
  if (isSyntheticKey(value)) return value
  const parsed = parseMarketKey(value)
  if (parsed) return marketKey(parsed.exchange, parsed.type, parsed.symbol)
  if (typeof value !== 'string') return null
  const symbol = value.trim()
  if (!symbol || keyPattern.test(symbol)) return null
  return marketKey(fallbackExchange, 'perp', symbol)
}

export function marketSymbol(key: MarketKey): string {
  return parseMarketKey(key)?.symbol ?? key
}

export function marketExchange(key: MarketKey): ExchangeId | undefined {
  return parseMarketKey(key)?.exchange
}

export function marketType(key: MarketKey): MarketType | undefined {
  return parseMarketKey(key)?.type
}

/** Converts a stored drawing key to the current market identity. */
export function migrateDrawingKey(key: string): string {
  const match = /^(drawings\.|pane\..+\.drawings\.)(.+)$/.exec(key)
  if (!match) return key
  const suffix = match[2]
  return match[1] + (isMarketKey(suffix) ? suffix : hyperliquidPerpKey(suffix))
}

export function exchangeLabel(exchange: ExchangeId | undefined): string {
  return exchange ? exchangeMeta[exchange].label : 'Exchange'
}

const typeLabels: Record<MarketType, string> = {
  spot: 'spot',
  perp: 'perpetual',
  futures: 'futures',
  stock: 'stock',
  etf: 'ETF',
  index: 'index',
  forex: 'forex',
  commodity: 'spot commodity',
}

export function marketTypeLabel(type: MarketType | undefined): string {
  return type ? typeLabels[type] : 'market'
}

export const assetClassLabels: Record<AssetClass, string> = {
  crypto: 'Crypto',
  equity: 'Stocks',
  etf: 'ETFs',
  forex: 'Forex',
  commodity: 'Commodities',
  index: 'Indices',
  futures: 'Futures',
}

export const assetClassOrder: AssetClass[] = [...assetClasses]

export function assetClassLabel(assetClass: AssetClass | undefined): string {
  return assetClass ? assetClassLabels[assetClass] : 'Market'
}

export function marketLabel(key: MarketKey): string {
  if (isSyntheticKey(key)) return 'Synthetic instrument'
  const parsed = parseMarketKey(key)
  if (!parsed) return key
  return (
    parsed.symbol +
    ' · ' +
    exchangeMeta[parsed.exchange].label +
    ' ' +
    (parsed.exchange === 'ecb' ? 'reference rate' : typeLabels[parsed.type])
  )
}

/** Converts `BTC/USDT` or `BTC-USDT-SWAP` to a compact display pair. */
export function pairLabel(symbol: string, base?: string, quote?: string) {
  if (base && quote) return base + '/' + quote
  return symbol
}

/** True for providers whose instruments are crypto market data. */
export const cryptoProviders = new Set<ExchangeId>(
  exchangeIds.filter((id) => exchangeMeta[id].kind === 'exchange'),
)

export const defaultLatency: Record<ExchangeId, DataLatency> = Object.fromEntries(
  exchangeIds.map((id) => [id, exchangeMeta[id].latency]),
) as Record<ExchangeId, DataLatency>
