import { expect, it } from 'vitest'
import { alertValue, evaluateAlert, isPriceAlert, type AlertMemory, type PriceAlert } from '../../src/lib/alerts'

const rule: PriceAlert = {
  id: 'test', market: 'hyperliquid:perp:BTC', condition: 'cross-above',
  threshold: 10, name: '', message: '', recurring: true, cooldown: 2,
  enabled: true, created: 1000,
}

it('uses threshold crossings, rejects duplicates and honors the cooldown', () => {
  let previous: AlertMemory | undefined
  function read(value: number, time: number) {
    const result = evaluateAlert(rule, previous, value, time, time)
    previous = result.memory
    return result.triggered
  }
  expect(read(11, 900)).toBe(false)
  expect(read(11, 1100)).toBe(false)
  expect(read(10, 1200)).toBe(false)
  expect(read(11, 1300)).toBe(true)
  expect(read(11, 1400)).toBe(false)
  expect(read(9, 1350)).toBe(false)
  expect(read(9, 1500)).toBe(false)
  expect(read(11, 1600)).toBe(false)
  expect(read(12, 3400)).toBe(false)
  expect(read(9, 3500)).toBe(false)
  expect(read(11, 3600)).toBe(true)
})

it('triggers first qualifying level, handles expiration, and prevents a one-time refire', () => {
  const once = { ...rule, recurring: false, condition: 'below' as const, expires: 4000 }
  const hit = evaluateAlert(once, undefined, 9, 1200, 1200)
  expect(hit.triggered).toBe(true)
  const reset = evaluateAlert(once, hit.memory, 11, 2000, 2000)
  expect(evaluateAlert(once, reset.memory, 9, 2100, 2100).triggered).toBe(false)
  expect(evaluateAlert(once, undefined, 9, 4000, 4000).triggered).toBe(false)
})

it('converts rates to percentages and keeps missing values separate from zero', () => {
  expect(alertValue('funding', { fundingRate: -0.00015, updatedAt: 0 })).toBeCloseTo(-0.015)
  expect(alertValue('interest', { openInterest: 0, updatedAt: 0 })).toBe(0)
  expect(alertValue('interest', { updatedAt: 0 })).toBeUndefined()
  expect(alertValue('change', { price: 90, prevDayPrice: 100, updatedAt: 0 })).toBeCloseTo(10)
  expect(isPriceAlert({ ...rule, market: 'BTC' })).toBe(false)
})
