import type { Chart, DataLoader, KLineData, Period } from 'klinecharts'
import {
  hyperliquid,
  intervalMs,
  mergeCandles,
  toCandle,
  type Candle,
  type Interval,
  type WireCandle,
} from './market'
import { cached, remember } from './storage'
import type { ExchangeStream } from './stream'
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
  private ticker = ''
  private interval: Interval = '1h'
  private size = -1
  private places = -1
  constructor(
    private chart: Chart,
    private stream: ExchangeStream,
    private status: (s: HistoryState) => void,
    private latest: (b: Candle | undefined) => void,
  ) {
    const loader: DataLoader = {
      getBars: async ({ symbol, period, type, timestamp, callback }) => {
        if (
          symbol.ticker !== this.ticker ||
          period.type !== asPeriod(this.interval).type ||
          period.span !== parseInt(this.interval)
        )
          return
        const signal = this.request.signal,
          step = intervalMs[this.interval],
          key = this.key()
        const end = type === 'forward' && timestamp ? timestamp - 1 : Date.now()
        const start = Math.max(0, end - step * (type === 'init' ? 360 : 400))
        try {
          if (!navigator.onLine) throw Error('Offline')
          const bars = await hyperliquid.candles(
            this.ticker,
            this.interval,
            start,
            end,
            signal,
          )
          if (signal.aborted) return
          const rows = bars.filter((b) => b.timestamp <= end)
          void remember(key, rows)
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.status({ kind: rows.length ? 'ready' : 'empty' })
          }
          callback(
            rows.map((b) => ({ ...b })),
            {
              forward:
                rows.length > 0 &&
                rows[0].timestamp > Date.now() - step * 4999 &&
                rows[0].timestamp <= start + step * 2,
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
          if (type === 'init' && navigator.onLine)
            this.retryTimer = setTimeout(
              () =>
                this.select(
                  this.ticker,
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
    return this.ticker + '/' + this.interval
  }
  select(
    ticker: string,
    interval: Interval,
    places: number,
    size: number,
    force = false,
  ) {
    if (
      !force &&
      ticker === this.ticker &&
      interval === this.interval &&
      places === this.places &&
      size === this.size
    )
      return
    const symbolChanged =
      ticker !== this.ticker || places !== this.places || size !== this.size
    const periodChanged = interval !== this.interval || !this.chart.getPeriod()
    this.stop()
    this.ticker = ticker
    this.interval = interval
    this.places = places
    this.size = size
    this.last = undefined
    this.latest(undefined)
    this.status({ kind: 'loading' })
    this.request = new AbortController()
    this.unsubscribe = this.stream.subscribe<WireCandle | WireCandle[]>(
      { type: 'candle', coin: ticker, interval },
      (wire) => {
        for (const raw of Array.isArray(wire) ? wire : [wire]) {
          const bar = toCandle(raw)
          if (
            bar &&
            bar.trades >= (this.pending.get(bar.timestamp)?.trades ?? 0)
          )
            this.pending.set(bar.timestamp, bar)
        }
        if (!this.frame)
          this.frame = requestAnimationFrame(() => {
            this.frame = 0
            this.flush()
          })
      },
    )
    if (symbolChanged)
      this.chart.setSymbol({
        ticker,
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
      if (this.last && bar.timestamp > this.last.timestamp)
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
