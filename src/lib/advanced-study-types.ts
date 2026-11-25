import type { Interval } from './market'

export type StudySource = 'open' | 'high' | 'low' | 'close' | 'hl2' | 'hlc3' | 'ohlc4'
export type StudyCategory = 'Trend' | 'Momentum' | 'Volume' | 'Volatility' | 'Statistics' |
  'Order flow' | 'Support and resistance' | 'Market structure' | 'Crypto analytics'
export type StudyBar = { timestamp: number; open: number; high: number; low: number; close: number; volume?: number; buyVolume?: number }
export type StudyMark = { value: number; text: string; down?: boolean }
export type AdvancedResult = { [key: string]: number | undefined | StudyMark[]; marks?: StudyMark[] }
export interface AdvancedOptions {
  source?: StudySource
  average?: 'sma' | 'ema' | 'wma' | 'rma'
  zone?: string
  sessionStart?: number
  pivotPeriod?: 'day' | 'week' | 'month'
  mitigation?: 'touch' | 'close' | 'fill'
  history?: number
}
export interface AdvancedContext extends AdvancedOptions {
  interval: Interval
  through?: number
  flow?: ReadonlyMap<number, { buy: number; sell: number }>
}
export type Parameter = { name: string; value: number; min?: number; max?: number; decimal?: boolean }
export type Figure = { key: string; label: string; type?: 'line' | 'bar' | 'circle' }
export interface AdvancedStudy {
  label: string
  category: StudyCategory
  description: string
  keywords?: string
  fields: Parameter[]
  figures: Figure[]
  overlay?: boolean
  volume?: boolean
  flow?: boolean
  source?: boolean
  average?: boolean
  session?: boolean
  period?: boolean
  pattern?: boolean
  mitigation?: boolean
  native?: boolean
  fill?: [string, string][]
  calculate?: (bars: StudyBar[], params: number[], context: AdvancedContext) => AdvancedResult[]
}

export const field = (name: string, value: number, limits?: Omit<Parameter, 'name' | 'value'>): Parameter => ({ name, value, ...limits })
export const line = (key: string, label = key): Figure => ({ key, label })
export const sources: StudySource[] = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4']
export function sourcePrice(bar: StudyBar, source: StudySource = 'close') {
  if (source === 'hl2') return (bar.high + bar.low) / 2
  if (source === 'hlc3') return (bar.high + bar.low + bar.close) / 3
  if (source === 'ohlc4') return (bar.open + bar.high + bar.low + bar.close) / 4
  return bar[source]
}
