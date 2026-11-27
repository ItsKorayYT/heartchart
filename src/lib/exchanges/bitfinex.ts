import { ExchangeHttp, number, query } from './http'
import { bar, candleWindow } from './common'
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
import { patchLevels, snapshotBook } from './book'
import {
  analyticsPoint,
  analyticsRows,
  olderAnalytics,
  openInterestPoint,
  type AnalyticsPoint,
  type AnalyticsWindow,
} from '../analytics'
import {
  decimalsFromStep,
  durationMs,
  marketName,
  type Candle,
  type Interval,
} from '../market'

/**
 * Bitfinex public market data.
 *
 * REST: https://api-pub.bitfinex.com/v2
 * WS:   wss://api-pub.bitfinex.com/ws/2
 *
 * ⚠️ CORS: `api-pub.bitfinex.com` sends **no** `Access-Control-*` headers, so a
 * browser page cannot call the REST API directly (verified with a real
 * headless-Chromium fetch; see `docs/research/bitfinex.md` §9). The WebSocket
 * handshake is not CORS-gated and works from the browser, so every live channel
 * is fully supported while REST-backed features report
 * `capabilities.browserAccess = 'restricted'`.
 *
 * The REST implementation is complete so a future same-origin server proxy can
 * serve this adapter unchanged: call `setBitfinexRestBase()` with the proxy
 * origin before `discover()`. `discover()` throws the documented CORS error
 * until a proxy is configured, because a browser-only build can never load the
 * Bitfinex catalogue.
 *
 * Verified endpoint facts (docs/research/bitfinex.md):
 * - The v2 API publishes **no** tick size, price decimals or quantity decimals.
 *   `pricePrecision` is therefore `-1` (magnitude-derived) and no precision is
 *   fabricated; `sizePrecision`/`stepSize` are only a *lower bound* derived from
 *   the decimal places of the published `MIN_ORDER_SIZE`.
 * - Candle rows are `[MTS, OPEN, CLOSE, HIGH, LOW, VOLUME]` — close precedes
 *   high, unlike the canonical OHLC order.
 * - Ticker arrays are 11 fields, identical for spot and derivatives, with
 *   `[10]` = FIRST_TRADE (historical, **not** an update timestamp).
 * - `status/deriv` requires `keys=` in practice (unfiltered returns `[]`).
 * - Derivative funding and open interest live in the derivatives-status
 *   endpoint, not in `/ticker`.
 */
const REST = 'https://api-pub.bitfinex.com/v2'
const WS = 'wss://api-pub.bitfinex.com/ws/2'

/** REST origin used by the adapter. A server proxy overrides this. */
let restBase = REST

/**
 * Error surfaced when Bitfinex REST is unavailable because of missing CORS
 * headers. The market-data hub displays this in the provider settings.
 */
export const bitfinexBrowserAccessError =
  'Bitfinex public REST API does not allow browser cross-origin requests (no CORS headers). A server proxy is required; the live WebSocket feed still works.'

/**
 * Points the adapter's REST calls at a same-origin server proxy. Bitfinex's own
 * origin cannot be used from a browser: it sends no CORS headers. Pass the full
 * v2 base URL (e.g. `https://my-app.example/api/bitfinex/v2`); pass an empty
 * string to restore the direct Bitfinex origin.
 */
export function setBitfinexRestBase(baseUrl: string) {
  restBase = baseUrl.trim().replace(/\/+$/, '') || REST
}

/** Current REST base URL (the Bitfinex origin unless a proxy was configured). */
export const bitfinexRestBase = () => restBase

export const bitfinexWebSocketUrl = WS

/**
 * Bitfinex derivatives settle funding in 8-hour periods. The official status
 * documentation describes NEXT_FUNDING_ACCRUED as "Current accrued funding for
 * next 8h period" and CURRENT_FUNDING as "Funding applied in the current 8h
 * period" (docs.bitfinex.com/reference/rest-public-derivatives-status).
 */
export const bitfinexFundingIntervalHours = 8

/** Default WebSocket book depth (`len` must be one of 1/25/100/250). */
const DEFAULT_BOOK_LENGTH = 25

/** Heartchart interval -> native Bitfinex candle timeframe key. */
export const bitfinexInterval: Partial<Record<Interval, string>> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1h': '1h',
  '3h': '3h',
  '6h': '6h',
  '12h': '12h',
  '1d': '1D',
  '1w': '1W',
  '14d': '14D',
  '1M': '1M',
}

/** Canonical intervals Bitfinex can serve. */
export const bitfinexIntervals: Interval[] = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '3h',
  '6h',
  '12h',
  '1d',
  '1w',
  '14d',
  '1M',
]

// ---------------------------------------------------------------------------
// Symbol / pair normalisation
// ---------------------------------------------------------------------------

/** Bitfinex derivative contract suffix (perpetual series, no expiry). */
const PERPETUAL = /F0$/

/**
 * Bitfinex funding-currency symbols that differ from the usual ticker.
 * `UST` is USDt (Tether) and `EUT` is EURt; everything else is shown verbatim.
 */
const assetLabel = (code: string) =>
  code === 'UST' ? 'USDT' : code === 'EUT' ? 'EURT' : code

/**
 * Quote currencies known to Bitfinex, longest first so `USDT` wins over `USD`.
 * The public configuration endpoints list pairs without separators
 * (`ADABTC`, `ADAUST`), so devising the quote from a suffix is required.
 */
const KNOWN_QUOTES = [
  'XAUT',
  'USDT',
  'UST',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'BTC',
  'ETH',
  'EUT',
  'DAI',
  'CNH',
  'TRY',
  'RUB',
  'BRL',
  'PLN',
  'AUD',
  'CAD',
  'CHF',
  'SGD',
  'HKD',
  'ZAR',
  'MXN',
  'NOK',
  'SEK',
]

