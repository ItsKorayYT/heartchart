import { candleEnd } from '../replay'
import { isInterval, type Candle } from '../market'
import { alignRequest, resolveMarketRequest, type RequestedSeries } from './market-series'
import { isColor, validInput } from './builtins'
import type { CompiledScript } from './compiler'
import { calculateTa, finite, sample, type Data, type Samples } from './ta'
import { collectionCall, isCollection, isCollectionKind, type Collection } from './collections'
import { utility } from './utilities'
import { updateDrawing, type ScriptDrawing } from './drawing'
import { runKernel, type KernelState } from './ta-stream'
import { fail, limits, type Literal, type Location } from './syntax'

export type ScriptBar = Pick<Candle, 'timestamp' | 'open' | 'high' | 'low' | 'close'> &
  Pick<Partial<Candle>, 'volume' | 'buyVolume'>
export type ScriptInputs = Record<string, string | number | boolean>
export interface ScriptContext {
  symbol?: string
  exchange?: string
  market_type?: string
  timeframe?: string
  marketKey?: string
  quote?: string
  tick_size?: number
  quantity_precision?: number
  asOf?: number
  requested?: Record<string, RequestedSeries>
  debug?: { index?: number }
  confirmedCount?: number
  volumeAvailable?: boolean
  funding?: Observation[]
  interest?: Observation[]
  /** Timestamp as of which each candle is evaluated. */
  evaluatedAt?: number[]
}
interface Observation {
  timestamp: number
  value: number
}
export interface ScriptPlot {
  id: string
  title: string
  color: string
  width: number
  opacity: number
  style: 'solid' | 'dashed' | 'dotted'
  kind: 'line' | 'histogram' | 'area' | 'shape' | 'fill'
  values: Float64Array
  lower?: Float64Array
  shape?: 'triangle_up' | 'triangle_down' | 'circle' | 'label'
  text?: string
}
export interface ScriptAlert {
  title: string
  message: string
  matches: Uint8Array
}
export interface RuntimeFrame {
  committed: number
  identity?: string
  program?: CompiledScript
  values: Data[]
  market: Map<string, Samples>
  kernels: Map<number, KernelState>
  result?: ScriptResult
}
export const createRuntimeFrame = (): RuntimeFrame => ({
  committed: 0,
  values: [],
  market: new Map(),
  kernels: new Map(),
})

export interface ScriptInspection {
  index: number
  time?: number
  confirmed: boolean
  executionMs: number
  compilationMs?: number
  work: number
  samples: number
  values: { name: string; value?: Literal }[]
  inputs: ScriptInputs
  logs: { index: number; message: string; value?: Literal }[]
  requests: { market: string; timeframe: string; available: number }[]
}
export interface ScriptResult {
  plots: ScriptPlot[]
  alerts: ScriptAlert[]
  drawings?: ScriptDrawing[]
  debug?: ScriptInspection
  /** Bit 1 long, bit 2 short, bit 4 close, bits 8 and 16 close a matching side. */
  intents?: Uint8Array
  length: number
  confirmedCount: number
}

