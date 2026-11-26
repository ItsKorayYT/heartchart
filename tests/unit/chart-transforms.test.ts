import { describe, expect, it } from 'vitest'
import type { Candle } from '../../src/lib/market'
import {
  frozenAtr,
  heikinAshi,
  kagi,
  pointFigure,
  rangeBars,
  renko,
  transformCandles,
  trueRanges,
} from '../../src/lib/charting/transforms'
import { defaultCharting } from '../../src/lib/charting/types'
import { parseCharting } from '../../src/lib/charting/settings'

const bar = (timestamp: number, open: number, high: number, low: number, close: number, volume = 10): Candle => ({
  timestamp,
  open,
  high,
  low,
  close,
  volume,
  trades: 5,
})

const closes = (values: number[], start = 1_700_000_000_000, step = 60_000): Candle[] =>
  values.map((close, index) => bar(start + index * step, close, close, close, close))

describe('Heikin Ashi', () => {
  it('uses the documented initialisation and recursive open', () => {
    const result = heikinAshi([
      bar(1000, 10, 12, 9, 11),
      bar(61000, 11, 14, 10, 13),
      bar(121000, 13, 15, 12, 14),
    ])
    expect(result.bars.map(({ open, high, low, close }) => [open, high, low, close])).toEqual([
      [10.5, 12, 9, 10.5],
      [10.5, 14, 10, 12],
      [11.25, 15, 11.25, 13.5],
    ])
  })

  it('preserves source timestamps and volume, and can omit the provisional bar', () => {
    const input = [bar(1000, 10, 12, 9, 11), bar(61000, 11, 14, 10, 13)]
    const withLive = heikinAshi(input, true)
    expect(withLive.bars).toHaveLength(2)
    expect(withLive.bars[0].volume).toBe(10)
    expect(withLive.bars[1].provisional).toBe(true)
    expect(withLive.bars.map((b) => b.timestamp)).toEqual([1000, 61000])
    const confirmed = heikinAshi(input, false)
    expect(confirmed.bars).toHaveLength(1)
    expect(confirmed.bars[0].provisional).toBeFalsy()
  })

  it('keeps raw prices out of the transformed result', () => {
    const input = [bar(1000, 10, 12, 9, 11), bar(61000, 11, 14, 10, 13)]
    const result = heikinAshi(input)
    expect(result.bars[0].close).not.toBe(input[0].close)
    expect(result.sourceCount).toBe(2)
    expect(result.sourceFrom).toBe(1000)
  })
})

describe('ATR brick sizing', () => {
  it('uses only the first warm-up window and freezes it', () => {
    const rows = [
      bar(1, 100, 103, 99, 101),
      bar(2, 101, 106, 100, 105),
      bar(3, 105, 112, 104, 110),
    ]
    expect(trueRanges(rows)).toEqual([4, 6, 8])
    expect(frozenAtr(rows, 2)).toBe(5)
    const extended = [...rows, bar(4, 110, 200, 109, 190)]
    expect(frozenAtr(extended, 2)).toBe(5)
  })
})

describe('Renko', () => {
  it('generates multiple bricks from one observation and reverses by two bricks', () => {
    const rows = closes([100, 104, 110, 105])
    const result = renko(rows, { ...defaultCharting.renko, brickSize: 2, reversalBricks: 2, sizing: 'fixed' })
    expect(result.bars.map((b) => [b.open, b.close])).toEqual([
      [100, 102],
      [102, 104],
      [104, 106],
      [106, 108],
      [108, 110],
      [110, 108],
      [108, 106],
    ])
    expect(result.bars.every((b) => b.high === Math.max(b.open, b.close))).toBe(true)
    expect(result.bars.every((b) => b.low === Math.min(b.open, b.close))).toBe(true)
    // One source observation created three bricks.
    expect(result.bars.filter((b) => b.sourceIndex === 2)).toHaveLength(3)
    // Source volume is split, never multiplied.
    expect(result.bars.reduce((total, b) => total + b.volume, 0)).toBe(30)
  })

  it('honours one-brick reversals', () => {
    const rows = closes([100, 102, 100])
    const result = renko(rows, { ...defaultCharting.renko, brickSize: 2, reversalBricks: 1, sizing: 'fixed' })
    expect(result.bars.map((b) => [b.open, b.close])).toEqual([
      [100, 102],
      [102, 100],
    ])
  })

  it('freezes the ATR-derived brick size before later bars', () => {
    const base = [
      bar(1000, 100, 103, 99, 101),
      bar(61000, 101, 106, 100, 105),
      bar(121000, 105, 112, 104, 110),
    ]
    const early = renko(base, { ...defaultCharting.renko, sizing: 'atr', atrPeriod: 2, atrMultiplier: 1 })
    const later = renko([...base, bar(181000, 110, 150, 109, 140)], {
      ...defaultCharting.renko,
      sizing: 'atr',
      atrPeriod: 2,
      atrMultiplier: 1,
    })
    // The first brick of both series uses the same frozen brick size.
    expect(later.bars[0]).toMatchObject({ open: early.bars[0].open, close: early.bars[0].close })
  })

  it('labels close-based bricks and never invents wicks', () => {
    const rows = [bar(1000, 100, 110, 90, 100), bar(61000, 100, 111, 89, 104)]
    const result = renko(rows, { ...defaultCharting.renko, brickSize: 2, sizing: 'fixed' })
    expect(result.note).toContain('Close-based Renko')
    expect(result.bars[0].high - result.bars[0].low).toBe(2)
  })
})

