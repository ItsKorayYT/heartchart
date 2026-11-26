/**
 * Preset strategy library, configuration validation and storage helpers.
 *
 * Everything here is pure: no clock is read unless a `now` argument is passed,
 * no network or DOM API is touched, and every exported constructor returns a
 * deep-copied value so two visual-builder sessions can never mutate one another.
 *
 * The visual builder edits `StrategyConfig` values and the backtester consumes
 * exactly the same shape, so this module is the single source of truth for:
 *  - which indicator parameters the UI must expose (`refParams`),
 *  - the presets offered by "Load preset",
 *  - validation shared by the builder and the Run button,
 *  - the compact saved-run copy (`trimBacktestResult`) and its restore path.
 */
import { validTrace } from '../script/backtest'
import { computeDrawdown } from './metrics'
import type {
  BacktestMetrics,
  BacktestResult,
  BacktestTrade,
  Condition,
  ConditionGroup,
  ConditionOperator,
  IndicatorId,
  IndicatorRef,
  MonthlyReturn,
  PositionSizing,
  PriceSourceKind,
  ReturnBucket,
  SessionFilter,
  StrategyConfig,
  StrategyDirection,
} from './types'
import type { EquityPoint } from '../trading/types'
import type { Interval } from '../market'
import type { AccountCurrency } from '../trading/types'

// ---------------------------------------------------------------------------
// Indicator vocabulary
// ---------------------------------------------------------------------------

export const indicatorIds: IndicatorId[] = [
  'price',
  'sma',
  'ema',
  'rsi',
  'macd',
  'bollinger',
  'atr',
  'supertrend',
  'donchian',
  'vwap',
  'volume',
  'volumeSma',
]

export const indicatorLabels: Record<IndicatorId, string> = {
  price: 'Price',
  sma: 'SMA',
  ema: 'EMA',
  rsi: 'RSI',
  macd: 'MACD',
  bollinger: 'Bollinger bands',
  atr: 'ATR',
  supertrend: 'Supertrend',
  donchian: 'Donchian channel',
  vwap: 'VWAP',
  volume: 'Volume',
  volumeSma: 'Volume SMA',
}

/** Editable `IndicatorRef` fields per indicator id, in display order. */
export type RefParam =
  | 'period'
  | 'source'
  | 'fast'
  | 'slow'
  | 'signal'
  | 'multiplier'
  | 'band'
  | 'line'
  | 'channel'
  | 'anchor'

export const refParams: Record<IndicatorId, RefParam[]> = {
  price: ['source'],
  sma: ['period', 'source'],
  ema: ['period', 'source'],
  rsi: ['period', 'source'],
  macd: ['fast', 'slow', 'signal', 'line', 'source'],
  bollinger: ['period', 'multiplier', 'band', 'source'],
  atr: ['period'],
  supertrend: ['period', 'multiplier'],
  donchian: ['period', 'channel'],
  vwap: ['anchor', 'period'],
  volume: [],
  volumeSma: ['period'],
}

/** Engine defaults, repeated here so the builder can seed valid controls. */
export const indicatorDefaults: Record<IndicatorId, IndicatorRef> = {
  price: { id: 'price', source: 'close' },
  sma: { id: 'sma', period: 20, source: 'close' },
  ema: { id: 'ema', period: 20, source: 'close' },
  rsi: { id: 'rsi', period: 14, source: 'close' },
  macd: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'macd', source: 'close' },
  bollinger: { id: 'bollinger', period: 20, multiplier: 2, band: 'upper', source: 'close' },
  atr: { id: 'atr', period: 14 },
  supertrend: { id: 'supertrend', period: 10, multiplier: 3 },
  donchian: { id: 'donchian', period: 20, channel: 'upper' },
  vwap: { id: 'vwap', anchor: 'session', period: 20 },
  volume: { id: 'volume' },
  volumeSma: { id: 'volumeSma', period: 20 },
}

export const priceSources: PriceSourceKind[] = ['open', 'high', 'low', 'close', 'hl2', 'hlc3']

export const sourceLabels: Record<PriceSourceKind, string> = {
  open: 'Open',
  high: 'High',
  low: 'Low',
  close: 'Close',
  hl2: 'HL2',
  hlc3: 'HLC3',
}

export const operatorLabels: Record<ConditionOperator, string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  crossAbove: 'crosses above',
  crossBelow: 'crosses below',
  rising: 'rising',
  falling: 'falling',
}

export const conditionOperators: ConditionOperator[] = [
  'gt',
  'gte',
  'lt',
  'lte',
  'crossAbove',
  'crossBelow',
  'rising',
  'falling',
]

export const bandLabels: Record<NonNullable<IndicatorRef['band']>, string> = {
  upper: 'Upper band',
  middle: 'Middle band',
  lower: 'Lower band',
  width: 'Width %',
  percentB: '%B',
}

export const lineLabels: Record<NonNullable<IndicatorRef['line']>, string> = {
  macd: 'MACD line',
  signal: 'Signal line',
  histogram: 'Histogram',
}

export const channelLabels: Record<NonNullable<IndicatorRef['channel']>, string> = {
  upper: 'Upper channel',
  middle: 'Middle channel',
  lower: 'Lower channel',
}

export const anchorLabels: Record<NonNullable<IndicatorRef['anchor']>, string> = {
  session: 'Session (UTC day)',
  rolling: 'Rolling window',
}

export const directionLabels: Record<StrategyDirection, string> = {
  long: 'Long only',
  short: 'Short only',
  both: 'Long and short',
}

