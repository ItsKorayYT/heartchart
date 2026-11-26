import { describe, expect, it } from 'vitest'
import {
  buildFootprint,
  defaultFootprint,
  parseFootprint,
  stackedImbalance,
} from '../../src/lib/charting/footprint'
import { TradeTape, bucketTrades, type TapeTrade } from '../../src/lib/charting/trade-tape'
import {
  aggressionBreakdown,
  coverageLabel,
  deltaDivergence,
  deltaSeries,
  quantityUnit,
  rollingFlow,
  sizeDistribution,
} from '../../src/lib/charting/order-flow-analytics'
import type { Trade } from '../../src/lib/exchanges/types'

const trade = (id: string, time: number, price: number, size: number, side: 'buy' | 'sell' | 'unknown' = 'buy'): TapeTrade => ({
  id,
  time,
  price,
  size,
  side,
})

describe('shared trade tape', () => {
  it('deduplicates repeated live/REST observations and normalises sides', () => {
    const tape = new TradeTape()
    tape.accept([
      { id: '1', time: 1000, price: 100, size: 2, side: 'buy' },
      { id: '1', time: 1000, price: 100, size: 2, side: 'buy' },
      { id: '2', time: 2000, price: 101, size: 1, side: 'sell' },
    ])
    expect(tape.trades).toHaveLength(2)
    tape.accept([{ id: '3', time: 3000, price: 102, size: 1, side: 'nonsense' as 'buy' }])
    expect(tape.trades.at(-1)?.side).toBe('unknown')
    const coverage = tape.coverage
    expect(coverage).toMatchObject({ count: 3, from: 1000, to: 3000, complete: false, sides: true })
  })

  it('bounds memory and keeps observations ordered', () => {
    const tape = new TradeTape(100)
    for (let i = 0; i < 150; i++)
      tape.accept([{ id: String(i), time: 1000 + i, price: 100, size: 1, side: 'buy' }])
    expect(tape.trades.length).toBe(100)
    expect(tape.trades[0].time).toBe(1050)
    expect(tape.trades.at(-1)?.time).toBe(1149)
  })

  it('buckets trades without forward-filling', () => {
    const buckets = bucketTrades([trade('a', 1000, 1, 1), trade('b', 130000, 1, 1)], '1m')
    expect([...buckets.keys()]).toEqual([0, 120000])
  })
})

describe('footprint aggregation', () => {
  it('aggregates actual trades, keeps unknown aggressors and marks diagonal imbalances', () => {
    const trades = [
      trade('1', 1000, 100, 5, 'sell'),
      trade('2', 2000, 101, 15, 'buy'),
      trade('3', 3000, 105, 4, 'unknown'),
    ]
    const result = buildFootprint(trades, '1m', 1, { ...defaultFootprint, imbalanceRatio: 3, stacked: 1 })
    expect(result.bars).toHaveLength(1)
    const bar = result.bars[0]
    expect(bar.volume).toBe(24)
    expect(bar.buy).toBe(15)
    expect(bar.sell).toBe(5)
    expect(bar.unknown).toBe(4)
    expect(bar.delta).toBe(10)
    const high = bar.rows.find((row) => row.price === 101)!
    expect(high.buyImbalance).toBe(true)
    expect(high.buyStack).toBe(1)
    expect(stackedImbalance(bar, 1)).toBe(true)
    expect(bar.poc).toBe(101.5)
  })

  it('honours price grouping and replay cutoffs', () => {
    const trades = [trade('1', 1000, 100.4, 1), trade('2', 2000, 100.6, 1), trade('3', 3000, 101, 9)]
    const grouped = buildFootprint(trades, '1m', 1, { ...defaultFootprint, priceGrouping: 2 }, { through: 2500 })
    expect(grouped.bars[0].volume).toBe(2)
    expect(grouped.groupSize).toBe(2)
    expect(grouped.coverage.count).toBe(2)
  })

  it('sanitizes footprint settings', () => {
    const parsed = parseFootprint({
      enabled: true,
      priceGrouping: -3,
      imbalanceRatio: 500,
      stacked: 0,
      minTextSpacing: 999,
    })
    expect(parsed.enabled).toBe(true)
    expect(parsed.priceGrouping).toBe(defaultFootprint.priceGrouping)
    expect(parsed.imbalanceRatio).toBe(defaultFootprint.imbalanceRatio)
    expect(parsed.stacked).toBe(defaultFootprint.stacked)
    expect(parsed.minTextSpacing).toBe(defaultFootprint.minTextSpacing)
  })
})

describe('order-flow analytics', () => {
  it('computes per-bar and cumulative delta, including session reset', () => {
    const bars = [
      { timestamp: 1000, delta: 5, rows: [{ low: 100, high: 101, volume: 1 }] },
      { timestamp: 2000, delta: -2, rows: [{ low: 101, high: 102, volume: 1 }] },
      { timestamp: 3000, delta: 3, rows: [{ low: 102, high: 103, volume: 1 }] },
    ] as never
    expect(deltaSeries(bars).map((p) => p.cumulative)).toEqual([5, 3, 6])
    expect(deltaSeries(bars, { sessionStarts: new Set([3000]) }).map((p) => p.cumulative)).toEqual([5, 3, 3])
  })

  it('detects deterministic delta divergence over a lookback', () => {
    const points = [
      { timestamp: 1, delta: 1, cumulative: 10, price: 100 },
      { timestamp: 2, delta: 1, cumulative: 20, price: 101 },
      { timestamp: 3, delta: -30, cumulative: 5, price: 103 },
    ]
    expect(deltaDivergence(points, 2)).toEqual([{ timestamp: 3, kind: 'bearish' }])
  })

  it('computes rolling imbalance and breakdown from actual sides only', () => {
    const trades = [
      trade('1', 1000, 100, 2, 'buy'),
      trade('2', 2000, 100, 1, 'sell'),
      trade('3', 3000, 100, 4, 'unknown'),
    ]
    const flow = rollingFlow(trades, 10_000, 3000)
    expect(flow).toMatchObject({ buy: 2, sell: 1, unknown: 4, volume: 7, delta: 1 })
    expect(flow.imbalance).toBeCloseTo(1 / 3)
    expect(aggressionBreakdown(trades)).toMatchObject({ buy: 2, sell: 1, unknown: 4, total: 7 })
    expect(sizeDistribution(trades, 2)).toHaveLength(2)
  })

  it('labels native quantity units and incomplete live coverage', () => {
    expect(quantityUnit({ base: 'BTC', volumeSemantics: 'contracts' })).toEqual({ unit: 'contracts', base: false })
    expect(quantityUnit({ base: 'BTC', volumeSemantics: 'base' })).toEqual({ unit: 'BTC', base: true })
    expect(coverageLabel({ count: 0 })).toContain('No trade observations')
    expect(coverageLabel({ count: 2, from: 1000, to: 2000 })).toContain('Live-accumulated')
  })
})
