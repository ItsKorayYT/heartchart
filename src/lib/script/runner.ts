import { limits } from './syntax'
import type { ScriptOutcome, ScriptRequest, WorkerRequest } from './worker'

/** One worker per pane. Successful runs retain its bounded compile cache. */
export class ScriptRunner {
  private worker?: Worker
  private cancel?: () => void
  private previous?: Pick<ScriptRequest, 'bars' | 'stream'>

  run(request: ScriptRequest, signal?: AbortSignal): Promise<ScriptOutcome[]> {
    this.cancel?.()
    if (signal?.aborted) return Promise.reject(signal.reason)
    let prefix = 0
    if (request.stream && this.previous?.stream === request.stream) {
      const old = this.previous.bars
      const common = Math.min(old.length, request.bars.length)
      while (prefix < common && old[prefix] === request.bars[prefix]) prefix++
    }
    return new Promise((resolve, reject) => {
      const worker = (this.worker ??= new Worker(new URL('./worker.ts', import.meta.url), {
        type: 'module',
      }))
      const stop = (reason: unknown) => {
        this.closeWorker()
        release()
        reject(reason)
      }
      const abort = () => stop(new DOMException('Script cancelled.', 'AbortError'))
      const timer = setTimeout(
        () => stop(new Error('Script worker exceeded its time limit.')),
        limits.milliseconds + 1500,
      )
      const release = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        this.cancel = undefined
      }
      this.cancel = abort
      signal?.addEventListener('abort', abort, { once: true })
      worker.onmessage = ({ data }: MessageEvent<ScriptOutcome[]>) => {
        release()
        this.previous = { bars: request.bars, stream: request.stream }
        resolve(data)
      }
      worker.onerror = () => stop(new Error('Script worker failed to start or complete.'))
      try {
        const message: WorkerRequest = {
          ...request,
          prefix,
          bars: prefix ? request.bars.slice(prefix) : request.bars,
        }
        worker.postMessage(message)
      } catch (error) {
        stop(error)
      }
    })
  }

  private closeWorker() {
    this.worker?.terminate()
    this.worker = undefined
    this.previous = undefined
  }

  close() {
    this.cancel?.()
    this.closeWorker()
  }
}
