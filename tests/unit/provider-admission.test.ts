import { afterEach, expect, it, vi } from 'vitest'
import { admittedIds, defaultEnabled, providerFor, providers } from '../../src/lib/exchanges'
import { EcbProvider, parseEcbCsv } from '../../src/lib/exchanges/ecb'
import { ExchangeHub } from '../../src/lib/exchanges/hub'
import { exchangeIds, supportsVolume } from '../../src/lib/exchanges/types'
import { parseBackup } from '../../src/lib/backup'
import { globalDefaults, initialDesk, parseOptions } from '../../src/lib/desk'
import { cleanMarketDataStorage, preferences, prefix } from '../../src/lib/storage'
import { timeframeSource } from '../../src/lib/timeframes'
import { emptyFilters, filterInstruments, latencyOf } from '../../src/lib/global-search'

const head = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,DECIMALS'
const row = (currency: string, date: string, value: string, kind = 'SP00') =>
  'EXR.D.' + currency + '.EUR.SP00.A,D,' + currency + ',EUR,' + kind + ',A,' + date + ',' + value + ',A,4'
const rate = 'ecb:forex:EUR/USD'
const retired = 'twelvedata:stock:AAPL:XNAS'
const signal = () => new AbortController().signal

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mockStorage(values: Record<string, unknown>) {
  const storage = Object.fromEntries(Object.entries(values).map(([key, value]) => [prefix + key, JSON.stringify(value)]))
  Object.defineProperties(storage, {
    getItem: { value: (key: string) => storage[key] ?? null },
    setItem: { value: (key: string, value: string) => { storage[key] = value } },
    removeItem: { value: (key: string) => { delete storage[key] } },
  })
  vi.stubGlobal('localStorage', storage)
  return storage
}

it('admits only ECB and rejects direct lookup and configuration for every retired provider', async () => {
  expect(admittedIds).toEqual(['ecb'])
  expect(Object.keys(providers)).toEqual(admittedIds)
  expect(Object.isFrozen(providers)).toBe(true)
  expect(defaultEnabled).toEqual({ ecb: true })
  expect(providerFor('constructor')).toBeUndefined()
  const rejected = exchangeIds.filter((id) => id !== 'ecb')
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const hub = new ExchangeHub({ enabled: rejected })
  for (const id of rejected) {
    expect(providerFor(id)).toBeUndefined()
    await hub.discover(id, true)
  }
  expect(hub.state('twelvedata')).toBe('Disabled')
  expect(await hub.ensureMarket(retired)).toBeUndefined()
  expect((await hub.candles(retired, '1d', 0, 1, 1, signal())).candles).toEqual([])
  hub.subscribeCandles(retired, '1d', vi.fn())()
  hub.subscribeStats(retired, vi.fn())()
  hub.subscribeTrades(retired, vi.fn())()
  hub.subscribeBook(retired, vi.fn())()
  hub.reconnectAll()
  expect(fetch).not.toHaveBeenCalled()
  expect(hub.instrumentList).toEqual([])
  hub.close()
})

it('drops obsolete catalogs, secret storage and backup fields while preserving user identities', () => {
  const desk = initialDesk({ ...globalDefaults, market: retired })
  const options = { market: retired, defaultExchange: 'twelvedata', enabled: { twelvedata: true } }
  const lists = [{ id: 'favorites', name: 'Favorites', symbols: [retired] }]
  const drawingKey = 'drawings.' + retired
  const drawing = [{ id: 'line', name: 'horizontalStraightLine', points: [{ value: 125 }] }]
  const tradeDate = Date.UTC(2026, 10, 24)
  const event = { id: 'evt', ruleId: 'rule', market: retired, time: tradeDate, condition: 'above',
    value: 125, threshold: 100, name: 'Old price event', message: '' }
  const saved = { desk, options, lists, [drawingKey]: drawing, alertHistory: [event],
    'instruments.twelvedata': [{}], 'stats.binance': {}, 'instruments.ecb': [{}],
    providerCredentials: { twelvedata: { apiKey: 'discard-test-secret' } }, providerNotes: {} }
  const storage = mockStorage(saved)
  expect(preferences()).not.toHaveProperty('providerCredentials')
  cleanMarketDataStorage()
  expect(storage[prefix + 'providerCredentials']).toBeUndefined()
  expect(preferences()).toMatchObject({ desk, lists, [drawingKey]: drawing, alertHistory: [event] })
  expect(Object.keys(preferences()).some((key) => /^(instruments|stats)\./.test(key))).toBe(false)
  const restored = parseBackup({ format: 'heartchart/1', preferences: saved, history: {} })
  expect(restored.preferences).not.toHaveProperty('providerCredentials')
  expect(restored.preferences).toMatchObject({ desk, lists, [drawingKey]: drawing, alertHistory: [event] })
  expect(parseOptions(restored.preferences.options)).toMatchObject({
    market: retired, enabled: { ecb: true }, defaultExchange: 'ecb',
  })
})

