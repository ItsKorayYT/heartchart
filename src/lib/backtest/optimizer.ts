import { compile } from '../script/compiler'
import { validInput } from '../script/builtins'
import { simulationEngineVersion, type EquityPoint } from '../trading/types'
import { runBacktest } from './engine'
import { computeDrawdown } from './metrics'
import { createSeriesCache, normaliseRef, type SeriesCache } from './indicators'
import type { BacktestMetrics, BacktestOptions, ConditionGroup, IndicatorRef } from './types'

export type ParameterValue = string | number | boolean
export interface Parameter {
  id: string
  name: string
  value: ParameterValue
  min?: number
  max?: number
  integer?: boolean
  choices?: ParameterValue[]
}
type Target = Parameter & { apply: (value: ParameterValue) => void; valid: (value: unknown) => boolean }
export interface Axis {
  id: string
  values: ParameterValue[]
}
export type Objective =
  'return' | 'drawdown' | 'sharpe' | 'sortino' | 'profitFactor' | 'recovery' | 'winRate'
export const objectives: Record<Objective, string> = {
  return: 'Net return',
  drawdown: 'Smaller drawdown',
  sharpe: 'Sharpe ratio',
  sortino: 'Sortino ratio',
  profitFactor: 'Profit factor',
  recovery: 'Recovery factor',
  winRate: 'Win rate',
}
export interface SearchSpec {
  axes: Axis[]
  method: 'grid' | 'random'
  samples: number
  seed: number
  objectives: Objective[]
  minimumTrades: number
}
export interface Candidate {
  id: number
  values: Record<string, ParameterValue>
}
export interface Trial extends Candidate {
  metrics?: BacktestMetrics
  error?: string
  elapsedMs: number
}
export interface WalkSpec {
  mode: 'rolling' | 'expanding'
  training: number
  testing: number
}
export interface WindowResult {
  from: number
  trainingTo: number
  testFrom: number
  to: number
  selected?: Candidate
  training?: BacktestMetrics
  testing?: BacktestMetrics
  equity: EquityPoint[]
}
export interface WalkResult {
  windows: WindowResult[]
  equity: EquityPoint[]
  endingCapital: number
  maxDrawdownPct?: number
  efficiency?: number
}