const math = new Map<string, (...args: number[]) => number>([
  ['abs', Math.abs],
  ['min', Math.min],
  ['max', Math.max],
  ['round', Math.round],
  ['floor', Math.floor],
  ['ceil', Math.ceil],
  ['sqrt', Math.sqrt],
  ['exp', Math.exp],
  ['log', Math.log],
  ['log10', Math.log10],
  ['sign', Math.sign],
  ['sin', Math.sin],
  ['cos', Math.cos],
  ['tan', Math.tan],
  ['asin', Math.asin],
  ['acos', Math.acos],
  ['atan', Math.atan],
  ['pow', Math.pow],
  ['percent', (a, b) => (a / b) * 100],
  ['percent_change', (a, b) => ((a - b) / b) * 100],
])
const hex = (value: number) => Math.round(value).toString(16).padStart(2, '0')
function point(name: string, a: Literal, b: Literal, c: Literal, d: Literal): Literal {
  if (name === 'isna') return a === undefined
  if (name === 'nz') return a ?? b
  if (name === 'if-true') return a === true
  if (name === 'if-false') return a === false
  if (name === '?:') return a === true ? b : a === false ? c : undefined
  if (name === 'and' || name === '&&')
    return a === false || b === false ? false : a === true && b === true ? true : undefined
  if (name === 'or' || name === '||')
    return a === true || b === true ? true : a === false && b === false ? false : undefined
  if (a === undefined) return
  if (name === 'u!' || name === 'unot') return !a
  if (name === 'u-') return -(a as number)
  if (name === 'u+') return a
  if (name === 'color.rgb' || name === 'color.alpha') {
    const opacity = (name === 'color.rgb' ? d : b) as number
    if (opacity === undefined || opacity < 0 || opacity > 100) return
    const alpha = hex((opacity * 255) / 100)
    if (name === 'color.alpha') return (a as string).slice(0, 7) + alpha
    if ([a, b, c].some((channel) => typeof channel !== 'number' || channel < 0 || channel > 255)) return
    return '#' + hex(a as number) + hex(b as number) + hex(c as number) + alpha
  }
  if (/^(str|time|timeframe|price)\./.test(name)) return utility(name, a, b, c)
  const fn = name.startsWith('math.') ? math.get(name.slice(5)) : undefined
  if (fn)
    return b === undefined && fn.length > 1
      ? undefined
      : finite(b === undefined ? fn(a as number) : fn(a as number, b as number))
  if (b === undefined) return
  const x = a as number,
    y = b as number
  switch (name) {
    case '+':
      return finite(x + y)
    case '-':
      return finite(x - y)
    case '*':
      return finite(x * y)
    case '/':
      return finite(x / y)
    case '%':
      return finite(x % y)
    case '^':
      return finite(x ** y)
    case '>':
      return x > y
    case '<':
      return x < y
    case '>=':
      return x >= y
    case '<=':
      return x <= y
    case '==':
      return a === b
    case '!=':
      return a !== b
  }
}

