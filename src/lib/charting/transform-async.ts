import type { Candle } from '../market'
import type { ChartingSettings, TransformResult } from './types'
import { transformCandles } from './transforms'

type TransformSettings = Pick<
  ChartingSettings,
  'type' | 'heikinAshi' | 'renko' | 'rangeBars' | 'kagi' | 'pointFigure'
>

/**
 * Runs a large representation rebuild on a Web Worker. The chart falls back to
 * the synchronous calculation in environments without Worker support, so the
 * feature remains correct everywhere. The worker is cancelled when the caller's
 * request becomes obsolete.
 */
export function transformInWorker(
  rows: Candle[],
  settings: TransformSettings,
  signal?: AbortSignal,
): Promise<TransformResult> {
  if (typeof Worker === 'undefined' || signal?.aborted)
    return Promise.reject(signal?.aborted ? new DOMException('Aborted', 'AbortError') : new Error('Worker unavailable'))
  const worker = new Worker(new URL('./transform.worker.ts', import.meta.url), {
    type: 'module',
  })
  return new Promise<TransformResult>((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
      worker.terminate()
    }
    const abort = () => {
      cleanup()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', abort, { once: true })
    worker.onmessage = (event: MessageEvent<TransformResult>) => {
      cleanup()
      resolve(event.data)
    }
    worker.onerror = (event) => {
      cleanup()
      reject(new Error(event.message || 'Chart transform worker failed'))
    }
    worker.postMessage({ rows, settings })
  })
}

/** Synchronous fallback used by tests, live updates and unsupported runtimes. */
export function transformSync(rows: Candle[], settings: TransformSettings) {
  return transformCandles(rows, settings)
}
