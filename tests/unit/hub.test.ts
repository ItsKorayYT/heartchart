import { afterEach, expect, it, vi } from 'vitest'
import { ExchangeHub, mergeStats } from '../../src/lib/exchanges/hub'
import type {
  Discovery,
  ExchangeFeed,
  ExchangeProvider,
  ExchangeId,
  Instrument,
  MarketStats,
} from '../../src/lib/exchanges/types'
import { marketKey } from '../../src/lib/exchanges/identity'

afterEach(() => {
  vi.restoreAllMocks()
})

function instrument(
  exchange: ExchangeId,
  type: 'spot' | 'perp',
  symbol: string,
  base = 'BTC',
): Instrument {
  return {
    key: marketKey(exchange, type, symbol),
    exchange,
    type,
    symbol,
    base,
    quote: 'USDT',
    display: base + '/USDT',
    pricePrecision: 2,
    sizePrecision: 3,
    tickSize: 0.01,
    stepSize: 0.001,
    contractSize: 1,
    timeframes: ['1m', '1h', '1d'],
  }
}

function provider(exchange: ExchangeId, extra: Instrument[] = []) {
  const instruments = [
    instrument(exchange, 'spot', 'BTCUSDT'),
    instrument(exchange, 'perp', 'BTCUSDT'),
    ...extra,
  ]
  const stats: Record<string, MarketStats> = Object.fromEntries(
    instruments.map((i, index) => [
      i.key,
      { price: 100 + index, updatedAt: 1 },
    ]),
  )
  const feed = {
    state: 'Idle',
    subscribeCandles: vi.fn(() => () => {}),
    subscribeTrades: vi.fn(() => () => {}),
    subscribeBook: vi.fn(() => () => {}),
    subscribeStats: vi.fn(() => () => {}),
    reconnect: vi.fn(),
    close: vi.fn(),
  }
  const provider = {
    id: exchange,
    label: exchange,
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
    },
    discover: vi.fn(async (): Promise<Discovery> => ({ instruments, stats })),
    stats: vi.fn(async () => ({
      [instruments[0].key]: { price: 200, updatedAt: 2 },
    })),
    candles: vi.fn(async () => ({
      candles: [],
      hasMore: false,
      pageSize: 100,
    })),
    trades: vi.fn(async () => []),
    book: vi.fn(async () => ({ bids: [], asks: [], time: 1 })),
    createFeed: vi.fn(() => feed),
  } as unknown as ExchangeProvider
  return { provider, feed, instruments }
}

it('discovers only enabled exchanges and indexes unique market ids', async () => {
  const hub = new ExchangeHub({ enabled: ['binance', 'bybit'] })
  const binance = provider('binance')
  const bybit = provider('bybit')
  const originalBinance = hub.providers.binance
  const originalBybit = hub.providers.bybit
  hub.providers.binance = binance.provider
  hub.providers.bybit = bybit.provider
  try {
    await hub.discoverEnabled()
    expect(hub.instrumentList).toHaveLength(4)
    expect(hub.instrument('binance:spot:BTCUSDT')?.type).toBe('spot')
    expect(hub.instrument('binance:perp:BTCUSDT')?.type).toBe('perp')
    expect(hub.instrument('okx:perp:BTC-USDT-SWAP')).toBeUndefined()
    expect(hub.discoveryState('binance').loaded).toBe(true)
    expect(hub.discoveryState('hyperliquid').loaded).toBe(false)
    const states: string[] = []
    hub.onEvent = (event) => states.push(event.type)
    await hub.refreshStats(['binance:spot:BTCUSDT'], true)
    expect(hub.statsFor('binance:spot:BTCUSDT')?.price).toBe(200)
    expect(states).toContain('stats')
  } finally {
    hub.providers.binance = originalBinance
    hub.providers.bybit = originalBybit
    hub.close()
  }
})

it('creates one lazy feed per exchange and stops it when disabled', async () => {
  const hub = new ExchangeHub({ enabled: ['binance', 'bybit'] })
  const binance = provider('binance')
  const bybit = provider('bybit')
  const originalBinance = hub.providers.binance
  const originalBybit = hub.providers.bybit
  hub.providers.binance = binance.provider
  hub.providers.bybit = bybit.provider
  try {
    await hub.discoverEnabled()
    const stopA = hub.subscribeCandles('binance:spot:BTCUSDT', '1h', () => {})
    const stopB = hub.subscribeCandles('binance:spot:BTCUSDT', '1h', () => {})
    expect(binance.provider.createFeed).toHaveBeenCalledTimes(1)
    expect(binance.feed.subscribeCandles).toHaveBeenCalledTimes(2)
    hub.subscribeTrades('bybit:perp:BTCUSDT', () => {})
    expect(bybit.provider.createFeed).toHaveBeenCalledTimes(1)
    hub.configure(['binance'])
    expect(bybit.feed.close).toHaveBeenCalled()
    expect(hub.state('bybit')).toBe('Disabled')
    expect(hub.instrument('bybit:perp:BTCUSDT')).toBeUndefined()
    stopA()
    stopB()
    hub.close()
  } finally {
    hub.providers.binance = originalBinance
    hub.providers.bybit = originalBybit
  }
})

