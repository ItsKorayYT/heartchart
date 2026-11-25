import { it, expect } from 'vitest'
import { depthRows } from '../../src/lib/depth'
it('rounds ask groups upward and bid groups downward and sums base quantities', () => {
  const bids = [
    { price: 10.09, size: 1 },
    { price: 10.08, size: 4 },
    { price: 9.99, size: 3 },
  ]
  expect(depthRows(bids, false, 0.01, 10, 2)).toEqual([
    { price: 10, size: 5, total: 5 },
    { price: 9.9, size: 3, total: 8 },
  ])
  expect(depthRows([...bids].reverse(), true, 0.01, 10, 1)).toEqual([
    { price: 10, size: 3, total: 3 },
  ])
  expect(bids[0].size).toBe(1)
})
