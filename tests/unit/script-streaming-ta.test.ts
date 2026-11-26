import { expect, it } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { executeStreaming, supportsStreamingTa } from '../../src/lib/script/incremental'
import { execute, type RuntimeFrame, type ScriptBar } from '../../src/lib/script/runtime'

const functions = [
  'ta.sma(src, n)',
  'ta.ema(src, n)',
  'ta.wma(src, n)',
  'ta.rma(src, n)',
  'ta.rsi(src, n)',
  'ta.atr(n)',
  'ta.macd(src, 3, 7, n).histogram',
  'ta.bb(src, n).upper',
  'ta.stdev(src, n)',
  'ta.variance(src, n)',
  'ta.highest(src, n)',
  'ta.lowest(src, n)',
  'ta.sum(src, n)',
  'ta.vwap()',
  'ta.obv()',
  'ta.crossover(src, 97) ? 1 : 0',
  'ta.crossunder(src, 97) ? 1 : 0',
  'ta.change(src, n)',
  'ta.roc(src, n)',
  'ta.ema(src[1], n)[2]',
]
const history: ScriptBar[] = Array.from({ length: 190 }, (_, i) => {
  const close = 95 + (i % 5) - 4 * Math.sin(i / 2)
  return {
    timestamp: Date.UTC(2025, 4, 1, i),
    open: close - 1,
    close,
    high: close + 2,
    low: close - 3,
    volume: i === 35 ? undefined : i + 20,
  }
})
const script = compile(
  'indicator("stream")\nn = input.int(4, "Length", min=1)\nsrc = bar_index % 11 == 5 ? na : close\n' +
    functions.map((fn) => 'plot(' + fn + ')').join('\n'),
)

it('matches historical kernels across warmup, live replacements, appends and corrections', () => {
  expect(supportsStreamingTa(script)).toBe(true)
  let previous: RuntimeFrame | undefined
  function check(bars: ScriptBar[], confirmedCount: number, prefix: number, inputs = { n: 4 }) {
    const context = { confirmedCount, symbol: 'BTC', timeframe: '1h' }
    const result = executeStreaming(script, bars, inputs, context, previous, prefix)
    previous = result.frame
    const expected = execute(script, bars, inputs, context)
    for (const [pi, plot] of result.result.plots.entries())
      for (let i = 0; i < plot.values.length; i++) {
        const wanted = expected.plots[pi].values[i]
        if (Number.isNaN(wanted)) expect(plot.values[i], functions[pi] + ' at bar ' + i).toBeNaN()
        else expect(plot.values[i], functions[pi] + ' at bar ' + i).toBeCloseTo(wanted, 9)
      }
    return result.result
  }
  for (const count of [1, 4, 50, 70, 150]) {
    check(history.slice(0, count), count - 1, previous?.committed ?? 0)
    const changed = [...history.slice(0, count - 1), { ...history[count - 1], close: 101 }]
    check(changed, count - 1, count - 1)
    check(history.slice(0, count), count, count - 1)
  }
  const revised = history.slice(0, 170)
  revised[3] = { ...revised[3], close: 110 }
  check(revised, 168, 3)
  check(revised, 168, 170, { n: 6 })
  check(revised.slice(0, 25), 25, 25)
})