export const sizingLabels: Record<PositionSizing['mode'], string> = {
  fixedNotional: 'Fixed notional',
  percentEquity: '% of equity',
  fixedQty: 'Fixed quantity',
}

export const sizingModes: PositionSizing['mode'][] = [
  'percentEquity',
  'fixedNotional',
  'fixedQty',
]

export const sessionModeLabels: Record<SessionFilter['mode'], string> = {
  any: 'Any time',
  weekdays: 'Weekdays',
  custom: 'Custom UTC minutes',
}

export const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** A fresh, deep-copied default reference for an indicator id. */
export function defaultIndicatorRef(id: IndicatorId): IndicatorRef {
  return { ...indicatorDefaults[id] }
}

// ---------------------------------------------------------------------------
// Id generation
// ---------------------------------------------------------------------------

let idCounter = 0

function nextId(prefix: string) {
  idCounter += 1
  return `${prefix}-${idCounter}-${Math.random().toString(36).slice(2, 7)}`
}

/** Stable-enough unique id for a strategy (crypto when available). */
export function newStrategyId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
      return crypto.randomUUID()
  } catch {
    /* Fall through to the counter form. */
  }
  return nextId('strategy')
}

// ---------------------------------------------------------------------------
// Condition / group construction
// ---------------------------------------------------------------------------

export function createCondition(overrides: Partial<Condition> = {}): Condition {
  return {
    id: nextId('condition'),
    left: defaultIndicatorRef('price'),
    operator: 'gt',
    value: 0,
    ...overrides,
  }
}

export function createGroup(
  logic: ConditionGroup['logic'] = 'all',
  conditions: Condition[] = [],
  groups: ConditionGroup[] = [],
): ConditionGroup {
  return { logic, conditions, groups }
}

/** True when a group holds no conditions and no nested groups at all. */
export function groupIsEmpty(group: ConditionGroup): boolean {
  return (group.conditions?.length ?? 0) === 0 && (group.groups?.length ?? 0) === 0
}

/** True when any condition exists anywhere in the tree. */
export function groupHasCondition(group: ConditionGroup): boolean {
  if ((group.conditions ?? []).length > 0) return true
  return (group.groups ?? []).some(groupHasCondition)
}

/** Number of condition leaves in a tree (used for "N conditions" badges). */
export function countConditions(group: ConditionGroup): number {
  return (
    (group.conditions ?? []).length +
    (group.groups ?? []).reduce((total, nested) => total + countConditions(nested), 0)
  )
}

/** Deep copy with fresh condition ids so edits never alias a stored value. */
export function cloneGroup(group: ConditionGroup): ConditionGroup {
  return {
    logic: group.logic === 'any' ? 'any' : 'all',
    conditions: (group.conditions ?? []).map((condition) => ({
      id: nextId('condition'),
      left: { ...condition.left },
      operator: condition.operator,
      ...(condition.right ? { right: { ...condition.right } } : {}),
      ...(typeof condition.value === 'number' && Number.isFinite(condition.value)
        ? { value: condition.value }
        : {}),
    })),
    groups: (group.groups ?? []).map(cloneGroup),
  }
}

export function cloneSession(session: SessionFilter | undefined): SessionFilter | undefined {
  if (!session) return undefined
  return {
    mode: session.mode,
    ...(session.weekdays ? { weekdays: [...session.weekdays] } : {}),
    ...(typeof session.startMinute === 'number' ? { startMinute: session.startMinute } : {}),
    ...(typeof session.endMinute === 'number' ? { endMinute: session.endMinute } : {}),
  }
}

// ---------------------------------------------------------------------------
// Strategy construction
// ---------------------------------------------------------------------------

