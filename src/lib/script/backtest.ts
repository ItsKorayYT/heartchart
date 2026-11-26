import type { StrategyConfig } from '../backtest/types'
import { compile, runtimeVersion, type CompiledScript } from './compiler'
import type { ScriptInputs } from './runtime'
import { object, validateSource } from './library'
import { validInput } from './builtins'

export interface ScriptBacktestSource {
  documentId: string
  version: string
  source: string
  inputs: ScriptInputs
}
export interface ScriptBacktestTrace extends ScriptBacktestSource {
  runtime: string
  startingCapital: number
  makerFeeBps: number
  takerFeeBps: number
  slippageBps: number
  currency: string
}

export function scriptConfig(
  script: ScriptBacktestSource,
  program = compile(script.source),
): StrategyConfig {
  const settings = program.strategy
  if (!settings) throw Error('A strategy declaration is required for a backtest.')
  return {
    id: script.documentId + '-' + script.version,
    name: program.title,
    notes: 'Heartchart Script ' + runtimeVersion,
    direction: 'long',
    entry: { logic: 'all', conditions: [] },
    exit: { logic: 'all', conditions: [] },
    stopLossPct: settings.stopLoss,
    takeProfitPct: settings.takeProfit,
    positionSizing: { mode: settings.sizeMode, value: settings.size },
    leverage: settings.leverage,
    reversal: settings.reversal,
    maxPositions: 1,
    warmup: 0,
    createdAt: 0,
    updatedAt: 0,
  }
}

export function usesShorts(program: CompiledScript) {
  return program.effects.some((effect) => {
    if (effect.name !== 'strategy.entry') return false
    const operation = program.instructions[effect.args[1]].operation
    return operation.op === 'literal' && operation.value === 'short'
  })
}

export function validTrace(value: unknown): value is ScriptBacktestTrace {
  if (
    !object(value) ||
    typeof value.documentId !== 'string' ||
    typeof value.version !== 'string' ||
    typeof value.runtime !== 'string' ||
    !object(value.inputs) ||
    typeof value.currency !== 'string' ||
    ![value.startingCapital, value.makerFeeBps, value.takerFeeBps, value.slippageBps].every(
      Number.isFinite,
    )
  )
    return false
  try {
    const program = validateSource(value.source)
    return (
      program.kind === 'strategy' &&
      Object.entries(value.inputs).every(([name, value]) => {
        const input = program.inputs.find((item) => item.id === name)
        return !!input && validInput(input, value)
      })
    )
  } catch {
    return false
  }
}
