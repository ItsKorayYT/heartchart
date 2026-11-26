import { finite, sample, type Data, type Samples } from './ta'
import type { ScriptBar } from './runtime'
import type { Literal } from './syntax'

export const streamingTa = new Set([
  'sma',
  'ema',
  'wma',
  'rma',
  'rsi',
  'atr',
  'macd',
  'bb',
  'stdev',
  'variance',
  'highest',
  'lowest',
  'sum',
  'vwap',
  'obv',
  'crossover',
  'crossunder',
  'cross',
  'change',
  'roc',
])

interface Average {
  count: number
  sum: number
  value?: number
}
const average = (): Average => ({ count: 0, sum: 0 })
function exponential(
  state: Average,
  value: number | undefined,
  length: number,
  alpha: number,
  reset: boolean,
) {
  if (value === undefined) {
    if (reset) {
      state.count = state.sum = 0
      state.value = undefined
    }
    return
  }
  if (state.value !== undefined)
    return (state.value = finite(
      reset ? state.value + alpha * (value - state.value) : (value - state.value) * alpha + state.value,
    ))
  state.count++
  state.sum += value
  if (state.count === length) return (state.value = finite(state.sum / length))
}

export interface KernelState {
  count: number
  sum: number
  extra: number
  origin?: number
  day?: number
  missing?: boolean
  queue: number[]
  head: number
  gap: number
  first: Average
  second: Average
  third: Average
}
const fresh = (): KernelState => ({
  count: 0,
  sum: 0,
  extra: 0,
  queue: [],
  head: 0,
  gap: -1,
  first: average(),
  second: average(),
  third: average(),
})

