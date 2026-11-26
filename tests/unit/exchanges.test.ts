import { afterEach, describe, expect, it, vi } from 'vitest'
import { BinanceProvider } from '../../src/lib/exchanges/binance'
import { BybitProvider } from '../../src/lib/exchanges/bybit'
import { OkxProvider } from '../../src/lib/exchanges/okx'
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

function binanceFetch() {
  const spotInfo = {
    symbols: [
      {
        symbol: 'BTCUSDT',
        status: 'TRADING',
        baseAsset: 'BTC',
        quoteAsset: 'USDT',
        isSpotTradingAllowed: true,
        filters: [
          { filterType: 'PRICE_FILTER', tickSize: '0.01' },
          { filterType: 'LOT_SIZE', stepSize: '0.00001' },
          { filterType: 'NOTIONAL', minNotional: '5' },
        ],
      },
      {
        symbol: 'ETHBTC',
        status: 'TRADING',
        baseAsset: 'ETH',
        quoteAsset: 'BTC',
        filters: [],
      },
      {
        symbol: 'OLDUSDT',
        status: 'BREAK',
        baseAsset: 'OLD',
        quoteAsset: 'USDT',
        filters: [],
      },
    ],
  }
  const futuresInfo = {
    symbols: [
      {
        symbol: 'BTCUSDT',
        contractType: 'PERPETUAL',
        status: 'TRADING',
        baseAsset: 'BTC',
        quoteAsset: 'USDT',
        marginAsset: 'USDT',
        pricePrecision: 2,
        quantityPrecision: 3,
        filters: [
          { filterType: 'PRICE_FILTER', tickSize: '0.10' },
          { filterType: 'LOT_SIZE', stepSize: '0.001' },
          { filterType: 'MIN_NOTIONAL', notional: '5' },
        ],
      },
      {
        symbol: 'BTCUSDC',
        contractType: 'PERPETUAL',
        status: 'TRADING',
        baseAsset: 'BTC',
        quoteAsset: 'USDC',
        marginAsset: 'USDC',
        pricePrecision: 2,
        quantityPrecision: 3,
        filters: [],
      },
      {
        symbol: 'TSLAUSDT',
        contractType: 'TRADIFI_PERPETUAL',
        status: 'TRADING',
        baseAsset: 'TSLA',
        quoteAsset: 'USDT',
        marginAsset: 'USDT',
        pricePrecision: 2,
        quantityPrecision: 3,
        filters: [],
      },
    ],
  }
  const spotTicker = [
    {
      symbol: 'BTCUSDT',
      lastPrice: '60000',
      openPrice: '59000',
      volume: '100',
      quoteVolume: '6000000',
      priceChangePercent: '1.69',
    },
  ]
  const futuresTicker = [
    {
      symbol: 'BTCUSDT',
      lastPrice: '60100',
      openPrice: '59000',
      volume: '200',
      quoteVolume: '12000000',
      priceChangePercent: '1.86',
    },
  ]
  return vi.fn(async (url: string) => {
    if (url.includes('/api/v3/exchangeInfo')) return json(spotInfo)
    if (url.includes('/fapi/v1/exchangeInfo')) return json(futuresInfo)
    if (url.includes('/api/v3/ticker/24hr')) return json(spotTicker)
    if (url.includes('/fapi/v1/ticker/24hr')) return json(futuresTicker)
    if (url.includes('/fapi/v1/premiumIndex'))
      return json([
        {
          symbol: 'BTCUSDT',
          markPrice: '60050',
          indexPrice: '60040',
          lastFundingRate: '0.0002',
          nextFundingTime: 1,
        },
      ])
    if (url.includes('/fapi/v1/fundingInfo'))
      return json([{ symbol: 'BTCUSDT', fundingIntervalHours: 4 }])
    return json([])
  })
}