/** Blank strategy used by "New": one obvious starter entry condition. */
export function createStrategy(overrides: Partial<StrategyConfig> = {}, now = Date.now()): StrategyConfig {
  return {
    id: newStrategyId(),
    name: 'Untitled strategy',
    notes: '',
    direction: 'long',
    entry: createGroup('all', [
      createCondition({
        left: defaultIndicatorRef('price'),
        operator: 'crossAbove',
        right: defaultIndicatorRef('ema'),
      }),
    ]),
    exit: createGroup('all'),
    positionSizing: { mode: 'percentEquity', value: 100 },
    leverage: 1,
    maxPositions: 1,
    warmup: 20,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

/** Deep copy of a strategy with a new id and fresh condition ids. */
export function cloneStrategy(strategy: StrategyConfig, now = Date.now()): StrategyConfig {
  return {
    ...strategy,
    id: newStrategyId(),
    name: `${strategy.name || 'Strategy'} copy`,
    entry: cloneGroup(strategy.entry),
    exit: cloneGroup(strategy.exit),
    positionSizing: { ...strategy.positionSizing },
    session: cloneSession(strategy.session),
    createdAt: now,
    updatedAt: now,
  }
}

// ---------------------------------------------------------------------------
// Preset library
// ---------------------------------------------------------------------------

export type PresetConfig = Pick<
  StrategyConfig,
  | 'direction'
  | 'entry'
  | 'exit'
  | 'positionSizing'
  | 'leverage'
  | 'maxPositions'
  | 'warmup'
  | 'stopLossPct'
  | 'takeProfitPct'
  | 'session'
>

export interface StrategyPreset {
  id: string
  name: string
  /** One-line explanation shown in the preset list. */
  summary: string
  notes: string
  config: PresetConfig
}

const percentEquity = (value = 100): PositionSizing => ({ mode: 'percentEquity', value })

function emaRef(period: number): IndicatorRef {
  return { id: 'ema', period, source: 'close' }
}

function priceRef(): IndicatorRef {
  return { id: 'price', source: 'close' }
}

const presets: StrategyPreset[] = [
  {
    id: 'ema-crossover',
    name: 'EMA crossover',
    summary: 'Fast EMA crossing a slow EMA, classic trend following.',
    notes:
      'Entry when the 9 EMA crosses above the 21 EMA, exit on the opposite cross. Stop and target are percentage based, so position sizing decides the risk per trade.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({ left: emaRef(9), operator: 'crossAbove', right: emaRef(21) }),
      ]),
      exit: createGroup('all', [
        createCondition({ left: emaRef(9), operator: 'crossBelow', right: emaRef(21) }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 21,
      stopLossPct: 2,
      takeProfitPct: 6,
    },
  },
  {
    id: 'rsi-levels',
    name: 'RSI overbought / oversold',
    summary: 'Buys the 30 oversold cross and exits on the 70 overbought cross.',
    notes:
      'Mean-reversion preset. Wilder RSI(14) crossing back below 30 opens the long, crossing above 70 closes it. Works best on ranging markets.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({ left: { id: 'rsi', period: 14, source: 'close' }, operator: 'crossBelow', value: 30 }),
      ]),
      exit: createGroup('all', [
        createCondition({ left: { id: 'rsi', period: 14, source: 'close' }, operator: 'crossAbove', value: 70 }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 15,
      stopLossPct: 3,
      takeProfitPct: 8,
    },
  },
  {
    id: 'macd-crossover',
    name: 'MACD crossover',
    summary: 'MACD line crossing its signal line, momentum following.',
    notes:
      'Entry when the MACD line crosses above the signal line, exit on the opposite cross. Slow length 26 and signal 9 mean the strategy needs a longer warmup.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({
          left: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'macd', source: 'close' },
          operator: 'crossAbove',
          right: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'signal', source: 'close' },
        }),
      ]),
      exit: createGroup('all', [
        createCondition({
          left: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'macd', source: 'close' },
          operator: 'crossBelow',
          right: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'signal', source: 'close' },
        }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 35,
      stopLossPct: 2.5,
      takeProfitPct: 7,
    },
  },
  {
    id: 'bollinger-breakout',
    name: 'Bollinger breakout',
    summary: 'Close breaking the upper band, exiting at the middle band.',
    notes:
      'Volatility breakout preset. A close crossing above the upper Bollinger band is an entry; crossing back below the middle band is the exit.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({
          left: priceRef(),
          operator: 'crossAbove',
          right: { id: 'bollinger', period: 20, multiplier: 2, band: 'upper', source: 'close' },
        }),
      ]),
      exit: createGroup('all', [
        createCondition({
          left: priceRef(),
          operator: 'crossBelow',
          right: { id: 'bollinger', period: 20, multiplier: 2, band: 'middle', source: 'close' },
        }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 21,
      stopLossPct: 2,
      takeProfitPct: 5,
    },
  },
  {
    id: 'supertrend-reversal',
    name: 'Supertrend reversal',
    summary: 'Trades the ATR Supertrend direction flip.',
    notes:
      'The Supertrend direction series is +1 in an up trend and -1 in a down trend. The reversal preset enters when the direction flips positive and exits when it flips negative.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({
          left: { id: 'supertrend', period: 10, multiplier: 3 },
          operator: 'crossAbove',
          value: 0,
        }),
      ]),
      exit: createGroup('all', [
        createCondition({
          left: { id: 'supertrend', period: 10, multiplier: 3 },
          operator: 'crossBelow',
          value: 0,
        }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 12,
      stopLossPct: 3,
      takeProfitPct: 9,
    },
  },
  {
    id: 'donchian-breakout',
    name: 'Donchian breakout',
    summary: 'Close above the 20-bar high, exiting at the 20-bar low.',
    notes:
      'Turtle-style channel breakout. Uses the Donchian upper channel for entries and the lower channel for exits; no interpolation is applied to the channel.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({
          left: priceRef(),
          operator: 'crossAbove',
          right: { id: 'donchian', period: 20, channel: 'upper' },
        }),
      ]),
      exit: createGroup('all', [
        createCondition({
          left: priceRef(),
          operator: 'crossBelow',
          right: { id: 'donchian', period: 20, channel: 'lower' },
        }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 21,
      stopLossPct: 2.5,
      takeProfitPct: 7,
    },
  },
  {
    id: 'vwap-crossover',
    name: 'VWAP crossover',
    summary: 'Price crossing the UTC session VWAP.',
    notes:
      'Session VWAP resets at each UTC day, so the signal is time-zone independent. Needs a feed with real traded volume; without volume the VWAP series is unavailable and the preset cannot trade.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({
          left: priceRef(),
          operator: 'crossAbove',
          right: { id: 'vwap', anchor: 'session', period: 20 },
        }),
      ]),
      exit: createGroup('all', [
        createCondition({
          left: priceRef(),
          operator: 'crossBelow',
          right: { id: 'vwap', anchor: 'session', period: 20 },
        }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 5,
      stopLossPct: 1.5,
      takeProfitPct: 4,
    },
  },
  {
    id: 'volume-threshold',
    name: 'Volume threshold',
    summary: 'Volume above its 20-bar average with price above the 50 EMA.',
    notes:
      'Relative volume filter: a candle trading above the 20-bar average volume while price holds above the 50 EMA. Exits when price closes below the 50 EMA. Volume indicators stay unavailable on feeds that report no volume.',
    config: {
      direction: 'long',
      entry: createGroup('all', [
        createCondition({
          left: { id: 'volume' },
          operator: 'gt',
          right: { id: 'volumeSma', period: 20 },
        }),
        createCondition({
          left: priceRef(),
          operator: 'gt',
          right: emaRef(50),
        }),
      ]),
      exit: createGroup('all', [
        createCondition({ left: priceRef(), operator: 'crossBelow', right: emaRef(50) }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 51,
      stopLossPct: 2,
      takeProfitPct: 6,
    },
  },
  {
    id: 'combined-confluence',
    name: 'Trend + momentum confluence',
    summary: 'Two independent entry setups OR-ed together, with a nested AND.',
    notes:
      'Demonstrates nested groups: the entry is (EMA cross AND RSI > 50) OR (MACD cross AND volume expansion). The exit is the EMA cross back down.',
    config: {
      direction: 'long',
      entry: {
        logic: 'any',
        conditions: [],
        groups: [
          {
            logic: 'all',
            conditions: [
              createCondition({ left: emaRef(9), operator: 'crossAbove', right: emaRef(21) }),
              createCondition({ left: { id: 'rsi', period: 14, source: 'close' }, operator: 'gt', value: 50 }),
            ],
          },
          {
            logic: 'all',
            conditions: [
              createCondition({
                left: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'macd', source: 'close' },
                operator: 'crossAbove',
                right: { id: 'macd', fast: 12, slow: 26, signal: 9, line: 'signal', source: 'close' },
              }),
              createCondition({ left: { id: 'volume' }, operator: 'gt', right: { id: 'volumeSma', period: 20 } }),
            ],
          },
        ],
      },
      exit: createGroup('all', [
        createCondition({ left: emaRef(9), operator: 'crossBelow', right: emaRef(21) }),
      ]),
      positionSizing: percentEquity(),
      leverage: 1,
      maxPositions: 1,
      warmup: 35,
      stopLossPct: 2,
      takeProfitPct: 8,
    },
  },
]

/** All presets offered by the tester, in display order. */
export const strategyPresets: StrategyPreset[] = presets

export function findPreset(id: string): StrategyPreset | undefined {
  return strategyPresets.find((preset) => preset.id === id)
}

/** Materialises a preset into an editable strategy with fresh ids. */
export function presetStrategy(id: string, now = Date.now()): StrategyConfig | undefined {
  const preset = findPreset(id)
  if (!preset) return undefined
  return {
    id: newStrategyId(),
    name: preset.name,
    notes: preset.notes,
    ...preset.config,
    entry: cloneGroup(preset.config.entry),
    exit: cloneGroup(preset.config.exit),
    positionSizing: { ...preset.config.positionSizing },
    session: cloneSession(preset.config.session),
    createdAt: now,
    updatedAt: now,
  }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export interface StrategyLimits {
  /** Instrument maximum leverage; defaults to the engine fallback (100). */
  maxLeverage?: number
  /** True for spot markets, where leverage is fixed at 1x. */
  spot?: boolean
}

export interface StrategyValidation {
  ok: boolean
  errors: string[]
  fields: Partial<
    Record<'name' | 'warmup' | 'positionSizing' | 'leverage' | 'maxPositions' | 'stops' | 'session' | 'entry' | 'exit', string>
  >
}

/** Highest warmup the builder accepts, in bars. */
export const maxWarmup = 5000

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
}

function validMultiplier(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Problems with one indicator reference, in plain English. */
function refIssues(ref: IndicatorRef | undefined, label: string): string[] {
  if (!ref) return [`${label} is missing an indicator.`]
  if (!indicatorIds.includes(ref.id)) return [`${label} uses an unsupported indicator.`]
  const params = refParams[ref.id]
  const issues: string[] = []
  if (params.includes('period') && !positiveInteger(ref.period))
    issues.push(`${label} needs a positive whole period.`)
  if (ref.id === 'macd') {
    if (!positiveInteger(ref.fast)) issues.push(`${label} needs a positive whole fast length.`)
    if (!positiveInteger(ref.slow)) issues.push(`${label} needs a positive whole slow length.`)
    if (!positiveInteger(ref.signal)) issues.push(`${label} needs a positive whole signal length.`)
    if (positiveInteger(ref.fast) && positiveInteger(ref.slow) && ref.fast >= ref.slow)
      issues.push(`${label} fast length must be shorter than the slow length.`)
  }
  if (params.includes('multiplier') && !validMultiplier(ref.multiplier))
    issues.push(`${label} needs a positive multiplier.`)
  if (params.includes('source') && ref.source !== undefined && !priceSources.includes(ref.source))
    issues.push(`${label} uses an unknown price source.`)
  return issues
}

function conditionIssues(condition: Condition, label: string): string[] {
  const issues = refIssues(condition.left, label)
  if (!conditionOperators.includes(condition.operator))
    issues.push(`${label} has an unknown operator.`)
  if (condition.operator === 'rising' || condition.operator === 'falling') return issues
  if (condition.right) issues.push(...refIssues(condition.right, `${label} right side`))
  else if (!finiteNumber(condition.value)) issues.push(`${label} needs a numeric comparison value.`)
  return issues
}

function groupIssues(group: ConditionGroup, label: string, issues: string[]) {
  const conditions = group.conditions ?? []
  const groups = group.groups ?? []
  if (conditions.length === 0 && groups.length === 0) {
    issues.push(`${label} is empty.`)
    return
  }
  conditions.forEach((condition, index) => {
    issues.push(...conditionIssues(condition, `${label} condition ${index + 1}`))
  })
  groups.forEach((nested, index) => {
    if (groupIsEmpty(nested)) {
      issues.push(
        `${label} nested group ${index + 1} is empty, so the whole group can never match.`,
      )
      return
    }
    groupIssues(nested, `${label} nested group ${index + 1}`, issues)
  })
}

/**
 * Validates a strategy before a run.
 *
 * The entry group must contain at least one real condition; an empty exit group
 * is legitimate (hold until a protective exit or the end of the data).
 */
export function validateStrategy(
  config: StrategyConfig,
  limits: StrategyLimits = {},
): StrategyValidation {
  const fields: StrategyValidation['fields'] = {}
  const errors: string[] = []

  if (!config.name || !config.name.trim()) {
    fields.name = 'Give the strategy a name.'
    errors.push(fields.name)
  }

  if (!Number.isInteger(config.warmup) || config.warmup < 0) {
    fields.warmup = 'Warmup must be a whole number of bars (0 or more).'
    errors.push(fields.warmup)
  } else if (config.warmup > maxWarmup) {
    fields.warmup = `Warmup is capped at ${maxWarmup} bars.`
    errors.push(fields.warmup)
  }

  const sizing = config.positionSizing
  if (!sizing || !sizingModes.includes(sizing.mode)) {
    fields.positionSizing = 'Choose a position sizing mode.'
    errors.push(fields.positionSizing)
  } else if (!finiteNumber(sizing.value) || sizing.value <= 0) {
    fields.positionSizing = 'Position sizing value must be greater than zero.'
    errors.push(fields.positionSizing)
  }

  const maxLeverage =
    finiteNumber(limits.maxLeverage) && (limits.maxLeverage as number) > 0
      ? Math.floor(limits.maxLeverage as number)
      : 100
  if (!finiteNumber(config.leverage) || config.leverage < 1) {
    fields.leverage = 'Leverage must be at least 1x.'
    errors.push(fields.leverage)
  } else if (limits.spot && config.leverage !== 1) {
    fields.leverage = 'Spot markets always use 1x leverage.'
    errors.push(fields.leverage)
  } else if (config.leverage > maxLeverage) {
    fields.leverage = `Leverage cannot exceed the instrument maximum of ${maxLeverage}x.`
    errors.push(fields.leverage)
  }

  if (!Number.isInteger(config.maxPositions) || config.maxPositions < 1) {
    fields.maxPositions = 'Maximum positions must be a whole number of at least 1.'
    errors.push(fields.maxPositions)
  }

  const stop = config.stopLossPct
  const target = config.takeProfitPct
  const invalidStop = stop !== undefined && (!finiteNumber(stop) || stop < 0 || stop > 100)
  const invalidTarget = target !== undefined && (!finiteNumber(target) || target < 0 || target > 1000)
  if (invalidStop || invalidTarget) {
    fields.stops = invalidStop
      ? 'Stop loss must be between 0 and 100% (0 disables it).'
      : 'Take profit must be between 0 and 1000% (0 disables it).'
    errors.push(fields.stops)
  }

  const session = config.session
  if (session && session.mode === 'custom') {
    const start = session.startMinute
    const end = session.endMinute
    if (start === undefined || end === undefined) {
      fields.session = 'Custom sessions need a start and an end minute (UTC).'
      errors.push(fields.session)
    } else if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start > 1439 ||
      end < 0 ||
      end > 1439
    ) {
      fields.session = 'Session minutes must be whole numbers between 0 and 1439.'
      errors.push(fields.session)
    }
  }

  const entryIssues: string[] = []
  if (!groupHasCondition(config.entry))
    entryIssues.push('Add at least one non-empty entry condition before running.')
  else groupIssues(config.entry, 'Entry', entryIssues)
  if (entryIssues.length) {
    fields.entry = entryIssues[0]
    errors.push(...entryIssues)
  }

  const exitIssues: string[] = []
  if (!groupIsEmpty(config.exit)) groupIssues(config.exit, 'Exit', exitIssues)
  if (exitIssues.length) {
    fields.exit = exitIssues[0]
    errors.push(...exitIssues)
  }

  if (config.direction === 'both' && config.shortEntry && !limits.spot) {
    if (!groupHasCondition(config.shortEntry)) errors.push('Add a short entry condition.')
    else groupIssues(config.shortEntry, 'Short entry', errors)
    if (config.shortExit && !groupIsEmpty(config.shortExit)) groupIssues(config.shortExit, 'Short exit', errors)
  }
  return { ok: errors.length === 0, errors, fields }
}

// ---------------------------------------------------------------------------
// Parsing untrusted storage (localStorage / backups)
// ---------------------------------------------------------------------------

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function integerOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) ? value : fallback
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): T | undefined {
  return typeof value === 'string' && (options as readonly string[]).includes(value)
    ? (value as T)
    : undefined
}

