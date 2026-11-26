import type { ExchangeHub } from '../exchanges/hub'
import type { Trade } from '../exchanges/types'
import type { Interval } from '../market'
import { durationMs } from '../market'

export type Aggressor = 'buy' | 'sell' | 'unknown'

export interface TapeTrade {
  id: string
  time: number
  price: number
  size: number
  /** Venue-provided aggressor. Missing/unrecognised sides remain unknown. */
  side: Aggressor
}

export interface TapeCoverage {
  /** First trade observed after the tape started, or the earliest seeded trade. */
  from?: number
  to?: number
  count: number
  /** True only for a full exchange-provided history; live tapes are incomplete. */
  complete: boolean
  /** True when at least one trade carried explicit aggressor information. */
  sides: boolean
}

const MAX_TRADES = 20000
const MAX_IDS = 40000

/**
 * Bounded, deduplicated trade tape. It never fabricates observations and never
 * guesses an aggressor side: unknown venue sides stay unknown.
 */
export class TradeTape {
  private rows: TapeTrade[] = []
  private ids = new Set<string>()
  private listeners = new Set<() => void>()
  revision = 0
  readonly capacity: number
  private started = Date.now()

  constructor(capacity = MAX_TRADES) {
    this.capacity = Math.max(100, Math.min(MAX_TRADES, capacity))
  }

  get trades(): readonly TapeTrade[] {
    return this.rows
  }

  get coverage(): TapeCoverage {
    let sides = false
    for (const trade of this.rows) {
      if (trade.side !== 'unknown') sides = true
      if (sides) break
    }
    return {
      from: this.rows[0]?.time,
      to: this.rows[this.rows.length - 1]?.time,
      count: this.rows.length,
      complete: false,
      sides,
    }
  }

  /** Earliest observation time the tape can still answer for. */
  get start() {
    return this.rows[0]?.time ?? this.started
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  accept(input: readonly Trade[]) {
    let changed = false
    for (const trade of input) {
      if (
        !trade ||
        typeof trade.id !== 'string' ||
        !trade.id ||
        !Number.isFinite(trade.time) ||
        trade.time <= 0 ||
        !Number.isFinite(trade.price) ||
        trade.price <= 0 ||
        !Number.isFinite(trade.size) ||
        trade.size <= 0
      )
        continue
      const key = trade.time + '/' + trade.id
      if (this.ids.has(key)) continue
      this.ids.add(key)
      const side: Aggressor =
        trade.side === 'buy' || trade.side === 'sell' ? trade.side : 'unknown'
      const row: TapeTrade = {
        id: trade.id,
        time: trade.time,
        price: trade.price,
        size: trade.size,
        side,
      }
      // Keep the buffer sorted even when REST seeds arrive slightly out of order.
      const last = this.rows.at(-1)
      if (!last || row.time >= last.time) this.rows.push(row)
      else {
        let index = this.rows.length - 1
        while (index > 0 && this.rows[index - 1].time > row.time) index--
        this.rows.splice(index, 0, row)
      }
      changed = true
    }
    if (this.rows.length > this.capacity) this.rows.splice(0, this.rows.length - this.capacity)
    while (this.ids.size > MAX_IDS) this.ids.delete(this.ids.values().next().value!)
    if (changed) {
      this.revision++
      for (const listener of this.listeners) listener()
    }
    return changed
  }

  /** Trades in [from, to], used by profiles and footprints. */
  between(from: number, to: number) {
    return this.rows.filter((trade) => trade.time >= from && trade.time <= to)
  }

  clear() {
    this.rows = []
    this.ids.clear()
    this.revision++
    for (const listener of this.listeners) listener()
  }
}

type Entry = { tape: TradeTape; users: number; stop: () => void; seeding: Promise<void> }
const pools = new WeakMap<ExchangeHub, Map<string, Entry>>()

export interface TapeOptions {
  /** Ask the provider for its most recent trades once, clearly marked as partial. */
  seed?: number
}

/**
 * Reference-counted tape subscription. All footprints, profile layers and
 * order-flow panels for one market share a single exchange subscription.
 */
export function observeTape(hub: ExchangeHub, market: string, options: TapeOptions = {}) {
  let entries = pools.get(hub)
  if (!entries) {
    entries = new Map()
    pools.set(hub, entries)
  }
  const key = market
  let entry = entries.get(key)
  if (!entry) {
    const tape = new TradeTape()
    const stop = hub.subscribeTrades(market, (trades) => tape.accept(trades))
    const seeding = options.seed
      ? hub
          .trades(market, options.seed)
          .then((trades) => {
            tape.accept(trades)
          })
          .catch(() => undefined)
      : Promise.resolve()
    entry = { tape, users: 0, stop, seeding }
    entries.set(key, entry)
  }
  const active = entry
  active.users++
  let closed = false
  return {
    tape: active.tape,
    close: () => {
      if (closed) return
      closed = true
      if (--active.users === 0) {
        active.stop()
        entries!.delete(key)
      }
    },
  }
}

/** Groups trades into bar buckets without forward-filling any observation. */
export function bucketTrades(trades: readonly TapeTrade[], interval: Interval, anchor = 0) {
  const buckets = new Map<number, TapeTrade[]>()
  if (interval === '1M') {
    for (const trade of trades) {
      const date = new Date(trade.time)
      const key = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
      const rows = buckets.get(key)
      if (rows) rows.push(trade)
      else buckets.set(key, [trade])
    }
    return buckets
  }
  const step = durationMs(interval)
  for (const trade of trades) {
    const key = anchor + Math.floor((trade.time - anchor) / step) * step
    const rows = buckets.get(key)
    if (rows) rows.push(trade)
    else buckets.set(key, [trade])
  }
  return buckets
}
