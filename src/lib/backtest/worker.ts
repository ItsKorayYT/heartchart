/// <reference lib="webworker" />
/**
 * Web Worker host for the deterministic backtester.
 *
 * The heavy loop stays off the UI thread: the worker receives a fully
 * serialisable `BacktestOptions`, runs `runBacktest` synchronously and streams
 * throttled progress back. Importing this module on the main thread is safe —
 * the scope guard below means no listeners are attached outside a worker.
 *
 * Cancellation note: `runBacktest` is synchronous, so an in-flight run cannot
 * process a queued `cancel` message on the same thread. The `cancel` message is
 * still honoured for a run that has not started yet, and the client's `cancel()`
 * rejects its own promise immediately; the engine's `AbortSignal` checks are
 * what make pre-aborted and `onProgress`-driven cancellation work.
 *
 * Only the transport is timing-dependent (progress throttling); the simulation
 * itself remains deterministic.
 */
import { createAbortError, runBacktest } from './engine'
import type {
  BacktestOptions,
  BacktestProgress,
  BacktestResult,
  BacktestWorkerMessage,
  BacktestWorkerRequest,
} from './types'

type WorkerScope = DedicatedWorkerGlobalScope

const workerScope: WorkerScope | undefined =
  typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope
    ? (self as unknown as WorkerScope)
    : undefined

/** True when this module is executing inside a Web Worker. */
export const isBacktestWorker = workerScope !== undefined

interface ActiveRun {
  requestId: string
  controller: AbortController
}

let activeRun: ActiveRun | undefined

function post(message: BacktestWorkerMessage) {
  workerScope?.postMessage(message)
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

function isAbortError(error: unknown) {
  return !!error && typeof error === 'object' && 'name' in error && (error as { name: string }).name === 'AbortError'
}

function percentOf(progress: BacktestProgress) {
  if (!(progress.total > 0)) return 0
  return Math.max(0, Math.min(100, (progress.completed / progress.total) * 100))
}

function handleRun(requestId: string, options: BacktestOptions) {
  // Only one run at a time; a newer request supersedes an older one.
  if (activeRun) activeRun.controller.abort()
  const controller = new AbortController()
  activeRun = { requestId, controller }

  // Throttle progress: at most every 200ms or every 2% of the phase, whichever
  // comes first. Wall-clock time is used for transport only.
  let lastPostedAt = 0
  let lastPercent = -1
  const onProgress = (progress: BacktestProgress) => {
    if (!workerScope) return
    const now = Date.now()
    const percent = percentOf(progress)
    if (now - lastPostedAt < 200 && percent - lastPercent < 2) return
    lastPostedAt = now
    lastPercent = percent
    post({ kind: 'progress', requestId, progress })
  }

  try {
    const result: BacktestResult = runBacktest(options, {
      signal: controller.signal,
      onProgress,
    })
    post({ kind: 'done', requestId, result })
  } catch (error) {
    if (isAbortError(error)) post({ kind: 'cancelled', requestId })
    else post({ kind: 'error', requestId, error: errorMessage(error) })
  } finally {
    if (activeRun?.requestId === requestId) activeRun = undefined
  }
}

function handleCancel(requestId: string) {
  if (activeRun?.requestId === requestId) activeRun.controller.abort()
}

function handleMessage(event: MessageEvent<BacktestWorkerRequest>) {
  const request = event.data
  if (!request || typeof request !== 'object') return
  if (request.kind === 'run') handleRun(request.requestId, request.options)
  else if (request.kind === 'cancel') handleCancel(request.requestId)
}

if (workerScope) workerScope.addEventListener('message', handleMessage as unknown as EventListener)

// ---------------------------------------------------------------------------
// Main-thread client
// ---------------------------------------------------------------------------

export interface BacktestClientOptions {
  /** Override worker construction (tests, custom bundlers, transferable pools). */
  createWorker?: () => Worker
}

const UNSUPPORTED =
  'Web Workers are not available in this environment; run the backtest on the main thread instead.'

interface PendingRun {
  requestId: string
  resolve: (result: BacktestResult) => void
  reject: (error: unknown) => void
  onProgress?: (progress: BacktestProgress) => void
}

/**
 * Owns one backtest worker and exposes a promise-based `run(options, onProgress)`
 * API plus `cancel()` and `terminate()`.
 */
export class BacktestClient {
  private readonly factory: (() => Worker) | undefined
  private worker: Worker | undefined
  private pendingRun: PendingRun | undefined
  private counter = 0

  constructor(options: BacktestClientOptions = {}) {
    this.factory = options.createWorker
  }

  private handleMessage = (event: MessageEvent<BacktestWorkerMessage>) => {
    const message = event.data
    const pending = this.pendingRun
    if (!pending || !message || message.requestId !== pending.requestId) return
    if (message.kind === 'progress') {
      pending.onProgress?.(message.progress)
      return
    }
    this.pendingRun = undefined
    if (message.kind === 'done') pending.resolve(message.result)
    else if (message.kind === 'cancelled') pending.reject(createAbortError())
    else pending.reject(new Error(message.error))
  }

  private handleWorkerError = (event: ErrorEvent) => {
    const pending = this.pendingRun
    if (!pending) return
    this.pendingRun = undefined
    pending.reject(new Error(event.message || 'Backtest worker failed.'))
  }

  private ensureWorker(): Worker | undefined {
    if (this.worker) return this.worker
    if (this.factory) this.worker = this.factory()
    else if (typeof Worker !== 'undefined')
      this.worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    if (!this.worker) return undefined
    this.worker.addEventListener('message', this.handleMessage as unknown as EventListener)
    this.worker.addEventListener('error', this.handleWorkerError as unknown as EventListener)
    return this.worker
  }

  /** Runs one backtest; a second call supersedes (cancels) the first. */
  run(
    options: BacktestOptions,
    onProgress?: (progress: BacktestProgress) => void,
  ): Promise<BacktestResult> {
    const worker = this.ensureWorker()
    if (!worker) return Promise.reject(new Error(UNSUPPORTED))
    if (this.pendingRun) this.cancel()
    this.counter += 1
    const requestId = `backtest-${this.counter}`
    return new Promise<BacktestResult>((resolve, reject) => {
      this.pendingRun = { requestId, resolve, reject, onProgress }
      const request: BacktestWorkerRequest = { kind: 'run', requestId, options }
      try {
        worker.postMessage(request)
      } catch (error) {
        this.pendingRun = undefined
        reject(error)
      }
    })
  }

  /** Cancels the in-flight run (rejects its promise with an AbortError). */
  cancel() {
    const pending = this.pendingRun
    if (!pending) return
    this.pendingRun = undefined
    const request: BacktestWorkerRequest = { kind: 'cancel', requestId: pending.requestId }
    this.worker?.postMessage(request)
    pending.reject(createAbortError())
  }

  /** Releases the worker; a later `run` creates a fresh one. */
  terminate() {
    const pending = this.pendingRun
    this.pendingRun = undefined
    if (pending) pending.reject(createAbortError())
    if (!this.worker) return
    this.worker.removeEventListener('message', this.handleMessage as unknown as EventListener)
    this.worker.removeEventListener('error', this.handleWorkerError as unknown as EventListener)
    this.worker.terminate()
    this.worker = undefined
  }
}

/** Convenience factory; equivalent to `new BacktestClient()`. */
export function createBacktestClient(options: BacktestClientOptions = {}) {
  return new BacktestClient(options)
}

/** True when a module Worker can be constructed in this environment. */
export function isBacktestSupported() {
  return typeof Worker !== 'undefined'
}
