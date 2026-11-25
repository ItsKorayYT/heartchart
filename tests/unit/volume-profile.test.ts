import { expect, it } from 'vitest'
import { calculateVolumeProfile, parseProfile } from '../../src/lib/volume-profile'

it('conserves independent reference volume and selects a contiguous value area', () => {
  const result = calculateVolumeProfile([
    { low: 0, high: 4, volume: 40 },
    { low: 1, high: 2, volume: 20 },
  ], 4, 70)!
  expect(result.bins.map((bin) => bin.volume)).toEqual([10, 30, 10, 10])
  expect(result.total).toBe(60)
  expect(result.poc).toBe(1.5)
  expect([result.val, result.vah]).toEqual([0, 3])
})

it('handles single-price bars, empty volume and sanitized stored ranges', () => {
  expect(calculateVolumeProfile([{ low: 5, high: 5, volume: 8 }], 24, 70)?.poc).toBe(5)
  expect(calculateVolumeProfile([{ low: 1, high: 2, volume: 0 }], 24, 70)).toBeUndefined()
  expect(parseProfile({ mode: 'fixed', range: [200, 100], bins: -1 }).range).toEqual([100, 200])
})