export function parseIndicatorRef(value: unknown, fallbackId: IndicatorId = 'price'): IndicatorRef | undefined {
  if (!record(value)) return undefined
  const id = oneOf(value.id, indicatorIds) ?? fallbackId
  const ref: IndicatorRef = { id }
  if (finiteNumber(value.period)) ref.period = Math.floor(value.period)
  if (finiteNumber(value.fast)) ref.fast = Math.floor(value.fast)
  if (finiteNumber(value.slow)) ref.slow = Math.floor(value.slow)
  if (finiteNumber(value.signal)) ref.signal = Math.floor(value.signal)
  if (finiteNumber(value.multiplier)) ref.multiplier = value.multiplier
  const source = oneOf(value.source, priceSources)
  if (source) ref.source = source
  const band = oneOf(value.band, ['upper', 'middle', 'lower', 'width', 'percentB'] as const)
  if (band) ref.band = band
  const line = oneOf(value.line, ['macd', 'signal', 'histogram'] as const)
  if (line) ref.line = line
  const channel = oneOf(value.channel, ['upper', 'middle', 'lower'] as const)
  if (channel) ref.channel = channel
  const anchor = oneOf(value.anchor, ['session', 'rolling'] as const)
  if (anchor) ref.anchor = anchor
  return ref
}

