import { extrema } from './technical-studies'
import { field, line, type AdvancedResult, type AdvancedStudy, type StudyBar, type StudyMark } from './advanced-study-types'

type Kind = 'swing' | 'classification' | 'bos' | 'choch' | 'equal'
type Swing = { value: number; broken: boolean }
const swingFields = [field('Bars left', 3), field('Confirmation bars right', 3)]

/** Emits confirmed events at their detection bar. Past results never change. */
export function structure(bars: StudyBar[], left: number, right: number, tolerance: number, kind: Kind) {
  const highs = bars.map((b) => b.high), lows = bars.map((b) => b.low)
  const leftHigh = extrema(highs, left, true), rightHigh = extrema(highs, right, true)
  const leftLow = extrema(lows, left, false), rightLow = extrema(lows, right, false)
  let high: Swing | undefined, low: Swing | undefined, trend = 0
  return bars.map((bar, i): AdvancedResult => {
    const marks: StudyMark[] = []
    const direction = high && !high.broken && bar.close > high.value ? 1
      : low && !low.broken && bar.close < low.value ? -1 : 0
    if (direction) {
      const level = direction > 0 ? high! : low!
      level.broken = true
      const reversal = trend !== 0 && trend !== direction
      if ((kind === 'bos' && !reversal) || (kind === 'choch' && reversal))
        marks.push({ value: level.value, text: reversal ? 'CHoCH' : 'BOS', down: direction < 0 })
      trend = direction
    }
    const index = i - right
    if (index >= left) {
      if (highs[index] > leftHigh[index - 1]! && highs[index] > rightHigh[i]!) {
        const value = highs[index]
        if (kind === 'swing') marks.push({ value, text: 'SH' })
        else if (kind === 'classification' && high && high.value !== value) marks.push({ value, text: value > high.value ? 'HH' : 'LH' })
        else if (kind === 'equal' && high && Math.abs(value - high.value) <= Math.abs(high.value) * tolerance / 100)
          marks.push({ value, text: 'EQH' })
        high = { value, broken: false }
      }
      if (lows[index] < leftLow[index - 1]! && lows[index] < rightLow[i]!) {
        const value = lows[index]
        if (kind === 'swing') marks.push({ value, text: 'SL', down: true })
        else if (kind === 'classification' && low && low.value !== value) marks.push({ value, text: value > low.value ? 'HL' : 'LL', down: true })
        else if (kind === 'equal' && low && Math.abs(value - low.value) <= Math.abs(low.value) * tolerance / 100)
          marks.push({ value, text: 'EQL', down: true })
        low = { value, broken: false }
      }
    }
    return marks.length ? { marks } : {}
  })
}

function pattern(label: string, description: string, kind: Kind, keywords?: string): AdvancedStudy {
  return {
    label, description, keywords, category: 'Market structure', overlay: true, pattern: true,
    fields: kind === 'equal' ? [...swingFields, field('Tolerance %', .1, { min: 0, decimal: true })] : swingFields,
    figures: [],
    calculate: (bars, [left, right, tolerance = 0]) => structure(bars, left, right, tolerance, kind),
  }
}

type Gap = { lower: number; upper: number; created: number }
export const structureStudies: Record<string, AdvancedStudy> = {
  FVG: {
    label: 'Fair Value Gaps', category: 'Market structure', keywords: 'FVG imbalance',
    description: 'Tracks the latest bullish and bearish three-candle wick gaps. A gap appears after the third candle closes.',
    overlay: true, pattern: true, mitigation: true,
    fields: [field('Minimum gap %', 0, { min: 0, decimal: true }), field('Maximum age (bars)', 100)],
    figures: [line('bullHigh', 'Bull upper'), line('bullLow', 'Bull lower'), line('bearHigh', 'Bear upper'), line('bearLow', 'Bear lower')],
    fill: [['bullHigh', 'bullLow'], ['bearHigh', 'bearLow']],
    calculate: (bars, [min, age], { mitigation = 'fill' }) => {
      let bull: Gap | undefined, bear: Gap | undefined
      return bars.map((bar, i): AdvancedResult => {
        if (bull && (i - bull.created >= age || (mitigation === 'close' ? bar.close <= bull.upper
          : bar.low <= (mitigation === 'touch' ? bull.upper : bull.lower)))) bull = undefined
        if (bear && (i - bear.created >= age || (mitigation === 'close' ? bar.close >= bear.lower
          : bar.high >= (mitigation === 'touch' ? bear.lower : bear.upper)))) bear = undefined
        const first = bars[i - 2], marks: StudyMark[] = []
        if (first) {
          if (bar.low > first.high && bar.low - first.high >= Math.abs(first.high) * min / 100) {
            bull = { lower: first.high, upper: bar.low, created: i }
            marks.push({ value: bar.low, text: 'FVG ↑', down: true })
          }
          if (bar.high < first.low && first.low - bar.high >= Math.abs(first.low) * min / 100) {
            bear = { lower: bar.high, upper: first.low, created: i }
            marks.push({ value: bar.high, text: 'FVG ↓' })
          }
        }
        return { bullHigh: bull?.upper, bullLow: bull?.lower, bearHigh: bear?.upper, bearLow: bear?.lower, marks }
      })
    },
  },
  SWING: pattern('Swing Highs and Lows', 'Confirms strict local extrema after the configured right-hand candles close.', 'swing', 'swing pivot fractal'),
  HHLL: pattern('Higher and Lower Highs and Lows', 'Compares a newly confirmed swing with the prior confirmed swing on the same side.', 'classification', 'HH HL LH LL'),
  BOS: pattern('Break of Structure', 'Marks the first confirmed close through a swing in the current direction, or the first break in an unclassified trend.', 'bos', 'BOS'),
  CHOCH: pattern('Change of Character', 'Marks the first confirmed close through a swing against the established break direction.', 'choch', 'CHoCH reversal'),
  EQUAL: pattern('Equal Highs and Lows', 'Compares consecutive confirmed swings on each side using the selected percent tolerance.', 'equal', 'EQH EQL equal liquidity'),
}
