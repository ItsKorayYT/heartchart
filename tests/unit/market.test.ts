import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  toCandle,
  mergeCandles,
  precision,
  intervals,
  hyperliquid,
  type WireCandle,
} from '../../src/lib/market'
import { wilderAtr, sessionVwap } from '../../src/lib/calculations'
const wire: WireCandle = {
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
describe('exchange adapter', () => {
  it('validates OHLC and rejects malformed candles', () => {
    expect(toCandle(wire)?.close).toBe(99)
    expect(toCandle({ ...wire, h: '80' })).toBeNull()
    expect(toCandle({ ...wire, l: 'NaN' })).toBeNull()
  })
  it('deduplicates, orders and preserves the most complete update', () => {
    const a = toCandle(wire)!,
      b = { ...a, timestamp: a.timestamp + 3600000 }
    expect(mergeCandles([b, a], [{ ...a, trades: 5, close: 98 }])).toEqual([
      a,
      b,
    ])
  })
  it('aligns contexts before excluding delisted markets', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json([
          {
            universe: [
              { name: 'OLD', isDelisted: true },
              { name: 'BTC', szDecimals: 5, maxLeverage: 40 },
            ],
          },
          [{ markPx: '1' }, { markPx: '100' }],
        ]),
      ),
    )
    const [m] = await hyperliquid.markets(new AbortController().signal)
    expect([m.symbol, m.context.markPx, m.sizeDecimals]).toEqual([
      'BTC',
      '100',
      5,
    ])
  })
  it('isolates history by market, interval and end time', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json([
            wire,
            { ...wire, s: 'ETH' },
            { ...wire, i: '1d' },
            { ...wire, t: 8000000 },
          ]),
        ),
    )
    expect(
      await hyperliquid.candles(
        'BTC',
        '1h',
        0,
        7200000,
        new AbortController().signal,
      ),
    ).toEqual([toCandle(wire)])
  })
  it('uses five significant figures subject to perpetual decimal precision', () => {
    expect([
      precision(62000, 5),
      precision(90.123, 2),
      precision(0.00012, 2),
      precision(1.12, 5),
    ]).toEqual([0, 3, 4, 1])
    expect(intervals).toHaveLength(14)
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
