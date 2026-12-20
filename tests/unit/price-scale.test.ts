import { expect, test, vi } from 'vitest'
import type { Chart } from 'klinecharts'
import { ChartFeed } from '../../src/lib/chart-data'
import { automaticPriceScale } from '../../src/lib/price-scale'
import type { ExchangeHub } from '../../src/lib/exchanges/hub'

test('precision-only symbol updates retain a manual range, unlike a new market or period', () => {
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  let manual: unknown
  const axis = {
    getRange: () => manual,
    setRange: (range: unknown) => { manual = range },
    getAutoCalcTickFlag: () => !manual,
  }
  const reset = () => { manual = undefined }
  const chart = {
    getYAxes: () => [axis], getPeriod: () => ({ span: 1, type: 'hour' }),
    setSymbol: reset, setPeriod: reset, setDataLoader: vi.fn(),
  } as unknown as Chart
  const hub = { subscribeCandles: vi.fn() } as unknown as ExchangeHub
  try {
    const feed = new ChartFeed(chart, hub, vi.fn(), vi.fn())
    feed.select('hyperliquid:perp:BTC', '1h', 0, 5)
    expect(automaticPriceScale(chart)).toBe(true)
    const range = { from: 9950, to: 10050 }
    axis.setRange(range)
    feed.select('hyperliquid:perp:BTC', '1h', 1, 5)
    expect(automaticPriceScale(chart)).toBe(false)
    expect(axis.getRange()).toBe(range)
    feed.select('hyperliquid:perp:BTC', '15m', 1, 5)
    expect(automaticPriceScale(chart)).toBe(true)
    axis.setRange(range)
    feed.select('hyperliquid:perp:ETH', '15m', 1, 4)
    expect(automaticPriceScale(chart)).toBe(true)
    feed.stop()
  } finally {
    vi.unstubAllGlobals()
  }
})
