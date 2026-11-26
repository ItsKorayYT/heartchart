/**
 * Pure indicator series for the deterministic strategy backtester.
 *
 * Every function here is synchronous, side-effect free and reads only its
 * arguments. Series are aligned 1:1 with the input candles: `series[i]` is the
 * value that is knowable *after* candle `i` closed. Warmup slots are
 * `undefined` and non-finite arithmetic is never leaked into a result (NaN and
 * +/-Infinity become `undefined`).
 *
 * `createSeriesCache` memoises resolution by a canonical key so a strategy with
 * many conditions computes each indicator exactly once per backtest run.
 */
import { sessionVwap, wilderAtr } from '../calculations'
import type { Candle } from '../market'
import type { IndicatorId, IndicatorRef, PriceSourceKind } from './types'

/** A candle-aligned numeric series. `undefined` means "not available yet". */
export type Series = (number | undefined)[]

/** Minimal contract the strategy evaluator needs from an indicator cache. */
export interface SeriesResolver {
  resolve(ref: IndicatorRef): Series
}

export interface SeriesCache extends SeriesResolver {
  readonly size: number
  clear(): void
}

/** Drops non-finite values so callers never see NaN or Infinity. */
function clean(value: number): number | undefined {
  return Number.isFinite(value) ? value : undefined
}

/** Clamps a lookback to a positive integer, falling back when malformed. */
function lookback(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback
}

function multiplierOf(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

const DEFAULT_PERIOD: Record<IndicatorId, number> = {
  price: 1,
  sma: 20,
  ema: 20,
  rsi: 14,
  macd: 26,
  bollinger: 20,
  atr: 14,
  supertrend: 10,
  donchian: 20,
  vwap: 20,
  volume: 1,
  volumeSma: 20,
}

// ---------------------------------------------------------------------------
// Price inputs
// ---------------------------------------------------------------------------

/** OHLC-derived price source series, selected by the `source` switch. */
export function priceSeries(
  bars: Candle[],
  source: PriceSourceKind = 'close',
): Series {
  switch (source) {
    case 'open':
      return bars.map((bar) => clean(bar.open))
    case 'high':
      return bars.map((bar) => clean(bar.high))
    case 'low':
      return bars.map((bar) => clean(bar.low))
    case 'hl2':
      return bars.map((bar) => clean((bar.high + bar.low) / 2))
    case 'hlc3':
      return bars.map((bar) => clean((bar.high + bar.low + bar.close) / 3))
    case 'close':
    default:
      return bars.map((bar) => clean(bar.close))
  }
}

/**
 * True when the data set carries real traded volume.
 *
 * Cash indices and FX feeds report `volume: 0` on every candle. Treating those
 * zeros as observations would print fake volume bars and fake VWAPs, so volume
 * indicators return `undefined` for the whole series instead.
 */
export function hasVolume(bars: Candle[]) {
  return bars.some((bar) => Number.isFinite(bar.volume) && bar.volume > 0)
}

// ---------------------------------------------------------------------------
// Value-series primitives (operate on an existing series)
// ---------------------------------------------------------------------------

/** Simple moving average. Defined once `period` consecutive values exist. */
export function smaValues(values: Series, period: number): Series {
  const length = lookback(period, 1)
  const result: Series = new Array(values.length)
  let sum = 0
  let count = 0
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (value !== undefined && Number.isFinite(value)) {
      sum += value
      count += 1
    }
    if (index >= length) {
      const previous = values[index - length]
      if (previous !== undefined && Number.isFinite(previous)) {
        sum -= previous
        count -= 1
      }
    }
    result[index] = index >= length - 1 && count === length ? clean(sum / length) : undefined
  }
  return result
}

/**
 * Exponential moving average seeded with the simple average of the first
 * `period` values, so the first defined slot is index `period - 1`. Input gaps
 * hold the previous average instead of restarting the smoothing.
 */
