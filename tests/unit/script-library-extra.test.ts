import { expect, it } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'
import { extraTa } from '../../src/lib/script/extra-ta'

const bars = Array.from({ length: 150 }, (_, i) => {
  const close = 10 + i / 10 + Math.sin(i / 3) * 3
  return {
    timestamp: Date.UTC(2025, 4, 1, i),
    close,
    open: close - 0.3,
    high: close + 2,
    low: close - 2,
    volume: 10 + i,
  }
})
it('executes all additional advertised technical functions', () => {
  const expressions = [
    'correlation(close, low, 5)',
    'covariance(close, low, 5)',
    'beta(close, low, 5)',
    'weighted_mean(close, volume, 5)',
    'median(close, 5)',
    'mode(close, 5)',
    'rank(close, 5)',
    'percentile(close, 5)',
    'percentile_rank(close, 5)',
    'zscore(close, 5)',
    'regression(close, 5).slope',
    'tr()',
    'donchian(5).upper',
    'keltner(5).middle',
    'chop(5)',
    'dm(5).plus',
    'momentum(close, 5)',
    'fisher(5).value',
    'williams(5)',
    'ulcer(close, 5)',
    'eom(5)',
    'kama(close, 5)',
    'dema(close, 5)',
    'tema(close, 5)',
    'zlema(close, 5)',
    'trix(close, 5)',
    'ao(5, 12)',
    'rvi(5)',
    'stochrsi(5, 5).k',
    'ad()',
    'cmf(5)',
  ]
  expect(new Set(expressions.map((expression) => expression.split('(')[0]))).toEqual(extraTa)
  const script = compile(
    'indicator("library")\n' + expressions.map((expression) => 'plot(ta.' + expression + ')').join('\n'),
  )
  const result = execute(script, bars)
  expect(result.plots.every((plot) => plot.values.some(Number.isFinite))).toBe(true)
})
it('matches independent rolling references and UTC/string semantics', () => {
  const samples = [1, 2, 5].map((v, i) => ({ ...bars[i], close: v, open: 2 * v + 1 }))
  const run = (lines: string) => execute(compile('indicator("reference")\n' + lines), samples)
  const result = run(
    'plot(ta.correlation(close, open, 3))\nplot(ta.covariance(close, open, 3))\nplot(ta.beta(close, open, 3))\nplot(ta.percentile(close, 3, 75))\nplot(ta.regression(close, 3).slope)\nplot(str.tonumber(str.concat("2", "5")))\nplot(time.hour(time))\nplot(bar.first ? 1 : 0)',
  )
  expect(result.plots.map((plot) => plot.values[2])).toEqual([
    expect.closeTo(1),
    expect.closeTo(52 / 9),
    expect.closeTo(0.5),
    3.5,
    expect.closeTo(2),
    25,
    2,
    0,
  ])
})

it('caps expanded strings and keeps replacements literal', () => {
  const template = 'x'.repeat(512)
  const replacement = '$&'.repeat(256)
  const program = compile(
    `indicator("Bounded text")\nplot(str.length(str.replace("${template}", "x", "${replacement}")))\n` +
      'plot(str.index_of(str.replace("aba", "a", "$&"), "b"))\n' +
      'plot(str.index_of(str.format("{} {}", "$&"), " "))\n' +
      'plot(str.length(str.replace("aaa", "a", "")))',
  )
  expect(execute(program, bars).plots.map((plot) => plot.values[0])).toEqual([512, 2, 2, 0])
})
