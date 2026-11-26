import { expect, it } from 'vitest'
import { scriptConfig } from '../../src/lib/script/backtest'
import type { BacktestOptions } from '../../src/lib/backtest/types'
import {
  combinations,
  createStudyCache,
  evaluateTrial,
  parametersFor,
  planSearch,
  rangeValues,
  rankTrials,
  researchIdentity,
  runWalkForward,
  score,
  walkWindows,
  withParameters,
  type SearchSpec,
} from '../../src/lib/backtest/optimizer'
import { ResearchClient } from '../../src/lib/backtest/research-client'
import { researchRecord, validResearchRecord } from '../../src/lib/backtest/research-store'
import { parseBackup } from '../../src/lib/backup'

const source =
  'strategy("Filter", size=1, size_mode="fixedQty")\nlevel = input.int(110, "Level", min=50, max=500)\nmode = input.bool(true, "Trade")\nif close > level and mode\n    strategy.entry("one", direction.long)\nif close < level\n    strategy.close("one")'
const script = { source, version: 'v1', documentId: 'filter', inputs: {} }
const bars = [120, 122, 130, 100, 110, 115, 140, 170, 111, 180, 200, 210, 140, 142, 180, 200].map(
  (close, i) => ({
    timestamp: Date.UTC(2025, 0, 1, i),
    open: close,
    high: close,
    low: close,
    close,
    volume: 100,
    trades: 50,
  }),
)
const options: BacktestOptions = {
  script,
  config: scriptConfig(script),
  bars,
  interval: '1h',
  startingCapital: 1000,
  currency: 'USDT',
  fees: { makerFeeBps: 0, takerFeeBps: 0 },
  slippageBps: 0,
  maintenanceMarginRate: 0.005,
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
const spec: SearchSpec = {
  method: 'grid',
  axes: [
    { id: 'level', values: [110, 125, 140] },
    { id: 'mode', values: [false, true] },
  ],
  samples: 3,
  seed: 90,
  objectives: ['return', 'profitFactor'],
  minimumTrades: 1,
}

it('plans deterministic grids and seeded unique samples and ignores no-trade candidates', () => {
  expect(parametersFor(options).map((parameter) => parameter.id)).toEqual(['level', 'mode'])
  expect(rangeValues(0.1, 0.3, 0.1)).toEqual([0.1, 0.2, 0.3])
  expect(combinations(spec)).toBe(6)
  const candidates = planSearch(options, spec)
  const random = { ...spec, method: 'random' as const }
  expect(planSearch(options, random)).toEqual(planSearch(options, random))
  expect(new Set(planSearch(options, random).map((row) => row.id)).size).toBe(3)
  const trials = candidates.map((candidate) => evaluateTrial(options, candidate))
  expect(
    rankTrials(trials, spec).every((row) => row.values.mode === true && row.metrics!.totalTrades > 0),
  ).toBe(true)
  expect(
    score({ ...trials.find((row) => row.metrics)!.metrics!, profitFactorNoLoss: true }, 'profitFactor'),
  ).toBe(Infinity)
  const revised = withParameters(options, { level: 150, mode: false })
  expect(revised.script?.inputs).toEqual({ level: 150, mode: false })
  expect(options.script?.inputs).toEqual({})
  expect(() => withParameters(options, { constructor: 'invalid' })).toThrow('Invalid value')
})

it('reuses visual indicator series across thresholds and ranks the actual next-open fills', () => {
  const visual: BacktestOptions = {
    ...options,
    script: undefined,
    bars: bars.slice(0, 5),
    config: {
      ...options.config,
      direction: 'long',
      entry: { logic: 'all', conditions: [{ id: 'entry', left: { id: 'price' }, operator: 'gt', value: 110 }] },
      exit: { logic: 'all', conditions: [{ id: 'exit', left: { id: 'price' }, operator: 'lt', value: 115 }] },
    },
  }
  const search = { ...spec, axes: [{ id: 'entry/0/value', values: [110, 125] }], objectives: ['return'] } satisfies SearchSpec
  const cache = createStudyCache()
  const trials = planSearch(visual, search).map((candidate) => evaluateTrial(visual, candidate, cache))
  expect(trials.map((trial) => trial.metrics?.netProfit)).toEqual([-12, 10])
  expect(rankTrials(trials, search)[0].values).toEqual({ 'entry/0/value': 125 })
  expect(visual.config.entry.conditions[0].value).toBe(110)
})

it('freezes training winners before each unseen window and includes warmup without early trades', async () => {
  const plan = { mode: 'rolling' as const, training: 6, testing: 5 }
  const schedule = walkWindows(bars.length, plan)
  const result = runWalkForward(options, spec, plan)
  expect(schedule).toEqual([
    { start: 0, split: 6, end: 11 },
    { start: 5, split: 11, end: 16 },
  ])
  const changed = bars.map((row, i) =>
    i < 6 ? row : { ...row, close: row.close + 1000, high: row.high + 1000 },
  )
  const rerun = runWalkForward({ ...options, bars: changed }, spec, plan)
  expect(result.windows[0].selected).toEqual(rerun.windows[0].selected)
  expect(result.windows[0].training).toEqual(rerun.windows[0].training)
  expect(result.windows[0].testing).not.toEqual(rerun.windows[0].testing)
  expect(result.equity.every((point) => point.time >= bars[6].timestamp)).toBe(true)
  expect(result.maxDrawdownPct).toBeGreaterThanOrEqual(0)
  expect(result.maxDrawdownPct).toBeLessThanOrEqual(100)
  expect(result.windows.some((row) => row.testing)).toBe(true)
  const identity = await researchIdentity(options)
  const saved = researchRecord(options, { search: spec, walk: plan, concurrency: 1 }, identity, {
    walk: result,
  })
  expect(validResearchRecord(JSON.parse(JSON.stringify(saved)))).toBe(true)
  expect(
    parseBackup({ format: 'heartchart/1', preferences: { strategyResearch: [saved] }, history: {} })
      .preferences.strategyResearch,
  ).toEqual([saved])
  expect((await researchIdentity({ ...options, bars: changed })).digest).not.toBe(identity.digest)
})

it('terminates optimization workers when the chart user cancels', async () => {
  const worker = {
    postMessage() {},
    terminated: false,
    terminate() {
      this.terminated = true
    },
  }
  const client = new ResearchClient(() => worker as unknown as Worker)
  const pending = client.optimize(options, spec, 2, () => {})
  const rejection = expect(pending).rejects.toHaveProperty('name', 'AbortError')
  client.cancel()
  await rejection
  expect(worker.terminated).toBe(true)
})