export function parseCondition(value: unknown): Condition | undefined {
  if (!record(value)) return undefined
  const left = parseIndicatorRef(value.left)
  if (!left) return undefined
  const operator = oneOf(value.operator, conditionOperators) ?? 'gt'
  const right = parseIndicatorRef(value.right)
  const condition: Condition = { id: text(value.id) || nextId('condition'), left, operator }
  if (right) condition.right = right
  else if (finiteNumber(value.value)) condition.value = value.value
  else if (operator !== 'rising' && operator !== 'falling') condition.value = 0
  return condition
}

export function parseConditionGroup(value: unknown): ConditionGroup {
  if (!record(value)) return createGroup('all')
  const conditions = Array.isArray(value.conditions)
    ? value.conditions
        .map(parseCondition)
        .filter((condition): condition is Condition => !!condition)
    : []
  const groups = Array.isArray(value.groups)
    ? value.groups.map(parseConditionGroup).filter((group) => !groupIsEmpty(group))
    : []
  return {
    logic: value.logic === 'any' ? 'any' : 'all',
    conditions,
    groups,
  }
}

export function parseSession(value: unknown): SessionFilter | undefined {
  if (!record(value)) return undefined
  const mode = oneOf(value.mode, ['any', 'weekdays', 'custom'] as const)
  if (!mode) return undefined
  const session: SessionFilter = { mode }
  if (Array.isArray(value.weekdays))
    session.weekdays = value.weekdays
      .filter((day): day is number => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6)
      .map((day) => day)
  if (Number.isInteger(value.startMinute)) session.startMinute = value.startMinute as number
  if (Number.isInteger(value.endMinute)) session.endMinute = value.endMinute as number
  return session
}

