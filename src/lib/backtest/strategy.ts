/**
 * Condition evaluation for the deterministic strategy backtester.
 *
 * Everything is a pure function of (condition tree, candle index, indicator
 * cache): no clocks, no DOM, no randomness. The engine calls this once per
 * completed candle, which is what makes next-bar execution enforceable.
 *
 * Unknown data is false. If either side of a comparison is `undefined` at the
 * evaluated index (or at the previous index for a crossing) the condition is
 * false — never silently true.
 */
import type { Condition, ConditionGroup, ConditionOperator, IndicatorRef, SessionFilter } from './types'
import { normaliseRef, type Series, type SeriesResolver } from './indicators'

const OPERATOR_TEXT: Record<ConditionOperator, string> = {
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  crossAbove: 'crosses above',
  crossBelow: 'crosses below',
  rising: 'rising',
  falling: 'falling',
}

function valueAt(series: Series, index: number): number | undefined {
  if (index < 0 || index >= series.length) return undefined
  const value = series[index]
  return value !== undefined && Number.isFinite(value) ? value : undefined
}

/** Right-hand side of a condition: another series or a constant. */
function rightAt(condition: Condition, index: number, cache: SeriesResolver): number | undefined {
  if (condition.right) return valueAt(cache.resolve(condition.right), index)
  return typeof condition.value === 'number' && Number.isFinite(condition.value)
    ? condition.value
    : undefined
}

/**
 * Evaluates one condition against the indicator cache at candle `index`.
 *
 * - `gt/gte/lt/lte` compare `left` with `right` (a series) or `value`.
 * - `crossAbove/crossBelow` require both sides defined at `index` and
 *   `index - 1`; a cross means the relation changed between the two candles.
 * - `rising/falling` compare `left[index]` with `left[index - 1]`; the right
 *   side is intentionally ignored.
 *
 * Any undefined operand makes the condition false.
 */
export function evalCondition(
  condition: Condition,
  index: number,
  cache: SeriesResolver,
): boolean {
  const leftSeries = cache.resolve(condition.left)
  const left = valueAt(leftSeries, index)
  if (left === undefined) return false
  const operator = condition.operator

  if (operator === 'rising' || operator === 'falling') {
    const previous = valueAt(leftSeries, index - 1)
    if (previous === undefined) return false
    return operator === 'rising' ? left > previous : left < previous
  }

  const right = rightAt(condition, index, cache)
  if (right === undefined) return false

  if (operator === 'crossAbove' || operator === 'crossBelow') {
    const previousLeft = valueAt(leftSeries, index - 1)
    const previousRight = rightAt(condition, index - 1, cache)
    if (previousLeft === undefined || previousRight === undefined) return false
    return operator === 'crossAbove'
      ? previousLeft <= previousRight && left > right
      : previousLeft >= previousRight && left < right
  }

  switch (operator) {
    case 'gt':
      return left > right
    case 'gte':
      return left >= right
    case 'lt':
      return left < right
    case 'lte':
      return left <= right
    default:
      return false
  }
}

/**
 * Evaluates a nested condition tree.
 *
 * `logic: 'all'` is AND across conditions and nested groups; `'any'` is OR. A
 * group with no conditions and no nested groups is false (an empty strategy
 * must never trade).
 */
export function evalGroup(
  group: ConditionGroup,
  index: number,
  cache: SeriesResolver,
): boolean {
  const conditions = group.conditions ?? []
  const groups = group.groups ?? []
  if (conditions.length === 0 && groups.length === 0) return false
  if (group.logic === 'any') {
    for (const condition of conditions) if (evalCondition(condition, index, cache)) return true
    for (const nested of groups) if (evalGroup(nested, index, cache)) return true
    return false
  }
  for (const condition of conditions) if (!evalCondition(condition, index, cache)) return false
  for (const nested of groups) if (!evalGroup(nested, index, cache)) return false
  return true
}

/**
 * UTC weekday / minute-of-day session filter.
 *
 * Minutes are minutes after midnight UTC, so a backtest never depends on the
 * viewer's time zone. `custom` bounds are inclusive and cross midnight when
 * `startMinute > endMinute`. A missing `weekdays` list means no weekday
 * restriction; malformed custom bounds mean no minute restriction.
 */
