import { describe, expect, it } from 'vitest'
import {
  calendars,
  calendarFor,
  earlyClose,
  easterSunday,
  holidayCoverage,
  instrumentStatus,
  isTrading,
  localToEpoch,
  marketStatusAt,
  sameTradingDay,
  sessionAnchor,
  usEquityHolidays,
  zonedParts,
} from '../../src/lib/sessions'
import { marketKey } from '../../src/lib/exchanges/identity'
import type { Instrument } from '../../src/lib/exchanges/types'

const instrument = (overrides: Partial<Instrument>): Instrument => ({
  key: marketKey('twelvedata', 'stock', 'AAPL:XNAS'),
  exchange: 'twelvedata',
  type: 'stock',
  symbol: 'AAPL:XNAS',
  base: 'AAPL',
  quote: 'USD',
  display: 'AAPL',
  pricePrecision: 2,
  sizePrecision: 0,
  tickSize: 0.01,
  stepSize: 1,
  contractSize: 1,
  timeframes: ['1m', '1h', '1d'],
  ...overrides,
})

describe('time zones and sessions', () => {
  it('resolves exchange-local wall time through Intl', () => {
    const utc = zonedParts(Date.UTC(2026, 10, 25, 14, 30), 'America/New_York')
    expect(utc.date).toBe('2026-11-25')
    expect(utc.hour).toBe(9)
    expect(utc.minute).toBe(30)
    expect(utc.weekday).toBe(3)
  })

  it('round-trips local wall time to epoch across DST boundaries', () => {
    // Winter: 09:30 EST is 14:30 UTC.
    expect(localToEpoch(2026, 1, 15, 9, 30, 'America/New_York')).toBe(
      Date.UTC(2026, 0, 15, 14, 30),
    )
    // Summer: 09:30 EDT is 13:30 UTC.
    expect(localToEpoch(2026, 6, 15, 9, 30, 'America/New_York')).toBe(
      Date.UTC(2026, 5, 15, 13, 30),
    )
    // Europe/Berlin winter vs summer.
    expect(localToEpoch(2026, 1, 15, 9, 0, 'Europe/Berlin')).toBe(
      Date.UTC(2026, 0, 15, 8, 0),
    )
    expect(localToEpoch(2026, 7, 15, 9, 0, 'Europe/Berlin')).toBe(
      Date.UTC(2026, 6, 15, 7, 0),
    )
  })

  it('reports US equity phases including pre/post market', () => {
    const calendar = calendars['us-equity']
    const open = marketStatusAt(calendar, Date.UTC(2026, 10, 25, 15, 0))
    expect(open.phase).toBe('open')
    const pre = marketStatusAt(calendar, Date.UTC(2026, 10, 25, 12, 0))
    expect(pre.phase).toBe('premarket')
    const post = marketStatusAt(calendar, Date.UTC(2026, 10, 25, 22, 0))
    expect(post.phase).toBe('afterhours')
    const closed = marketStatusAt(calendar, Date.UTC(2026, 10, 25, 2, 0))
    expect(closed.phase).toBe('closed')
  })

  it('treats weekends and documented holidays as closed', () => {
    const calendar = calendars['us-equity']
    // Saturday
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 28, 15, 0)).phase).toBe(
      'closed',
    )
    // Thanksgiving 2026 (fourth Thursday of November)
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 26, 15, 0)).phase).toBe(
      'closed',
    )
    // The day after Thanksgiving is an early close: 13:00 ET = 18:00 UTC.
    expect(earlyClose(calendar, zonedParts(Date.UTC(2026, 10, 27, 12, 0), calendar.timezone))).toBe(
      '13:00',
    )
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 27, 18, 30)).phase).toBe(
      'afterhours',
    )
  })

  it('handles intraday breaks (Tokyo lunch break)', () => {
    // 2026-11-25 is a Wednesday. 03:00 UTC is 12:00 JST.
    const calendar = calendars['jp-tse']
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 25, 3, 0)).phase).toBe(
      'break',
    )
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 25, 0, 30)).phase).toBe(
      'open',
    )
  })

  it('handles the Sunday-Thursday Saudi week', () => {
    const calendar = calendars['sa-saudi']
    // Sunday 2026-11-29 12:00 Riyadh (09:00 UTC) is a trading day.
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 29, 9, 0)).phase).toBe(
      'open',
    )
    // Friday is the weekend for Tadawul.
    expect(
      marketStatusAt(calendar, Date.UTC(2026, 10, 27, 9, 0)).phase,
    ).toBe('closed')
  })

  it('handles the forex interbank week', () => {
    const calendar = calendars.forex
    // Friday 21:00 UTC open, Friday 23:00 UTC closed, Sunday 21:00 closed.
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 27, 21, 0)).phase).toBe(
      'open',
    )
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 27, 23, 0)).phase).toBe(
      'closed',
    )
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 29, 21, 0)).phase).toBe(
      'closed',
    )
    expect(marketStatusAt(calendar, Date.UTC(2026, 10, 29, 23, 0)).phase).toBe(
      'open',
    )
  })

  it('flags missing holiday coverage instead of pretending it is complete', () => {
    const calendar = calendars['eu-euronext']
    expect(holidayCoverage(calendar, 2027)).toBe(false)
    const status = marketStatusAt(calendar, Date.UTC(2027, 10, 25, 12, 0))
    // Schedule hours are known, so the phase is resolved from the schedule…
    expect(status.phase).toBe('open')
    // …but the missing holiday table is surfaced explicitly.
    expect(status.holidayCoverage).toBe(false)
  })

  it('anchors sessions to the first open of the trading day', () => {
    const calendar = calendars['us-equity']
    const anchor = sessionAnchor(calendar, Date.UTC(2026, 10, 25, 16, 0))
    expect(anchor?.at).toBe(Date.UTC(2026, 10, 25, 9, 0)) // pre-market 04:00 ET
    // After a weekend the anchor is the previous Friday's session.
    const weekend = sessionAnchor(calendar, Date.UTC(2026, 10, 28, 15, 0))
    expect(weekend?.date).toBe('2026-11-27')
  })

  it('resolves a calendar per instrument identity', () => {
    expect(calendarFor(instrument({ mic: 'XNAS' })).id).toBe('us-equity')
    expect(calendarFor(instrument({ mic: 'XETR' })).id).toBe('de-xetra')
    expect(calendarFor(instrument({ mic: 'XGEX' })).id).toBe('de-gettex')
    expect(calendarFor(instrument({ type: 'forex', mic: undefined })).id).toBe(
      'forex',
    )
    expect(
      calendarFor(instrument({ type: 'spot', exchange: 'binance' })).id,
    ).toBe('crypto')
  })

  it('computes rule-based US holidays consistently', () => {
    expect(usEquityHolidays(2026).dates).toContain('2026-11-26') // Thanksgiving
    expect(usEquityHolidays(2026).dates).toContain('2026-04-03') // Good Friday
    expect(usEquityHolidays(2027).dates).toContain('2027-03-26') // Good Friday
    expect(easterSunday(2026)).toBe('2026-04-05')
    expect(easterSunday(2027)).toBe('2027-03-28')
  })

  it('groups instants into the same regular trading day', () => {
    const calendar = calendars['us-equity']
    expect(
      sameTradingDay(
        calendar,
        Date.UTC(2026, 10, 25, 15, 0),
        Date.UTC(2026, 10, 25, 20, 0),
      ),
    ).toBe(true)
    expect(
      sameTradingDay(
        calendar,
        Date.UTC(2026, 10, 25, 15, 0),
        Date.UTC(2026, 10, 26, 15, 0),
      ),
    ).toBe(false)
  })

  it('derives status through the instrument helper', () => {
    const status = instrumentStatus(
      instrument({ mic: 'XNAS' }),
      Date.UTC(2026, 10, 25, 15, 0),
    )
    expect(status.phase).toBe('open')
    expect(status.calendarId).toBe('us-equity')
  })

  it('keeps every calendar time zone valid for the platform', () => {
    for (const calendar of Object.values(calendars)) {
      expect(() => zonedParts(Date.now(), calendar.timezone)).not.toThrow()
      for (const window of [
        ...(calendar.sessions.premarket ?? []),
        ...(calendar.sessions.regular ?? []),
        ...(calendar.sessions.afterhours ?? []),
        ...(calendar.sessions.overnight ?? []),
      ]) {
        expect(window.start).toMatch(/^\d{2}:\d{2}$/)
        expect(window.end).toMatch(/^\d{2}:\d{2}$/)
      }
    }
  })

  it('crypto sessions are always open', () => {
    expect(isTrading(calendars.crypto, Date.UTC(2026, 10, 28, 3, 0))).toBe(true)
  })
})