const maxTrials = 800
export const maxResearchBarTrials = 30_000_000
function available(options: BacktestOptions): Target[] {
  if (options.script) {
    const script = options.script
    return compile(script.source)
      .inputs.map<Target>((input) => ({
        id: input.id,
        name: input.title,
        value: Object.hasOwn(script.inputs, input.id) ? script.inputs[input.id] : input.default,
        min: input.min,
        max: input.max,
        integer: input.kind === 'int',
        choices: input.kind === 'bool' ? [false, true] : input.options,
        apply: (value) => {
          Object.defineProperty(script.inputs, input.id, {
            value,
            configurable: true,
            enumerable: true,
            writable: true,
          })
        },
        valid: (value) => validInput(input, value),
      }))
      .filter((entry) => typeof entry.value !== 'string' || !!entry.choices)
  }
  const config = options.config
  function numeric(
    id: string,
    name: string,
    value: number,
    apply: (value: number) => void,
    min = -Number.MAX_VALUE,
    max = Number.MAX_VALUE,
    integer = false,
  ): Target {
    return {
      id,
      name,
      value,
      min,
      max,
      integer,
      apply: (n) => apply(n as number),
      valid: (n) =>
        typeof n === 'number' &&
        Number.isFinite(n) &&
        n >= min &&
        n <= max &&
        (!integer || Number.isSafeInteger(n)),
    }
  }
  const fields: Target[] = [
    numeric(
      'size',
      'Position size',
      config.positionSizing.value,
      (n) => {
        config.positionSizing.value = n
      },
      0.000001,
      config.positionSizing.mode === 'percentEquity' ? 100 : Number.MAX_VALUE,
    ),
    numeric(
      'stop',
      'Stop loss (%)',
      config.stopLossPct ?? 0,
      (n) => {
        config.stopLossPct = n
      },
      0,
      100,
    ),
    numeric(
      'target',
      'Take profit (%)',
      config.takeProfitPct ?? 0,
      (n) => {
        config.takeProfitPct = n
      },
      0,
      1000,
    ),
  ]
  if (options.instrument.type === 'perp' || options.instrument.type === 'futures')
    fields.push(
      numeric(
        'leverage',
        'Leverage',
        config.leverage,
        (n) => {
          config.leverage = n
        },
        1,
        options.instrument.maxLeverage ?? 100,
      ),
    )
  function visit(group: ConditionGroup, root: string, label: string) {
    for (const [i, condition] of (group.conditions ?? []).entries()) {
      const base = root + '/' + i,
        title = label + ' ' + (i + 1)
      if (condition.value !== undefined && !condition.right)
        fields.push(
          numeric(base + '/value', title + ' threshold', condition.value, (n) => {
            condition.value = n
          }),
        )
      function refFields(ref: IndicatorRef | undefined, side: string) {
        if (!ref) return
        const normalized = normaliseRef(ref)
        const names: ('period' | 'fast' | 'slow' | 'signal')[] =
          ref.id === 'macd'
            ? ['fast', 'slow', 'signal']
            : ['sma', 'ema', 'rsi', 'atr', 'bollinger', 'supertrend', 'donchian', 'volumeSma'].includes(
                  ref.id,
                ) ||
                (ref.id === 'vwap' && ref.anchor === 'rolling')
              ? ['period']
              : []
        for (const param of names)
          fields.push(
            numeric(
              base + '/' + side + '/' + param,
              title + ' ' + side + ' ' + ref.id + ' ' + param,
              normalized[param],
              (n) => {
                ref[param] = n
              },
              1,
              5000,
              true,
            ),
          )
      }
      refFields(condition.left, 'left')
      refFields(condition.right, 'right')
    }
    for (const [i, nested] of (group.groups ?? []).entries())
      visit(nested, root + '/group/' + i, label + ' group ' + (i + 1))
  }
  visit(config.entry, 'entry', 'Entry')
  visit(config.exit, 'exit', 'Exit')
  if (
    config.direction === 'both' &&
    (options.instrument.type === 'perp' || options.instrument.type === 'futures')
  ) {
    if (config.shortEntry) visit(config.shortEntry, 'shortEntry', 'Short entry')
    if (config.shortExit) visit(config.shortExit, 'shortExit', 'Short exit')
  }
  return fields
}

export const parametersFor = (options: BacktestOptions): Parameter[] =>
  available(options).map(({ apply, valid, ...field }) => field)

export function withParameters(options: BacktestOptions, values: Candidate['values']) {
  const next = {
    ...options,
    config: structuredClone(options.config),
    script: options.script ? { ...options.script, inputs: { ...options.script.inputs } } : undefined,
  }
  const targets = new Map(available(next).map((target) => [target.id, target]))
  for (const [id, value] of Object.entries(values)) {
    const target = targets.get(id)
    if (!target?.valid(value)) throw Error('Invalid value for optimization parameter ' + id + '.')
    target.apply(value)
  }
  return next
}

export function rangeValues(min: number, max: number, step: number) {
  if (![min, max, step].every(Number.isFinite) || min > max || step <= 0)
    throw Error('Choose a valid parameter range and positive step.')
  const count = Math.floor((max - min) / step + 1e-10) + 1
  if (count < 1 || count > 400) throw Error('A parameter range can contain at most 400 values.')
  return [...new Set(Array.from({ length: count }, (_, i) => Number((min + i * step).toPrecision(14))))]
}

export function combinations(spec: SearchSpec) {
  return spec.axes.reduce((count, axis) => count * new Set(axis.values).size, 1)
}

