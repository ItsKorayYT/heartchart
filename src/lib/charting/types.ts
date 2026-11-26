/**
 * Advanced charting contracts.
 *
 * Everything in `src/lib/charting` is deliberately independent from the
 * indicator registry, the exchange providers and the trading engine. The
 * modules only consume raw candles / trades and return plain values, which
 * keeps the integration surface small while Heartchart Script is developed in
 * the canonical checkout.
 */
import type { Candle } from '../market'

export type ChartType =
  | 'candles'
  | 'hollow'
  | 'ohlc'
  | 'heikinAshi'
  | 'renko'
  | 'rangeBars'
  | 'kagi'
  | 'pointFigure'
  | 'baseline'
  | 'stepLine'
  | 'highLow'
  | 'line'
  | 'area'

/** Price field used to build a transformed representation. */
export type SourcePrice = 'close' | 'open' | 'hl2' | 'hlc3' | 'ohlc4'

export const sourcePriceLabels: Record<SourcePrice, string> = {
  close: 'Close',
  open: 'Open',
  hl2: 'HL/2',
  hlc3: 'HLC/3',
  ohlc4: 'OHLC/4',
}

export interface HeikinAshiSettings {
  /** Render the still-forming source candle. When false only closed bars are used. */
  provisional: boolean
}

export interface RenkoSettings {
  /** `fixed` price brick, `atr` frozen ATR-derived brick, `percent` of price. */
  sizing: 'fixed' | 'atr' | 'percent'
  brickSize: number
  atrPeriod: number
  atrMultiplier: number
  percent: number
  /** Bricks required to reverse. 1 = one brick, 2 = two bricks (classic). */
  reversalBricks: 1 | 2
  source: SourcePrice
}

export interface RangeBarSettings {
  /** Fixed price range per bar. */
  range: number
  source: SourcePrice
}

export interface KagiSettings {
  reversalMode: 'fixed' | 'percent'
  /** Absolute price or percentage (e.g. 2 = 2%) depending on reversalMode. */
  reversal: number
  source: SourcePrice
}

export interface PointFigureSettings {
  boxMode: 'fixed' | 'percent'
  boxSize: number
  /** Percentage of price per box when boxMode is `percent` (e.g. 1 = 1%). */
  boxPercent: number
  /** Boxes required to reverse the column. */
  reversal: number
  source: SourcePrice
}

export interface BaselineSettings {
  /** Explicit baseline price. `null` uses the first visible source close. */
  price: number | null
  lineColor: string
  aboveColor: string
  belowColor: string
  lineWidth: number
  fillOpacity: number
}

export interface AdvancedColors {
  up: string
  down: string
  hollowUp: string
  hollowDown: string
  upBorder: string
  downBorder: string
  upWick: string
  downWick: string
  step: string
  highLow: string
}

export interface ChartingSettings {
  type: ChartType
  heikinAshi: HeikinAshiSettings
  renko: RenkoSettings
  rangeBars: RangeBarSettings
  kagi: KagiSettings
  pointFigure: PointFigureSettings
  baseline: BaselineSettings
  colors: AdvancedColors
  /** Width in px for the step-line renderer. */
  stepWidth: number
  /**
   * Where supported studies read their prices from. `chart` uses the displayed
   * representation; `raw` is only offered by representations that keep raw
   * timestamps (currently Heikin Ashi, where raw remains available separately).
   */
  indicatorSource: 'chart' | 'raw'
}

export const defaultCharting: ChartingSettings = {
  type: 'candles',
  heikinAshi: { provisional: true },
  renko: {
    sizing: 'fixed',
    brickSize: 0,
    atrPeriod: 14,
    atrMultiplier: 1,
    percent: 0.5,
    reversalBricks: 2,
    source: 'close',
  },
  rangeBars: { range: 0, source: 'close' },
  kagi: { reversalMode: 'percent', reversal: 2, source: 'close' },
  pointFigure: {
    boxMode: 'percent',
    boxSize: 0,
    boxPercent: 0.25,
    reversal: 3,
    source: 'close',
  },
  baseline: {
    price: null,
    lineColor: '#ada0ff',
    aboveColor: '#42c7a0',
    belowColor: '#eb7383',
    lineWidth: 1.5,
    fillOpacity: 14,
  },
  colors: {
    up: '#42c7a0',
    down: '#eb7383',
    hollowUp: '#42c7a0',
    hollowDown: '#eb7383',
    upBorder: '#42c7a0',
    downBorder: '#eb7383',
    upWick: '#42c7a0',
    downWick: '#eb7383',
    step: '#ada0ff',
    highLow: '#8f9bb3',
  },
  stepWidth: 1.5,
  indicatorSource: 'chart',
}

/**
 * What a representation can safely support. The UI uses this to disable an
 * unsupported combination with an explanation instead of silently producing a
 * misleading chart.
 */
export interface ChartCapabilities {
  /** True when x positions preserve the source candle timestamps. */
  timeAxis: boolean
  /** Studies may run on the displayed data list. */
  indicators: boolean
  /** Volume-denominated studies are meaningful on this representation. */
  volumeStudies: boolean
  drawings: boolean
  profiles: boolean
  comparison: boolean
  replay: boolean
  /**
   * Heartchart Script may run on this representation. Scripts always read raw
   * market candles, but their plots are timestamp-aligned, which is only
   * meaningful when the x axis preserves source candle timestamps.
   */
  scripts: boolean
  /** Trading levels projected from raw prices remain accurate. */
  rawPriceOverlay: boolean
  /** Rendered by the custom canvas layer instead of KLineChart candles. */
  customRenderer: boolean
  /** Bars are generated by a transformation rather than raw market data. */
  transformed: boolean
  /** Live updates may still form/retract the newest generated observation. */
  provisional: boolean
}

