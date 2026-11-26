import { ExchangeHttp, query } from './http'
import { bar, candleWindow, StaticFeed } from './common'
import { marketKey, parseMarketKey } from './identity'
import type {
  AssetClass,
  CandlePage,
  CandleQuery,
  Discovery,
  ExchangeFeed,
  ExchangeProvider,
  FeedHandlers,
  Instrument,
  MarketKey,
  MarketStats,
  MarketType,
  OrderBook,
  ProviderCredentials,
  ProviderSearchResult,
  Trade,
} from './types'
import { durationMs, type Candle, type Interval } from '../market'
import { calendarFor } from '../sessions'

/**
 * Twelve Data — documented, CORS-open aggregator for traditional markets.
 *
 * Reference/catalogue endpoints are keyless; price endpoints (`time_series`,
 * `quote`) require a user-supplied API key, stored in this browser only. The
 * adapter never ships a key and never calls a paid endpoint implicitly.
 *
 * Coverage is deliberately discovered dynamically: FX pairs and commodity
 * references come from the catalogue endpoints, while equities, ETFs and
 * indices are resolved through provider-side symbol search instead of
 * downloading a hundred-thousand-row global catalogue.
 */
const BASE = 'https://api.twelvedata.com'

const intervalMap: Partial<Record<Interval, string>> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '1h',
  '2h': '2h',
  '4h': '4h',
  '1d': '1day',
  '1w': '1week',
  '1M': '1month',
}
export const twelveDataIntervals: Interval[] = Object.keys(
  intervalMap,
) as Interval[]

interface TdExchange {
  title?: string
  name?: string
  code?: string
  country?: string
  timezone?: string
}
interface TdForex {
  symbol?: string
  currency_group?: string
  currency_base?: string
  currency_quote?: string
}
interface TdCommodity {
  symbol?: string
  name?: string
  category?: string
  description?: string
}
interface TdSearchRow {
  symbol?: string
  instrument_name?: string
  exchange?: string
  mic_code?: string
  exchange_timezone?: string
  instrument_type?: string
  country?: string
  currency?: string
}
interface TdQuote {
  symbol?: string
  name?: string
  exchange?: string
  currency?: string
  datetime?: string
  timestamp?: number
  open?: string
  high?: string
  low?: string
  close?: string
  volume?: string
  previous_close?: string
  change?: string
  percent_change?: string
  is_market_open?: boolean
}
interface TdMeta {
  symbol?: string
  interval?: string
  exchange?: string
  exchange_timezone?: string
  currency?: string
  type?: string
}
interface TdSeries {
  meta?: TdMeta
  values?: {
    datetime?: string
    open?: string
    high?: string
    low?: string
    close?: string
    volume?: string
  }[]
  status?: string
  code?: number
  message?: string
}

const assetClassFor = (type: string, category = ''): AssetClass => {
  const value = type.toLowerCase()
  if (value.includes('etf')) return 'etf'
  if (value.includes('index')) return 'index'
  if (value.includes('forex') || value.includes('currency')) return 'forex'
  if (value.includes('commodit') || /metal|energy|agricultur/i.test(category))
    return 'commodity'
  return 'equity'
}
const marketTypeFor = (type: string): MarketType => {
  const value = type.toLowerCase()
  if (value.includes('etf')) return 'etf'
  if (value.includes('index')) return 'index'
  if (value.includes('forex') || value.includes('currency')) return 'forex'
  if (value.includes('commodit')) return 'commodity'
  return 'stock'
}

export class TwelveDataProvider implements ExchangeProvider {
  id = 'twelvedata' as const
  label = 'Twelve Data'
  docs = 'https://twelvedata.com/docs'
  capabilities = {
    discovery: true,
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
    history:
      'Free plan: latest bars within plan limits; intraday depth and real-time entitlements depend on the account plan.',
    orderBook: 'snapshot' as const,
    assetClasses: [
      'equity',
      'etf',
      'forex',
      'commodity',
      'index',
    ] as AssetClass[],
    exchangeCoverage: [] as string[],
    latency: 'delayed' as const,
    browserAccess: 'direct' as const,
    credentials: 'required-key' as const,
    credentialFields: [
      {
        key: 'apikey',
        label: 'Twelve Data API key',
        placeholder: 'Paste your free API key',
        required: true,
        secret: true,
        docs: 'https://twelvedata.com/pricing',
        help: 'Required for prices/candles. Catalogue and symbol search work without a key. The documented "demo" sandbox key only covers trial symbols.',
      },
    ],
    delayed: true,
    search: true,
    notes:
      'Delayed/plan-dependent data: Twelve Data pricing depends on your plan and exchange entitlements. Real-time sharing of guaranteed-exchange data requires the provider plan and its licensing terms. Catalogue visibility does not imply price access.',
  }
  private http = new ExchangeHttp('Twelve Data', 120, 20000)
  private apiKey = ''
  private exchanges: TdExchange[] = []