export function planSearch(options: BacktestOptions, spec: SearchSpec): Candidate[] {
  const targets = new Map(available(options).map((target) => [target.id, target]))
  if (
    !spec.axes.length ||
    spec.axes.length > 8 ||
    new Set(spec.axes.map((axis) => axis.id)).size !== spec.axes.length
  )
    throw Error('Select one to eight distinct parameters.')
  if (
    !spec.objectives.length ||
    spec.objectives.some((item) => !Object.hasOwn(objectives, item)) ||
    !Number.isSafeInteger(spec.minimumTrades) ||
    spec.minimumTrades < 1
  )
    throw Error('Select a ranking objective and at least one closed trade.')
  const axes = spec.axes.map((axis) => {
    const target = targets.get(axis.id),
      values = [...new Set(axis.values)]
    if (!target || !values.length || values.length > 400 || !values.every(target.valid))
      throw Error('Check the candidate values for ' + (target?.name ?? axis.id) + '.')
    return { ...axis, values }
  })
  const total = combinations({ ...spec, axes })
  if (total > 1_000_000_000) throw Error('The parameter space exceeds one billion combinations.')
  const count = spec.method === 'random' ? Math.min(total, spec.samples) : total
  if (!Number.isSafeInteger(count) || count < 1 || count > maxTrials)
    throw Error(
      'A search can simulate up to 800 combinations. Narrow the grid or reduce the random sample.',
    )
  if (options.bars.length * count > maxResearchBarTrials)
    throw Error('Narrow the candle range or candidate count to fit the work budget.')
  const selected = new Set<number>()
  let seed = spec.seed | 0
  for (let i = total - count; i < total; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0
    const candidate = spec.method === 'random' ? Math.floor(((seed >>> 0) / 4294967296) * (i + 1)) : i
    selected.add(selected.has(candidate) ? i : candidate)
  }
  return [...selected].map((id) => {
    let offset = id
    const values: [string, ParameterValue][] = []
    for (const axis of axes) {
      values.push([axis.id, axis.values[offset % axis.values.length]])
      offset = Math.floor(offset / axis.values.length)
    }
    return { id, values: Object.fromEntries(values) }
  })
}

export function score(metrics: BacktestMetrics, target: Objective): number | undefined {
  if (target === 'return') return metrics.returnPct
  if (target === 'drawdown') return -Math.abs(metrics.maxDrawdownPct)
  if (target === 'winRate') return metrics.winRate
  if (target === 'sharpe' || target === 'sortino')
    return metrics.ratiosUnavailable ? undefined : metrics[target]
  if (target === 'profitFactor') return metrics.profitFactorNoLoss ? Infinity : metrics.profitFactor
  const drawdown = Math.abs(metrics.maxDrawdown)
  return drawdown ? metrics.netProfit / drawdown : metrics.netProfit > 0 ? Infinity : undefined
}

export function rankTrials(trials: Trial[], spec: Pick<SearchSpec, 'objectives' | 'minimumTrades'>) {
  const qualified = trials.filter(
    (trial) =>
      trial.metrics &&
      trial.metrics.totalTrades >= spec.minimumTrades &&
      spec.objectives.some((objective) => score(trial.metrics!, objective) !== undefined),
  )
  const aggregate = new Map<number, number>(qualified.map((trial) => [trial.id, 0]))
  for (const objective of spec.objectives) {
    const ordered = qualified
      .map((trial) => ({ id: trial.id, value: score(trial.metrics!, objective) }))
      .filter(({ value }) => value !== undefined)
      .sort((a, b) => (a.value === b.value ? a.id - b.id : b.value! > a.value! ? 1 : -1))
    for (let i = 0; i < ordered.length;) {
      let end = i + 1
      while (end < ordered.length && ordered[end].value === ordered[i].value) end++
      const points = qualified.length - (i + end - 1) / 2
      for (let j = i; j < end; j++) aggregate.set(ordered[j].id, aggregate.get(ordered[j].id)! + points)
      i = end
    }
  }
  return qualified.sort((a, b) => aggregate.get(b.id)! - aggregate.get(a.id)! || a.id - b.id)
}

export function createStudyCache() {
  let series: SeriesCache | undefined
  return (bars: BacktestOptions['bars']) => {
    if (!series || series.size >= Math.max(8, Math.floor(1_500_000 / Math.max(1, bars.length))))
      series = createSeriesCache(bars)
    return series
  }
}

export function evaluateTrial(
  options: BacktestOptions,
  candidate: Candidate,
  cache = createStudyCache(),
  signal = new AbortController().signal,
): Trial {
  signal.throwIfAborted()
  const started = performance.now()
  try {
    const result = runBacktest(withParameters(options, candidate.values), { signal, series: cache })
    return {
      ...candidate,
      metrics: result.status === 'ok' ? result.metrics : undefined,
      error: result.invalidReason,
      elapsedMs: performance.now() - started,
    }
  } catch (error) {
    signal.throwIfAborted()
    return {
      ...candidate,
      error: error instanceof Error ? error.message : String(error),
      elapsedMs: performance.now() - started,
    }
  }
}