/**
 * Splits a Bitfinex pair name into its two currency codes.
 *
 * Bitfinex names pairs by concatenation (`BTCUSD`, `ADABTC`) and uses a colon
 * for pairs whose codes would otherwise be ambiguous (`AAVE:USD`, `BTC:XAUT`).
 * This is the "division symbol" between the base and the quote.
 */
export function divisionSymbol(pair: string): { base: string; quote: string } {
  const text = pair.trim().toUpperCase()
  const colon = text.indexOf(':')
  if (colon > 0 && colon < text.length - 1)
    return { base: text.slice(0, colon), quote: text.slice(colon + 1) }
  for (const quote of KNOWN_QUOTES)
    if (text.length > quote.length && text.endsWith(quote))
      return { base: text.slice(0, -quote.length), quote }
  // Last resort for an unknown quote code: Bitfinex quote codes are 3 chars.
  return { base: text.slice(0, -3), quote: text.slice(-3) }
}

export interface BitfinexSymbolParts {
  /** Wire symbol used by REST paths and the WebSocket API (`tBTCUSD`). */
  wire: string
  /** Bare pair as listed by the configuration endpoints (`BTCUSD`). */
  pair: string
  type: 'spot' | 'perp'
  base: string
  /** Display quote with Bitfinex funding codes expanded (`UST` -> `USDT`). */
  quote: string
  /** Raw quote code as used by Bitfinex (`UST`). */
  quoteCode: string
  /** Reference asset for a derivative contract. */
  underlying?: string
  /** Status-channel key for a derivative: `deriv:tBTCF0:USTF0`. */
  statusKey?: string
}

/**
 * Parses a Bitfinex symbol in either form: wire (`tBTCUSD`, `tBTCF0:USTF0`) or
 * bare pair as returned by the configuration endpoints (`BTCUSD`,
 * `BTCF0:USTF0`). Returns `undefined` for empty input.
 */
export function parseBitfinexSymbol(
  input: string,
): BitfinexSymbolParts | undefined {
  const text = input.trim()
  if (!text) return undefined
  const pair = text.startsWith('t') ? text.slice(1) : text
  if (!pair) return undefined
  const wire = 't' + pair
  if (pair.includes(':')) {
    const [left, right] = pair.split(':')
    if (left && right && PERPETUAL.test(left) && PERPETUAL.test(right)) {
      const underlying = assetLabel(left.replace(PERPETUAL, ''))
      const quoteCode = right.replace(PERPETUAL, '')
      return {
        wire,
        pair,
        type: 'perp',
        base: underlying,
        quote: assetLabel(quoteCode),
        quoteCode,
        underlying,
        statusKey: 'deriv:' + wire,
      }
    }
  }
  const { base, quote } = divisionSymbol(pair)
  return {
    wire,
    pair,
    type: 'spot',
    base: assetLabel(base),
    quote: assetLabel(quote),
    quoteCode: quote,
  }
}

/** REST path/query symbol for an instrument. */
const restSymbol = (instrument: Instrument) =>
  instrument.apiSymbol ?? 't' + instrument.symbol

/** WebSocket + derivatives-status symbol for an instrument. */
const streamSymbolOf = (instrument: Instrument) =>
  instrument.streamSymbol ?? instrument.apiSymbol ?? 't' + instrument.symbol

// ---------------------------------------------------------------------------
// Discovery parsing (`conf/pub:list:pair:exchange`, `conf/pub:info:pair`,
// `conf/pub:list:pair:futures`, `conf/pub:info:pair:futures`)
// ---------------------------------------------------------------------------

export interface BitfinexPairInfo {
  firstTrade?: number
  minOrderSize?: number
  maxOrderSize?: number
  initialMargin?: number
  minMargin?: number
}

/** The public `pub:list:*` endpoints wrap the list in one outer array. */
function stringList(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  if (Array.isArray(input[0]))
    return (input[0] as unknown[]).filter(
      (value): value is string => typeof value === 'string',
    )
  return input.filter((value): value is string => typeof value === 'string')
}

/**
 * Parses `conf/pub:info:pair` and `conf/pub:info:pair:futures`.
 * Layout: `[PAIR, [FIRST_TRADE, PH, PH, MIN_ORDER_SIZE, MAX_ORDER_SIZE,
 * PH, PH, PH, INITIAL_MARGIN, MIN_MARGIN, ...]]`.
 */
export function parseBitfinexPairInfo(
  input: unknown,
): Map<string, BitfinexPairInfo> {
  const result = new Map<string, BitfinexPairInfo>()
  if (!Array.isArray(input)) return result
  for (const row of input) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue
    const fields = Array.isArray(row[1]) ? row[1] : []
    result.set(row[0], {
      firstTrade: number(fields[0]),
      minOrderSize: number(fields[3]),
      maxOrderSize: number(fields[4]),
      initialMargin: number(fields[8]),
      minMargin: number(fields[9]),
    })
  }
  return result
}

/**
 * Quantity precision is not published by v2. The decimal places of the
 * published `MIN_ORDER_SIZE` are a documented lower bound (a 0.00004 minimum
 * needs at least 5 decimals), so they are used for display only.
 */
function sizePrecisionFor(minOrderSize: number | undefined): number {
  if (minOrderSize === undefined || minOrderSize <= 0) return 0
  return Math.min(12, decimalsFromStep(minOrderSize))
}

/** Maximum leverage implied by the published initial-margin ratio. */
function maxLeverageFor(initialMargin: number | undefined): number | undefined {
  if (initialMargin === undefined || initialMargin <= 0 || initialMargin > 1)
    return undefined
  return Math.max(1, Math.floor(1 / initialMargin + 1e-9))
}

