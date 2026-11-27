import { describe, expect, it } from 'vitest'
import {
  AdvancedStudyRunner,
  advancedParams,
  advancedStudies,
} from '../../src/lib/advanced-studies'
import {
  catalogue,
  defaultAppearance,
  studyUnavailable,
  volumeStudyNames,
  type Study,
} from '../../src/lib/studies'
import { aggregateAnchoredCandles, aggregateForInstrument } from '../../src/lib/timeframes'
import { calendars, sessionAnchorAt } from '../../src/lib/sessions'
import { sessionCalendar } from '../../src/lib/session-studies'
import { parseLists, parseOptions, validateDesk, type Desk } from '../../src/lib/desk'
import { parseBackup } from '../../src/lib/backup'
import { providers, defaultEnabled } from '../../src/lib/exchanges'
import {
  assetClassOf,
  exchangeIds,
  supportsVolume,
  type Instrument,
} from '../../src/lib/exchanges/types'
import { marketKey, parseMarketKey } from '../../src/lib/exchanges/identity'
import { classifyLinkedAsset } from '../../src/lib/exchanges/linked-assets'
import { candleEnd } from '../../src/lib/replay'
import type { Candle } from '../../src/lib/market'
import type { AdvancedContext, StudyBar } from '../../src/lib/advanced-study-types'

const hour = 3_600_000
const minute = 60_000

/** Minimal but complete instrument record for indicator pipeline tests. */
function instrument(overrides: Partial<Instrument> = {}): Instrument {
  return {
    key: marketKey('coinbase', 'spot', 'BTC-USD'),
    exchange: 'coinbase',
    type: 'spot',
    symbol: 'BTC-USD',
    base: 'BTC',
    quote: 'USD',
    display: 'BTC/USD',
    pricePrecision: 2,
    sizePrecision: 6,
    tickSize: 0.01,
    stepSize: 0.000001,
    contractSize: 1,
    timeframes: ['1m', '5m', '15m', '1h', '1d'],
    assetClass: 'crypto',
    volumeSemantics: 'base',
    ...overrides,
  }
}

function candle(
  timestamp: number,
  close: number,
  volume: number,
  buyVolume?: number,
): Candle {
  return {
    timestamp,
    open: close - 2,
    high: close + 1,
    low: close - 3,
    close,
    volume,
    trades: 2,
    ...(buyVolume === undefined ? {} : { buyVolume }),
  }
}

function series(
  count: number,
  start: number,
  { volume = 10, buyVolume }: { volume?: number; buyVolume?: number } = {},
): Candle[] {
  return Array.from({ length: count }, (_, i) =>
    candle(start + i * hour, 100 + i * 2, volume, buyVolume),
  )
}

const run = (
  name: string,
  bars: StudyBar[],
  params: number[],
  context: AdvancedContext = { interval: '1h' },
) => advancedStudies[name].calculate!(bars, params, context)

const typical = (bar: StudyBar) => (bar.high + bar.low + bar.close) / 3

describe('combined indicator registry', () => {
  it('keeps every advanced entry and the full catalogue intact', () => {
    // 37 advanced entries replace the old single VWAP row: +36 net catalogue
    // entries over the pre-indicator build (7 base + 18 technical + 37 advanced).
    expect(Object.keys(advancedStudies)).toHaveLength(37)
    expect(catalogue).toHaveLength(62)
    expect(new Set(catalogue.map((entry) => entry.name)).size).toBe(catalogue.length)
    for (const name of Object.keys(advancedStudies))
      expect(catalogue.some((entry) => entry.name === name), name).toBe(true)
  })
})