describe('Range bars', () => {
  it('closes at observed source prices and conserves volume', () => {
    const rows = closes([100, 101, 102, 103, 104])
    const result = rangeBars(rows, { range: 2, source: 'close' })
    expect(result.bars.map((b) => [b.open, b.close])).toEqual([
      [100, 102],
      [102, 104],
    ])
    expect(result.bars.reduce((total, b) => total + b.volume, 0)).toBe(50)
  })

  it('discloses bars that exceed the configured range across a gap', () => {
    const rows = closes([100, 101, 110])
    const result = rangeBars(rows, { range: 2, source: 'close' })
    expect(result.bars).toHaveLength(1)
    expect(result.bars[0].high - result.bars[0].low).toBe(10)
    expect(result.note).toContain('gap')
  })
})

describe('Kagi', () => {
  it('reverses only after the configured threshold and switches line thickness', () => {
    const rows = closes([100, 110, 104, 112, 106, 120])
    const result = kagi(rows, { reversalMode: 'fixed', reversal: 5, source: 'close' })
    expect(result.render?.kind).toBe('kagi')
    if (result.render?.kind !== 'kagi') return
    expect(result.render.points.map((p) => p.value)).toEqual([110, 104, 112, 106, 120])
    expect(result.render.segments.map((s) => s.thick)).toEqual([false, true, false, true])
    expect(result.bars).toHaveLength(5)
    expect(result.sourceCount).toBe(6)
  })

  it('supports percentage reversals relative to the current extreme', () => {
    // 120 * 5% = 6, so 114.1 is not a reversal and no line has direction yet.
    const shallow = kagi(closes([100, 120, 114.1]), {
      reversalMode: 'percent',
      reversal: 5,
      source: 'close',
    })
    expect(shallow.render).toBeUndefined()
    const result = kagi(closes([100, 120, 113.9, 115]), {
      reversalMode: 'percent',
      reversal: 5,
      source: 'close',
    })
    expect(result.render?.kind).toBe('kagi')
    if (result.render?.kind !== 'kagi') return
    expect(result.render.points.map((p) => p.value)).toEqual([120, 113.9])
  })
})

describe('Point & Figure', () => {
  it('builds alternating X and O columns with the configured reversal', () => {
    const rows = closes([10, 11, 13, 12, 9, 10])
    const result = pointFigure(rows, {
      boxMode: 'fixed',
      boxSize: 1,
      boxPercent: 1,
      reversal: 3,
      source: 'close',
    })
    expect(result.render?.kind).toBe('pointFigure')
    if (result.render?.kind !== 'pointFigure') return
    expect(result.render.columns.map((c) => c.direction)).toEqual(['X', 'O'])
    expect(result.render.columns[0].boxes).toEqual([11, 12, 13])
    expect(result.render.columns[1].boxes).toEqual([9, 10, 11, 12])
    expect(result.render.boxSize).toBe(1)
  })

  it('supports percentage boxes and marks columns as close-derived', () => {
    const result = pointFigure(closes([100, 102, 104, 101, 99]), {
      boxMode: 'percent',
      boxSize: 0,
      boxPercent: 1,
      reversal: 2,
      source: 'close',
    })
    expect(result.render?.kind).toBe('pointFigure')
    if (result.render?.kind !== 'pointFigure') return
    expect(result.render.boxSize).toBeCloseTo(1)
    expect(result.note).toContain('Close-based')
  })
})

describe('settings and pipeline', () => {
  it('sanitizes persisted chart settings and keeps valid values', () => {
    const parsed = parseCharting({
      type: 'renko',
      renko: { brickSize: -5, sizing: 'percent', percent: 1.5, reversalBricks: 1 },
      colors: { up: 'red', step: '#123456' },
      baseline: { price: -1 },
    })
    expect(parsed.type).toBe('renko')
    expect(parsed.renko.brickSize).toBe(0)
    expect(parsed.renko.percent).toBe(1.5)
    expect(parsed.colors.up).toBe(defaultCharting.colors.up)
    expect(parsed.colors.step).toBe('#123456')
    expect(parsed.baseline.price).toBeNull()
  })

  it('returns raw bars for untransformed representations and flags capabilities', () => {
    const rows = closes([100, 101, 102])
    const raw = transformCandles(rows, { ...defaultCharting, type: 'candles' })
    expect(raw.bars.map((b) => b.close)).toEqual([100, 101, 102])
    expect(raw.capabilities.transformed).toBe(false)
    const kagiResult = transformCandles(rows, { ...defaultCharting, type: 'kagi' })
    expect(kagiResult.type).toBe('kagi')
    expect(kagiResult.capabilities.profiles).toBe(false)
    expect(kagiResult.capabilities.comparison).toBe(false)
    expect(kagiResult.capabilities.indicators).toBe(false)
    expect(kagiResult.capabilities.timeAxis).toBe(false)
  })

  it('separates transformed display prices from executable raw prices', () => {
    const rows = closes([100, 110, 120])
    const raw = transformCandles(rows, { ...defaultCharting, type: 'candles' })
    const heikin = transformCandles(rows, { ...defaultCharting, type: 'heikinAshi' })
    const renko = transformCandles(rows, { ...defaultCharting, type: 'renko' })
    expect(raw.capabilities.rawPriceOverlay).toBe(true)
    expect(heikin.capabilities.rawPriceOverlay).toBe(false)
    expect(renko.capabilities.rawPriceOverlay).toBe(false)
    expect(heikin.capabilities.replay).toBe(true)
    expect(renko.capabilities.replay).toBe(false)
    expect(renko.capabilities.timeAxis).toBe(false)
    // Raw source coverage is preserved even when the display is transformed.
    expect(renko.sourceFrom).toBe(rows[0].timestamp)
    expect(renko.sourceTo).toBe(rows[1].timestamp)
    expect(renko.sourceCount).toBe(rows.length - 1)
  })
})
