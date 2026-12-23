import { expect, it } from 'vitest'
import { smoothBrush } from '../../src/lib/brush'

it('filters pixel jitter without moving the ends or editing saved samples', () => {
  const points = Array.from({ length: 81 }, (_, x) => ({ x, y: (x % 4) - 1.5 }))
  const original = structuredClone(points)
  const path = smoothBrush(points)
  expect(path[0]).toEqual(original[0])
  expect(path.at(-1)).toEqual(original.at(-1))
  expect(points).toEqual(original)
  expect(path.length).toBeGreaterThan(10)
  for (const point of path.slice(1, -1)) expect(Math.abs(point.y)).toBeLessThan(1)
})

it('keeps short strokes, wide turns and reversals without repeated curve points', () => {
  const a = { x: 50, y: 20 }, b = { x: 10, y: 20 }, c = { x: 10, y: 50 }
  expect(smoothBrush([a, b])).toEqual([a, b])
  expect(smoothBrush([b, { x: 16, y: 25 }, b])).toHaveLength(3)
  expect(smoothBrush([a, a, b, b, c, b, a, a])).toEqual([a, b, c, b, a])
})
