import { describe, expect, it } from 'vitest'
import {
  computeJournalAnalytics,
  fundingUnavailableTag,
  isProfitFactorUnbounded,
  journalFundingState,
  journalMonthMs,
  journalWeekMs,
  profitFactorDisplay,
  profitFactorNoLossCap,
  sessionBucketFor,
  weekdayNames,
} from '../../src/lib/journal/analytics'
import type { JournalTrade } from '../../src/lib/journal/types'

/** UTC timestamp helper: `utc(month, day, hour)` (month is 1-based). */
function utc(month: number, day: number, hour: number, minute = 0, second = 0) {
  return Date.UTC(2024, month - 1, day, hour, minute, second, 0)
}

function analyticsTrade(overrides: Partial<JournalTrade> & { id: string }): JournalTrade {
  return {
    source: 'manual',
    marketKey: 'binance:perp:BTCUSDT',
    instrumentDisplay: 'BTC/USDT',
    direction: 'long',
    entryTime: 0,
    exitTime: 0,
    entryPrice: 100,
    exitPrice: 100,
    qty: 1,
    notional: 100,
    leverage: 1,
    fees: 0,
    funding: 0,
    pnl: 0,
    pnlPct: 0,
    strategy: '',
    tags: [],
    notes: '',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

/**
 * Hand-computed fixture:
 *
 *   a: long  +10  fees 1  Jan 1 01:00 → 02:00  (Mon, Asia)     BTC/USDT breakout manual
 *   b: short  -4  fees 2  Jan 2 07:00 → 09:00  (Tue, London)   ETH/USDT mean reversion paper
 *   c: long   +6  fees 3  Jan 3 11:00 → 14:00  (Wed, New York) BTC/USDT breakout paper
 *   d: long    0  fees 0  Jan 4 22:00 → 22:00  (Thu, Off-hours) SOL/USDT unlabelled replay
 *   e: short  +4  fees 4  Feb 5 11:00 → 15:00  (Mon, New York) ETH/USDT breakout manual
 */
function journal(): JournalTrade[] {
  return [
    analyticsTrade({
      id: 'a',
      source: 'manual',
      instrumentDisplay: 'BTC/USDT',
      strategy: 'breakout',
      direction: 'long',
      pnl: 10,
      fees: 1,
      entryTime: utc(1, 1, 1),
      exitTime: utc(1, 1, 2),
      entryPrice: 100,
      exitPrice: 110,
    }),
    analyticsTrade({
      id: 'b',
      source: 'paper',
      marketKey: 'binance:perp:ETHUSDT',
      instrumentDisplay: 'ETH/USDT',
      strategy: 'mean reversion',
      direction: 'short',
      pnl: -4,
      fees: 2,
      entryTime: utc(1, 2, 7),
      exitTime: utc(1, 2, 9),
    }),
    analyticsTrade({
      id: 'c',
      source: 'paper',
      instrumentDisplay: 'BTC/USDT',
      strategy: 'breakout',
      direction: 'long',
      pnl: 6,
      fees: 3,
      entryTime: utc(1, 3, 11),
      exitTime: utc(1, 3, 14),
    }),
    analyticsTrade({
      id: 'd',
      source: 'replay',
      marketKey: 'bybit:perp:SOLUSDT',
      instrumentDisplay: 'SOL/USDT',
      strategy: '',
      direction: 'long',
      pnl: 0,
      fees: 0,
      entryTime: utc(1, 4, 22),
      exitTime: utc(1, 4, 22),
    }),
    analyticsTrade({
      id: 'e',
      source: 'manual',
      marketKey: 'binance:perp:ETHUSDT',
      instrumentDisplay: 'ETH/USDT',
      strategy: 'breakout',
      direction: 'short',
      pnl: 4,
      fees: 4,
      entryTime: utc(2, 5, 11),
      exitTime: utc(2, 5, 15),
    }),
  ]
}

function numbersIn(value: unknown): number[] {
  if (typeof value === 'number') return [value]
  if (Array.isArray(value)) return value.flatMap(numbersIn)
  if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn)
  return []
}

function expectAllFinite(value: unknown) {
  const numbers = numbersIn(value)
  expect(numbers.length).toBeGreaterThan(0)
  for (const number of numbers) expect(Number.isFinite(number)).toBe(true)
}

describe('journal analytics totals', () => {
  it('computes hand-checked totals', () => {
    const analytics = computeJournalAnalytics(journal())
    expect(analytics.totals.trades).toBe(5)
    expect(analytics.totals.wins).toBe(3)
    expect(analytics.totals.losses).toBe(1)
    expect(analytics.totals.winRate).toBe(60)
    expect(analytics.totals.netPnl).toBe(16)
    expect(analytics.totals.averagePnl).toBe(3.2)
    expect(analytics.totals.averageWin).toBe(20 / 3)
    expect(analytics.totals.averageLoss).toBe(-4)
    expect(analytics.totals.profitFactor).toBe(5)
    expect(analytics.totals.totalFees).toBe(10)
    expect(analytics.totals.averageHoldMs).toBe(7_200_000)
    expectAllFinite(analytics.totals)
  })

  it('handles profit factor edge cases with finite values', () => {
    expect(
      computeJournalAnalytics([
        analyticsTrade({ id: 'w1', pnl: 10 }),
        analyticsTrade({ id: 'w2', pnl: 5 }),
      ]).totals.profitFactor,
    ).toBe(profitFactorNoLossCap)
    expect(
      computeJournalAnalytics([analyticsTrade({ id: 'l1', pnl: -5 })]).totals.profitFactor,
    ).toBe(0)
    expect(
      computeJournalAnalytics([analyticsTrade({ id: 'be', pnl: 0 })]).totals.profitFactor,
    ).toBe(0)
  })

  it('marks an unbounded profit factor instead of presenting the 999 cap as a ratio', () => {
    const unbounded = computeJournalAnalytics([
      analyticsTrade({ id: 'w1', pnl: 10 }),
      analyticsTrade({ id: 'w2', pnl: 5 }),
    ]).totals
    // The numeric contract keeps the documented cap for older consumers…
    expect(unbounded.profitFactor).toBe(profitFactorNoLossCap)
    // …but the unbounded state is now explicit, and formatting never prints it.
    expect(unbounded.profitFactorUnbounded).toBe(true)
    expect(isProfitFactorUnbounded(unbounded)).toBe(true)
    const display = profitFactorDisplay(unbounded)
    expect(display.text).toBe('∞')
    expect(display.text).not.toBe('999.00')
    expect(display.title).toContain('unbounded')
    expect(display.unbounded).toBe(true)

    // A journal with real losses is a computed ratio and is not marked.
    const measured = computeJournalAnalytics([
      analyticsTrade({ id: 'w', pnl: 10 }),
      analyticsTrade({ id: 'l', pnl: -4 }),
    ]).totals
    expect(measured.profitFactor).toBe(2.5)
    expect(measured.profitFactorUnbounded).toBeUndefined()
    expect(isProfitFactorUnbounded(measured)).toBe(false)
    expect(profitFactorDisplay(measured).text).toBe('2.50')

    // No trades at all is zero, not unbounded.
    expect(profitFactorDisplay(computeJournalAnalytics([]).totals).text).toBe('0.00')
  })

  it('keeps average win/loss signs and break-even accounting straight', () => {
    const breakEven = computeJournalAnalytics([
      analyticsTrade({ id: 'w', pnl: 10 }),
      analyticsTrade({ id: 'l', pnl: -4 }),
      analyticsTrade({ id: 'be', pnl: 0 }),
    ]).totals
    expect(breakEven.trades).toBe(3)
    expect(breakEven.wins).toBe(1)
    expect(breakEven.losses).toBe(1)
    expect(breakEven.winRate).toBe((1 / 3) * 100)
    expect(breakEven.averageWin).toBe(10)
    expect(breakEven.averageLoss).toBe(-4)
  })
})

describe('journal analytics funding disclosure', () => {
  it('keeps unknown funding distinct from a genuinely zero funding cost', () => {
    const recorded = analyticsTrade({ id: 'funded', funding: -0.5 })
    const unknown = analyticsTrade({
      id: 'unfunded',
      funding: 0,
      tags: [fundingUnavailableTag],
    })

    const mixed = computeJournalAnalytics([recorded, unknown])
    expect(mixed.funding).toEqual({ total: -0.5, tracked: 1, untracked: 1 })
    expect(journalFundingState(mixed.funding)).toBe('partial')

    const none = computeJournalAnalytics([unknown])
    expect(none.funding).toEqual({ total: 0, tracked: 0, untracked: 1 })
    expect(journalFundingState(none.funding)).toBe('unavailable')

    const allRecorded = computeJournalAnalytics([recorded])
    expect(allRecorded.funding).toEqual({ total: -0.5, tracked: 1, untracked: 0 })
    expect(journalFundingState(allRecorded.funding)).toBe('recorded')

    // A recorded payment of exactly zero is a known zero, not an unknown state.
    const zeroButRecorded = computeJournalAnalytics([analyticsTrade({ id: 'zero', funding: 0 })])
    expect(zeroButRecorded.funding).toEqual({ total: 0, tracked: 1, untracked: 0 })
    expect(journalFundingState(zeroButRecorded.funding)).toBe('recorded')
  })

  it('never sums unknown funding into the recorded total', () => {
    const summary = computeJournalAnalytics([
      analyticsTrade({ id: 'a', funding: 0.25 }),
      analyticsTrade({ id: 'b', funding: 0.75 }),
      analyticsTrade({ id: 'c', funding: 0, tags: [fundingUnavailableTag] }),
    ]).funding
    expect(summary.total).toBe(1)
    expect(summary.tracked).toBe(2)
    expect(summary.untracked).toBe(1)
    expectAllFinite(summary)
  })
})

describe('journal analytics grouping', () => {
  const analytics = computeJournalAnalytics(journal())

  it('groups by instrument, sorted alphabetically', () => {
    expect(analytics.byInstrument).toEqual([
      { key: 'BTC/USDT', trades: 2, wins: 2, losses: 0, winRate: 100, netPnl: 16, averagePnl: 8 },
      { key: 'ETH/USDT', trades: 2, wins: 1, losses: 1, winRate: 50, netPnl: 0, averagePnl: 0 },
      { key: 'SOL/USDT', trades: 1, wins: 0, losses: 0, winRate: 0, netPnl: 0, averagePnl: 0 },
    ])
  })

  it('groups by strategy with an unlabelled bucket', () => {
    expect(analytics.byStrategy).toEqual([
      { key: 'breakout', trades: 3, wins: 3, losses: 0, winRate: 100, netPnl: 20, averagePnl: 20 / 3 },
      {
        key: 'mean reversion',
        trades: 1,
        wins: 0,
        losses: 1,
        winRate: 0,
        netPnl: -4,
        averagePnl: -4,
      },
      { key: 'Unlabelled', trades: 1, wins: 0, losses: 0, winRate: 0, netPnl: 0, averagePnl: 0 },
    ])
  })

  it('buckets exit time into the documented UTC sessions', () => {
    expect(analytics.bySession).toEqual([
      { key: 'Asia', trades: 1, wins: 1, losses: 0, winRate: 100, netPnl: 10, averagePnl: 10 },
      { key: 'London', trades: 1, wins: 0, losses: 1, winRate: 0, netPnl: -4, averagePnl: -4 },
      { key: 'New York', trades: 2, wins: 2, losses: 0, winRate: 100, netPnl: 10, averagePnl: 5 },
      { key: 'Off-hours', trades: 1, wins: 0, losses: 0, winRate: 0, netPnl: 0, averagePnl: 0 },
    ])
  })

  it('uses the documented UTC session boundaries', () => {
    const expected: [number, string][] = [
      [0, 'Asia'],
      [7, 'Asia'],
      [8, 'London'],
      [12, 'London'],
      [13, 'New York'],
      [20, 'New York'],
      [21, 'Off-hours'],
      [23, 'Off-hours'],
    ]
    for (const [hour, session] of expected)
      expect(sessionBucketFor(utc(1, 1, hour))).toBe(session)
  })

  it('buckets weekdays by readable UTC name', () => {
    expect(analytics.byWeekday).toEqual([
      { key: 'Monday', trades: 2, wins: 2, losses: 0, winRate: 100, netPnl: 14, averagePnl: 7 },
      { key: 'Tuesday', trades: 1, wins: 0, losses: 1, winRate: 0, netPnl: -4, averagePnl: -4 },
      { key: 'Wednesday', trades: 1, wins: 1, losses: 0, winRate: 100, netPnl: 6, averagePnl: 6 },
      { key: 'Thursday', trades: 1, wins: 0, losses: 0, winRate: 0, netPnl: 0, averagePnl: 0 },
    ])
    expect(weekdayNames[1]).toBe('Monday')
  })

  it('compares long and short buckets', () => {
    expect(analytics.longVsShort.long).toEqual({
      key: 'Long',
      trades: 3,
      wins: 2,
      losses: 0,
      winRate: (2 / 3) * 100,
      netPnl: 16,
      averagePnl: 16 / 3,
    })
    expect(analytics.longVsShort.short).toEqual({
      key: 'Short',
      trades: 2,
      wins: 1,
      losses: 1,
      winRate: 50,
      netPnl: 0,
      averagePnl: 0,
    })
  })

  it('breaks out sources in canonical order', () => {
    expect(analytics.sourceBreakdown).toEqual([
      { key: 'manual', trades: 2, wins: 2, losses: 0, winRate: 100, netPnl: 14, averagePnl: 7 },
      { key: 'paper', trades: 2, wins: 1, losses: 1, winRate: 50, netPnl: 2, averagePnl: 1 },
      { key: 'replay', trades: 1, wins: 0, losses: 0, winRate: 0, netPnl: 0, averagePnl: 0 },
    ])
  })
})

describe('journal analytics streaks', () => {
  it('tracks the longest and current win/loss runs chronologically', () => {
    const pnls = [10, 5, -3, -2, -1, 4, 6]
    const entries = pnls.map((pnl, index) =>
      analyticsTrade({
        id: 's' + index,
        pnl,
        entryTime: index * 1_000,
        exitTime: index * 1_000 + 500,
      }),
    )
    expect(computeJournalAnalytics(entries).streaks).toEqual({
      maxWins: 2,
      maxLosses: 3,
      current: 'win',
      currentLength: 2,
    })
  })

  it('skips break-even trades and reports the current run of the main fixture', () => {
    const analytics = computeJournalAnalytics(journal())
    // a (win), b (loss), c (win), d (break-even, skipped), e (win): skipping the
    // break-even trade leaves the c→e win run intact.
    expect(analytics.streaks).toEqual({
      maxWins: 2,
      maxLosses: 1,
      current: 'win',
      currentLength: 2,
    })
  })
})

describe('journal analytics equity, drawdown and months', () => {
  const analytics = computeJournalAnalytics(journal())

  it('cumulates PnL by exit time starting from zero', () => {
    expect(analytics.equity).toEqual([
      { time: utc(1, 1, 2), equity: 10 },
      { time: utc(1, 2, 9), equity: 6 },
      { time: utc(1, 3, 14), equity: 12 },
      { time: utc(1, 4, 22), equity: 12 },
      { time: utc(2, 5, 15), equity: 16 },
    ])
  })

  it('measures drawdown against the running peak', () => {
    expect(analytics.drawdown).toEqual([
      { time: utc(1, 1, 2), pct: 0 },
      { time: utc(1, 2, 9), pct: 40 },
      { time: utc(1, 3, 14), pct: 0 },
      { time: utc(1, 4, 22), pct: 0 },
      { time: utc(2, 5, 15), pct: 0 },
    ])
    const losing = computeJournalAnalytics([
      analyticsTrade({ id: 'loss', pnl: -25, entryTime: 0, exitTime: 1 }),
    ])
    // A peak at/below zero cannot produce a meaningful percentage.
    expect(losing.drawdown).toEqual([{ time: 1, pct: 0 }])
    expect(losing.equity).toEqual([{ time: 1, equity: -25 }])
  })

  it('buckets months as YYYY-MM with trades, net PnL and win rate', () => {
    expect(analytics.monthly).toEqual([
      { month: '2024-01', trades: 4, netPnl: 12, winRate: 50 },
      { month: '2024-02', trades: 1, netPnl: 4, winRate: 100 },
    ])
  })
})

describe('journal analytics frequency', () => {
  it('extrapolates from the observed span with a one-day guard', () => {
    const frequency = computeJournalAnalytics(journal()).frequency
    // Span: Jan 1 01:00 → Feb 5 15:00 = 35 days 14 hours.
    expect(frequency.averageHoldMs).toBe(7_200_000)
    expect(frequency.perWeek).toBeCloseTo(0.9836065573770492, 12)
    expect(frequency.perMonth).toBeCloseTo(4.215456674473068, 12)
    expect(journalWeekMs).toBe(7 * 86_400_000)
    expect(journalMonthMs).toBe(30 * 86_400_000)
  })

  it('never divides by zero for a single instantaneous trade', () => {
    const single = analyticsTrade({
      id: 'only',
      pnl: 5,
      entryTime: utc(1, 1, 0),
      exitTime: utc(1, 1, 0),
    })
    const frequency = computeJournalAnalytics([single]).frequency
    expect(frequency).toEqual({ perWeek: 7, perMonth: 30, averageHoldMs: 0 })
  })
})

describe('journal analytics finite guarantees', () => {
  it('produces zeros, empty buckets and a finite snapshot for an empty journal', () => {
    const analytics = computeJournalAnalytics([])
    expect(analytics.totals).toEqual({
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      netPnl: 0,
      averagePnl: 0,
      averageWin: 0,
      averageLoss: 0,
      profitFactor: 0,
      totalFees: 0,
      averageHoldMs: 0,
    })
    expect(analytics.byInstrument).toEqual([])
    expect(analytics.byStrategy).toEqual([])
    expect(analytics.bySession).toEqual([])
    expect(analytics.byWeekday).toEqual([])
    expect(analytics.sourceBreakdown).toEqual([])
    expect(analytics.equity).toEqual([])
    expect(analytics.drawdown).toEqual([])
    expect(analytics.monthly).toEqual([])
    expect(analytics.streaks).toEqual({
      maxWins: 0,
      maxLosses: 0,
      current: 'none',
      currentLength: 0,
    })
    expect(analytics.frequency).toEqual({ perWeek: 0, perMonth: 0, averageHoldMs: 0 })
    const emptyGroup = (key: string) => ({
      key,
      trades: 0,
      wins: 0,
      losses: 0,
      winRate: 0,
      netPnl: 0,
      averagePnl: 0,
    })
    expect(analytics.longVsShort).toEqual({ long: emptyGroup('Long'), short: emptyGroup('Short') })
    expectAllFinite(analytics)
    // Only the fixed two-direction buckets exist; no groups are invented.
    expect(analytics.longVsShort.long.trades).toBe(0)
  })

  it('keeps every number finite for a single-trade journal', () => {
    const single = analyticsTrade({
      id: 'only',
      pnl: 5,
      fees: 0.1,
      entryTime: utc(1, 1, 0),
      exitTime: utc(1, 1, 0),
      instrumentDisplay: 'ETH/USDT',
      strategy: 'breakout',
    })
    const analytics = computeJournalAnalytics([single])
    expect(analytics.totals.profitFactor).toBe(profitFactorNoLossCap)
    expect(analytics.equity).toEqual([{ time: utc(1, 1, 0), equity: 5 }])
    expect(analytics.drawdown).toEqual([{ time: utc(1, 1, 0), pct: 0 }])
    expect(analytics.byWeekday.map((group) => group.key)).toEqual(['Monday'])
    expect(analytics.monthly).toEqual([
      { month: '2024-01', trades: 1, netPnl: 5, winRate: 100 },
    ])
    expectAllFinite(analytics)
  })

  it('normalises hostile inputs instead of leaking NaN or Infinity', () => {
    const corrupt = analyticsTrade({
      id: 'corrupt',
      pnl: Number.NaN,
      fees: Number.POSITIVE_INFINITY,
      entryTime: Number.NaN,
      exitTime: Number.NaN,
    })
    const analytics = computeJournalAnalytics([corrupt])
    expectAllFinite(analytics)
    expect(analytics.totals.netPnl).toBe(0)
    expect(analytics.totals.totalFees).toBe(0)
    expect(analytics.equity).toEqual([{ time: 0, equity: 0 }])
  })
})
