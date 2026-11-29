/**
 * Guards the integrated feature inventory.
 *
 * The merge must preserve both branches' user-facing capabilities, not just
 * their tests. These assertions are intentionally inventory-style: they make a
 * silent feature removal fail loudly.
 */
import { describe, expect, it } from 'vitest'
import { catalogue, toolNames } from '../../src/lib/studies'
import { exchangeIds } from '../../src/lib/exchanges/types'
import { examples } from '../../src/lib/script/examples'
import { signatures } from '../../src/lib/script/builtins'
import { chartTypeLabels, transformedChartTypes } from '../../src/lib/charting/types'

describe('integrated feature inventory', () => {
  it('keeps every market-data provider and built-in indicator', () => {
    expect(exchangeIds).toHaveLength(17)
    expect(catalogue).toHaveLength(62)
  })

  it('keeps the Heartchart Script library and examples', () => {
    const ta = [...signatures.keys()].filter((name) => name.startsWith('ta.'))
    console.log('TA_FUNCTION_COUNT', ta.length)
    expect(examples).toHaveLength(23)
    expect(ta.length).toBe(62)
    for (const name of ['ta.ema', 'ta.rsi', 'ta.correlation', 'ta.zscore', 'ta.regression'])
      expect(signatures.has(name), name).toBe(true)
  })

  it('keeps every advanced chart representation selectable', () => {
    for (const label of [
      'Candles',
      'Hollow candles',
      'OHLC bars',
      'Line',
      'Area',
      'Baseline',
      'Step line',
      'High-low',
      'Heikin Ashi',
      'Renko',
      'Range bars',
      'Kagi',
      'Point & Figure',
    ])
      expect(Object.values(chartTypeLabels)).toContain(label)
    expect(transformedChartTypes).toHaveLength(5)
  })

  it('keeps the advanced drawing tools alongside the original set', () => {
    const names = Object.keys(toolNames)
    expect(names).toHaveLength(49)
    for (const tool of [
      'segment',
      'horizontalStraightLine',
      'horizontalRayLine',
      'horizontalSegment',
      'verticalRayLine',
      'verticalSegment',
      'crossLine',
      'parallelStraightLine',
      'fibonacciLine',
      'fibonacciChannel',
      'timeCycles',
      'rectangle',
      'rotatedRectangle',
      'longPosition',
      'fibonacciTimeZones',
      'fibonacciFan',
      'gannFan',
      'andrewsPitchfork',
      'regressionChannel',
      'trendFibExtension',
      'anchoredVwap',
      'anchoredVolumeProfile',
      'fixedRangeVolumeProfile',
      'elliottWave',
      'priceTimeProjection',
      'supportResistance',
      'brush',
      'callout',
      'measure',
    ])
      expect(names, tool).toContain(tool)
  })
})
