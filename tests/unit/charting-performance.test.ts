import { describe, expect, it } from 'vitest'
import type { Candle } from '../../src/lib/market'
import type { Trade } from '../../src/lib/exchanges/types'
import { transformCandles } from '../../src/lib/charting/transforms'
import { defaultCharting, type ChartType } from '../../src/lib/charting/types'
import { calculateVolumeProfile } from '../../src/lib/volume-profile'
import { groupSessions, tradeProfile } from '../../src/lib/charting/profiles'
import { buildFootprint, defaultFootprint } from '../../src/lib/charting/footprint'
import { DepthHistory, defaultDepthSettings } from '../../src/lib/charting/depth'
import { normalizeComparison } from '../../src/lib/charting/comparison'
import type { ComparisonSpec } from '../../src/lib/charting/comparison'

const HOUR = 3_600_000

function bars(count: number, start = Date.UTC(2024, 0, 1)): Candle[] {
  const rows: Candle[] = []
  let price = 60_000
  for (let i = 0; i < count; i++) {
    const drift = Math.sin(i / 37) * 18 + Math.cos(i / 113) * 42
    const open = price
    const close = Math.max(1, open + drift + ((i * 2654435761) % 97 - 48))
    const high = Math.max(open, close) + 8 + ((i * 40503) % 31)
    const low = Math.min(open, close) - 8 - ((i * 2246822519) % 29)
    price = close
    rows.push({
      timestamp: start + i * HOUR,
      open,
      high,
      low,
      close,
      volume: 5 + ((i * 97) % 40),
      trades: 3 + (i % 9),
      buyVolume: 2 + (i % 5),
    })
  }
  return rows
}

function time<T>(label: string, run: () => T) {
  const before = process.memoryUsage().heapUsed
  const start = performance.now()
  const value = run()
  const duration = performance.now() - start
  const memory = process.memoryUsage().heapUsed - before
  console.log(
    `[bench] ${label}: ${duration.toFixed(1)} ms · heap ${(memory / 1024 / 1024).toFixed(1)} MiB`,
  )
  return { value, duration }
}

describe('advanced charting benchmarks', () => {
  it('transforms 5,000 and 20,000 bars for every representation', () => {
    const types: ChartType[] = ['heikinAshi', 'renko', 'rangeBars', 'kagi', 'pointFigure']
    for (const count of [5000, 20000]) {
      const rows = bars(count)
      for (const type of types) {
        const settings = {
          ...defaultCharting,
          type,
          renko: { ...defaultCharting.renko, brickSize: 50, sizing: 'fixed' as const },
          rangeBars: { ...defaultCharting.rangeBars, range: 120 },
          kagi: { ...defaultCharting.kagi, reversalMode: 'fixed' as const, reversal: 60 },
          pointFigure: { ...defaultCharting.pointFigure, boxMode: 'fixed' as const, boxSize: 40, reversal: 3 },
        }
        const { value, duration } = time(`${type} ${count.toLocaleString('en-US')} bars`, () =>
          transformCandles(rows, settings),
        )
        expect(value.type).toBe(type)
        expect(value.sourceCount).toBeGreaterThan(1000)
        expect(duration).toBeLessThan(5000)
      }
    }
  })

  it('profiles visible ranges, multiple sessions and actual trades', () => {
    const rows = bars(20_000)
    const visible = rows.slice(-1500)
    time('visible-range profile · 1,500 bars × 36 bins', () =>
      calculateVolumeProfile(visible, 36, 70),
    )
    time('session profiles · 20,000 hourly bars (833 sessions)', () =>
      groupSessions(rows, { zone: 'UTC', period: 'day', startMinutes: 0, bins: 36, area: 70 }, HOUR),
    )
    const trades: Trade[] = Array.from({ length: 20_000 }, (_, index) => ({
      id: String(index),
      time: rows[index % rows.length].timestamp + (index % 1000),
      price: 55_000 + ((index * 37) % 9000) + (index % 7) / 10,
      size: 0.01 + ((index * 13) % 100) / 100,
      side: index % 2 ? 'buy' : 'sell',
    }))
    const tradeResult = time('trade-level profile · 20,000 trades × 40 bins', () =>
      tradeProfile(trades, 40, 70),
    )
    expect(tradeResult.value?.coverage.count).toBe(20_000)
    const footprint = time('footprint · 20,000 trades, 1h buckets', () =>
      buildFootprint(trades, '1h', 0.1, { ...defaultFootprint, enabled: true }),
    )
    expect(footprint.value.bars.length).toBeGreaterThan(0)
  })

  it('normalizes comparison history and accumulates a bounded book heatmap', () => {
    const rows = bars(5000)
    const spec: ComparisonSpec = {
      id: 'bench',
      market: 'hyperliquid:perp:ETH',
      mode: 'percent',
      scale: 'shared',
      color: '#8daacc',
      width: 1.4,
      visible: true,
    }
    const normalized = time('comparison normalization · 5,000 bars', () =>
      normalizeComparison(spec, rows, 'USD'),
    )
    expect(normalized.value.points).toHaveLength(5000)
    const history = new DepthHistory({
      ...defaultDepthSettings,
      enabled: true,
      sampleMs: 0,
      maxSnapshots: 240,
    })
    const levels = Array.from({ length: 40 }, (_, index) => ({
      price: 60_000 + index * 5,
      size: 0.1 + index / 100,
    }))
    time('order-book heatmap · 240 snapshots × 80 levels', () => {
      for (let index = 0; index < 240; index++)
        history.accept(
          {
            time: 1000 + index,
            bids: levels.map((row) => ({ ...row, price: row.price - 200 })),
            asks: levels.map((row) => ({ ...row, price: row.price + 200 })),
          },
          5,
          1000 + index,
        )
      return history.heatmap(48)
    })
    expect(history.coverage.count).toBe(240)
    expect(history.heatmap(48).cells.length).toBeGreaterThan(1000)
  })
})
