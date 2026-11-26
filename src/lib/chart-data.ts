import type { Chart, DataLoader, KLineData, Period } from 'klinecharts'
import {
  durationMs,
  mergeCandles,
  validCandle,
  type Candle,
  type Interval,
} from './market'
import { cached, remember } from './storage'
import type { ExchangeHub } from './exchanges/hub'
import type { MarketKey } from './exchanges/types'
import { candleEnd, replayCandles, type ReplayCursor } from './replay'
import { isSyntheticKey } from './exchanges/identity'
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
  private raw: Candle[] = []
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
  private replay?: ReplayCursor
  private replayThrough?: number
  private replayRequest?: AbortController
  private replayAhead: Candle[] = []
  constructor(
    private chart: Chart,
    private hub: ExchangeHub,
    private status: (s: HistoryState) => void,
    private latest: (b: Candle | undefined) => void,
    private dataChanged?: () => void,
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
          step = durationMs(this.interval),
          key = this.key(),
          replay = this.replay
        const end =
          type === 'forward' && timestamp
            ? timestamp - 1
            : (replay?.through ?? Math.floor(Date.now() / 1000) * 1000)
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
          const rows = replay
            ? replayCandles(page.candles, this.interval, replay.through)
                .filter((b) => b.timestamp <= end)
            : page.candles.filter((b) => b.timestamp <= end)
          void remember(key, rows)
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.status({ kind: rows.length ? 'ready' : 'empty' })
            this.replayThrough = replay?.through
          }
          this.recordRawHistory(rows, type === 'init')
          callback(
            rows.map((b) => ({ ...b })),
            {
              forward: page.hasMore && rows.length > 0,
            },
          )
          this.dataChanged?.()
        } catch (e) {
          const local = await cached(key)
          if (signal.aborted) return
          const available = local?.bars.filter((b) => b.timestamp <= end) ?? []
          const rows = (replay
            ? replayCandles(available, this.interval, replay.through)
            : available).slice(-400)
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.replayThrough = replay?.through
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
          this.recordRawHistory(rows, type === 'init')
          callback(
            rows.map((b) => ({ ...b })),
            {
              forward:
                !!rows.length &&
                (local?.bars[0].timestamp ?? 0) < rows[0].timestamp,
            },
          )
          this.dataChanged?.()
          if (!replay && type === 'init' && navigator.onLine !== false)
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
        if (this.replay) void this.advanceReplay()
        else this.flush()
      },
      unsubscribeBar: () => {
        this.push = undefined
      },
    }
    chart.setDataLoader(loader)
  }
  /** Normalized exchange candles before any chart-only price transformation. */
  rawBars(): readonly Candle[] { return this.raw }

  private recordRawHistory(rows: Candle[], initial: boolean) {
    this.raw = (initial ? rows : mergeCandles(rows, this.raw)).slice(-50_000)
  }
  private recordRawUpdate(bar: Candle) {
    const last = this.raw.at(-1)
    if (last?.timestamp === bar.timestamp) this.raw[this.raw.length - 1] = bar
    else if (!last || bar.timestamp > last.timestamp) this.raw.push(bar)
    else return
    if (this.raw.length > 50_000) this.raw.shift()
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
    replay?: ReplayCursor,
  ) {
    const sameReplay = replay?.revision === this.replay?.revision
    if (
      !force &&
      sameReplay &&
      market === this.market &&
      interval === this.interval &&
      places === this.places &&
      size === this.size
    ) {
      if (replay && this.replay?.through !== replay.through) {
        this.replay = replay
        void this.advanceReplay()
      }
      return
    }
    const symbolChanged =
      market !== this.market || places !== this.places || size !== this.size
    const periodChanged = interval !== this.interval || !this.chart.getPeriod()
    this.stop()
    this.replay = replay
    this.market = market
    this.interval = interval
    this.places = places
    this.size = size
    this.last = undefined
    this.latest(undefined)
    this.status({ kind: 'loading' })
    this.request = new AbortController()
    if (!replay) {
      const signal = this.request.signal
      this.unsubscribe = this.hub.subscribeCandles(market, interval, (bar) => {
        if (signal.aborted) return
        this.pending.set(bar.timestamp, bar)
        if (!this.frame)
          this.frame = requestAnimationFrame(() => {
            this.frame = 0
            this.flush()
          })
      })
    }
    if (symbolChanged)
      this.chart.setSymbol({
        ticker: market,
        pricePrecision: places,
        volumePrecision: size,
      })
    if (periodChanged) this.chart.setPeriod(asPeriod(interval))
    if (!symbolChanged && !periodChanged) this.chart.resetData()
  }

  /** Fetches completed bars ahead of the cursor without adding them to the chart. */
  async nextReplayClose() {
    const replay = this.replay
    if (!replay) return
    const signal = this.request.signal
    const current = Math.min(replay.through + durationMs(this.interval) * 80, Date.now())
    const next = () => replayCandles(this.replayAhead, this.interval, current, replay.through)[0]
    let bar = next()
    if (!bar && current > replay.through) {
      let rows: Candle[]
      try {
        const page = await this.hub.candles(
          this.market,
          this.interval,
          Math.max(0, replay.through - durationMs(this.interval)),
          current,
          100,
          signal,
        )
        rows = page.candles
      } catch (error) {
        const local = await cached(this.key())
        if (!local?.bars.length) throw error
        rows = local.bars
      }
      signal.throwIfAborted()
      this.replayAhead = replayCandles(rows, this.interval, current, replay.through)
      bar = next()
    }
    return bar ? candleEnd(bar.timestamp, this.interval) : undefined
  }

  private async advanceReplay() {
    const target = this.replay?.through
    const after = this.replayThrough
    if (!this.push || target === undefined || after === undefined || target <= after)
      return
    this.replayRequest?.abort()
    const controller = new AbortController()
    this.replayRequest = controller
    const { signal } = controller
    const step = durationMs(this.interval)
    let rows = replayCandles(this.replayAhead, this.interval, target, after)
    if (!rows.length || candleEnd(rows.at(-1)!.timestamp, this.interval) < target) {
      try {
        const page = await this.hub.candles(
          this.market,
          this.interval,
          Math.max(0, after - step),
          target,
          1000,
          signal,
        )
        rows = replayCandles(page.candles, this.interval, target, after)
      } catch {
        const local = await cached(this.key())
        rows = replayCandles(local?.bars ?? [], this.interval, target, after)
      }
    }
    if (signal.aborted) return
    this.replayThrough = target
    for (const bar of rows) {
      this.push?.({ ...bar })
      this.last = bar
      this.recordRawUpdate(bar)
      this.latest(bar)
    }
    if (rows.length) {
      this.status({ kind: 'ready' })
      this.dataChanged?.()
    }
  }
  private flush() {
    if (!this.push || !this.pending.size) return
    let changed = false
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
        (isSyntheticKey(this.market) || validCandle(this.last))
      )
        void remember(this.key(), [this.last])
      this.last = bar
      this.recordRawUpdate(bar)
      changed = true
      this.liveReceivedAt = Date.now()
      this.push({ ...bar })
      this.latest(bar)
      if (Date.now() - this.cacheTime > 15000) {
        void remember(this.key(), [bar])
        this.cacheTime = Date.now()
      }
    }
    this.pending.clear()
    if (changed) this.dataChanged?.()
  }
  stop() {
    this.raw = []
    this.request.abort()
    this.replayRequest?.abort()
    this.replayThrough = undefined
    this.replayAhead = []
    clearTimeout(this.retryTimer)
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.push = undefined
    if (this.last && this.liveReceivedAt)
      void remember(this.key(), [this.last], this.liveReceivedAt)
    this.liveReceivedAt = 0
    this.pending.clear()
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}
