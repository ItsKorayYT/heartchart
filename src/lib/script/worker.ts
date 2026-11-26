import { compile, type CompiledScript } from './compiler'
import { executeStreaming, executeTail, lookbackFor, supportsStreamingTa } from './incremental'
import {
  execute,
  type ScriptBar,
  type ScriptContext,
  type ScriptInputs,
  type ScriptResult,
  type RuntimeFrame,
} from './runtime'
import { limits, ScriptError, type Diagnostic } from './syntax'

export interface ScriptJob {
  id: string
  source: string
  inputs: ScriptInputs
}
export interface ScriptRequest {
  jobs: ScriptJob[]
  bars: ScriptBar[]
  context: ScriptContext
  stream?: string
}
export interface WorkerRequest extends ScriptRequest {
  prefix: number
}
export type ScriptOutcome = { id: string } & ({ result: ScriptResult } | { diagnostic: Diagnostic })

const programs = new Map<string, { program: CompiledScript; lookback?: number; streaming: boolean }>()
let bars: ScriptBar[] = []
type SavedFrame = { key: string; result: ScriptResult; state?: RuntimeFrame }
let frames = new Map<string, SavedFrame>()
self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  const { jobs, context, prefix } = data
  if (prefix) {
    bars.length = prefix
    for (const row of data.bars) bars.push(row)
  } else bars = data.bars
  const { symbol, exchange, market_type, timeframe, volumeAvailable } = context
  const market = JSON.stringify([
    data.stream,
    symbol,
    exchange,
    market_type,
    timeframe,
    volumeAvailable,
    context.marketKey,
    context.quote,
  ])
  const next = new Map<string, SavedFrame>()
  const transfers: Transferable[] = []
  let samples = 0
  let retained = 0
  const results: ScriptOutcome[] = jobs.map(({ id, source, inputs }) => {
    try {
      const started = performance.now()
      let cached = programs.get(source)
      const cacheHit = !!cached
      if (!cached) {
        const program = compile(source)
        cached = { program, lookback: lookbackFor(program), streaming: supportsStreamingTa(program) }
        programs.set(source, cached)
        if (programs.size > 32) programs.delete(programs.keys().next().value!)
      }
      const { program, lookback, streaming } = cached
      const compilationMs = cacheHit ? 0 : performance.now() - started
      const outputSize =
        bars.length *
        (program.effects.length + program.effects.filter((effect) => effect.name === 'fill').length)
      if (samples + outputSize > limits.samples) throw Error('Script batch exceeded its output budget.')
      const footprint =
        outputSize +
        bars.length *
          program.instructions.reduce(
            (count, node) =>
              count +
              (node.series ? (typeof node.type === 'string' ? 1 : Object.keys(node.type).length) : 0),
            0,
          )
      const stateful =
        !context.debug &&
        !!data.stream &&
        streaming &&
        !context.evaluatedAt &&
        !context.funding &&
        !context.interest &&
        retained + footprint <= limits.samples
      const incremental =
        stateful ||
        (!context.debug &&
          data.stream &&
          lookback !== undefined &&
          !context.funding &&
          !context.interest &&
          !context.evaluatedAt)
      const key = incremental ? JSON.stringify([market, source, inputs]) : ''
      const previous = frames.get(id)
      const updated = stateful
        ? executeStreaming(
            program,
            bars,
            inputs,
            context,
            previous?.key === key ? previous.state : undefined,
            prefix,
          )
        : undefined
      const result =
        updated?.result ??
        (incremental && prefix && previous?.key === key
          ? executeTail(program, bars, inputs, context, previous.result, prefix, lookback!)
          : execute(program, bars, inputs, context))
      if (result.debug) result.debug.compilationMs = compilationMs
      if (stateful) retained += footprint
      samples += outputSize
      if (incremental) next.set(id, { key, result, state: updated?.frame })
      else {
        for (const plot of result.plots) {
          transfers.push(plot.values.buffer)
          if (plot.lower) transfers.push(plot.lower.buffer)
        }
        for (const alert of result.alerts) transfers.push(alert.matches.buffer)
        if (result.intents) transfers.push(result.intents.buffer)
      }
      return { id, result }
    } catch (error) {
      return {
        id,
        diagnostic:
          error instanceof ScriptError
            ? error.diagnostic
            : {
                offset: 0,
                line: 1,
                column: 1,
                message: error instanceof Error ? error.message : 'Script execution failed.',
              },
      }
    }
  })
  frames = next
  self.postMessage(results, { transfer: transfers })
}
