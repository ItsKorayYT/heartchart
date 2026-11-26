import { quantitativeStudies, regression, rollingMoments } from '../advanced-math'
import { atr, emaValues, smaValues, type Series } from '../backtest/indicators'
import { extrema, technicalStudy } from '../technical-studies'
import type { ScriptBar } from './runtime'
import { finite, sample, type Data } from './ta'

export const extraTa = new Set([
  'correlation',
  'covariance',
  'beta',
  'weighted_mean',
  'median',
  'mode',
  'rank',
  'percentile',
  'percentile_rank',
  'zscore',
  'regression',
  'tr',
  'donchian',
  'keltner',
  'chop',
  'dm',
  'momentum',
  'fisher',
  'williams',
  'ulcer',
  'eom',
  'kama',
  'dema',
  'tema',
  'zlema',
  'trix',
  'ao',
  'rvi',
  'stochrsi',
  'ad',
  'cmf',
])
const pairStats = new Set(['correlation', 'covariance', 'beta', 'weighted_mean'])
const orderStats = new Set(['median', 'mode', 'rank', 'percentile', 'percentile_rank'])
const marketLength = new Set([
  'donchian',
  'keltner',
  'chop',
  'dm',
  'fisher',
  'williams',
  'eom',
  'ao',
  'rvi',
  'stochrsi',
  'cmf',
])

