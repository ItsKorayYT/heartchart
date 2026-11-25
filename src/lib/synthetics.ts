import { isSyntheticKey, parseMarketKey } from './exchanges/identity'
import type { Instrument } from './exchanges/types'
import { candleEnd } from './replay'
import type { Candle, Interval } from './market'

export const syntheticOperations = {
  ratio: 'A / B',
  subtract: 'A − B',
  add: 'A + B',
  multiply: 'A × B',
  spread: 'Percentage spread (A / B − 1)',
  relative: 'Normalized relative performance',
} as const
export type SyntheticOperation = keyof typeof syntheticOperations
export interface SyntheticDefinition {
  key: string
  name: string
  a: string
  b: string
  operation: SyntheticOperation
  anchor?: { through: number; ratio: number }
}

export function isSyntheticDefinition(value: unknown): value is SyntheticDefinition {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<SyntheticDefinition>
  return isSyntheticKey(item.key) && typeof item.name === 'string' &&
    !!parseMarketKey(item.a) && !!parseMarketKey(item.b) && item.a !== item.b &&
    typeof item.operation === 'string' && Object.hasOwn(syntheticOperations, item.operation) &&
    (item.operation !== 'relative' || (!!item.anchor &&
      Number.isFinite(item.anchor.through) && Number.isFinite(item.anchor.ratio) && item.anchor.ratio > 0))
}

export function syntheticLabel(item: SyntheticDefinition, a?: Instrument, b?: Instrument) {
  if (item.name) return item.name
  const left = a?.base ?? parseMarketKey(item.a)?.symbol
  const right = b?.base ?? parseMarketKey(item.b)?.symbol
  const symbol = { ratio: '/', subtract: '−', add: '+', multiply: '×', spread: '% spread vs', relative: 'relative to' }[item.operation]
  return left + ' ' + symbol + ' ' + right
}

export function syntheticCandle(definition: SyntheticDefinition, interval: Interval, a: Candle, b: Candle): Candle | undefined {
  if (a.timestamp !== b.timestamp || b.close <= 0 || a.close <= 0) return
  let value: number
  const ratio = a.close / b.close
  switch (definition.operation) {
    case 'ratio': value = ratio; break
    case 'subtract': value = a.close - b.close; break
    case 'add': value = a.close + b.close; break
    case 'multiply': value = a.close * b.close; break
    case 'spread': value = 100 * (ratio - 1); break
    case 'relative': {
      const anchor = definition.anchor
      if (!anchor || candleEnd(a.timestamp, interval) < anchor.through) return
      value = 100 * (ratio / anchor.ratio - 1)
      break
    }
  }
  if (!Number.isFinite(value)) return
  // The chart library accepts a line point through its candle-shaped input.
  return { timestamp: a.timestamp, open: value, high: value, low: value, close: value, volume: 0, trades: a.trades + b.trades }
}

export function joinSynthetic(definition: SyntheticDefinition, interval: Interval, a: Candle[], b: Candle[]) {
  const right = new Map(b.map((bar) => [bar.timestamp, bar]))
  return a.flatMap((bar) => {
    const match = right.get(bar.timestamp)
    const value = match && syntheticCandle(definition, interval, bar, match)
    return value ? [value] : []
  })
}