describe('advanced indicators on newly supported exchanges', () => {
  const cryptoVenues = [
    ['coinbase', 'spot', 'BTC-USD'],
    ['kraken', 'spot', 'XBTUSD'],
    ['kraken-futures', 'perp', 'PF_XBTUSD'],
    ['bitget', 'perp', 'BTCUSDT'],
    ['gate', 'spot', 'BTC_USDT'],
    ['mexc', 'perp', 'BTC_USDT'],
    ['kucoin', 'spot', 'BTC-USDT'],
    ['kucoin-futures', 'perp', 'XBTUSDTM'],
    ['deribit', 'perp', 'BTC-PERPETUAL'],
    ['cryptocom', 'spot', 'BTC_USDT'],
    ['bitfinex', 'spot', 'tBTCUSD'],
  ] as const

  it('registers all 17 providers and enables only the keyless crypto feeds', () => {
    expect(exchangeIds).toHaveLength(17)
    for (const id of exchangeIds) {
      expect(providers[id], id).toBeDefined()
      expect(providers[id].capabilities.candles, id).toBe(true)
      expect(providers[id].capabilities.assetClasses?.length ?? 0, id).toBeGreaterThan(0)
      expect(defaultEnabled[id], id).toBeTypeOf('boolean')
    }
    expect(defaultEnabled.twelvedata).toBe(false)
    expect(defaultEnabled.eodhd).toBe(false)
  })

  it('runs trend, statistics, session and order-flow studies per new crypto venue', () => {
    const names = ['AROON', 'RIBBON', 'LINREG', 'ZSCORE', 'HVOL', 'PIVOT', 'SWING', 'VWAP', 'TAKER']
    const bars = series(72, Date.UTC(2026, 10, 30), { volume: 10, buyVolume: 4 })
    for (const [id, type, symbol] of cryptoVenues) {
      const market = instrument({
        key: marketKey(id, type, symbol),
        exchange: id,
        type,
        symbol,
        base: 'BTC',
        quote: 'USD',
        display: symbol,
      })
      expect(supportsVolume(market), id).toBe(true)
      expect(studyUnavailable('VWAP', false, false, false), id).toBeUndefined()
      const runner = new AdvancedStudyRunner()
      for (const name of names) {
        const rows = runner.calculate(name, bars, advancedParams(name, []), { interval: '1h' })
        expect(rows, `${id}/${name}`).toHaveLength(bars.length)
      }
      const taker = run('TAKER', bars, [])
      expect(taker[0], id).toEqual({ buy: 4, sell: -6 })
    }
  })

  it('runs price studies on traditional aggregators without inventing order flow', () => {
    const bars = series(40, Date.UTC(2026, 10, 30), { volume: 1000 })
    const venues = [
      ['twelvedata', 'stock', 'AAPL:XNAS', 'equity'],
      ['eodhd', 'etf', 'SPY:US', 'etf'],
    ] as const
    for (const [id, type, symbol, assetClass] of venues) {
      const market = instrument({
        key: marketKey(id, type, symbol),
        exchange: id,
        type,
        symbol,
        base: symbol.split(':')[0],
        quote: 'USD',
        display: symbol,
        assetClass,
        volumeSemantics: 'base',
        features: undefined,
      })
      expect(supportsVolume(market), id).toBe(true)
      const runner = new AdvancedStudyRunner()
      for (const name of ['AROON', 'RIBBON', 'ZSCORE', 'VWAP', 'SWING']) {
        const rows = runner.calculate(name, bars, advancedParams(name, []), { interval: '1h' })
        expect(rows, `${id}/${name}`).toHaveLength(bars.length)
      }
      // These aggregators do not report aggressor-side volume. The order-flow
      // studies must stay blank instead of treating missing data as zero.
      for (const name of ['TAKER', 'VDELTA', 'CVD']) {
        const rows = run(name, bars, [], { interval: '1h' })
        expect(rows.every((row) => row.buy === undefined && row.value === undefined), `${id}/${name}`).toBe(true)
      }
    }
  })

  it('preserves the documented CORS/proxy restrictions', () => {
    for (const id of ['kraken-futures', 'mexc', 'kucoin', 'kucoin-futures', 'bitfinex', 'eodhd'] as const)
      expect(providers[id].capabilities.browserAccess, id).toBe('restricted')
    // Deribit chart history uses documented JSON-RPC WebSocket in browsers.
    expect(providers.deribit.capabilities.browserAccess).toBe('direct')
    expect(providers.deribit.capabilities.liveTrades).toBe(true)
    expect(providers.twelvedata.capabilities.credentials).toBe('required-key')
    expect(providers.eodhd.capabilities.credentials).toBe('required-key')
  })
})