describe('Binance normalization', () => {
  it('discovers USDT spot and USDT-M perpetuals with distinct identities', async () => {
    vi.stubGlobal('fetch', binanceFetch())
    const provider = new BinanceProvider()
    const { instruments, stats } = await provider.discover(signal())
    expect(instruments.map((i) => i.key).sort()).toEqual([
      'binance:perp:BTCUSDT',
      'binance:spot:BTCUSDT',
    ])
    const spot = instruments.find((i) => i.type === 'spot')!
    const perp = instruments.find((i) => i.type === 'perp')!
    expect(spot.pricePrecision).toBe(2)
    expect(spot.sizePrecision).toBe(5)
    expect(perp.pricePrecision).toBe(2)
    expect(perp.sizePrecision).toBe(3)
    expect(perp.fundingIntervalHours).toBe(4)
    expect(perp.contractSize).toBe(1)
    expect(stats[perp.key].fundingRate).toBe(0.0002)
    expect(stats[spot.key].quoteVolume24h).toBe(6000000)
  })
})

function bybitFetch() {
  return vi.fn(async (url: string) => {
    if (url.includes('/instruments-info') && url.includes('category=spot'))
      return json({
        retCode: 0,
        retMsg: 'OK',
        result: {
          list: [
            {
              symbol: 'BTCUSDT',
              baseCoin: 'BTC',
              quoteCoin: 'USDT',
              status: 'Trading',
              lotSizeFilter: {
                basePrecision: '0.000001',
                minOrderAmt: '5',
              },
              priceFilter: { tickSize: '0.1' },
            },
          ],
        },
      })
    if (url.includes('/instruments-info'))
      return json({
        retCode: 0,
        retMsg: 'OK',
        result: {
          list: [
            {
              symbol: 'BTCUSDT',
              contractType: 'LinearPerpetual',
              status: 'Trading',
              baseCoin: 'BTC',
              quoteCoin: 'USDT',
              priceScale: '2',
              leverageFilter: { maxLeverage: '150' },
              priceFilter: { tickSize: '0.10' },
              lotSizeFilter: { qtyStep: '0.001', minNotionalValue: '5' },
              fundingInterval: 480,
            },
          ],
        },
      })
    if (url.includes('/tickers') && url.includes('category=spot'))
      return json({
        retCode: 0,
        retMsg: 'OK',
        result: {
          list: [
            {
              symbol: 'BTCUSDT',
              lastPrice: '60000',
              prevPrice24h: '59000',
              price24hPcnt: '0.0169',
              volume24h: '100',
              turnover24h: '6000000',
            },
          ],
        },
      })
    if (url.includes('/tickers'))
      return json({
        retCode: 0,
        retMsg: 'OK',
        result: {
          list: [
            {
              symbol: 'BTCUSDT',
              lastPrice: '60100',
              markPrice: '60150',
              indexPrice: '60140',
              prevPrice24h: '59000',
              price24hPcnt: '0.0186',
              volume24h: '200',
              turnover24h: '12000000',
              openInterest: '500',
              openInterestValue: '30000000',
              fundingRate: '0.0001',
              fundingIntervalHour: '8',
            },
          ],
        },
      })
    return json({ retCode: 0, retMsg: 'OK', result: { list: [] } })
  })
}

describe('Bybit normalization', () => {
  it('normalizes spot and linear contracts with funding and open interest', async () => {
    vi.stubGlobal('fetch', bybitFetch())
    const provider = new BybitProvider()
    const { instruments, stats } = await provider.discover(signal())
    const spot = instruments.find((i) => i.type === 'spot')!
    const perp = instruments.find((i) => i.type === 'perp')!
    expect(spot.key).toBe('bybit:spot:BTCUSDT')
    expect(perp.key).toBe('bybit:perp:BTCUSDT')
    expect(perp.maxLeverage).toBe(150)
    expect(perp.fundingIntervalHours).toBe(8)
    expect(perp.timeframes).not.toContain('8h')
    expect(perp.timeframes).not.toContain('3d')
    expect(stats[perp.key].openInterest).toBe(500)
    expect(stats[perp.key].openInterestValue).toBe(30000000)
    expect(stats[spot.key].changePct).toBeCloseTo(1.69)
  })
})