export function emaValues(values: Series, period: number): Series {
  const length = lookback(period, 1)
  const alpha = 2 / (length + 1)
  const result: Series = new Array(values.length)
  let seedSum = 0
  let seedCount = 0
  let average: number | undefined
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    if (average === undefined) {
      if (value !== undefined && Number.isFinite(value)) {
        seedSum += value
        seedCount += 1
      }
      if (seedCount === length) {
        average = clean(seedSum / length)
        result[index] = average
      } else result[index] = undefined
      continue
    }
    if (value === undefined || !Number.isFinite(value)) {
      result[index] = undefined
      continue
    }
    average = clean((value - average) * alpha + average)
    result[index] = average
  }
  return result
}

function rsiFrom(averageGain: number, averageLoss: number) {
  if (averageLoss === 0) return averageGain === 0 ? 50 : 100
  return 100 - 100 / (1 + averageGain / averageLoss)
}

/**
 * Wilder RSI. The first `period` price changes seed the average gain/loss, so
 * the first defined slot is index `period`.
 */
export function rsiValues(values: Series, period: number): Series {
  const length = lookback(period, 1)
  const result: Series = new Array(values.length).fill(undefined)
  let gainSum = 0
  let lossSum = 0
  let seedCount = 0
  let averageGain: number | undefined
  let averageLoss: number | undefined
  for (let index = 1; index < values.length; index += 1) {
    const current = values[index]
    const previous = values[index - 1]
    if (current === undefined || previous === undefined) {
      gainSum = 0
      lossSum = 0
      seedCount = 0
      averageGain = undefined
      averageLoss = undefined
      continue
    }
    const delta = current - previous
    const gain = Math.max(delta, 0)
    const loss = Math.max(-delta, 0)
    if (averageGain === undefined || averageLoss === undefined) {
      gainSum += gain
      lossSum += loss
      seedCount += 1
      if (seedCount === length) {
        averageGain = gainSum / length
        averageLoss = lossSum / length
        result[index] = clean(rsiFrom(averageGain, averageLoss))
      }
      continue
    }
    averageGain = (averageGain * (length - 1) + gain) / length
    averageLoss = (averageLoss * (length - 1) + loss) / length
    result[index] = clean(rsiFrom(averageGain, averageLoss))
  }
  return result
}

// ---------------------------------------------------------------------------
// Candle-level indicators
// ---------------------------------------------------------------------------

/** Simple moving average of the selected price source. */
export function sma(bars: Candle[], period = 20, source: PriceSourceKind = 'close'): Series {
  return smaValues(priceSeries(bars, source), lookback(period, DEFAULT_PERIOD.sma))
}

/** Exponential moving average of the selected price source. */
export function ema(bars: Candle[], period = 20, source: PriceSourceKind = 'close'): Series {
  return emaValues(priceSeries(bars, source), lookback(period, DEFAULT_PERIOD.ema))
}

/** Wilder RSI of the selected price source. */
export function rsi(bars: Candle[], period = 14, source: PriceSourceKind = 'close'): Series {
  return rsiValues(priceSeries(bars, source), lookback(period, DEFAULT_PERIOD.rsi))
}

export interface MacdSeries {
  macd: Series
  signal: Series
  histogram: Series
}

