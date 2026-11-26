import { compile, runtimeVersion } from '../script/compiler'
import { validInput } from '../script/builtins'
import { isInterval } from '../market'
import { object } from '../script/library'
import { objectives, type SearchSpec, type Trial, type WalkResult, type WalkSpec } from './optimizer'
import type { DataIdentity } from './research-worker'
import { parseStrategyConfig } from './strategies'
import type { BacktestOptions } from './types'

export const researchKey = 'strategyResearch'
export const setupKey = 'strategyResearchSetup'
export interface ResearchSetup {
  search: SearchSpec
  walk?: WalkSpec
  concurrency: number
}
export interface ResearchRecord {
  format: 1
  id: string
  name: string
  created: number
  setup: ResearchSetup
  identity: DataIdentity
  runtime: string
  options: Omit<BacktestOptions, 'bars' | 'funding' | 'scriptRequested'>
  trials?: Trial[]
  walk?: WalkResult
}
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const integer = (value: unknown): value is number => number(value) && Number.isSafeInteger(value)
const string = (value: unknown): value is string => typeof value === 'string' && value.length <= 512
function scalar(value: unknown) {
  return number(value) || string(value) || typeof value === 'boolean'
}
function parameters(value: unknown) {
  return object(value) && Object.keys(value).length <= 32 && Object.values(value).every(scalar)
}
function metrics(value: unknown) {
  return (
    object(value) &&
    number(value.netProfit) &&
    integer(value.totalTrades) &&
    [
      value.returnPct,
      value.maxDrawdownPct,
      value.maxDrawdown,
      value.startingEquity,
      value.endingEquity,
      value.sharpe,
      value.sortino,
      value.winRate,
      value.profitFactor,
    ].every(number) &&
    typeof value.ratiosUnavailable === 'boolean' &&
    typeof value.profitFactorNoLoss === 'boolean'
  )
}
export function validResearchSetup(value: unknown): value is ResearchSetup {
  if (
    !object(value) ||
    !integer(value.concurrency) ||
    value.concurrency < 1 ||
    value.concurrency > 4 ||
    !object(value.search)
  )
    return false
  const search = value.search,
    walk = value.walk
  return (
    (search.method === 'grid' || search.method === 'random') &&
    integer(search.samples) &&
    search.samples >= 1 &&
    search.samples <= 800 &&
    integer(search.seed) &&
    integer(search.minimumTrades) &&
    search.minimumTrades >= 1 &&
    Array.isArray(search.objectives) &&
    search.objectives.length > 0 &&
    search.objectives.length <= 7 &&
    search.objectives.every((item) => string(item) && Object.hasOwn(objectives, item)) &&
    Array.isArray(search.axes) &&
    search.axes.length > 0 &&
    search.axes.length <= 8 &&
    search.axes.every(
      (axis) =>
        object(axis) &&
        string(axis.id) &&
        Array.isArray(axis.values) &&
        axis.values.length > 0 &&
        axis.values.length <= 400 &&
        axis.values.every(scalar),
    ) &&
    (walk === undefined ||
      (object(walk) &&
        (walk.mode === 'rolling' || walk.mode === 'expanding') &&
        integer(walk.training) &&
        walk.training >= 2 &&
        integer(walk.testing) &&
        walk.testing >= 2))
  )
}
function curve(value: unknown, limit: number) {
  return (
    Array.isArray(value) &&
    value.length <= limit &&
    value.every((point) => object(point) && number(point.time) && number(point.equity))
  )
}
export function validResearchRecord(value: unknown): value is ResearchRecord {
  if (
    !object(value) ||
    value.format !== 1 ||
    !string(value.id) ||
    !string(value.name) ||
    !number(value.created) ||
    !string(value.runtime) ||
    !validResearchSetup(value.setup) ||
    !object(value.identity) ||
    !string(value.identity.digest) ||
    !/^[a-f\d]{64}$/.test(value.identity.digest) ||
    !string(value.identity.market) ||
    !isInterval(value.identity.interval) ||
    !integer(value.identity.bars) ||
    !integer(value.identity.engine) ||
    !object(value.options) ||
    !object(value.options.config) ||
    !string(value.options.config.name) ||
    !parseStrategyConfig(value.options.config, 0) ||
    !object(value.options.instrument) ||
    !isInterval(value.options.interval) ||
    !number(value.options.startingCapital) ||
    value.options.startingCapital <= 0
  )
    return false
  if (value.options.script !== undefined) {
    const script = value.options.script
    if (
      !object(script) ||
      typeof script.source !== 'string' ||
      !string(script.documentId) ||
      !string(script.version) ||
      !parameters(script.inputs)
    )
      return false
    try {
      const program = compile(script.source)
      if (
        program.kind !== 'strategy' ||
        !Object.entries(script.inputs as object).every(([id, value]) => {
          const definition = program.inputs.find((input) => input.id === id)
          return definition && validInput(definition, value)
        })
      )
        return false
    } catch {
      return false
    }
  }
  if (value.trials !== undefined)
    return (
      value.walk === undefined &&
      Array.isArray(value.trials) &&
      value.trials.length <= 800 &&
      value.trials.every(
        (trial) =>
          object(trial) &&
          integer(trial.id) &&
          parameters(trial.values) &&
          number(trial.elapsedMs) &&
          (trial.metrics === undefined || metrics(trial.metrics)) &&
          (trial.error === undefined || string(trial.error)),
      )
    )
  const walk = value.walk
  return (
    object(walk) &&
    number(walk.endingCapital) &&
    (walk.maxDrawdownPct === undefined || (number(walk.maxDrawdownPct) && walk.maxDrawdownPct >= 0)) &&
    curve(walk.equity, 2000) &&
    Array.isArray(walk.windows) &&
    walk.windows.length <= 40 &&
    walk.windows.every(
      (window) =>
        object(window) &&
        [window.from, window.trainingTo, window.testFrom, window.to].every(number) &&
        curve(window.equity, 80) &&
        (window.training === undefined || metrics(window.training)) &&
        (window.testing === undefined || metrics(window.testing)) &&
        (window.selected === undefined ||
          (object(window.selected) &&
            integer(window.selected.id) &&
            parameters(window.selected.values))),
    )
  )
}
function sample<T>(items: T[], maximum: number) {
  if (items.length <= maximum) return items
  return Array.from(
    { length: maximum },
    (_, index) => items[Math.round((index * (items.length - 1)) / (maximum - 1))],
  )
}
export function researchRecord(
  options: BacktestOptions,
  setup: ResearchSetup,
  identity: DataIdentity,
  result: { trials: Trial[] } | { walk: WalkResult },
): ResearchRecord {
  const { bars, funding, scriptRequested, ...configuration } = options
  return {
    format: 1,
    id: crypto.randomUUID(),
    name: options.config.name,
    created: Date.now(),
    runtime: runtimeVersion,
    setup,
    identity,
    options: configuration,
    ...('trials' in result
      ? { trials: result.trials }
      : {
          walk: {
            ...result.walk,
            equity: sample(result.walk.equity, 2000),
            windows: result.walk.windows.map((window) => ({
              ...window,
              equity: sample(window.equity, 80),
            })),
          },
        }),
  }
}
