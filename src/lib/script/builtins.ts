import { drawingFunctions } from './drawing'
import { arrayFunctions, type CollectionKind } from './collections'
import type { Literal } from './syntax'

export type Kind = 'number' | 'boolean' | 'string' | 'color' | 'missing' | CollectionKind
type Expected = Kind | 'any' | 'source'
export interface Parameter {
  name: string
  type: Expected
  scalar?: boolean
  default?: Literal
}
type ResultKind = Kind | 'same' | Readonly<Record<string, Kind>>
export interface Signature {
  parameters: Parameter[]
  returns: ResultKind
  series?: boolean
  effect?: boolean
}

const number = (name: string, value?: number): Parameter =>
  value === undefined ? { name, type: 'number' } : { name, type: 'number', default: value }
const scalar = (name: string, type: Expected, ...optional: [Literal?]): Parameter =>
  optional.length ? { name, type, scalar: true, default: optional[0] } : { name, type, scalar: true }
const period = (value?: number, name = 'length') =>
  value === undefined ? scalar(name, 'number') : scalar(name, 'number', value)
const numeric = (parameters: Parameter[]): Signature => ({ parameters, returns: 'number' })
const series = (parameters: Parameter[], returns: ResultKind = 'number'): Signature => ({
  parameters,
  returns,
  series: true,
})
const effect = (...parameters: Parameter[]): Signature => ({
  parameters,
  returns: 'missing',
  effect: true,
})
const price = number('source')
const bool = (name: string): Parameter => ({ name, type: 'boolean' })
const color = scalar('color', 'color', '#a78bfa')
const title = scalar('title', 'string', '')
const style = scalar('style', 'string', 'solid')
const width = scalar('width', 'number', 1)
const opacity = scalar('opacity', 'number', 100)

export const sources = ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4'] as const
export const marketKinds = new Map<string, Kind>([
  ...[
    ...sources,
    'volume',
    'time',
    'bar_index',
    'buy_volume',
    'sell_volume',
    'volume_delta',
    'funding_rate',
    'open_interest',
  ].map((name): [string, Kind] => [name, 'number']),
  ['confirmed', 'boolean'],
])
export const metadata = new Set(['quote','symbol', 'exchange', 'market_type', 'timeframe'])
export const constants = new Map<string, Literal>([
  ['symbol.current', ''], ['timeframe.current', ''],
  ['math.pi', Math.PI],
  ['math.e', Math.E],
  ['direction.long', 'long'],
  ['direction.short', 'short'],
])
export const signatures = new Map<string, Signature>([
  ...drawingFunctions,
  ['indicator', effect(scalar('title', 'string'), scalar('overlay', 'boolean', false))],
  [
    'strategy',
    effect(
      scalar('title', 'string'),
      scalar('initial_capital', 'number', 10_000),
      scalar('overlay', 'boolean', true),
      scalar('size', 'number', 10),
      scalar('size_mode', 'string', 'percentEquity'),
      scalar('stop_loss', 'number', 0),
      scalar('take_profit', 'number', 0),
      scalar('fee_bps', 'number', undefined),
      scalar('slippage_bps', 'number', undefined),
      scalar('leverage', 'number', 1),
    ),
  ],
  ['plot', effect(price, title, color, scalar('kind', 'string', 'line'), width, style, opacity)],
  ['hline', effect(scalar('value', 'number'), title, color, width, style, opacity)],
  [
    'plotshape',
    effect(
      bool('condition'),
      title,
      scalar('shape', 'string', 'triangle_up'),
      color,
      scalar('text', 'string', ''),
      { name: 'at', type: 'number', default: undefined },
      opacity,
    ),
  ],
  ['fill', effect(number('upper'), number('lower'), title, color, scalar('opacity', 'number', 20))],
  [
    'alertcondition',
    effect(bool('condition'), scalar('title', 'string'), scalar('message', 'string', '')),
  ],
  ['strategy.entry', effect(scalar('id', 'string'), scalar('direction', 'string'))],
  ['strategy.close', effect(scalar('id', 'string'))],
  ['ta.sma', series([price, period()])],
  ['ta.ema', series([price, period()])],
  ['ta.wma', series([price, period()])],
  ['ta.hma', series([price, period()])],
  ['ta.rma', series([price, period()])],
  ['ta.rsi', series([price, period()])],
  [
    'ta.macd',
    series([price, period(12, 'fast'), period(26, 'slow'), period(9, 'signal')], {
      line: 'number',
      signal: 'number',
      histogram: 'number',
    }),
  ],
  ['ta.atr', series([period(14)])],
  ['ta.stdev', series([price, period()])],
  ['ta.variance', series([price, period()])],
  ['ta.highest', series([price, period()])],
  ['ta.lowest', series([price, period()])],
  ['ta.change', series([price, period(1)])],
  ['ta.roc', series([price, period(1)])],
  ...['crossover', 'crossunder', 'cross'].map((name): [string, Signature] => [
    'ta.' + name,
    series([number('left'), number('right')], 'boolean'),
  ]),
  ['ta.sum', series([price, period()])],
  ['ta.vwap', series([])],
  [
    'ta.bb',
    series([price, period(20), scalar('multiplier', 'number', 2)], {
      middle: 'number',
      upper: 'number',
      lower: 'number',
    }),
  ],
  [
    'ta.supertrend',
    series([period(10), scalar('multiplier', 'number', 3)], { line: 'number', direction: 'number' }),
  ],
  ['ta.obv', series([])],
  ['ta.mfi', series([period(14)])],
  ['ta.cci', series([period(20)])],
  ['ta.adx', series([period(14), period(14, 'smoothing')])],
  [
    'ta.stochastic',
    series([period(14), period(3, 'smooth'), period(3, 'signal')], { k: 'number', d: 'number' }),
  ],
  ['ta.linreg', series([price, period()])],
  ['ta.pivothigh', series([price, period(undefined, 'left'), period(undefined, 'right')])],
  ['ta.pivotlow', series([price, period(undefined, 'left'), period(undefined, 'right')])],
  ['ta.barssince', series([bool('condition')])],
  ['ta.valuewhen', series([bool('condition'), price, period(0, 'occurrence')])],
  ...[
    'abs',
    'round',
    'floor',
    'ceil',
    'sqrt',
    'exp',
    'log',
    'log10',
    'sign',
    'sin',
    'cos',
    'tan',
    'asin',
    'acos',
    'atan',
  ].map((name): [string, Signature] => ['math.' + name, numeric([number('value')])]),
  ...['min', 'max', 'pow', 'percent', 'percent_change'].map((name): [string, Signature] => [
    'math.' + name,
    numeric([number('value'), number('other')]),
  ]),
  ['isna', { parameters: [{ name: 'value', type: 'any' }], returns: 'boolean' }],
  [
    'nz',
    {
      parameters: [
        { name: 'value', type: 'any' },
        { name: 'replacement', type: 'any' },
      ],
      returns: 'same',
    },
  ],
  [
    'color.rgb',
    {
      parameters: [number('red'), number('green'), number('blue'), number('opacity', 100)],
      returns: 'color',
    },
  ],
  [
    'color.alpha',
    { parameters: [{ name: 'color', type: 'color' }, number('opacity')], returns: 'color' },
  ],
])