function spotInstrument(
  parts: BitfinexSymbolParts,
  info: BitfinexPairInfo | undefined,
): Instrument {
  const sizePrecision = sizePrecisionFor(info?.minOrderSize)
  return {
    key: marketKey('bitfinex', 'spot', parts.pair),
    exchange: 'bitfinex',
    type: 'spot',
    symbol: parts.pair,
    apiSymbol: parts.wire,
    streamSymbol: parts.wire,
    base: parts.base,
    quote: parts.quote,
    display: parts.base + '/' + parts.quote,
    name: marketName(parts.base) + ' / ' + marketName(parts.quote) + ' spot',
    // v2 publishes no tick size: display precision stays magnitude-derived.
    pricePrecision: -1,
    sizePrecision,
    tickSize: 0,
    stepSize: sizePrecision > 0 ? Math.pow(10, -sizePrecision) : 1,
    contractSize: 1,
    maxLeverage: maxLeverageFor(info?.initialMargin),
    timeframes: [...bitfinexIntervals],
    assetClass: 'crypto',
    instrumentType: 'Spot pair',
    listingExchange: 'Bitfinex',
    executionVenue: 'Bitfinex',
    currency: parts.quote,
    quoteCurrency: parts.quote,
    timezone: 'UTC',
    sessionId: 'crypto',
    latency: 'realtime',
    // Spot candle/ticker volume counts base-asset units.
    volumeSemantics: 'base',
    adjustment: 'unadjusted',
  }
}

function perpetualInstrument(
  parts: BitfinexSymbolParts,
  info: BitfinexPairInfo | undefined,
): Instrument {
  const sizePrecision = sizePrecisionFor(info?.minOrderSize)
  return {
    key: marketKey('bitfinex', 'perp', parts.pair),
    exchange: 'bitfinex',
    type: 'perp',
    symbol: parts.pair,
    apiSymbol: parts.wire,
    streamSymbol: parts.wire,
    base: parts.base,
    quote: parts.quote,
    display: parts.base + '/' + parts.quote + ' PERP',
    name: marketName(parts.base) + ' perpetual',
    pricePrecision: -1,
    sizePrecision,
    tickSize: 0,
    stepSize: sizePrecision > 0 ? Math.pow(10, -sizePrecision) : 1,
    // One derivative contract tracks one underlying unit for crypto perps; the
    // venue reports volume and open interest in those contract units.
    contractSize: 1,
    maxLeverage: maxLeverageFor(info?.initialMargin),
    fundingIntervalHours: bitfinexFundingIntervalHours,
    timeframes: [...bitfinexIntervals],
    assetClass: 'crypto',
    instrumentType: 'Perpetual swap',
    listingExchange: 'Bitfinex',
    executionVenue: 'Bitfinex Derivatives',
    currency: parts.quote,
    quoteCurrency: parts.quote,
    timezone: 'UTC',
    sessionId: 'crypto',
    latency: 'realtime',
    // Bitfinex labels derivative volume/open interest as contracts. For crypto
    // perpetuals one contract unit tracks one base-asset unit (the published
    // minimum order sizes are base units), which is why the value is not
    // labelled `base` here but must not be read as quote notional either.
    volumeSemantics: 'contracts',
    adjustment: 'unadjusted',
    derivative: true,
    underlying: parts.underlying,
  }
}

/**
 * Builds the instrument catalogue from the four public configuration payloads.
 * Kept pure so the normalisation can be tested without network access.
 *
 * The `t…` wire form is derived from each listed pair; spot pairs and perpetual
 * contracts are split by the `F0` derivative suffix.
 */
export function parseBitfinexDiscovery(
  spotPairsInput: unknown,
  spotInfoInput: unknown,
  futuresPairsInput: unknown,
  futuresInfoInput: unknown,
): Instrument[] {
  const spotInfo = parseBitfinexPairInfo(spotInfoInput)
  const futuresInfo = parseBitfinexPairInfo(futuresInfoInput)
  const instruments: Instrument[] = []
  for (const pair of stringList(spotPairsInput)) {
    const parts = parseBitfinexSymbol(pair)
    if (!parts || parts.type !== 'spot') continue
    instruments.push(spotInstrument(parts, spotInfo.get(pair)))
  }
  for (const pair of stringList(futuresPairsInput)) {
    const parts = parseBitfinexSymbol(pair)
    if (!parts || parts.type !== 'perp') continue
    instruments.push(perpetualInstrument(parts, futuresInfo.get(pair)))
  }
  return instruments
}

// ---------------------------------------------------------------------------
// Ticker / statistics parsing
// ---------------------------------------------------------------------------

/**
 * Parses one 11-field Bitfinex ticker array.
 *
 * `[BID, BID_SIZE, ASK, ASK_SIZE, CHANGE, CHANGE_RELATIVE, LAST_PRICE, VOLUME,
 * HIGH, LOW, FIRST_TRADE]`. The layout is identical for spot and derivative
 * pairs. Index `[10]` is FIRST_TRADE, so it is never used as an update time;
 * `updatedAt` is the local receive time passed by the caller.
 */
export function parseBitfinexTicker(
  row: unknown,
  updatedAt = Date.now(),
): MarketStats | undefined {
  if (!Array.isArray(row) || row.length < 11) return undefined
  const stats: MarketStats = { updatedAt }
  const last = number(row[6])
  const change = number(row[4])
  const relative = number(row[5])
  stats.price = last
  stats.bidPrice = number(row[0])
  stats.askPrice = number(row[2])
  if (stats.bidPrice !== undefined && stats.askPrice !== undefined)
    stats.midPrice = (stats.bidPrice + stats.askPrice) / 2
  stats.high24h = number(row[8])
  stats.low24h = number(row[9])
  stats.baseVolume24h = number(row[7])
  if (relative !== undefined) stats.changePct = relative * 100
  // CHANGE is the absolute price change over the period, so the previous close
  // is derivable without inventing anything.
  if (last !== undefined && change !== undefined && last - change > 0)
    stats.prevDayPrice = last - change
  return Object.keys(stats).length > 1 ? stats : undefined
}