  configure(credentials: ProviderCredentials) {
    this.apiKey = (credentials.apikey ?? '').trim()
  }

  private hasKey() {
    return this.apiKey.length > 0 && this.apiKey.toLowerCase() !== 'load'
  }

  private get<T>(path: string, signal: AbortSignal): Promise<T> {
    return this.http.json<T>(BASE + path, signal)
  }

  private symbolParams(instrument: Instrument): Record<string, string> {
    const params: Record<string, string> = { symbol: instrument.symbol }
    if (instrument.mic) params.mic_code = instrument.mic
    else if (instrument.listingExchange && instrument.type !== 'forex')
      params.exchange = instrument.listingExchange
    return params
  }

  private instrument(input: {
    type: MarketType
    symbol: string
    name?: string
    exchangeName?: string
    mic?: string
    country?: string
    currency?: string
    timezone?: string
    instrumentType?: string
    category?: string
  }): Instrument {
    const assetClass = assetClassFor(
      input.instrumentType ?? input.type,
      input.category,
    )
    const instrument: Instrument = {
      key: marketKey(
        'twelvedata',
        input.type,
        input.mic ? input.symbol + ':' + input.mic : input.symbol,
      ),
      exchange: 'twelvedata',
      type: input.type,
      symbol: input.symbol,
      apiSymbol: input.symbol,
      base: input.symbol.split('/')[0] ?? input.symbol,
      quote: input.currency ?? input.symbol.split('/')[1] ?? '',
      display:
        input.type === 'stock' || input.type === 'etf'
          ? input.symbol
          : input.symbol,
      name: input.name,
      pricePrecision: -1,
      sizePrecision: 0,
      tickSize: 0,
      stepSize: 0,
      contractSize: 1,
      timeframes: twelveDataIntervals,
      assetClass,
      instrumentType:
        input.instrumentType ??
        (input.type === 'forex'
          ? 'FX pair'
          : input.type === 'commodity'
            ? 'Spot commodity reference'
            : input.type === 'index'
              ? 'Cash index'
              : input.type === 'etf'
                ? 'ETF'
                : 'Listed security'),
      listingExchange:
        input.type === 'forex'
          ? 'Interbank FX (provider aggregated)'
          : input.type === 'commodity'
            ? 'OTC spot reference (provider aggregated)'
            : input.exchangeName,
      mic: input.mic,
      country: input.country,
      currency: input.currency,
      quoteCurrency: input.currency,
      timezone: input.timezone,
      latency: 'delayed',
      volumeSemantics:
        input.type === 'forex' || input.type === 'index'
          ? 'none'
          : input.type === 'commodity'
            ? 'unknown'
            : 'base',
      adjustment: 'unadjusted',
      features:
        input.type === 'index' ||
        input.type === 'forex' ||
        input.type === 'commodity'
          ? { volume: false }
          : undefined,
    }
    instrument.sessionId = calendarFor(instrument).id
    return instrument
  }