it('keeps Hyperliquid enabled when every exchange is disabled', () => {
  const hub = new ExchangeHub({ enabled: ['binance'] })
  hub.configure([])
  expect(hub.enabled.has('hyperliquid')).toBe(true)
  expect(hub.state('binance')).toBe('Disabled')
  hub.close()
})

it('shares one derived feed, updates partial OHLCV and disposes the last subscription', async () => {
  const hub = new ExchangeHub({ enabled: ['binance'] })
  const binance = provider('binance')
  const original = hub.providers.binance
  hub.providers.binance = binance.provider
  const release = vi.fn()
  binance.feed.subscribeCandles.mockReturnValue(release)
  const now = Math.floor(Date.now() / 120000) * 120000 + 1000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    await hub.discoverEnabled()
    const key = binance.instruments[0].key
    const first = vi.fn()
    const second = vi.fn()
    const stopFirst = hub.subscribeCandles(key, '2m', first)
    const stopSecond = hub.subscribeCandles(key, '2m', second)
    expect(binance.feed.subscribeCandles).toHaveBeenCalledTimes(1)
    const [instrument, source, stream] = vi.mocked(binance.feed.subscribeCandles as ExchangeFeed['subscribeCandles']).mock.calls[0]
    expect(instrument.key).toBe(key)
    expect(source).toBe('1m')
    const bar = { timestamp: now - 1000, open: 4, high: 6, low: 3, close: 5, volume: 5, trades: 3 }
    stream(bar)
    expect(first).toHaveBeenLastCalledWith(bar)
    expect(second).toHaveBeenLastCalledWith(bar)
    stopFirst()
    expect(release).not.toHaveBeenCalled()
    stopSecond()
    expect(release).toHaveBeenCalledTimes(1)
  } finally {
    hub.providers.binance = original
    hub.close()
  }
})

it('isolates a failing venue from healthy venues', async () => {
  const hub = new ExchangeHub({ enabled: ['binance', 'bybit'] })
  const broken = provider('binance')
  const healthy = provider('bybit')
  broken.provider.discover = vi.fn(async () => {
    throw Error('blocked by region')
  })
  const originalBinance = hub.providers.binance
  const originalBybit = hub.providers.bybit
  hub.providers.binance = broken.provider
  hub.providers.bybit = healthy.provider
  try {
    await hub.discoverEnabled()
    expect(hub.discoveryState('binance').error).toContain('blocked by region')
    expect(hub.discoveryState('bybit').loaded).toBe(true)
    expect(hub.instrument('bybit:spot:BTCUSDT')).toBeTruthy()
  } finally {
    hub.providers.binance = originalBinance
    hub.providers.bybit = originalBybit
    hub.close()
  }
})

it('merges partial statistics without discarding known fields', () => {
  const first = mergeStats(undefined, { price: 100, updatedAt: 1 })
  const second = mergeStats(first, { markPrice: 101, updatedAt: 2 })
  expect(second.price).toBe(100)
  expect(second.markPrice).toBe(101)
  expect(second.fundingRate).toBeUndefined()
})

it('shares the history request while any pane still needs it', async () => {
  const hub = new ExchangeHub({ enabled: ['binance'] })
  const original = hub.providers.binance
  const mock = provider('binance').provider
  hub.providers.binance = mock
  try {
    await hub.discoverEnabled()
    const controllers = Array.from({ length: 4 }, () => new AbortController())
    const requests = controllers.map((c) =>
      hub.candles('binance:spot:BTCUSDT', '1h', 0, 3600000, 100, c.signal),
    )
    controllers[0].abort()
    expect(mock.candles).toHaveBeenCalledTimes(1)
    const signal = vi.mocked(mock.candles).mock.calls[0][1]
    expect(signal.aborted).toBe(false)
    await Promise.all(requests)
    expect(signal.aborted).toBe(true)
  } finally {
    hub.providers.binance = original
    hub.close()
  }
})

it('recovers when a provider is disabled and re-enabled while discovery is in flight', async () => {
  const hub = new ExchangeHub({ enabled: ['binance'] })
  const target = provider('binance')
  let calls = 0
  target.provider.discover = vi.fn(
    (signal: AbortSignal) =>
      new Promise<Discovery>((resolve, reject) => {
        calls += 1
        if (calls > 1) return resolve({ instruments: target.instruments, stats: {} })
        signal.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        )
      }),
  )
  const original = hub.providers.binance
  hub.providers.binance = target.provider
  try {
    const pending = hub.discover('binance')
    expect(hub.discoveryState('binance').loading).toBe(true)
    hub.configure(['bybit'])
    await pending
    expect(hub.discoveryState('binance').loading).toBe(false)
    hub.configure(['binance'])
    await hub.discover('binance')
    expect(hub.discoveryState('binance').loading).toBe(false)
    expect(hub.discoveryState('binance').loaded).toBe(true)
  } finally {
    hub.providers.binance = original
    hub.close()
  }
})

it('never force-retries a browser-CORS-restricted provider', async () => {
  const hub = new ExchangeHub({ enabled: ['mexc'] })
  const target = provider('mexc')
  target.provider.capabilities = {
    ...target.provider.capabilities,
    browserAccess: 'restricted' as const,
  }
  const original = hub.providers.mexc
  hub.providers.mexc = target.provider
  vi.stubGlobal('window', {})
  try {
    await hub.retryProvider('mexc')
    await hub.retryFailed()
    expect(target.provider.discover).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    hub.providers.mexc = original
    hub.close()
  }
})