/**
 * Parses a batched `tickers?symbols=…` response. The endpoint returns flat
 * rows, `[SYMBOL, BID, BID_SIZE, ASK, …]` (12 fields), unlike the single
 * `ticker/{symbol}` endpoint which returns the bare 11-field array. A nested
 * `[SYMBOL, [11 fields]]` form is accepted too so either capture shape works.
 */
export function parseBitfinexTickers(
  input: unknown,
  updatedAt = Date.now(),
): Map<string, MarketStats> {
  const result = new Map<string, MarketStats>()
  if (!Array.isArray(input)) return result
  for (const row of input) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue
    const fields = Array.isArray(row[1]) ? row[1] : row.slice(1)
    const stats = parseBitfinexTicker(fields, updatedAt)
    if (stats) result.set(row[0], stats)
  }
  return result
}

// ---------------------------------------------------------------------------
// Derivatives status parsing (funding / open interest)
// ---------------------------------------------------------------------------

export interface BitfinexDerivStatusFields {
  time?: number
  derivPrice?: number
  spotPrice?: number
  insuranceFundBalance?: number
  nextFundingAt?: number
  fundingRate?: number
  markPrice?: number
  openInterest?: number
}

export interface BitfinexDerivStatus extends BitfinexDerivStatusFields {
  /** Status key exactly as returned by Bitfinex (`tBTCF0:USTF0`). */
  symbol: string
}

/**
 * Parses the 23-field derivative-status body used by both
 * `status/deriv/{symbol}/hist` and the WebSocket `status` channel.
 *
 * `[MTS, null, DERIV_PRICE, SPOT_PRICE, null, INSURANCE_FUND_BALANCE, null,
 * NEXT_FUNDING_EVT_MTS, NEXT_FUNDING_ACCRUED, NEXT_FUNDING_STEP, null,
 * CURRENT_FUNDING, null, null, MARK_PRICE, null, null, OPEN_INTEREST, …]`.
 * CURRENT_FUNDING is idx 11 and OPEN_INTEREST is idx 17.
 */
export function parseBitfinexStatusDerivRow(
  row: unknown,
): BitfinexDerivStatusFields | undefined {
  if (!Array.isArray(row) || row.length < 18) return undefined
  const fields: BitfinexDerivStatusFields = {
    time: number(row[0]),
    derivPrice: number(row[2]),
    spotPrice: number(row[3]),
    insuranceFundBalance: number(row[5]),
    nextFundingAt: number(row[7]),
    fundingRate: number(row[11]),
    markPrice: number(row[14]),
    openInterest: number(row[17]),
  }
  return Object.values(fields).some((value) => value !== undefined)
    ? fields
    : undefined
}

/**
 * Parses `GET /status/deriv?keys=…`, whose rows prepend the requested KEY to
 * the 23-field body (24 fields total). Unfiltered calls return `[]`, so the
 * `keys=` parameter is mandatory in practice.
 */
export function parseBitfinexStatusDeriv(
  input: unknown,
): BitfinexDerivStatus[] {
  if (!Array.isArray(input)) return []
  const result: BitfinexDerivStatus[] = []
  for (const row of input) {
    if (!Array.isArray(row) || typeof row[0] !== 'string') continue
    const fields = parseBitfinexStatusDerivRow(row.slice(1))
    if (fields) result.push({ ...fields, symbol: row[0] })
  }
  return result
}

/**
 * Converts a parsed derivative status into the partial `MarketStats` patch the
 * hub merges over ticker data. Open interest is expressed in derivative
 * contracts; for crypto perpetuals one contract unit tracks one underlying
 * unit, so the quote value below is an estimate (Bitfinex does not publish a
 * USD OI value on this endpoint).
 */
export function bitfinexDerivStats(
  status: BitfinexDerivStatusFields,
  updatedAt = Date.now(),
): MarketStats {
  const stats: MarketStats = {
    updatedAt,
    fundingIntervalHours: bitfinexFundingIntervalHours,
  }
  if (status.fundingRate !== undefined) stats.fundingRate = status.fundingRate
  if (status.nextFundingAt !== undefined)
    stats.nextFundingAt = status.nextFundingAt
  if (status.markPrice !== undefined) stats.markPrice = status.markPrice
  if (status.openInterest !== undefined) {
    stats.openInterest = status.openInterest
    stats.openInterestContracts = status.openInterest
    const reference = status.markPrice ?? status.derivPrice ?? status.spotPrice
    if (reference !== undefined)
      stats.openInterestValue = status.openInterest * reference
  }
  return stats
}

function derivHistoryPoint(
  row: unknown[],
  index: 11 | 17,
): AnalyticsPoint | undefined {
  return index === 11
    ? analyticsPoint(row[0], row[11])
    : // Funding at idx 11, open interest at idx 17 (23-field history rows).
      openInterestPoint(row[0], row[17], { contracts: row[17] })
}

/**
 * Maps `status/deriv/{symbol}/hist` rows to analytics points.
 * `index` is 11 for funding rate (`CURRENT_FUNDING`) and 17 for open interest
 * (`OPEN_INTEREST`). Rows are deduplicated and sorted ascending.
 */
