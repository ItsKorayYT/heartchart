import { describe, expect, it } from 'vitest'
import {
  assetClassOf,
  exchangeIds,
  marketTypes,
  type Instrument,
} from '../../src/lib/exchanges/types'
import {
  assetClassLabel,
  exchangeMeta,
  hyperliquidPerpKey,
  isMarketKey,
  isSyntheticKey,
  marketExchange,
  marketKey,
  marketLabel,
  marketSymbol,
  marketType,
  marketTypeLabel,
  migrateDrawingKey,
  migrateMarketKey,
  parseMarketKey,
} from '../../src/lib/exchanges/identity'
import { classifyLinkedAsset } from '../../src/lib/exchanges/linked-assets'

describe('provider registry metadata', () => {
  it('describes every provider id', () => {
    for (const id of exchangeIds) {
      const meta = exchangeMeta[id]
      expect(meta.label.length).toBeGreaterThan(0)
      if (id === 'ecb') expect(meta.docs).toMatch(/^https:\/\//)
      expect(meta.color).toMatch(/^#[0-9a-f]{6}$/i)
      expect(meta.assetClasses.length).toBeGreaterThan(0)
    }
  })

  it('keeps the original four crypto market keys byte-for-byte stable', () => {
    expect(hyperliquidPerpKey('BTC')).toBe('hyperliquid:perp:BTC')
    expect(marketKey('binance', 'spot', 'BTCUSDT')).toBe(
      'binance:spot:BTCUSDT',
    )
    expect(marketKey('bybit', 'perp', 'BTCUSDT')).toBe('bybit:perp:BTCUSDT')
    expect(marketKey('okx', 'spot', 'BTC-USDT')).toBe('okx:spot:BTC-USDT')
  })
})

describe('market identity', () => {
  it('parses every provider and instrument type', () => {
    const sample: [string, string, string][] = [
      ['coinbase:spot:BTC-USD', 'coinbase', 'spot'],
      ['kraken:spot:XBTUSD', 'kraken', 'spot'],
      ['kraken-futures:perp:PF_XBTUSD', 'kraken-futures', 'perp'],
      ['bitget:perp:BTCUSDT', 'bitget', 'perp'],
      ['gate:spot:BTC_USDT', 'gate', 'spot'],
      ['mexc:perp:BTC_USDT', 'mexc', 'perp'],
      ['kucoin:spot:BTC-USDT', 'kucoin', 'spot'],
      ['kucoin-futures:perp:XBTUSDTM', 'kucoin-futures', 'perp'],
      ['deribit:perp:BTC-PERPETUAL', 'deribit', 'perp'],
      ['cryptocom:spot:BTC_USDT', 'cryptocom', 'spot'],
      ['bitfinex:spot:tBTCUSD', 'bitfinex', 'spot'],
      ['twelvedata:stock:AAPL:XNAS', 'twelvedata', 'stock'],
      ['eodhd:etf:SPY:US', 'eodhd', 'etf'],
    ]
    for (const [key, exchange, type] of sample) {
      const parsed = parseMarketKey(key)
      expect(parsed).not.toBeNull()
      expect(parsed?.exchange).toBe(exchange)
      expect(parsed?.type).toBe(type)
      expect(isMarketKey(key)).toBe(true)
    }
  })

  it('preserves namespace-qualified HIP-3 coin ids', () => {
    const key = marketKey('hyperliquid', 'perp', 'xyz:TSLA')
    expect(key).toBe('hyperliquid:perp:xyz:TSLA')
    expect(parseMarketKey(key)?.symbol).toBe('xyz:TSLA')
    expect(marketSymbol(key)).toBe('xyz:TSLA')
    expect(marketExchange(key)).toBe('hyperliquid')
    expect(marketType(key)).toBe('perp')
  })

  it('accepts every declared instrument type', () => {
    for (const type of marketTypes)
      expect(parseMarketKey('twelvedata:' + type + ':X')?.type).toBe(type)
  })

  it('rejects malformed and unknown provider keys', () => {
    for (const value of ['', 'BTC', 'foo:spot:BTC', 'hyperliquid:option:BTC', null, 5, {}])
      expect(parseMarketKey(value)).toBeNull()
    expect(isMarketKey('foo:spot:BTC')).toBe(false)
    expect(isSyntheticKey('synthetic:not-a-uuid')).toBe(false)
  })

  it('migrates legacy bare Hyperliquid symbols without changing new keys', () => {
    expect(migrateMarketKey('BTC')).toBe('hyperliquid:perp:BTC')
    expect(migrateMarketKey('coinbase:spot:BTC-USD')).toBe(
      'coinbase:spot:BTC-USD',
    )
    expect(migrateMarketKey('  ETH  ')).toBe('hyperliquid:perp:ETH')
    expect(migrateMarketKey(null)).toBeNull()
  })

  it('migrates legacy drawing keys', () => {
    expect(migrateDrawingKey('drawings.BTC')).toBe('drawings.hyperliquid:perp:BTC')
    expect(
      migrateDrawingKey('pane.main.drawings.coinbase:spot:BTC-USD'),
    ).toBe('pane.main.drawings.coinbase:spot:BTC-USD')
  })

  it('distinguishes listings of the same underlying', () => {
    const keys = [
      marketKey('twelvedata', 'stock', 'AAPL:XNAS'),
      marketKey('twelvedata', 'stock', 'AAPL:XETR'),
      marketKey('twelvedata', 'stock', 'AAPL:XGEX'),
      marketKey('hyperliquid', 'perp', 'xyz:AAPL'),
      marketKey('twelvedata', 'commodity', 'XAU/USD'),
      marketKey('twelvedata', 'futures', 'GC'),
      marketKey('hyperliquid', 'perp', 'xyz:GOLD'),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(marketLabel(keys[0])).toContain('Twelve Data')
    expect(marketLabel(keys[3])).toContain('Hyperliquid')
  })

  it('labels types and asset classes', () => {
    expect(marketTypeLabel('perp')).toBe('perpetual')
    expect(marketTypeLabel('index')).toBe('index')
    expect(assetClassLabel('equity')).toBe('Stocks')
    expect(assetClassLabel(undefined)).toBe('Market')
  })

  it('infers asset classes for legacy crypto records', () => {
    const legacy = {
      exchange: 'binance',
      type: 'spot',
    } as Instrument
    expect(assetClassOf(legacy)).toBe('crypto')
    expect(assetClassOf({ ...legacy, type: 'stock' })).toBe('equity')
    expect(assetClassOf({ ...legacy, type: 'futures' })).toBe('futures')
    expect(
      assetClassOf({ ...legacy, type: 'perp', assetClass: 'crypto' }),
    ).toBe('crypto')
  })
})

describe('linked derivative classification (HIP-3)', () => {
  it('classifies known underlyings conservatively', () => {
    expect(classifyLinkedAsset('xyz:TSLA')).toEqual({
      assetClass: 'equity',
      label: 'equity',
      underlying: 'TSLA',
    })
    expect(classifyLinkedAsset('xyz:GOLD').assetClass).toBe('commodity')
    expect(classifyLinkedAsset('xyz:BRENTOIL').assetClass).toBe('commodity')
    expect(classifyLinkedAsset('xyz:XYZ100').assetClass).toBe('index')
    expect(classifyLinkedAsset('xyz:EUR').assetClass).toBe('forex')
  })

  it('does not guess when the underlying is not classified', () => {
    expect(classifyLinkedAsset('abc:WEIRDASSET').assetClass).toBe('unknown')
    expect(classifyLinkedAsset('abc:WEIRDASSET').label).toBe(
      'unspecified asset',
    )
  })

  it('keeps a HIP-3 perp a crypto-venue derivative, not the underlying', () => {
    const instrument: Instrument = {
      key: marketKey('hyperliquid', 'perp', 'xyz:TSLA'),
      exchange: 'hyperliquid',
      type: 'perp',
      symbol: 'xyz:TSLA',
      base: 'TSLA',
      quote: 'USD',
      display: 'TSLA/USD',
      pricePrecision: -1,
      sizePrecision: 3,
      tickSize: 0,
      stepSize: 0.001,
      contractSize: 1,
      timeframes: ['1h'],
      assetClass: 'crypto',
      derivative: true,
      linkedAssetClass: 'equity',
      underlying: 'TSLA',
    }
    expect(assetClassOf(instrument)).toBe('crypto')
    expect(instrument.linkedAssetClass).toBe('equity')
    expect(instrument.key).not.toBe(marketKey('twelvedata', 'stock', 'AAPL:XNAS'))
  })
})
