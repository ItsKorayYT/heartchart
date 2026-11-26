import { durationMs, isInterval } from '../market'
import type { Literal } from './syntax'

const hour = 3_600_000,
  day = 24 * hour
const maxTextLength = 512

function replaceLiteral(text: string, search: string, replacement: string) {
  let result = ''
  let from = 0
  while (result.length < maxTextLength) {
    const match = text.indexOf(search, from)
    const remaining = maxTextLength - result.length
    if (match < 0) return result + text.slice(from, from + remaining)
    const end = Math.min(match, from + remaining)
    result += text.slice(from, end)
    result += replacement.slice(0, maxTextLength - result.length)
    from = match + search.length
  }
  return result
}

export function utility(name: string, a: Literal, b: Literal, c: Literal): Literal {
  if (a === undefined) return
  if (name === 'timeframe.seconds') {
    const frame = typeof a === 'string' && a !== '1M' ? a.toLowerCase() : a
    return isInterval(frame) ? durationMs(frame) / 1000 : undefined
  }
  if (name === 'price.round') {
    if (typeof b !== 'number' || b <= 0) return
    const rounded = Math.round(Number(a) / b) * b
    return Number.isFinite(rounded) ? rounded : undefined
  }
  if (name.startsWith('time.')) {
    const stamp = Number(a)
    if (Math.abs(stamp) > 8.64e15) return
    const date = new Date(stamp)
    if (name === 'time.hour') return date.getUTCHours()
    if (name === 'time.minute') return date.getUTCMinutes()
    if (name === 'time.dayofweek') return date.getUTCDay()
    if (name === 'time.day') return date.getUTCDate()
    if (name === 'time.month') return date.getUTCMonth() + 1
    if (name === 'time.year') return date.getUTCFullYear()
    if (name === 'time.utc_day_start') return Math.floor(stamp / day) * day
    const from = Number(b),
      to = Number(c)
    if (![from, to].every((n) => Number.isInteger(n) && n >= 0 && n <= 1440)) return
    const minute = date.getUTCHours() * 60 + date.getUTCMinutes()
    return from <= to ? minute >= from && minute < to : minute >= from || minute < to
  }
  const text = String(a)
  switch (name) {
    case 'str.length':
      return text.length
    case 'str.lower':
      return text.toLowerCase().slice(0, maxTextLength)
    case 'str.upper':
      return text.toUpperCase().slice(0, maxTextLength)
    case 'str.tostring':
      return text.slice(0, maxTextLength)
    case 'str.tonumber': {
      if (!text.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text.trim())) return
      const value = Number(text)
      return Number.isFinite(value) ? value : undefined
    }
    case 'str.concat':
      return typeof b === 'string' ? (text + b).slice(0, maxTextLength) : undefined
    case 'str.contains':
      return typeof b === 'string' ? text.includes(b) : undefined
    case 'str.index_of':
      return typeof b === 'string' ? text.indexOf(b) : undefined
    case 'str.substring':
      return typeof b === 'number' &&
        typeof c === 'number' &&
        Number.isInteger(b) &&
        Number.isInteger(c) &&
        b >= 0 &&
        c >= b
        ? text.slice(b, c)
        : undefined
    case 'str.replace':
      return typeof b === 'string' && b.length && typeof c === 'string'
        ? replaceLiteral(text, b, c)
        : undefined
    case 'str.format':
      return b === undefined ? undefined : replaceLiteral(text, '{}', String(b))
  }
}