function parseSizing(value: unknown): PositionSizing {
  if (record(value)) {
    const mode = oneOf(value.mode, ['fixedNotional', 'percentEquity', 'fixedQty'] as const)
    if (mode) return { mode, value: numberOr(value.value, mode === 'percentEquity' ? 100 : 1) }
  }
  return { mode: 'percentEquity', value: 100 }
}

/**
 * Restores a strategy from untrusted storage or a backup.
 *
 * Anything unreadable is dropped (never repaired into a different strategy):
 * malformed conditions are removed, groups keep their logic, and numeric fields
 * fall back to safe defaults.
 */
export function parseStrategyConfig(value: unknown, now = Date.now()): StrategyConfig | undefined {
  if (!record(value)) return undefined
  const id = text(value.id)
  if (!id) return undefined
  const name = text(value.name).trim()
  const direction = oneOf(value.direction, ['long', 'short', 'both'] as const) ?? 'long'
  const stopLossPct = finiteNumber(value.stopLossPct)
    ? Math.max(0, Math.min(100, value.stopLossPct))
    : undefined
  const takeProfitPct = finiteNumber(value.takeProfitPct)
    ? Math.max(0, Math.min(1000, value.takeProfitPct))
    : undefined
  return {
    id,
    name: name || 'Untitled strategy',
    notes: text(value.notes),
    direction,
    entry: parseConditionGroup(value.entry),
    exit: parseConditionGroup(value.exit),
    shortEntry: record(value.shortEntry) ? parseConditionGroup(value.shortEntry) : undefined,
    shortExit: record(value.shortExit) ? parseConditionGroup(value.shortExit) : undefined,
    reversal: oneOf(value.reversal, ['flat', 'reverse'] as const),
    ...(stopLossPct !== undefined ? { stopLossPct } : {}),
    ...(takeProfitPct !== undefined ? { takeProfitPct } : {}),
    positionSizing: parseSizing(value.positionSizing),
    leverage: Math.max(1, integerOr(value.leverage, 1)),
    maxPositions: Math.max(1, integerOr(value.maxPositions, 1)),
    session: parseSession(value.session),
    warmup: Math.max(0, integerOr(value.warmup, 0)),
    createdAt: numberOr(value.createdAt, now),
    updatedAt: numberOr(value.updatedAt, now),
  }
}

/** Parses a stored strategy list, dropping duplicates and unusable records. */
export function parseStrategies(value: unknown): StrategyConfig[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const strategies: StrategyConfig[] = []
  for (const entry of value) {
    const strategy = parseStrategyConfig(entry)
    if (!strategy || seen.has(strategy.id)) continue
    seen.add(strategy.id)
    strategies.push(strategy)
  }
  return strategies
}

// ---------------------------------------------------------------------------
// Trade CSV export
// ---------------------------------------------------------------------------

export const tradeCsvHeader = [
  'id',
  'instrument',
  'side',
  'entry_time',
  'exit_time',
  'entry_price',
  'exit_price',
  'qty',
  'notional',
  'leverage',
  'pnl',
  'pnl_pct',
  'fees',
  'funding',
  'duration_ms',
  'exit_reason',
  'mae_pct',
  'mfe_pct',
].join(',')

