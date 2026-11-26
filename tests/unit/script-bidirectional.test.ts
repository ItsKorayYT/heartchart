import { expect, it } from 'vitest'
import { runBacktest, type BacktestOptions, type ConditionGroup } from '../../src/lib/backtest'
import { scriptConfig } from '../../src/lib/script/backtest'

const hour = 3600000,
  start = Date.UTC(2025, 0, 1)
const rows = (values: number[]) =>
  values.map((close, i) => ({
    timestamp: start + i * hour,
    open: close,
    high: close,
    low: close,
    close,
    volume: 10,
    trades: 1,
  }))
const source =
  'strategy("reverse", size=1, size_mode="fixedQty", reversal="reverse")\nif bar_index == 0 or bar_index == 2\n    strategy.entry("p", direction.long)\nif bar_index == 1\n    strategy.entry("p", direction.short)\nif bar_index == 3\n    strategy.close("p", side=direction.short)\nif bar_index == 4\n    strategy.close("p", side=direction.long)'
const script = { documentId: 's', version: 'v', source, inputs: {} }
const options: BacktestOptions = {
  script,
  config: scriptConfig(script),
  interval: '1h',
  startingCapital: 1000,
  currency: 'USDT',
  fees: { makerFeeBps: 0, takerFeeBps: 0 },
  slippageBps: 0,
  maintenanceMarginRate: 0.005,
  bars: rows([100, 101, 111, 105, 108, 109]),
  instrument: {
    key: 'binance:perp:BTCUSDT',
    exchange: 'binance',
    type: 'perp',
    symbol: 'BTCUSDT',
    quote: 'USDT',
    base: 'BTC',
    display: 'BTC/USDT',
    tickSize: 0.01,
    stepSize: 0.001,
    pricePrecision: 2,
    sizePrecision: 3,
    contractSize: 1,
  },
}
it('reverses each way with separate next-open fills and matching close rules', () => {
  const result = runBacktest(options)
  expect(
    result.trades.map(({ side, entryPrice, exitPrice, pnl }) => [side, entryPrice, exitPrice, pnl]),
  ).toEqual([
    ['long', 101, 111, 10],
    ['short', 111, 105, 6],
    ['long', 105, 109, 4],
  ])
  expect(result.metrics.endingEquity).toBe(1020)
  expect(result.metrics.longTrades).toBe(2)
  expect(result.metrics.shortTrades).toBe(1)
  const fees = runBacktest({ ...options, fees: { makerFeeBps: 0, takerFeeBps: 100 } })
  expect(fees.metrics.endingEquity).toBeCloseTo(1013.58, 7)
  expect(
    runBacktest({ ...options, tradeFrom: start + 2 * hour }).trades.map((trade) => trade.entryTime),
  ).toEqual([start + 3 * hour])
})
const condition = (operator: 'gt' | 'lt', value: number): ConditionGroup => ({
  logic: 'all',
  conditions: [{ id: 'price', operator, value, left: { id: 'price' } }],
})
it('uses distinct visual rules, skips conflicting signals and preserves spot restrictions', () => {
  const config = {
    ...options.config,
    direction: 'both' as const,
    entry: condition('gt', 100),
    shortEntry: condition('lt', 100),
  }
  const visual = { ...options, script: undefined, config, bars: rows([101, 99, 102, 104, 105]) }
  expect(runBacktest(visual).trades.map((trade) => trade.side)).toEqual(['long', 'short', 'long'])
  expect(
    runBacktest({ ...visual, config: { ...config, shortEntry: condition('gt', 100) } }).trades,
  ).toEqual([])
  const instrument = { ...options.instrument, key: 'binance:spot:BTCUSDT', type: 'spot' as const }
  expect(runBacktest({ ...visual, instrument }).trades.map((trade) => trade.side)).toEqual(['long'])
})
