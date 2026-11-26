import type { Instrument } from './exchanges/types'

export const intervalMs = {
  '1m': 60000,
  '3m': 180000,
  '5m': 300000,
  '15m': 900000,
  '30m': 1800000,
  '1h': 3600000,
  '2h': 7200000,
  '4h': 14400000,
  '8h': 28800000,
  '12h': 43200000,
  '1d': 86400000,
  '3d': 259200000,
  '1w': 604800000,
  '1M': 2678400000,
} as const
export type NativeInterval = keyof typeof intervalMs
export type Interval = `${number}${'m' | 'h' | 'd' | 'w'}` | '1M'
export const intervals = Object.keys(intervalMs) as NativeInterval[]
const timeframeUnits = { m: 60000, h: 3600000, d: 86400000, w: 604800000 } as const
export type TimeframeUnit = keyof typeof timeframeUnits

export function isInterval(value: unknown): value is Interval {
  if (value === '1M') return true
  if (typeof value !== 'string' || !/^[1-9]\d*[mhdw]$/.test(value)) return false
  return Number.isSafeInteger(durationMs(value as Interval)) && durationMs(value as Interval) <= 8.64e15
}

export function durationMs(interval: Interval) {
  if (interval === '1M') return intervalMs['1M']
  return parseInt(interval, 10) * timeframeUnits[interval.slice(-1) as TimeframeUnit]
}

export interface Candle {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  trades: number
  /** Venue-reported taker buy base quantity for this candle. */
  buyVolume?: number
}

/** Validates OHLC invariants and numeric finiteness. */
export function validCandle(bar: Candle): Candle | null {
  return Object.values(bar).every(Number.isFinite) &&
    bar.timestamp > 0 &&
    bar.low > 0 &&
    bar.high >= Math.max(bar.open, bar.close) &&
    bar.low <= Math.min(bar.open, bar.close) &&
    bar.volume >= 0
    ? bar
    : null
}

export function reportedBuyVolume({ buyVolume, volume }: { buyVolume?: number; volume?: number }) {
  return volume !== undefined && Number.isFinite(volume) &&
    buyVolume !== undefined && Number.isFinite(buyVolume) && buyVolume >= 0 && buyVolume <= volume
    ? buyVolume
    : undefined
}

/** Deduplicates by timestamp, preferring the update with more trades. */
export function mergeCandles(...groups: Candle[][]) {
  const unique = new Map<number, Candle>()
  for (const bars of groups)
    for (const bar of bars) {
      if ((unique.get(bar.timestamp)?.trades ?? -1) <= bar.trades)
        unique.set(bar.timestamp, bar)
    }
  return [...unique.values()].sort((a, b) => a.timestamp - b.timestamp)
}

export const names: Record<string, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
  HYPE: 'Hyperliquid',
  XRP: 'XRP',
  DOGE: 'Dogecoin',
  AVAX: 'Avalanche',
  LINK: 'Chainlink',
  SUI: 'Sui',
  BNB: 'BNB',
  ADA: 'Cardano',
  LTC: 'Litecoin',
  BCH: 'Bitcoin Cash',
  AAVE: 'Aave',
  DOT: 'Polkadot',
  NEAR: 'NEAR Protocol',
  ARB: 'Arbitrum',
  OP: 'Optimism',
  UNI: 'Uniswap',
  ATOM: 'Cosmos',
  TRX: 'TRON',
  TON: 'Toncoin',
  ZEC: 'Zcash',
  XLM: 'Stellar',
  ETC: 'Ethereum Classic',
  FIL: 'Filecoin',
  APT: 'Aptos',
  INJ: 'Injective',
  TIA: 'Celestia',
  SEI: 'Sei',
  PEPE: 'Pepe',
  WIF: 'dogwifhat',
  SHIB: 'Shiba Inu',
  BONK: 'Bonk',
  WLD: 'Worldcoin',
  ORDI: 'ORDI',
  JUP: 'Jupiter',
  RENDER: 'Render',
  FET: 'Artificial Superintelligence Alliance',
  ENA: 'Ethena',
  PENDLE: 'Pendle',
  JTO: 'Jito',
  PYTH: 'Pyth Network',
  STRK: 'Starknet',
  W: 'Wormhole',
  ZK: 'ZKsync',
  EIGEN: 'EigenLayer',
  TAO: 'Bittensor',
  KAS: 'Kaspa',
  HBAR: 'Hedera',
  ICP: 'Internet Computer',
  ALGO: 'Algorand',
  VET: 'VeChain',
  SAND: 'The Sandbox',
  MANA: 'Decentraland',
  AXS: 'Axie Infinity',
  GALA: 'Gala',
  USDT: 'Tether',
  USDC: 'USD Coin',
}

export const marketName = (symbol: string) => {
  const clean = symbol.replace(/[-_/].*$/, '').toUpperCase()
  return names[clean] ?? clean
}

/**
 * Hyperliquid's significant-figure rule. Also used as a fallback when an
 * exchange does not expose a fixed tick size.
 */
export function precision(price: number, size = 0) {
  return price > 0
    ? Math.max(0, Math.min(6 - size, 4 - Math.floor(Math.log10(price))))
    : 2
}

export function decimalsFromStep(step: number) {
  if (!Number.isFinite(step) || step <= 0) return 0
  const text = step.toFixed(12).replace(/0+$/, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : Math.min(12, text.length - dot - 1)
}

/** Resolves the display precision for an instrument at a reference price. */
export function priceDecimals(instrument: Instrument | undefined, price?: number) {
  if (!instrument) return price != null && price > 0 ? precision(price) : 2
  if (instrument.pricePrecision >= 0) return instrument.pricePrecision
  return price != null && price > 0 ? precision(price, instrument.sizePrecision) : 2
}

export function price(value: number | string | undefined, decimals?: number) {
  if (value == null || !Number.isFinite(+value)) return '—'
  const n = +value,
    p = decimals ?? precision(n)
  return n.toLocaleString('en-US', {
    minimumFractionDigits: p,
    maximumFractionDigits: p,
  })
}

export const change = (v: number, prev: number) =>
  prev > 0 ? (v / prev - 1) * 100 : NaN

export const percent = (v: number) =>
  Number.isFinite(v) ? (v > 0 ? '+' : '') + v.toFixed(2) + '%' : '—'

export function compact(n: number, digits = 2) {
  return Number.isFinite(n)
    ? n.toLocaleString('en-US', {
        notation: 'compact',
        maximumFractionDigits: digits,
      })
    : '—'
}

export function magnitude(value: number) {
  return Number.isFinite(value) ? Math.abs(value) : NaN
}