  async discover(signal: AbortSignal): Promise<Discovery> {
    // Reference data is keyless, so the catalogue loads before a key is added.
    const [exchangeList, forex, commodities] = await Promise.all([
      this.get<{ data?: TdExchange[] }>('/exchanges', signal).catch(() => ({
        data: [] as TdExchange[],
      })),
      this.get<{ data?: TdForex[] }>('/forex_pairs', signal).catch(() => ({
        data: [] as TdForex[],
      })),
      this.get<{ data?: TdCommodity[] }>('/commodities', signal).catch(() => ({
        data: [] as TdCommodity[],
      })),
    ])
    this.exchanges = exchangeList.data ?? []
    this.capabilities.exchangeCoverage = this.exchanges
      .map((row) => row.name ?? row.title ?? '')
      .filter(Boolean)
      .slice(0, 120)
    const instruments: Instrument[] = []
    for (const row of forex.data ?? []) {
      const symbol = row.symbol
      if (!symbol || !symbol.includes('/')) continue
      const [base, quote] = symbol.split('/')
      instruments.push(
        this.instrument({
          type: 'forex',
          symbol,
          name: base + '/' + quote + ' foreign exchange rate',
          currency: quote,
          instrumentType: 'FX pair',
        }),
      )
    }
    for (const row of commodities.data ?? []) {
      const symbol = row.symbol
      if (!symbol) continue
      instruments.push(
        this.instrument({
          type: 'commodity',
          symbol,
          name: row.name,
          currency: symbol.split('/')[1] ?? 'USD',
          instrumentType: 'Spot commodity reference',
          category: row.category,
        }),
      )
    }
    // A configured key is validated with one cheap quote request so a wrong key
    // is reported instead of silently showing empty charts.
    if (this.hasKey() && this.apiKey.toLowerCase() !== 'demo') {
      try {
        await this.get<TdQuote | { status?: string; message?: string }>(
          '/quote?' + query({ symbol: 'EUR/USD', apikey: this.apiKey }),
          signal,
        )
      } catch (error) {
        throw Error(
          'Twelve Data rejected the configured API key or rate limit: ' +
            (error instanceof Error ? error.message : String(error)),
        )
      }
    }
    return { instruments, stats: {} }
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    if (!this.hasKey() || !instruments.length) return {}
    const wanted = new Map<string, Instrument>()
    for (const instrument of instruments)
      wanted.set(this.quoteSymbol(instrument), instrument)
    const symbols = [...wanted.keys()]
    const result: Record<string, MarketStats> = {}
    for (let index = 0; index < symbols.length; index += 15) {
      const chunk = symbols.slice(index, index + 15)
      try {
        const response = await this.get<
          Record<string, TdQuote> | TdQuote
        >(
          '/quote?' +
            query({ symbol: chunk.join(','), apikey: this.apiKey }),
          signal,
        )
        const rows = new Map<string, TdQuote>()
        if (response && typeof response === 'object' && 'symbol' in response)
          rows.set(String((response as TdQuote).symbol), response as TdQuote)
        else
          for (const [key, value] of Object.entries(
            response as Record<string, TdQuote>,
          ))
            rows.set(key, value)
        for (const [symbol, quote] of rows) {
          const instrument =
            wanted.get(symbol) ??
            [...wanted.values()].find(
              (row) => this.quoteSymbol(row) === symbol || row.symbol === symbol,
            )
          if (!instrument) continue
          const stats = statsFromQuote(quote)
          if (stats) result[instrument.key] = stats
        }
      } catch {
        /* one failed chunk must not drop the rest */
      }
    }
    return result
  }

