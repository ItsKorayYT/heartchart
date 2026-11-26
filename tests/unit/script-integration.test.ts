import { describe, expect, it } from 'vitest'
import { runBacktest, type BacktestOptions } from '../../src/lib/backtest'
import {
  parseSavedBacktestRun,
  savedRunToResult,
  trimBacktestResult,
} from '../../src/lib/backtest/strategies'
import { compile } from '../../src/lib/script/compiler'
import { executeTail, lookbackFor } from '../../src/lib/script/incremental'
import { execute } from '../../src/lib/script/runtime'
import {
  createDocument,
  instantiateTemplate,
  parseInstances,
  parseLibrary,
  type ScriptAlertRule,
  type ScriptInstance,
} from '../../src/lib/script/library'
import { liveScriptAlert } from '../../src/lib/script/live-alerts'
import { scriptConfig } from '../../src/lib/script/backtest'
import { initialDesk, globalDefaults, validateDesk } from '../../src/lib/desk'
import { parseBackup } from '../../src/lib/backup'

const start = Date.UTC(2025, 0, 1),
  hour = 3600000
const bars = [100, 101, 102, 103, 104, 105, 106].map((close, i) => ({
  timestamp: start + i * hour,
  open: close + 0.5,
  high: close + 1,
  low: close - 1,
  close,
  volume: 500,
  trades: 10,
}))

