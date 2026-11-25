import { wilderAtr } from './calculations'

type Bar = { timestamp: number; high: number; low: number; close: number; volume?: number }
type Sample = number | undefined
export type StudyResult = Record<string, Sample>
type Category = 'Trend' | 'Momentum' | 'Volatility' | 'Volume'
interface TechnicalStudy {
  name: string
  label: string
  params: number[]
  parameterNames: string[]
  fractions?: number[]
  overlay: boolean
  color: string
  category: Category
  figures: [string, string][]
  calc: (bars: Bar[], params: number[]) => StudyResult[]
}

const typical = (bar: Bar) => (bar.high + bar.low + bar.close) / 3
const linear = (values: Sample[], key: string) => values.map((value) => value === undefined ? {} : { [key]: value })

export function rollingAverage(values: Sample[], period: number, weighted = false) {
  let sum = 0, weight = 0, count = 0
  return values.map((value, index) => {
    weight += (value ?? 0) * period - sum
    sum += value ?? 0
    count += value === undefined ? 0 : 1
    if (index >= period) {
      const old = values[index - period]
      sum -= old ?? 0
      count -= old === undefined ? 0 : 1
    }
    if (count !== period) return undefined
    return weighted ? weight / (period * (period + 1) / 2) : sum / period
  })
}

function smooth(values: Sample[], period: number, alpha: number) {
  let total = 0, count = 0, prior: Sample
  return values.map((value) => {
    if (value === undefined) {
      total = count = 0
      prior = undefined
      return undefined
    }
    if (prior !== undefined) return prior += (value - prior) * alpha
    total += value
    if (++count === period) return prior = total / period
    return undefined
  })
}

export const ema = (values: Sample[], length: number) => smooth(values, length, 2 / (length + 1))
export const wilder = (values: Sample[], length: number) => smooth(values, length, 1 / length)

export function extrema(values: Sample[], period: number, upper: boolean): Sample[] {
  const queue: number[] = []
  let head = 0, lastGap = -1
  return values.map((value, index) => {
    while (queue[head] <= index - period) head++
    if (value === undefined) lastGap = index
    else {
      while (queue.length > head && (upper ? values[queue.at(-1)!]! <= value : values[queue.at(-1)!]! >= value))
        queue.pop()
      queue.push(index)
    }
    return index >= period - 1 && lastGap <= index - period ? values[queue[head]] : undefined
  })
}

function windowPrices(bars: Bar[], period: number) {
  return {
    highest: extrema(bars.map((bar) => bar.high), period, true),
    lowest: extrema(bars.map((bar) => bar.low), period, false),
  }
}

function supertrend(bars: Bar[], [length, multiplier]: number[]) {
  const ranges = wilderAtr(bars, length)
  let upper: Sample, lower: Sample, up = false
  return bars.map((bar, i) => {
    const atr = ranges[i].atr
    if (atr === undefined) return {}
    const middle = (bar.high + bar.low) / 2
    const top = middle + multiplier * atr, bottom = middle - multiplier * atr
    const previousClose = bars[i - 1]?.close
    if (upper === undefined || lower === undefined) {
      upper = top
      lower = bottom
    } else {
      upper = top < upper || previousClose > upper ? top : upper
      lower = bottom > lower || previousClose < lower ? bottom : lower
      up = up ? bar.close >= lower : bar.close > upper
    }
    return { trend: up ? lower : upper }
  })
}

function ichimoku(bars: Bar[], [fast, slow, long, displacement]: number[]) {
  const mid = (length: number) => {
    const { highest, lowest } = windowPrices(bars, length)
    return highest.map((high, i) => high === undefined ? undefined : (high + lowest[i]!) / 2)
  }
  const conversion = mid(fast), base = mid(slow), spanB = mid(long)
  return bars.map((_, i) => {
    const projected = i - displacement
    const a = conversion[projected], b = base[projected]
    return {
      conversion: conversion[i], base: base[i],
      spanA: a !== undefined && b !== undefined ? (a + b) / 2 : undefined,
      spanB: spanB[projected], lagging: bars[i + displacement]?.close,
    }
  })
}

