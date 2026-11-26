import { describe, expect, it } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'
import { limits, tokenize } from '../../src/lib/script/syntax'
import { examples } from '../../src/lib/script/examples'
import { emaValues } from '../../src/lib/backtest/indicators'

const bars = Array.from({ length: 120 }, (_, i) => {
  const close = 100 + 10 * Math.sin(i / 5)
  return {
    timestamp: 1700000000000 + i * 60_000,
    open: close - 1,
    close,
    high: close + 1,
    low: close - 2,
    volume: i,
    trades: i,
    buyVolume: i / 4,
  }
})
const run = (body: string, rows = bars, inputs = {}) =>
  execute(compile('indicator("test")\n' + body), rows, inputs)
const values = (body: string, rows = bars) => [...run(body, rows).plots[0].values]

describe('Heartchart Script', () => {
  it('tokenizes source positions and ignores comments and multiline indentation', () => {
    const tokens = tokenize('indicator(\r\n  "Demo")\r\n// comment\r\nif true\r\n    plot(close)\r\n')
    expect(tokens.find((token) => token.text === 'plot')).toMatchObject({ line: 5, column: 5 })
    expect(tokens.filter(({ kind }) => kind === 'indent' || kind === 'dedent')).toHaveLength(2)
  })

  it.each([
    ['plot(window)', 'Unknown name'],
    ['plot(fetch("x"))', 'Unknown value function'],
    ['plot(localStorage.key)', 'Unknown name'],
    ['plot(document.body)', 'Unknown name'],
    ['plot(close.constructor)', 'Unknown result field'],
    ['plot(ta.ema(close, length=3, length=4))', 'Duplicate argument'],
    ['plot(ta.ema(close, period=3))', 'Unknown argument'],
    ['plot(ta.ema(close, close))', 'must be scalar'],
    ['plot(ta.ema(close, true))', 'expects number'],
    ['plot(close[-1])', 'History offset'],
    ['plot(3[1])', 'requires a series'],
    ['x = 3\nx = 4', 'already defined'],
    ['if true\n    a = close\nplot(a)', 'Unknown name'],
    ['if close\n    plot(1)', 'expects boolean'],
    ['plot(ta.macd(close))', 'expects number'],
    ['plot(ta.macd(close).constructor)', 'Unknown result field'],
    ['plot("unfinished)', 'Unterminated string'],
    ['plot(close]', 'Mismatched delimiter'],
    ['if true\n\tplot(1)', 'Indent with spaces'],
  ])('rejects malformed or forbidden code %s', (body, error) => {
    expect(() => run(body)).toThrow(error)
  })

  it('propagates missing samples and guards scoped branches', () => {
    const result = run(
      'if bar_index < 1\n    plot(nz(close[1], 8))\nelse\n    plot(na ? 4 : 9)\nplot(1 / 0)\nplot(isna(close[1]) ? 1 : 0)',
    )
    expect(result.plots.map((plot) => [...plot.values.slice(0, 2)])).toEqual([
      [8, NaN],
      [NaN, NaN],
      [NaN, NaN],
      [1, 0],
    ])
  })

  it('accepts typed inputs and compares EMA with the existing backtester', () => {
    const result = run(
      'n = input.int(3, "Length", min=1, max=10)\np = input.source(close, "Source")\nplot(ta.ema(p, n))',
      bars,
      { n: 4, p: 'open' },
    )
    expect([...result.plots[0].values]).toEqual(
      emaValues(
        bars.map((bar) => bar.open),
        4,
      ).map((n) => n ?? NaN),
    )
    expect(() => run('n = input.int(3, "Length", min=1)\nplot(n)', bars, { n: 2.5 })).toThrow(
      'Invalid value',
    )
  })

  it('matches independently computed rolling values and exposes pivots at confirmation', () => {
    const rows = [1, 4, 2, 3, 5].map((close, i) => ({ ...bars[i], close }))
    expect(values('plot(ta.sma(close, 3))', rows)).toEqual([NaN, NaN, 7 / 3, 3, 10 / 3])
    expect(values('plot(ta.ema(close, 3))', rows)).toEqual([
      NaN,
      NaN,
      ...[7 / 3, 8 / 3, 23 / 6].map((value) => expect.closeTo(value)),
    ])
    expect(values('plot(ta.pivothigh(close, 1, 1))', rows)).toEqual([NaN, NaN, 4, NaN, NaN])
    expect(values('plot(ta.linreg(close, 3))', rows).slice(2)).toEqual(
      [17 / 6, 2.5, 29 / 6].map((value) => expect.closeTo(value)),
    )
  })

  it('keeps unavailable market data missing and uses only observations up to evaluation time', () => {
    const program = compile('indicator("test")\nplot(volume)\nplot(volume_delta)\nplot(funding_rate)')
    const result = execute(
      program,
      bars.slice(0, 3),
      {},
      {
        volumeAvailable: false,
        funding: [{ timestamp: bars[1].timestamp + 1, value: 0.002 }],
      },
    )
    expect(result.plots.map((plot) => [...plot.values])).toEqual([
      [NaN, NaN, NaN],
      [NaN, NaN, NaN],
      [NaN, NaN, 0.002],
    ])
  })

  it('separates provisional signals and emits intents only for confirmed strategy bars', () => {
    const script = compile(
      'strategy("test")\nif bar_index == 0\n    strategy.entry("one", direction.long)\nelse\n    strategy.close("one")\nalertcondition(confirmed, "confirmed")',
    )
    const result = execute(script, bars.slice(0, 3), {}, { confirmedCount: 2 })
    expect([...result.intents!]).toEqual([1, 4, 0])
    expect([...result.alerts[0].matches]).toEqual([1, 1, 0])
  })

  it('enforces source, AST and instruction limits and supports cancellation', () => {
    expect(() => compile(' '.repeat(limits.source + 1))).toThrow('Source exceeds')
    expect(() => compile('indicator("x")\n' + 'plot(1)\n'.repeat(150))).toThrow('complexity')
    const program = compile('indicator("x")\nplot(ta.cci(1000))')
    expect(() => execute(program, bars, {}, {}, { work: 1000 })).toThrow('instruction budget')
    expect(() => execute(program, bars, {}, {}, { aborted: () => true })).toThrow('cancelled')
  })

  it('bounds allocated samples independently of the instruction budget', () => {
    const rows = Array.from({ length: limits.bars }, (_, i) => ({ ...bars[0], timestamp: i + 1 }))
    const expression = 'close' + Array.from({ length: 125 }, (_, i) => ' + ' + (i + 1)).join('')
    expect(() => run('plot(' + expression + ')', rows)).toThrow('sample memory budget')
  })

  it.each(examples)('compiles and executes $name with deterministic, causal outputs', ({ source }) => {
    const program = compile(source)
    const full = execute(program, bars),
      repeat = execute(program, bars),
      replay = execute(program, bars.slice(0, 65))
    expect(full).toEqual(repeat)
    expect(full.plots.length).toBeGreaterThan(0)
    full.plots.forEach((plot, i) => expect(plot.values.slice(0, 65)).toEqual(replay.plots[i].values))
    full.alerts.forEach((alert, i) =>
      expect(alert.matches.slice(0, 65)).toEqual(replay.alerts[i].matches),
    )
    expect(full.intents?.slice(0, 65)).toEqual(replay.intents)
  })
})