export function parseBitfinexDerivHistory(
  input: unknown,
  index: 11 | 17,
): AnalyticsPoint[] {
  if (!Array.isArray(input)) return []
  const rows = input.filter((row): row is unknown[] => Array.isArray(row))
  return analyticsRows(
    rows,
    { start: 0, end: Number.MAX_SAFE_INTEGER },
    (row) => derivHistoryPoint(row, index),
  )
}

// ---------------------------------------------------------------------------
// Candles
// ---------------------------------------------------------------------------

/**
 * Parses Bitfinex candle rows `[MTS, OPEN, CLOSE, HIGH, LOW, VOLUME]`.
 * Note the non-standard order: CLOSE is index 2 and HIGH is index 3. Results
 * are normalised to ascending timestamps because WebSocket snapshots arrive
 * newest-first while `sort=1` REST pages arrive oldest-first.
 */
export function parseBitfinexCandles(input: unknown): Candle[] {
  if (!Array.isArray(input)) return []
  const candles: Candle[] = []
  for (const row of input) {
    if (!Array.isArray(row)) continue
    const candle = bar(row[0], row[1], row[3], row[4], row[2], row[5], 0)
    if (candle) candles.push(candle)
  }
  return candles.sort((a, b) => a.timestamp - b.timestamp)
}

// ---------------------------------------------------------------------------
// Order book
// ---------------------------------------------------------------------------

/** Allowed `len` values for the public book endpoint and WS book channel. */
export function bitfinexBookLength(limit: number): 1 | 25 | 100 | 250 {
  if (limit <= 1) return 1
  if (limit <= 25) return 25
  if (limit <= 100) return 100
  return 250
}

export interface BitfinexBookLevel {
  price: number
  size: number
  orders: number
  side: 'bid' | 'ask'
  /** A COUNT of zero (or zero amount) means the price level was removed. */
  remove: boolean
}

/**
 * Parses one `[PRICE, COUNT, AMOUNT]` book row. AMOUNT is signed: positive is
 * a bid, negative an ask. COUNT is the number of aggregated orders.
 */
export function parseBitfinexBookLevel(
  row: unknown,
): BitfinexBookLevel | undefined {
  if (!Array.isArray(row)) return undefined
  const price = number(row[0])
  const count = number(row[1]) ?? 0
  const amount = number(row[2])
  if (price === undefined || price <= 0 || amount === undefined) return undefined
  return {
    price,
    size: Math.abs(amount),
    orders: count,
    side: amount < 0 ? 'ask' : 'bid',
    remove: count <= 0 || amount === 0,
  }
}

type WireRows = [string, string, string, string][]

/** Maps a REST or WebSocket book snapshot to a sorted `OrderBook`. */
export function parseBitfinexBook(
  input: unknown,
  time = Date.now(),
): OrderBook {
  const bids: WireRows = []
  const asks: WireRows = []
  if (Array.isArray(input)) {
    for (const row of input) {
      const level = parseBitfinexBookLevel(row)
      if (!level || level.remove) continue
      const wire: [string, string, string, string] = [
        String(level.price),
        String(level.size),
        '0',
        String(level.orders),
      ]
      if (level.side === 'bid') bids.push(wire)
      else asks.push(wire)
    }
  }
  return snapshotBook(bids, asks, time)
}

// ---------------------------------------------------------------------------
// WebSocket trade parsing
// ---------------------------------------------------------------------------

/**
 * Parses WebSocket trade rows `[ID, MTS, AMOUNT, PRICE]` (and REST rows of the
 * same shape). Bitfinex has no `side` column: the signed AMOUNT is the
 * documented direction of the trade (positive = buy, negative = taker sell),
 * which is the only side information the feed carries.
 *
 * The REST `/trades/{symbol}/hist` endpoint uses this same row, but the adapter
 * deliberately does not publish REST trade history: `capabilities.trades` is
 * `false` and live trades come from the WS channel (which also tags `te`
 * executions vs `tu` corrections). See `trades()`.
 */
