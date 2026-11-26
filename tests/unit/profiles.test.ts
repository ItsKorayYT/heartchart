import { describe, expect, it } from 'vitest'
import type { Candle } from '../../src/lib/market'
import type { Trade } from '../../src/lib/exchanges/types'
import {
  anchoredProfile,
  defaultProfileSuite,
  developingLevels,
  groupSessions,
  parseProfileSuite,
  tradeProfile,
  valueArea,
} from '../../src/lib/charting/profiles'

const HOUR = 3_600_000
const bar = (timestamp: number, low: number, high: number, volume = 10): Candle => ({
  timestamp,
  open: low,
  high,
  low,
  close: high,
  volume,
  trades: 2,
})
const trade = (id: string, time: number, price: number, size: number, side: 'buy' | 'sell' | 'unknown' = 'buy'): Trade =>
  ({ id, time, price, size, side } as Trade)

describe('session volume profiles', () => {
  it('groups daily UTC sessions and calculates POC/VA per session', () => {
    const start = Date.UTC(2026, 0, 1)
    const rows = [
      bar(start + HOUR, 100, 102, 10),
      bar(start + 2 * HOUR, 101, 103, 20),
      bar(start + 24 * HOUR, 110, 112, 10),
    ]
    const groups = groupSessions(rows, { zone: 'UTC', period: 'day', startMinutes: 0, bins: 10, area: 70 }, HOUR)
    expect(groups).toHaveLength(2)
    expect(groups[0].start).toBe(start + HOUR)
    expect(groups[0].profile?.poc).toBeGreaterThanOrEqual(101)
    expect(groups[1].profile?.poc).toBeGreaterThanOrEqual(110)
  })

  it('honours exchange-local session boundaries and weekly/monthly periods', () => {
    // 09:30 America/New_York = 14:30 UTC in January.
    const day = Date.UTC(2026, 0, 5, 14, 30)
    const rows = [
      bar(day, 100, 101),
      bar(day + 6 * HOUR, 101, 102),
      bar(day + 24 * HOUR, 102, 103),
      bar(day + 7 * 24 * HOUR, 104, 105),
    ]
    const intraday = groupSessions(
      rows.slice(0, 3),
      { zone: 'America/New_York', period: 'day', startMinutes: 570, bins: 8, area: 70 },
      HOUR,
    )
    expect(intraday.length).toBe(2)
    const weekly = groupSessions(
      rows,
      { zone: 'UTC', period: 'week', startMinutes: 0, bins: 8, area: 70 },
      HOUR,
    )
    expect(weekly.length).toBe(2)
    const monthly = groupSessions([rows[0], bar(Date.UTC(2026, 1, 2), 120, 121)], {
      zone: 'UTC', period: 'month', startMinutes: 0, bins: 8, area: 70,
    }, HOUR)
    expect(monthly.length).toBe(2)
  })

  it('never retroactively applies a completed session profile to developing levels', () => {
    const start = Date.UTC(2026, 0, 1)
    const rows = [
      bar(start, 100, 100, 1),
      bar(start + HOUR, 100, 110, 1),
      bar(start + 2 * HOUR, 100, 150, 1),
    ]
    const levels = developingLevels(rows, 10, 70)
    expect(levels).toHaveLength(3)
    expect(levels[0].levels.poc).toBeLessThan(110)
    const final = levels.at(-1)!.levels
    expect(final.poc).toBeGreaterThanOrEqual(100)
    expect(final.vah).toBeGreaterThanOrEqual(final.poc)
    // Every prefix POC uses only that prefix's high.
    const prefix = groupSessions(rows.slice(0, 2), {
      zone: 'UTC', period: 'day', startMinutes: 0, bins: 10, area: 70,
    }, HOUR)[0].profile!
    expect(levels[1].levels.poc).toBeCloseTo(prefix.poc)
  })

  it('anchored profiles stop at the anchor and honour a replay cutoff', () => {
    const start = Date.UTC(2026, 0, 1)
    const rows = [
      bar(start, 100, 101, 1),
      bar(start + HOUR, 101, 102, 1),
      bar(start + 2 * HOUR, 102, 103, 1),
      bar(start + 3 * HOUR, 103, 104, 1),
    ]
    const anchored = anchoredProfile(rows, start + HOUR, 10, 70)
    expect(anchored).toBeDefined()
    expect(anchored!.total).toBeCloseTo(3)
    const replayed = anchoredProfile(rows, start + HOUR, 10, 70, start + 2 * HOUR)
    expect(replayed!.total).toBeCloseTo(2)
  })
})

describe('trade-level profiles', () => {
  it('bins actual trades and distinguishes buy, sell and unknown aggressors', () => {
    const result = tradeProfile(
      [
        trade('1', 1000, 100, 2, 'buy'),
        trade('2', 2000, 100.5, 1, 'sell'),
        trade('3', 3000, 105, 4, 'unknown'),
      ],
      3,
      70,
    )!
    expect(result.method).toBe('trades')
    expect(result.total).toBe(7)
    expect(result.bins.reduce((sum, bin) => sum + bin.volume, 0)).toBe(7)
    expect(result.bins.some((bin) => bin.unknown === 4)).toBe(true)
    expect(result.bins[0].delta).toBe(1)
    expect(result.coverage).toMatchObject({ count: 3, from: 1000, to: 3000, sides: true })
  })

  it('does not fabricate trades when none are available', () => {
    expect(tradeProfile([], 40, 70)).toBeUndefined()
  })

  it('selects a contiguous value area around the point of control', () => {
    const area = valueArea([{ volume: 1 }, { volume: 10 }, { volume: 2 }, { volume: 1 }], 80)
    expect(area.point).toBe(1)
    expect(area.from).toBe(1)
    expect(area.to).toBe(2)
  })
})

describe('profile persistence', () => {
  it('sanitizes session and anchored profile settings', () => {
    const parsed = parseProfileSuite({
      session: { enabled: true, period: 'month', startMinutes: 9999, bins: 999, area: 500, zone: '' },
      anchored: [
        { id: 'a', anchor: 1000, bins: 10, area: 70 },
        { id: 'a', anchor: 2000 },
        { id: 'b', anchor: -1 },
      ],
      method: 'trades',
      tradeBins: 400,
    })
    expect(parsed.session.enabled).toBe(true)
    expect(parsed.session.period).toBe('month')
    expect(parsed.session.startMinutes).toBe(defaultProfileSuite.session.startMinutes)
    expect(parsed.session.zone).toBe('UTC')
    expect(parsed.anchored).toHaveLength(1)
    expect(parsed.method).toBe('trades')
    expect(parsed.tradeBins).toBe(40)
  })
})