describe('Heartchart Script integration', () => {
  it('compiles lexical functions, checks their call types and prohibits recursion', () => {
    const run = (body: string) => execute(compile('indicator("test")\n' + body), bars)
    const source =
      'offset = 2\nfn adjust(value, scale) = value * scale + offset\nfn shifted(value) = adjust(value, scale=3)\nplot(shifted(close))'
    expect(run(source).plots[0].values[0]).toBe(302)
    expect(() => run('fn twice(n) = n * 2\nplot(twice(false))')).toThrow('expects number')
    expect(() => run('fn dive(n) = dive(n)\nplot(dive(1))')).toThrow('Unknown value function dive')
    expect(() => run('fn first(n) = later(n)\nfn later(n) = n\nplot(first(1))')).toThrow(
      'Unknown value function later',
    )
    expect(() => run('if true\n    fn unsafe(n) = n')).toThrow('at the top level')
  })

  it('evaluates pointwise live updates as an exact causal suffix', () => {
    const source =
      'strategy("tail")\nseen = nz(close[2][1], 0)\nplot(confirmed ? seen : -seen)\nplot(bar_index)\nfill(close, seen)\nalertcondition(confirmed and close > seen, "Signal")\nif bar_index > 1\n    strategy.entry("Position", direction.long)'
    const program = compile(source),
      lookback = lookbackFor(program)!
    expect(lookback).toBe(3)
    const initial = execute(program, bars.slice(0, 4), {}, { confirmedCount: 3 })
    const next = [...bars.slice(0, 3), { ...bars[3], close: 104 }, ...bars.slice(4)]
    expect(executeTail(program, next, {}, { confirmedCount: 6 }, initial, 3, lookback)).toEqual(
      execute(program, next, {}, { confirmedCount: 6 }),
    )
    expect(lookbackFor(compile('indicator("test")\nplot(ta.ema(close, 2))'))).toBeUndefined()
  })

  it('saves a versioned long and short simulation with fills at the next open', () => {
    const source =
      'strategy("Two sides", size=1, size_mode="fixedQty")\nif bar_index == 0\n    strategy.entry("Position", direction.long)\nif bar_index == 1 or bar_index == 4\n    strategy.close("Position")\nif bar_index == 2\n    strategy.entry("Position", direction.short)'
    const script = { source, version: 'v1', documentId: 'doc1', inputs: {} }
    const options: BacktestOptions = {
      script,
      config: scriptConfig(script),
      interval: '1h',
      bars,
      currency: 'USDT',
      startingCapital: 10000,
      fees: { makerFeeBps: 0, takerFeeBps: 0 },
      slippageBps: 0,
      maintenanceMarginRate: 0.005,
      instrument: {
        key: 'binance:perp:BTCUSDT',
        type: 'perp',
        exchange: 'binance',
        symbol: 'BTCUSDT',
        base: 'BTC',
        quote: 'USDT',
        display: 'BTC/USDT',
        tickSize: 0.01,
        stepSize: 0.001,
        pricePrecision: 2,
        sizePrecision: 3,
        contractSize: 1,
        maxLeverage: 20,
      },
    }
    const result = runBacktest(options)
    expect(result.status).toBe('ok')
    expect(
      result.trades.map(({ side, entryTime, entryPrice, exitTime }) => [
        side,
        entryTime,
        entryPrice,
        exitTime,
      ]),
    ).toEqual([
      ['long', bars[1].timestamp, bars[1].open, bars[2].timestamp],
      ['short', bars[3].timestamp, bars[3].open, bars[5].timestamp],
    ])
    const saved = parseSavedBacktestRun(trimBacktestResult(result))!
    expect(savedRunToResult(saved).script).toMatchObject({ ...script, runtime: '1.1.0' })
    expect(runBacktest({ ...options, instrument: { ...options.instrument, type: 'spot' } }).status).toBe(
      'invalid',
    )
  })

  it('validates script documents, settings, workspace snapshots and backup imports independently', () => {
    const row = createDocument(
      'indicator("Test")\nmode = input.select("Soft", "Mode", "Soft|Bold")\nplot(mode == "Soft" ? 1 : 2)',
    )
    const instance: ScriptInstance = {
      id: 'instance',
      documentId: row.id,
      version: row.versions[0],
      inputs: { mode: 'Bold' },
      visible: true,
      alerts: [],
    }
    const next = instantiateTemplate([instance])[0]
    expect(next.id).not.toBe(instance.id)
    expect(next.inputs).toEqual(instance.inputs)
    expect(parseLibrary([row])).toEqual([row])
    expect(() => parseLibrary([row, row])).toThrow('Invalid')
    expect(() => parseInstances([{ ...instance, inputs: { mode: 'Invalid' } }])).toThrow(
      'Invalid script settings',
    )
    const desk = initialDesk(globalDefaults)
    desk.panes[0].scripts = [instance]
    expect(validateDesk(desk).panes[0].scripts).toEqual([instance])
    const backup = {
      format: 'heartchart/1',
      preferences: { desk, scriptLibrary: [row], scriptTemplates: { Sample: [instance] } },
      history: {},
    }
    expect(parseBackup(backup).preferences.scriptLibrary).toEqual([row])
    expect(() => parseBackup({ ...backup, preferences: { scriptLastDocument: '__proto__' } })).toThrow(
      'Invalid last',
    )
    expect(() =>
      parseBackup({
        ...backup,
        preferences: {
          scriptLibrary: [{ ...row, versions: [{ ...row.versions[0], source: 'fetch("bad")' }] }],
        },
      }),
    ).toThrow('Start with')
  })

  it('primes live alerts, rejects duplicates and respects cooldown', () => {
    const rule: ScriptAlertRule = {
      id: 'rule',
      title: 'Cross',
      message: '',
      enabled: true,
      recurring: true,
      provisional: false,
      created: start,
      cooldown: 10,
    }
    const evaluate = (
      previous: Parameters<typeof liveScriptAlert>[2],
      matches: boolean,
      bar: number,
      clock: number,
    ) =>
      liveScriptAlert(
        rule,
        'hyperliquid:perp:BTC',
        previous,
        matches,
        start + bar,
        start + bar + 1,
        start + clock,
      )
    const baseline = evaluate(undefined, true, 0, 1)
    expect(baseline.triggered).toBe(false)
    const clear = evaluate(baseline.state, false, 1, 2)
    const first = evaluate(clear.state, true, 2, 3)
    expect(first.triggered).toBe(true)
    expect(evaluate(first.state, true, 2, 4).triggered).toBe(false)
    const secondClear = evaluate(first.state, false, 3, 5)
    expect(evaluate(secondClear.state, true, 4, 6).triggered).toBe(false)
    expect(evaluate(secondClear.state, true, 5, 15000).triggered).toBe(true)
  })
})
