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
export type Interval = keyof typeof intervalMs
export const intervals = Object.keys(intervalMs) as Interval[]
export interface Candle {
  timestamp: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  trades: number
}
export interface WireCandle {
  t: number
  T: number
  o: string
  h: string
  l: string
  c: string
  v: string
  n: number
  s: string
  i: string
}
export interface Context {
  markPx: string
  midPx: string | null
  prevDayPx: string
  dayNtlVlm: string
  funding: string
  openInterest: string
  oraclePx: string
}
export interface Market {
  symbol: string
  sizeDecimals: number
  maxLeverage: number
  context: Context
}
export interface Trade {
  coin: string
  side: 'B' | 'A'
  px: string
  sz: string
  time: number
  tid: number
}
export interface MarketProvider {
  markets(signal: AbortSignal): Promise<Market[]>
  candles(
    symbol: string,
    interval: Interval,
    start: number,
    end: number,
    signal: AbortSignal,
  ): Promise<Candle[]>
}
export function toCandle(c: WireCandle): Candle | null {
  const bar = {
    timestamp: c.t,
    open: +c.o,
    high: +c.h,
    low: +c.l,
    close: +c.c,
    volume: +c.v,
    trades: c.n,
  }
  return Object.values(bar).every(Number.isFinite) &&
    bar.timestamp > 0 &&
    bar.low > 0 &&
    bar.high >= Math.max(bar.open, bar.close) &&
    bar.low <= Math.min(bar.open, bar.close) &&
    bar.volume >= 0
    ? bar
    : null
}
export function mergeCandles(...groups: Candle[][]) {
  const unique = new Map<number, Candle>()
  for (const bars of groups)
    for (const bar of bars) {
      if ((unique.get(bar.timestamp)?.trades ?? -1) <= bar.trades)
        unique.set(bar.timestamp, bar)
    }
  return [...unique.values()].sort((a, b) => a.timestamp - b.timestamp)
}
let limitedUntil = 0
async function info<T>(body: unknown, signal: AbortSignal): Promise<T> {
  if (Date.now() < limitedUntil)
    throw Error('Exchange rate limit. Retrying shortly.')
  const response = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  })
  if (response.status === 429)
    limitedUntil =
      Date.now() +
      Math.max(5, Number(response.headers.get('Retry-After')) || 15) * 1000
  if (!response.ok)
    throw Error(
      response.status === 429
        ? 'Exchange rate limit. Retrying shortly.'
        : 'Exchange unavailable',
    )
  return response.json() as Promise<T>
}
export const hyperliquid: MarketProvider = {
  async markets(signal) {
    const [meta, ctx] = await info<
      [
        {
          universe: {
            name: string
            szDecimals: number
            maxLeverage: number
            isDelisted?: boolean
          }[]
        },
        Context[],
      ]
    >({ type: 'metaAndAssetCtxs' }, signal)
    return meta.universe.flatMap((m, i) =>
      m.isDelisted || !ctx[i]
        ? []
        : [
            {
              symbol: m.name,
              sizeDecimals: m.szDecimals,
              maxLeverage: m.maxLeverage,
              context: ctx[i],
            },
          ],
    )
  },
  async candles(coin, interval, startTime, endTime, signal) {
    const rows = await info<WireCandle[]>(
      { type: 'candleSnapshot', req: { coin, interval, startTime, endTime } },
      signal,
    )
    return mergeCandles(
      rows
        .filter((r) => r.s === coin && r.i === interval && r.t <= endTime)
        .map(toCandle)
        .filter((b): b is Candle => b !== null),
    )
  },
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
}
export const marketName = (s: string) => names[s] ?? s
export function precision(price: number, size = 0) {
  return price > 0
    ? Math.max(0, Math.min(6 - size, 4 - Math.floor(Math.log10(price))))
    : 2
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
