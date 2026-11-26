import type { Interval } from '../market'
import { bucketTrades, type TapeTrade } from './trade-tape'

export interface FootprintSettings {
  enabled: boolean
  /** Price grouping as a multiple of the instrument tick size. */
  priceGrouping: number
  /** Minimum diagonal ratio for an imbalance (e.g. 3 = 300%). */
  imbalanceRatio: number
  /** Consecutive imbalances required for a stacked marker. */
  stacked: number
  showVolume: boolean
  showDelta: boolean
  colorMode: 'delta' | 'volume'
  /** Minimum bar spacing in pixels before cell text is drawn. */
  minTextSpacing: number
}

export const defaultFootprint: FootprintSettings = {
  enabled: false,
  priceGrouping: 1,
  imbalanceRatio: 3,
  stacked: 2,
  showVolume: true,
  showDelta: true,
  colorMode: 'delta',
  minTextSpacing: 26,
}

const integer = (n: unknown, min: number, max: number, fallback: number) =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : fallback

export function parseFootprint(input: unknown): FootprintSettings {
  const value = (input && typeof input === 'object' ? input : {}) as Partial<FootprintSettings>
  return {
    enabled: value.enabled === true,
    priceGrouping: integer(value.priceGrouping, 1, 500, defaultFootprint.priceGrouping),
    imbalanceRatio:
      typeof value.imbalanceRatio === 'number' &&
      Number.isFinite(value.imbalanceRatio) &&
      value.imbalanceRatio >= 1 &&
      value.imbalanceRatio <= 100
        ? value.imbalanceRatio
        : defaultFootprint.imbalanceRatio,
    stacked: integer(value.stacked, 1, 20, defaultFootprint.stacked),
    showVolume: value.showVolume !== false,
    showDelta: value.showDelta !== false,
    colorMode: value.colorMode === 'volume' ? 'volume' : 'delta',
    minTextSpacing:
      typeof value.minTextSpacing === 'number' &&
      Number.isFinite(value.minTextSpacing) &&
      value.minTextSpacing >= 0 &&
      value.minTextSpacing <= 200
        ? value.minTextSpacing
        : defaultFootprint.minTextSpacing,
  }
}

export interface FootprintRow {
  price: number
  low: number
  high: number
  buy: number
  sell: number
  unknown: number
  volume: number
  delta: number
  trades: number
  buyImbalance: boolean
  sellImbalance: boolean
  buyStack: number
  sellStack: number
}

export interface FootprintBar {
  timestamp: number
  rows: FootprintRow[]
  buy: number
  sell: number
  unknown: number
  volume: number
  delta: number
  poc?: number
  coverage: { from: number; to: number; count: number; sides: boolean }
}

export interface FootprintResult {
  bars: FootprintBar[]
  settings: FootprintSettings
  /** The price bucket size actually used. */
  groupSize: number
  coverage: { from?: number; to?: number; count: number; sides: boolean }
}

/**
 * Builds footprint bars exclusively from actual trade observations. Rows are
 * grouped by price bucket; unknown aggressor quantities are retained in a
 * separate column and never guessed.
 */
