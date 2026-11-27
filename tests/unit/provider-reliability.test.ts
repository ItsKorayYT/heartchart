import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ExchangeError,
  ExchangeHttp,
  extractErrorReason,
  formatHttpFailure,
  redactSecrets,
  redactUrl,
} from '../../src/lib/exchanges/http'
import { ExchangeHub } from '../../src/lib/exchanges/hub'
import { DeribitProvider } from '../../src/lib/exchanges/deribit'
import { MexcProvider } from '../../src/lib/exchanges/mexc'
import { KucoinProvider } from '../../src/lib/exchanges/kucoin'
import { KucoinFuturesProvider } from '../../src/lib/exchanges/kucoin-futures'
import { BitfinexProvider } from '../../src/lib/exchanges/bitfinex'
import {
  canNativeFetch,
  isNativePublicMarketUrl,
  setNativeHttpOverrideForTests,
} from '../../src/lib/platform'
import { marketKey } from '../../src/lib/exchanges/identity'
import type {
  Discovery,
  ExchangeId,
  ExchangeProvider,
  Instrument,
  MarketStats,
} from '../../src/lib/exchanges/types'

const signal = () => new AbortController().signal

afterEach(() => {
  setNativeHttpOverrideForTests(undefined)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function mockStorage() {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, String(value)),
    removeItem: (key: string) => store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size
    },
  })
  return store
}

function makeInstrument(
  exchange: ExchangeId,
  type: 'spot' | 'perp',
  symbol: string,
): Instrument {
  return {
    key: marketKey(exchange, type, symbol),
    exchange,
    type,
    symbol,
    base: 'BTC',
    quote: 'USDT',
    display: 'BTC/USDT',
    pricePrecision: 2,
    sizePrecision: 3,
    tickSize: 0.01,
    stepSize: 0.001,
    contractSize: 1,
    timeframes: ['1m', '1h', '1d'],
  }
}

function fakeProvider(
  id: ExchangeId,
  discoverFn: (signal: AbortSignal) => Promise<Discovery>,
): ExchangeProvider {
  return {
    id,
    label: id.toUpperCase(),
    docs: '',
    capabilities: {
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
      pageSize: 100,
      history: '',
      orderBook: 'snapshot',
      browserAccess: 'direct',
    },
    discover: vi.fn(discoverFn),
    stats: vi.fn(async () => ({})),
    candles: vi.fn(async () => ({ candles: [], hasMore: false, pageSize: 100 })),
    trades: vi.fn(async () => []),
    book: vi.fn(async () => ({ bids: [], asks: [], time: 1 })),
    createFeed: vi.fn(() => ({
      state: 'Idle' as const,
      subscribeCandles: () => () => {},
      subscribeTrades: () => () => {},
      subscribeBook: () => () => {},
      subscribeStats: () => () => {},
      reconnect: vi.fn(),
      close: vi.fn(),
    })),
  }
}

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []
  readyState = 0
  binaryType = 'blob'
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
  emitBinary(frame: unknown) {
    const bytes = new TextEncoder().encode(JSON.stringify(frame))
    this.onmessage?.({ data: bytes.buffer })
  }
}

describe('scoped native public market-data URL allowlist', () => {
  it('permits only documented read-only public endpoints', () => {
    for (const url of [
      'https://futures.kraken.com/derivatives/api/v3/instruments',
      'https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1h',
      'https://api.mexc.com/api/v3/exchangeInfo',
      'https://contract.mexc.com/api/v1/contract/detail',
      'https://api.kucoin.com/api/v1/symbols',
      'https://api-futures.kucoin.com/api/v1/contracts/active',
      'https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=BTC-PERPETUAL',
      'https://api-pub.bitfinex.com/v2/conf/pub:list:pair:exchange',
      'https://eodhd.com/api/exchanges-list/?fmt=json',
      'https://api.mexc.com/api/v3/%42TCUSDT',
    ]) {
      expect(isNativePublicMarketUrl(url), url).toBe(true)
    }
    for (const url of [
      'http://api.mexc.com/api/v3/exchangeInfo',
      'https://api.mexc.com:8443/api/v3/exchangeInfo',
      'https://user@api.mexc.com/api/v3/exchangeInfo',
      'https://www.deribit.com/api/v2/private/get_account_summary',
      'https://api.kucoin.com/api/v2/accounts',
      'https://api.mexc.com/api/v3/../../private',
      'https://api.mexc.com/api/v3/%2e%2e/private',
      'https://api.mexc.com/api/v3/%252e%252e/private',
      'https://api.mexc.com/api/v3/%252e%252e%252fprivate',
      'https://api.mexc.com/api/v3/..%2f..%2fprivate',
      'https://api.mexc.com/api/v3/..;/private',
      'https://api.mexc.com/api/v3/%2e%2e%3b/private',
      'https://api.mexc.com/api/v3/%c0%ae%c0%ae/private',
      'https://api.mexc.com/api/v3/%00',
      'https://api.mexc.com.',
      'https://api.mexc.com./api/v3/exchangeInfo',
      'https://api.mexc.com@evil.com/api/v3/exchangeInfo',
      'https://api.mexc.com/api/v3/exchangeInfo#',
      'https://api.mexc.com\\@evil.com/api/v3/exchangeInfo',
      'https://evil.example/api/v3/exchangeInfo',
    ]) {
      expect(isNativePublicMarketUrl(url), url).toBe(false)
    }
    setNativeHttpOverrideForTests(true)
    expect(canNativeFetch('https://api.mexc.com/api/v3/exchangeInfo')).toBe(true)
    expect(canNativeFetch('https://evil.example/api/v3/exchangeInfo')).toBe(false)
    setNativeHttpOverrideForTests(false)
    expect(canNativeFetch('https://api.mexc.com/api/v3/exchangeInfo')).toBe(false)
  })
})