/** MACD line, signal line and histogram. */
export function macd(
  bars: Candle[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
  source: PriceSourceKind = 'close',
): MacdSeries {
  const prices = priceSeries(bars, source)
  const fastSeries = emaValues(prices, lookback(fast, 12))
  const slowSeries = emaValues(prices, lookback(slow, 26))
  const macdLine: Series = prices.map((_, index) => {
    const a = fastSeries[index]
    const b = slowSeries[index]
    return a !== undefined && b !== undefined ? clean(a - b) : undefined
  })
  const signalLine = emaValues(macdLine, lookback(signalPeriod, 9))
  const histogram: Series = macdLine.map((value, index) => {
    const signalValue = signalLine[index]
    return value !== undefined && signalValue !== undefined ? clean(value - signalValue) : undefined
  })
  return { macd: macdLine, signal: signalLine, histogram }
}

export interface BollingerSeries {
  middle: Series
  upper: Series
  lower: Series
  /** Band width as a percentage of the middle band. */
  width: Series
  /** Position inside the bands: 0 = lower band, 1 = upper band. */
  percentB: Series
}

/**
 * Bollinger Bands. `width` is `(upper - lower) / middle * 100`; `percentB` is
 * the 0..1 position of the close inside the bands (undefined when the bands
 * collapse to zero width, instead of leaking Infinity).
 */
export function bollinger(
  bars: Candle[],
  period = 20,
  multiplier = 2,
  source: PriceSourceKind = 'close',
): BollingerSeries {
  const length = lookback(period, DEFAULT_PERIOD.bollinger)
  const mult = multiplierOf(multiplier, 2)
  const values = priceSeries(bars, source)
  const middle = smaValues(values, length)
  const count = bars.length
  const upper: Series = new Array(count)
  const lower: Series = new Array(count)
  const width: Series = new Array(count)
  const percentB: Series = new Array(count)
  for (let index = 0; index < count; index += 1) {
    const mean = middle[index]
    if (mean === undefined || index < length - 1) {
      upper[index] = undefined
      lower[index] = undefined
      width[index] = undefined
      percentB[index] = undefined
      continue
    }
    let variance = 0
    let valid = true
    for (let offset = index - length + 1; offset <= index; offset += 1) {
      const value = values[offset]
      if (value === undefined) {
        valid = false
        break
      }
      const deviation = value - mean
      variance += deviation * deviation
    }
    if (!valid) {
      upper[index] = undefined
      lower[index] = undefined
      width[index] = undefined
      percentB[index] = undefined
      continue
    }
    const deviation = Math.sqrt(variance / length)
    const top = clean(mean + mult * deviation)
    const bottom = clean(mean - mult * deviation)
    upper[index] = top
    lower[index] = bottom
    if (top !== undefined && bottom !== undefined) {
      width[index] = mean !== 0 ? clean(((top - bottom) / mean) * 100) : undefined
      const span = top - bottom
      const close = values[index]
      percentB[index] = span !== 0 && close !== undefined ? clean((close - bottom) / span) : undefined
    } else {
      width[index] = undefined
      percentB[index] = undefined
    }
  }
  return { middle, upper, lower, width, percentB }
}

/** Wilder ATR, reusing the shared `wilderAtr` implementation. */
export function atr(bars: Pick<Candle, 'high' | 'low' | 'close'>[], period = 14): Series {
  const ranges = wilderAtr(bars, lookback(period, DEFAULT_PERIOD.atr)) as {
    atr?: number
  }[]
  return ranges.map((range) => (range.atr === undefined ? undefined : clean(range.atr)))
}

export interface SupertrendSeries {
  /** Trailing stop line (lower band while up, upper band while down). */
  line: Series
  /** +1 while the trend is up, -1 while it is down. */
  direction: Series
}

/**
 * Supertrend (ATR bands with the classic ratchet and flip rules).
 *
 * The first bar with a defined ATR establishes the bands and starts in the up
 * state; afterwards a close below the lower band flips the trend down and a
 * close above the upper band flips it up.
 */
export function supertrend(bars: Pick<Candle, 'high' | 'low' | 'close'>[], period = 10, multiplier = 3): SupertrendSeries {
  const ranges = wilderAtr(bars, lookback(period, DEFAULT_PERIOD.supertrend)) as {
    atr?: number
  }[]
  const mult = multiplierOf(multiplier, 3)
  const count = bars.length
  const line: Series = new Array(count)
  const direction: Series = new Array(count)
  let upper: number | undefined
  let lower: number | undefined
  let trend: 1 | -1 = 1
  for (let index = 0; index < count; index += 1) {
    const range = ranges[index]?.atr
    const bar = bars[index]
    if (range === undefined || !Number.isFinite(range)) {
      line[index] = undefined
      direction[index] = undefined
      continue
    }
    const middle = (bar.high + bar.low) / 2
    const top = middle + mult * range
    const bottom = middle - mult * range
    const previousClose = bars[index - 1]?.close
    if (upper === undefined || lower === undefined || previousClose === undefined) {
      upper = top
      lower = bottom
      trend = bar.close >= bottom ? 1 : -1
    } else {
      // Ratchet: the bands only move in the friendly direction unless price
      // closes through them.
      upper = top < upper || previousClose > upper ? top : upper
      lower = bottom > lower || previousClose < lower ? bottom : lower
      if (trend === 1) trend = bar.close < lower ? -1 : 1
      else trend = bar.close > upper ? 1 : -1
    }
    line[index] = clean(trend === 1 ? lower : upper)
    direction[index] = trend
  }
  return { line, direction }
}

export interface DonchianSeries {
  upper: Series
  middle: Series
  lower: Series
}

/** Donchian channel: rolling highest high / lowest low over `period` bars. */
export function donchian(bars: Candle[], period = 20): DonchianSeries {
  const length = lookback(period, DEFAULT_PERIOD.donchian)
  const count = bars.length
  const upper: Series = new Array(count)
  const lower: Series = new Array(count)
  const middle: Series = new Array(count)
  for (let index = 0; index < count; index += 1) {
    if (index < length - 1) {
      upper[index] = undefined
      lower[index] = undefined
      middle[index] = undefined
      continue
    }
    let highest = -Infinity
    let lowest = Infinity
    for (let offset = index - length + 1; offset <= index; offset += 1) {
      const bar = bars[offset]
      if (bar.high > highest) highest = bar.high
      if (bar.low < lowest) lowest = bar.low
    }
    const top = clean(highest)
    const bottom = clean(lowest)
    upper[index] = top
    lower[index] = bottom
    middle[index] = top !== undefined && bottom !== undefined ? clean((top + bottom) / 2) : undefined
  }
  return { upper, middle, lower }
}

export interface VwapOptions {
  /** `session` resets at each UTC midnight; `rolling` uses `period` bars. */
  anchor?: 'session' | 'rolling'
  /** Lookback for the rolling anchor. */
  period?: number
}

/**
 * Volume-weighted average price.
 *
 * Session VWAP is anchored to the UTC day (time zone independent by
 * construction). Rolling VWAP uses the typical price `(H + L + C) / 3` over the
 * rolling window. Both return `undefined` when the data carries no volume.
 */
export function vwap(bars: Candle[], options: VwapOptions = {}): Series {
  if (!hasVolume(bars)) return bars.map(() => undefined)
  const anchor = options.anchor ?? 'session'
  if (anchor === 'rolling') {
    const length = lookback(options.period, DEFAULT_PERIOD.vwap)
    const result: Series = new Array(bars.length)
    let weighted = 0
    let total = 0
    for (let index = 0; index < bars.length; index += 1) {
      const bar = bars[index]
      const typical = (bar.high + bar.low + bar.close) / 3
      const weight = bar.volume > 0 ? bar.volume : 0
      weighted += typical * weight
      total += weight
      if (index >= length) {
        const oldBar = bars[index - length]
        const oldWeight = oldBar.volume > 0 ? oldBar.volume : 0
        weighted -= ((oldBar.high + oldBar.low + oldBar.close) / 3) * oldWeight
        total -= oldWeight
      }
      result[index] = index >= length - 1 && total > 0 ? clean(weighted / total) : undefined
    }
    return result
  }
  const session = sessionVwap(bars)
  return session.map((entry) => (entry.vwap === undefined ? undefined : clean(entry.vwap)))
}

/** Raw traded volume per candle; all `undefined` when the feed has no volume. */
export function volume(bars: Candle[]): Series {
  return hasVolume(bars)
    ? bars.map((bar) => clean(bar.volume))
    : bars.map(() => undefined)
}

/** Simple moving average of traded volume. */
export function volumeSma(bars: Candle[], period = 20): Series {
  const volumes = volume(bars)
  if (!hasVolume(bars)) return volumes
  return smaValues(volumes, lookback(period, DEFAULT_PERIOD.volumeSma))
}

// ---------------------------------------------------------------------------
// Reference normalisation and memoised resolution
// ---------------------------------------------------------------------------

export interface NormalisedIndicatorRef {
  id: IndicatorId
  source: PriceSourceKind
  period: number
  fast: number
  slow: number
  signal: number
  multiplier: number
  band: NonNullable<IndicatorRef['band']>
  line: NonNullable<IndicatorRef['line']>
  channel: NonNullable<IndicatorRef['channel']>
  anchor: NonNullable<IndicatorRef['anchor']>
}

/**
 * Fills every optional ref field with the default for its indicator id, so
 * `{ id: 'ema', period: 20 }` and `{ id: 'ema', period: 20, source: 'close' }`
 * canonicalise to the same cache entry.
 */
export function normaliseRef(ref: IndicatorRef): NormalisedIndicatorRef {
  const id = ref.id
  return {
    id,
    source: ref.source ?? 'close',
    period: lookback(ref.period, DEFAULT_PERIOD[id]),
    fast: lookback(ref.fast, 12),
    slow: lookback(ref.slow, 26),
    signal: lookback(ref.signal, 9),
    multiplier: multiplierOf(ref.multiplier, id === 'supertrend' ? 3 : 2),
    band: ref.band ?? 'middle',
    line: ref.line ?? 'macd',
    channel: ref.channel ?? 'upper',
    anchor: ref.anchor ?? 'session',
  }
}

/** Stable cache key for an indicator reference. */
export function canonicalKey(ref: IndicatorRef) {
  return JSON.stringify(normaliseRef(ref))
}

function computeSeries(bars: Candle[], ref: NormalisedIndicatorRef): Series {
  switch (ref.id) {
    case 'price':
      return priceSeries(bars, ref.source)
    case 'sma':
      return sma(bars, ref.period, ref.source)
    case 'ema':
      return ema(bars, ref.period, ref.source)
    case 'rsi':
      return rsi(bars, ref.period, ref.source)
    case 'macd': {
      const lines = macd(bars, ref.fast, ref.slow, ref.signal, ref.source)
      return lines[ref.line]
    }
    case 'bollinger': {
      const bands = bollinger(bars, ref.period, ref.multiplier, ref.source)
      return bands[ref.band]
    }
    case 'atr':
      return atr(bars, ref.period)
    case 'supertrend':
      // The ref has no output selector, so resolution returns the direction
      // series (+1/-1) — the value a condition can actually compare. The raw
      // `supertrend()` helper above exposes the trailing-stop line as well.
      return supertrend(bars, ref.period, ref.multiplier).direction
    case 'donchian':
      return donchian(bars, ref.period)[ref.channel]
    case 'vwap':
      return vwap(bars, { anchor: ref.anchor, period: ref.period })
    case 'volume':
      return volume(bars)
    case 'volumeSma':
      return volumeSma(bars, ref.period)
  }
}

/** Index of the first defined value, or `-1` when the series is all warmup. */
export function firstDefinedIndex(series: Series) {
  return series.findIndex((value) => value !== undefined)
}

/**
 * Creates a memoised series resolver for one candle array.
 *
 * Resolution is keyed by `canonicalKey(ref)`; repeated requests return the
 * exact same array instance, so a strategy with many conditions pays for each
 * indicator once per run.
 */
export function createSeriesCache(bars: Candle[]): SeriesCache {
  const cache = new Map<string, Series>()
  // Fast path: the visual builder reuses the same ref objects for every candle,
  // so identity lookup avoids re-canonicalising the JSON key per evaluation.
  const byReference = new WeakMap<object, Series>()
  return {
    resolve(ref) {
      const reused = byReference.get(ref)
      if (reused) return reused
      const key = canonicalKey(ref)
      let series = cache.get(key)
      if (!series) {
        series = computeSeries(bars, normaliseRef(ref))
        cache.set(key, series)
      }
      byReference.set(ref, series)
      return series
    },
    get size() {
      return cache.size
    },
    clear() {
      cache.clear()
    },
  }
}