export function sessionAllowed(filter: SessionFilter | undefined, timestamp: number): boolean {
  if (!filter || filter.mode === 'any') return true
  if (!Number.isFinite(timestamp)) return false
  const date = new Date(timestamp)
  if (filter.mode === 'weekdays') {
    const weekdays = filter.weekdays ?? []
    return weekdays.length === 0 ? true : weekdays.includes(date.getUTCDay())
  }
  const start = filter.startMinute
  const end = filter.endMinute
  if (start === undefined || end === undefined) return true
  if (!Number.isFinite(start) || !Number.isFinite(end)) return true
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  return start <= end
    ? minutes >= start && minutes <= end
    : minutes >= start || minutes <= end
}

/** Every indicator reference used by a tree, in traversal order. */
export function collectRefs(group: ConditionGroup): IndicatorRef[] {
  const refs: IndicatorRef[] = []
  const walk = (node: ConditionGroup) => {
    for (const condition of node.conditions ?? []) {
      refs.push(condition.left)
      if (condition.right) refs.push(condition.right)
    }
    for (const nested of node.groups ?? []) walk(nested)
  }
  walk(group)
  return refs
}

function formatConstant(value: number) {
  if (!Number.isFinite(value)) return '0'
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)))
}

function sourceSuffix(source: string) {
  return source === 'close' ? '' : `, ${source}`
}

/** Short plain-text label for an indicator reference, e.g. `EMA(9)`. */
export function describeRef(ref: IndicatorRef): string {
  const normalised = normaliseRef(ref)
  const suffix = sourceSuffix(normalised.source)
  switch (normalised.id) {
    case 'price':
      return `Price(${normalised.source})`
    case 'sma':
      return `SMA(${normalised.period}${suffix})`
    case 'ema':
      return `EMA(${normalised.period}${suffix})`
    case 'rsi':
      return `RSI(${normalised.period}${suffix})`
    case 'macd':
      return `MACD(${normalised.fast}, ${normalised.slow}, ${normalised.signal}) ${normalised.line}`
    case 'bollinger':
      return `Bollinger(${normalised.period}, ${normalised.multiplier}) ${normalised.band}`
    case 'atr':
      return `ATR(${normalised.period})`
    case 'supertrend':
      return `Supertrend(${normalised.period}, ${normalised.multiplier}) direction`
    case 'donchian':
      return `Donchian(${normalised.period}) ${normalised.channel}`
    case 'vwap':
      return normalised.anchor === 'session'
        ? 'VWAP(session)'
        : `VWAP(${normalised.period}, rolling)`
    case 'volume':
      return 'Volume'
    case 'volumeSma':
      return `VolumeSMA(${normalised.period})`
  }
}

/** Short plain-text description of one condition, e.g. `EMA(9) crosses above EMA(21)`. */
export function describeCondition(condition: Condition): string {
  const left = describeRef(condition.left)
  const operator = OPERATOR_TEXT[condition.operator]
  if (condition.operator === 'rising' || condition.operator === 'falling')
    return `${left} ${operator}`
  const right = condition.right
    ? describeRef(condition.right)
    : condition.value !== undefined && Number.isFinite(condition.value)
      ? formatConstant(condition.value)
      : '?'
  return `${left} ${operator} ${right}`
}

/**
 * Short plain-text description of a condition tree, e.g.
 * `(EMA(9) crosses above EMA(21) AND RSI(14) > 50) OR ATR(14) > 10`.
 * Nested groups are parenthesised; an empty group reads `(empty)`.
 */
export function describeGroup(group: ConditionGroup): string {
  const conditions = (group.conditions ?? []).map(describeCondition)
  const groups = (group.groups ?? []).map((nested) => `(${describeGroup(nested)})`)
  const parts = [...conditions, ...groups]
  if (parts.length === 0) return '(empty)'
  return parts.join(group.logic === 'any' ? ' OR ' : ' AND ')
}
