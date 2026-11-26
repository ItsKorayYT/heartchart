import { bench, describe } from 'vitest'
import { runBacktest } from '../../src/lib/backtest'
import { scriptConfig } from '../../src/lib/script/backtest'
import { compile } from '../../src/lib/script/compiler'
import { examples } from '../../src/lib/script/examples'
import { executeTail, lookbackFor } from '../../src/lib/script/incremental'
import { execute } from '../../src/lib/script/runtime'

const bars = Array.from({ length: 50_000 }, (_, i) => {
  const close = 20_000 + i / 20 + 300 * Math.sin(i / 35)
  return {
    timestamp: 1600000000000 + i * 3600000,
    open: close - 1,
    high: close + 15,
    low: close - 18,
    close,
    volume: 600 + (i % 200),
    trades: 70,
  }
})
const emaCode = 'indicator("EMA", overlay=true)\nplot(ta.ema(close, 21))'
const ema = compile(emaCode)
const small = bars.slice(0, 5000),
  medium = bars.slice(0, 20000)
const multi = compile(
  'indicator("Multi")\nmacd = ta.macd(close)\nbb = ta.bb(close)\nplot(macd.histogram)\nplot(ta.rsi(close, 14))\nplot(ta.atr())\nplot(ta.linreg(close, 100))\nfill(bb.upper, bb.lower)',
)
const strategy = {
  source: examples.at(-1)!.source,
  version: 'benchmark',
  documentId: 'benchmark',
  inputs: {},
}
const pointwise = compile(
  'indicator("Live")\nplot((close - close[1]) * 100 / close[1])\nalertcondition(confirmed and close > high[1], "Breakout")',
)
const previous = execute(pointwise, bars, {}, { confirmedCount: bars.length - 1 })
const latest = [...bars.slice(0, -1), { ...bars.at(-1)!, close: bars.at(-1)!.close + 1 }]
const history = lookbackFor(pointwise)!
const opts = { time: 250, iterations: 5, warmupIterations: 2, warmupTime: 75 }

describe('Heartchart Script measured runtime', () => {
  bench(
    '5,000 bars · EMA',
    () => {
      execute(ema, small)
    },
    opts,
  )
  bench(
    '20,000 bars · MACD, BB, RSI, ATR and regression',
    () => {
      execute(multi, medium)
    },
    opts,
  )
  bench(
    '50,000 bars · EMA strategy and simulation engine',
    () => {
      runBacktest({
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
        interval: '1h',
        bars,
        currency: 'USDT',
        startingCapital: 10000,
        config: scriptConfig(strategy),
        script: strategy,
        fees: { makerFeeBps: 1, takerFeeBps: 4 },
        slippageBps: 2,
        maintenanceMarginRate: 0.005,
      })
    },
    opts,
  )
  bench(
    '50,000 bars · pointwise provisional update, full evaluation',
    () => {
      execute(pointwise, latest, {}, { confirmedCount: bars.length - 1 })
    },
    opts,
  )
  bench(
    '50,000 bars · pointwise provisional update, incremental evaluation',
    () => {
      executeTail(
        pointwise,
        latest,
        {},
        { confirmedCount: bars.length - 1 },
        previous,
        bars.length - 1,
        history,
      )
    },
    opts,
  )
  bench(
    'Editor recompilation · EMA crossover example',
    () => {
      compile(examples.find((example) => example.name === 'EMA Crossover')!.source)
    },
    opts,
  )
})
