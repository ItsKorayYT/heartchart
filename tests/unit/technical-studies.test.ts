import { expect, it } from 'vitest'
import { technicalStudy, validTechnicalParams } from '../../src/lib/technical-studies'

const bars = (closes: number[]) => closes.map((close, i) => ({
  timestamp: (i + 1) * 60000, close, high: close + 1, low: close - 1, volume: i + 1,
}))
const rising = bars([10, 11, 12, 13, 14, 15, 16])
const run = (name: string, params: number[], rows = rising) => technicalStudy.get(name)!.calc(rows, params)

it('matches weighted and nested exponential averages with correct warmups', () => {
  expect(run('WMA', [3])[1].wma).toBeUndefined()
  expect(run('WMA', [3])[2].wma).toBeCloseTo(68 / 6)
  expect(run('HMA', [4])[3].hma).toBeUndefined()
  expect(run('HMA', [4])[4].hma).toBeCloseTo(14)
  expect(run('DEMA', [2])[1].dema).toBeUndefined()
  expect(run('DEMA', [2])[2].dema).toBeCloseTo(12)
  expect(run('TEMA', [2])[2].tema).toBeUndefined()
  expect(run('TEMA', [2])[3].tema).toBeCloseTo(13)
})

it('matches channel extrema, ATR bands, trend switching and displaced cloud inputs', () => {
  expect(run('DONCHIAN', [3])[2]).toEqual({ upper: 13, lower: 9, center: 11 })
  expect(run('KELTNER', [3, 2, 2])[2]).toEqual({ center: 11, upper: 15, lower: 7 })
  const trend = run('SUPERTREND', [2, 1])
  expect(trend.map((row) => row.trend).slice(0, 5)).toEqual([undefined, 13, 13, 13, 12])
  const cloud = run('ICHIMOKU', [2, 3, 4, 2])
  expect(cloud[4].spanB).toBeUndefined()
  expect(cloud[5].spanA).toBe(12.25)
  expect(cloud[5].spanB).toBe(11.5)
  expect(cloud[2].lagging).toBe(14)
  expect(run('SAR', [.1, .1, .2])[3].sar).toBeCloseTo(9.8)
})

it('matches independent oscillator, volume and anchored price references', () => {
  const adx = run('ADX', [3, 3])
  expect(adx[4].adx).toBeUndefined()
  expect(adx[5]).toEqual({ adx: 100, plus: 50, minus: 0 })
  const stochastic = run('STOCHRSI', [2, 2, 1, 1], bars([10, 11, 12, 11, 12]))
  expect(stochastic[3]).toEqual({ k: 0, d: 0 })
  expect(stochastic[4]).toEqual({ k: 100, d: 100 })
  expect(run('CCI', [3])[2].cci).toBeCloseTo(100)
  expect(run('WR', [3])[2].wr).toBe(-25)
  expect(run('ROC', [2])[2].roc).toBeCloseTo(20)
  const variable = bars([10, 12, 11])
  expect(run('MFI', [2], variable)[2].mfi).toBeCloseTo(2400 / 57)
  expect(run('OBV', [], variable).map((row) => row.obv)).toEqual([0, 2, -1])
  expect(run('CMF', [2], [
    { ...rising[0], high: 12, low: 8, close: 11, volume: 2 },
    { ...rising[1], high: 12, low: 8, close: 9, volume: 6 },
  ])[1].cmf).toBe(-0.25)
  expect(run('AVWAP', [120000])[0].vwap).toBeUndefined()
  expect(run('AVWAP', [120000])[2].vwap).toBeCloseTo(11.6)
})

it('allows fractional multipliers and acceleration while rejecting bad lookbacks', () => {
  expect(validTechnicalParams('KELTNER', [20, 10, 1.75])).toBe(true)
  expect(validTechnicalParams('HMA', [2.5])).toBe(false)
  expect(validTechnicalParams('SAR', [.5, .02, .2])).toBe(false)
  expect(validTechnicalParams('AVWAP', [0])).toBe(true)
})
