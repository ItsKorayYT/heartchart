import { ema, extrema, rollingAverage, wilder } from './technical-studies'
import { wilderAtr } from './calculations'
import { durationMs } from './market'
import { field, line, sourcePrice, type AdvancedResult, type AdvancedStudy, type StudyBar } from './advanced-study-types'

type Sample = number | undefined
const valuesAt = (samples: Sample[], key: string): AdvancedResult[] => samples.map((value) => value === undefined ? {} : { [key]: value })
const period = (value: number) => field('Length', value, { min: 2 })
const factor = (name: string, value: number) => field(name, value, { min: 0.01, decimal: true })
const bandFigures = [line('middle', 'Center'), line('upper', 'Upper'), line('lower', 'Lower')]

/** Sliding, centered sums preserve precision when prices are large and moves are small. */
export function rollingMoments(values: Sample[], n: number) {
  let count = 0, sum = 0, square = 0
  const origin = values.find((sample) => sample !== undefined) ?? 0
  return values.map((value, i) => {
    const enter = (sample: Sample, direction: number) => {
      if (sample === undefined) return
      const relative = sample - origin
      count += direction
      sum += direction * relative
      square += direction * relative * relative
    }
    enter(value, 1)
    if (i >= n) enter(values[i - n], -1)
    if (count !== n) return
    const average = sum / n
    return { mean: origin + average, deviation: Math.sqrt(Math.max(0, square / n - average * average)) }
  })
}

export function regression(values: Sample[], n: number) {
  const moments = rollingMoments(values, n)
  const meanX = (n - 1) / 2, varX = (n * n - 1) / 12
  const origin = values.find((value) => value !== undefined) ?? 0
  let sum = 0, xy = 0
  return moments.map((moment, i) => {
    const value = (values[i] ?? origin) - origin
    const old = (values[i - n] ?? origin) - origin
    xy += (n - 1) * value - (sum - old)
    sum += value - old
    if (!moment) return
    const covariance = xy / n - meanX * sum / n
    const slope = covariance / varX
    return { fit: moment.mean + meanX * slope,
      deviation: Math.sqrt(Math.max(0, moment.deviation ** 2 - slope * covariance)) }
  })
}

function latestExtreme(values: number[], n: number, high: boolean) {
  const indices: number[] = []
  let head = 0
  return values.map((value, i) => {
    while (indices[head] < i - n) head++
    while (indices.length > head && (high ? values[indices.at(-1)!] <= value : values[indices.at(-1)!] >= value))
      indices.pop()
    indices.push(i)
    return i < n ? undefined : 100 * (n - i + indices[head]) / n
  })
}

function aroon(bars: StudyBar[], n: number, oscillator: boolean) {
  const up = latestExtreme(bars.map((bar) => bar.high), n, true)
  const down = latestExtreme(bars.map((bar) => bar.low), n, false)
  return bars.map((_, i) => oscillator ? { value: up[i] === undefined ? undefined : up[i]! - down[i]! } : { up: up[i], down: down[i] })
}

function returns(values: number[], log = false): Sample[] {
  return values.map((value, i) => {
    const prior = values[i - 1]
    if (prior === undefined || prior === 0 || (log && (prior <= 0 || value <= 0))) return
    return log ? Math.log(value / prior) : (value - prior) / Math.abs(prior)
  })
}

function rsi(values: number[], length: number) {
  const movement = values.map((v, i) => i ? v - values[i - 1] : undefined)
  const gains = wilder(movement.map((v) => v === undefined ? v : Math.max(0, v)), length)
  const losses = wilder(movement.map((v) => v === undefined ? v : Math.max(0, -v)), length)
  return gains.map((gain, i) => {
    const loss = losses[i]
    if (gain === undefined || loss === undefined) return
    return gain + loss ? 100 * gain / (gain + loss) : 50
  })
}

