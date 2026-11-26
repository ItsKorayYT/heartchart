import type {
  FeeRole,
  Order,
  OrderRole,
  OrderStatus,
  OrderType,
  PriceSource,
} from '../../lib/trading/types'

/**
 * Formatting helpers for the paper trading panels.
 *
 * Every helper returns an em dash for a missing or non-finite value so a paper
 * blotter can never render `NaN`, `undefined` or `Infinity` into the DOM.
 */
export const emptyValue = '—'

export function isFiniteValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function grouped(value: number, digits: number) {
  return value.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

/** Amount with its account currency, e.g. `10,000.00 USDT`. */
export function money(value: number | null | undefined, currency: string, digits = 2) {
  if (!isFiniteValue(value)) return emptyValue
  const places = Number.isFinite(digits) ? Math.max(0, Math.min(8, Math.trunc(digits))) : 2
  const amount = grouped(value, places)
  return currency ? `${amount} ${currency}` : amount
}

/** Amount with an explicit sign, e.g. `+12.50 USDT` / `-4.00 USDT`. */
export function signedMoney(value: number | null | undefined, currency: string, digits = 2) {
  if (!isFiniteValue(value)) return emptyValue
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  return `${sign}${money(Math.abs(value), currency, digits)}`
}

/** Base quantity without a sign, honouring the instrument quantity precision. */
export function quantity(value: number | null | undefined, precision: number) {
  if (!isFiniteValue(value)) return emptyValue
  const places = Number.isFinite(precision) ? Math.max(0, Math.min(12, Math.trunc(precision))) : 8
  const text = value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: places,
  })
  return text === '-0' ? '0' : text
}

/** Signed percentage, e.g. `+1.23%`. */
export function signedPct(value: number | null | undefined, digits = 2) {
  if (!isFiniteValue(value)) return emptyValue
  const places = Number.isFinite(digits) ? Math.max(0, Math.min(6, Math.trunc(digits))) : 2
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  return `${sign}${Math.abs(value).toFixed(places)}%`
}

/** UTC wall clock time, e.g. `14:05:09`. */
export function timeLabel(ms: number | null | undefined) {
  if (!isFiniteValue(ms) || ms <= 0) return emptyValue
  const date = new Date(ms)
  const time = date.getTime()
  if (!Number.isFinite(time)) return emptyValue
  return date.toISOString().slice(11, 19)
}

/** UTC date and time, e.g. `2026-11-26 14:05:09`. */
export function dateTimeLabel(ms: number | null | undefined) {
  if (!isFiniteValue(ms) || ms <= 0) return emptyValue
  const date = new Date(ms)
  const time = date.getTime()
  if (!Number.isFinite(time)) return emptyValue
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 19)}`
}

/** Human duration, e.g. `3h 12m`, `48s`. */
export function duration(ms: number | null | undefined) {
  if (!isFiniteValue(ms) || ms < 0) return emptyValue
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  const days = Math.floor(hours / 24)
  return `${days}d ${hours % 24}h`
}

/** Label for an order type, distinguishing protective roles. */
export function orderTypeLabel(type: OrderType, role: OrderRole = 'entry') {
  if (type === 'market') return 'Market'
  if (type === 'limit')
    return role === 'take-profit'
      ? 'Take-profit limit'
      : role === 'stop-loss'
        ? 'Stop-loss limit'
        : 'Limit'
  if (type === 'stop-market')
    return role === 'take-profit' ? 'Take profit' : role === 'stop-loss' ? 'Stop loss' : 'Stop market'
  return role === 'take-profit'
    ? 'Take-profit limit'
    : role === 'stop-loss'
      ? 'Stop-loss limit'
      : 'Stop limit'
}

function statusText(status: OrderStatus) {
  if (status === 'open') return 'Open'
  if (status === 'filled') return 'Filled'
  if (status === 'cancelled') return 'Cancelled'
  return 'Rejected'
}

/** Order status label. Accepts an order record or a bare status string. */
export function statusLabel(order: Order | OrderStatus) {
  const status = typeof order === 'string' ? order : order.status
  return statusText(status)
}

/** Maker / taker label for a simulated fee. */
export function feeRoleLabel(role: FeeRole | null | undefined) {
  if (role === 'maker') return 'Maker'
  if (role === 'taker') return 'Taker'
  return emptyValue
}

/** Which price the simulation used, spelled out for the ticket. */
export function priceSourceLabel(source: PriceSource | null | undefined) {
  if (source === 'last') return 'Last'
  if (source === 'mark') return 'Mark'
  if (source === 'mid') return 'Mid'
  return emptyValue
}