it('normalizes source values without filling omitted observations or rounding original decimals', () => {
  const csv = [head + ',TITLE',
    row('USD', '2026-11-25', '1.09350') + ',"Reference rate, US dollar"',
    row('USD', '2026-11-21', '') + ',Missing',
    row('USD', '2026-11-31', '1.05') + ',Invalid date',
    row('USD', '2026-11-20', '1.1000') + ',Valid',
    row('CAD', '2026-11-25', '1.50', 'OTHER') + ',Other series',
  ].join('\r\n')
  const points = parseEcbCsv(csv)
  expect(points.map(({ date, published, value }) => [date, published, value])).toEqual([
    ['2026-11-20', '1.1000', 1.1], ['2026-11-25', '1.09350', 1.0935],
  ])
  expect(points.some((point) => 'open' in point || 'volume' in point || 'buyVolume' in point)).toBe(false)
  expect(() => parseEcbCsv('error,body')).toThrow('unexpected')
})

it('discovers daily reference rates, uses dedicated history and never starts a candle or trade feed', async () => {
  const fetch = vi.fn(async (input: URL, _init: RequestInit) => new Response([
    head, row('USD', '2026-11-25', '1.09350'),
    ...(input.pathname.includes('D.USD') ? [row('USD', '2026-11-20', '1.1083')] : [row('JPY', '2026-11-25', '174.22')]),
  ].join('\n')))
  vi.stubGlobal('fetch', fetch)
  mockStorage({})
  const provider = providerFor('ecb') as EcbProvider
  const socket = vi.spyOn(provider, 'createFeed')
  const hub = new ExchangeHub({ enabled: ['ecb'] })
  await hub.discoverEnabled()
  const market = hub.instrument(rate)!
  expect(hub.instrumentList).toHaveLength(2)
  expect(hub.statsFor(rate)).toEqual({ price: 1.0935, updatedAt: Date.UTC(2026, 10, 25) })
  expect(market.reference).toBe(true)
  expect(market.listingExchange).toBeUndefined()
  expect(latencyOf(market)).toBe('eod')
  expect(supportsVolume(market)).toBe(false)
  expect(timeframeSource(market, '1w')).toBeUndefined()
  expect(filterInstruments(hub.instrumentList, { ...emptyFilters(), query: 'EUR/USD', latency: 'eod' })).toEqual([market])
  const series = await hub.referencePoints(rate, signal())
  expect(series).toHaveLength(2)
  expect(series.at(-1)).toMatchObject({ date: '2026-11-25', published: '1.09350' })
  expect((await hub.candles(rate, '1d', 0, 1, 1, signal())).candles).toEqual([])
  hub.subscribeCandles(rate, '1d', vi.fn())()
  hub.subscribeStats(rate, vi.fn())()
  hub.subscribeTrades(rate, vi.fn())()
  expect(socket).not.toHaveBeenCalled()
  expect(fetch.mock.calls.every(([, init]) => (init as RequestInit)?.credentials === 'omit')).toBe(true)
  expect(Object.keys(preferences())).toEqual([])
  hub.close()
})