function stochasticRsi(bars: Bar[], [length, window, kLength, dLength]: number[]) {
  const gains: Sample[] = [undefined], losses: Sample[] = [undefined]
  for (let i = 1; i < bars.length; i++) {
    const delta = bars[i].close - bars[i - 1].close
    gains.push(Math.max(delta, 0))
    losses.push(Math.max(-delta, 0))
  }
  const pos = wilder(gains, length), neg = wilder(losses, length)
  const rsi = pos.map((gain, i) => {
    const loss = neg[i]
    if (gain === undefined || loss === undefined) return
    return loss ? 100 - 100 / (1 + gain / loss) : gain ? 100 : 50
  })
  const min = extrema(rsi, window, false), max = extrema(rsi, window, true)
  const raw = rsi.map((value, i) =>
    value !== undefined && min[i] !== undefined && max[i] !== min[i]
      ? 100 * (value - min[i]!) / (max[i]! - min[i]!) : undefined)
  const k = rollingAverage(raw, kLength), d = rollingAverage(k, dLength)
  return bars.map((_, i) => ({ k: k[i], d: d[i] }))
}

function adx(bars: Bar[], [length, smoothing]: number[]) {
  const pos: Sample[] = [undefined], neg: Sample[] = [undefined], tr: Sample[] = [undefined]
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i], previous = bars[i - 1]
    const up = bar.high - previous.high, down = previous.low - bar.low
    pos.push(up > down && up > 0 ? up : 0)
    neg.push(down > up && down > 0 ? down : 0)
    tr.push(Math.max(bar.high - bar.low, Math.abs(bar.high - previous.close), Math.abs(bar.low - previous.close)))
  }
  const range = wilder(tr, length), positive = wilder(pos, length), negative = wilder(neg, length)
  const plus = range.map((r, i) => r === undefined ? undefined : r ? 100 * positive[i]! / r : 0)
  const minus = range.map((r, i) => r === undefined ? undefined : r ? 100 * negative[i]! / r : 0)
  const dx = plus.map((p, i) => {
    const m = minus[i]
    return p === undefined || m === undefined ? undefined : (p + m ? 100 * Math.abs(p - m) / (p + m) : 0)
  })
  const trend = wilder(dx, smoothing)
  return bars.map((_, i) => ({ adx: trend[i], plus: plus[i], minus: minus[i] }))
}

function cci(bars: Bar[], [period]: number[]) {
  const values = bars.map(typical)
  const averages = rollingAverage(values, period)
  return linear(averages.map((mean, i) => {
    if (mean === undefined) return
    let deviation = 0
    for (let j = i - period + 1; j <= i; j++) deviation += Math.abs(values[j] - mean)
    return deviation ? (values[i] - mean) / (0.015 * deviation / period) : 0
  }), 'cci')
}

function moneyFlow(bars: Bar[], [period]: number[]) {
  const typicals = bars.map(typical)
  const direction = typicals.map((value, i) => Math.sign(value - (typicals[i - 1] ?? value)))
  const raw = bars.map((bar, i) => typicals[i] * (bar.volume ?? 0))
  const pos = rollingAverage(raw.map((value, i) => i === 0 ? undefined : direction[i] > 0 ? value : 0), period)
  const neg = rollingAverage(raw.map((value, i) => i === 0 ? undefined : direction[i] < 0 ? value : 0), period)
  return linear(pos.map((p, i) => {
    const n = neg[i]
    if (p === undefined || n === undefined) return
    return n ? 100 - 100 / (1 + p / n) : p ? 100 : 50
  }), 'mfi')
}

function obv(bars: Bar[]) {
  let total = 0
  return bars.map((bar, i) => {
    total += Math.sign(bar.close - (bars[i - 1]?.close ?? bar.close)) * (bar.volume ?? 0)
    return { obv: total }
  })
}

function donchian(bars: Bar[], [length]: number[]) {
  const { highest, lowest } = windowPrices(bars, length)
  return bars.map((_, i) => ({ upper: highest[i], lower: lowest[i],
    center: highest[i] === undefined ? undefined : (highest[i]! + lowest[i]!) / 2 }))
}

function keltner(bars: Bar[], [length, atrLength, multiplier]: number[]) {
  const center = ema(bars.map((b) => b.close), length)
  const range = wilderAtr(bars, atrLength)
  return bars.map((_, i) => {
    const middle = center[i], atr = range[i].atr
    if (middle === undefined || atr === undefined) return {}
    return { center: middle, upper: middle + multiplier * atr, lower: middle - multiplier * atr }
  })
}

function hull(bars: Bar[], [period]: number[]) {
  const values = bars.map((bar) => bar.close)
  const fast = rollingAverage(values, Math.max(1, Math.floor(period / 2)), true)
  const slow = rollingAverage(values, period, true)
  const difference = slow.map((value, i) => value === undefined ? undefined : 2 * fast[i]! - value)
  return linear(rollingAverage(difference, Math.max(1, Math.floor(Math.sqrt(period))), true), 'hma')
}