export function runKernel(
  name: string,
  args: Data[],
  bars: ScriptBar[],
  volume: Samples,
  start: number,
  confirmed: number,
  old: Data,
  states: Map<number, KernelState>,
  id: number,
  invalid: (message: string) => never,
): Data {
  function period(slot: number) {
    const v = args[slot]
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 5000)
      return invalid('Lookbacks must be integers from 1 to 5,000.')
    return v
  }
  const range = name === 'atr'
  const cumulative = name === 'vwap' || name === 'obv'
  const crossing = name === 'cross' || name === 'crossover' || name === 'crossunder'
  const n = cumulative || crossing ? 1 : period(range ? 0 : 1)
  const factor = name === 'bb' ? args[2] : undefined
  if (name === 'bb' && (typeof factor !== 'number' || factor <= 0 || factor > 100))
    invalid('Multiplier must be greater than zero and at most 100.')
  const slow = name === 'macd' ? period(2) : 0,
    signal = name === 'macd' ? period(3) : 0
  if (name === 'macd' && n >= slow) invalid('MACD fast lookback must be smaller than slow.')
  const fields =
    name === 'bb' ? ['middle', 'upper', 'lower'] : name === 'macd' ? ['line', 'signal', 'histogram'] : []
  const result = fields.length
    ? ((old ?? Object.fromEntries(fields.map((key) => [key, []]))) as Record<string, Samples>)
    : ((old ?? []) as Samples)
  const source = (i: number) => (i < 0 ? undefined : sample(args[0], i)) as number | undefined
  let state = states.get(id) ?? fresh()
  function one(i: number): Literal {
    const value = source(i),
      previous = source(i - 1)
    switch (name) {
      case 'sma':
      case 'sum':
      case 'wma': {
        const out = source(i - n)
        if (name === 'wma') state.extra += (value ?? 0) * n - state.sum
        state.sum += value ?? 0
        state.count += value === undefined ? 0 : 1
        if (i >= n) {
          state.sum -= out ?? 0
          state.count -= out === undefined ? 0 : 1
        }
        if (state.count !== n) return
        return name === 'wma'
          ? state.extra / ((n * (n + 1)) / 2)
          : name === 'sum'
            ? (state.sum / n) * n
            : state.sum / n
      }
      case 'ema':
        return exponential(state.first, value, n, 2 / (n + 1), false)
      case 'rma':
        return exponential(state.first, value, n, 1 / n, true)
      case 'rsi': {
        if (value === undefined || previous === undefined) {
          state.first = average()
          state.second = average()
          return
        }
        const gain = Math.max(value - previous, 0),
          loss = Math.max(previous - value, 0)
        const smooth = (item: Average, point: number) => {
          if (item.value !== undefined) return (item.value = (item.value * (n - 1) + point) / n)
          item.sum += point
          if (++item.count === n) return (item.value = item.sum / n)
        }
        const a = smooth(state.first, gain),
          b = smooth(state.second, loss)
        if (a === undefined || b === undefined) return
        return b === 0 ? (a === 0 ? 50 : 100) : 100 - 100 / (1 + a / b)
      }
      case 'atr': {
        const bar = bars[i],
          close = bars[i - 1]?.close ?? bar.close
        const tr = Math.max(bar.high - bar.low, Math.abs(bar.high - close), Math.abs(bar.low - close))
        state.sum = i < n ? state.sum + tr / n : (state.sum * (n - 1) + tr) / n
        return i >= n - 1 ? state.sum : undefined
      }
      case 'macd': {
        const a = exponential(state.first, value, n, 2 / (n + 1), false)
        const b = exponential(state.second, value, slow, 2 / (slow + 1), false)
        const line = a === undefined || b === undefined ? undefined : finite(a - b)
        const smoothed = exponential(state.third, line, signal, 2 / (signal + 1), false)
        write('line', i, line)
        write('signal', i, smoothed)
        write('histogram', i, line === undefined || smoothed === undefined ? undefined : line - smoothed)
        return
      }
      case 'bb':
      case 'stdev':
      case 'variance': {
        state.origin ??= value
        const origin = state.origin ?? 0,
          out = source(i - n)
        if (value !== undefined) {
          state.count++
          state.sum += value - origin
          state.extra += (value - origin) ** 2
        }
        if (out !== undefined) {
          state.count--
          state.sum -= out - origin
          state.extra -= (out - origin) ** 2
        }
        const mean = state.sum / n
        const deviation =
          state.count === n ? Math.sqrt(Math.max(0, state.extra / n - mean * mean)) : undefined
        if (name !== 'bb')
          return deviation === undefined ? undefined : name === 'variance' ? deviation ** 2 : deviation
        write('middle', i, deviation === undefined ? undefined : origin + mean)
        write(
          'upper',
          i,
          deviation === undefined ? undefined : origin + mean + deviation * (factor as number),
        )
        write(
          'lower',
          i,
          deviation === undefined ? undefined : origin + mean - deviation * (factor as number),
        )
        return
      }
      case 'highest':
      case 'lowest': {
        const queue = state.queue
        while (queue[state.head] <= i - n) state.head++
        if (value === undefined) state.gap = i
        else {
          while (
            queue.length > state.head &&
            (name === 'highest' ? source(queue.at(-1)!)! <= value : source(queue.at(-1)!)! >= value)
          )
            queue.pop()
          queue.push(i)
        }
        if (state.head > n) {
          queue.splice(0, state.head)
          state.head = 0
        }
        return i >= n - 1 && state.gap <= i - n ? source(queue[state.head]) : undefined
      }
      case 'vwap':
      case 'obv': {
        const bar = bars[i],
          amount = volume[i] as number | undefined
        if (name === 'vwap') {
          const day = Math.floor(bar.timestamp / 86400000)
          if (day !== state.day) {
            state.day = day
            state.sum = state.extra = 0
            state.missing = false
          }
        }
        if (amount === undefined) state.missing = true
        if (state.missing) return
        if (name === 'obv')
          return (state.sum += Math.sign(bar.close - (bars[i - 1]?.close ?? bar.close)) * amount!)
        state.sum += amount! * ((bar.high + bar.low + bar.close) / 3)
        state.extra += amount!
        return state.extra > 0 ? state.sum / state.extra : undefined
      }
      case 'cross':
      case 'crossover':
      case 'crossunder': {
        const b = sample(args[1], i) as number | undefined
        const q = i > 0 ? (sample(args[1], i - 1) as number | undefined) : undefined
        if (value === undefined || b === undefined || previous === undefined || q === undefined)
          return false
        return (
          (name !== 'crossunder' && value > b && previous <= q) ||
          (name !== 'crossover' && value < b && previous >= q)
        )
      }
      default: {
        const out = source(i - n)
        if (value === undefined || out === undefined) return
        return name === 'change' ? value - out : 100 * (value / out - 1)
      }
    }
  }
  function write(key: string, i: number, value?: number) {
    ;(result as Record<string, Samples>)[key][i] = value === undefined ? undefined : finite(value)
  }
  const put = (i: number) => {
    const value = one(i)
    if (Array.isArray(result)) result[i] = typeof value === 'number' ? finite(value) : value
  }
  for (let i = start; i < confirmed; i++) put(i)
  states.set(id, state)
  if (confirmed < bars.length) {
    state = {
      ...state,
      queue: [...state.queue],
      first: { ...state.first },
      second: { ...state.second },
      third: { ...state.third },
    }
    for (let i = Math.max(start, confirmed); i < bars.length; i++) put(i)
  }
  if (Array.isArray(result)) result.length = bars.length
  else for (const key of fields) result[key].length = bars.length
  return result
}
