
import { compile, type CompiledScript } from './compiler'
import { execute, type ScriptContext, type ScriptInputs, type ScriptResult } from './runtime'
import { ScriptError, type Diagnostic } from './syntax'
import type { Candle } from '../market'

export interface ScriptJob { id: string; source: string; inputs: ScriptInputs }
export interface ScriptRequest { jobs: ScriptJob[]; bars: Candle[]; context: ScriptContext }
export type ScriptOutcome = { id: string } & ({ result: ScriptResult } | { diagnostic: Diagnostic })

const programs = new Map<string, CompiledScript>()
self.onmessage = ({ data }: MessageEvent<ScriptRequest>) => {
  const { jobs, bars, context } = data
  const transfers: Transferable[] = []
  const results: ScriptOutcome[] = jobs.map(({ id, source, inputs }) => {
    try {
      let program = programs.get(source)
      if (!program) {
        program = compile(source)
        programs.set(source, program)
        if (programs.size > 32) programs.delete(programs.keys().next().value!)
      }
      const result = execute(program, bars, inputs, context)
      for (const plot of result.plots) {
        transfers.push(plot.values.buffer)
        if (plot.lower) transfers.push(plot.lower.buffer)
      }
      for (const alert of result.alerts) transfers.push(alert.matches.buffer)
      if (result.intents) transfers.push(result.intents.buffer)
      return { id, result }
    } catch (error) {
      return { id, diagnostic: error instanceof ScriptError ? error.diagnostic : {
        offset: 0, line: 1, column: 1, message: error instanceof Error ? error.message : 'Script execution failed.',
      } }
    }
  })
  self.postMessage(results, { transfer: transfers })
}
