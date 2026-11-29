import { describe, expect, it } from 'vitest'
import {
  emptyFilters,
  filterInstruments,
  latencyOf,
  mergeSearchResults,
  searchFacets,
  searchText,
} from '../../src/lib/global-search'
import { marketKey } from '../../src/lib/exchanges/identity'
import type { Instrument } from '../../src/lib/exchanges/types'

const instrument = (overrides: Partial<Instrument>): Instrument => ({
  key: 'x',
  exchange: 'hyperliquid',
  type: 'perp',
  symbol: 'BTC',
  base: 'BTC',
  quote: 'USD',
  display: 'BTC/USD',
  pricePrecision: -1,
  sizePrecision: 3,
  tickSize: 0,
  stepSize: 0.001,
  contractSize: 1,
  timeframes: ['1h'],
  ...overrides,
})

const catalogue: Instrument[] = [
  instrument({
    key: marketKey('hyperliquid', 'perp', 'BTC'),
    exchange: 'hyperliquid',
    type: 'perp',
    symbol: 'BTC',
    base: 'BTC',
    display: 'BTC/USD',
    name: 'Bitcoin perpetual',
    assetClass: 'crypto',
    latency: 'realtime',
    currency: 'USD',
    country: 'Decentralised',
  }),
  instrument({
    key: marketKey('twelvedata', 'stock', 'AAPL:XNAS'),
    exchange: 'twelvedata',
    type: 'stock',
    symbol: 'AAPL:XNAS',
    base: 'AAPL',
    display: 'AAPL',
    name: 'Apple Inc',
    assetClass: 'equity',
    latency: 'delayed',
    currency: 'USD',
    country: 'US',
    mic: 'XNAS',
    listingExchange: 'NASDAQ',
    isin: 'US0378331005',
  }),
  instrument({
    key: marketKey('twelvedata', 'stock', 'AAPL:XETR'),
    exchange: 'twelvedata',
    type: 'stock',
    symbol: 'AAPL:XETR',
    base: 'AAPL',
    display: 'AAPL',
    name: 'Apple Inc',
    assetClass: 'equity',
    latency: 'delayed',
    currency: 'EUR',
    country: 'DE',
    mic: 'XETR',
    listingExchange: 'Xetra',
  }),
  instrument({
    key: marketKey('twelvedata', 'futures', 'GC'),
    exchange: 'twelvedata',
    type: 'futures',
    symbol: 'GC',
    base: 'GC',
    display: 'GC',
    name: 'COMEX Gold futures',
    assetClass: 'futures',
    latency: 'delayed',
    currency: 'USD',
    country: 'US',
    underlying: 'GOLD',
  }),
  instrument({
    key: marketKey('hyperliquid', 'perp', 'xyz:TSLA'),
    exchange: 'hyperliquid',
    type: 'perp',
    symbol: 'xyz:TSLA',
    base: 'TSLA',
    display: 'TSLA/USD',
    name: 'Tesla · XYZ HIP-3 perpetual',
    assetClass: 'crypto',
    linkedAssetClass: 'equity',
    latency: 'realtime',
    currency: 'USD',
  }),
  instrument({
    key: marketKey('eodhd', 'forex', 'EURUSD'),
    exchange: 'eodhd',
    type: 'forex',
    symbol: 'EURUSD',
    base: 'EUR',
    quote: 'USD',
    display: 'EUR/USD',
    assetClass: 'forex',
    latency: 'eod',
    currency: 'USD',
    country: 'FX',
  }),
]

const enabled = {
  hyperliquid: true,
  binance: true,
  bybit: true,
  okx: true,
  coinbase: true,
  kraken: true,
  'kraken-futures': true,
  bitget: true,
  gate: true,
  mexc: true,
  kucoin: true,
  'kucoin-futures': true,
  deribit: true,
  cryptocom: true,
  bitfinex: true,
  twelvedata: true,
  eodhd: false,
}

