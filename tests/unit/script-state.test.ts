import { expect, it } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'

const bars = [6, 4, 9, 13, 2].map((close, i) => ({
  timestamp: Date.UTC(2025, 0, 1, i),
  open: close,
  close,
  high: close,
  low: close,
  volume: 0,
}))
const run = (code: string, confirmedCount = bars.length) =>
  execute(compile('indicator("state")\n' + code), bars, {}, { confirmedCount })
it('carries typed state and respects statement ordering, scoped state and replay reset', () => {
  const source =
    'var float highest = na\nvar count = 0\nif confirmed\n    var hits = 0\n    hits := hits + 1\n    count := hits\n    if isna(highest) or high > highest\n        highest := high\nelse\n    count := -1\nplot(count)\nplot(highest)\nplot(highest[1])'
  const one = run(source, 4)
  expect(one.plots.map((plot) => [...plot.values])).toEqual([
    [1, 2, 3, 4, -1],
    [6, 6, 9, 13, 13],
    [NaN, 6, 6, 9, 13],
  ])
  expect(run(source, 4)).toEqual(one)
  expect(run(source).plots[0].values.at(-1)).toBe(5)
})

it('keeps array edits scoped and bounded with independently checked rolling stats', () => {
  const source =
    'var prices = array.new_float()\nif bar.confirmed\n    array.push(prices, close)\nif array.size(prices) > 3\n    array.shift(prices)\na = array.copy(prices)\nplot(array.avg(a))\nplot(array.median(prices))\nplot(array.get(prices, 2))'
  expect(run(source, 4).plots.map((plot) => [...plot.values])).toEqual([
    [6, 5, 19 / 3, 26 / 3, 26 / 3],
    [6, 5, 6, 9, 9],
    [NaN, NaN, 9, 13, 13],
  ])
  const typed = compile(
    'indicator("x")\nvar flags = array.new_bool()\narray.push(flags, true)\nplot(array.get(flags, 0) ? 1 : 0)',
  )
  expect(execute(typed, bars).plots[0].values[2]).toBe(1)
  expect(() => run('var a = array.new_float()\narray.push(a, false)')).toThrow('must be number')
  expect(() => run('var a = array.new_float()\narray.set(a, 0, close)')).toThrow('outside its bounds')
  const grow = compile('indicator("x")\nvar a = array.new_float()\narray.push(a, close)')
  expect(() =>
    execute(
      grow,
      Array.from({ length: 257 }, () => bars[0]),
    ),
  ).toThrow('256 elements')
})