export function additionalTa(
  name: string,
  args: Data[],
  bars: ScriptBar[],
  volume: Series,
  charge: (amount: number) => void,
  invalid: (message: string) => never,
): Data {
  const each = <T>(f: (i: number) => T) => Array.from({ length: bars.length }, (_, i) => f(i))
  const value = (argument: number, i: number) =>
    i < 0 ? undefined : (sample(args[argument], i) as number | undefined)
  const number = (slot: number, low: number, high: number, whole = false) => {
    const n = args[slot]
    if (typeof n !== 'number' || n < low || n > high || (whole && !Number.isInteger(n)))
      return invalid('Invalid lookback or factor.')
    return n
  }
  const period = (slot: number) => number(slot, 1, 5000, true)
  charge(bars.length * 6)
  if (name === 'tr') return atr(bars, 1)
  const pressure = (i: number) => {
    const bar = bars[i],
      qty = volume[i],
      range = bar.high - bar.low
    if (qty === undefined) return
    return range === 0 ? 0 : ((2 * bar.close - bar.high - bar.low) / range) * qty
  }
  if (name === 'ad') {
    let sum = 0,
      missing = false
    return each((i) => {
      const pressureHere = pressure(i)
      missing ||= pressureHere === undefined
      if (!missing) return finite((sum += pressureHere!))
    })
  }
  const n = period(pairStats.has(name) ? 2 : marketLength.has(name) ? 0 : 1)
  if (pairStats.has(name)) {
    let originX: number | undefined, originY: number | undefined
    let count = 0,
      sx = 0,
      sy = 0,
      xx = 0,
      yy = 0,
      xy = 0
    function add(i: number, sign: number) {
      const left = value(0, i),
        right = value(1, i)
      if (left === undefined || right === undefined || (name === 'weighted_mean' && right < 0)) return
      originX ??= name === 'weighted_mean' ? 0 : left
      originY ??= name === 'weighted_mean' ? 0 : right
      const x = left - originX,
        y = right - originY
      count += sign
      sx += sign * x
      sy += sign * y
      xx += sign * x * x
      yy += sign * y * y
      xy += sign * x * y
    }
    return each((i) => {
      add(i, 1)
      if (i >= n) add(i - n, -1)
      if (count !== n) return
      if (name === 'weighted_mean') return sy ? finite(xy / sy) : undefined
      const covariance = xy - (sx * sy) / n
      if (name === 'covariance') return covariance / n
      const varY = yy - (sy * sy) / n
      if (varY <= 0) return
      if (name === 'beta') return finite(covariance / varY)
      const varX = xx - (sx * sx) / n
      return varX > 0 ? Math.min(1, Math.max(-1, covariance / Math.sqrt(varX * varY))) : undefined
    })
  }
  if (orderStats.has(name)) {
    const percentile = name === 'percentile' ? number(2, 0, 100) : 50
    charge(bars.length * n * (['median', 'percentile'].includes(name) ? Math.ceil(Math.log2(n + 1)) : 1))
    return each((i) => {
      if (i < n - 1) return
      const window: number[] = []
      for (let j = i - n + 1; j <= i; j++) {
        const x = value(0, j)
        if (x === undefined) return
        window.push(x)
      }
      if (name === 'rank' || name === 'percentile_rank') {
        const point = window.at(-1)!
        let less = 0,
          equal = 0
        for (const v of window) {
          if (v < point) less++
          else if (v === point) equal++
        }
        return name === 'rank' ? less + (equal + 1) / 2 : (100 * (less + equal / 2)) / n
      }
      if (name === 'mode') {
        const counts = new Map<number, number>()
        let best = window[0],
          frequency = 0
        for (const v of window) {
          const count = (counts.get(v) ?? 0) + 1
          counts.set(v, count)
          if (count > frequency || (count === frequency && v < best)) {
            frequency = count
            best = v
          }
        }
        return best
      }
      window.sort((a, b) => a - b)
      const k = ((n - 1) * percentile) / 100,
        index = Math.floor(k)
      return window[index] + (window[Math.ceil(k)] - window[index]) * (k - index)
    })
  }
  if (name === 'donchian') {
    const upper = extrema(
      bars.map((bar) => bar.high),
      n,
      true,
    )
    const lower = extrema(
      bars.map((bar) => bar.low),
      n,
      false,
    )
    return {
      upper,
      lower,
      middle: each((i) => (upper[i] === undefined ? undefined : (upper[i]! + lower[i]!) / 2)),
    }
  }
  if (name === 'keltner') {
    const middle = emaValues(
        bars.map((bar) => bar.close),
        n,
      ),
      width = atr(bars, period(1)),
      k = number(2, 0.0001, 100)
    const band = (sign: number) =>
      each((i) =>
        middle[i] === undefined || width[i] === undefined
          ? undefined
          : middle[i]! + sign * width[i]! * k,
      )
    return { middle, upper: band(1), lower: band(-1) }
  }
  if (name === 'fisher') {
    const rows = quantitativeStudies.FISHER.calculate!(bars, [n], { interval: '1h' })
    return {
      value: rows.map((row) => row.value as number | undefined),
      trigger: rows.map((row) => row.trigger as number | undefined),
    }
  }
  if (name === 'chop')
    return quantitativeStudies.CHOP.calculate!(bars, [n], { interval: '1h' }).map(
      (row) => row.value as number | undefined,
    )
  if (name === 'williams')
    return technicalStudy
      .get('WR')!
      .calc(bars, [n])
      .map((row) => row.wr)
  if (name === 'dm') {
    const rows = technicalStudy.get('ADX')!.calc(bars, [n, n])
    return { plus: rows.map((row) => row.plus), minus: rows.map((row) => row.minus) }
  }
  if (name === 'cmf') {
    const flow = smaValues(each(pressure), n),
      quantity = smaValues(volume, n)
    return each((i) => (flow[i] === undefined || !quantity[i] ? undefined : flow[i]! / quantity[i]!))
  }
  if (name === 'eom')
    return smaValues(
      each((i) => {
        if (!i || !volume[i]) return
        const a = bars[i],
          b = bars[i - 1]
        return (((a.high + a.low - b.high - b.low) / 2) * (a.high - a.low)) / volume[i]!
      }),
      n,
    )
  if (name === 'ao') {
    const mids = bars.map((bar) => (bar.high + bar.low) / 2)
    const fast = smaValues(mids, n),
      slow = smaValues(mids, period(1))
    return each((i) =>
      fast[i] === undefined || slow[i] === undefined ? undefined : fast[i]! - slow[i]!,
    )
  }
  if (name === 'rvi') {
    const weighted = (extract: (bar: ScriptBar) => number) =>
      smaValues(
        each((i) =>
          i < 3
            ? undefined
            : (extract(bars[i]) +
                2 * extract(bars[i - 1]) +
                2 * extract(bars[i - 2]) +
                extract(bars[i - 3])) /
              6,
        ),
        n,
      )
    const change = weighted((bar) => bar.close - bar.open),
      range = weighted((bar) => bar.high - bar.low)
    return each((i) => (change[i] === undefined || !range[i] ? undefined : change[i]! / range[i]!))
  }
  if (name === 'stochrsi') {
    const window = period(1),
      k = period(2),
      d = period(3)
    const rows = technicalStudy.get('STOCHRSI')!.calc(bars, [n, window, k, d])
    return { k: rows.map((row) => row.k), d: rows.map((row) => row.d) }
  }
  const values = each((i) => value(0, i))
  if (name === 'zscore')
    return rollingMoments(values, n).map((moments, i) =>
      moments?.deviation ? (values[i]! - moments.mean) / moments.deviation : undefined,
    )
  if (name === 'regression') {
    if (n < 2) return invalid('Regression needs at least two observations.')
    const fits = regression(values, n),
      moments = rollingMoments(values, n)
    const step = each((i) => (fits[i] ? ((fits[i]!.fit - moments[i]!.mean) * 2) / (n - 1) : undefined))
    return {
      slope: step,
      intercept: each((i) => (step[i] === undefined ? undefined : fits[i]!.fit - step[i]! * (n - 1))),
      stderr: fits.map((fit) => (fit && n > 2 ? fit.deviation * Math.sqrt(n / (n - 2)) : undefined)),
    }
  }
  if (name === 'momentum')
    return each((i) =>
      values[i] === undefined || values[i - n] === undefined ? undefined : values[i]! - values[i - n]!,
    )
  if (name === 'ulcer') {
    const peak = extrema(values, n, true)
    return smaValues(
      each((i) =>
        peak[i] && values[i] !== undefined ? ((values[i]! / peak[i]! - 1) * 100) ** 2 : undefined,
      ),
      n,
    ).map((v) => (v === undefined ? undefined : Math.sqrt(v)))
  }
  if (name === 'kama') {
    const fast = 2 / (period(2) + 1),
      slow = 2 / (period(3) + 1)
    const moves = smaValues(
      each((i) =>
        values[i] === undefined || values[i - 1] === undefined
          ? undefined
          : Math.abs(values[i]! - values[i - 1]!),
      ),
      n,
    )
    let last: number | undefined
    return each((i) => {
      if (moves[i] === undefined || values[i] === undefined || values[i - n] === undefined) {
        last = undefined
        return
      }
      const efficiency = moves[i]
        ? Math.min(1, Math.abs(values[i]! - values[i - n]!) / (moves[i]! * n))
        : 0
      const alpha = (efficiency * (fast - slow) + slow) ** 2
      return (last = last === undefined ? values[i] : last + alpha * (values[i]! - last))
    })
  }
  if (name === 'zlema') {
    const lag = Math.floor((n - 1) / 2)
    return emaValues(
      each((i) =>
        values[i] === undefined || values[i - lag] === undefined
          ? undefined
          : 2 * values[i]! - values[i - lag]!,
      ),
      n,
    )
  }
  const first = emaValues(values, n),
    second = emaValues(first, n)
  if (name === 'dema')
    return each((i) =>
      first[i] === undefined || second[i] === undefined ? undefined : 2 * first[i]! - second[i]!,
    )
  const third = emaValues(second, n)
  if (name === 'trix')
    return each((i) =>
      third[i] === undefined || !third[i - 1] ? undefined : 100 * (third[i]! / third[i - 1]! - 1),
    )
  return each((i) =>
    third[i] === undefined || second[i] === undefined || first[i] === undefined
      ? undefined
      : 3 * first[i]! - 3 * second[i]! + third[i]!,
  )
}
