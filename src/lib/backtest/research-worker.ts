import {
  createStudyCache,
  evaluateTrial,
  researchIdentity,
  runWalkForward,
  type Candidate,
  type SearchSpec,
  type Trial,
  type WalkResult,
  type WalkSpec,
} from './optimizer'
import type { BacktestOptions } from './types'

export type DataIdentity = Awaited<ReturnType<typeof researchIdentity>>
export type ResearchRequest =
  | { kind: 'initialize'; options: BacktestOptions }
  | { kind: 'batch'; candidates: Candidate[]; identify: boolean }
  | { kind: 'walk'; search: SearchSpec; schedule: WalkSpec }
export type ResearchResponse =
  | { kind: 'progress'; steps: number; total?: number }
  | { kind: 'batch'; trials: Trial[]; identity?: DataIdentity }
  | { kind: 'walk'; result: WalkResult; identity: DataIdentity }
  | { kind: 'error'; message: string }

let options: BacktestOptions | undefined
let cache = createStudyCache()
const send = (message: ResearchResponse) => self.postMessage(message)
self.onmessage = async ({ data }: MessageEvent<ResearchRequest>) => {
  try {
    if (data.kind === 'initialize') {
      options = data.options
      cache = createStudyCache()
      return
    }
    if (!options) throw Error('Research worker has no market data.')
    if (data.kind === 'batch') {
      const trials = data.candidates.map((candidate) => {
        const result = evaluateTrial(options!, candidate, cache)
        send({ kind: 'progress', steps: 1 })
        return result
      })
      const identity = data.identify ? await researchIdentity(options) : undefined
      send({ kind: 'batch', trials, identity })
    } else {
      const result = runWalkForward(options, data.search, data.schedule, (completed, total) =>
        send({ kind: 'progress', steps: completed, total }),
      )
      send({ kind: 'walk', result, identity: await researchIdentity(options) })
    }
  } catch (error) {
    send({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