function okxFetch(rows: string[][]) {
  return vi.fn(async (url: string) => {
    if (url.includes('/public/instruments') && url.includes('instType=SPOT'))
      return json({
        code: '0',
        msg: '',
        data: [
          {
            instId: 'BTC-USDT',
            instType: 'SPOT',
            state: 'live',
            baseCcy: 'BTC',
            quoteCcy: 'USDT',
            tickSz: '0.1',
            lotSz: '0.00000001',
            minSz: '0.00001',
          },
        ],
      })
    if (url.includes('/public/instruments'))
      return json({
        code: '0',
        msg: '',
        data: [
          {
            instId: 'BTC-USDT-SWAP',
            instType: 'SWAP',
            state: 'live',
            ctType: 'linear',
            settleCcy: 'USDT',
            ctVal: '0.01',
            ctValCcy: 'BTC',
            tickSz: '0.1',
            lotSz: '0.01',
            minSz: '0.01',
            lever: '100',
            instFamily: 'BTC-USDT',
          },
        ],
      })
    if (url.includes('/market/tickers') && url.includes('instType=SPOT'))
      return json({
        code: '0',
        msg: '',
        data: [
          {
            instId: 'BTC-USDT',
            instType: 'SPOT',
            last: '60000',
            bidPx: '59999',
            askPx: '60001',
            open24h: '59000',
            vol24h: '100',
            volCcy24h: '6000000',
            ts: '1',
          },
        ],
      })
    if (url.includes('/market/tickers'))
      return json({
        code: '0',
        msg: '',
        data: [
          {
            instId: 'BTC-USDT-SWAP',
            instType: 'SWAP',
            last: '60000',
            bidPx: '59999',
            askPx: '60001',
            open24h: '59000',
            vol24h: '10000',
            volCcy24h: '100',
            ts: '1',
          },
        ],
      })
    if (url.includes('/market/candles') || url.includes('/market/history-candles'))
      return json({ code: '0', msg: '', data: rows })
    if (url.includes('/market/trades'))
      return json({
        code: '0',
        msg: '',
        data: [
          {
            instId: 'BTC-USDT-SWAP',
            tradeId: '1',
            px: '60000',
            sz: '2',
            side: 'buy',
            ts: '1',
          },
        ],
      })
    if (url.includes('/market/books'))
      return json({
        code: '0',
        msg: '',
        data: [
          {
            asks: [['60001', '3', '0', '2']],
            bids: [['60000', '4', '0', '1']],
            ts: '1',
            seqId: 10,
          },
        ],
      })
    return json({ code: '0', msg: '', data: [] })
  })
}

describe('OKX normalization', () => {
  it('keeps contract size separate from base quantity and maps volumes', async () => {
    const now = Date.now()
    const rows = [
      [
        String(now - 3600000),
        '59000',
        '60100',
        '58900',
        '60000',
        '2500',
        '25',
        '1500000',
        '0',
      ],
    ]
    vi.stubGlobal('fetch', okxFetch(rows))
    const provider = new OkxProvider()
    const { instruments, stats } = await provider.discover(signal())
    const spot = instruments.find((i) => i.type === 'spot')!
    const perp = instruments.find((i) => i.type === 'perp')!
    expect(perp.key).toBe('okx:perp:BTC-USDT-SWAP')
    expect(perp.contractSize).toBe(0.01)
    expect(perp.stepSize).toBeCloseTo(0.0001)
    expect(perp.sizePrecision).toBe(4)
    expect(perp.timeframes).not.toContain('8h')
    expect(perp.timeframes).toContain('3d')
    expect(stats[perp.key].baseVolume24h).toBe(100)
    const page = await provider.candles(
      {
        instrument: perp,
        interval: '1h',
        start: now - 2 * 3600000,
        end: now,
        limit: 10,
      },
      signal(),
    )
    expect(page.candles[0].volume).toBe(25)
    const trades = await provider.trades(perp, 10, signal())
    expect(trades[0].size).toBeCloseTo(0.02)
    const book = await provider.book(perp, 10, signal())
    expect(book.bids[0].size).toBeCloseTo(0.04)
    expect(book.asks[0].orders).toBe(2)
    expect(spot.contractSize).toBe(1)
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