function exponential(bars: Bar[], period: number, triple: boolean) {
  const first = ema(bars.map((b) => b.close), period), second = ema(first, period)
  if (!triple) return linear(second.map((x, i) => x === undefined ? undefined : 2 * first[i]! - x), 'dema')
  return linear(ema(second, period).map((x, i) => x === undefined ? undefined : 3 * (first[i]! - second[i]!) + x), 'tema')
}

function parabolic(bars: Bar[], [initial, step, maximum]: number[]) {
  let up = true, acceleration = initial, extreme = 0, sar = 0
  return bars.map((bar, i) => {
    if (i === 0) return {}
    const previous = bars[i - 1], prior = bars[i - 2] ?? previous
    if (i === 1) {
      up = bar.close >= previous.close
      sar = up ? Math.min(previous.low, bar.low) : Math.max(previous.high, bar.high)
      extreme = up ? Math.max(previous.high, bar.high) : Math.min(previous.low, bar.low)
      return { sar }
    }
    sar += acceleration * (extreme - sar)
    sar = up ? Math.min(sar, previous.low, prior.low) : Math.max(sar, previous.high, prior.high)
    if (up ? bar.low < sar : bar.high > sar) {
      sar = up ? Math.max(extreme, bar.high) : Math.min(extreme, bar.low)
      up = !up
      acceleration = initial
      extreme = up ? bar.high : bar.low
    } else if (up ? bar.high > extreme : bar.low < extreme) {
      extreme = up ? bar.high : bar.low
      acceleration = Math.min(maximum, acceleration + step)
    }
    return { sar }
  })
}

function williams(bars: Bar[], [length]: number[]) {
  const { highest, lowest } = windowPrices(bars, length)
  return linear(bars.map((bar, i) => highest[i] !== undefined && highest[i] !== lowest[i]
    ? -100 * (highest[i]! - bar.close) / (highest[i]! - lowest[i]!) : undefined), 'wr')
}

function chaikin(bars: Bar[], [length]: number[]) {
  const flow = rollingAverage(bars.map((bar) => bar.high === bar.low ? 0 :
    (2 * bar.close - bar.high - bar.low) / (bar.high - bar.low) * (bar.volume ?? 0)), length)
  const volume = rollingAverage(bars.map((bar) => bar.volume ?? 0), length)
  return linear(flow.map((value, i) => value === undefined || !volume[i] ? undefined : value / volume[i]!), 'cmf')
}

function anchoredVwap(bars: Bar[], [anchor]: number[]) {
  let amount = 0, volume = 0
  const unavailable = anchor > 0 && (bars[0]?.timestamp ?? 0) > anchor
  return bars.map((bar) => {
    if (unavailable || bar.timestamp < anchor) return {}
    const value = bar.volume ?? 0
    amount += value * typical(bar)
    volume += value
    return volume ? { vwap: amount / volume } : {}
  })
}

