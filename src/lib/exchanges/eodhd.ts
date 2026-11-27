import { ExchangeError, ExchangeHttp, query } from './http'
import { bar, StaticFeed } from './common'
import { marketKey } from './identity'
import { canNativeFetch } from '../platform'
import type {
  CandlePage,
  CandleQuery,
  Discovery,
  ExchangeFeed,
  ExchangeProvider,
  FeedHandlers,
  Instrument,
  MarketStats,
  OrderBook,
  ProviderCredentials,
  Trade,
} from './types'
import { durationMs, type Candle, type Interval } from '../market'

/**
 * EODHD (EOD Historical Data) adapter.
 *
 * VERIFIED LIMITATION: eodhd.com sends no `Access-Control-Allow-Origin` header
 * (checked on 200 and 403 responses, with an Origin header), so a browser-only
 * client cannot call it. This adapter is therefore implemented against the
 * documented API for a future server-side proxy and is fixture-tested with the
 * public demo token response shapes. It never claims to be live-verified in the
 * browser and it never takes a mandatory paid dependency.
 *
 * Sources: https://eodhd.com/financial-apis/ and
 * https://github.com/EodHistoricalData/eodhd-claude-skills (symbol format).
 */
const BASE = 'https://eodhd.com/api'

/** EODHD intraday intervals documented for the API. */
const intervalMap: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '1h': '1h',
}
export const eodhdIntervals: Interval[] = ['1m', '5m', '1h', '1d', '1w']

const exchangeNames: Record<string, string> = {
  US: 'United States (NYSE/NASDAQ/AMEX)',
  XETRA: 'Xetra',
  F: 'Frankfurt',
  STU: 'Stuttgart',
  MU: 'München',
  BE: 'Berlin',
  DU: 'Düsseldorf',
  HA: 'Hamburg',
  HM: 'Hannover',
  LU: 'Luxembourg',
  VI: 'Vienna',
  SW: 'SIX Swiss Exchange',
  LSE: 'London Stock Exchange',
  PA: 'Euronext Paris',
  AS: 'Euronext Amsterdam',
  BR: 'Euronext Brussels',
  LS: 'Euronext Lisbon',
  MI: 'Euronext Milan',
  OL: 'Euronext Oslo',
  ST: 'Nasdaq Stockholm',
  CO: 'Nasdaq Copenhagen',
  HE: 'Nasdaq Helsinki',
  MC: 'BME Madrid',
  WA: 'Warsaw Stock Exchange',
  T: 'Tokyo Stock Exchange',
  HK: 'Hong Kong Stock Exchange',
  SS: 'Shanghai Stock Exchange',
  SZ: 'Shenzhen Stock Exchange',
  KS: 'Korea Exchange',
  TW: 'Taiwan Stock Exchange',
  SI: 'Singapore Exchange',
  NS: 'NSE India',
  BO: 'BSE India',
  TO: 'Toronto Stock Exchange',
  V: 'TSX Venture',
  AX: 'Australian Securities Exchange',
  NZ: 'New Zealand Exchange',
  SA: 'B3 Brazil',
  JO: 'Johannesburg Stock Exchange',
}
export const eodhdExchangeNames = exchangeNames

export class EodhdProvider implements ExchangeProvider {
  id = 'eodhd' as const
  label = 'EODHD'
  docs = 'https://eodhd.com/financial-apis/'
  capabilities = {
    discovery: false,
    candles: true,
    liveCandles: false,
    stats: true,
    liveStats: false,
    trades: false,
    liveTrades: false,
    book: false,
    liveBook: false,
    funding: false,
    openInterest: false,
    fundingHistory: false,
    interestHistory: false,
    pageSize: 5000,
    history: 'End-of-day history is the primary dataset; intraday depth depends on the plan.',
    orderBook: 'snapshot' as const,
    assetClasses: ['equity', 'etf', 'forex', 'commodity', 'index'] as Array<
      'equity' | 'etf' | 'forex' | 'commodity' | 'index'
    >,
    exchangeCoverage: Object.values(exchangeNames),
    latency: 'eod' as const,
    browserAccess: 'restricted' as const,
    credentials: 'required-key' as const,
    credentialFields: [
      {
        key: 'api_token',
        label: 'EODHD API token',
        placeholder: 'Paste your EODHD API token',
        required: true,
        secret: true,
        docs: 'https://eodhd.com/financial-apis/',
        help: 'A confidential token. Do not deploy it in public frontend builds; use the documented server-proxy setup.',
      },
    ],
    delayed: true,
    notes:
      'Browser-blocked: EODHD sends no CORS headers. Adapter implemented and fixture-tested against documented response shapes for a future server proxy; direct browser access is disabled for public deployment. EODHD prices are aggregator data, not exchange feeds.',
  }
  private http = new ExchangeHttp('EODHD', 250, 20000)
  private apiToken = ''

  configure(credentials: ProviderCredentials) {
    this.apiToken = (credentials.api_token ?? '').trim()
  }

  /**
   * Discovery requires credentials and either native HTTP or a server proxy
   * because eodhd.com sends no CORS headers to web browsers.
   */
  async discover(signal: AbortSignal): Promise<Discovery> {
    if (!this.apiToken)
      throw new ExchangeError(
        'EODHD requires an API token. Configure one in Application settings -> Exchanges.',
        401,
        0,
        'credentials',
      )
    if (!canNativeFetch(BASE + '/exchanges-list/'))
      throw new ExchangeError(
        'EODHD blocks direct browser requests (no CORS headers). Use the Heartchart desktop/mobile app or Twelve Data in web browsers.',
        0,
        0,
        'cors',
      )
    await this.http.json<unknown[]>(
      BASE + '/exchanges-list/?' + query({ api_token: this.apiToken, fmt: 'json' }),
      signal,
    )
    return { instruments: [], stats: {} }
  }

