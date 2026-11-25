import { exchangeIds, type ExchangeId, type MarketKey, type MarketType } from './types'

export const exchangeMeta: Record<
  ExchangeId,
  { label: string; short: string; docs: string; color: string }
> = {
  hyperliquid: {
    label: 'Hyperliquid',
    short: 'HL',
    docs: 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api',
    color: '#8fe2d3',
  },
  binance: {
    label: 'Binance',
    short: 'BN',
    docs: 'https://developers.binance.com/docs/binance-spot-api-docs',
    color: '#f3ba2f',
  },
  bybit: {
    label: 'Bybit',
    short: 'BB',
    docs: 'https://bybit-exchange.github.io/docs/v5/intro',
    color: '#f7a600',
  },
  okx: {
    label: 'OKX',
    short: 'OK',
    docs: 'https://www.okx.com/docs-v5/en/',
    color: '#b7b7c7',
  },
}

const validExchange = new Set<string>(exchangeIds)
const validType = new Set<string>(['spot', 'perp'])
const keyPattern = /^(hyperliquid|binance|bybit|okx):(spot|perp):(.+)$/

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

export const isMarketKey = (value: unknown): value is MarketKey =>
  parseMarketKey(value) !== null

/** Hyperliquid perpetual identity used by every release before multi-exchange. */
export const legacyMarketKey = (symbol: string): MarketKey =>
  marketKey('hyperliquid', 'perp', symbol)

/**
 * Accepts a current identity or a legacy bare Hyperliquid symbol.
 * Returns null for malformed input.
 */
export function migrateMarketKey(
  value: unknown,
  fallbackExchange: ExchangeId = 'hyperliquid',
): MarketKey | null {
  const parsed = parseMarketKey(value)
  if (parsed) return marketKey(parsed.exchange, parsed.type, parsed.symbol)
  if (typeof value !== 'string') return null
  const symbol = value.trim()
  if (!symbol) return null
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
  return match[1] + (isMarketKey(suffix) ? suffix : legacyMarketKey(suffix))
}

export function exchangeLabel(exchange: ExchangeId | undefined): string {
  return exchange ? exchangeMeta[exchange].label : 'Exchange'
}

export function marketLabel(key: MarketKey): string {
  const parsed = parseMarketKey(key)
  if (!parsed) return key
  return parsed.symbol + ' · ' + exchangeMeta[parsed.exchange].label + ' ' + parsed.type
}

/** Converts `BTC/USDT` or `BTC-USDT-SWAP` to a compact display pair. */
export function pairLabel(symbol: string, base?: string, quote?: string) {
  if (base && quote) return base + '/' + quote
  return symbol
}
