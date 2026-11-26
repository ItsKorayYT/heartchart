/**
 * Trading journal contracts.
 *
 * Journal entries are the durable record of *completed* simulated trades. They
 * are independent of any market-data provider: each entry carries the display
 * metadata it was created with, so a removed provider cannot rewrite history.
 */
import type { MarketKey } from '../exchanges/types'
import type { PositionSide } from '../trading/types'

/** Where a journal entry came from. Never conflate these in the UI. */
export type JournalSource = 'manual' | 'paper' | 'replay'

export interface JournalTrade {
  id: string
  source: JournalSource
  /** Paper account the trade was simulated in. */
  accountId?: string
  accountName?: string
  marketKey: MarketKey
  instrumentDisplay: string
  exchangeLabel?: string
  base?: string
  quote?: string
  direction: PositionSide
  /** Unix ms. */
  entryTime: number
  exitTime: number
  entryPrice: number
  exitPrice: number
  qty: number
  notional: number
  leverage: number
  fees: number
  funding: number
  /** Realised profit/loss in the account currency. */
  pnl: number
  pnlPct: number
  /** Free-form strategy label, e.g. `EMA crossover`. */
  strategy: string
  tags: string[]
  notes: string
  /** 1..5 star self-rating, absent when unrated. */
  rating?: number
  /** Key of a screenshot blob stored in the journal object store. */
  screenshotKey?: string
  createdAt: number
  updatedAt: number
  /** Provenance for imported records so manual edits stay auditable. */
  origin?: {
    kind: JournalSource
    fillIds?: string[]
    positionId?: string
    sessionId?: string
    /** Snapshot of the source values at import time. */
    importedAt: number
  }
}

/** Fields a user may edit on an existing entry. */
export interface JournalEdit {
  strategy?: string
  tags?: string[]
  notes?: string
  rating?: number
  screenshotKey?: string
  direction?: PositionSide
  entryTime?: number
  exitTime?: number
  entryPrice?: number
  exitPrice?: number
  qty?: number
  fees?: number
  pnl?: number
}

export interface JournalFilter {
  search?: string
  source?: JournalSource | 'all'
  marketKey?: string
  strategy?: string
  tag?: string
  direction?: PositionSide | 'all'
  outcome?: 'all' | 'win' | 'loss'
  minRating?: number
  from?: number
  to?: number
}

export interface GroupStats {
  key: string
  trades: number
  wins: number
  losses: number
  winRate: number
  netPnl: number
  averagePnl: number
}

export interface JournalStreaks {
  maxWins: number
  maxLosses: number
  current: 'win' | 'loss' | 'none'
  currentLength: number
}

export interface JournalTotals {
  trades: number
  wins: number
  losses: number
  winRate: number
  netPnl: number
  averagePnl: number
  averageWin: number
  averageLoss: number
  profitFactor: number
  totalFees: number
  averageHoldMs: number
}

export interface JournalAnalytics {
  totals: JournalTotals
  byInstrument: GroupStats[]
  byStrategy: GroupStats[]
  /** UTC session buckets: Asia, London, New York, Off-hours. */
  bySession: GroupStats[]
  /** 0 = Sunday .. 6 = Saturday. */
  byWeekday: GroupStats[]
  longVsShort: { long: GroupStats; short: GroupStats }
  sourceBreakdown: GroupStats[]
  streaks: JournalStreaks
  /** Cumulative realised PnL ordered by exit time. */
  equity: { time: number; equity: number }[]
  drawdown: { time: number; pct: number }[]
  monthly: { month: string; trades: number; netPnl: number; winRate: number }[]
  /** Trades per week/month and the average holding time. */
  frequency: { perWeek: number; perMonth: number; averageHoldMs: number }
}

/** Backup-compatible journal payload. */
export interface JournalBackup {
  format: 'heartchart-journal/1'
  entries: JournalTrade[]
  exportedAt: number
  /** Screenshots are keyed by `screenshotKey`; omitted when not requested. */
  screenshots?: Record<string, string>
}