function csvCell(value: string | number) {
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

/** CSV of the realised trade history; times are ISO-8601 UTC. */
export function tradesToCsv(trades: readonly BacktestTrade[]): string {
  const rows = trades.map((trade) =>
    [
      csvCell(trade.id),
      csvCell(trade.instrumentDisplay),
      csvCell(trade.side),
      csvCell(new Date(trade.entryTime).toISOString()),
      csvCell(new Date(trade.exitTime).toISOString()),
      trade.entryPrice,
      trade.exitPrice,
      trade.qty,
      trade.notional,
      trade.leverage,
      trade.pnl,
      trade.pnlPct,
      trade.fees,
      trade.funding,
      trade.durationMs,
      csvCell(trade.exitReason),
      trade.maePct,
      trade.mfePct,
    ].join(','),
  )
  return [tradeCsvHeader, ...rows].join('\n')
}

// ---------------------------------------------------------------------------
// Saved backtest runs
// ---------------------------------------------------------------------------

/** Equity samples kept in a saved run (full result keeps everything). */
export const savedEquityCap = 1000
/** Trades kept in a saved run (full result keeps everything). */
export const savedTradesCap = 2000

/**
 * Compact copy of a run persisted to localStorage.
 *
 * The headline metrics are stored verbatim; the equity curve and trade list are
 * capped so a long run cannot exhaust the storage budget. Charts and exports use
 * the full in-memory result until the page is reloaded.
 */
export interface SavedBacktestRun {
  id: string
  strategyId: string
  strategyName: string
  instrumentKey: string
  instrumentDisplay: string
  interval: Interval
  currency: AccountCurrency
  from: number
  to: number
  bars: number
  createdAt: number
  metrics: BacktestMetrics
  equity: EquityPoint[]
  trades: BacktestTrade[]
  monthlyReturns: MonthlyReturn[]
  returnDistribution: ReturnBucket[]
  warnings: string[]
  assumptions: string[]
  /** `ok` for a simulated run, `invalid` when the configuration was refused. */
  status: 'ok' | 'invalid'
  invalidReason?: string
  script?: BacktestResult['script']
  /** Simulation engine version that produced the numbers (1 = legacy). */
  engineVersion?: number
  /** True when verified funding history was actually applied. */
  fundingSimulated?: boolean
}

/** Evenly downsamples a list to at most `cap` entries, keeping both ends. */
function capPoints<T>(items: readonly T[], cap: number): T[] {
  if (items.length <= cap) return items.slice()
  const step = (items.length - 1) / (cap - 1)
  const out: T[] = []
  for (let index = 0; index < cap; index += 1) out.push(items[Math.round(index * step)])
  out[0] = items[0]
  out[cap - 1] = items[items.length - 1]
  return out
}

export function trimBacktestResult(result: BacktestResult): SavedBacktestRun {
  return {
    id: result.id,
    strategyId: result.strategyId,
    strategyName: result.strategyName,
    instrumentKey: result.instrumentKey,
    instrumentDisplay: result.instrumentDisplay,
    interval: result.interval,
    currency: result.currency,
    from: result.from,
    to: result.to,
    bars: result.bars,
    createdAt: result.createdAt,
    metrics: { ...result.metrics },
    equity: capPoints(result.equity, savedEquityCap),
    // Trades are kept in chronological order; metrics are stored verbatim so the
    // headline numbers stay correct even when the list is capped.
    trades: result.trades.slice(0, savedTradesCap),
    monthlyReturns: result.monthlyReturns.map((entry) => ({ ...entry })),
    returnDistribution: result.returnDistribution.map((entry) => ({ ...entry })),
    warnings: [...result.warnings],
    assumptions: [...result.assumptions],
    status: result.status,
    invalidReason: result.invalidReason,
    engineVersion: result.engineVersion ?? 1,
    ...(result.script ? { script: result.script } : {}),
    fundingSimulated: result.fundingSimulated === true,
  }
}

const metricKeys: (keyof BacktestMetrics)[] = [
  'startingEquity',
  'endingEquity',
  'netProfit',
  'returnPct',
  'totalTrades',
  'wins',
  'losses',
  'breakEven',
  'winRate',
  'profitFactor',
  'averageWin',
  'averageLoss',
  'maxDrawdown',
  'maxDrawdownPct',
  'averageTradeDurationMs',
  'sharpe',
  'sortino',
  'totalFees',
  'totalFunding',
  'exposurePct',
  'longTrades',
  'shortTrades',
  'longPnl',
  'shortPnl',
]

function parseMetrics(value: unknown): BacktestMetrics | undefined {
  if (!record(value)) return undefined
  const metrics = {
    ratiosUnavailable: value.ratiosUnavailable === true,
    profitFactorNoLoss: value.profitFactorNoLoss === true,
  } as BacktestMetrics
  const numeric = metrics as unknown as Record<string, number>
  for (const key of metricKeys) numeric[key] = numberOr(value[key], 0)
  // Legacy saved runs predate the explicit flag; a capped sentinel still means
  // "no losing trades", so the UI can label it honestly.
  if (metrics.profitFactor >= 999 && metrics.losses === 0) metrics.profitFactorNoLoss = true
  return metrics
}

function parseTrade(value: unknown): BacktestTrade | undefined {
  if (!record(value)) return undefined
  const side = oneOf(value.side, ['long', 'short'] as const)
  if (!side) return undefined
  const reason = oneOf(value.exitReason, [
    'signal',
    'stop-loss',
    'take-profit',
    'liquidation',
    'end-of-data',
  ] as const)
  return {
    id: text(value.id),
    marketKey: text(value.marketKey),
    instrumentDisplay: text(value.instrumentDisplay),
    side,
    entryTime: numberOr(value.entryTime, 0),
    exitTime: numberOr(value.exitTime, 0),
    entryPrice: numberOr(value.entryPrice, 0),
    exitPrice: numberOr(value.exitPrice, 0),
    qty: numberOr(value.qty, 0),
    notional: numberOr(value.notional, 0),
    leverage: numberOr(value.leverage, 1),
    pnl: numberOr(value.pnl, 0),
    pnlPct: numberOr(value.pnlPct, 0),
    fees: numberOr(value.fees, 0),
    funding: numberOr(value.funding, 0),
    durationMs: numberOr(value.durationMs, 0),
    exitReason: reason ?? 'signal',
    maePct: numberOr(value.maePct, 0),
    mfePct: numberOr(value.mfePct, 0),
  }
}

function parseEquityPoint(value: unknown): EquityPoint | undefined {
  if (!record(value)) return undefined
  return {
    time: numberOr(value.time, 0),
    equity: numberOr(value.equity, 0),
    balance: numberOr(value.balance, 0),
  }
}

/** Restores one saved run from untrusted storage; invalid records are dropped. */
export function parseSavedBacktestRun(value: unknown): SavedBacktestRun | undefined {
  if (!record(value)) return undefined
  const id = text(value.id)
  const metrics = parseMetrics(value.metrics)
  const interval = text(value.interval) as Interval
  if (!id || !metrics || !interval || (value.script !== undefined && !validTrace(value.script))) return undefined
  return {
    id,
    ...(validTrace(value.script) ? { script: value.script } : {}),
    strategyId: text(value.strategyId),
    strategyName: text(value.strategyName) || 'Saved backtest',
    instrumentKey: text(value.instrumentKey),
    instrumentDisplay: text(value.instrumentDisplay),
    interval,
    currency: (oneOf(value.currency, ['USD', 'USDT', 'USDC', 'EUR'] as const) ?? 'USDT'),
    from: numberOr(value.from, 0),
    to: numberOr(value.to, 0),
    bars: numberOr(value.bars, 0),
    createdAt: numberOr(value.createdAt, 0),
    metrics,
    equity: Array.isArray(value.equity)
      ? value.equity
          .map(parseEquityPoint)
          .filter((point): point is EquityPoint => !!point)
      : [],
    trades: Array.isArray(value.trades)
      ? value.trades.map(parseTrade).filter((trade): trade is BacktestTrade => !!trade)
      : [],
    monthlyReturns: Array.isArray(value.monthlyReturns)
      ? value.monthlyReturns
          .filter(record)
          .map((entry) => ({
            month: text(entry.month),
            returnPct: numberOr(entry.returnPct, 0),
            trades: numberOr(entry.trades, 0),
          }))
          .filter((entry) => entry.month.length > 0)
      : [],
    returnDistribution: Array.isArray(value.returnDistribution)
      ? value.returnDistribution
          .filter(record)
          .map((entry) => ({
            bucket: text(entry.bucket),
            fromPct: numberOr(entry.fromPct, 0),
            toPct: numberOr(entry.toPct, 0),
            count: numberOr(entry.count, 0),
          }))
          .filter((entry) => entry.bucket.length > 0)
      : [],
    warnings: Array.isArray(value.warnings)
      ? value.warnings.filter((entry): entry is string => typeof entry === 'string')
      : [],
    assumptions: Array.isArray(value.assumptions)
      ? value.assumptions.filter((entry): entry is string => typeof entry === 'string')
      : [],
    status: value.status === 'invalid' ? 'invalid' : 'ok',
    invalidReason: typeof value.invalidReason === 'string' ? value.invalidReason : undefined,
    engineVersion: numberOr(value.engineVersion, 1),
    fundingSimulated: value.fundingSimulated === true,
  }
}

/** Parses the saved-run list, dropping duplicates and invalid records. */
export function parseSavedBacktestRuns(value: unknown): SavedBacktestRun[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const runs: SavedBacktestRun[] = []
  for (const entry of value) {
    const run = parseSavedBacktestRun(entry)
    if (!run || seen.has(run.id)) continue
    seen.add(run.id)
    runs.push(run)
  }
  return runs
}

/**
 * Rebuilds a displayable result from a saved run.
 *
 * The drawdown curve is recomputed from the stored equity, and `exposure` is
 * empty because it is not persisted; nothing else is invented.
 */
export function savedRunToResult(run: SavedBacktestRun): BacktestResult {
  return {
    id: run.id,
    strategyId: run.strategyId,
    strategyName: run.strategyName,
    instrumentKey: run.instrumentKey,
    instrumentDisplay: run.instrumentDisplay,
    interval: run.interval,
    currency: run.currency,
    from: run.from,
    to: run.to,
    bars: run.bars,
    metrics: { ...run.metrics },
    equity: run.equity.map((point) => ({ ...point })),
    drawdown: computeDrawdown(run.equity),
    trades: run.trades.map((trade) => ({ ...trade })),
    monthlyReturns: run.monthlyReturns.map((entry) => ({ ...entry })),
    returnDistribution: run.returnDistribution.map((entry) => ({ ...entry })),
    exposure: [],
    warnings: [...run.warnings],
    assumptions: [...run.assumptions],
    status: run.status ?? 'ok',
    invalidReason: run.invalidReason,
    engineVersion: run.engineVersion ?? 1,
    ...(run.script ? { script: run.script } : {}),
    fundingSimulated: run.fundingSimulated === true,
    createdAt: run.createdAt,
  }
}
