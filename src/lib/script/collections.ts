import type { Kind, Signature } from './builtins'
import type { Literal } from './syntax'

export type ElementKind = 'number' | 'boolean' | 'string'
export type CollectionKind = 'number[]' | 'boolean[]' | 'string[]'
export interface Collection {
  element: ElementKind
  items: Literal[]
}
export const isCollection = (value: unknown): value is Collection =>
  !!value && typeof value === 'object' && Object.hasOwn(value, 'items')
export const isCollectionKind = (kind: unknown): kind is CollectionKind =>
  kind === 'number[]' || kind === 'boolean[]' || kind === 'string[]'

const result = (name: string, ...parameters: Signature['parameters']) => ({
  name,
  parameters,
  usage: 'array.' + name + '(' + parameters.map((p) => p.name).join(', ') + ')',
})
const items = { name: 'items', type: 'any' as const },
  value = { name: 'value', type: 'any' as const },
  index = { name: 'index', type: 'number' as const }
export const arrayFunctions = new Map(
  [
    result('new_float'),
    result('new_bool'),
    result('new_string'),
    result('size', items),
    result('get', items, index),
    result('set', items, index, value),
    result('push', items, value),
    result('pop', items),
    result('shift', items),
    result('unshift', items, value),
    result('insert', items, index, value),
    result('remove', items, index),
    result('clear', items),
    result('copy', items),
    result('min', items),
    result('max', items),
    result('sum', items),
    result('avg', items),
    result('median', items),
    result('stdev', items),
    result('sort', items),
    result('index_of', items, value),
  ].map((item) => [item.name, item]),
)
export const mutations = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'insert',
  'remove',
  'set',
  'clear',
  'sort',
])
const statistics = new Set(['min', 'max', 'sum', 'avg', 'median', 'stdev'])
const creators = new Map<string, CollectionKind>([
  ['new_float', 'number[]'],
  ['new_bool', 'boolean[]'],
  ['new_string', 'string[]'],
])

export function arrayType(name: string, types: Kind[], invalid: (message: string) => never): Kind {
  const collection = creators.get(name)
  if (collection) return collection
  if (!isCollectionKind(types[0])) return invalid('Pass a typed array as the first argument.')
  const element = types[0].slice(0, -2) as ElementKind
  if (statistics.has(name) && element !== 'number')
    return invalid('This statistic requires a numeric array.')
  if (
    (name === 'push' ||
      name === 'unshift' ||
      name === 'index_of' ||
      name === 'insert' ||
      name === 'set') &&
    types.at(-1) !== element &&
    types.at(-1) !== 'missing' &&
    !(element === 'string' && types.at(-1) === 'color')
  )
    return invalid('Array value must be ' + element + '.')
  if (name === 'get') return element
  if (name === 'size' || name === 'index_of' || statistics.has(name)) return 'number'
  return types[0]
}

const arrayLimit = 256
export function collectionCall(
  name: string,
  args: (Literal | Collection)[],
  charge: (cost: number) => void,
  invalid: (message: string) => never,
): Literal | Collection {
  const creation = creators.get(name)
  if (creation) return { element: creation.slice(0, -2) as ElementKind, items: [] }
  const array = args[0]
  if (!isCollection(array)) return
  const items = array.items,
    rawIndex = args[1]
  const indexed = ['get', 'set', 'insert', 'remove'].includes(name)
  if (
    indexed &&
    (typeof rawIndex !== 'number' ||
      !Number.isInteger(rawIndex) ||
      rawIndex < 0 ||
      rawIndex > items.length ||
      (name !== 'insert' && rawIndex === items.length))
  ) {
    if (name === 'get') return
    return invalid('Array index is outside its bounds.')
  }
  const i = rawIndex as number
  if (name === 'size') return items.length
  if (name === 'get') return items[i]
  charge(items.length)
  if (name === 'index_of') return items.indexOf(args[1] as Literal)
  if (statistics.has(name)) {
    const finite = items.filter(
      (item): item is number => typeof item === 'number' && Number.isFinite(item),
    )
    if (!finite.length) return
    if (name === 'median') {
      charge(finite.length * Math.ceil(Math.log2(finite.length + 1)))
      finite.sort((a, b) => a - b)
      const middle = Math.floor(finite.length / 2)
      return finite.length % 2 ? finite[middle] : (finite[middle - 1] + finite[middle]) / 2
    }
    if (name === 'min' || name === 'max') return (name === 'min' ? Math.min : Math.max)(...finite)
    const sum = finite.reduce((a, b) => a + b, 0)
    if (name === 'sum') return sum
    const mean = sum / finite.length
    return name === 'avg'
      ? mean
      : Math.sqrt(finite.reduce((a, b) => a + (b - mean) ** 2, 0) / finite.length)
  }
  const next = name === 'clear' ? [] : [...items]
  if (['push', 'unshift', 'insert'].includes(name) && items.length >= arrayLimit)
    return invalid('An array can contain at most 256 elements.')
  switch (name) {
    case 'push':
      next.push(args[1] as Literal)
      break
    case 'unshift':
      next.unshift(args[1] as Literal)
      break
    case 'pop':
      next.pop()
      break
    case 'shift':
      next.shift()
      break
    case 'set':
      next[i] = args[2] as Literal
      break
    case 'insert':
      next.splice(i, 0, args[2] as Literal)
      break
    case 'remove':
      next.splice(i, 1)
      break
    case 'sort':
      charge(next.length * Math.ceil(Math.log2(next.length + 1)))
      next.sort((a, b) =>
        typeof a === 'number' && typeof b === 'number'
          ? a - b
          : String(a) < String(b)
            ? -1
            : String(a) > String(b)
              ? 1
              : 0,
      )
      break
  }
  return { element: array.element, items: next }
}
