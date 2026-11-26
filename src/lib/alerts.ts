import { isSyntheticKey, parseMarketKey } from './exchanges/identity'
import type { MarketStats } from './exchanges/types'
import { change } from './market'

export const alertConditions = {
  'cross-above': 'Price crosses above',
  'cross-below': 'Price crosses below',
  above: 'Price is greater than',
  below: 'Price is less than',
  change: 'Absolute 24h price change exceeds',
  'funding-above': 'Funding rate is greater than',
  'funding-below': 'Funding rate is less than',
  'interest-above': 'Open interest is greater than',
  'interest-below': 'Open interest is less than',
  'volume-above': '24h volume is greater than',
  'volume-below': '24h volume is less than',
} as const

export type AlertCondition = keyof typeof alertConditions
export type AlertMetric = 'price' | 'change' | 'funding' | 'interest' | 'volume'
export interface PriceAlert {
  id: string
  market: string
  condition: AlertCondition
  threshold: number
  name: string
  message: string
  recurring: boolean
  cooldown: number
  enabled: boolean
  expires?: number
  created: number
}

export interface AlertEvent {
  id: string
  name: string
  market: string
  message: string
  condition: AlertCondition | 'script'
  script?: { version: string; instance: string; rule: string; bar: number }
  value: number
  time: number
}

export interface AlertMemory {
  value: number
  time: number
  fired?: number
}

export function alertMetric(condition: AlertCondition): AlertMetric {
  if (condition === 'change') return 'change'
  if (condition.startsWith('funding')) return 'funding'
  if (condition.startsWith('interest')) return 'interest'
  if (condition.startsWith('volume')) return 'volume'
  return 'price'
}

export function alertValue(metric: AlertMetric, stats: MarketStats | undefined) {
  if (!stats) return
  if (metric === 'interest') return stats.openInterest
  if (metric === 'volume') return stats.quoteVolume24h
  if (metric === 'funding') return stats.fundingRate === undefined ? undefined : stats.fundingRate * 100
  if (metric === 'change') return Math.abs(stats.changePct ?? change(stats.price ?? stats.markPrice ?? NaN, stats.prevDayPrice ?? NaN))
  return stats.price ?? stats.markPrice
}

export function thresholdUnit(metric: AlertMetric, base = 'base units', quote = 'quote currency') {
  switch (metric) {
    case 'interest': return base
    case 'volume':
    case 'price': return quote
    case 'funding': return '% per funding interval'
    case 'change': return '% over 24h'
  }
}

export function isAlertActive(rule: PriceAlert, now: number) {
  return rule.enabled && (rule.expires === undefined || rule.expires > now)
}

export function evaluateAlert(rule: PriceAlert, previous: AlertMemory | undefined, value: number, time: number, now: number) {
  if (!isAlertActive(rule, now) || !Number.isFinite(value) || time < rule.created ||
    (previous && time <= previous.time))
    return { memory: previous, triggered: false }
  if (previous?.value === value) return { memory: { ...previous, time }, triggered: false }
  const below = rule.condition.endsWith('below')
  const meets = (reading: number) => below ? reading < rule.threshold : reading > rule.threshold
  const crossing = rule.condition.startsWith('cross-')
  const edge = meets(value) && (previous ? !meets(previous.value) : !crossing)
  const triggered = edge && (!previous?.fired || (rule.recurring && now - previous.fired >= rule.cooldown * 1000))
  return {
    memory: { value, time, fired: triggered ? now : previous?.fired },
    triggered,
  }
}

export function isAlertCondition(value: unknown): value is AlertCondition {
  return typeof value === 'string' && Object.hasOwn(alertConditions, value)
}

export function isPriceAlert(value: unknown): value is PriceAlert {
  if (!value || typeof value !== 'object') return false
  const rule = value as Partial<PriceAlert>
  return typeof rule.id === 'string' && !!rule.id && !!parseMarketKey(rule.market) &&
    isAlertCondition(rule.condition) && Number.isFinite(rule.threshold) &&
    (alertMetric(rule.condition) === 'funding' || rule.threshold! >= 0) &&
    typeof rule.name === 'string' && typeof rule.message === 'string' &&
    typeof rule.recurring === 'boolean' && typeof rule.enabled === 'boolean' &&
    Number.isSafeInteger(rule.cooldown) && rule.cooldown! >= 0 &&
    Number.isFinite(rule.created) && (rule.expires === undefined || Number.isFinite(rule.expires))
}

export function isAlertEvent(value: unknown): value is AlertEvent {
  if (!value || typeof value !== 'object') return false
  const event = value as Partial<AlertEvent>
  return typeof event.id === 'string' && typeof event.name === 'string' &&
    typeof event.message === 'string' &&
    (!!parseMarketKey(event.market) || (event.condition === 'script' && isSyntheticKey(event.market))) &&
    (isAlertCondition(event.condition) || (event.condition === 'script' && !!event.script &&
      typeof event.script.version === 'string' && typeof event.script.instance === 'string' &&
      typeof event.script.rule === 'string' && Number.isFinite(event.script.bar))) &&
    Number.isFinite(event.value) && Number.isFinite(event.time)
}

export function alertList<T>(value: unknown, valid: (item: unknown) => item is T): T[] {
  return Array.isArray(value) ? value.filter(valid) : []
}