describe('markets without volume or order-flow data', () => {
  const indexMarket = instrument({
    key: marketKey('twelvedata', 'index', 'SPX:INDX'),
    exchange: 'twelvedata',
    type: 'index',
    symbol: 'SPX:INDX',
    assetClass: 'index',
    volumeSemantics: 'none',
    features: { volume: false },
  })

  it('marks the instrument as volume-less and hides volume-derived studies', () => {
    expect(supportsVolume(indexMarket)).toBe(false)
    for (const name of volumeStudyNames) {
      expect(studyUnavailable(name, false, false, false), name).toBeUndefined()
      const visible =
        !studyUnavailable(name, false, false, false) &&
        (supportsVolume(indexMarket) || !volumeStudyNames.includes(name))
      expect(visible, name).toBe(false)
    }
    // Price-only studies remain available.
    expect(volumeStudyNames.includes('ATR')).toBe(false)
    expect(supportsVolume(instrument())).toBe(true)
  })

  it('leaves volume and order-flow values blank rather than zero-filled', () => {
    const bars = series(30, Date.UTC(2026, 10, 30), { volume: 0 })
    const vwap = run('VWAP', bars, [1, 2, 0], { interval: '1h' })
    expect(vwap.every((row) => row.vwap === undefined)).toBe(true)
    const rvol = run('RVOL', bars, [5])
    expect(rvol.every((row) => row.value === undefined)).toBe(true)
    for (const name of ['TAKER', 'VDELTA', 'CVD']) {
      const rows = run(name, bars, [], { interval: '1h' })
      expect(rows.every((row) => row.buy === undefined && row.value === undefined), name).toBe(true)
    }
    // A price-only statistic still computes from the same candles.
    expect(run('CHOP', bars, [5]).some((row) => typeof row.value === 'number')).toBe(true)
  })

  it('keeps a reported zero taker-buy distinct from missing data', () => {
    const reportedZero = series(4, Date.UTC(2026, 10, 30), { volume: 10, buyVolume: 0 })
    expect(run('TAKER', reportedZero, [])[0]).toEqual({ buy: 0, sell: -10 })
    const missing = series(4, Date.UTC(2026, 10, 30), { volume: 10 })
    expect(run('TAKER', missing, [])[0]).toEqual({})
  })
})

describe('buyVolume through session-anchored aggregation', () => {
  const us = calendars['us-equity']
  const anchor = (timestamp: number) => sessionAnchorAt(us, timestamp)
  // 13:00-16:59 UTC is the 4h premarket bucket that opens 09:00 UTC.
  const start = Date.UTC(2026, 10, 30, 13, 0)

  it('sums taker-buy volume with base volume across an anchored bucket', () => {
    const bars = Array.from({ length: 4 }, (_, i) =>
      candle(start + i * hour, 100 + i, 10, 3),
    )
    const before = Date.UTC(2026, 11, 1)
    const barsBefore = aggregateAnchoredCandles(bars, '4h', '1h', anchor, before)
    expect(barsBefore).toHaveLength(1)
    expect(barsBefore[0].timestamp).toBe(start)
    expect(barsBefore[0].volume).toBe(40)
    expect(barsBefore[0].buyVolume).toBe(12)
    expect(barsBefore[0].trades).toBe(8)
    expect(barsBefore[0].buyVolume!).toBeLessThanOrEqual(barsBefore[0].volume)
    expect(aggregateForInstrument(bars, '4h', '1h', anchor, before)[0].buyVolume).toBe(12)
  })

  it('drops the taker total when any source row lacks order-flow data', () => {
    const bars = [
      candle(start, 100, 10, 3),
      candle(start + hour, 101, 10, 3),
      candle(start + 2 * hour, 102, 10),
      candle(start + 3 * hour, 103, 10, 3),
    ]
    const result = aggregateAnchoredCandles(bars, '4h', '1h', anchor, Date.UTC(2026, 11, 1))
    expect(result).toHaveLength(1)
    expect(result[0].volume).toBe(40)
    expect(result[0].buyVolume).toBeUndefined()
    expect(Object.hasOwn(result[0], 'buyVolume')).toBe(false)
  })
})

