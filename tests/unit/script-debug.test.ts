import { expect, it } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'

const bars = Array.from({ length: 90 }, (_, i) => ({
  timestamp: Date.UTC(2025, 0, 1, i),
  open: i,
  close: i,
  high: i,
  low: i,
}))
it('inspects only selected candle data and bounds script logs', () => {
  const source =
    'indicator("inspection")\nn = input.int(2)\nx = close * n\ny = close[1]\ndebug.log("value", x)\nplot(x)'
  const program = compile(source)
  const first = execute(program, bars, {}, { timeframe: '1h', debug: { index: 0 } })
  expect(first.debug?.values).toEqual([
    { name: 'n', value: 2 },
    { name: 'x', value: 0 },
    { name: 'y', value: undefined },
  ])
  expect(first.debug?.logs).toEqual([{ index: 0, message: 'value', value: 0 }])
  const late = execute(program, bars, { n: 3 }, { debug: { index: 200 }, confirmedCount: 89 })
  expect(late.debug?.logs).toHaveLength(80)
  expect(late.debug?.confirmed).toBe(false)
  expect(late.debug?.inputs.n).toBe(3)
  expect(execute(program, bars).debug).toBeUndefined()
})
