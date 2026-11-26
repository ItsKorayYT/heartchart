import { describe, expect, it } from 'vitest'
import {
  currencyWarning,
  formatComparisonValue,
  normalizeComparison,
  normalizedDomain,
  parseComparisons,
  seriesDomain,
  seriesSegments,
  visiblePoints,
  type ComparisonSpec,
} from '../../src/lib/charting/comparison'
import type { Candle } from '../../src/lib/market'

const candle = (timestamp: number, close: number): Candle => ({
  timestamp,
  open: close,
  high: close,
  low: close,
  close,
  volume: 1,
  trades: 1,
})

const spec: ComparisonSpec = {
  id: 'c1',
  market: 'hyperliquid:perp:ETH',
  mode: 'percent',
  scale: 'shared',
  color: '#8daacc',
  width: 1.4,
  visible: true,
}

describe('comparison normalisation', () => {
  it('computes percent and indexed performance from the first observation', () => {
    const rows = [candle(1000, 100), candle(2000, 110), candle(3000, 90)]
    const percent = normalizeComparison(spec, rows, 'USD')
    expect(percent.points.map((p) => p.value)).toEqual([0, 10, -10])
    expect(percent.base).toEqual({ timestamp: 1000, value: 100 })
    const indexed = normalizeComparison({ ...spec, mode: 'indexed' }, rows, 'USD')
    expect(indexed.points.map((p) => p.value)).toEqual([100, 110, 90])
    const price = normalizeComparison({ ...spec, mode: 'price' }, rows, 'USD')
    expect(price.points.map((p) => p.value)).toEqual([100, 110, 90])
  })

  it('honours an explicit normalisation start and refuses to invent one', () => {
    const rows = [candle(1000, 100), candle(2000, 200), candle(3000, 220)]
    const result = normalizeComparison({ ...spec, baseTimestamp: 2000 }, rows, 'USD')
    expect(result.base).toEqual({ timestamp: 2000, value: 200 })
    expect(result.points.map((p) => p.value)).toEqual([-50, 0, 10])
    const missing = normalizeComparison({ ...spec, baseTimestamp: 2500 }, [candle(1000, 1)], 'USD')
    expect(missing.points).toEqual([])
    expect(missing.note).toContain('normalization start')
  })

  it('does not forward-fill missing observations', () => {
    const primary = [1000, 2000, 3000, 4000].map((t) => candle(t, 100))
    const rows = [candle(1000, 100), candle(3000, 120)]
    const result = normalizeComparison(spec, rows, 'USD')
    expect(result.points.map((p) => p.timestamp)).toEqual([1000, 3000])
    const visible = visiblePoints(result.points, primary[0].timestamp, primary.at(-1)!.timestamp)
    expect(visible.map((p) => p.timestamp)).toEqual([1000, 3000])
    const segments = seriesSegments(result.points, 1000)
    expect(segments).toHaveLength(2)
    expect(segments[1].map((p) => p.timestamp)).toEqual([3000])
  })

  it('builds shared and independent domains for normalized series only', () => {
    const a = normalizeComparison({ ...spec, mode: 'percent' }, [candle(1000, 100), candle(2000, 120)], 'USD')
    const b = normalizeComparison({ ...spec, mode: 'percent' }, [candle(1000, 50), candle(2000, 40)], 'USD')
    expect(normalizedDomain([{ spec: a.spec, points: a.points }, { spec: b.spec, points: b.points }], 1000, 2000)).toEqual({
      min: -20,
      max: 20,
    })
    expect(seriesDomain(a.points, 1000, 2000)).toEqual({ min: 0, max: 20 })
  })

  it('labels quote-currency mismatches and formats each mode', () => {
    expect(currencyWarning({ quote: 'USD' }, { quote: 'EUR' })).toContain('different quote currencies')
    expect(currencyWarning({ quote: 'USD' }, { quote: 'USD' })).toBeUndefined()
    expect(formatComparisonValue({ timestamp: 1, raw: 1, value: 12.345 }, spec)).toBe('+12.35%')
    expect(formatComparisonValue({ timestamp: 1, raw: 1, value: 101.2 }, { ...spec, mode: 'indexed' })).toBe('101.20')
    expect(formatComparisonValue(undefined, spec)).toBe('—')
  })
})

describe('comparison persistence', () => {
  it('sanitizes and de-duplicates stored overlays without losing order', () => {
    const parsed = parseComparisons([
      { id: 'a', market: 'hyperliquid:perp:ETH', mode: 'percent', scale: 'shared', color: '#123456', width: 99 },
      { id: 'b', market: 'hyperliquid:perp:ETH', mode: 'price' },
      { id: 'c', market: 'not-a-market', mode: 'price' },
      { id: 'd', market: 'hyperliquid:spot:SOL', mode: 'bogus', color: 'red', width: 1.2 },
    ])
    expect(parsed).toHaveLength(2)
    expect(parsed[0].id).toBe('a')
    expect(parsed[0].width).toBe(6)
    expect(parsed[1].id).toBe('d')
    expect(parsed[1].mode).toBe('percent')
    expect(parsed[1].color).toBe('#8daacc')
  })
})
