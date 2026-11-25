import type { Chart, DataLoader, KLineData, Period } from 'klinecharts'
import {
  intervalMs,
  mergeCandles,
  validCandle,
  type Candle,
  type Interval,
} from './market'
import { cached, remember } from './storage'
import type { ExchangeHub } from './exchanges/hub'
import type { MarketKey } from './exchanges/types'
export type HistoryState = {
  kind: 'loading' | 'ready' | 'cached' | 'empty' | 'error'
  detail?: string
}
const units: Record<string, Period['type']> = {
  m: 'minute',
  h: 'hour',
  d: 'day',
  w: 'week',
  M: 'month',
}
export const asPeriod = (i: Interval): Period => ({
  span: parseInt(i),
  type: units[i.slice(-1)],
})
export class ChartFeed {
  private request = new AbortController()
  private unsubscribe?: () => void
  private pending = new Map<number, Candle>()
  private frame = 0
  private retryTimer?: ReturnType<typeof setTimeout>
  private last?: Candle
  private cacheTime = 0
  private liveReceivedAt = 0
  private push?: (bar: KLineData) => void
  private market: MarketKey = ''
  private interval: Interval = '1h'
  private size = -1
  private places = -1
  constructor(
    private chart: Chart,
    private hub: ExchangeHub,
    private status: (s: HistoryState) => void,
    private latest: (b: Candle | undefined) => void,
  ) {
    const loader: DataLoader = {
      getBars: async ({ symbol, period, type, timestamp, callback }) => {
        if (
          symbol.ticker !== this.market ||
          period.type !== asPeriod(this.interval).type ||
          period.span !== parseInt(this.interval)
        )
          return
        const signal = this.request.signal,
          step = intervalMs[this.interval],
          key = this.key()
        const end =
          type === 'forward' && timestamp
            ? timestamp - 1
            : Math.floor(Date.now() / 1000) * 1000
        const start = Math.max(0, end - step * (type === 'init' ? 360 : 400))
        try {
          if (navigator.onLine === false) throw Error('Offline')
          const page = await this.hub.candles(
            this.market,
            this.interval,
            start,
            end,
            1000,
            signal,
          )
          if (signal.aborted) return
          const rows = page.candles.filter((b) => b.timestamp <= end)
          void remember(key, rows)
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.status({ kind: rows.length ? 'ready' : 'empty' })
          }
          callback(
            rows.map((b) => ({ ...b })),
            {
              forward: page.hasMore && rows.length > 0,
            },
          )
        } catch (e) {
          const local = await cached(key)
          if (signal.aborted) return
          const rows =
            local?.bars.filter((b) => b.timestamp <= end).slice(-400) ?? []
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.status(
              rows.length
                ? {
                    kind: 'cached',
                    detail: new Date(local!.savedAt).toLocaleString(),
                  }
                : {
                    kind: 'error',
                    detail:
                      e instanceof Error ? e.message : 'History unavailable',
                  },
            )
          }
          callback(
            rows.map((b) => ({ ...b })),
            {
              forward:
                !!rows.length &&
                (local?.bars[0].timestamp ?? 0) < rows[0].timestamp,
            },
          )
          if (type === 'init' && navigator.onLine !== false)
            this.retryTimer = setTimeout(
              () =>
                this.select(
                  this.market,
                  this.interval,
                  this.places,
                  this.size,
                  true,
                ),
              30000,
            )
        }
      },
      subscribeBar: ({ callback }) => {
        this.push = callback
        this.flush()
      },
      unsubscribeBar: () => {
        this.push = undefined
      },
    }
    chart.setDataLoader(loader)
  }
  private key() {
    return this.market + '/' + this.interval
  }
  select(
    market: MarketKey,
    interval: Interval,
    places: number,
    size: number,
    force = false,
  ) {
    if (
      !force &&
      market === this.market &&
      interval === this.interval &&
      places === this.places &&
      size === this.size
    )
      return
    const symbolChanged =
      market !== this.market || places !== this.places || size !== this.size
    const periodChanged = interval !== this.interval || !this.chart.getPeriod()
    this.stop()
    this.market = market
    this.interval = interval
    this.places = places
    this.size = size
    this.last = undefined
    this.latest(undefined)
    this.status({ kind: 'loading' })
    this.request = new AbortController()
    this.unsubscribe = this.hub.subscribeCandles(market, interval, (bar) => {
      this.pending.set(bar.timestamp, bar)
      if (!this.frame)
        this.frame = requestAnimationFrame(() => {
          this.frame = 0
          this.flush()
        })
    })
    if (symbolChanged)
      this.chart.setSymbol({
        ticker: market,
        pricePrecision: places,
        volumePrecision: size,
      })
    if (periodChanged) this.chart.setPeriod(asPeriod(interval))
    if (!symbolChanged && !periodChanged) this.chart.resetData()
  }
  private flush() {
    if (!this.push || !this.pending.size) return
    for (const bar of mergeCandles([...this.pending.values()])) {
      if (
        this.last &&
        (bar.timestamp < this.last.timestamp ||
          (bar.timestamp === this.last.timestamp &&
            bar.trades < this.last.trades))
      )
        continue
      if (
        this.last &&
        bar.timestamp > this.last.timestamp &&
        validCandle(this.last)
      )
        void remember(this.key(), [this.last])
      this.last = bar
      this.liveReceivedAt = Date.now()
      this.push({ ...bar })
      this.latest(bar)
      if (Date.now() - this.cacheTime > 15000) {
        void remember(this.key(), [bar])
        this.cacheTime = Date.now()
      }
    }
    this.pending.clear()
  }
  stop() {
    this.request.abort()
    clearTimeout(this.retryTimer)
    this.unsubscribe?.()
    this.push = undefined
    if (this.last && this.liveReceivedAt)
      void remember(this.key(), [this.last], this.liveReceivedAt)
    this.liveReceivedAt = 0
    this.pending.clear()
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}
