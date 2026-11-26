import { atr, emaValues, rsiValues, smaValues, supertrend, type Series } from '../backtest/indicators'
import { regression, rollingMoments } from '../advanced-math'
import { extrema, rollingAverage, technicalStudy, wilder } from '../technical-studies'
import { additionalTa, extraTa } from './extra-ta'
import type { ScriptBar } from './runtime'
import type { Literal } from './syntax'

export type Samples = Literal[]
export type Data = Literal | Samples | Record<string, Samples>
export const sample = (data: Data, i: number): Literal => {
  if (Array.isArray(data)) return data[i]
  return typeof data === 'object' ? undefined : data
}
export const finite = (value: number) => (Number.isFinite(value) ? value : undefined)

export function calculateTa(
  name: string,
  args: Data[],
  bars: ScriptBar[],
  confirmedCount: number,
  volume: Series,
  charge: (cost: number) => void,
  invalid: (message: string) => never,
): Data {
  if (extraTa.has(name)) return additionalTa(name, args, bars, volume, charge, invalid)
  const n = bars.length
  const each = <T>(f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i))
  const numbers = (arg: number): Series =>
    Array.isArray(args[arg]) ? (args[arg] as Series) : each(() => args[arg] as number | undefined)
  const bounded = (arg: number, minimum = 1) => {
    const value = args[arg]
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > 5_000)
      return invalid('Lookbacks must be integers from ' + minimum + ' to 5,000.')
    return value
  }
  const multiplier = (arg: number) => {
    const value = args[arg]
    if (typeof value !== 'number' || value <= 0 || value > 100)
      return invalid('Multiplier must be greater than zero and at most 100.')
    return value
  }
  charge(n * 4)
  if (name === 'atr') return atr(bars, bounded(0))
  if (name === 'supertrend') return { ...supertrend(bars, bounded(0), multiplier(1)) }
  if (name === 'adx' || name === 'cci') {
    const length = bounded(0)
    if (name === 'cci') charge(n * length)
    const result = technicalStudy
      .get(name.toUpperCase())!
      .calc(bars, name === 'adx' ? [length, bounded(1)] : [length])
    return result.map((row) => row[name])
  }
  if (name === 'vwap') {
    let day: number | undefined,
      total = 0,
      weighted = 0,
      missing = false
    return each((i) => {
      const bar = bars[i],
        key = Math.floor(bar.timestamp / 86_400_000),
        quantity = volume[i]
      if (day !== key) {
        day = key
        total = weighted = 0
        missing = false
      }
      if (quantity === undefined) missing = true
      if (missing) return
      weighted += quantity! * ((bar.high + bar.low + bar.close) / 3)
      total += quantity!
      return total > 0 ? finite(weighted / total) : undefined
    })
  }
  if (name === 'obv') {
    let total = 0,
      complete = true
    return each((i) => {
      const quantity = volume[i]
      if (quantity === undefined) complete = false
      if (!complete) return
      total += Math.sign(bars[i].close - (bars[i - 1]?.close ?? bars[i].close)) * quantity!
      return finite(total)
    })
  }
  if (name === 'mfi') {
    const length = bounded(0)
    const typical = bars.map(({ high, low, close }) => (high + low + close) / 3)
    const flow = (up: boolean) =>
      rollingAverage(
        each((i) => {
          const v = volume[i]
          if (i === 0 || v === undefined) return
          const sign = up ? typical[i] > typical[i - 1] : typical[i] < typical[i - 1]
          return sign ? typical[i] * v : 0
        }),
        length,
      )
    const up = flow(true),
      down = flow(false)
    return each((i) => {
      const u = up[i],
        d = down[i]
      if (u === undefined || d === undefined) return
      return d ? 100 - 100 / (1 + u / d) : u ? 100 : 50
    })
  }
  if (name === 'stochastic') {
    const length = bounded(0),
      smooth = bounded(1),
      signal = bounded(2)
    const top = extrema(
      bars.map((bar) => bar.high),
      length,
      true,
    )
    const bottom = extrema(
      bars.map((bar) => bar.low),
      length,
      false,
    )
    const raw = each((i) => {
      const h = top[i],
        l = bottom[i]
      if (h === undefined || l === undefined || h === l) return
      return (100 * (bars[i].close - l)) / (h - l)
    })
    const k = smaValues(raw, smooth)
    return { k, d: smaValues(k, signal) }
  }
  if (name === 'barssince') {
    let last: number | undefined
    return each((i) => {
      if (sample(args[0], i) === true) last = i
      return last === undefined ? undefined : i - last
    })
  }
  if (name === 'valuewhen') {
    const occurrence = bounded(2, 0),
      size = occurrence + 1
    const hits: Samples = Array(size).fill(undefined)
    let count = 0
    return each((i) => {
      if (sample(args[0], i) === true) hits[count++ % size] = sample(args[1], i)
      return count >= size ? hits[count % size] : undefined
    })
  }
  const values = numbers(0)
  if (['cross', 'crossover', 'crossunder'].includes(name)) {
    const other = numbers(1)
    return each((i) => {
      const a = values[i],
        b = other[i],
        p = values[i - 1],
        q = other[i - 1]
      if (a === undefined || b === undefined || p === undefined || q === undefined) return false
      return (name !== 'crossunder' && a > b && p <= q) || (name !== 'crossover' && a < b && p >= q)
    })
  }
  const length = bounded(1, name.startsWith('pivot') ? 0 : 1)
  switch (name) {
    case 'sma':
      return smaValues(values, length)
    case 'ema':
      return emaValues(values, length)
    case 'rsi':
      return rsiValues(values, length)
    case 'rma':
      return wilder(values, length)
    case 'wma':
      return rollingAverage(values, length, true)
    case 'hma': {
      const half = rollingAverage(values, Math.max(1, Math.floor(length / 2)), true)
      const full = rollingAverage(values, length, true)
      return rollingAverage(
        each((i) =>
          half[i] === undefined || full[i] === undefined ? undefined : 2 * half[i]! - full[i]!,
        ),
        Math.round(Math.sqrt(length)),
        true,
      )
    }
    case 'sum':
      return smaValues(values, length).map((v) => (v === undefined ? undefined : v * length))
    case 'highest':
      return extrema(values, length, true)
    case 'lowest':
      return extrema(values, length, false)
    case 'linreg':
      return length === 1 ? values : regression(values, length).map((v) => v?.fit)
    case 'change':
    case 'roc':
      return each((i) => {
        const current = values[i],
          previous = values[i - length]
        if (current === undefined || previous === undefined) return
        return finite(name === 'change' ? current - previous : 100 * (current / previous - 1))
      })
    case 'bb':
    case 'variance':
    case 'stdev': {
      const moments = rollingMoments(values, length)
      if (name !== 'bb')
        return moments.map((v) =>
          v === undefined ? undefined : name === 'variance' ? v.deviation ** 2 : v.deviation,
        )
      const factor = multiplier(2)
      return {
        middle: moments.map((v) => v?.mean),
        upper: moments.map((v) => v && v.mean + v.deviation * factor),
        lower: moments.map((v) => v && v.mean - v.deviation * factor),
      }
    }
    case 'macd': {
      const slow = bounded(2),
        signalLength = bounded(3)
      if (length >= slow) return invalid('MACD fast lookback must be smaller than slow.')
      const first = emaValues(values, length),
        second = emaValues(values, slow)
      const line = each((i) =>
        first[i] === undefined || second[i] === undefined ? undefined : first[i]! - second[i]!,
      )
      const signal = emaValues(line, signalLength)
      return {
        line,
        signal,
        histogram: each((i) => (signal[i] === undefined ? undefined : line[i]! - signal[i]!)),
      }
    }
    case 'pivothigh':
    case 'pivotlow': {
      const right = bounded(2, 0)
      charge(n * (length + right))
      const high = name === 'pivothigh'
      return each((i) => {
        const pivot = i - right,
          value = values[pivot]
        if (i >= confirmedCount || pivot < length || value === undefined) return
        for (let j = pivot - length; j <= i; j++) {
          if (j === pivot) continue
          const peer = values[j]
          if (peer === undefined || (high ? peer >= value : peer <= value)) return
        }
        return value
      })
    }
    default:
      return invalid('Unknown technical analysis operation.')
  }
}
