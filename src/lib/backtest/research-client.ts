import { planSearch, type SearchSpec, type Trial, type WalkSpec } from './optimizer'
import type { ResearchRequest, ResearchResponse } from './research-worker'
import type { BacktestOptions } from './types'

export interface ResearchProgress {
  completed: number
  total: number
  estimateMs?: number
}
type Complete = Exclude<ResearchResponse, { kind: 'progress' } | { kind: 'error' }>

export class ResearchClient {
  private workers = new Set<Worker>()
  private pending = new Set<(reason: unknown) => void>()
  private generation = 0

  constructor(
    private readonly makeWorker = () =>
      new Worker(new URL('./research-worker.ts', import.meta.url), { type: 'module' }),
  ) {}

  private start(options: BacktestOptions) {
    const worker = this.makeWorker()
    this.workers.add(worker)
    worker.postMessage({ kind: 'initialize', options } satisfies ResearchRequest)
    return worker
  }

  private run(
    worker: Worker,
    request: ResearchRequest,
    onProgress: (msg: Extract<ResearchResponse, { kind: 'progress' }>) => void,
  ) {
    return new Promise<Complete>((resolve, reject) => {
      const timer = setTimeout(
        () => stop(new Error('Research worker exceeded its time budget.')),
        300_000,
      )
      const release = () => {
        clearTimeout(timer)
        this.pending.delete(stop)
      }
      const stop = (reason: unknown) => {
        release()
        reject(reason)
      }
      this.pending.add(stop)
      worker.onmessage = ({ data }: MessageEvent<ResearchResponse>) => {
        if (data.kind === 'progress') {
          onProgress(data)
          return
        }
        release()
        if (data.kind === 'error') reject(new Error(data.message))
        else resolve(data)
      }
      worker.onerror = () => stop(new Error('Research worker failed.'))
      try {
        worker.postMessage(request)
      } catch (error) {
        stop(error)
      }
    })
  }

  async optimize(
    options: BacktestOptions,
    search: SearchSpec,
    concurrency: number,
    update: (state: ResearchProgress) => void,
  ) {
    this.cancel()
    const generation = this.generation
    const candidates = planSearch(options, search),
      total = candidates.length
    const hardware = typeof navigator === 'undefined' ? 4 : navigator.hardwareConcurrency || 2
    const count = Math.min(total, hardware, Math.max(1, Math.min(4, Math.floor(concurrency) || 1)))
    let completed = 0,
      estimateMs: number | undefined
    const progress = () => update({ completed: ++completed, total, estimateMs })
    try {
      const first = this.start(options)
      update({ completed: 0, total })
      const pilot = await this.run(
        first,
        { kind: 'batch', candidates: [candidates[0]], identify: true },
        progress,
      )
      if (pilot.kind !== 'batch' || !pilot.identity) throw Error('Unexpected optimization response.')
      if (generation !== this.generation) throw new DOMException('Cancelled', 'AbortError')
      estimateMs = pilot.trials[0].elapsedMs * Math.ceil((total - 1) / count)
      update({ completed, total, estimateMs })
      const pools = Array.from({ length: count }, () => [] as typeof candidates)
      candidates.slice(1).forEach((candidate, index) => pools[index % count].push(candidate))
      const replies = await Promise.all(
        pools.map(async (chunk, i): Promise<Trial[]> => {
          if (!chunk.length) return []
          const reply = await this.run(
            i === 0 ? first : this.start(options),
            { kind: 'batch', candidates: chunk, identify: false },
            progress,
          )
          if (reply.kind !== 'batch') throw Error('Unexpected optimization response.')
          return reply.trials
        }),
      )
      return {
        trials: [...pilot.trials, ...replies.flat()].sort((a, b) => a.id - b.id),
        identity: pilot.identity,
      }
    } finally {
      if (generation === this.generation) this.cancel()
    }
  }

  async walk(
    options: BacktestOptions,
    search: SearchSpec,
    schedule: WalkSpec,
    update: (state: ResearchProgress) => void,
  ) {
    this.cancel()
    const generation = this.generation
    try {
      const worker = this.start(options),
        started = performance.now()
      const result = await this.run(
        worker,
        { kind: 'walk', search, schedule },
        ({ steps, total = 0 }) => {
          update({
            completed: steps,
            total,
            estimateMs: steps ? ((performance.now() - started) / steps) * (total - steps) : undefined,
          })
        },
      )
      if (result.kind !== 'walk') throw Error('Unexpected walk-forward response.')
      return result
    } finally {
      if (generation === this.generation) this.cancel()
    }
  }

  cancel() {
    this.generation++
    for (const stop of this.pending) stop(new DOMException('Research cancelled.', 'AbortError'))
    for (const worker of this.workers) worker.terminate()
    this.workers.clear()
  }
}