  private symbol(instrument: Instrument) {
    return instrument.symbol
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    if (!this.apiToken) return {}
    const result: Record<string, MarketStats> = {}
    for (const instrument of instruments.slice(0, 20)) {
      try {
        const row = await this.http.json<EodhdRealtime>(
          BASE +
            '/real-time/' +
            encodeURIComponent(this.symbol(instrument)) +
            '?' +
            query({ api_token: this.apiToken, fmt: 'json' }),
          signal,
        )
        const stats = statsFromEodhdRealtime(row)
        if (stats) result[instrument.key] = stats
      } catch {
        /* keep the rest */
      }
    }
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const interval = intervalMap[query_.interval]
    // Daily/weekly use the EOD endpoint; intraday uses /intraday.
    if (!interval) {
      const period = query_.interval === '1w' ? 'w' : 'd'
      const rows = await this.http.json<EodhdEodRow[]>(
        BASE +
          '/eod/' +
          encodeURIComponent(this.symbol(instrument)) +
          '?' +
          query({
            api_token: this.apiToken,
            fmt: 'json',
            period,
            from: isoDate(query_.start),
            to: isoDate(query_.end),
          }),
        signal,
      )
      const candles = parseEodhdEod(rows).filter(
        (row) =>
          row.timestamp >= query_.start && row.timestamp <= query_.end,
      )
      return { candles, hasMore: candles.length >= 5000, pageSize: 5000 }
    }
    const rows = await this.http.json<EodhdIntradayRow[]>(
      BASE +
        '/intraday/' +
        encodeURIComponent(this.symbol(instrument)) +
        '?' +
        query({
          api_token: this.apiToken,
          fmt: 'json',
          interval,
          from: Math.floor(query_.start / 1000),
          to: Math.floor(query_.end / 1000),
        }),
      signal,
    )
    const step = durationMs(query_.interval)
    const candles = parseEodhdIntraday(rows).filter(
      (row) =>
        row.timestamp >= query_.start &&
        row.timestamp <= query_.end &&
        (!step || row.timestamp % step === 0),
    )
    return { candles, hasMore: false, pageSize: 5000 }
  }

  async trades(): Promise<Trade[]> {
    return []
  }

  async book(): Promise<OrderBook> {
    return { bids: [], asks: [], time: Date.now() }
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new StaticFeed(handlers)
  }
}

export interface EodhdEodRow {
  date?: string
  open?: number
  high?: number
  low?: number
  close?: number
  adjusted_close?: number
  volume?: number
}
export interface EodhdIntradayRow {
  timestamp?: number
  gmtoffset?: number
  datetime?: string
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
}
export interface EodhdRealtime {
  code?: string
  timestamp?: number
  gmtoffset?: number
  open?: number
  high?: number
  low?: number
  close?: number
  volume?: number
  previousClose?: number
  change?: number
  change_p?: number
}

/** Unadjusted EOD rows; `adjusted_close` is ignored deliberately. */
export function parseEodhdEod(rows: EodhdEodRow[] | undefined): Candle[] {
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row) => {
    const timestamp = row.date ? Date.parse(row.date) : Number.NaN
    const candle = bar(
      timestamp,
      row.open,
      row.high,
      row.low,
      row.close,
      row.volume,
      0,
    )
    return candle ? [candle] : []
  })
}

export function parseEodhdIntraday(
  rows: EodhdIntradayRow[] | undefined,
): Candle[] {
  if (!Array.isArray(rows)) return []
  return rows.flatMap((row) => {
    const seconds = Number(row.timestamp)
    const timestamp = Number.isFinite(seconds) ? seconds * 1000 : Number.NaN
    const candle = bar(
      timestamp,
      row.open,
      row.high,
      row.low,
      row.close,
      row.volume,
      0,
    )
    return candle ? [candle] : []
  })
}

export function statsFromEodhdRealtime(
  row: EodhdRealtime | undefined,
): MarketStats | undefined {
  if (!row) return undefined
  const stats: MarketStats = { updatedAt: Date.now() }
  const numeric = (value: unknown) => {
    const n = Number(value)
    return Number.isFinite(n) && value !== null && value !== ''
      ? n
      : undefined
  }
  stats.price = numeric(row.close)
  stats.high24h = numeric(row.high)
  stats.low24h = numeric(row.low)
  stats.baseVolume24h = numeric(row.volume)
  stats.prevDayPrice = numeric(row.previousClose)
  stats.changePct = numeric(row.change_p)
  const at = numeric(row.timestamp)
  if (at !== undefined) stats.updatedAt = at > 1e12 ? at : at * 1000
  return stats
}

const isoDate = (timestamp: number) =>
  new Date(timestamp).toISOString().slice(0, 10)

/** Builds a documented EODHD instrument id, e.g. `AAPL.US` or `SAP.XETRA`. */
export function eodhdMarketKey(
  type: 'stock' | 'etf' | 'index' | 'forex' | 'commodity',
  ticker: string,
  exchangeCode: string,
) {
  const symbol = type === 'forex' ? ticker + '.FX' : ticker + '.' + exchangeCode
  return marketKey('eodhd', type, symbol)
}
