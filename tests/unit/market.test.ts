import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  validCandle,
  mergeCandles,
  precision,
  intervals,
  intervalMs,
  type Candle,
} from '../../src/lib/market'
import { HyperliquidProvider } from '../../src/lib/exchanges/hyperliquid'
import { wilderAtr, sessionVwap } from '../../src/lib/calculations'
import type { Instrument } from '../../src/lib/exchanges/types'

const bar: Candle = {
  timestamp: 3600000,
  open: 100,
  high: 110,
  low: 90,
  close: 99,
  volume: 3,
  trades: 7,
}
const wire = {
  t: 3600000,
  T: 7199999,
  s: 'BTC',
  i: '1h',
  o: '100',
  h: '110',
  l: '90',
  c: '99',
  v: '3',
  n: 7,
}
afterEach(() => vi.unstubAllGlobals())

function hlFetch() {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body))
    if (body.type === 'metaAndAssetCtxs')
      return Response.json([
        {
          universe: [
            { name: 'OLD', isDelisted: true },
            { name: 'BTC', szDecimals: 5, maxLeverage: 40 },
          ],
        },
        [
          { markPx: '1' },
          {
            markPx: '100',
            midPx: '100',
            prevDayPx: '90',
            dayNtlVlm: '1000',
            dayBaseVlm: '10',
            funding: '0.0001',
            openInterest: '5',
            oraclePx: '99',
          },
        ],
      ])
    if (body.type === 'spotMetaAndAssetCtxs')
      return Response.json([
        {
          tokens: [
            { name: 'USDC', szDecimals: 8, index: 0 },
            { name: 'HYPE', szDecimals: 2, index: 1, fullName: 'Hyperliquid' },
          ],
          universe: [
            { name: '@1', tokens: [1, 0], index: 1, isCanonical: false },
          ],
        },
        [
          {
            coin: '@1',
            markPx: '57.5',
            midPx: '57.4',
            prevDayPx: '60',
            dayNtlVlm: '2000',
            dayBaseVlm: '35',
          },
        ],
      ])
    return Response.json([])
  })
}

describe('exchange adapter', () => {
  it('validates OHLC and rejects malformed candles', () => {
    expect(validCandle(bar)?.close).toBe(99)
    expect(validCandle({ ...bar, high: 80 })).toBeNull()
    expect(validCandle({ ...bar, low: Number.NaN })).toBeNull()
  })
  it('deduplicates, orders and preserves the most complete update', () => {
    const a = bar,
      b = { ...a, timestamp: a.timestamp + 3600000 }
    expect(mergeCandles([b, a], [{ ...a, trades: 5, close: 98 }])).toEqual([
      a,
      b,
    ])
  })
  it('discovers Hyperliquid perps and spot with unique identities', async () => {
    vi.stubGlobal('fetch', hlFetch())
    const provider = new HyperliquidProvider()
    const { instruments, stats } = await provider.discover(
      new AbortController().signal,
    )
    const perp = instruments.find((i) => i.type === 'perp')
    const spot = instruments.find((i) => i.type === 'spot')
    expect(perp?.key).toBe('hyperliquid:perp:BTC')
    expect(spot?.key).toBe('hyperliquid:spot:HYPE/USDC')
    expect(spot?.apiSymbol).toBe('@1')
    expect(stats[perp!.key].fundingRate).toBe(0.0001)
    expect(stats[spot!.key].quoteVolume24h).toBe(2000)
    expect(instruments.some((i) => i.base === 'OLD')).toBe(false)
  })
  it('isolates history by market, interval and end time', async () => {
    const provider = new HyperliquidProvider()
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if (body.type === 'candleSnapshot')
        return Response.json([
          wire,
          { ...wire, s: 'ETH' },
          { ...wire, i: '1d' },
          { ...wire, t: 8000000 },
        ])
      return Response.json([])
    })
    vi.stubGlobal('fetch', fetchMock)
    const instrument: Instrument = {
      key: 'hyperliquid:perp:BTC',
      exchange: 'hyperliquid',
      type: 'perp',
      symbol: 'BTC',
      base: 'BTC',
      quote: 'USD',
      display: 'BTC/USD',
      pricePrecision: -1,
      sizePrecision: 5,
      tickSize: 0,
      stepSize: 0.00001,
      contractSize: 1,
      timeframes: [...intervals],
    }
    const page = await provider.candles(
      {
        instrument,
        interval: '1h',
        start: 0,
        end: 7200000,
        limit: 10,
      },
      new AbortController().signal,
    )
    expect(page.candles).toEqual([bar])
    expect(page.hasMore).toBe(false)
  })
  it('uses five significant figures subject to perpetual decimal precision', () => {
    expect([
      precision(62000, 5),
      precision(90.123, 2),
      precision(0.00012, 2),
      precision(1.12, 5),
    ]).toEqual([0, 3, 4, 1])
    expect(intervals).toHaveLength(14)
    expect(intervalMs['1M']).toBeGreaterThan(intervalMs['1w'])
  })
})
describe('indicators', () => {
  it('seeds Wilder ATR with mean true range and then smooths gaps', () => {
    const rows = [
      { high: 11, low: 9, close: 10 },
      { high: 15, low: 12, close: 13 },
      { high: 16, low: 13, close: 15 },
    ]
    expect(wilderAtr(rows, 2)).toEqual([{}, { atr: 3.5 }, { atr: 3.25 }])
  })
  it('weights typical prices by base volume and resets at UTC midnight', () => {
    const b = (timestamp: number, p: number, volume: number) => ({
      timestamp,
      high: p,
      low: p,
      close: p,
      volume,
    })
    expect(
      sessionVwap([b(0, 10, 0), b(1, 10, 2), b(2, 20, 1), b(86400000, 50, 3)]),
    ).toEqual([{}, { vwap: 10 }, { vwap: 40 / 3 }, { vwap: 50 }])
  })
})
