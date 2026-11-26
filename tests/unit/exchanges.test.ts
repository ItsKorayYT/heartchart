import { afterEach, describe, expect, it, vi } from 'vitest'
import { candleWindow, okxInterval, bybitInterval } from '../../src/lib/exchanges/common'
import { ExchangeHttp } from '../../src/lib/exchanges/http'
import {
  binanceIntervals,
  bybitIntervals,
  hyperliquidIntervals,
  okxIntervals,
} from '../../src/lib/exchanges/common'
import { mergeStats } from '../../src/lib/exchanges/hub'
import { BybitBook, OkxBook, patchLevels } from '../../src/lib/exchanges/book'
import {
  marketKey,
  parseMarketKey,
  migrateMarketKey,
  migrateDrawingKey,
  hyperliquidPerpKey,
} from '../../src/lib/exchanges/identity'
import { intervals, type Candle } from '../../src/lib/market'

afterEach(() => vi.unstubAllGlobals())

const json = (value: unknown) => Response.json(value)
const signal = () => new AbortController().signal

describe('identity', () => {
  it('prevents collisions between identical native symbols', () => {
    const keys = [
      marketKey('binance', 'spot', 'BTCUSDT'),
      marketKey('binance', 'perp', 'BTCUSDT'),
      marketKey('bybit', 'spot', 'BTCUSDT'),
      marketKey('bybit', 'perp', 'BTCUSDT'),
      marketKey('okx', 'spot', 'BTC-USDT'),
      marketKey('okx', 'perp', 'BTC-USDT-SWAP'),
      hyperliquidPerpKey('BTC'),
    ]
    expect(new Set(keys).size).toBe(keys.length)
    expect(parseMarketKey('okx:perp:BTC-USDT-SWAP')).toEqual({
      exchange: 'okx',
      type: 'perp',
      symbol: 'BTC-USDT-SWAP',
    })
    expect(parseMarketKey('not-a-market')).toBeNull()
  })
  it('migrates legacy bare Hyperliquid symbols in panes and drawing keys', () => {
    expect(migrateMarketKey('ETH')).toBe('hyperliquid:perp:ETH')
    expect(migrateMarketKey('hyperliquid:spot:HYPE/USDC')).toBe(
      'hyperliquid:spot:HYPE/USDC',
    )
    expect(migrateDrawingKey('drawings.ETH')).toBe(
      'drawings.hyperliquid:perp:ETH',
    )
    expect(migrateDrawingKey('pane.abc.drawings.BTC')).toBe(
      'pane.abc.drawings.hyperliquid:perp:BTC',
    )
    expect(migrateDrawingKey('drawings.binance:perp:BTCUSDT')).toBe(
      'drawings.binance:perp:BTCUSDT',
    )
  })
})

describe('historical pagination', () => {
  const step = 60000
  const build = (start: number, count: number): Candle[] =>
    Array.from({ length: count }, (_, i) => ({
      timestamp: start + i * step,
      open: 1,
      high: 1,
      low: 1,
      close: 1,
      volume: 1,
      trades: 1,
    }))
  it('pages forward, trims the window and probes older history', async () => {
    const start = 1_700_000_000_000
    const end = start + 359 * step
    const calls: number[] = []
    const page = await candleWindow({
      start,
      end,
      step,
      pageSize: 300,
      fetchPage: async (from, to, limit) => {
        calls.push(from)
        const count = Math.min(limit, Math.floor((to - from) / step) + 1)
        return count > 0 ? build(from, count) : []
      },
    })
    expect(page.candles).toHaveLength(360)
    expect(page.candles[0].timestamp).toBe(start)
    expect(page.candles.at(-1)!.timestamp).toBe(end)
    expect(page.hasMore).toBe(true)
    expect(calls.length).toBe(3)
  })
  it('reports no older history when the probe is empty', async () => {
    const start = 1_700_000_000_000
    const page = await candleWindow({
      start,
      end: start + 9 * step,
      step,
      pageSize: 500,
      fetchPage: async (from, to, limit) =>
        from < start
          ? []
          : build(from, Math.min(limit, Math.floor((to - from) / step) + 1)),
    })
    expect(page.candles).toHaveLength(10)
    expect(page.hasMore).toBe(false)
  })
})

