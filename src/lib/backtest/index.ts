/**
 * Public API of the deterministic strategy backtester.
 *
 * `runBacktest` is synchronous and provider-independent; the worker client wraps
 * it for the UI thread. Indicators, condition evaluation and metrics are
 * exported separately so the visual builder and tests can reuse the exact same
 * primitives the engine uses.
 */
export * from './types'
export { createAbortError, runBacktest } from './engine'
export type { BacktestControl } from './engine'
export * from './indicators'
export * from './strategy'
export * from './metrics'
export { BacktestClient, createBacktestClient, isBacktestSupported, isBacktestWorker } from './worker'
export type { BacktestClientOptions } from './worker'
