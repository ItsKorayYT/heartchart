import { describe, expect, it } from 'vitest'
import {
  defaultDepthSettings,
  DepthHistory,
  depthCurves,
  parseDepthSettings,
} from '../../src/lib/charting/depth'
import type { OrderBook } from '../../src/lib/exchanges/types'

const book = (): OrderBook => ({
  time: 1000,
  bids: [
    { price: 100, size: 2 },
    { price: 99.5, size: 3 },
    { price: 98, size: 10 },
  ],
  asks: [
    { price: 100.5, size: 1 },
    { price: 101, size: 4 },
    { price: 103, size: 20 },
  ],
})

describe('depth curves', () => {
  it('accumulates opposite sides in nearest-first order', () => {
    const curves = depthCurves(book(), 0.5, { ...defaultDepthSettings, rangePercent: 10, maxLevels: 10 })
    expect(curves.bids.map((row) => row.price)).toEqual([100, 99.5, 98])
    expect(curves.bids.at(-1)?.total).toBe(15)
    expect(curves.asks.map((row) => row.price)).toEqual([100.5, 101, 103])
    expect(curves.asks.at(-1)?.total).toBe(25)
    expect(curves.spread).toBeCloseTo(0.5)
    expect(curves.imbalance).toBeCloseTo((15 - 25) / 40)
  })

  it('aggregates levels by tick multiple and excludes far levels', () => {
    const curves = depthCurves(book(), 1, {
      ...defaultDepthSettings,
      rangePercent: 3,
      tickMultiple: 2,
      maxLevels: 10,
    })
    expect(curves.bids.map((row) => row.price)).toEqual([100, 98])
    expect(curves.bids[0].size).toBe(2)
    expect(curves.asks.map((row) => row.price)).toEqual([102, 104])
  })
})

describe('bounded depth heatmap history', () => {
  it('accumulates only after the feature starts and stays bounded', () => {
    const history = new DepthHistory({
      ...defaultDepthSettings,
      enabled: true,
      sampleMs: 0,
      maxSnapshots: 3,
    })
    expect(history.coverage.count).toBe(0)
    for (let i = 0; i < 5; i++) history.accept(book(), 0.5, 1000 + i)
    expect(history.coverage.count).toBe(3)
    expect(history.snapshots.at(-1)?.time).toBe(1004)
    const heatmap = history.heatmap(10)
    expect(heatmap.prices).toHaveLength(10)
    expect(heatmap.cells.every((cell) => cell.size > 0)).toBe(true)
  })

  it('does not accumulate when disabled or throttled', () => {
    const history = new DepthHistory({ ...defaultDepthSettings, enabled: false })
    expect(history.accept(book(), 0.5, 2000)).toBe(false)
    const throttled = new DepthHistory({ ...defaultDepthSettings, enabled: true, sampleMs: 1000 })
    expect(throttled.accept(book(), 0.5, 1000)).toBe(true)
    expect(throttled.accept(book(), 0.5, 1100)).toBe(false)
    expect(throttled.accept(book(), 0.5, 2100)).toBe(true)
  })

  it('sanitizes persisted depth settings', () => {
    const parsed = parseDepthSettings({
      enabled: true,
      rangePercent: 99,
      tickMultiple: 0,
      maxLevels: 9999,
      sampleMs: 1,
      maxSnapshots: 1,
      showHeatmap: true,
    })
    expect(parsed.rangePercent).toBe(defaultDepthSettings.rangePercent)
    expect(parsed.tickMultiple).toBe(defaultDepthSettings.tickMultiple)
    expect(parsed.maxLevels).toBe(defaultDepthSettings.maxLevels)
    expect(parsed.sampleMs).toBe(defaultDepthSettings.sampleMs)
    expect(parsed.maxSnapshots).toBe(defaultDepthSettings.maxSnapshots)
    expect(parsed.showHeatmap).toBe(true)
  })
})

