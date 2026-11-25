import { describe, expect, it } from 'vitest'
import {
  parseSeries,
  parseTdTimestamp,
  statsFromQuote,
  twelveDataIntervals,
} from '../../src/lib/exchanges/twelvedata'
import {
  eodhdMarketKey,
  parseEodhdEod,
  parseEodhdIntraday,
  parseEodhdRealtime,
  statsFromEodhdRealtime,
} from '../../src/lib/exchanges/eodhd'
import { categoryToAssetClass } from '../../src/lib/exchanges/hyperliquid'
import { ExchangeHub } from '../../src/lib/exchanges/hub'
import { marketKey } from '../../src/lib/exchanges/identity'
import type { Instrument } from '../../src/lib/exchanges/types'
import { assetClassOf } from '../../src/lib/exchanges/types'

describe('Twelve Data normalization', () => {
  it('parses daily and intraday timestamps as UTC', () => {
    expect(parseTdTimestamp('2026-11-25')).toBe(Date.UTC(2026, 10, 25))
    expect(parseTdTimestamp('2026-11-25 14:30:00')).toBe(
      Date.UTC(2026, 10, 25, 14, 30),
    )
    expect(parseTdTimestamp('not a date')).toBeUndefined()
  })

  it('normalizes a time_series payload and never invents missing volume', () => {
    const candles = parseSeries(
      {
        meta: { symbol: 'AAPL', interval: '1day', exchange_timezone: 'America/New_York' },
        values: [
          { datetime: '2026-11-24', open: '100', high: '102', low: '99', close: '101', volume: '1000' },
          // Cash indices / FX references may omit volume.
          { datetime: '2026-11-25', open: '101', high: '103', low: '100', close: '102' },
          { datetime: 'bad', open: '1', high: '1', low: '1', close: '1', volume: '1' },
        ],
      },
      86_400_000,
    )
    expect(candles).toHaveLength(2)
    expect(candles[0].timestamp).toBe(Date.UTC(2026, 10, 24))
    expect(candles[0].volume).toBe(1000)
    expect(candles[1].volume).toBe(0)
  })

  it('maps quote payloads to market statistics', () => {
    const stats = statsFromQuote({
      symbol: 'AAPL',
      close: '102.5',
      previous_close: '100',
      high: '103',
      low: '99',
      volume: '123456',
      percent_change: '2.5',
      timestamp: 1795634400,
    })
    expect(stats?.price).toBe(102.5)
    expect(stats?.prevDayPrice).toBe(100)
    expect(stats?.high24h).toBe(103)
    expect(stats?.low24h).toBe(99)
    expect(stats?.baseVolume24h).toBe(123456)
    expect(stats?.changePct).toBe(2.5)
    expect(stats?.updatedAt).toBe(1795634400 * 1000)
  })

  it('declares the documented native intervals', () => {
    expect(twelveDataIntervals).toContain('1h')
    expect(twelveDataIntervals).toContain('1d')
    expect(twelveDataIntervals).toContain('1M')
  })
})

describe('EODHD fixture-tested normalization (proxy required)', () => {
  it('parses end-of-day rows without using adjusted_close as the price', () => {
    const candles = parseEodhdEod([
      { date: '2026-11-24', open: 100, high: 102, low: 99, close: 101, adjusted_close: 90, volume: 5000 },
      { date: '2026-11-25', open: 101, high: 103, low: 100, close: 102, adjusted_close: 91, volume: 5001 },
    ])
    expect(candles).toHaveLength(2)
    expect(candles[0].close).toBe(101)
    expect(candles[0].volume).toBe(5000)
  })

  it('parses intraday rows from seconds and offsets', () => {
    const candles = parseEodhdIntraday([
      { timestamp: 1795634400, open: 100, high: 101, low: 99, close: 100.5, volume: 10 },
    ])
    expect(candles[0].timestamp).toBe(1795634400 * 1000)
    expect(candles[0].close).toBe(100.5)
  })

  it('parses the real-time snapshot', () => {
    const stats = statsFromEodhdRealtime({
      code: 'AAPL.US',
      timestamp: 1795634400,
      open: 100,
      high: 103,
      low: 99,
      close: 102,
      volume: 12345,
      previousClose: 100.5,
      change_p: 1.49,
    })
    expect(stats?.price).toBe(102)
    expect(stats?.prevDayPrice).toBe(100.5)
    expect(stats?.changePct).toBe(1.49)
    expect(stats?.updatedAt).toBe(1795634400 * 1000)
  })

  it('builds documented EODHD symbol ids', () => {
    expect(eodhdMarketKey('stock', 'AAPL', 'US')).toBe('eodhd:stock:AAPL.US')
    expect(eodhdMarketKey('stock', 'SAP', 'XETRA')).toBe('eodhd:stock:SAP.XETRA')
    expect(eodhdMarketKey('forex', 'EURUSD', 'FX')).toBe('eodhd:forex:EURUSD.FX')
  })
})

describe('HIP-3 venue categories', () => {
  it('maps Hyperliquid perpCategories to asset classes', () => {
    expect(categoryToAssetClass('stocks')).toBe('equity')
    expect(categoryToAssetClass('FX')).toBe('forex')
    expect(categoryToAssetClass('commodities')).toBe('commodity')
    expect(categoryToAssetClass('indices')).toBe('index')
    expect(categoryToAssetClass('crypto')).toBe('crypto')
    expect(categoryToAssetClass('rates')).toBeUndefined()
    expect(categoryToAssetClass('unknown-category')).toBeUndefined()
  })
})

describe('hub registration of provider-resolved instruments', () => {
  const resolved: Instrument = {
    key: marketKey('twelvedata', 'stock', 'AAPL:XNGS'),
    exchange: 'twelvedata',
    type: 'stock',
    symbol: 'AAPL',
    base: 'AAPL',
    quote: 'USD',
    display: 'AAPL',
    name: 'Apple Inc.',
    pricePrecision: -1,
    sizePrecision: 0,
    tickSize: 0,
    stepSize: 0,
    contractSize: 1,
    timeframes: ['1h', '1d'],
    assetClass: 'equity',
    mic: 'XNGS',
    listingExchange: 'NASDAQ',
    country: 'United States',
    currency: 'USD',
    latency: 'delayed',
    sessionId: 'us-equity',
  }

  it('indexes an on-demand instrument and hides it when disabled', () => {
    const hub = new ExchangeHub({ enabled: ['twelvedata'] })
    hub.registerInstrument(resolved)
    expect(hub.instrumentList.some((row) => row.key === resolved.key)).toBe(true)
    expect(hub.instrument(resolved.key)?.listingExchange).toBe('NASDAQ')
    expect(hub.latencyFor(resolved)).toBe('delayed')
    expect(assetClassOf(resolved)).toBe('equity')
    hub.configure([])
    expect(hub.instrumentList.some((row) => row.key === resolved.key)).toBe(false)
  })

  it('keeps registered instruments across a discovery refresh payload', async () => {
    const hub = new ExchangeHub({ enabled: ['twelvedata'] })
    hub.registerInstrument(resolved)
    const original = hub.providers.twelvedata
    hub.providers.twelvedata = {
      ...original,
      discover: async () => ({ instruments: [], stats: {} }),
      createFeed: original.createFeed.bind(original),
    }
    await hub.discover('twelvedata', true)
    expect(hub.instrument(resolved.key)?.key).toBe(resolved.key)
  })
})
