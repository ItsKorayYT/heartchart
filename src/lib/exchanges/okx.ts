import { ExchangeHttp, number, query } from './http'
import {
  bar,
  candleWindow,
  okxInterval,
  okxIntervals,
} from './common'
import { marketKey } from './identity'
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
  MarketType,
  OrderBook,
  Trade,
} from './types'
import { ChannelSocket, combineStates } from '../stream'
import { OkxBook, snapshotBook } from './book'
import { durationMs, marketName, type Candle, type Interval } from '../market'
import { analyticsDay, analyticsPoint, olderAnalytics, openInterestPoint, type AnalyticsWindow } from '../analytics'

const REST = 'https://www.okx.com'
const PUBLIC_WS = 'wss://ws.okx.com:443/ws/v5/public'
const BUSINESS_WS = 'wss://ws.okx.com:443/ws/v5/business'
const STABLE = new Set(['USDT', 'USDC'])

interface Envelope<T> {
  code: string
  msg: string
  data: T
}
interface SpotInstrument {
  instId: string
  instType: string
  state: string
  baseCcy: string
  quoteCcy: string
  tickSz: string
  lotSz: string
  minSz: string
}
interface SwapInstrument {
  instId: string
  instType: string
  state: string
  ctType: string
  settleCcy: string
  ctVal: string
  ctValCcy: string
  tickSz: string
  lotSz: string
  minSz: string
  lever: string
  instFamily: string
}
interface Ticker {
  instId: string
  instType: string
  last: string
  askPx: string
  bidPx: string
  open24h: string
  high24h?: string
  low24h?: string
  vol24h: string
  volCcy24h: string
  ts: string
}
interface FundingRow {
  instId: string
  fundingRate: string
  fundingTime: string
  nextFundingTime: string
  nextFundingRate?: string
  ts: string
}
interface OpenInterestRow {
  instId: string
  oi: string
  oiCcy: string
  oiUsd: string
  ts: string
}
interface TradeRow {
  instId: string
  tradeId: string
  px: string
  sz: string
  side: string
  ts: string
}
interface BookRow {
  asks: [string, string, string, string][]
  bids: [string, string, string, string][]
  ts: string
  seqId: number
  prevSeqId?: number
  action?: string
}

const decimals = (value: unknown) => {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  const text = n.toFixed(14).replace(/0+$/, '')
  const dot = text.indexOf('.')
  return dot < 0 ? 0 : Math.min(12, text.length - dot - 1)
}

const ist = (value: unknown): value is string => typeof value === 'string'

interface RawBook extends OrderBook {
  seqId: number
}

