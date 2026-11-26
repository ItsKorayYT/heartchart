import type { Instrument } from '../exchanges/types'
import type { FootprintBar } from './footprint'
import type { TapeTrade } from './trade-tape'

export interface DeltaPoint {
  timestamp: number
  delta: number
  cumulative: number
  price: number
}

/** Per-bar delta and cumulative delta. Resets at explicit session boundaries. */
export function deltaSeries(
  bars: FootprintBar[],
  options: { resetBefore?: number; sessionStarts?: Set<number> } = {},
): DeltaPoint[] {
  let cumulative = 0
  const points: DeltaPoint[] = []
  for (const bar of bars) {
    if (options.resetBefore !== undefined && bar.timestamp < options.resetBefore) continue
    if (options.sessionStarts?.has(bar.timestamp)) cumulative = 0
    cumulative += bar.delta
    points.push({
      timestamp: bar.timestamp,
      delta: bar.delta,
      cumulative,
      price: bar.rows.length ? (bar.rows[0].low + bar.rows.at(-1)!.high) / 2 : 0,
    })
  }
  return points
}

/**
 * A simple, deterministic delta divergence: price makes a higher high while
 * cumulative delta fails to make a higher high (bearish), or price makes a
 * lower low while cumulative delta makes a higher low (bullish).
 */
export function deltaDivergence(points: DeltaPoint[], lookback = 10) {
  const span = Math.max(2, Math.min(200, Math.floor(lookback)))
  const output: { timestamp: number; kind: 'bearish' | 'bullish' }[] = []
  for (let index = span; index < points.length; index++) {
    const current = points[index]
    let priorPriceHigh = -Infinity
    let priorPriceLow = Infinity
    let priorDeltaHigh = -Infinity
    let priorDeltaLow = Infinity
    for (let i = index - span; i < index; i++) {
      priorPriceHigh = Math.max(priorPriceHigh, points[i].price)
      priorPriceLow = Math.min(priorPriceLow, points[i].price)
      priorDeltaHigh = Math.max(priorDeltaHigh, points[i].cumulative)
      priorDeltaLow = Math.min(priorDeltaLow, points[i].cumulative)
    }
    if (current.price > priorPriceHigh && current.cumulative < priorDeltaHigh)
      output.push({ timestamp: current.timestamp, kind: 'bearish' })
    else if (current.price < priorPriceLow && current.cumulative > priorDeltaLow)
      output.push({ timestamp: current.timestamp, kind: 'bullish' })
  }
  return output
}

export interface FlowWindow {
  buy: number
  sell: number
  unknown: number
  volume: number
  delta: number
  imbalance: number
  count: number
  from?: number
  to?: number
}

/** Rolling aggressor imbalance over the most recent `windowMs`. */
export function rollingFlow(
  trades: readonly TapeTrade[],
  windowMs: number,
  now = trades.at(-1)?.time ?? 0,
): FlowWindow {
  const from = now - Math.max(1, windowMs)
  let buy = 0
  let sell = 0
  let unknown = 0
  let count = 0
  for (let index = trades.length - 1; index >= 0; index--) {
    const trade = trades[index]
    if (trade.time < from) break
    if (trade.time > now) continue
    count++
    if (trade.side === 'buy') buy += trade.size
    else if (trade.side === 'sell') sell += trade.size
    else unknown += trade.size
  }
  const volume = buy + sell + unknown
  const sided = buy + sell
  return {
    buy,
    sell,
    unknown,
    volume,
    delta: buy - sell,
    imbalance: sided > 0 ? (buy - sell) / sided : 0,
    count,
    from: count ? Math.max(from, trades.find((trade) => trade.time >= from)?.time ?? from) : undefined,
    to: count ? now : undefined,
  }
}

export function largeTrades(trades: readonly TapeTrade[], minimum: number) {
  const threshold = Math.max(0, Number.isFinite(minimum) ? minimum : 0)
  return trades.filter((trade) => trade.size >= threshold)
}

/** Buy/sell distribution by size bucket, used by the order-flow panel. */
export function sizeDistribution(trades: readonly TapeTrade[], buckets = 6) {
  const count = Math.max(1, Math.min(20, Math.floor(buckets)))
  if (!trades.length) return []
  const sizes = trades.map((trade) => trade.size).sort((a, b) => a - b)
  const min = sizes[0]
  const max = sizes[sizes.length - 1]
  const step = max > min ? (max - min) / count : 0
  const rows = Array.from({ length: count }, (_, index) => ({
    low: min + index * step,
    high: step ? min + (index + 1) * step : min,
    buy: 0,
    sell: 0,
    unknown: 0,
  }))
  for (const trade of trades) {
    const index = step
      ? Math.max(0, Math.min(count - 1, Math.floor((trade.size - min) / step)))
      : 0
    const row = rows[index]
    if (trade.side === 'buy') row.buy += trade.size
    else if (trade.side === 'sell') row.sell += trade.size
    else row.unknown += trade.size
  }
  return rows
}

/**
 * Quantity unit for order-flow displays. Heartchart normalises provider trades
 * to base units; when the instrument reports contract volume instead we retain
 * the native unit and label it rather than pretending it is base volume.
 */
export function quantityUnit(instrument?: Pick<Instrument, 'base' | 'volumeSemantics' | 'contractSize'>) {
  if (!instrument) return { unit: 'units', base: false }
  if (instrument.volumeSemantics === 'contracts' || instrument.volumeSemantics === 'quote')
    return { unit: instrument.volumeSemantics === 'contracts' ? 'contracts' : 'quote', base: false }
  return { unit: instrument.base || 'base', base: true }
}

export function aggressionBreakdown(trades: readonly TapeTrade[]) {
  let buy = 0
  let sell = 0
  let unknown = 0
  for (const trade of trades) {
    if (trade.side === 'buy') buy += trade.size
    else if (trade.side === 'sell') sell += trade.size
    else unknown += trade.size
  }
  const total = buy + sell + unknown
  return {
    buy,
    sell,
    unknown,
    total,
    buyShare: total ? buy / total : 0,
    sellShare: total ? sell / total : 0,
  }
}

/** Plain-language completeness label for a live-accumulated tape. */
export function coverageLabel(coverage: { from?: number; to?: number; count: number }, now = Date.now()) {
  if (!coverage.count || !coverage.from)
    return 'No trade observations accumulated yet.'
  const from = new Date(coverage.from).toISOString()
  const to = coverage.to ? new Date(coverage.to).toISOString() : new Date(now).toISOString()
  return `Live-accumulated trades ${from} → ${to} · ${coverage.count.toLocaleString('en-US')} observations · history before the tape started is not available.`
}