describe('order book integrity', () => {
  it('applies Bybit snapshots and deltas and detects sequence gaps', () => {
    const book = new BybitBook()
    const snapshot = book.apply(
      'snapshot',
      {
        u: 10,
        seq: 100,
        b: [
          ['100', '1'],
          ['99', '1'],
        ],
        a: [['101', '1']],
      },
      1,
    )
    expect(snapshot.book?.bids[0].price).toBe(100)
    const update = book.apply(
      'delta',
      {
        u: 11,
        seq: 101,
        b: [['100', '0']],
        a: [['101', '2']],
      },
      2,
    )
    expect(update.book?.bids[0].price).toBe(99)
    expect(update.book?.asks[0].size).toBe(2)
    const outOfOrder = book.apply(
      'delta',
      { u: 11, seq: 101, b: [['100', '5']], a: [] },
      3,
    )
    expect(outOfOrder.book).toBeUndefined()
    const gap = book.apply(
      'delta',
      { u: 14, seq: 104, b: [], a: [] },
      4,
    )
    expect(gap.resync).toBe(true)
    expect(book.book).toBeUndefined()
  })
  it('validates OKX previous sequence ids and removes zero sizes', () => {
    const book = new OkxBook(0.01)
    const snap = book.snapshot({
      bids: [
        ['100', '2', '0', '1'],
        ['99', '3', '0', '1'],
      ],
      asks: [['101', '1', '0', '1']],
      seqId: 50,
      ts: '1',
    })
    expect(snap.book?.bids[0].size).toBeCloseTo(0.02)
    const update = book.update({
      bids: [['100', '0', '0', '0']],
      asks: [['101', '4', '0', '2']],
      seqId: 51,
      prevSeqId: 50,
      ts: '2',
    })
    expect(update.book?.bids).toHaveLength(1)
    expect(update.book?.asks[0].size).toBeCloseTo(0.04)
    expect(update.book?.asks[0].orders).toBe(2)
    expect(
      book.update({ bids: [], asks: [], seqId: 52, prevSeqId: 999 }),
    ).toEqual({ resync: true })
    expect(book.book).toBeUndefined()
  })
  it('sorts patched levels and preserves order counts', () => {
    const levels = patchLevels(
      [
        { price: 100, size: 1, orders: 3 },
        { price: 99, size: 1 },
      ],
      [['101', '2', '0', '4']],
      1,
      true,
    )
    expect(levels.map((l) => l.price)).toEqual([101, 100, 99])
    expect(levels[1].orders).toBe(3)
  })
})

describe('statistics merge', () => {
  it('never fabricates unavailable values and recomputes OI notional', () => {
    const merged = mergeStats(
      { price: 10, updatedAt: 1 },
      { markPrice: 12, openInterest: 5, updatedAt: 2 },
    )
    expect(merged.price).toBe(10)
    expect(merged.openInterestValue).toBe(60)
    expect(merged.fundingRate).toBeUndefined()
    expect(merged.updatedAt).toBe(2)
  })
})

describe('HTTP error handling', () => {
  it('honours Retry-After and reports rate limiting', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '7' },
        }),
      ),
    )
    const http = new ExchangeHttp('Test venue', 0)
    await expect(http.json('https://example.test', signal())).rejects.toThrow(
      /rate limited.*7s/i,
    )
    await expect(http.json('https://example.test', signal())).rejects.toThrow(
      /rate limited/i,
    )
  })
  it('turns network failures into a browser-access explanation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const http = new ExchangeHttp('Test venue', 0)
    await expect(http.json('https://example.test', signal())).rejects.toThrow(
      /unreachable|CORS/i,
    )
  })
})

describe('timeframe mapping', () => {
  it('exposes only supported timeframes per venue', () => {
    expect(bybitIntervals).not.toContain('8h')
    expect(bybitIntervals).not.toContain('3d')
    expect(okxIntervals).not.toContain('8h')
    expect(okxIntervals).toContain('3d')
    expect(hyperliquidIntervals).toHaveLength(intervals.length)
    expect(binanceIntervals).toEqual([...intervals, '6h'])
    expect(bybitInterval['6h']).toBe('360')
    expect(okxInterval['2d']).toBe('2D')
    expect(bybitInterval['1h']).toBe('60')
    expect(bybitInterval['1d']).toBe('D')
    expect(bybitInterval['8h']).toBeUndefined()
    expect(okxInterval['1h']).toBe('1H')
    expect(okxInterval['3d']).toBe('3D')
    expect(okxInterval['8h']).toBeUndefined()
  })
})