describe('ExchangeHttp reliability', () => {
  it('deduplicates concurrent GET requests and keeps shared fetch alive if one caller aborts', async () => {
    let resolveFetch!: (res: Response) => void
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const http = new ExchangeHttp('Test', 0, 5000, 0)
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = http.json<{ ok: boolean }>('https://example.test/items', c1.signal)
    const p2 = http.json<{ ok: boolean }>('https://example.test/items', c2.signal)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    c1.abort(new Error('first cancelled'))
    await expect(p1).rejects.toThrow('first cancelled')
    resolveFetch(Response.json({ ok: true }))
    await expect(p2).resolves.toEqual({ ok: true })
  })

  it('retries transient 5xx outages with exponential backoff and succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ready: true }))
    vi.stubGlobal('fetch', fetchMock)
    const http = new ExchangeHttp('Test', 0, 5000, 1)
    const result = await http.json<{ ready: boolean }>(
      'https://example.test/status',
      signal(),
    )
    expect(result).toEqual({ ready: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('extracts understandable descriptions instead of raw JSON responses', () => {
    expect(
      extractErrorReason('{"code":-1121,"msg":"Invalid symbol"}'),
    ).toBe('Invalid symbol')
    expect(
      extractErrorReason('{"jsonrpc":"2.0","error":{"code":10028,"message":"too_many_requests"}}'),
    ).toBe('too_many_requests')
    expect(extractErrorReason('["error",10020,"len: invalid"]')).toBe('len: invalid')

    const formatted = formatHttpFailure(
      'Deribit',
      400,
      '{"jsonrpc":"2.0","error":{"code":-32602,"message":"Invalid params"}}',
    )
    expect(formatted.message).toBe('Deribit rejected the request: Invalid params')
    expect(formatted.message).not.toContain('{')
    expect(formatted.detail).toContain('HTTP 400')

    const outage = formatHttpFailure('Gate', 503, '<html>503 Service Unavailable</html>')
    expect(outage.kind).toBe('outage')
    expect(outage.message).toContain('temporarily unavailable')
  })
})

describe('ExchangeHub reliability, cooldowns and stale cached catalogs', () => {
  it('hydrates cached catalogs with explicit stale status and preserves them on refresh failure', async () => {
    mockStorage()
    const cachedInstrument = makeInstrument('binance', 'spot', 'BTCUSDT')
    const oldTime = Date.now() - 3_600_000 // 1 hour ago -> stale
    localStorage.setItem(
      'heartchart.v1.instruments.binance',
      JSON.stringify([cachedInstrument]),
    )
    localStorage.setItem(
      'heartchart.v1.catalogMeta.binance',
      JSON.stringify({ updatedAt: oldTime }),
    )

    const hub = new ExchangeHub({ enabled: ['binance'] })
    const original = hub.providers.binance
    hub.providers.binance = fakeProvider('binance', async () => {
      throw new ExchangeError(
        'Binance is temporarily unavailable (service error 503).',
        503,
        0,
        'outage',
      )
    })
    try {
      expect(hub.instrument('binance:spot:BTCUSDT')).toBeTruthy()
      expect(hub.discoveryState('binance').cached).toBe(true)
      expect(hub.discoveryState('binance').stale).toBe(true)

      await hub.discover('binance', true)
      const state = hub.discoveryState('binance')
      expect(state.stale).toBe(true)
      expect(state.cached).toBe(true)
      expect(state.errorKind).toBe('outage')
      // Cached market remains searchable and selectable despite refresh failure.
      expect(hub.instrument('binance:spot:BTCUSDT')?.symbol).toBe('BTCUSDT')
    } finally {
      hub.providers.binance = original
      hub.close()
    }
  })

  it('applies backoff cooldowns, detects temporary outages, and recovers on online event', async () => {
    mockStorage()
    const hub = new ExchangeHub({ enabled: ['bybit'] })
    const original = hub.providers.bybit
    let shouldFail = true
    const mock = fakeProvider('bybit', async () => {
      if (shouldFail)
        throw new ExchangeError('Bybit did not respond in time.', 0, 0, 'timeout')
      const inst = makeInstrument('bybit', 'perp', 'ETHUSDT')
      return {
        instruments: [inst],
        stats: { [inst.key]: { price: 3200, updatedAt: Date.now() } },
      }
    })
    hub.providers.bybit = mock
    try {
      await hub.discover('bybit', true)
      expect(hub.discoveryState('bybit').errorKind).toBe('timeout')
      expect(hub.discoveryState('bybit').nextRetryAt).toBeGreaterThan(Date.now())

      // Automatic discovery during cooldown does NOT hammer the failing provider.
      await hub.discover('bybit', false)
      expect(mock.discover).toHaveBeenCalledTimes(1)

      // A second explicit failure escalates to temporary outage detection.
      await hub.retryProvider('bybit')
      expect(mock.discover).toHaveBeenCalledTimes(2)
      expect(hub.discoveryState('bybit').errorKind).toBe('outage')
      expect(hub.discoveryState('bybit').failures).toBe(2)

      // Network reconnection clears transient cooldowns and restores live data.
      shouldFail = false
      await hub.recoverOnline()
      expect(mock.discover).toHaveBeenCalledTimes(3)
      expect(hub.discoveryState('bybit').loaded).toBe(true)
      expect(hub.discoveryState('bybit').error).toBe('')
      expect(hub.discoveryState('bybit').stale).toBe(false)
      expect(hub.instrument('bybit:perp:ETHUSDT')).toBeTruthy()
    } finally {
      hub.providers.bybit = original
      hub.close()
    }
  })

  it('respects strict rate-limit cooldowns even on manual retries', async () => {
    mockStorage()
    const hub = new ExchangeHub({ enabled: ['okx'] })
    const original = hub.providers.okx
    const coolUntil = Date.now() + 25_000
    const mock = fakeProvider('okx', async () => {
      throw new ExchangeError(
        'OKX is rate limited. Retrying in 25s.',
        429,
        coolUntil,
        'rate-limit',
      )
    })
    hub.providers.okx = mock
    try {
      await hub.discover('okx', true)
      expect(hub.discoveryState('okx').errorKind).toBe('rate-limit')
      expect(hub.discoveryState('okx').nextRetryAt).toBe(coolUntil)
      await hub.retryProvider('okx')
      await hub.retryFailed()
      expect(mock.discover).toHaveBeenCalledTimes(1)
    } finally {
      hub.providers.okx = original
      hub.close()
    }
  })
})

describe('Deribit WS JSON-RPC candle history and new live WS feeds', () => {
  it('loads Deribit historical candles over documented WS JSON-RPC when in web browser mode', async () => {
    setNativeHttpOverrideForTests(false)
    vi.stubGlobal('WebSocket', FakeWebSocket)
    FakeWebSocket.instances.length = 0
    const provider = new DeribitProvider()
    const inst = makeInstrument('deribit', 'perp', 'BTC-PERPETUAL')
    inst.apiSymbol = 'BTC-PERPETUAL'
    const start = 1_795_626_000_000
    const end = start + 3_600_000
    const promise = provider.candles(
      { instrument: inst, interval: '1h', start, end, limit: 10 },
      signal(),
    )
    const ws = FakeWebSocket.instances.at(-1)!
    expect(ws.url).toBe('wss://www.deribit.com/ws/api/v2')
    ws.open()
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThanOrEqual(1))
    const req1 = ws.sent[0] as { id: number; method: string }
    expect(req1.method).toBe('public/get_tradingview_chart_data')
    ws.emit({
      jsonrpc: '2.0',
      id: req1.id,
      result: {
        status: 'ok',
        ticks: [start, start + 3_600_000],
        open: [60000, 60100],
        high: [60200, 60300],
        low: [59900, 60050],
        close: [60100, 60250],
        volume: [12.5, 8.2],
      },
    })
    // Answer the older-history probe.
    await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThanOrEqual(2))
    const req2 = ws.sent[1] as { id: number }
    ws.emit({
      jsonrpc: '2.0',
      id: req2.id,
      result: { status: 'no_data', ticks: [] },
    })
    const page = await promise
    expect(page.candles).toHaveLength(2)
    expect(page.candles[0].open).toBe(60000)
    expect(page.candles[1].close).toBe(60250)
    expect(page.hasMore).toBe(false)
    ws.close()
  })

  it('streams MEXC contract ticks and candles over wss://contract.mexc.com/edge', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    FakeWebSocket.instances.length = 0
    const feed = new MexcProvider().createFeed({
      state: () => {},
      recovered: () => {},
    })
    const perp = makeInstrument('mexc', 'perp', 'BTC_USDT')
    perp.streamSymbol = 'BTC_USDT'
    perp.contractSize = 0.0001
    const stats: MarketStats[] = []
    const stop = feed.subscribeStats(perp, (row) => stats.push(row))
    const ws = FakeWebSocket.instances.at(-1)!
    expect(ws.url).toBe('wss://contract.mexc.com/edge')
    ws.open()
    expect(ws.sent).toContainEqual({
      method: 'sub.ticker',
      param: { symbol: 'BTC_USDT' },
    })
    ws.emit({
      channel: 'push.ticker',
      symbol: 'BTC_USDT',
      data: {
        lastPrice: 60100,
        fairPrice: 60105,
        fundingRate: 0.0001,
        holdVol: 10000,
        timestamp: 1_795_634_152_852,
      },
    })
    expect(stats).toHaveLength(1)
    expect(stats[0].price).toBe(60100)
    expect(stats[0].openInterest).toBeCloseTo(1)
    stop()
    feed.close()
  })

  it('streams KuCoin spot & futures over tokenless UTA V2 WebSockets including binary JSON frames', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket)
    FakeWebSocket.instances.length = 0
    const spotFeed = new KucoinProvider().createFeed({
      state: () => {},
      recovered: () => {},
    })
    const spot = makeInstrument('kucoin', 'spot', 'BTC-USDT')
    spot.streamSymbol = 'BTC-USDT'
    const candles: number[] = []
    const stopSpot = spotFeed.subscribeCandles(spot, '1h', (bar) =>
      candles.push(bar.close),
    )
    const wsSpot = FakeWebSocket.instances.at(-1)!
    expect(wsSpot.url).toBe('wss://x-push-spot.kucoin.com')
    wsSpot.open()
    wsSpot.emitBinary({
      T: 'kline.SPOT',
      d: {
        s: 'BTC-USDT',
        i: '1hour',
        O: 1_795_626_000,
        o: '60000',
        h: '60200',
        l: '59900',
        c: '60150',
        v: '10.5',
      },
    })
    expect(candles).toEqual([60150])
    stopSpot()
    spotFeed.close()

    const futFeed = new KucoinFuturesProvider().createFeed({
      state: () => {},
      recovered: () => {},
    })
    const perp = makeInstrument('kucoin-futures', 'perp', 'XBTUSDTM')
    perp.streamSymbol = 'XBTUSDTM'
    const prices: number[] = []
    const stopFut = futFeed.subscribeStats(perp, (s) => {
      if (s.price !== undefined) prices.push(s.price)
    })
    const wsFut = FakeWebSocket.instances.at(-1)!
    expect(wsFut.url).toBe('wss://x-push-futures.kucoin.com')
    wsFut.open()
    wsFut.emit({
      T: 'ticker.FUTURES',
      d: { s: 'XBTUSDTM', l: '60200.5', b: '60200', a: '60201', M: 1_795_634_000_000 },
    })
    expect(prices).toEqual([60200.5])
    stopFut()
    futFeed.close()
  })

  it('allows Bitfinex discovery when scoped native HTTP is available', () => {
    const bitfinex = new BitfinexProvider()
    setNativeHttpOverrideForTests(false)
    expect(bitfinex.capabilities.browserAccess).toBe('restricted')
    setNativeHttpOverrideForTests(true)
    expect(canNativeFetch('https://api-pub.bitfinex.com/v2/conf/pub:list:pair:exchange')).toBe(true)
  })
})

describe('native URL and diagnostics hardening', () => {
  it('redacts query-string credentials from user-visible diagnostics', () => {
    const raw = 'https://eodhd.com/api/eod/AAPL.US?api_token=SECRET123&fmt=json'
    expect(redactUrl(raw)).toContain('eodhd.com/api/eod/AAPL.US')
    expect(redactUrl(raw)).not.toContain('SECRET123')
    expect(redactSecrets('{"message":"invalid api_token=SECRET123"}')).not.toContain('SECRET123')
    const failure = formatHttpFailure('EODHD', 401, '{"message":"invalid api_token=SECRET123"}')
    expect(JSON.stringify(failure)).not.toContain('SECRET123')
  })

  it('reports live coverage per market where a provider differs', () => {
    const mexc = new MexcProvider()
    expect(mexc.liveMarket!(makeInstrument('mexc', 'perp', 'BTC_USDT'))).toBe(true)
    expect(mexc.liveMarket!(makeInstrument('mexc', 'spot', 'BTCUSDT'))).toBe(false)
    expect(new KucoinProvider().capabilities.liveBook).toBe(false)
    expect(new KucoinFuturesProvider().capabilities.liveBook).toBe(false)
  })
})