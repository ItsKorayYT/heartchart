import { expect, test } from 'vitest'
import { TouchCursor } from '../../src/lib/touch-crosshair'

const bounds = { width: 400, height: 700 }

test('a remote touch never moves the cursor and repeated relative strokes add exactly', () => {
  const cursor = new TouchCursor(100, 150)
  for (let i = 0; i < 4; i++) {
    cursor.down(300, 600)
    expect(cursor).toMatchObject({ x: 100 + i * 20, y: 150 - i * 30 })
    cursor.move(320, 570, bounds)
    expect(cursor.release(100)).toBe(false)
  }
  expect(cursor).toMatchObject({ x: 180, y: 30 })
})

test('fractional movement accumulates across tap slop without rounding', () => {
  const cursor = new TouchCursor(50.5, 50.25)
  cursor.down(0, 0)
  for (let i = 1; i <= 81; i++) cursor.move(i / 8, i / 16, bounds)
  expect(cursor).toMatchObject({ x: 60.625, y: 55.3125 })
  cursor.move(0, 0, bounds)
  expect(cursor.release(120)).toBe(false)
  expect(cursor).toMatchObject({ x: 50.5, y: 50.25 })
})

test('excess movement at every edge is discarded on each event', () => {
  const cursor = new TouchCursor(15, 20)
  cursor.down(100, 100)
  cursor.move(50, 50, bounds)
  expect(cursor).toMatchObject({ x: 0, y: 0 })
  cursor.move(50.25, 50.5, bounds)
  expect(cursor).toMatchObject({ x: .25, y: .5 })
  cursor.move(900, 900, bounds)
  expect(cursor).toMatchObject({ x: 399, y: 699 })
  cursor.move(899, 899, bounds)
  expect(cursor).toMatchObject({ x: 398, y: 698 })
})

test('only short stationary contacts dismiss, cancellation cannot move or dismiss', () => {
  const cursor = new TouchCursor(50, 50)
  cursor.down(10, 10)
  expect(cursor.move(11, 12, bounds)).toBe(false)
  expect(cursor.release(100)).toBe(true)
  cursor.down(90, 90)
  expect(cursor.release(600)).toBe(false)
  expect(cursor.move(30, 30, bounds)).toBe(false)
  expect(cursor.release(50)).toBe(false)
})
