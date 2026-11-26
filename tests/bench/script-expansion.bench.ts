import { bench, describe } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { executeStreaming } from '../../src/lib/script/incremental'
import { execute } from '../../src/lib/script/runtime'
import { scriptConfig } from '../../src/lib/script/backtest'
import {
  createStudyCache,
  evaluateTrial,
  planSearch,
  runWalkForward,
  type SearchSpec,
} from '../../src/lib/backtest/optimizer'
import type { BacktestOptions } from '../../src/lib/backtest/types'

const bars = Array.from({ length: 50_000 }, (_, i) => {
  const close = 1000 + i / 100 + 50 * Math.sin(i / 17)
  return {
    timestamp: Date.UTC(2020, 0, 1) + i * 3600000,
    close,
    open: close - 1,
    high: close + 2,
    low: close - 3,
    volume: 100 + (i % 10),
    trades: 20,
  }
})
const program = compile(
  'indicator("Composite")\nfast = ta.ema(close, 12)\nm = ta.macd(close)\nb = ta.bb(close)\nplot(fast)\nplot(m.histogram)\nplot(b.upper)\nplot(ta.rsi(close, 14))\nplot(ta.atr())\nplot(ta.highest(high, 32))\nplot(ta.vwap())\nplot(ta.obv())',
)
const strategy = {
  documentId: 'bench',
  version: 'v1',
  inputs: {},
  source:
    'strategy("Sweep")\nfast = input.int(9)\nslow = input.int(21)\na = ta.ema(close, fast)\nb = ta.ema(close, slow)\nif ta.crossover(a, b)\n    strategy.entry("one", direction.long)\nif ta.crossunder(a, b)\n    strategy.close("one")',
}
const spec: SearchSpec = {
  method: 'grid',
  seed: 42,
  samples: 16,
  minimumTrades: 1,
  objectives: ['return'],
  axes: [
    { id: 'fast', values: [5, 7, 9, 11] },
    { id: 'slow', values: [17, 21, 25, 30] },
  ],
}
const options: BacktestOptions = {
  config: scriptConfig(strategy),
  script: strategy,
  interval: '1h',
  bars: bars.slice(0, 2000),
  startingCapital: 10000,
  fees: { makerFeeBps: 1, takerFeeBps: 5 },
  slippageBps: 1,
  maintenanceMarginRate: 0.005,
  currency: 'USDT',
  instrument: {
    key: 'binance:perp:BTCUSDT',
    exchange: 'binance',
    type: 'perp',
    symbol: 'BTCUSDT',
    display: 'BTC/USDT',
    base: 'BTC',
    quote: 'USDT',
    tickSize: 0.01,
    stepSize: 0.001,
    pricePrecision: 2,
    sizePrecision: 3,
    contractSize: 1,
  },
}
const settings = { time: 240, iterations: 5, warmupTime: 60, warmupIterations: 2 }
describe('Heartchart Script 1.1', () => {
  for (const length of [5_000, 20_000, 50_000]) {
    const baseline = bars.slice(0, length)
    const changed = [
      ...baseline.slice(0, -1),
      { ...baseline.at(-1)!, close: baseline.at(-1)!.close + 2 },
    ]
    const context = { confirmedCount: length - 1, timeframe: '1h' }
    const { frame } = executeStreaming(program, baseline, {}, context)
    bench(
      length + ' · composite provisional replacement',
      () => {
        executeStreaming(program, changed, {}, context, frame, length - 1)
      },
      settings,
    )
    bench(
      length + ' · composite full evaluation',
      () => {
        execute(program, changed, {}, context)
      },
      settings,
    )
  }
  const trials = planSearch(options, spec)
  bench(
    '16-candidate optimizer · 2,000 bars',
    () => {
      const cache = createStudyCache()
      trials.forEach((candidate) => evaluateTrial(options, candidate, cache))
    },
    settings,
  )
  bench(
    'Walk-forward · four windows, 16 candidates',
    () => {
      runWalkForward(options, spec, { mode: 'rolling', training: 800, testing: 300 })
    },
    settings,
  )
})