describe('global market search', () => {
  it('indexes ticker, name, ISIN, venue and provider', () => {
    const text = searchText(catalogue[1])
    expect(text).toContain('aapl')
    expect(text).toContain('apple inc')
    expect(text).toContain('us0378331005')
    expect(text).toContain('nasdaq')
    expect(text).toContain('twelve data')
  })

  it('filters by asset class, type, provider, country, currency and latency', () => {
    const base = emptyFilters()
    const run = (patch: Partial<typeof base>) =>
      filterInstruments(catalogue, { ...base, ...patch }, { enabled })
    expect(run({ assetClass: 'equity' }).map((row) => row.key)).toEqual([
      marketKey('twelvedata', 'stock', 'AAPL:XNAS'),
      marketKey('twelvedata', 'stock', 'AAPL:XETR'),
    ])
    expect(run({ type: 'futures' })).toHaveLength(1)
    expect(run({ provider: 'hyperliquid' })).toHaveLength(2)
    expect(run({ country: 'DE' })).toHaveLength(1)
    expect(run({ currency: 'EUR' })).toHaveLength(1)
    expect(run({ latency: 'delayed' })).toHaveLength(3)
  })

  it('respects disabled providers and favorites', () => {
    const filtered = filterInstruments(
      catalogue,
      { ...emptyFilters(), favoritesOnly: true },
      { enabled, favorites: [marketKey('hyperliquid', 'perp', 'BTC')] },
    )
    expect(filtered).toHaveLength(1)
    const eodhd = filterInstruments(
      catalogue,
      { ...emptyFilters(), provider: 'eodhd' },
      { enabled },
    )
    expect(eodhd).toHaveLength(0)
  })

  it('ranks exact symbol matches first', () => {
    const rows = filterInstruments(
      catalogue,
      { ...emptyFilters(), query: 'aapl' },
      { enabled },
    )
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.base === 'AAPL')).toBe(true)
  })

  it('sorts the entire symbol list before paging and puts missing quotes last', () => {
    const [btc, apple, other] = catalogue
    const stats = {
      [btc.key]: { markPrice: 90, prevDayPrice: 100, quoteVolume24h: 150, updatedAt: 0 },
      [apple.key]: { changePct: 3, quoteVolume24h: 75, updatedAt: 0 },
    }
    const rows = [other, apple, btc]
    const sorted = (order: 'volume' | 'losers' | 'gainers') =>
      filterInstruments(rows, emptyFilters(), { order, stats, limit: 2 })
    expect(sorted('volume')).toEqual([btc, apple])
    expect(sorted('gainers')).toEqual([apple, btc])
    expect(sorted('losers')).toEqual([btc, apple])
  })

  it('searches linked perps by name without claiming the underlying listing', () => {
    const rows = filterInstruments(
      catalogue,
      { ...emptyFilters(), query: 'tesla' },
      { enabled },
    )
    expect(rows).toHaveLength(1)
    expect(rows[0].key).toBe(marketKey('hyperliquid', 'perp', 'xyz:TSLA'))
    expect(rows[0].assetClass).toBe('crypto')
    expect(rows[0].linkedAssetClass).toBe('equity')
  })

  it('reports the declared data latency', () => {
    expect(latencyOf(catalogue[1])).toBe('delayed')
    expect(latencyOf(catalogue[5])).toBe('eod')
  })

  it('builds facets from the loaded catalogue', () => {
    const facets = searchFacets(catalogue)
    expect(facets.countries).toEqual(['DE', 'Decentralised', 'FX', 'US'])
    expect(facets.currencies).toEqual(['EUR', 'USD'])
    expect(facets.providers).toContain('hyperliquid')
    expect(facets.assetClasses).toContain('equity')
  })

  it('merges provider-side results without duplicating keys', () => {
    const remote = [catalogue[0], catalogue[1]]
    const merged = mergeSearchResults([catalogue[0]], remote, { limit: 10 })
    expect(merged).toHaveLength(2)
    expect(new Set(merged.map((row) => row.key)).size).toBe(2)
  })
})
