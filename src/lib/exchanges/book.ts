import type { BookLevel, OrderBook } from './types'

type WireLevel = [string, string] | [string, string, string] | [string, string, string, string]

const numeric = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

export function levels(rows: WireLevel[] | undefined, scale = 1): BookLevel[] {
  const out: BookLevel[] = []
  for (const row of rows ?? []) {
    const price = numeric(row?.[0])
    const size = numeric(row?.[1])
    if (price === undefined || size === undefined || price <= 0 || size < 0)
      continue
    if (size === 0) continue
    const orders = numeric(row?.[3])
    out.push({
      price,
      size: size * scale,
      ...(orders !== undefined && orders > 0 ? { orders } : {}),
    })
  }
  return out
}

export function sortBook(
  bids: BookLevel[],
  asks: BookLevel[],
  time: number,
): OrderBook {
  return {
    bids: [...bids].sort((a, b) => b.price - a.price),
    asks: [...asks].sort((a, b) => a.price - b.price),
    time,
  }
}

export function snapshotBook(
  bids: WireLevel[] | undefined,
  asks: WireLevel[] | undefined,
  time: number,
  scale = 1,
): OrderBook {
  return sortBook(levels(bids, scale), levels(asks, scale), time)
}

/** Applies absolute changes to a side. A zero size removes the level. */
export function patchLevels(
  current: BookLevel[],
  changes: WireLevel[] | undefined,
  scale = 1,
  descending = false,
): BookLevel[] {
  const map = new Map<number, BookLevel>()
  for (const level of current) map.set(level.price, level)
  for (const change of changes ?? []) {
    const price = numeric(change?.[0])
    const size = numeric(change?.[1])
    if (price === undefined || size === undefined) continue
    if (size <= 0) {
      map.delete(price)
      continue
    }
    const orders = numeric(change?.[3])
    const old = map.get(price)
    map.set(price, {
      price,
      size: size * scale,
      ...(orders !== undefined && orders > 0
        ? { orders }
        : old?.orders !== undefined
          ? { orders: old.orders }
          : {}),
    })
  }
  return [...map.values()].sort((a, b) =>
    descending ? b.price - a.price : a.price - b.price,
  )
}

export function top(book: OrderBook | undefined, depth: number) {
  return book
    ? { bids: book.bids.slice(0, depth), asks: book.asks.slice(0, depth) }
    : undefined
}

interface BybitMessage {
  s?: string
  b?: WireLevel[]
  a?: WireLevel[]
  u?: number
  seq?: number
}

export interface BookResult {
  book?: OrderBook
  resync?: boolean
}

const finiteInt = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/**
 * Bybit publishes a snapshot followed by absolute deltas. `u` increases by
 * one per delta, so a jump means updates were lost and the book must be
 * reloaded from REST.
 */
export class BybitBook {
  book?: OrderBook
  lastU = 0
  lastSeq = 0

  apply(type: string, data: BybitMessage, time: number): BookResult {
    if (type === 'snapshot') {
      this.book = snapshotBook(data.b, data.a, time)
      this.lastU = finiteInt(data.u)
      this.lastSeq = finiteInt(data.seq)
      return { book: this.book }
    }
    if (!this.book) return { resync: true }
    const u = finiteInt(data.u)
    if (!u || u <= this.lastU) return {}
    if (this.lastU && u > this.lastU + 1) {
      this.book = undefined
      return { resync: true }
    }
    this.book = {
      bids: patchLevels(this.book.bids, data.b, 1, true),
      asks: patchLevels(this.book.asks, data.a, 1, false),
      time,
    }
    this.lastU = u
    this.lastSeq = finiteInt(data.seq)
    return { book: this.book }
  }

  restore(book: OrderBook, u: number, seq: number) {
    this.book = book
    this.lastU = u
    this.lastSeq = seq
  }
}

interface OkxMessage {
  asks?: WireLevel[]
  bids?: WireLevel[]
  ts?: string
  seqId?: number
  prevSeqId?: number
}

/**
 * OKX publishes a snapshot and updates with an explicit previous sequence.
 * A mismatch means the local book is no longer continuous.
 */
export class OkxBook {
  book?: OrderBook
  lastSeq = 0
  scale = 1

  constructor(scale = 1) {
    this.scale = scale
  }

  snapshot(data: OkxMessage, time = Date.now()): BookResult {
    this.book = snapshotBook(data.bids, data.asks, Number(data.ts) || time, this.scale)
    this.lastSeq = finiteInt(data.seqId)
    return { book: this.book }
  }

  update(data: OkxMessage, time = Date.now()): BookResult {
    if (!this.book) return { resync: true }
    const seq = finiteInt(data.seqId)
    if (!seq || seq <= this.lastSeq) return {}
    if (finiteInt(data.prevSeqId) !== this.lastSeq) {
      this.book = undefined
      return { resync: true }
    }
    this.book = {
      bids: patchLevels(this.book.bids, data.bids, this.scale, true),
      asks: patchLevels(this.book.asks, data.asks, this.scale, false),
      time: Number(data.ts) || time,
    }
    this.lastSeq = seq
    return { book: this.book }
  }

  restore(book: OrderBook, seq: number) {
    this.book = book
    this.lastSeq = seq
  }
}