  private quoteSymbol(instrument: Instrument) {
    if (instrument.mic && instrument.type !== 'forex')
      return instrument.symbol + ':' + instrument.mic
    return instrument.symbol
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const interval = intervalMap[query_.interval]
    const step = durationMs(query_.interval)
    if (!interval || !step || !this.hasKey())
      return { candles: [], hasMore: false, pageSize: this.capabilities.pageSize }
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: this.capabilities.pageSize,
      fetchPage: async (start, end, limit) => {
        const data = await this.get<TdSeries>(
          '/time_series?' +
            query({
              ...this.symbolParams(instrument),
              interval,
              outputsize: Math.min(this.capabilities.pageSize, limit),
              start_date: isoSeconds(start),
              end_date: isoSeconds(end),
              order: 'ASC',
              timezone: 'UTC',
              apikey: this.apiKey,
            }),
          signal,
        )
        if (data.status === 'error') {
          throw Error('Twelve Data: ' + (data.message ?? 'request failed'))
        }
        return parseSeries(data, step)
      },
    })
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

  async search(
    needle: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<ProviderSearchResult> {
    const response = await this.get<{ data?: TdSearchRow[] }>(
      '/symbol_search?' +
        query({ symbol: needle, outputsize: Math.min(120, Math.max(1, limit)) }),
      signal,
    )
    const instruments: Instrument[] = []
    for (const row of response.data ?? []) {
      const symbol = row.symbol
      if (!symbol) continue
      const type = marketTypeFor(row.instrument_type ?? '')
      if (type === undefined) continue
      instruments.push(
        this.instrument({
          type,
          symbol,
          name: row.instrument_name,
          exchangeName: row.exchange,
          mic: row.mic_code,
          country: row.country,
          currency: row.currency,
          timezone: row.exchange_timezone,
          instrumentType: row.instrument_type,
        }),
      )
    }
    return { instruments, hasMore: instruments.length >= limit }
  }

  async resolve(
    key: MarketKey,
    signal: AbortSignal,
  ): Promise<Instrument | undefined> {
    const parsed = parseMarketKey(key)
    if (!parsed || parsed.exchange !== 'twelvedata') return undefined
    const [symbol, mic] = parsed.symbol.includes(':')
      ? (() => {
          const index = parsed.symbol.lastIndexOf(':')
          return [
            parsed.symbol.slice(0, index),
            parsed.symbol.slice(index + 1),
          ] as const
        })()
      : [parsed.symbol, undefined]
    const type = parsed.type
    if (type === 'forex' || type === 'commodity') {
      // These catalogues are small and already discovered; no request needed.
      return undefined
    }
    const response = await this.get<{ data?: TdSearchRow[] }>(
      '/symbol_search?' + query({ symbol, outputsize: 120 }),
      signal,
    )
    const match = (response.data ?? []).find(
      (row) =>
        row.symbol === symbol &&
        (mic ? row.mic_code === mic : true) &&
        marketTypeFor(row.instrument_type ?? '') === type,
    )
    if (!match) return undefined
    return this.instrument({
      type,
      symbol: match.symbol ?? symbol,
      name: match.instrument_name,
      exchangeName: match.exchange,
      mic: match.mic_code,
      country: match.country,
      currency: match.currency,
      timezone: match.exchange_timezone,
      instrumentType: match.instrument_type,
    })
  }
}

/** Parses a Twelve Data `time_series` payload (timezone=UTC requested). */
export function parseSeries(data: TdSeries, step: number): Candle[] {
  const rows = Array.isArray(data?.values) ? data.values : []
  const out: Candle[] = []
  for (const row of rows) {
    if (!row?.datetime) continue
    const timestamp = parseTdTimestamp(row.datetime)
    if (timestamp === undefined) continue
    // Some reference instruments (cash indices, some commodity references) do
    // not report volume. A zero here is paired with `volumeSemantics: 'none'`
    // and `features.volume: false` so the UI can mark it unavailable instead of
    // presenting a real zero.
    const candle = bar(
      timestamp,
      row.open,
      row.high,
      row.low,
      row.close,
      row.volume ?? 0,
      0,
    )
    if (candle) out.push(candle)
    else if (step > 86_400_000) continue
  }
  return out
}

/** Parses `YYYY-MM-DD` (daily) and `YYYY-MM-DD HH:mm:ss` (UTC) stamps. */
export function parseTdTimestamp(value: string): number | undefined {
  const text = value.trim()
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (dateOnly)
    return Date.UTC(
      Number(dateOnly[1]),
      Number(dateOnly[2]) - 1,
      Number(dateOnly[3]),
    )
  const full =
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(text)
  if (!full) return undefined
  return Date.UTC(
    Number(full[1]),
    Number(full[2]) - 1,
    Number(full[3]),
    Number(full[4]),
    Number(full[5]),
    Number(full[6] ?? 0),
  )
}

export function statsFromQuote(quote: TdQuote | undefined): MarketStats | undefined {
  if (!quote) return undefined
  const numeric = (value: unknown) => {
    const n = Number(value)
    return value === undefined || value === null || value === ''
      ? undefined
      : Number.isFinite(n)
        ? n
        : undefined
  }
  const stats: MarketStats = { updatedAt: Date.now() }
  stats.price = numeric(quote.close)
  stats.prevDayPrice = numeric(quote.previous_close)
  stats.high24h = numeric(quote.high)
  stats.low24h = numeric(quote.low)
  stats.baseVolume24h = numeric(quote.volume)
  stats.changePct = numeric(quote.percent_change)
  stats.updatedAt = numeric(quote.timestamp) ?? Date.now()
  if (stats.updatedAt < 1e12) stats.updatedAt *= 1000
  return stats
}

const isoSeconds = (timestamp: number) =>
  new Date(timestamp).toISOString().slice(0, 19).replace('T', ' ')

/** Builds the provider URL for documentation and diagnostics. */
export const twelveDataUrl = (path: string) => BASE + path
