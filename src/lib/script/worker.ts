import { compile, type CompiledScript } from './compiler'
import { executeTail, lookbackFor } from './incremental'
import {
  execute,
  type ScriptBar,
  type ScriptContext,
  type ScriptInputs,
  type ScriptResult,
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

const programs = new Map<string, { program: CompiledScript; lookback?: number }>()
let bars: ScriptBar[] = []
let frames = new Map<string, { key: string; result: ScriptResult }>()
self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  const { jobs, context, prefix } = data
  bars = prefix ? bars.slice(0, prefix).concat(data.bars) : data.bars
  const { symbol, exchange, market_type, timeframe, volumeAvailable } = context
  const market = JSON.stringify([data.stream, symbol, exchange, market_type, timeframe, volumeAvailable])
  const next = new Map<string, { key: string; result: ScriptResult }>()
  const transfers: Transferable[] = []
  let samples = 0
  const results: ScriptOutcome[] = jobs.map(({ id, source, inputs }) => {
    try {
      let cached = programs.get(source)
      if (!cached) {
        const program = compile(source)
        cached = { program, lookback: lookbackFor(program) }
        programs.set(source, cached)
        if (programs.size > 32) programs.delete(programs.keys().next().value!)
      }
      const { program, lookback } = cached
      const outputSize =
        bars.length *
        (program.effects.length + program.effects.filter((effect) => effect.name === 'fill').length)
      if (samples + outputSize > limits.samples) throw Error('Script batch exceeded its output budget.')
      const incremental =
        data.stream &&
        lookback !== undefined &&
        !context.funding &&
        !context.interest &&
        !context.evaluatedAt
      const key = incremental ? JSON.stringify([market, source, inputs]) : ''
      const previous = frames.get(id)
      const result =
        incremental && prefix && previous?.key === key
          ? executeTail(program, bars, inputs, context, previous.result, prefix, lookback!)
          : execute(program, bars, inputs, context)
      samples += outputSize
      if (incremental) next.set(id, { key, result })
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
