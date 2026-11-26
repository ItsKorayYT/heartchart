import { streamingTa } from './ta-stream'
import type { CompiledScript } from './compiler'
import {
  execute,
  createRuntimeFrame,
  type RuntimeFrame,
  type ScriptBar,
  type ScriptContext,
  type ScriptInputs,
  type ScriptResult,
} from './runtime'

export function supportsStreamingTa(program: CompiledScript) {
  if (program.stateful?.length || program.effects.some((effect) => effect.name.startsWith('draw.')))
    return false
  let found = false
  for (const { operation } of program.instructions) {
    if (
      operation.op === 'request' ||
      (operation.op === 'market' && ['funding_rate', 'open_interest'].includes(operation.name))
    )
      return false
    if (operation.op === 'call' && operation.name.startsWith('ta.')) {
      if (!streamingTa.has(operation.name.slice(3))) return false
      found = true
    }
  }
  return found
}

export function executeStreaming(
  program: CompiledScript,
  bars: ScriptBar[],
  inputs: ScriptInputs,
  context: ScriptContext,
  previous?: RuntimeFrame,
  prefix = 0,
) {
  const confirmed = Math.min(bars.length, context.confirmedCount ?? bars.length)
  const identity = JSON.stringify([
    program.title,
    inputs,
    context.marketKey,
    context.symbol,
    context.exchange,
    context.market_type,
    context.timeframe,
    context.volumeAvailable,
    context.quote,
  ])
  const frame =
    previous?.identity === identity &&
    previous.program === program &&
    prefix >= previous.committed &&
    confirmed >= previous.committed
      ? previous
      : createRuntimeFrame()
  frame.identity = identity
  frame.program = program
  return { frame, result: execute(program, bars, inputs, context, { frame }) }
}

/**
 * A pointwise expression has finite dependencies. Calculate their total
 * backward reach so a tail run uses exactly the same input as a fresh run.
 * Technical-analysis kernels use their original batch calculations.
 */
export function lookbackFor(program: CompiledScript): number | undefined {
  if (program.stateful?.length || program.effects.some((effect) => effect.name.startsWith('draw.')))
    return undefined
  const depths: number[] = []
  for (const { operation } of program.instructions) {
    if (operation.op === 'request') return undefined
    let depth = 0
    if (operation.op === 'history') depth = operation.distance + depths[operation.base]
    if (operation.op === 'call') {
      if (operation.name.startsWith('ta.')) return undefined
      depth = Math.max(0, ...operation.args.map((id) => depths[id]))
    }
    depths.push(depth)
  }
  return Math.max(0, ...depths)
}

export function executeTail(
  program: CompiledScript,
  bars: ScriptBar[],
  inputs: ScriptInputs,
  context: ScriptContext,
  previous: ScriptResult,
  prefix: number,
  lookback: number,
) {
  const confirmed = Math.max(0, Math.min(bars.length, context.confirmedCount ?? bars.length))
  const changed =
    confirmed === previous.confirmedCount ? prefix : Math.min(prefix, confirmed, previous.confirmedCount)
  if (changed === 0) return execute(program, bars, inputs, context)
  if (changed === bars.length && changed === previous.length) return previous
  const start = Math.max(0, changed - lookback)
  const relative = changed - start
  const tail = execute(
    program,
    bars.slice(start),
    inputs,
    { ...context, confirmedCount: Math.max(0, confirmed - start) },
    { barOffset: start },
  )
  function line(old: Float64Array, next: Float64Array) {
    const output = new Float64Array(bars.length)
    output.set(old.subarray(0, changed))
    output.set(next.subarray(relative), changed)
    return output
  }
  function flags(old: Uint8Array, next: Uint8Array) {
    const output = new Uint8Array(bars.length)
    output.set(old.subarray(0, changed))
    output.set(next.subarray(relative), changed)
    return output
  }
  return {
    length: bars.length,
    confirmedCount: confirmed,
    plots: tail.plots.map((plot, i) => ({
      ...plot,
      values: line(previous.plots[i].values, plot.values),
      lower: plot.lower ? line(previous.plots[i].lower!, plot.lower) : undefined,
    })),
    alerts: tail.alerts.map((alert, i) => ({
      ...alert,
      matches: flags(previous.alerts[i].matches, alert.matches),
    })),
    intents: tail.intents ? flags(previous.intents!, tail.intents) : undefined,
  }
}
