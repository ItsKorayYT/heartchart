/**
 * Replay-session reset helpers.
 *
 * Kept free of Svelte runes so the behaviour can be unit-tested without a
 * component runtime, and so the desk has exactly one implementation of "start a
 * practice session from a clean slate".
 */
import type { PaperEngine } from './engine'
import type { ReplaySessionRef } from './types'

/**
 * Returns a practice engine to a pristine replay ledger.
 *
 * Clears every trace of a previous session: fills, orders, funding, equity
 * samples, realised totals and — crucially — the cached last/mark prices and the
 * simulation clock. A restarted replay therefore cannot fill an order at a price
 * (or on a bar) that belongs to a later point in history. Configuration,
 * starting balance and instrument metadata are preserved because they describe
 * the account, not the session.
 */
export function resetPracticeEngine(
  engine: PaperEngine,
  startingBalance?: number,
  clearMarketData = true,
) {
  engine.reset(startingBalance)
  if (!clearMarketData) return engine
  engine.state.lastPrices = {}
  engine.state.markPrices = {}
  engine.state.clock = 0
  return engine
}

/** Builds the identity of a brand-new practice session anchored at `through`. */
export function newReplayRef(input: {
  sessionId: string
  marketKey: string
  interval: string
  through: number
}): ReplaySessionRef {
  return {
    sessionId: input.sessionId,
    marketKey: input.marketKey,
    interval: input.interval,
    startedAt: input.through,
    cursor: input.through,
  }
}