export function parseBitfinexWsTrades(input: unknown): Trade[] {
  if (!Array.isArray(input)) return []
  const trades: Trade[] = []
  for (const row of input) {
    if (!Array.isArray(row)) continue
    const price = number(row[3])
    const amount = number(row[2])
    const time = number(row[1])
    if (price === undefined || amount === undefined || time === undefined)
      continue
    trades.push({
      id: String(row[0] ?? time + ':' + price + ':' + amount),
      price,
      size: Math.abs(amount),
      side: amount >= 0 ? 'buy' : 'sell',
      time,
    })
  }
  return trades
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class BitfinexProvider implements ExchangeProvider {
  id = 'bitfinex' as const
  label = 'Bitfinex'
  docs = 'https://docs.bitfinex.com/docs/introduction'
  capabilities = {
    discovery: true,
    candles: true,
    liveCandles: true,
    stats: true,
    liveStats: true,
    // No dedicated side column on the REST trade history; live trades are
    // streamed instead (the signed WS amount is the only side information).
    trades: false,
    liveTrades: true,
    book: true,
    liveBook: true,
    funding: true,
    openInterest: true,
    fundingHistory: true,
    interestHistory: true,
    pageSize: 10000,
    history:
      'Up to 10000 candles per request; funding/open-interest history is capped at 5000 rows per request.',
    // No sequence numbers are published on public v2 book frames, so the
    // adapter treats books as snapshots plus in-order deltas, not sequenced.
    orderBook: 'snapshot' as const,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'restricted' as const,
    credentials: 'none' as const,
    delayed: false,
    notes:
      'Bitfinex public REST (api-pub.bitfinex.com) sends no CORS headers, so the browser cannot read it directly: a server proxy is required. The live WebSocket feed (wss://api-pub.bitfinex.com/ws/2) is not CORS-gated and works without one. v2 publishes no tick size, so price decimals are magnitude-derived.',
  }
  // Public endpoint rate limits (docs/research/bitfinex.md §1 plus the official
  // docs): single ticker/config/status 90 req/min, batched tickers 30 req/min,
  // candles 30 req/min, book 240 req/min.
  private http = new ExchangeHttp('Bitfinex', 700, 20000)
  private tickersHttp = new ExchangeHttp('Bitfinex tickers', 2100, 20000)
  private candleHttp = new ExchangeHttp('Bitfinex candles', 2000, 20000)

  async discover(signal: AbortSignal): Promise<Discovery> {
    // A browser-only build cannot reach Bitfinex REST directly; native Tauri
    // builds use scoped native HTTPS and custom proxies override `restBase`.
    if (restBase === REST && !canNativeFetch(restBase + '/conf/pub:list:pair:exchange'))
      throw new Error(bitfinexBrowserAccessError)
    const [spotPairs, spotInfo, futuresPairs, futuresInfo] = await Promise.all([
      this.http.json<unknown>(restBase + '/conf/pub:list:pair:exchange', signal),
      this.http.json<unknown>(restBase + '/conf/pub:info:pair', signal),
      this.http.json<unknown>(restBase + '/conf/pub:list:pair:futures', signal),
      this.http.json<unknown>(restBase + '/conf/pub:info:pair:futures', signal),
    ])
    return {
      instruments: parseBitfinexDiscovery(
        spotPairs,
        spotInfo,
        futuresPairs,
        futuresInfo,
      ),
      // Statistics are loaded by the hub's first refresh; discovery only has to
      // return the catalogue.
      stats: {},
    }
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const result: Record<string, MarketStats> = {}
    const list = instruments.filter((instrument) => instrument.exchange === 'bitfinex')
    const perpByStream = new Map<string, Instrument>()
    for (const instrument of list)
      if (instrument.type === 'perp')
        perpByStream.set(streamSymbolOf(instrument), instrument)

    // `tickers?symbols=` batches flat `[SYMBOL, …11 fields]` rows; the batched
    // endpoint is limited to 30 req/min, so it gets its own paced client.
    for (const chunk of chunks(list, 24)) {
      try {
        const rows = await this.tickersHttp.json<unknown>(
          restBase +
            '/tickers?' +
            query({ symbols: chunk.map((i) => restSymbol(i)).join(',') }),
          signal,
        )
        const parsed = parseBitfinexTickers(rows)
        for (const instrument of chunk) {
          const stats = parsed.get(restSymbol(instrument))
          if (stats) result[instrument.key] = stats
        }
      } catch (error) {
        // Bitfinex REST is blocked in the browser; one failed batch must not
        // drop statistics already collected for the other batches.
        if (signal.aborted) throw error
      }
    }

    // Derivative funding/open interest come from status/deriv, not the ticker.
    // `keys=` is required: the unfiltered endpoint returns [].
    for (const chunk of chunks([...perpByStream.values()], 25)) {
      try {
        const rows = await this.http.json<unknown>(
          restBase +
            '/status/deriv?' +
            query({ keys: chunk.map((i) => streamSymbolOf(i)).join(',') }),
          signal,
        )
        for (const status of parseBitfinexStatusDeriv(rows)) {
          const instrument = perpByStream.get(status.symbol)
          if (!instrument) continue
          const patch = bitfinexDerivStats(status)
          const current = result[instrument.key]
          result[instrument.key] = { ...(current ?? {}), ...patch, updatedAt: patch.updatedAt }
        }
      } catch (error) {
        if (signal.aborted) throw error
      }
    }
    return result
  }

  async candles(query_: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = query_.instrument
    const frame = bitfinexInterval[query_.interval]
    if (!frame || !instrument.apiSymbol)
      return { candles: [], hasMore: false, pageSize: this.capabilities.pageSize }
    const step = durationMs(query_.interval)
    return candleWindow({
      start: query_.start,
      end: query_.end,
      step,
      pageSize: this.capabilities.pageSize,
      fetchPage: async (start, end, limit) => {
        const rows = await this.candleHttp.json<unknown>(
          restBase +
            '/candles/trade:' +
            frame +
            ':' +
            restSymbol(instrument) +
            '/hist?' +
            query({
              start: Math.floor(start),
              end: Math.floor(end),
              limit: Math.min(10000, Math.max(1, limit)),
              sort: 1,
            }),
          signal,
        )
        return parseBitfinexCandles(rows)
          .filter((row) => row.timestamp >= start && row.timestamp <= end)
          .slice(0, limit)
      },
    })
  }

  /**
   * REST trade history is intentionally empty: `/trades/{symbol}/hist` returns
   * `[ID, MTS, AMOUNT, PRICE]` with no dedicated aggressor-side column, and the
   * adapter does not fabricate a side for historical trades. Live trades are
   * available from the WebSocket trades channel (`capabilities.liveTrades`).
   */
  async trades(): Promise<Trade[]> {
    return []
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    const length = bitfinexBookLength(limit)
    const rows = await this.http.json<unknown>(
      restBase +
        '/book/' +
        restSymbol(instrument) +
        '/P0?' +
        query({ len: length }),
      signal,
    )
    return parseBitfinexBook(rows, Date.now())
  }

  async fundingHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    return this.derivHistory(instrument, range, signal, 11)
  }

  async interestHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
  ): Promise<AnalyticsPoint[]> {
    return this.derivHistory(instrument, range, signal, 17)
  }

  /**
   * Shared reader for `status/deriv/{symbol}/hist`, which is both the public
   * funding-history and open-interest-history endpoint (index 11 vs 17).
   * `limit` is capped at 5000 by the venue, so the range is paged backwards.
   */
  private async derivHistory(
    instrument: Instrument,
    range: AnalyticsWindow,
    signal: AbortSignal,
    index: 11 | 17,
  ): Promise<AnalyticsPoint[]> {
    if (instrument.type !== 'perp') return []
    const symbol = streamSymbolOf(instrument)
    return olderAnalytics(
      range,
      5000,
      async (end, limit) => {
        const rows = await this.http.json<unknown>(
          restBase +
            '/status/deriv/' +
            symbol +
            '/hist?' +
            query({ start: range.start, end, limit, sort: -1 }),
          signal,
        )
        return Array.isArray(rows)
          ? rows.filter((row): row is unknown[] => Array.isArray(row))
          : []
      },
      (row) => derivHistoryPoint(row, index),
    )
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new BitfinexFeed(handlers)
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size)
    result.push(items.slice(index, index + size))
  return result
}