/**
 * A generated observation. `timestamp` is always monotonic and usable for the
 * chart x-axis; `sourceTimestamp` records the real market observation it came
 * from. For multi-brick Renko several generated bars share one source bar.
 */
export interface TransformedBar extends Candle {
  /** Real source candle timestamp (ms). */
  sourceTimestamp: number
  /** Index of the source candle in the raw series. */
  sourceIndex: number
  /** 0-based position within the generated observations of one source bar. */
  subIndex: number
  /** Synthetic x-axis order (0-based). */
  sequence: number
  /** True when this observation may still change. */
  provisional?: boolean
}

export interface KagiSegment {
  fromTime: number
  toTime: number
  fromValue: number
  toValue: number
  direction: 'up' | 'down'
  /** Thick (yang) lines are used for rising segments. */
  thick: boolean
}

export interface KagiPoint {
  time: number
  value: number
  direction: 'up' | 'down'
}

export interface PointFigureColumn {
  startTime: number
  endTime: number
  /** `X` columns rise, `O` columns fall. */
  direction: 'X' | 'O'
  /** Integer box levels filled in this column, ascending. */
  boxes: number[]
  /** Price of the lowest box level (box index * effective box size). */
  low: number
  high: number
}

export interface KagiRenderData {
  kind: 'kagi'
  points: KagiPoint[]
  segments: KagiSegment[]
}

export interface PointFigureRenderData {
  kind: 'pointFigure'
  columns: PointFigureColumn[]
  boxSize: number
  reversal: number
}

export type CustomRenderData = KagiRenderData | PointFigureRenderData

export interface TransformResult {
  type: ChartType
  /** Bars fed to KLineChart (native or hidden custom renderer series). */
  bars: TransformedBar[]
  capabilities: ChartCapabilities
  /** Raw source bars used by this calculation (not copied). */
  sourceCount: number
  /** Earliest/latest real source timestamp represented. */
  sourceFrom?: number
  sourceTo?: number
  /** True when every generated observation is based on confirmed source bars. */
  confirmed: boolean
  /** Latest generated bar may still change. */
  provisional: boolean
  /** Labels for a non-time x-axis, keyed by synthetic timestamp. */
  xLabels?: Map<number, string>
  render?: CustomRenderData
  /** Why some requested data could not be used, when relevant. */
  note?: string
}

export const chartTypeLabels: Record<ChartType, string> = {
  candles: 'Candles',
  hollow: 'Hollow candles',
  ohlc: 'OHLC bars',
  heikinAshi: 'Heikin Ashi',
  renko: 'Renko',
  rangeBars: 'Range bars',
  kagi: 'Kagi',
  pointFigure: 'Point & Figure',
  baseline: 'Baseline',
  stepLine: 'Step line',
  highLow: 'High-low',
  line: 'Line',
  area: 'Area',
}

/** Types rendered by the isolated canvas layer rather than native candles. */
export const customChartTypes: ChartType[] = [
  'kagi',
  'pointFigure',
  'baseline',
  'stepLine',
  'highLow',
]

export const transformedChartTypes: ChartType[] = [
  'heikinAshi',
  'renko',
  'rangeBars',
  'kagi',
  'pointFigure',
]

export function sourceValue(bar: Candle, source: SourcePrice) {
  switch (source) {
    case 'open':
      return bar.open
    case 'hl2':
      return (bar.high + bar.low) / 2
    case 'hlc3':
      return (bar.high + bar.low + bar.close) / 3
    case 'ohlc4':
      return (bar.open + bar.high + bar.low + bar.close) / 4
    default:
      return bar.close
  }
}

export function emptyCapabilities(type: ChartType): ChartCapabilities {
  const transformed = transformedChartTypes.includes(type)
  const synthetic = type === 'renko' || type === 'rangeBars'
  const custom = customChartTypes.includes(type)
  const structural = type === 'kagi' || type === 'pointFigure'
  return {
    timeAxis: !synthetic && !structural,
    indicators: !structural,
    volumeStudies: !structural,
    drawings: !structural,
    profiles: !transformed,
    comparison: !transformed,
    replay: type === 'heikinAshi' || !transformed,
    scripts: !synthetic && !structural,
    rawPriceOverlay: !transformed,
    customRenderer: custom,
    transformed,
    provisional: type === 'heikinAshi',
  }
}

/** Explicit, user-facing description of every unsupported combination. */
export function capabilityNote(capabilities: ChartCapabilities): string[] {
  const notes: string[] = []
  if (!capabilities.indicators) notes.push('Indicators are disabled on this representation.')
  else if (!capabilities.volumeStudies) notes.push('Volume studies are disabled; generated observations do not own source volume.')
  if (!capabilities.profiles) notes.push('Volume profiles require raw candles and are hidden.')
  if (!capabilities.comparison) notes.push('Comparison overlays require raw, time-aligned candles and are hidden.')
  if (!capabilities.scripts) notes.push('Scripts are disabled on this representation: script output is timestamp-aligned and this x axis is observation order.')
  if (!capabilities.replay) notes.push('Replay is unavailable on this non-time representation.')
  if (!capabilities.rawPriceOverlay) notes.push('Simulated trade levels are hidden: transformed prices are not execution prices.')
  if (!capabilities.timeAxis) notes.push('X axis is observation order, not elapsed time.')
  return notes
}
