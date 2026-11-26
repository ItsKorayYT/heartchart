import type { ExchangeHub } from './exchanges/hub'
import type { Trade } from './exchanges/types'
import { durationMs, type Interval } from './market'
import { candleEnd } from './replay'
import { sessionCalendar } from './session-studies'
import { line, type AdvancedStudy, type StudyBar } from './advanced-study-types'

export type SideVolume = { buy: number; sell: number }
/** Trades collected after subscription must reconcile to reported base volume. */
export function reportedFlow(bar: StudyBar, observed?: SideVolume): SideVolume | undefined {
  if (bar.volume === undefined || !Number.isFinite(bar.volume) || bar.volume < 0) return
  if (bar.buyVolume !== undefined && Number.isFinite(bar.buyVolume) && bar.buyVolume >= 0 && bar.buyVolume <= bar.volume)
    return { buy: bar.buyVolume, sell: bar.volume - bar.buyVolume }
  if (observed && Math.abs(observed.buy + observed.sell - bar.volume) <= Math.max(1e-10, bar.volume * 1e-8))
    return observed
}

export function flowBucket(time: number, interval: Interval, anchor: number) {
  if (interval !== '1M') {
    const step = durationMs(interval)
    return anchor + Math.floor((time - anchor) / step) * step
  }
  const date = new Date(anchor + 86400000)
  const offset = anchor - Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
  const shifted = new Date(time - offset)
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) + offset
}

export class TradeFlow {
  readonly bins = new Map<number, SideVolume>()
  private ids = new Set<string>()
  private latest = 0
  private start?: number
  revision = 0
  constructor(private interval: Interval, private anchor: number, private since: number) {}

  accept(trades: Trade[]) {
    for (const trade of trades) {
      const id = trade.time + '/' + trade.id
      if (!Number.isFinite(trade.time) || trade.time < this.since || !Number.isFinite(trade.size) ||
        trade.size <= 0 || !trade.id || (trade.side !== 'buy' && trade.side !== 'sell') || this.ids.has(id)) continue
      // The first observed bucket may have started before the subscription was acknowledged.
      if (this.start === undefined) this.start = candleEnd(flowBucket(trade.time, this.interval, this.anchor), this.interval)
      if (trade.time < this.start || trade.time < this.latest - 120000) continue
      this.latest = Math.max(this.latest, trade.time)
      this.ids.add(id)
      const key = flowBucket(trade.time, this.interval, this.anchor)
      const row = this.bins.get(key) ?? { buy: 0, sell: 0 }
      this.bins.set(key, { ...row, [trade.side]: row[trade.side] + trade.size })
      this.revision++
      if (this.ids.size > 20000) this.ids.delete(this.ids.keys().next().value!)
      if (this.bins.size > 5000) this.bins.delete(this.bins.keys().next().value!)
    }
  }
}

type Feed = { series: TradeFlow; stop: () => void; users: number }
const feeds = new WeakMap<ExchangeHub, Map<string, Feed>>()
export function observeFlow(hub: ExchangeHub, market: string, interval: Interval, anchor: number) {
  let entries = feeds.get(hub)
  if (!entries) { entries = new Map(); feeds.set(hub, entries) }
  const id = JSON.stringify([market, interval, anchor])
  let feed = entries.get(id)
  if (!feed) {
    const series = new TradeFlow(interval, anchor, Date.now())
    feed = { series, users: 0, stop: hub.subscribeTrades(market, (trades) => series.accept(trades)) }
    entries.set(id, feed)
  }
  const active = feed
  active.users++
  let closed = false
  return { series: active.series, close: () => {
    if (closed) return
    closed = true
    if (--active.users === 0) { active.stop(); entries.delete(id) }
  } }
}

const description = 'Uses reported taker base quantity or live trades reconciled to candle volume. Uncovered history stays blank.'
export const orderFlowStudies: Record<string, AdvancedStudy> = {
  TAKER: {
    label: 'Taker Buy/Sell Volume', category: 'Order flow', keywords: 'aggressor buy sell side', description,
    volume: true, flow: true, fields: [], figures: [{ key: 'buy', label: 'Taker buy', type: 'bar' }, { key: 'sell', label: 'Taker sell (below zero)', type: 'bar' }],
    calculate: (bars, _, { flow, through }) => bars.map((bar) => {
      const pair = reportedFlow(bar, through === undefined ? flow?.get(bar.timestamp) : undefined)
      return pair ? { buy: pair.buy, sell: -pair.sell } : {}
    }),
  },
  VDELTA: {
    label: 'Volume Delta', category: 'Order flow', description: 'Taker buy minus taker sell. ' + description,
    volume: true, flow: true, fields: [], figures: [{ key: 'value', label: 'Delta', type: 'bar' }],
    calculate: (bars, _, { flow, through }) => bars.map((bar) => {
      const pair = reportedFlow(bar, through === undefined ? flow?.get(bar.timestamp) : undefined)
      return pair ? { value: pair.buy - pair.sell } : {}
    }),
  },
  CVD: {
    label: 'Cumulative Volume Delta', category: 'Order flow', keywords: 'CVD cumulative delta',
    description: 'Accumulates confirmed delta within each session and resets after a gap. ' + description,
    volume: true, flow: true, session: true, fields: [], figures: [line('value', 'Cumulative delta')],
    calculate: (bars, _, context) => {
      const calendar = sessionCalendar(context.zone ?? 'UTC', context.sessionStart ?? 0, 'day')
      let total = 0, session: number | undefined
      return bars.map((bar) => {
        const key = calendar(bar.timestamp).key
        if (session !== key) { total = 0; session = key }
        const pair = reportedFlow(bar, context.through === undefined ? context.flow?.get(bar.timestamp) : undefined)
        if (!pair || calendar(candleEnd(bar.timestamp, context.interval) - 1).key !== key) { total = 0; return {} }
        total += pair.buy - pair.sell
        return { value: total }
      })
    },
  },
}