export function walkWindows(length: number, plan: WalkSpec) {
  const { training, testing, mode } = plan
  if (
    ![training, testing].every((value) => Number.isSafeInteger(value) && value >= 2) ||
    training + testing > length
  )
    throw Error('Supply enough candles for a training window and an unseen test window.')
  const result: { start: number; split: number; end: number }[] = []
  for (let split = training; split + testing <= length; split += testing)
    result.push({ start: mode === 'expanding' ? 0 : split - training, split, end: split + testing })
  if (result.length > 40) throw Error('Walk-forward testing supports up to 40 complete windows per run.')
  return result
}

export function runWalkForward(
  options: BacktestOptions,
  spec: SearchSpec,
  plan: WalkSpec,
  progress?: (completed: number, total: number) => void,
  signal = new AbortController().signal,
): WalkResult {
  const bars = options.bars
    .filter(
      (bar) =>
        (options.from === undefined || bar.timestamp >= options.from) &&
        (options.to === undefined || bar.timestamp <= options.to),
    )
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp)
  const schedule = walkWindows(bars.length, plan)
  const candidates = planSearch({ ...options, bars: bars.slice(0, plan.training) }, spec)
  if (
    schedule.reduce(
      (work, row) => work + (row.split - row.start) * candidates.length + (row.end - row.start),
      0,
    ) > maxResearchBarTrials
  )
    throw Error('Walk-forward work exceeds the candle simulation budget.')
  const windows: WindowResult[] = [],
    equity: EquityPoint[] = []
  let capital = options.startingCapital,
    done = 0
  const total = schedule.length * (candidates.length + 1)
  for (const { start, split, end } of schedule) {
    signal.throwIfAborted()
    const from = bars[start].timestamp,
      trainingTo = bars[split - 1].timestamp,
      testFrom = bars[split].timestamp,
      to = bars[end - 1].timestamp
    const training = {
      ...options,
      bars: bars.slice(start, split),
      from,
      to: trainingTo,
      tradeFrom: undefined,
    }
    const cache = createStudyCache()
    const trials = candidates.map((candidate) => {
      const trial = evaluateTrial(training, candidate, cache, signal)
      progress?.(++done, total)
      return trial
    })
    const best = rankTrials(trials, spec)[0]
    const window: WindowResult = { from, trainingTo, testFrom, to, equity: [] }
    if (best && capital > 0) {
      const selected = { id: best.id, values: best.values }
      const test = runBacktest(
        withParameters(
          {
            ...options,
            bars: bars.slice(start, end),
            from,
            to,
            tradeFrom: testFrom,
            startingCapital: capital,
          },
          selected.values,
        ),
        { signal },
      )
      if (test.status === 'invalid') throw Error(test.invalidReason)
      capital = test.metrics.endingEquity
      window.selected = selected
      window.training = best.metrics
      window.testing = test.metrics
      window.equity = test.equity.slice(0)
      equity.push(...test.equity)
    }
    windows.push(window)
    progress?.(++done, total)
  }
  const matched = windows.filter(({ training, testing }) => training && testing)
  const efficiency =
    plan.mode === 'rolling' && matched.length && plan.training === plan.testing
      ? matched.reduce((sum, row) => sum + row.training!.returnPct, 0)
      : 0
  return {
    windows,
    equity,
    endingCapital: capital,
    maxDrawdownPct: equity.length
      ? computeDrawdown([
          { time: equity[0].time, equity: options.startingCapital, balance: options.startingCapital },
          ...equity,
        ]).reduce((worst, point) => Math.max(worst, point.pct), 0)
      : undefined,
    efficiency:
      efficiency > 0
        ? matched.reduce((sum, row) => sum + row.testing!.returnPct, 0) / efficiency
        : undefined,
  }
}

export async function researchIdentity(options: BacktestOptions) {
  const datasets = Object.entries(options.scriptRequested ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))
  const bytes = new TextEncoder().encode(JSON.stringify([options.bars, options.funding, datasets]))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return {
    digest: Array.from(hash, (value) => value.toString(16).padStart(2, '0')).join(''),
    market: options.instrument.key,
    interval: options.interval,
    from: options.from,
    to: options.to,
    bars: options.bars.length,
    engine: simulationEngineVersion,
  }
}
