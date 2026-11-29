import { technicalStudies, technicalStudy } from './technical-studies'
import { chartMarkers } from './chart-markers'
import { advancedCatalogue, advancedStudies } from './advanced-studies'
import type { AdvancedOptions, StudySource } from './advanced-study-types'

export const catalogue = [
  {
    name: 'EMA',
    label: 'Exponential Moving Average',
    params: [20],
    overlay: true,
    color: '#bdac78',
  },
  {
    name: 'MA',
    label: 'Simple Moving Average',
    params: [50],
    overlay: true,
    color: '#a69af5',
  },
  {
    name: 'BOLL',
    label: 'Bollinger Bands',
    params: [20, 2],
    overlay: true,
    color: '#9a9ce0',
  },
  {
    name: 'RSI',
    label: 'Relative Strength Index',
    params: [14],
    overlay: false,
    color: '#a897eb',
  },
  {
    name: 'MACD',
    label: 'Moving Average Convergence Divergence',
    params: [12, 26, 9],
    overlay: false,
    color: '#8aade2',
  },
  {
    name: 'VOL',
    label: 'Volume',
    params: [],
    overlay: false,
    color: '#6fbaa9',
  },
  {
    name: 'ATR',
    label: 'Average True Range',
    params: [14],
    overlay: false,
    color: '#d8a278',
  },
  ...technicalStudies,
  ...advancedCatalogue,
]
export interface Study {
  id: string
  name: string
  params: number[]
  color: string
  visible?: boolean
  stroke?: 'solid' | 'dashed'
  width?: number
  source?: StudySource
  pane?: 'price' | 'separate'
  advanced?: AdvancedOptions
  colors?: string[]
  fillColor?: string
  fillOpacity?: number
  thresholds?: number[]
  labels?: boolean
}
export const shortName = (s: string) => (s === 'MA' ? 'SMA' : s)
/** Indicators that need traded volume: without it their values are meaningless. */
export const volumeStudyNames = ['VOL', 'VWAP', 'AVWAP', 'OBV', 'MFI', 'CMF']
export const defaults: Study[] = [
  { id: 'initial-ema', name: 'EMA', params: [20], color: '#b3a374' },
  { id: 'initial-vol', name: 'VOL', params: [], color: '#68b6a6' },
]
export const toolNames: Record<string, string> = {
  ...Object.fromEntries(Object.entries(chartMarkers).map(([key, marker]) => [key, marker.name])),
  straightLine: 'Extended line',
  fibonacciExtension: 'Fibonacci extension',
  ellipse: 'Ellipse',
  circle: 'Circle',
  triangle: 'Triangle',
  arrow: 'Arrow',
  note: 'Text annotation',
  dateRange: 'Date range',
  combinedRange: 'Price & date range',
  longPosition: 'Long position',
  shortPosition: 'Short position',
  segment: 'Trend line',
  horizontalStraightLine: 'Horizontal line',
  horizontalRayLine: 'Horizontal ray',
  horizontalSegment: 'Horizontal segment',
  verticalStraightLine: 'Vertical line',
  verticalRayLine: 'Vertical ray',
  verticalSegment: 'Vertical segment',
  crossLine: 'Cross line',
  rayLine: 'Ray',
  parallelStraightLine: 'Parallel lines',
  priceChannelLine: 'Parallel channel',
  fibonacciLine: 'Fibonacci retracement',
  rectangle: 'Rectangle',
  rotatedRectangle: 'Rotated rectangle',
  priceRange: 'Price range',
  fibonacciTimeZones: 'Fibonacci time zones',
  fibonacciFan: 'Fibonacci fan',
  fibonacciChannel: 'Fibonacci channel',
  timeCycles: 'Time cycles',
  gannFan: 'Gann fan',
  andrewsPitchfork: "Andrews' pitchfork",
  regressionChannel: 'Regression channel',
  trendFibExtension: 'Trend-based Fibonacci extension',
  anchoredVwap: 'Anchored VWAP',
  anchoredVolumeProfile: 'Anchored volume profile',
  fixedRangeVolumeProfile: 'Fixed range volume profile',
  elliottWave: 'Elliott Wave labels',
  priceTimeProjection: 'Price and time projection',
  supportResistance: 'Support / resistance zone',
  brush: 'Brush / freehand',
  callout: 'Callout',
  measure: 'Measured move',
}
export type Mode = 'candles' | 'line' | 'area'
export const defaultAppearance = {
  mode: 'candles' as Mode,
  theme: 'dark' as 'dark' | 'light',
  grid: true,
  crosshair: true,
  up: '#42c7a0',
  down: '#eb7383',
  upBorder: '#42c7a0',
  downBorder: '#eb7383',
  upWick: '#42c7a0',
  downWick: '#eb7383',
  priceLine: true,
  priceLabel: true,
  previousClose: false,
  ohlc: true,
  countdown: false,
  volume: true,
  marketInfo: true,
  background: '#0d0d11',
  gridColor: '#24232b',
  horizontalGrid: true,
  verticalGrid: true,
  crossColor: '#777382',
  crossStyle: 'dashed' as 'dashed' | 'solid',
  axisColor: '#9895a3',
  fontSize: 11,
  candleSpacing: 9,
  rightSpacing: 38,
  panelHeight: 80,
  labelColor: '#101216',
  watermark: false,
  indicatorLabels: true,
  topMargin: 12,
  bottomMargin: 10,
  scale: 'normal' as 'normal' | 'logarithm' | 'percentage',
  inverted: false,
  precision: -1,
  zone: 'UTC',
  hour12: false,
  axisSide: 'right' as 'left' | 'right',
  timeAxis: true,
  mark: true,
  funding: true,
  interest: true,
  stats: true,
  connection: true,
  updated: false,
}
export type Appearance = typeof defaultAppearance
export function themeColors(theme: Appearance['theme']): Partial<Appearance> {
  return theme === 'light'
    ? {
        theme,
        background: '#f8f9fc',
        gridColor: '#dfe1e8',
        axisColor: '#595869',
        crossColor: '#70688b',
        labelColor: '#111118',
      }
    : {
        theme,
        background: '#0d0d11',
        gridColor: '#24232b',
        axisColor: '#9895a3',
        crossColor: '#777382',
        labelColor: '#101216',
      }
}
export function parseAppearance(input: unknown): Appearance {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw Error('Choose a valid chart settings file.')
  const result = { ...defaultAppearance },
    r = input as Record<string, unknown>
  const enums: Record<string, string[]> = {
    mode: ['candles', 'line', 'area'],
    theme: ['dark', 'light'],
    scale: ['normal', 'logarithm', 'percentage'],
    crossStyle: ['solid', 'dashed'],
    axisSide: ['left', 'right'],
  }
  for (const [key, fallback] of Object.entries(defaultAppearance)) {
    if (!(key in r)) continue
    const value = r[key]
    if (
      typeof value !== typeof fallback ||
      (typeof fallback === 'string' &&
        fallback.startsWith('#') &&
        !/^#[0-9a-f]{6}$/i.test(String(value))) ||
      (enums[key] && !enums[key].includes(String(value)))
    )
      throw Error('Invalid setting: ' + key)
    if (typeof value === 'number') {
      const bounds: Record<string, number[]> = {
        fontSize: [9, 18],
        candleSpacing: [4, 24],
        rightSpacing: [0, 200],
        panelHeight: [45, 180],
        topMargin: [0, 40],
        bottomMargin: [0, 40],
        precision: [-1, 8],
      }
      if (
        !Number.isInteger(value) ||
        value < bounds[key][0] ||
        value > bounds[key][1]
      )
        throw Error('Invalid number: ' + key)
    }
    if (key === 'zone' && value !== 'local')
      new Intl.DateTimeFormat('en', { timeZone: String(value) })
    Object.assign(result, { [key]: value })
  }
  return result
}
export const studyCategory = (name: string) =>
  advancedStudies[name]?.category ?? technicalStudy.get(name)?.category ?? ({
    EMA: 'Trend',
    MA: 'Trend',
    VWAP: 'Volume',
    BOLL: 'Volatility',
    ATR: 'Volatility',
    MACD: 'Momentum',
    RSI: 'Momentum',
    VOL: 'Volume',
  })[name] ?? 'Trend'

export function studyUnavailable(name: string, synthetic: boolean, replay: boolean, historyFlow: boolean) {
  const definition = advancedStudies[name]
  if (synthetic && (definition?.volume || ['VOL', 'AVWAP', 'OBV', 'MFI', 'CMF'].includes(name)))
    return 'Requires traded volume.'
  if (synthetic && (definition?.pattern || definition?.category === 'Support and resistance' ||
    ['AROON', 'AROONOSC', 'CHOP', 'CHANDELIER', 'SQUEEZE', 'ATRP', 'ATR', 'SUPERTREND',
      'ADX', 'ICHIMOKU', 'CCI', 'DONCHIAN', 'KELTNER', 'SAR', 'WR'].includes(name)))
    return 'Requires actual candle highs and lows.'
  if (definition?.flow && replay && !historyFlow)
    return 'Replay requires venue-reported historical taker volume.'
}