export function buildFootprint(
  trades: readonly TapeTrade[],
  interval: Interval,
  tickSize: number,
  settings: FootprintSettings,
  options: { anchor?: number; through?: number; maxBars?: number } = {},
): FootprintResult {
  const rows = trades.filter(
    (trade) =>
      Number.isFinite(trade.price) &&
      trade.price > 0 &&
      Number.isFinite(trade.size) &&
      trade.size > 0 &&
      (options.through === undefined || trade.time <= options.through),
  )
  const groupSize =
    Number.isFinite(tickSize) && tickSize > 0
      ? tickSize * Math.max(1, Math.floor(settings.priceGrouping))
      : 0.00000001
  const buckets = bucketTrades(rows, interval, options.anchor ?? 0)
  const bars: FootprintBar[] = []
  const maxBars = Math.max(1, Math.min(5000, options.maxBars ?? 2000))
  const keys = [...buckets.keys()].sort((a, b) => a - b).slice(-maxBars)
  for (const timestamp of keys) {
    const bucket = buckets.get(timestamp)!
    const cells = new Map<number, FootprintRow>()
    let buy = 0
    let sell = 0
    let unknown = 0
    let sides = false
    let from = Infinity
    let to = -Infinity
    for (const trade of bucket) {
      const level = Math.floor(trade.price / groupSize + 1e-9)
      const price = level * groupSize
      const cell =
        cells.get(level) ??
        ({
          price,
          low: price,
          high: price + groupSize,
          buy: 0,
          sell: 0,
          unknown: 0,
          volume: 0,
          delta: 0,
          trades: 0,
          buyImbalance: false,
          sellImbalance: false,
          buyStack: 0,
          sellStack: 0,
        } as FootprintRow)
      cell.volume += trade.size
      cell.trades++
      if (trade.side === 'buy') {
        cell.buy += trade.size
        buy += trade.size
        sides = true
      } else if (trade.side === 'sell') {
        cell.sell += trade.size
        sell += trade.size
        sides = true
      } else {
        cell.unknown += trade.size
        unknown += trade.size
      }
      from = Math.min(from, trade.time)
      to = Math.max(to, trade.time)
      cells.set(level, cell)
    }
    const sorted = [...cells.values()].sort((a, b) => a.price - b.price)
    for (const cell of sorted) cell.delta = cell.buy - cell.sell
    // Diagonal imbalance: buy volume at a level is compared with sell volume one
    // level below; sell volume with buy volume one level above. This is the
    // standard footprint bid/ask diagonal, expressed in aggressor quantities.
    const ratio = Math.max(1, settings.imbalanceRatio)
    for (let index = 1; index < sorted.length; index++) {
      const below = sorted[index - 1]
      const current = sorted[index]
      if (current.buy > 0 && current.buy >= below.sell * ratio) current.buyImbalance = true
      if (below.sell > 0 && below.sell >= current.buy * ratio) below.sellImbalance = true
    }
    let buyStack = 0
    let sellStack = 0
    for (const cell of sorted) {
      buyStack = cell.buyImbalance ? buyStack + 1 : 0
      sellStack = cell.sellImbalance ? sellStack + 1 : 0
      cell.buyStack = buyStack
      cell.sellStack = sellStack
    }
    const total = buy + sell + unknown
    const pocRow = sorted.reduce<FootprintRow | undefined>(
      (best, row) => (!best || row.volume > best.volume ? row : best),
      undefined,
    )
    bars.push({
      timestamp,
      rows: sorted,
      buy,
      sell,
      unknown,
      volume: total,
      delta: buy - sell,
      poc: pocRow ? (pocRow.low + pocRow.high) / 2 : undefined,
      coverage: {
        from: Number.isFinite(from) ? from : timestamp,
        to: Number.isFinite(to) ? to : timestamp,
        count: bucket.length,
        sides,
      },
    })
  }
  return {
    bars,
    settings,
    groupSize,
    coverage: {
      from: bars[0]?.coverage.from,
      to: bars.at(-1)?.coverage.to,
      count: rows.length,
      sides: bars.some((bar) => bar.coverage.sides),
    },
  }
}

/** True when a footprint bar has at least one stacked imbalance. */
export function stackedImbalance(bar: FootprintBar, required: number) {
  return bar.rows.some(
    (row) => row.buyStack >= required || row.sellStack >= required,
  )
}

export interface FootprintLevel {
  timestamp: number
  price: number
  buy: number
  sell: number
  unknown: number
  delta: number
}

export function footprintLevel(bar: FootprintBar, price: number): FootprintLevel | undefined {
  const row = bar.rows.find((cell) => price >= cell.low && price < cell.high)
  return row
    ? {
        timestamp: bar.timestamp,
        price: row.price,
        buy: row.buy,
        sell: row.sell,
        unknown: row.unknown,
        delta: row.delta,
      }
    : undefined
}
