import { evaluateAlert, type AlertMemory } from '../alerts'
import type { ScriptAlertRule } from './library'

export interface ScriptAlertState {
  baseline: number
  lastBar: number
  memory: AlertMemory
}

/** The first result primes live state. One rule can fire at most once per bar. */
export function liveScriptAlert(
  rule: ScriptAlertRule,
  market: string,
  previous: ScriptAlertState | undefined,
  value: boolean,
  bar: number,
  availableAt: number,
  now: number,
) {
  const reading = Number(value)
  if (!previous)
    return {
      state: { baseline: bar, lastBar: -Infinity, memory: { value: reading, time: now } },
      triggered: false,
    }
  if (
    !rule.enabled ||
    bar < previous.baseline ||
    availableAt < rule.created ||
    (bar === previous.baseline && !rule.provisional) ||
    bar <= previous.lastBar
  )
    return { state: previous, triggered: false }
  const result = evaluateAlert(
    { ...rule, market, name: rule.title, condition: 'above', threshold: 0.5 },
    previous.memory,
    reading,
    Math.max(now, previous.memory.time + 1),
    now,
  )
  return {
    state: { ...previous, lastBar: result.triggered ? bar : previous.lastBar, memory: result.memory! },
    triggered: result.triggered,
  }
}