export function execute(
  program: CompiledScript,
  bars: ScriptBar[],
  inputs: ScriptInputs = {},
  context: ScriptContext = {},
  control: {
    aborted?: () => boolean
    work?: number
    barOffset?: number
    projection?: { root: number; dependencies: number[]; accept: (values: Samples) => void }
    debit?: (cost: number) => void
    reserve?: (cost: number) => void
    frame?: RuntimeFrame
  } = {},
): ScriptResult {
  const started = performance.now()
  const start = { offset: 0, line: 1, column: 1 }
  const length = bars.length
  if (length > limits.bars) fail(start, 'A script run supports up to 50,000 bars.')
  let budget = control.work ?? limits.work
  let memory = limits.samples
  let at: Location = start
  function charge(cost: number) {
    control.debit?.(cost)
    budget -= cost
    if (control.aborted?.()) throw new DOMException('Script cancelled.', 'AbortError')
    if (budget < 0) fail(at, 'Script exceeded its instruction budget.')
    if (performance.now() - started > limits.milliseconds) fail(at, 'Script exceeded its time budget.')
  }
  function allocate(cost: number) {
    control.reserve?.(cost)
    memory -= cost
    if (memory < 0) fail(at, 'Script exceeded its sample memory budget.')
  }
  const frame = control.frame
  const begin = frame?.committed ?? 0
  const span = length - begin
  function each<T>(fn: (i: number) => T, previous?: T[]): T[] {
    if (!frame) return Array.from({ length }, (_, i) => fn(i))
    const values = previous ?? []
    values.length = length
    for (let i = begin; i < length; i++) values[i] = fn(i)
    return values
  }
  const validVolume = (i: number) => {
    const volume = bars[i].volume
    return context.volumeAvailable === false || volume === undefined || volume < 0
      ? undefined
      : finite(volume)
  }
  const confirmedCount = Math.max(0, Math.min(length, context.confirmedCount ?? length))
  const tracked = frame?.market ?? new Map<string, Samples>()
  const loaded = new Set<string>()
  function market(name: string): Samples {
    const cached = tracked.get(name)
    if (cached && loaded.has(name)) return cached
    const observations =
      name === 'funding_rate' ? context.funding : name === 'open_interest' ? context.interest : undefined
    let cursor = -1
    charge(span)
    allocate(length)
    const result = each((i) => {
      const row = bars[i]
      switch (name) {
        case 'confirmed':
          return i < confirmedCount
        case 'bar_index':
          return i + (control.barOffset ?? 0)
        case 'time':
          return row.timestamp
        case 'open':
        case 'high':
        case 'low':
        case 'close':
          return finite(row[name])
        case 'volume':
          return validVolume(i)
        case 'hl2':
          return finite((row.high + row.low) / 2)
        case 'hlc3':
          return finite((row.high + row.low + row.close) / 3)
        case 'ohlc4':
          return finite((row.open + row.high + row.low + row.close) / 4)
        case 'buy_volume':
        case 'sell_volume':
        case 'volume_delta': {
          const buy = row.buyVolume,
            total = validVolume(i)
          if (
            buy === undefined ||
            !Number.isFinite(buy) ||
            total === undefined ||
            buy < 0 ||
            buy > total
          )
            return
          if (name === 'buy_volume') return buy
          return name === 'sell_volume' ? total - buy : 2 * buy - total
        }
        case 'funding_rate':
        case 'open_interest': {
          if (!observations?.length) return
          const timestamp = context.evaluatedAt?.[i] ?? row.timestamp
          while (cursor + 1 < observations.length && observations[cursor + 1].timestamp <= timestamp)
            cursor++
          return cursor >= 0 ? finite(observations[cursor].value) : undefined
        }
      }
    }, cached)
    tracked.set(name, result)
    loaded.add(name)
    return result
  }
  const inputTable = new Map(program.inputs.map((input) => [input.id, input]))
  const values: Data[] = frame?.values ?? []
  const normalSchedule = (context.debug ? program.debugRequired : undefined) ?? program.required
  const schedule = control.projection?.dependencies ?? normalSchedule ?? program.instructions.keys()
  const stateful = new Set(program.stateful)
  for (const index of schedule) {
    if (stateful.has(index)) continue
    const { operation: op, type, series, at: location } = program.instructions[index]
    at = location
    charge(1)
    switch (op.op) {
      case 'literal':
        values[index] = op.value
        break
      case 'market':
        values[index] = market(op.name)
        break
      case 'metadata': {
        const value =
          context[
            op.name as
              | 'symbol'
              | 'exchange'
              | 'market_type'
              | 'timeframe'
              | 'quote'
              | 'tick_size'
              | 'quantity_precision'
          ]
        values[index] = value
        break
      }
      case 'input': {
        const input = inputTable.get(op.name)!
        const value = Object.hasOwn(inputs, input.id) ? inputs[input.id] : input.default
        if (!validInput(input, value)) fail(at, 'Invalid value for ' + input.title + '.')
        values[index] = input.kind === 'source' ? market(value as string) : value
        break
      }
      case 'history':
        charge(span)
        allocate(length)
        values[index] = each(
          (i) => sample(values[op.base], i - op.distance),
          values[index] as Samples | undefined,
        )
        break
      case 'field':
        values[index] = (values[op.base] as Record<string, Samples>)[op.name]
        break
      case 'request': {
        const request = program.requests[op.id]
        const frame = context.timeframe
        const resolved = isInterval(frame)
          ? resolveMarketRequest(request, context.marketKey, frame)
          : undefined
        const source = resolved && context.requested?.[resolved.key]
        allocate(length)
        charge(length)
        if (!source || !isInterval(frame)) {
          values[index] = Array(length).fill(undefined)
          break
        }
        execute(
          program,
          source.bars,
          inputs,
          { ...source, confirmedCount: source.bars.length },
          {
            debit: charge,
            reserve: allocate,
            projection: {
              root: request.root,
              dependencies: request.dependencies,
              accept: (samples) => {
                values[index] = alignRequest(
                  bars,
                  frame,
                  source,
                  samples,
                  confirmedCount,
                  context.asOf,
                  context.evaluatedAt,
                )
              },
            },
          },
        )
        break
      }
      case 'call': {
        const args = op.args.map((id) => values[id])
        if (op.name.startsWith('ta.')) {
          allocate(length * (typeof type === 'string' ? 1 : Object.keys(type).length))
          const volume = ['ta.vwap', 'ta.obv', 'ta.mfi', 'ta.ad', 'ta.cmf', 'ta.eom'].includes(op.name)
            ? (market('volume') as (number | undefined)[])
            : []
          if (frame) {
            charge(span * 4)
            values[index] = runKernel(
              op.name.slice(3),
              args,
              bars,
              volume,
              begin,
              confirmedCount,
              values[index],
              frame.kernels,
              index,
              (message) => fail(at, message),
            )
            break
          }
          const output = calculateTa(
            op.name.slice(3),
            args,
            bars,
            confirmedCount,
            volume,
            charge,
            (message) => fail(at, message),
          )
          const clean = (items: Samples) => {
            for (let i = 0; i < items.length; i++) {
              if (typeof items[i] === 'number' && !Number.isFinite(items[i])) items[i] = undefined
            }
          }
          if (Array.isArray(output)) clean(output)
          else if (output && typeof output === 'object') Object.values(output).forEach(clean)
          values[index] = output
        } else if (series) {
          charge(span)
          allocate(length)
          const [a, b, c, d] = args
          values[index] = each(
            (i) => point(op.name, sample(a, i), sample(b, i), sample(c, i), sample(d, i)),
            values[index] as Samples | undefined,
          )
        } else values[index] = point(op.name, ...(args as [Literal, Literal, Literal, Literal]))
      }
    }
  }

  if (!control.projection && program.stateful?.length) {
    type Value = Literal | Collection
    const cells = new Map<number, Value>()
    const live: Value[] = []
    const required = normalSchedule && new Set(normalSchedule)
    const evaluation = required
      ? program.stateful.filter((index) => required.has(index))
      : program.stateful
    for (const index of evaluation) {
      if (isCollectionKind(program.instructions[index].type)) continue
      allocate(length)
      values[index] = Array(length)
    }
    const read = (index: number, bar: number) =>
      stateful.has(index) ? live[index] : sample(values[index], bar)
    for (let bar = 0; bar < length; bar++) {
      charge(evaluation.length)
      for (const index of evaluation) {
        const { operation, type, at: location } = program.instructions[index]
        at = location
        let value: Value
        if (operation.op === 'cell') {
          if (
            !cells.has(operation.id) &&
            (operation.guard === undefined || read(operation.guard, bar) === true)
          )
            cells.set(operation.id, read(operation.initial, bar))
          value = cells.get(operation.id)
        } else if (operation.op === 'array') {
          value =
            operation.guard === undefined || read(operation.guard, bar) === true
              ? collectionCall(
                  operation.name,
                  operation.args.map((id) => read(id, bar)),
                  charge,
                  (message) => fail(at, message),
                )
              : undefined
        } else if (operation.op === 'history') {
          value = sample(values[operation.base], bar - operation.distance)
        } else if (operation.op === 'call') {
          const [a, b, c, d] = operation.args.map((id) => read(id, bar))
          if (operation.name === '?:') value = a === true ? b : a === false ? c : undefined
          else if (operation.name === 'nz') value = a ?? b
          else value = point(operation.name, a as Literal, b as Literal, c as Literal, d as Literal)
        }
        if (typeof value === 'number') value = finite(value)
        live[index] = value
        if (!isCollectionKind(type))
          (values[index] as Samples)[bar] = isCollection(value) ? undefined : value
      }
      for (const [id, writer] of program.cells.entries())
        if (cells.has(id)) cells.set(id, read(writer, bar))
    }
  }
  const plots: ScriptPlot[] = [],
    alerts: ScriptAlert[] = []
  if (control.projection) {
    const data = values[control.projection.root]
    control.projection.accept(Array.isArray(data) ? data : each((i) => sample(data, i)))
    return { plots, alerts, length, confirmedCount }
  }
  function numeric<T extends Float64Array | Uint8Array>(
    constructor: new (length: number) => T,
    fn: (i: number) => number,
    prior?: T,
  ) {
    allocate(length)
    const out = prior?.length === length ? prior : new constructor(length)
    if (prior && out !== prior) out.set(prior.subarray(0, begin))
    for (let i = begin; i < length; i++) out[i] = fn(i)
    return out
  }
  const intents =
    program.kind === 'strategy' ? numeric(Uint8Array, () => 0, frame?.result?.intents) : undefined
  function output(values: Data, active: (i: number) => boolean, from?: Data, prior?: Float64Array) {
    return numeric(
      Float64Array,
      (i) => {
        if (!active(i)) return NaN
        const v =
          from === undefined
            ? sample(values, i)
            : sample(values, i) === true
              ? sample(from, i)
              : undefined
        return typeof v === 'number' && Number.isFinite(v) ? v : NaN
      },
      prior,
    )
  }
  const drawingEffects = program.effects.filter((effect) => effect.name.startsWith('draw.'))
  const drawings = new Map<string, ScriptDrawing>()
  if (drawingEffects.length) {
    for (let i = 0; i < length; i++) {
      charge(drawingEffects.length)
      for (const effect of drawingEffects) {
        at = effect.at
        if (effect.guard !== undefined && sample(values[effect.guard], i) !== true) continue
        updateDrawing(
          drawings,
          effect.name.slice(5),
          effect.args.map((id) => sample(values[id], i)),
          (message) => fail(at, message),
        )
      }
    }
  }
  for (const effect of program.effects) {
    if (effect.name.startsWith('draw.') || effect.name === 'debug.log') continue
    at = effect.at
    charge(span)
    const args = effect.args.map((id) => values[id])
    const guard = effect.guard === undefined ? true : values[effect.guard]
    const active = (i: number) => sample(guard, i) === true
    if (effect.name === 'alertcondition') {
      alerts.push({
        title: args[1] as string,
        message: (args[2] as string) || '',
        matches: numeric(
          Uint8Array,
          (i) => Number(active(i) && sample(args[0], i) === true),
          frame?.result?.alerts[alerts.length]?.matches,
        ),
      })
      continue
    }
    if (effect.name.startsWith('strategy.')) {
      const flag =
        effect.name === 'strategy.close'
          ? args[1] === 'long'
            ? 8
            : args[1] === 'short'
              ? 16
              : 4
          : args[1] === 'long'
            ? 1
            : 2
      for (let i = begin; i < confirmedCount; i++) if (active(i)) intents![i] |= flag
      continue
    }
    const shape = effect.name === 'plotshape',
      fill = effect.name === 'fill',
      line = effect.name === 'hline'
    const kind = shape ? 'shape' : fill ? 'fill' : line ? 'line' : args[3]
    const [title, color, opacity] = shape
      ? [args[1], args[3], args[6]]
      : fill
        ? [args[2], args[3], args[4]]
        : [args[1], args[2], args[line ? 5 : 6]]
    const width = shape || fill ? 1 : args[line ? 3 : 4]
    const style = shape || fill ? 'solid' : args[line ? 4 : 5]
    const marker = shape ? args[2] : undefined
    if (
      kind !== 'line' &&
      kind !== 'histogram' &&
      kind !== 'area' &&
      kind !== 'shape' &&
      kind !== 'fill'
    )
      fail(at, 'Plot kind must be line, histogram or area.')
    if (effect.name === 'plot' && (kind === 'shape' || kind === 'fill'))
      fail(at, 'Use a dedicated statement for shapes or fills.')
    if (style !== 'solid' && style !== 'dashed' && style !== 'dotted') fail(at, 'Invalid line style.')
    if (
      shape &&
      marker !== 'triangle_up' &&
      marker !== 'triangle_down' &&
      marker !== 'circle' &&
      marker !== 'label'
    )
      fail(at, 'Unknown marker shape.')
    if (
      !isColor(color) ||
      typeof width !== 'number' ||
      width < 1 ||
      width > 8 ||
      typeof opacity !== 'number' ||
      opacity < 0 ||
      opacity > 100
    )
      fail(at, 'Invalid plot color, width or opacity.')
    const position = shape ? (args[5] ?? market(marker === 'triangle_down' ? 'high' : 'low')) : undefined
    const prior = frame?.result?.plots[plots.length]
    plots.push({
      id: effect.id,
      kind,
      title: typeof title === 'string' ? title : '',
      color,
      width,
      opacity,
      style,
      shape: marker as ScriptPlot['shape'],
      text: shape ? (args[4] as string) : undefined,
      values: output(args[0], active, position, prior?.values),
      lower: fill ? output(args[1], active, undefined, prior?.lower) : undefined,
    })
  }
  charge(0)
  const result: ScriptResult = {
    plots,
    alerts,
    intents,
    length,
    confirmedCount,
    ...(drawingEffects.length ? { drawings: [...drawings.values()] } : {}),
  }
  if (context.debug) {
    const index = Math.min(length - 1, Math.max(0, Math.floor(context.debug.index ?? length - 1)))
    const selectedBar = bars[index]
    const frame = isInterval(context.timeframe) ? context.timeframe : undefined
    const time =
      selectedBar && frame
        ? Math.min(
            candleEnd(selectedBar.timestamp, frame),
            context.evaluatedAt?.[index] ??
              (index < confirmedCount ? Infinity : (context.asOf ?? selectedBar.timestamp)),
          )
        : selectedBar?.timestamp
    const logs: ScriptInspection['logs'] = []
    const effects = program.effects.filter((effect) => effect.name === 'debug.log').reverse()
    for (let bar = index; bar >= 0 && logs.length < 80 && effects.length; bar--) {
      charge(effects.length)
      for (const effect of effects) {
        if (logs.length >= 80) break
        if (effect.guard !== undefined && sample(values[effect.guard], bar) !== true) continue
        const message = sample(values[effect.args[0]], bar)
        if (typeof message === 'string')
          logs.push({ index: bar, message, value: sample(values[effect.args[1]], bar) })
      }
    }
    result.debug = {
      index,
      time: selectedBar?.timestamp,
      confirmed: index >= 0 && index < confirmedCount,
      values: Object.entries(program.variables)
        .slice(0, 100)
        .map(([name, id]) => ({ name, value: sample(values[id], index) })),
      inputs: Object.fromEntries(
        program.inputs.map((input) => [
          input.id,
          Object.hasOwn(inputs, input.id) ? inputs[input.id] : input.default,
        ]),
      ),
      logs: logs.reverse(),
      requests: program.requests.map((descriptor) => {
        const target = frame ? resolveMarketRequest(descriptor, context.marketKey, frame) : undefined
        const source = target && context.requested?.[target.key]
        if (source) charge(source.bars.length)
        return {
          market: target?.market ?? descriptor.market ?? 'current',
          timeframe: target?.timeframe ?? 'current',
          available:
            time === undefined || !source
              ? 0
              : source.bars.filter(
                  (bar) => candleEnd(bar.timestamp, source.timeframe) + (source.delay ?? 0) <= time,
                ).length,
        }
      }),
      executionMs: performance.now() - started,
      work: (control.work ?? limits.work) - budget,
      samples: limits.samples - memory,
    }
  }
  if (frame) {
    frame.committed = confirmedCount
    frame.result = result
  }
  return result
}