describe('session VWAP boundaries', () => {
  const boundaries = [
    { name: 'US equity', zone: 'America/New_York', start: 570, bars: 4, base: Date.UTC(2026, 10, 30, 14, 30) },
    { name: 'London', zone: 'Europe/London', start: 480, bars: 4, base: Date.UTC(2026, 10, 30, 8, 0) },
    { name: 'Tokyo', zone: 'Asia/Tokyo', start: 540, bars: 2, base: Date.UTC(2026, 10, 30, 0, 0) },
  ]

  it.each(boundaries)('resets at the $name session boundary', ({ zone, start, bars: perDay, base }) => {
    const day = 86_400_000
    const bars: Candle[] = []
    for (let d = 0; d < 2; d++)
      for (let i = 0; i < perDay; i++)
        bars.push(candle(base + d * day + i * hour, 100 + d * perDay * 2 + i * 2, 10 + i))
    expect(sessionCalendar(zone, start, 'day')(bars[0].timestamp).boundary).toBe(true)
    const result = run('VWAP', bars, [1, 2, 0], { interval: '1h', zone, sessionStart: start })
    expect(result[0].vwap).toBeCloseTo(typical(bars[0]))
    expect(result[perDay].vwap).toBeCloseTo(typical(bars[perDay]))
    expect(result[perDay - 1].vwap).not.toBeCloseTo(typical(bars[perDay]))
    // Deviation bands restart with the session too.
    expect(result[perDay].u2).toBeCloseTo(result[perDay].vwap!)
    expect(result[perDay].l2).toBeCloseTo(result[perDay].vwap!)
  })

  it('does not carry a VWAP across a weekend', () => {
    // Friday 2026-11-27 and the following Monday.
    const friday = Date.UTC(2026, 10, 27, 9, 0)
    const monday = Date.UTC(2026, 10, 30, 9, 0)
    const bars = [
      candle(friday, 100, 10),
      candle(friday + hour, 104, 20),
      candle(monday, 120, 10),
      candle(monday + hour, 124, 20),
    ]
    const result = run('VWAP', bars, [1, 0, 0], { interval: '1h', sessionStart: 540 })
    expect(result[2].vwap).toBeCloseTo(typical(bars[2]))
    expect(result[2].vwap).not.toBeCloseTo(result[1].vwap!)
  })
})

describe('HIP-3 instruments with advanced indicators', () => {
  const hip3 = instrument({
    key: marketKey('hyperliquid', 'perp', 'xyz:TSLA'),
    exchange: 'hyperliquid',
    type: 'perp',
    symbol: 'xyz:TSLA',
    base: 'TSLA',
    quote: 'USD',
    display: 'TSLA-PERP',
    assetClass: 'crypto',
    linkedAssetClass: 'equity',
    derivative: true,
    underlying: 'TSLA',
    volumeSemantics: 'base',
    timeframes: ['1m', '1h', '1d'],
  })

  it('keeps the derivative classified as crypto while exposing its linked underlying', () => {
    expect(parseMarketKey(hip3.key)?.symbol).toBe('xyz:TSLA')
    expect(assetClassOf(hip3)).toBe('crypto')
    expect(hip3.linkedAssetClass).toBe('equity')
    expect(classifyLinkedAsset('xyz:TSLA')).toEqual({
      assetClass: 'equity',
      label: 'equity',
      underlying: 'TSLA',
    })
    expect(supportsVolume(hip3)).toBe(true)
  })

  it('runs advanced studies and keeps missing HIP-3 order flow blank', () => {
    const withFlow = series(48, Date.UTC(2026, 10, 30), { volume: 12, buyVolume: 5 })
    const runner = new AdvancedStudyRunner()
    for (const name of ['AROON', 'VWAP', 'PIVOT', 'SWING', 'TAKER']) {
      const rows = runner.calculate(name, withFlow, advancedParams(name, []), { interval: '1h' })
      expect(rows, name).toHaveLength(withFlow.length)
    }
    expect(run('TAKER', withFlow, [])[0]).toEqual({ buy: 5, sell: -7 })

    const noFlow = series(48, Date.UTC(2026, 10, 30), { volume: 12 })
    for (const name of ['TAKER', 'VDELTA', 'CVD']) {
      const rows = run(name, noFlow, [], { interval: '1h' })
      expect(rows.every((row) => row.buy === undefined && row.value === undefined), name).toBe(true)
    }
  })
})

