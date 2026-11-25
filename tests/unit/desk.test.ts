import { beforeEach, expect, it, vi, afterEach } from 'vitest'
import {
  defaultAppearance,
  parseAppearance,
  defaults,
} from '../../src/lib/studies'
import {
  changeLayout,
  validateDesk,
  globalDefaults,
  initialDesk,
  migrateOptions,
  migrateLists,
  snapshot,
  restore,
  type Desk,
} from '../../src/lib/desk'
import { migrateDrawingStorage, prefix } from '../../src/lib/storage'
import { legacyMarketKey } from '../../src/lib/exchanges/identity'

let store: Map<string, string>
beforeEach(() => {
  store = new Map()
  const storage = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'length') return store.size
        if (prop === 'getItem')
          return (key: string) => store.get(String(key)) ?? null
        if (prop === 'setItem')
          return (key: string, value: string) => store.set(String(key), String(value))
        if (prop === 'removeItem')
          return (key: string) => store.delete(String(key))
        if (prop === 'clear') return () => store.clear()
        if (prop === 'key') return (i: number) => [...store.keys()][i] ?? null
        return store.get(String(prop))
      },
      set(_target, prop, value) {
        store.set(String(prop), String(value))
        return true
      },
      deleteProperty(_target, prop) {
        store.delete(String(prop))
        return true
      },
      ownKeys() {
        return [...store.keys()]
      },
      getOwnPropertyDescriptor(_target, prop) {
        return {
          enumerable: true,
          configurable: true,
          value: store.get(String(prop)),
        }
      },
    },
  )
  vi.stubGlobal('localStorage', storage)
})
afterEach(() => vi.unstubAllGlobals())

function pane(market: string, id = 'main') {
  return {
    id,
    market,
    interval: '1h' as const,
    studies: defaults,
    appearance: defaultAppearance,
  }
}
function desk(panes: ReturnType<typeof pane>[] = [pane(legacyMarketKey('BTC'))]): Desk {
  return {
    active: 0,
    layout: panes.length === 1 ? 'single' : 'horizontal',
    linkMarket: false,
    linkTime: false,
    linkCross: false,
    linkRange: false,
    panes,
  }
}

it('gives each pane independent preferences and restores hidden slots', () => {
  const d = desk()
  const four = changeLayout(d, 'grid', globalDefaults)
  four.panes[1].studies[0].params[0] = 65
  expect(four.panes[0].studies[0].params[0]).toBe(20)
  expect(new Set(four.panes.map((p) => p.id)).size).toBe(4)
  expect(
    changeLayout(
      changeLayout(four, 'single', globalDefaults),
      'grid',
      globalDefaults,
    ).panes,
  ).toEqual(four.panes)
  expect(() => validateDesk({ ...d, active: 2 })).toThrow()
})
it('validates imported numeric and timezone settings', () => {
  expect(() => parseAppearance({ precision: -5 })).toThrow()
  expect(() => parseAppearance({ zone: 'wrong/zone' })).toThrow()
})
it('migrates legacy options and watchlists without losing Hyperliquid data', () => {
  const options = migrateOptions({ symbol: 'ETH', interval: '4h' })
  expect(options.market).toBe('hyperliquid:perp:ETH')
  expect(options.defaultExchange).toBe('hyperliquid')
  expect(options.enabled.hyperliquid).toBe(true)
  expect(options.interval).toBe('4h')
  const lists = migrateLists([
    { id: 'favorites', name: 'Favorites', symbols: ['BTC', 'ETH', 'BTC'] },
    { id: 'layer', name: 'Layer ones', symbols: ['SOL', 'okx:perp:SOL-USDT-SWAP'] },
  ])
  expect(lists[0].symbols).toEqual([
    'hyperliquid:perp:BTC',
    'hyperliquid:perp:ETH',
  ])
  expect(lists[1].symbols).toEqual([
    'hyperliquid:perp:SOL',
    'okx:perp:SOL-USDT-SWAP',
  ])
  const withoutHyperliquid = migrateOptions({
    defaultExchange: 'hyperliquid',
    enabled: {
      hyperliquid: false,
      binance: true,
      bybit: false,
      okx: false,
    },
  })
  expect(withoutHyperliquid.defaultExchange).toBe('binance')
})
it('migrates legacy pane symbols and preserves mixed-exchange layouts', () => {
  const legacy = desk([
    { ...pane('BTC'), symbol: 'BTC' },
    { ...pane('ETH', 'two'), symbol: 'ETH' },
  ] as never)
  const validated = validateDesk(legacy)
  expect(validated.panes.map((p) => p.market)).toEqual([
    'hyperliquid:perp:BTC',
    'hyperliquid:perp:ETH',
  ])
  expect('symbol' in validated.panes[0]).toBe(false)
  const mixed = validateDesk(
    desk([
      pane('binance:spot:BTCUSDT'),
      pane('bybit:perp:ETHUSDT', 'two'),
    ]),
  )
  expect(mixed.panes.map((p) => p.market)).toEqual([
    'binance:spot:BTCUSDT',
    'bybit:perp:ETHUSDT',
  ])
  const grid = changeLayout(mixed, 'grid', globalDefaults)
  expect(grid.panes).toHaveLength(4)
  expect(grid.panes[0].market).toBe('binance:spot:BTCUSDT')
  expect(grid.panes[2].market).toBe(globalDefaults.market)
})
it('copies legacy drawing blobs to market-scoped keys', () => {
  store.set(prefix + 'drawings.BTC', JSON.stringify([{ name: 'trendLine' }]))
  store.set(prefix + 'drawings.binance:spot:BTCUSDT', JSON.stringify([]))
  migrateDrawingStorage()
  expect(
    JSON.parse(store.get(prefix + 'drawings.hyperliquid:perp:BTC')!),
  ).toEqual([{ name: 'trendLine' }])
  expect(store.get(prefix + 'drawings.BTC')).toBeTruthy()
  expect(store.get(prefix + 'storageMigration')).toBe('2')
})
it('saves and restores drawings scoped to mixed markets', () => {
  store.set(
    prefix + 'pane.two.drawings.hyperliquid:perp:BTC',
    JSON.stringify([{ id: 'a', name: 'trendLine', points: [] }]),
  )
  const saved = snapshot(
    'Mixed',
    desk([
      pane('binance:spot:BTCUSDT'),
      pane('hyperliquid:perp:BTC', 'two'),
    ]),
    'favorites',
    true,
    300,
  )
  expect(saved.drawings['pane.two.drawings.hyperliquid:perp:BTC']).toBeTruthy()
  const restored = restore(saved)
  expect(restored.panes).toHaveLength(2)
  expect(
    store.get(
      prefix +
        'pane.saved-' +
        saved.id +
        '-1.drawings.hyperliquid:perp:BTC',
    ),
  ).toBeTruthy()
})
it('creates an initial desk for the configured market', () => {
  const options = { ...globalDefaults, market: 'okx:spot:BTC-USDT' }
  expect(initialDesk(options).panes[0].market).toBe('okx:spot:BTC-USDT')
})
