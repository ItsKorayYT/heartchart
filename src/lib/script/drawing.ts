import type { Parameter, Signature } from './builtins'
import type { Literal } from './syntax'

const number = (name: string): Parameter => ({ name, type: 'number' })
const text = (name: string): Parameter => ({ name, type: 'string' })
const id: Parameter = { ...text('id'), scalar: true }
const color: Parameter = { name: 'color', type: 'color', default: '#a78bfa' }
const opacity: Parameter = { ...number('opacity'), default: 100 }
const width: Parameter = { ...number('width'), default: 1 }
const range = [number('x1'), number('y1'), number('x2'), number('y2')]
const define = (...parameters: Parameter[]): Signature => ({
  parameters,
  returns: 'missing',
  effect: true,
})

export const drawingFunctions = new Map<string, Signature>([
  ['draw.line', define(id, ...range, color, width, { ...text('extend'), default: 'none' }, opacity)],
  ['draw.level', define(id, number('y'), color, width, opacity)],
  ['draw.box', define(id, ...range, color, { ...opacity, default: 18 })],
  ['draw.label', define(id, number('x'), number('y'), text('text'), color, opacity)],
  ['draw.marker', define(id, number('x'), number('y'), color, opacity)],
  ['draw.background', define(id, number('from'), number('to'), color, { ...opacity, default: 15 })],
  ['draw.cell', define(id, number('row'), number('column'), text('text'), color)],
  ['draw.delete', define(id)],
  ['draw.visible', define(id, { name: 'visible', type: 'boolean' })],
])

export interface ScriptDrawing {
  id: string
  kind: string
  coordinates: number[]
  color: string
  opacity: number
  visible: boolean
  text?: string
  width?: number
  extend?: string
}
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w .-]{1,64}$/.test(value)
const validColor = (value: unknown): value is string =>
  typeof value === 'string' && /^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(value)

export function updateDrawing(
  drawings: Map<string, ScriptDrawing>,
  command: string,
  items: Literal[],
  invalid: (detail: string) => never,
) {
  const [id] = items
  if (!validId(id))
    return invalid(
      'Drawing ID must contain 1 to 64 letters, numbers, spaces, dots, dashes or underscores.',
    )
  if (command === 'delete' || command === 'visible') {
    for (const [key, item] of drawings)
      if (item.id === id) {
        if (command === 'delete') drawings.delete(key)
        else if (typeof items[1] === 'boolean') item.visible = items[1]
      }
    return
  }
  const geometry = command === 'line' || command === 'box' ? 4 : command === 'level' ? 1 : 2
  const coords = items.slice(1, geometry + 1)
  if (coords.some((value) => typeof value !== 'number' || !Number.isFinite(value))) return
  const xy = coords as number[]
  if (command !== 'level') {
    const indexes =
      command === 'cell' || command === 'background' ? xy : geometry === 4 ? [xy[0], xy[2]] : [xy[0]]
    const maximum = command === 'cell' ? 11 : 50_000
    if (indexes.some((value) => !Number.isInteger(value) || value < 0 || value > maximum)) return
  }
  const fields = items.slice(geometry + 1)
  const label = command === 'label' || command === 'cell'
  const color = fields[label ? 1 : 0]
  const width = command === 'line' || command === 'level' ? fields[1] : undefined
  const extend = command === 'line' ? fields[2] : undefined
  const opacity =
    command === 'line'
      ? fields[3]
      : command === 'level' || (label && command !== 'cell')
        ? fields[2]
        : command === 'cell'
          ? 100
          : fields[1]
  if (
    !validColor(color) ||
    typeof opacity !== 'number' ||
    opacity < 0 ||
    opacity > 100 ||
    (width !== undefined && (typeof width !== 'number' || width < 1 || width > 8)) ||
    (extend !== undefined && extend !== 'none' && extend !== 'right' && extend !== 'both')
  )
    return invalid('Invalid drawing style.')
  const key = command === 'cell' ? id + '/' + xy.join('/') : id
  if (!drawings.has(key) && drawings.size >= 64)
    return invalid('A script can display up to 64 drawing objects or table cells.')
  drawings.set(key, {
    id,
    kind: command,
    coordinates: xy,
    color,
    opacity,
    visible: drawings.get(key)?.visible ?? true,
    text: label ? String(fields[0] ?? '').slice(0, 100) : undefined,
    width: width as number | undefined,
    extend: extend as string | undefined,
  })
}