export const technicalStudies: TechnicalStudy[] = [
  { name: 'SUPERTREND', label: 'Supertrend', params: [10, 3], parameterNames: ['ATR length', 'Multiplier'], fractions: [1], overlay: true, color: '#7bc8a8', category: 'Trend', figures: [['trend', 'Supertrend']], calc: supertrend },
  { name: 'ICHIMOKU', label: 'Ichimoku Cloud', params: [9, 26, 52, 26], parameterNames: ['Conversion', 'Base', 'Span B', 'Displacement'], overlay: true, color: '#9ba5f3', category: 'Trend', figures: [['conversion', 'Conversion'], ['base', 'Base'], ['spanA', 'Span A'], ['spanB', 'Span B'], ['lagging', 'Lagging']], calc: ichimoku },
  { name: 'STOCHRSI', label: 'Stochastic RSI', params: [14, 14, 3, 3], parameterNames: ['RSI length', 'Stochastic length', '%K', '%D'], overlay: false, color: '#b3a3f2', category: 'Momentum', figures: [['k', '%K'], ['d', '%D']], calc: stochasticRsi },
  { name: 'ADX', label: 'Average Directional Index', params: [14, 14], parameterNames: ['DI length', 'ADX smoothing'], overlay: false, color: '#b8a3f1', category: 'Trend', figures: [['adx', 'ADX'], ['plus', '+DI'], ['minus', '−DI']], calc: adx },
  { name: 'CCI', label: 'Commodity Channel Index', params: [20], parameterNames: ['Length'], overlay: false, color: '#a1baf0', category: 'Momentum', figures: [['cci', 'CCI']], calc: cci },
  { name: 'MFI', label: 'Money Flow Index', params: [14], parameterNames: ['Length'], overlay: false, color: '#6dc2a8', category: 'Volume', figures: [['mfi', 'MFI']], calc: moneyFlow },
  { name: 'OBV', label: 'On-Balance Volume', params: [], parameterNames: [], overlay: false, color: '#83c0a9', category: 'Volume', figures: [['obv', 'OBV']], calc: obv },
  { name: 'DONCHIAN', label: 'Donchian Channels', params: [20], parameterNames: ['Length'], overlay: true, color: '#79acdc', category: 'Volatility', figures: [['upper', 'Upper'], ['lower', 'Lower'], ['center', 'Middle']], calc: donchian },
  { name: 'KELTNER', label: 'Keltner Channels', params: [20, 10, 2], parameterNames: ['EMA length', 'ATR length', 'ATR multiplier'], fractions: [2], overlay: true, color: '#ca9bc1', category: 'Volatility', figures: [['center', 'Middle'], ['upper', 'Upper'], ['lower', 'Lower']], calc: keltner },
  { name: 'HMA', label: 'Hull Moving Average', params: [20], parameterNames: ['Length'], overlay: true, color: '#dec881', category: 'Trend', figures: [['hma', 'HMA']], calc: hull },
  { name: 'WMA', label: 'Weighted Moving Average', params: [20], parameterNames: ['Length'], overlay: true, color: '#b3a6f0', category: 'Trend', figures: [['wma', 'WMA']], calc: (bars, [n]) => linear(rollingAverage(bars.map((b) => b.close), n, true), 'wma') },
  { name: 'DEMA', label: 'Double Exponential Moving Average', params: [20], parameterNames: ['Length'], overlay: true, color: '#8bc6df', category: 'Trend', figures: [['dema', 'DEMA']], calc: (bars, [n]) => exponential(bars, n, false) },
  { name: 'TEMA', label: 'Triple Exponential Moving Average', params: [20], parameterNames: ['Length'], overlay: true, color: '#d5a0b4', category: 'Trend', figures: [['tema', 'TEMA']], calc: (bars, [n]) => exponential(bars, n, true) },
  { name: 'SAR', label: 'Parabolic SAR', params: [.02, .02, .2], parameterNames: ['Start', 'Increment', 'Maximum'], fractions: [0, 1, 2], overlay: true, color: '#e4af7c', category: 'Trend', figures: [['sar', 'SAR']], calc: parabolic },
  { name: 'WR', label: "Williams %R", params: [14], parameterNames: ['Length'], overlay: false, color: '#aa96d0', category: 'Momentum', figures: [['wr', '%R']], calc: williams },
  { name: 'ROC', label: 'Rate of Change', params: [12], parameterNames: ['Length'], overlay: false, color: '#8dbaf0', category: 'Momentum', figures: [['roc', 'ROC']], calc: (bars, [n]) => linear(bars.map((bar, i) => bars[i - n]?.close ? (bar.close / bars[i - n].close - 1) * 100 : undefined), 'roc') },
  { name: 'CMF', label: 'Chaikin Money Flow', params: [20], parameterNames: ['Length'], overlay: false, color: '#77b5b7', category: 'Volume', figures: [['cmf', 'CMF']], calc: chaikin },
  { name: 'AVWAP', label: 'Anchored VWAP', params: [0], parameterNames: ['Anchor time'], overlay: true, color: '#e7bf78', category: 'Volume', figures: [['vwap', 'Anchored VWAP']], calc: anchoredVwap },
]

export const technicalStudy = new Map(technicalStudies.map((item) => [item.name, item]))

export function validTechnicalParams(name: string, values: number[]) {
  const definition = technicalStudy.get(name)
  if (!definition) return false
  if (name === 'AVWAP') return values.length === 1 && Number.isSafeInteger(values[0]) && values[0] >= 0 && values[0] <= 8.64e15
  if (values.length !== definition.params.length || values.some((value, i) =>
    !Number.isFinite(value) || value <= 0 || (!definition.fractions?.includes(i) && !Number.isSafeInteger(value)))) return false
  return name !== 'SAR' || (values[0] <= values[2] && values[1] <= values[2] && values[2] <= 1)
}
