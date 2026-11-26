import { afterEach, expect, it, vi } from 'vitest'
import {
  alignAnalytics, analyticsHour, AnalyticsHistory, analyticsPoint, fundingChange8h, openInterestPoint,
} from '../../src/lib/analytics'

const hour = analyticsHour
const signal = () => new AbortController().signal
const timestamp = Math.floor(Date.now() / hour) * hour - hour
it('aligns only as-of observations and compares funding rates over matching durations', () => {
  expect(openInterestPoint(timestamp, '', { contracts: '12' })).toBeUndefined()
  expect(analyticsPoint(timestamp, '0')?.value).toBe(0)
  const points = [
    { timestamp: hour, value: .0001 },
    { timestamp: 2 * hour, value: .0001 },
    { timestamp: 10 * hour, value: .0008 },
  ]
  expect(fundingChange8h(points)).toBeCloseTo(0)
  expect(alignAnalytics([{ timestamp: 0 }, { timestamp: hour }, { timestamp: 2 * hour }], '1h',
    [{ timestamp: 2 * hour, value: .0001 }], 'funding', 2 * hour)).toEqual([{}, { value: .01 }, { value: .01 }])
  expect(alignAnalytics([{ timestamp: hour }], '1h', [{ timestamp: 2 * hour, value: 50 }], 'interest', 2 * hour - 1)).toEqual([{}])
})

it('shares and caches historical requests while aborting abandoned consumers', async () => {
  const history = new AnalyticsHistory()
  let finish: (rows: { timestamp: number; value: number }[]) => void = () => {}
  const load = vi.fn(() => new Promise<{ timestamp: number; value: number }[]>((resolve) => { finish = resolve }))
  const cancel = new AbortController()
  const canceled = history.get('one', load, cancel.signal)
  const pending = history.get('one', load, signal())
  cancel.abort()
  const rows = [{ timestamp: hour, value: 1 }]
  finish(rows)
  await expect(canceled).rejects.toThrow()
  expect(await pending).toEqual(rows)
  expect(await history.get('one', load, signal())).toEqual(rows)
  expect(load).toHaveBeenCalledTimes(1)
  history.close()
})