export type InputKind = 'int' | 'float' | 'bool' | 'color' | 'source' | 'select'
export interface Input {
  id: string
  kind: InputKind
  title: string
  default: string | number | boolean
  description: string
  min?: number
  max?: number
  options?: string[]
}
export const inputSignatures = new Map<InputKind, Signature>([
  [
    'select',
    {
      parameters: [
        scalar('default', 'string'),
        title,
        scalar('options', 'string'),
        scalar('description', 'string', ''),
      ],
      returns: 'string',
    },
  ],
  ...(['int', 'float'] as const).map((kind): [InputKind, Signature] => [
    kind,
    {
      parameters: [
        scalar('default', 'number'),
        title,
        scalar('min', 'number', undefined),
        scalar('max', 'number', undefined),
        scalar('description', 'string', ''),
      ],
      returns: 'number',
    },
  ]),
  ...(['bool', 'color', 'source'] as const).map((kind): [InputKind, Signature] => [
    kind,
    {
      parameters: [
        scalar('default', kind === 'bool' ? 'boolean' : kind),
        title,
        scalar('description', 'string', ''),
      ],
      returns: kind === 'bool' ? 'boolean' : kind === 'source' ? 'number' : 'color',
      series: kind === 'source',
    },
  ]),
])

export const isColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)

export function validInput(input: Input, value: unknown): value is Input['default'] {
  if (input.kind === 'select') return typeof value === 'string' && !!input.options?.includes(value)
  if (input.kind === 'source') return sources.some((name) => name === value)
  if (input.kind === 'color') return isColor(value)
  if (input.kind === 'bool') return typeof value === 'boolean'
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (input.kind !== 'int' || Number.isSafeInteger(value)) &&
    value >= (input.min ?? -Infinity) &&
    value <= (input.max ?? Infinity)
  )
}

export const requestSignature: Signature = {
  parameters: [scalar('symbol', 'string'), scalar('timeframe', 'string'), { name: 'expression', type: 'any' }],
  returns: 'same', series: true,
}

export const reference = [
  ['request.security', requestSignature] as const,
  ...signatures,
  ...[...inputSignatures].map(([key, value]) => ['input.' + key, value] as const),
].map(([name, signature]) => ({
  name,
  usage:
    name +
    '(' +
    signature.parameters
      .map(
        (p) =>
          p.name +
          (Object.hasOwn(p, 'default')
            ? '=' + (p.default === undefined ? 'na' : JSON.stringify(p.default))
            : ''),
      )
      .join(', ') +
    ')',
})).concat([...arrayFunctions.values()].map(({ name, usage }) => ({ name: 'array.' + name, usage })))