// ---------------------------------------------------------------------------
// WebSocket v2 feed
// ---------------------------------------------------------------------------

type BitfinexChannel = 'candles' | 'ticker' | 'trades' | 'book' | 'status'

interface BitfinexSubscription {
  channel: BitfinexChannel
  /** Fields merged into the `{"event":"subscribe",…}` frame. */
  params: Record<string, unknown>
}

interface WsChannelData {
  channel: BitfinexChannel
  payload: unknown
}

/**
 * Native subscription encoding: `channel|arg|arg`. It doubles as the
 * ChannelSocket subscription key (plus the book length for book channels).
 */
function parseNative(native: string): BitfinexSubscription | undefined {
  const [channel, ...args] = native.split('|')
  switch (channel) {
    case 'candles':
      return args[0] ? { channel, params: { key: args[0] } } : undefined
    case 'ticker':
      return args[0] ? { channel, params: { symbol: args[0] } } : undefined
    case 'trades':
      return args[0] ? { channel, params: { symbol: args[0] } } : undefined
    case 'book':
      return args[0] && args[2]
        ? {
            channel,
            params: {
              symbol: args[0],
              prec: args[1] || 'P0',
              freq: 'F0',
              len: args[2],
            },
          }
        : undefined
    case 'status':
      return args[0] ? { channel, params: { key: args[0] } } : undefined
    default:
      return undefined
  }
}

/** Rebuilds our native key from a `{"event":"subscribed"}` acknowledgement. */
function nativeFromSubscribed(
  event: Record<string, unknown>,
): string | undefined {
  const channel = typeof event.channel === 'string' ? event.channel : ''
  if (channel === 'candles' && typeof event.key === 'string')
    return 'candles|' + event.key
  if (channel === 'ticker' && typeof event.symbol === 'string')
    return 'ticker|' + event.symbol
  if (channel === 'trades' && typeof event.symbol === 'string')
    return 'trades|' + event.symbol
  if (channel === 'book' && typeof event.symbol === 'string')
    return ['book', event.symbol, String(event.prec ?? 'P0'), String(event.len ?? DEFAULT_BOOK_LENGTH)].join('|')
  if (channel === 'status' && typeof event.key === 'string')
    return 'status|' + event.key
  return undefined
}

class BitfinexFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private socket: ChannelSocket
  /** Subscription native -> channel id assigned by the server. */
  private chanIdByNative = new Map<string, number>()
  /** Channel id -> subscription native (used to route array frames). */
  private nativeByChanId = new Map<number, string>()
  private books = new Map<string, OrderBook>()

  constructor(private handlers: FeedHandlers) {
    this.socket = new ChannelSocket({
      name: 'Bitfinex',
      url: WS,
      heartbeatMs: 15000,
      staleMs: 45000,
      batchSize: 25,
      subscribePayload: (natives) => this.payloads('subscribe', natives),
      unsubscribePayload: (natives) => this.payloads('unsubscribe', natives),
      // Bitfinex pushes `[chanId,"hb"]` automatically; no client ping needed.
      heartbeat: () => undefined,
      decode: (message) => this.decode(message),
      onState: (state) => {
        this.state = state
        // Channel ids are only valid for one connection; stale ids must never
        // route a frame to the wrong subscription after a reconnect.
        if (state !== 'Connected') this.clearChannels()
        this.handlers.state(state)
      },
      onRecovered: () => {
        // Snapshots are full replacements, so any locally built book is stale.
        this.books.clear()
        this.handlers.recovered()
      },
    })
  }

  /** Builds subscribe/unsubscribe frames for the given natives. */
  private payloads(kind: 'subscribe' | 'unsubscribe', natives: string[]) {
    const frames: unknown[] = []
    for (const native of natives) {
      if (kind === 'unsubscribe') {
        const chanId = this.chanIdByNative.get(native)
        // Without an acknowledgement there is no channel id to unsubscribe.
        if (chanId !== undefined) frames.push({ event: 'unsubscribe', chanId })
        continue
      }
      const subscription = parseNative(native)
      if (subscription)
        frames.push({
          event: 'subscribe',
          channel: subscription.channel,
          ...subscription.params,
        })
    }
    return frames
  }

  private clearChannels() {
    this.chanIdByNative.clear()
    this.nativeByChanId.clear()
  }

  /**
   * Routes raw WS v2 messages. Object frames are events: `subscribed` maps the
   * server-assigned channel id to our subscription key, and errors are only
   * logged (a socket event must never throw). Array frames are
   * `[CHANNEL_ID, PAYLOAD]`, emitted as `[CHANNEL_ID, "hb"]` heartbeats, or
   * `[CHANNEL_ID, "te"|"tu", [ID,MTS,AMOUNT,PRICE]]` trade updates.
   */
  private decode(message: unknown): { key: string; data: unknown }[] | null {
    if (Array.isArray(message)) {
      const chanId = Number(message[0])
      if (!Number.isFinite(chanId)) return null
      const native = this.nativeByChanId.get(chanId)
      if (!native) return null
      if (message[1] === 'hb') return null
      const subscription = parseNative(native)
      if (!subscription) return null
      let payload = message[1]
      if ((payload === 'te' || payload === 'tu') && message.length >= 3)
        payload = { type: payload, row: message[2] }
      const data: WsChannelData = { channel: subscription.channel, payload }
      return [{ key: native, data }]
    }
    if (message && typeof message === 'object') {
      const event = message as Record<string, unknown>
      if (event.event === 'subscribed') {
        const native = nativeFromSubscribed(event)
        const chanId = number(event.chanId)
        if (native && chanId !== undefined) {
          this.chanIdByNative.set(native, chanId)
          this.nativeByChanId.set(chanId, native)
        }
        return null
      }
      if (event.event === 'error')
        console.warn(
          'Bitfinex subscription error',
          event.msg ?? event.code ?? 'unknown',
        )
      return null
    }
    return null
  }

  /** Subscribes and defensively isolates listener failures. */
  private subscribe(native: string, cb: (message: WsChannelData) => void) {
    try {
      return this.socket.subscribe(native, native, (data) => {
        if (!data || typeof data !== 'object') return
        const message = data as WsChannelData
        try {
          cb(message)
        } catch {
          /* A malformed frame must never break the shared feed. */
        }
      })
    } catch {
      // A missing/blocked WebSocket constructor must never throw out of a feed
      // subscription; the chart simply keeps its REST/polling state.
      return () => {}
    }
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const frame = bitfinexInterval[interval]
    const symbol = streamSymbolOf(instrument)
    if (!frame || !symbol) return () => {}
    const native = 'candles|trade:' + frame + ':' + symbol
    return this.subscribe(native, (message) => {
      if (message.channel !== 'candles') return
      const payload = message.payload
      if (!Array.isArray(payload)) return
      const snapshot = Array.isArray(payload[0])
      const candles = parseBitfinexCandles(snapshot ? payload : [payload])
      if (!candles.length) return
      if (snapshot) {
        // The v2 snapshot is a full replacement of up to 240 bars, newest
        // first. Historical bars are seeded through REST, so the live feed
        // republishes only the most recent bar from the snapshot.
        cb(candles[candles.length - 1])
        return
      }
      cb(candles[0])
    })
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    const symbol = streamSymbolOf(instrument)
    if (!symbol) return () => {}
    const native = 'trades|' + symbol
    return this.subscribe(native, (message) => {
      if (message.channel !== 'trades') return
      const payload = message.payload
      let rows: unknown[] = []
      if (Array.isArray(payload) && Array.isArray(payload[0])) rows = payload
      else if (
        payload &&
        typeof payload === 'object' &&
        Array.isArray((payload as { row?: unknown }).row)
      )
        rows = [(payload as { row: unknown[] }).row]
      const trades = parseBitfinexWsTrades(rows)
      if (trades.length) cb(trades)
    })
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const symbol = streamSymbolOf(instrument)
    if (!symbol) return () => {}
    const native = `book|${symbol}|P0|${DEFAULT_BOOK_LENGTH}`
    return this.subscribe(native, (message) => {
      if (message.channel !== 'book') return
      const payload = message.payload
      if (!Array.isArray(payload)) return
      const time = Date.now()
      if (Array.isArray(payload[0])) {
        // Snapshot: a full list of [PRICE, COUNT, AMOUNT] levels, both sides.
        const snapshot = parseBitfinexBook(payload, time)
        if (!snapshot.bids.length && !snapshot.asks.length) return
        this.books.set(native, snapshot)
        cb(snapshot)
        return
      }
      // Incremental update: a single [PRICE, COUNT, AMOUNT] level. COUNT 0
      // removes the level; negative AMOUNT identifies the ask side.
      const level = parseBitfinexBookLevel(payload)
      const current = this.books.get(native)
      if (!level || !current) return
      const change: [string, string, string, string] = [
        String(level.price),
        String(level.remove ? 0 : level.size),
        '0',
        String(level.orders),
      ]
      const next: OrderBook =
        level.side === 'bid'
          ? {
              bids: patchLevels(current.bids, [change], 1, true),
              asks: current.asks,
              time,
            }
          : {
              bids: current.bids,
              asks: patchLevels(current.asks, [change], 1, false),
              time,
            }
      this.books.set(native, next)
      cb(next)
    })
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const symbol = streamSymbolOf(instrument)
    if (!symbol) return () => {}
    const stops: (() => void)[] = []
    stops.push(
      this.subscribe('ticker|' + symbol, (message) => {
        if (message.channel !== 'ticker') return
        const payload = message.payload
        if (!Array.isArray(payload) || Array.isArray(payload[0])) return
        const stats = parseBitfinexTicker(payload, Date.now())
        if (stats) cb(stats)
      }),
    )
    if (instrument.type === 'perp')
      stops.push(
        this.subscribe('status|deriv:' + symbol, (message) => {
          if (message.channel !== 'status') return
          const payload = message.payload
          if (!Array.isArray(payload)) return
          const status = parseBitfinexStatusDerivRow(payload)
          if (status) cb(bitfinexDerivStats(status))
        }),
      )
    return () => {
      for (const stop of stops) stop()
    }
  }

  reconnect() {
    this.books.clear()
    this.clearChannels()
    try {
      this.socket.reconnect()
    } catch {
      /* Socket construction blocked: the feed stays offline instead of throwing. */
    }
  }

  close() {
    this.books.clear()
    this.clearChannels()
    this.socket.close()
  }
}