/** Counts strictly lower returns in the preceding window with a Fenwick tree. */
function rank(values: Sample[], length: number) {
  const sorted = [...new Set(values.filter((v): v is number => v !== undefined))].sort((a, b) => a - b)
  const lookup = new Map(sorted.map((value, i) => [value, i + 1]))
  const tree = new Int32Array(sorted.length + 1)
  let count = 0
  function update(index: number, change: number) {
    for (let i = index; i < tree.length; i += i & -i) tree[i] += change
    count += change
  }
  return values.map((value, i) => {
    const index = value === undefined ? undefined : lookup.get(value)
    let result: Sample
    if (index && count === length) {
      let lower = 0
      for (let j = index - 1; j; j -= j & -j) lower += tree[j]
      result = 100 * lower / length
    }
    if (index) update(index, 1)
    const old = values[i - length]
    if (old !== undefined) update(lookup.get(old)!, -1)
    return result
  })
}

export const quantitativeStudies: Record<string, AdvancedStudy> = {
  AROON: {
    label: 'Aroon', category: 'Trend', description: 'Measures bars since the latest high and low over the lookback.', fields: [period(25)],
    figures: [line('up', 'Aroon Up'), line('down', 'Aroon Down')],
    calculate: (bars, [n]) => aroon(bars, n, false),
  },
  AROONOSC: {
    label: 'Aroon Oscillator', category: 'Trend', keywords: 'aroon osc', description: 'Aroon Up minus Aroon Down.', fields: [period(25)], figures: [line('value', 'Oscillator')],
    calculate: (bars, [n]) => aroon(bars, n, true),
  },
  CHOP: {
    label: 'Choppiness Index', category: 'Trend', description: 'Compares total true range with the high–low span on a logarithmic scale.', fields: [period(14)], figures: [line('value', 'CHOP')],
    calculate: (bars, [n]) => {
      const tr = wilderAtr(bars, 1).map((row) => row.atr)
      const sum = rollingAverage(tr, n), high = extrema(bars.map((b) => b.high), n, true), low = extrema(bars.map((b) => b.low), n, false)
      return valuesAt(sum.map((range, i) => range && high[i]! > low[i]!
        ? 100 * Math.log10(range * n / (high[i]! - low[i]!)) / Math.log10(n) : undefined), 'value')
    },
  },
  CHANDELIER: {
    label: 'Chandelier Exit', category: 'Trend', description: 'Offsets rolling highs and lows by Wilder ATR. Levels follow the lookback window.', overlay: true,
    fields: [period(22), factor('ATR multiplier', 3)], figures: [line('long', 'Long level'), line('short', 'Short level')],
    calculate: (bars, [n, k]) => {
      const atr = wilderAtr(bars, n), high = extrema(bars.map((b) => b.high), n, true), low = extrema(bars.map((b) => b.low), n, false)
      return atr.map(({ atr: a }, i) => a === undefined ? {} : { long: high[i]! - a * k, short: low[i]! + a * k })
    },
  },
  RIBBON: {
    label: 'Moving Average Ribbon', category: 'Trend', keywords: 'sma ema wma rma MA', description: 'Plots one moving average per configured length using the chosen average and price source.', overlay: true, source: true, average: true,
    fields: [8, 13, 21, 34, 55, 89].map((n, i) => field('Length ' + (i + 1), n)),
    figures: Array.from({ length: 6 }, (_, i) => line('ma' + i, 'Average ' + (i + 1))),
    calculate: (bars, lengths, { source, average }) => {
      const input = bars.map((bar) => sourcePrice(bar, source))
      const ma = lengths.map((n) => average === 'sma' ? rollingAverage(input, n)
        : average === 'wma' ? rollingAverage(input, n, true) : average === 'rma' ? wilder(input, n) : ema(input, n))
      return bars.map((_, i) => Object.fromEntries(ma.map((samples, j) => ['ma' + j, samples[i]])))
    },
  },
  LINREG: {
    label: 'Linear Regression Channel', category: 'Trend', keywords: 'least squares regression deviation', description: 'Plots the rolling least-squares endpoint with bands based on residual standard deviation.', overlay: true, source: true,
    fields: [period(50), factor('Deviation multiplier', 2)], figures: bandFigures, fill: [['upper', 'lower']],
    calculate: (bars, [n, k], { source }) => regression(bars.map((b) => sourcePrice(b, source)), n)
      .map((fit) => fit ? { middle: fit.fit, upper: fit.fit + k * fit.deviation, lower: fit.fit - k * fit.deviation } : {}),
  },
  TSI: {
    label: 'True Strength Index', category: 'Momentum', description: 'Double EMA of price changes divided by double EMA of absolute changes, with an EMA signal.', source: true,
    fields: [field('First EMA', 25), field('Second EMA', 13), field('Signal EMA', 7)], figures: [line('value', 'TSI'), line('signal', 'Signal')],
    calculate: (bars, [a, b, s], { source }) => {
      const p = bars.map((v) => sourcePrice(v, source)), delta = p.map((v, i) => i ? v - p[i - 1] : undefined)
      const num = ema(ema(delta, a), b), den = ema(ema(delta.map((v) => v === undefined ? v : Math.abs(v)), a), b)
      const tsi = num.map((v, i) => v !== undefined && den[i] ? 100 * v / den[i]! : undefined)
      const signal = ema(tsi, s)
      return tsi.map((value, i) => ({ value, signal: signal[i] }))
    },
  },
  CRSI: {
    label: 'Connors RSI', category: 'Momentum', keywords: 'CRSI streak percentrank', description: 'Averages RSI of price, RSI of signed streak length, and the percentile rank of the latest return.', source: true,
    fields: [field('Price RSI', 3), field('Streak RSI', 2), period(100)], figures: [line('value', 'Connors RSI')],
    calculate: (bars, [a, b, n], { source }) => {
      const p = bars.map((v) => sourcePrice(v, source))
      let streak = 0
      const streaks = p.map((value, i) => {
        const direction = Math.sign(value - (p[i - 1] ?? value))
        streak = direction && direction === Math.sign(streak) ? streak + direction : direction
        return streak
      })
      const x = rsi(p, a), y = rsi(streaks, b), z = rank(returns(p), n)
      return valuesAt(z.map((v, i) => v === undefined || x[i] === undefined || y[i] === undefined ? undefined : (v + x[i]! + y[i]!) / 3), 'value')
    },
  },
  FISHER: {
    label: 'Fisher Transform', category: 'Momentum', description: 'Smooths price within its rolling range and applies the Fisher transform. The trigger is the prior value.', source: true,
    fields: [period(9)], figures: [line('value', 'Fisher'), line('trigger', 'Trigger')],
    calculate: (bars, [n], { source }) => {
      const p = bars.map((v) => sourcePrice(v, source ?? 'hl2')), hi = extrema(p, n, true), lo = extrema(p, n, false)
      let previous: Sample, normalized = 0
      return p.map((value, i) => {
        if (hi[i] === undefined || hi[i] === lo[i]) {
          previous = undefined
          normalized = 0
          return {}
        }
        normalized = Math.max(-.999, Math.min(.999, .66 * ((value - lo[i]!) / (hi[i]! - lo[i]!) - .5) + .67 * normalized))
        const trigger = previous
        previous = .5 * Math.log((1 + normalized) / (1 - normalized)) + .5 * (previous ?? 0)
        return { value: previous, trigger }
      })
    },
  },
  TRIX: {
    label: 'TRIX', category: 'Momentum', description: 'Percent change of the native triple EMA with a simple signal average. The first rate requires two triple EMA samples.', source: true, native: true,
    fields: [field('EMA length', 12), field('Signal length', 9)], figures: [line('trix', 'TRIX'), line('maTrix', 'Signal')],
  },
  SQUEEZE: {
    label: 'Squeeze Momentum', category: 'Momentum', keywords: 'TTM BB KC compression histogram', description: 'Compares Bollinger and Keltner envelopes and plots regression of price less its range baseline.', source: true,
    fields: [field('Bollinger length', 20, { min: 2 }), factor('Bollinger multiplier', 2), field('Keltner length', 20, { min: 2 }), factor('Keltner multiplier', 1.5)],
    figures: [{ key: 'value', label: 'Momentum', type: 'bar' }, { key: 'on', label: 'Squeeze', type: 'circle' }, { key: 'released', label: 'Outside', type: 'circle' }],
    calculate: (bars, [bn, bk, kn, kk], { source }) => {
      const p = bars.map((b) => sourcePrice(b, source))
      const bb = rollingMoments(p, bn), kc = ema(p, kn), atr = wilderAtr(bars, kn)
      const hi = extrema(bars.map((b) => b.high), kn, true), lo = extrema(bars.map((b) => b.low), kn, false), avg = rollingAverage(p, kn)
      const momentum = regression(p.map((value, i) => hi[i] === undefined ? undefined : value - ((hi[i]! + lo[i]!) / 2 + avg[i]!) / 2), kn)
      return bb.map((band, i) => {
        const center = kc[i], range = atr[i].atr
        if (!band || center === undefined || range === undefined) return { value: momentum[i]?.fit }
        const a = band.mean - bk * band.deviation, b = band.mean + bk * band.deviation
        const c = center - kk * range, d = center + kk * range
        return { value: momentum[i]?.fit, on: a >= c && b <= d ? 0 : undefined, released: a < c && b > d ? 0 : undefined }
      })
    },
  },
  HVOL: {
    label: 'Historical Volatility', category: 'Volatility', keywords: 'annualized log returns', description: 'Population deviation of log returns annualized by the selected samples per year. Zero uses the crypto calendar.', source: true,
    fields: [period(20), field('Samples per year (0 = auto)', 0, { min: 0 })], figures: [line('value', 'Annualized %')],
    calculate: (bars, [n, periods], { source, interval }) => {
      const annual = periods || (interval === '1M' ? 12 : 365 * 86400000 / durationMs(interval))
      return valuesAt(rollingMoments(returns(bars.map((b) => sourcePrice(b, source)), true), n)
        .map((m) => m === undefined ? undefined : 100 * m.deviation * Math.sqrt(annual)), 'value')
    },
  },
  ZSCORE: {
    label: 'Z-Score', category: 'Statistics', description: 'Price distance from its mean in rolling population standard deviations.', source: true,
    fields: [period(20)], figures: [line('value', 'Z-Score')],
    calculate: (bars, [n], { source }) => {
      const prices = bars.map((b) => sourcePrice(b, source))
      return valuesAt(rollingMoments(prices, n).map((m, i) => m?.deviation ? (prices[i] - m.mean) / m.deviation : undefined), 'value')
    },
  },
  BBWIDTH: {
    label: 'Bollinger Band Width', category: 'Volatility', keywords: 'BBW', description: 'Bollinger envelope width as a percentage of the absolute center line.', source: true,
    fields: [period(20), factor('Deviation multiplier', 2)], figures: [line('value', 'Width %')],
    calculate: (bars, [n, k], { source }) => valuesAt(rollingMoments(bars.map((b) => sourcePrice(b, source)), n)
      .map((m) => m?.mean ? 200 * k * m.deviation / Math.abs(m.mean) : undefined), 'value'),
  },
  BBP: {
    label: 'Bollinger %B', category: 'Volatility', keywords: 'BB percent B', description: 'Position inside the Bollinger envelope on a 0–1 scale. Values may extend beyond either bound.', source: true,
    fields: [period(20), factor('Deviation multiplier', 2)], figures: [line('value', '%B')],
    calculate: (bars, [n, k], { source }) => {
      const p = bars.map((b) => sourcePrice(b, source))
      return valuesAt(rollingMoments(p, n).map((m, i) => m?.deviation ? .5 + (p[i] - m.mean) / (2 * k * m.deviation) : undefined), 'value')
    },
  },
  ATRP: {
    label: 'ATR Percentage', category: 'Volatility', keywords: 'ATRP NATR normalized true range', description: 'Wilder Average True Range as a percentage of the absolute closing price.',
    fields: [period(14)], figures: [line('value', 'ATR %')],
    calculate: (bars, [n]) => valuesAt(wilderAtr(bars, n).map(({ atr }, i) => atr !== undefined && bars[i].close ? 100 * atr / Math.abs(bars[i].close) : undefined), 'value'),
  },
  STDDEV: {
    label: 'Standard Deviation', category: 'Statistics', keywords: 'stdev sigma dispersion', description: 'Population standard deviation of the selected source across the lookback.', source: true,
    fields: [period(20)], figures: [line('value', 'Deviation')],
    calculate: (bars, [n], { source }) => valuesAt(rollingMoments(bars.map((b) => sourcePrice(b, source)), n).map((m) => m?.deviation), 'value'),
  },
}
