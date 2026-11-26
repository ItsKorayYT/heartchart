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
import { providers } from '../../src/lib/exchanges'
import { marketKey } from '../../src/lib/exchanges/identity'

vi.mock('../../src/lib/exchanges', () => {
  const providers: Partial<Record<ExchangeId, ExchangeProvider>> = {}
  return { providers, admittedIds: ['binance', 'bybit'], providerFor: (id: ExchangeId) => providers[id] }
})
const fixtureProviders = providers as Partial<Record<ExchangeId, ExchangeProvider>>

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
  const binance = provider('binance')
  const bybit = provider('bybit')
  const originalBinance = fixtureProviders.binance
  const originalBybit = fixtureProviders.bybit
  fixtureProviders.binance = binance.provider
  fixtureProviders.bybit = bybit.provider
  const hub = new ExchangeHub({ enabled: ['binance', 'bybit'] })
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
    fixtureProviders.binance = originalBinance
    fixtureProviders.bybit = originalBybit
    hub.close()
  }
})

it('creates one lazy feed per exchange and stops it when disabled', async () => {
  const binance = provider('binance')
  const bybit = provider('bybit')
  const originalBinance = fixtureProviders.binance
  const originalBybit = fixtureProviders.bybit
  fixtureProviders.binance = binance.provider
  fixtureProviders.bybit = bybit.provider
  const hub = new ExchangeHub({ enabled: ['binance', 'bybit'] })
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
    fixtureProviders.binance = originalBinance
    fixtureProviders.bybit = originalBybit
  }
})

it('never enables an unregistered fallback when every provider is disabled', () => {
  const hub = new ExchangeHub({ enabled: ['binance'] })
  hub.configure([])
  expect(hub.enabled.size).toBe(0)
  expect(hub.state('binance')).toBe('Disabled')
  hub.close()
})

it('shares one derived feed, updates partial OHLCV and disposes the last subscription', async () => {
  const binance = provider('binance')
  const original = fixtureProviders.binance
  fixtureProviders.binance = binance.provider
  const release = vi.fn()
  binance.feed.subscribeCandles.mockReturnValue(release)
  const now = Math.floor(Date.now() / 120000) * 120000 + 1000
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const hub = new ExchangeHub({ enabled: ['binance'] })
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
    fixtureProviders.binance = original
    hub.close()
  }
})

it('isolates a failing venue from healthy venues', async () => {
  const broken = provider('binance')
  const healthy = provider('bybit')
  broken.provider.discover = vi.fn(async () => {
    throw Error('blocked by region')
  })
  const originalBinance = fixtureProviders.binance
  const originalBybit = fixtureProviders.bybit
  fixtureProviders.binance = broken.provider
  fixtureProviders.bybit = healthy.provider
  const hub = new ExchangeHub({ enabled: ['binance', 'bybit'] })
  try {
    await hub.discoverEnabled()
    expect(hub.discoveryState('binance').error).toContain('blocked by region')
    expect(hub.discoveryState('bybit').loaded).toBe(true)
    expect(hub.instrument('bybit:spot:BTCUSDT')).toBeTruthy()
  } finally {
    fixtureProviders.binance = originalBinance
    fixtureProviders.bybit = originalBybit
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

it('keeps an on-demand market through discovery and removes it from the active index on disable', async () => {
  const resolved = instrument('binance', 'perp', 'ETHUSDT', 'ETH')
  const fixture = provider('binance').provider
  fixture.resolve = vi.fn(async () => resolved)
  fixtureProviders.binance = fixture
  const hub = new ExchangeHub({ enabled: ['binance'] })
  try {
    expect(await hub.ensureMarket(resolved.key)).toEqual(resolved)
    await hub.discover('binance', true)
    expect(hub.instrument(resolved.key)).toEqual(resolved)
    hub.configure([])
    expect(hub.instrument(resolved.key)).toBeUndefined()
    expect(hub.instrumentsFor('binance')).toEqual([])
  } finally {
    delete fixtureProviders.binance
    hub.close()
  }
})

it('rejects mismatched provider identities in discovery and direct registration', async () => {
  const other = instrument('bybit', 'perp', 'ETHUSDT')
  const fixture = provider('binance', [other]).provider
  fixtureProviders.binance = fixture
  const hub = new ExchangeHub({ enabled: ['binance'] })
  try {
    await hub.discoverEnabled()
    hub.registerInstrument({ ...other, exchange: 'binance' })
    expect(hub.instrument(other.key)).toBeUndefined()
    expect(hub.statsFor(other.key)).toBeUndefined()
    expect(hub.instrumentList).toHaveLength(2)
  } finally {
    delete fixtureProviders.binance
    hub.close()
  }
})

it('shares the history request while any pane still needs it', async () => {
  const original = fixtureProviders.binance
  const mock = provider('binance').provider
  fixtureProviders.binance = mock
  const hub = new ExchangeHub({ enabled: ['binance'] })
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
    fixtureProviders.binance = original
    hub.close()
  }
})