describe('replay with confirmed market-structure signals', () => {
  const bars = series(8, Date.UTC(2025, 0, 1), { volume: 10 })
    .map((bar, i) => ({
      ...bar,
      high: [10, 14, 12, 13, 16, 15, 8, 11][i],
      low: [8, 10, 9, 7, 11, 9, 5, 8][i],
      close: [9, 12, 10, 8, 15, 12, 6, 10][i],
    }))
  const through = (index: number) => candleEnd(bars[index].timestamp, '1h')

  it('never reveals a swing before its confirmation bar has closed', () => {
    const runner = new AdvancedStudyRunner()
    const early = runner.calculate('SWING', bars, [1, 1], {
      interval: '1h',
      through: through(1),
    })
    expect(early[2]).toEqual({})
    const confirmed = new AdvancedStudyRunner().calculate('SWING', bars, [1, 1], {
      interval: '1h',
      through: through(2),
    })
    expect(confirmed[2].marks).toContainEqual({ value: 14, text: 'SH' })
  })

  it('confirms break-of-structure only on the closing bar that breaks the swing', () => {
    const beforeBreak = new AdvancedStudyRunner().calculate('BOS', bars, [1, 1], {
      interval: '1h',
      through: through(3),
    })
    expect(beforeBreak[4]).toEqual({})
    const atBreak = new AdvancedStudyRunner().calculate('BOS', bars, [1, 1], {
      interval: '1h',
      through: through(4),
    })
    expect(atBreak[4].marks).toContainEqual({ value: 14, text: 'BOS', down: false })
  })
})

describe('indicator templates across asset classes', () => {
  const template: Study[] = [
    { id: 'tpl-vwap', name: 'VWAP', params: [1, 2, 0], color: '#79b6d4' },
    { id: 'tpl-bos', name: 'BOS', params: [3, 3], color: '#ad9ded' },
    { id: 'tpl-ema', name: 'EMA', params: [20], color: '#bdac78' },
  ]
  const crypto = instrument()
  const equity = instrument({
    key: marketKey('twelvedata', 'stock', 'AAPL:XNAS'),
    exchange: 'twelvedata',
    type: 'stock',
    symbol: 'AAPL:XNAS',
    assetClass: 'equity',
    volumeSemantics: 'base',
  })
  const fx = instrument({
    key: marketKey('twelvedata', 'forex', 'EUR/USD'),
    exchange: 'twelvedata',
    type: 'forex',
    symbol: 'EUR/USD',
    assetClass: 'forex',
    volumeSemantics: 'none',
    features: { volume: false },
  })

  it('round-trips a saved template through backup validation', () => {
    const parsed = parseBackup({
      format: 'heartchart/1',
      preferences: { studyTemplates: { Global: template } },
      history: {},
    })
    expect(parsed.preferences.studyTemplates.Global).toEqual(template)
    expect(() =>
      parseBackup({
        format: 'heartchart/1',
        preferences: { studyTemplates: { Broken: [{ ...template[0], name: 'NOPE' }] } },
        history: {},
      }),
    ).toThrow(/indicators/)
  })

  it('applies the same template to crypto, equity and FX instruments', () => {
    const visible = (market: Instrument) =>
      template.filter((study) => supportsVolume(market) || !volumeStudyNames.includes(study.name))
    expect(visible(crypto).map((study) => study.name)).toEqual(['VWAP', 'BOS', 'EMA'])
    expect(visible(equity).map((study) => study.name)).toEqual(['VWAP', 'BOS', 'EMA'])
    expect(visible(fx).map((study) => study.name)).toEqual(['BOS', 'EMA'])

    const bars = series(40, Date.UTC(2026, 10, 30), { volume: 10 })
    for (const market of [crypto, equity]) {
      const runner = new AdvancedStudyRunner()
      for (const study of visible(market)) {
        if (!advancedStudies[study.name]) continue
        expect(
          runner.calculate(study.name, bars, advancedParams(study.name, study.params), { interval: '1h' }),
          study.name,
        ).toHaveLength(bars.length)
      }
    }
  })
})

