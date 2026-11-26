import {
  defaultCharting,
  type ChartingSettings,
  type ChartType,
  type SourcePrice,
} from './types'

const chartTypes: ChartType[] = [
  'candles',
  'hollow',
  'ohlc',
  'heikinAshi',
  'renko',
  'rangeBars',
  'kagi',
  'pointFigure',
  'baseline',
  'stepLine',
  'highLow',
  'line',
  'area',
]
const sources: SourcePrice[] = ['close', 'open', 'hl2', 'hlc3', 'ohlc4']
const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const number = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback
const integer = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
const source = (value: unknown, fallback: SourcePrice): SourcePrice =>
  sources.includes(value as SourcePrice) ? (value as SourcePrice) : fallback

/** Sanitizes a persisted or imported advanced-chart configuration. */
export function parseCharting(input: unknown): ChartingSettings {
  const value = (input && typeof input === 'object' ? input : {}) as Partial<ChartingSettings>
  const renko = (value.renko && typeof value.renko === 'object' ? value.renko : {}) as Partial<
    ChartingSettings['renko']
  >
  const range = (value.rangeBars && typeof value.rangeBars === 'object' ? value.rangeBars : {}) as Partial<
    ChartingSettings['rangeBars']
  >
  const kagi = (value.kagi && typeof value.kagi === 'object' ? value.kagi : {}) as Partial<
    ChartingSettings['kagi']
  >
  const pf = (value.pointFigure && typeof value.pointFigure === 'object' ? value.pointFigure : {}) as Partial<
    ChartingSettings['pointFigure']
  >
  const baseline = (value.baseline && typeof value.baseline === 'object' ? value.baseline : {}) as Partial<
    ChartingSettings['baseline']
  >
  const colors = (value.colors && typeof value.colors === 'object' ? value.colors : {}) as Partial<
    ChartingSettings['colors']
  >
  const d = defaultCharting
  return {
    type: chartTypes.includes(value.type as ChartType) ? (value.type as ChartType) : d.type,
    heikinAshi: {
      provisional:
        typeof value.heikinAshi?.provisional === 'boolean'
          ? value.heikinAshi.provisional
          : d.heikinAshi.provisional,
    },
    renko: {
      sizing: renko.sizing === 'atr' || renko.sizing === 'percent' ? renko.sizing : 'fixed',
      brickSize: number(renko.brickSize, 0, 1e12, d.renko.brickSize),
      atrPeriod: integer(renko.atrPeriod, 2, 200, d.renko.atrPeriod),
      atrMultiplier: number(renko.atrMultiplier, 0.1, 100, d.renko.atrMultiplier),
      percent: number(renko.percent, 0.01, 100, d.renko.percent),
      reversalBricks: renko.reversalBricks === 1 ? 1 : 2,
      source: source(renko.source, d.renko.source),
    },
    rangeBars: {
      range: number(range.range, 0, 1e12, d.rangeBars.range),
      source: source(range.source, d.rangeBars.source),
    },
    kagi: {
      reversalMode: kagi.reversalMode === 'fixed' ? 'fixed' : 'percent',
      reversal: number(kagi.reversal, 0.0001, 100, d.kagi.reversal),
      source: source(kagi.source, d.kagi.source),
    },
    pointFigure: {
      boxMode: pf.boxMode === 'fixed' ? 'fixed' : 'percent',
      boxSize: number(pf.boxSize, 0, 1e12, d.pointFigure.boxSize),
      boxPercent: number(pf.boxPercent, 0.001, 100, d.pointFigure.boxPercent),
      reversal: integer(pf.reversal, 1, 50, d.pointFigure.reversal),
      source: source(pf.source, d.pointFigure.source),
    },
    baseline: {
      price:
        typeof baseline.price === 'number' && Number.isFinite(baseline.price) && baseline.price > 0
          ? baseline.price
          : null,
      lineColor: hex(baseline.lineColor) ? baseline.lineColor : d.baseline.lineColor,
      aboveColor: hex(baseline.aboveColor) ? baseline.aboveColor : d.baseline.aboveColor,
      belowColor: hex(baseline.belowColor) ? baseline.belowColor : d.baseline.belowColor,
      lineWidth: number(baseline.lineWidth, 0.5, 8, d.baseline.lineWidth),
      fillOpacity: number(baseline.fillOpacity, 0, 60, d.baseline.fillOpacity),
    },
    colors: {
      up: hex(colors.up) ? colors.up : d.colors.up,
      down: hex(colors.down) ? colors.down : d.colors.down,
      hollowUp: hex(colors.hollowUp) ? colors.hollowUp : d.colors.hollowUp,
      hollowDown: hex(colors.hollowDown) ? colors.hollowDown : d.colors.hollowDown,
      upBorder: hex(colors.upBorder) ? colors.upBorder : d.colors.upBorder,
      downBorder: hex(colors.downBorder) ? colors.downBorder : d.colors.downBorder,
      upWick: hex(colors.upWick) ? colors.upWick : d.colors.upWick,
      downWick: hex(colors.downWick) ? colors.downWick : d.colors.downWick,
      step: hex(colors.step) ? colors.step : d.colors.step,
      highLow: hex(colors.highLow) ? colors.highLow : d.colors.highLow,
    },
    stepWidth: number(value.stepWidth, 0.5, 8, d.stepWidth),
    indicatorSource: value.indicatorSource === 'raw' ? 'raw' : 'chart',
  }
}

/** Keeps a pane's representation but resets it to the supplied type. */
export function withChartType(settings: ChartingSettings, type: ChartType): ChartingSettings {
  return { ...parseCharting(settings), type }
}

export const chartTypeOptions: { value: ChartType; label: string; group: string }[] = [
  { value: 'candles', label: 'Candles', group: 'Time-based' },
  { value: 'hollow', label: 'Hollow candles', group: 'Time-based' },
  { value: 'ohlc', label: 'OHLC bars', group: 'Time-based' },
  { value: 'heikinAshi', label: 'Heikin Ashi', group: 'Transformed' },
  { value: 'line', label: 'Line', group: 'Time-based' },
  { value: 'area', label: 'Mountain / area', group: 'Time-based' },
  { value: 'baseline', label: 'Baseline', group: 'Time-based' },
  { value: 'stepLine', label: 'Step line', group: 'Time-based' },
  { value: 'highLow', label: 'High-low', group: 'Time-based' },
  { value: 'renko', label: 'Renko', group: 'Transformed' },
  { value: 'rangeBars', label: 'Range bars', group: 'Transformed' },
  { value: 'kagi', label: 'Kagi', group: 'Transformed' },
  { value: 'pointFigure', label: 'Point & Figure', group: 'Transformed' },
]
