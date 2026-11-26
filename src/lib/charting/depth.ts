import type { BookLevel, OrderBook } from '../exchanges/types'

export interface DepthSettings {
  enabled: boolean
  /** Percentage of mid price to include on each side. */
  rangePercent: number
  /** Aggregate levels into multiples of the tick size. */
  tickMultiple: number
  maxLevels: number
  /** Heatmap sample interval (ms); snapshots are throttled to this rate. */
  sampleMs: number
  maxSnapshots: number
  showHeatmap: boolean
}

export const defaultDepthSettings: DepthSettings = {
  enabled: false,
  rangePercent: 0.5,
  tickMultiple: 1,
  maxLevels: 60,
  sampleMs: 1000,
  maxSnapshots: 240,
  showHeatmap: false,
}

const num = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback

export function parseDepthSettings(input: unknown): DepthSettings {
  const value = (input && typeof input === 'object' ? input : {}) as Partial<DepthSettings>
  return {
    enabled: value.enabled === true,
    rangePercent: num(value.rangePercent, 0.01, 20, defaultDepthSettings.rangePercent),
    tickMultiple: num(value.tickMultiple, 1, 100, defaultDepthSettings.tickMultiple),
    maxLevels: Math.round(num(value.maxLevels, 5, 500, defaultDepthSettings.maxLevels)),
    sampleMs: Math.round(num(value.sampleMs, 50, 60000, defaultDepthSettings.sampleMs)),
    maxSnapshots: Math.round(num(value.maxSnapshots, 10, 1000, defaultDepthSettings.maxSnapshots)),
    showHeatmap: value.showHeatmap === true,
  }
}

export interface DepthRow {
  price: number
  size: number
  total: number
}

export interface DepthCurves {
  bids: DepthRow[]
  asks: DepthRow[]
  spread?: number
  spreadPercent?: number
  mid?: number
  bidVolume: number
  askVolume: number
  imbalance: number
}

function bucketPrice(price: number, tick: number, multiple: number, side: 'bid' | 'ask') {
  const width = Math.max(1e-12, tick * Math.max(1, multiple))
  const units = price / width
  return (side === 'bid' ? Math.floor(units) : Math.ceil(units)) * width
}

function cumulative(levels: BookLevel[], side: 'bid' | 'ask', tick: number, multiple: number, maxLevels: number) {
  const rows: DepthRow[] = []
  let total = 0
  for (const level of levels) {
    if (!Number.isFinite(level.price) || level.price <= 0 || !Number.isFinite(level.size) || level.size <= 0)
      continue
    const price = bucketPrice(level.price, tick, multiple, side)
    const last = rows.at(-1)
    total += level.size
    if (last && Math.abs(last.price - price) < 1e-12) {
      last.size += level.size
      last.total = total
    } else {
      if (rows.length >= maxLevels) break
      rows.push({ price, size: level.size, total })
    }
  }
  return rows
}

/**
 * Cumulative depth curves around the mid price. This describes resting
 * liquidity only; executions are never inferred from book snapshots.
 */
export function depthCurves(book: OrderBook | undefined, tick: number, settings: DepthSettings): DepthCurves {
  if (!book?.bids?.length || !book?.asks?.length)
    return { bids: [], asks: [], bidVolume: 0, askVolume: 0, imbalance: 0 }
  const bestBid = Math.max(...book.bids.map((level) => level.price))
  const bestAsk = Math.min(...book.asks.map((level) => level.price))
  if (!(bestBid > 0) || !(bestAsk > 0))
    return { bids: [], asks: [], bidVolume: 0, askVolume: 0, imbalance: 0 }
  const mid = (bestBid + bestAsk) / 2
  const limit = mid * (settings.rangePercent / 100)
  const bids = cumulative(
    book.bids.filter((level) => level.price >= mid - limit).sort((a, b) => b.price - a.price),
    'bid',
    tick,
    settings.tickMultiple,
    settings.maxLevels,
  )
  const asks = cumulative(
    book.asks.filter((level) => level.price <= mid + limit).sort((a, b) => a.price - b.price),
    'ask',
    tick,
    settings.tickMultiple,
    settings.maxLevels,
  )
  const bidVolume = bids.at(-1)?.total ?? 0
  const askVolume = asks.at(-1)?.total ?? 0
  const total = bidVolume + askVolume
  return {
    bids,
    asks,
    spread: bestAsk - bestBid,
    spreadPercent: ((bestAsk - bestBid) / mid) * 100,
    mid,
    bidVolume,
    askVolume,
    imbalance: total > 0 ? (bidVolume - askVolume) / total : 0,
  }
}

export interface DepthSnapshot {
  time: number
  bids: DepthRow[]
  asks: DepthRow[]
  mid: number
  bidVolume: number
  askVolume: number
}

/**
 * Bounded live order-book history for the heatmap. It starts accumulating when
 * created; no historical snapshots are fabricated. Resting size is stored as
 * accumulated book liquidity, never as executed volume.
 */
export class DepthHistory {
  private rows: DepthSnapshot[] = []
  private lastSample = 0
  readonly settings: DepthSettings
  readonly startedAt = Date.now()

  constructor(settings: DepthSettings) {
    this.settings = settings
  }

  get snapshots(): readonly DepthSnapshot[] {
    return this.rows
  }

  get coverage() {
    return {
      from: this.rows[0]?.time,
      to: this.rows.at(-1)?.time,
      count: this.rows.length,
      startedAt: this.startedAt,
    }
  }

  accept(book: OrderBook, tick: number, now = Date.now()) {
    if (!this.settings.enabled) return false
    if (now - this.lastSample < this.settings.sampleMs) return false
    const curves = depthCurves(book, tick, this.settings)
    if (!curves.bids.length || !curves.asks.length) return false
    this.lastSample = now
    this.rows.push({
      time: now,
      bids: curves.bids,
      asks: curves.asks,
      mid: curves.mid ?? 0,
      bidVolume: curves.bidVolume,
      askVolume: curves.askVolume,
    })
    if (this.rows.length > this.settings.maxSnapshots)
      this.rows.splice(0, this.rows.length - this.settings.maxSnapshots)
    return true
  }

  clear() {
    this.rows = []
    this.lastSample = 0
  }

  /** Heatmap cells in price buckets across the accumulated snapshots. */
  heatmap(buckets = 48) {
    if (!this.rows.length) return { times: [] as number[], prices: [] as number[], cells: [] as { time: number; price: number; size: number; side: 'bid' | 'ask' }[] }
    let min = Infinity
    let max = -Infinity
    for (const row of this.rows) {
      min = Math.min(min, row.mid)
      max = Math.max(max, row.mid)
    }
    const span = Math.max(1e-9, (max - min) * (this.settings.rangePercent / 100) * 2)
    const low = min - span
    const bucketCount = Math.max(8, Math.min(200, Math.floor(buckets)))
    const width = (span * 2) / bucketCount
    const prices = Array.from({ length: bucketCount }, (_, index) => low + index * width)
    const times = this.rows.map((row) => row.time)
    const cells: { time: number; price: number; size: number; side: 'bid' | 'ask' }[] = []
    for (const row of this.rows) {
      for (const [side, sideRows] of [
        ['bid', row.bids],
        ['ask', row.asks],
      ] as const)
        for (const level of sideRows) {
          const index = Math.max(
            0,
            Math.min(bucketCount - 1, Math.floor((level.price - low) / width)),
          )
          cells.push({ time: row.time, price: prices[index], size: level.size, side })
        }
    }
    return { times, prices, cells }
  }
}