describe('existing workspace migration', () => {
  const legacyPane = (id: string, symbol: string) => ({
    id,
    symbol,
    interval: '1h' as const,
    appearance: { ...defaultAppearance },
    studies: [{ id: 'ema', name: 'EMA', params: [20], color: '#bdac78' }],
  })

  it('migrates legacy symbols and fills the 13 new provider settings', () => {
    const options = parseOptions({
      symbol: 'ETH',
      enabled: { hyperliquid: true, binance: false, bybit: true, okx: true },
      defaultExchange: 'binance',
    })
    expect(options.market).toBe('hyperliquid:perp:ETH')
    expect(Object.keys(options.enabled)).toHaveLength(17)
    expect(options.enabled.binance).toBe(false)
    expect(options.enabled.twelvedata).toBe(false)
    expect(options.enabled.eodhd).toBe(false)
    expect(options.defaultExchange).toBe('hyperliquid')
  })

  it('migrates a saved workspace and accepts mixed new asset classes', () => {
    const legacy = {
      layout: 'single',
      active: 0,
      panes: [legacyPane('main', 'BTC'), legacyPane('old', 'coinbase:spot:BTC-USD')],
      linkMarket: false,
      linkTime: false,
      linkCross: false,
      linkRange: false,
    } as unknown as Desk
    const migrated = validateDesk(legacy)
    expect(migrated.panes[0].market).toBe('hyperliquid:perp:BTC')
    expect(migrated.panes[0]).not.toHaveProperty('symbol')
    expect(migrated.panes[1].market).toBe('coinbase:spot:BTC-USD')

    const grid = {
      layout: 'grid',
      active: 0,
      panes: [
        legacyPane('a', 'hyperliquid:perp:BTC'),
        legacyPane('b', 'twelvedata:stock:AAPL:XNAS'),
        legacyPane('c', 'twelvedata:forex:EUR/USD'),
        legacyPane('d', 'hyperliquid:perp:xyz:TSLA'),
      ],
      linkMarket: false,
      linkTime: false,
      linkCross: false,
      linkRange: false,
    } as unknown as Desk
    const restored = validateDesk(grid)
    expect(restored.panes.map((pane) => pane.market)).toEqual([
      'hyperliquid:perp:BTC',
      'twelvedata:stock:AAPL:XNAS',
      'twelvedata:forex:EUR/USD',
      'hyperliquid:perp:xyz:TSLA',
    ])
  })

  it('migrates legacy watchlists and accepts an old backup end to end', () => {
    const lists = parseLists([
      {
        id: 'favorites',
        name: 'Favorites',
        symbols: ['BTC', 'coinbase:spot:BTC-USD', 'twelvedata:stock:AAPL:XNAS'],
      },
    ])
    expect(lists[0].symbols).toEqual([
      'hyperliquid:perp:BTC',
      'coinbase:spot:BTC-USD',
      'twelvedata:stock:AAPL:XNAS',
    ])
    expect(() =>
      parseBackup({
        format: 'heartchart/1',
        preferences: {
          symbol: 'BTC',
          customTimeframes: ['2h', '6h'],
          lists,
          named: [
            {
              id: 'saved-1',
              name: 'Old workspace',
              watchId: 'favorites',
              sidebar: true,
              width: 280,
              drawings: {},
              desk: {
                layout: 'single',
                active: 0,
                panes: [legacyPane('main', 'BTC')],
                linkMarket: false,
                linkTime: false,
                linkCross: false,
                linkRange: false,
              },
            },
          ],
        },
        history: {},
      }),
    ).not.toThrow()
  })
})