export class OkxProvider implements ExchangeProvider {
  id = 'okx' as const
  label = 'OKX'
  docs = 'https://www.okx.com/docs-v5/en/'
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
    pageSize: 300,
    history: '300 candles per request; the history endpoint serves older windows.',
    orderBook: 'sequenced' as const,
    fundingHistory: true,
    interestHistory: true,
    assetClasses: ['crypto' as const],
    latency: 'realtime' as const,
    browserAccess: 'direct' as const,
    credentials: 'none' as const,
    delayed: false,
  }
  private http = new ExchangeHttp('OKX', 40, 15000)

  async discover(signal: AbortSignal): Promise<Discovery> {
    const [spot, swap] = await Promise.all([
      this.http.json<Envelope<SpotInstrument[]>>(
        REST + '/api/v5/public/instruments?' + query({ instType: 'SPOT' }),
        signal,
      ),
      this.http.json<Envelope<SwapInstrument[]>>(
        REST + '/api/v5/public/instruments?' + query({ instType: 'SWAP' }),
        signal,
      ),
    ])
    const instruments: Instrument[] = []
    for (const row of spot.data ?? []) {
      if (row.state !== 'live' || !STABLE.has(row.quoteCcy)) continue
      const tick = Number(row.tickSz)
      instruments.push({
        key: marketKey('okx', 'spot', row.instId),
        exchange: 'okx',
        type: 'spot',
        symbol: row.instId,
        base: row.baseCcy,
        quote: row.quoteCcy,
        display: row.baseCcy + '/' + row.quoteCcy,
        name: marketName(row.baseCcy) + ' spot',
        pricePrecision: decimals(tick),
        sizePrecision: decimals(row.lotSz),
        tickSize: tick,
        stepSize: Number(row.lotSz),
        contractSize: 1,
        timeframes: [...okxIntervals],
        minNotional: Number(row.minSz) || undefined,
      })
    }
    for (const row of swap.data ?? []) {
      if (
        row.state !== 'live' ||
        row.ctType !== 'linear' ||
        row.settleCcy !== 'USDT' ||
        !ist(row.ctValCcy)
      )
        continue
      const contractSize = Number(row.ctVal) || 1
      const step = Number(row.lotSz) * contractSize
      instruments.push({
        key: marketKey('okx', 'perp', row.instId),
        exchange: 'okx',
        type: 'perp',
        symbol: row.instId,
        base: row.ctValCcy,
        quote: 'USDT',
        display: row.ctValCcy + '/USDT',
        name: marketName(row.ctValCcy) + ' perpetual swap',
        pricePrecision: decimals(row.tickSz),
        sizePrecision: decimals(step),
        tickSize: Number(row.tickSz),
        stepSize: step,
        contractSize,
        maxLeverage: Number(row.lever) || undefined,
        timeframes: [...okxIntervals],
      })
    }
    const stats: Record<string, MarketStats> = {}
    await Promise.allSettled([
      this.allTickers('SPOT', signal).then((rows) => {
        for (const row of rows)
          stats[marketKey('okx', 'spot', row.instId)] = tickerStats(row, false)
      }),
      this.allTickers('SWAP', signal).then((rows) => {
        for (const row of rows)
          stats[marketKey('okx', 'perp', row.instId)] = tickerStats(row, true)
      }),
    ])
    return { instruments, stats }
  }

  private async allTickers(type: 'SPOT' | 'SWAP', signal: AbortSignal) {
    const payload = await this.http.json<Envelope<Ticker[]>>(
      REST + '/api/v5/market/tickers?' + query({ instType: type }),
      signal,
    )
    return payload.data ?? []
  }

  async stats(
    instruments: Instrument[],
    signal: AbortSignal,
  ): Promise<Record<string, MarketStats>> {
    const result: Record<string, MarketStats> = {}
    const spot = instruments.filter((i) => i.type === 'spot')
    const perp = instruments.filter((i) => i.type === 'perp')
    await Promise.all([
      this.refreshTickers('SPOT', spot, signal, result),
      this.refreshTickers('SWAP', perp, signal, result),
    ])
    for (const instrument of perp.slice(0, 16)) {
      const stats = result[instrument.key] ?? { updatedAt: Date.now() }
      await Promise.all([
        this.funding(instrument, signal).then((funding) => {
          if (funding) Object.assign(stats, funding)
        }),
        this.openInterest(instrument, signal).then((open) => {
          if (open) Object.assign(stats, open)
        }),
        this.markPrice(instrument, signal).then((mark) => {
          if (mark) Object.assign(stats, mark)
        }),
      ])
      result[instrument.key] = stats
    }
    return result
  }

  private async markPrice(
    instrument: Instrument,
    signal: AbortSignal,
  ): Promise<MarketStats | undefined> {
    try {
      const payload = await this.http.json<
        Envelope<{ instId: string; markPx: string; ts: string }[]>
      >(
        REST +
          '/api/v5/public/mark-price?' +
          query({ instType: 'SWAP', instId: instrument.symbol }),
        signal,
      )
      const row = payload.data?.[0]
      const markPrice = number(row?.markPx)
      return markPrice !== undefined
        ? { markPrice, updatedAt: Date.now() }
        : undefined
    } catch {
      return undefined
    }
  }

  private async refreshTickers(
    type: 'SPOT' | 'SWAP',
    instruments: Instrument[],
    signal: AbortSignal,
    result: Record<string, MarketStats>,
  ) {
    if (!instruments.length) return
    try {
      if (instruments.length <= 4) {
        for (const instrument of instruments) {
          const payload = await this.http.json<Envelope<Ticker[]>>(
            REST +
              '/api/v5/market/ticker?' +
              query({ instId: instrument.symbol }),
            signal,
          )
          const row = payload.data?.[0]
          if (row)
            result[instrument.key] = tickerStats(row, type === 'SWAP')
        }
        return
      }
      const rows = await this.allTickers(type, signal)
      const wanted = new Set(instruments.map((i) => i.symbol))
      for (const row of rows)
        if (wanted.has(row.instId))
          result[marketKey('okx', type === 'SPOT' ? 'spot' : 'perp', row.instId)] =
            tickerStats(row, type === 'SWAP')
    } catch {
      /* keep previous statistics */
    }
  }

  private async funding(
    instrument: Instrument,
    signal: AbortSignal,
  ): Promise<MarketStats | undefined> {
    try {
      const payload = await this.http.json<Envelope<FundingRow[]>>(
        REST +
          '/api/v5/public/funding-rate?' +
          query({ instId: instrument.symbol }),
        signal,
      )
      const row = payload.data?.[0]
      if (!row) return undefined
      const fundingTime = Number(row.fundingTime)
      const next = Number(row.nextFundingTime)
      return {
        fundingRate: number(row.fundingRate),
        nextFundingAt: fundingTime > Date.now() ? fundingTime : number(row.nextFundingTime),
        fundingIntervalHours:
          next > fundingTime && fundingTime > 0
            ? (next - fundingTime) / 3600000
            : undefined,
        updatedAt: Date.now(),
      }
    } catch {
      return undefined
    }
  }

  private async openInterest(
    instrument: Instrument,
    signal: AbortSignal,
  ): Promise<MarketStats | undefined> {
    try {
      const payload = await this.http.json<Envelope<OpenInterestRow[]>>(
        REST +
          '/api/v5/public/open-interest?' +
          query({ instType: 'SWAP', instId: instrument.symbol }),
        signal,
      )
      const row = payload.data?.[0]
      if (!row) return undefined
      return {
        openInterest: number(row.oiCcy),
        openInterestContracts: number(row.oi),
        openInterestUsd: number(row.oiUsd),
        updatedAt: Date.now(),
      }
    } catch {
      return undefined
    }
  }

  async fundingHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    type Row = { instId: string; realizedRate: string; fundingTime: string }
    return olderAnalytics(range, 400, async (end, limit) => {
      const result = await this.http.json<Envelope<Row[]>>(
        REST + '/api/v5/public/funding-rate-history?' + query({ instId: instrument.symbol,
          after: end + 1, before: range.start - 1, limit }), signal,
      )
      if (result.code !== '0') throw Error('OKX funding history: ' + result.msg)
      return result.data
    }, (row) => row.instId === instrument.symbol ? analyticsPoint(row.fundingTime, row.realizedRate) : undefined)
  }

  async interestHistory(instrument: Instrument, range: AnalyticsWindow, signal: AbortSignal) {
    const period = range.end - range.start > analyticsDay * 7 ? '4H' : '1H'
    type Row = [string, string, string, string]
    return olderAnalytics(range, 100, async (end, limit) => {
      const result = await this.http.json<Envelope<Row[]>>(
        REST + '/api/v5/rubik/stat/contracts/open-interest-history?' + query({
          instId: instrument.symbol, period, begin: range.start - 1, end: end + 1, limit,
        }), signal,
      )
      if (result.code !== '0') throw Error('OKX open interest history: ' + result.msg)
      return result.data
    }, ([timestamp, contracts, base, usdValue]) => openInterestPoint(timestamp, base, { contracts, usdValue }))
  }

  async candles(queryIn: CandleQuery, signal: AbortSignal): Promise<CandlePage> {
    const instrument = queryIn.instrument
    const native = okxInterval[queryIn.interval]
    if (!native) return { candles: [], hasMore: false, pageSize: 300 }
    const step = durationMs(queryIn.interval)
    const swap = instrument.type === 'perp'
    const scale = swap ? instrument.contractSize : 1
    return candleWindow({
      start: queryIn.start,
      end: queryIn.end,
      step,
      pageSize: 300,
      fetchPage: async (start, end, limit) => {
        const hi = Math.min(end + 1, start + limit * step)
        const path =
          end > Date.now() - 300 * step
            ? '/api/v5/market/candles'
            : '/api/v5/market/history-candles'
        const payload = await this.http.json<Envelope<string[][]>>(
          REST +
            path +
            '?' +
            query({
              instId: instrument.symbol,
              bar: native,
              after: hi,
              before: start > 0 ? start - 1 : undefined,
              limit,
            }),
          signal,
        )
        return (payload.data ?? [])
          .map((row) =>
            bar(
              row[0],
              row[1],
              row[2],
              row[3],
              row[4],
              swap ? row[6] : row[5],
              0,
            ),
          )
          .filter((row): row is Candle => row !== null)
          .filter((row) => row.timestamp >= start && row.timestamp <= end)
          .sort((a, b) => a.timestamp - b.timestamp)
      },
    })
  }

  async trades(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<Trade[]> {
    const payload = await this.http.json<Envelope<TradeRow[]>>(
      REST +
        '/api/v5/market/trades?' +
        query({
          instId: instrument.symbol,
          limit: Math.min(500, Math.max(1, limit)),
        }),
      signal,
    )
    return (payload.data ?? []).flatMap((row) => {
      const price = number(row.px)
      const raw = number(row.sz)
      if (price === undefined || raw === undefined) return []
      return [
        {
          id: row.tradeId,
          price,
          size: raw * instrument.contractSize,
          side: row.side === 'buy' ? ('buy' as const) : ('sell' as const),
          time: Number(row.ts),
        },
      ]
    })
  }

  async book(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<OrderBook> {
    return (await this.rawBook(instrument, limit, signal)).book
  }

  private async rawBook(
    instrument: Instrument,
    limit: number,
    signal: AbortSignal,
  ): Promise<{ book: RawBook }> {
    const payload = await this.http.json<Envelope<BookRow[]>>(
      REST +
        '/api/v5/market/books?' +
        query({
          instId: instrument.symbol,
          sz: Math.min(400, Math.max(5, limit)),
        }),
      signal,
    )
    const row = payload.data?.[0]
    if (!row) throw Error('OKX did not return an order book.')
    const book = snapshotBook(
      row.bids,
      row.asks,
      Number(row.ts) || Date.now(),
      instrument.contractSize,
    )
    return { book: { ...book, seqId: row.seqId } }
  }

  createFeed(handlers: FeedHandlers): ExchangeFeed {
    return new OkxFeed(handlers, (instrument, limit, signal) =>
      this.rawBook(instrument, limit, signal),
    )
  }
}

function tickerStats(row: Ticker, swap: boolean): MarketStats {
  const last = number(row.last)
  const open = number(row.open24h)
  const base = swap
    ? number(row.volCcy24h)
    : number(row.vol24h)
  const quote = swap
    ? base !== undefined && last !== undefined
      ? base * last
      : undefined
    : number(row.volCcy24h)
  return {
    price: last,
    bidPrice: number(row.bidPx),
    askPrice: number(row.askPx),
    high24h: number(row.high24h),
    low24h: number(row.low24h),
    midPrice:
      number(row.bidPx) !== undefined && number(row.askPx) !== undefined
        ? (number(row.bidPx)! + number(row.askPx)!) / 2
        : undefined,
    prevDayPrice: open,
    changePct:
      last !== undefined && open !== undefined && open > 0
        ? (last / open - 1) * 100
        : undefined,
    baseVolume24h: base,
    quoteVolume24h: quote,
    updatedAt: Date.now(),
  }
}

interface WsArg {
  channel: string
  instId: string
}
interface WsMessage {
  event?: string
  arg?: WsArg
  action?: string
  data?: unknown
}

/** Expands logical subscription tokens into OKX channel arguments. */
function expandNative(native: string): WsArg[] {
  const [channel, instId] = native.split('|')
  if (channel === 'stats-perp')
    return [
      { channel: 'tickers', instId },
      { channel: 'funding-rate', instId },
      { channel: 'open-interest', instId },
      { channel: 'mark-price', instId },
    ]
  if (channel === 'stats-spot') return [{ channel: 'tickers', instId }]
  return [{ channel, instId }]
}

const channelKey = (channel: string, instId: string, canonical: string) => {  if (channel.startsWith('candle')) return 'candle:' + instId + ':' + canonical
  if (channel === 'trades') return 'trades:' + instId
  if (channel === 'books') return 'book:' + instId
  if (
    channel === 'tickers' ||
    channel === 'funding-rate' ||
    channel === 'open-interest' ||
    channel === 'mark-price'
  )
    return 'stats:' + instId
  return channel + ':' + instId
}

function decode(message: unknown) {
  const msg = message as WsMessage
  if (!msg?.arg || !msg.data) return null
  const { channel, instId } = msg.arg
  if (channel.startsWith('candle')) {
    const native = channel.slice('candle'.length)
    const canonical = Object.entries(okxInterval).find(
      ([, value]) => value === native,
    )?.[0]
    if (!canonical) return null
    return { key: 'candle:' + instId + ':' + canonical, data: msg.data }
  }
  if (channel === 'books') {
    const rows = msg.data as BookRow[]
    const row = rows[0]
    if (!row) return null
    return {
      key: 'book:' + instId,
      data: { action: msg.action ?? 'update', row },
    }
  }
  return {
    key: channelKey(channel, instId, ''),
    data: msg.data,
  }
}

class OkxFeed implements ExchangeFeed {
  state: FeedState = 'Idle'
  private sockets = new Map<'public' | 'business', ChannelSocket>()
  constructor(
    private handlers: FeedHandlers,
    private loadBook: (
      instrument: Instrument,
      limit: number,
      signal: AbortSignal,
    ) => Promise<{ book: RawBook }>,
  ) {}

  private emitState() {
    const state = combineStates([...this.sockets.values()].map((s) => s.state))
    if (state !== this.state) {
      this.state = state
      this.handlers.state(state)
    }
  }

  private socket(kind: 'public' | 'business') {
    let socket = this.sockets.get(kind)
    if (socket) return socket
    socket = new ChannelSocket({
      name: kind === 'public' ? 'OKX Public' : 'OKX Candles',
      url: kind === 'public' ? PUBLIC_WS : BUSINESS_WS,
      heartbeatMs: 20000,
      staleMs: 90000,
      batchSize: 20,
      subscribePayload: (natives) => [
        { op: 'subscribe', args: natives.flatMap(expandNative) },
      ],
      unsubscribePayload: (natives) => [
        { op: 'unsubscribe', args: natives.flatMap(expandNative) },
      ],
      heartbeat: () => 'ping',
      decode,
      onState: () => this.emitState(),
      onRecovered: () => this.handlers.recovered(),
    })
    this.sockets.set(kind, socket)
    return socket
  }

  subscribeCandles(
    instrument: Instrument,
    interval: Interval,
    cb: (candle: Candle) => void,
  ) {
    const native = okxInterval[interval]
    if (!native) return () => {}
    const swap = instrument.type === 'perp'
    return this.socket('business').subscribe(
      'candle:' + instrument.symbol + ':' + interval,
      'candle' + native + '|' + instrument.symbol,
      (data) => {
        for (const row of data as string[][]) {
          const candle = bar(
            row[0],
            row[1],
            row[2],
            row[3],
            row[4],
            swap ? row[6] : row[5],
            0,
          )
          if (candle) cb(candle)
        }
      },
    )
  }

  subscribeTrades(instrument: Instrument, cb: (trades: Trade[]) => void) {
    return this.socket('public').subscribe(
      'trades:' + instrument.symbol,
      'trades|' + instrument.symbol,
      (data) => {
        const rows = (data as TradeRow[]).flatMap((row) => {
          const price = number(row.px)
          const size = number(row.sz)
          if (price === undefined || size === undefined || (row.side !== 'buy' && row.side !== 'sell')) return []
          return [
            {
              id: row.tradeId,
              price,
              size: size * instrument.contractSize,
              side:
                row.side === 'buy' ? ('buy' as const) : ('sell' as const),
              time: Number(row.ts),
            },
          ]
        })
        if (rows.length) cb(rows)
      },
    )
  }

  subscribeBook(instrument: Instrument, cb: (book: OrderBook) => void) {
    const reducer = new OkxBook(instrument.contractSize)
    let resyncing = false
    let lastResync = 0
    const resync = () => {
      if (resyncing || Date.now() - lastResync < 2000) return
      resyncing = true
      lastResync = Date.now()
      this.loadBook(instrument, 50, new AbortController().signal)
        .then(({ book }) => {
          reducer.restore(book, book.seqId)
          cb(book)
        })
        .catch(() => {})
        .finally(() => (resyncing = false))
    }
    return this.socket('public').subscribe(
      'book:' + instrument.symbol,
      'books|' + instrument.symbol,
      (data) => {
        const msg = data as { action: string; row: BookRow }
        const result =
          msg.action === 'snapshot'
            ? reducer.snapshot(msg.row)
            : reducer.update(msg.row)
        if (result.resync) {
          resync()
          return
        }
        if (result.book) cb(result.book)
      },
    )
  }

  subscribeStats(instrument: Instrument, cb: (stats: MarketStats) => void) {
    const perp = instrument.type === 'perp'
    const native = (perp ? 'stats-perp|' : 'stats-spot|') + instrument.symbol
    // One logical key expands to the ticker plus funding/open-interest args.
    const logical = 'stats:' + instrument.symbol
    const unsub = this.socket('public').subscribe(logical, native, (data) => {
      const rows = data as (Ticker | FundingRow | OpenInterestRow)[]
      const first = rows[0]
      if (!first) return
      if ('last' in first) {
        cb(tickerStats(first as Ticker, perp))
        return
      }
      if ('fundingRate' in first) {
        const row = first as FundingRow
        const fundingTime = Number(row.fundingTime)
        const next = Number(row.nextFundingTime)
        cb({
          fundingRate: number(row.fundingRate),
          nextFundingAt: fundingTime > Date.now() ? fundingTime : number(row.nextFundingTime),
          fundingIntervalHours:
            next > fundingTime && fundingTime > 0
              ? (next - fundingTime) / 3600000
              : undefined,
          updatedAt: Date.now(),
        })
        return
      }
      if ('markPx' in first) {
        const markPrice = number((first as { markPx: string }).markPx)
        if (markPrice !== undefined) cb({ markPrice, updatedAt: Date.now() })
        return
      }
      const row = first as OpenInterestRow
      cb({
        openInterest: number(row.oiCcy),
        openInterestContracts: number(row.oi),
        openInterestUsd: number(row.oiUsd),
        updatedAt: Date.now(),
      })
    })
    return unsub
  }

  reconnect() {
    for (const socket of this.sockets.values()) socket.reconnect()
  }

  close() {
    for (const socket of this.sockets.values()) socket.close()
    this.sockets.clear()
  }
}
