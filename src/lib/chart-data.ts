import type { Chart, DataLoader, KLineData, Period } from 'klinecharts'
import {
  durationMs,
  mergeCandles,
  validCandle,
  type Candle,
  type Interval,
} from './market'
import { manualPriceRange, restorePriceRange } from './price-scale'
import { cached, remember } from './storage'
import type { ExchangeHub } from './exchanges/hub'
import type { MarketKey } from './exchanges/types'
import { candleEnd, replayCandles, type ReplayCursor } from './replay'
import { isSyntheticKey } from './exchanges/identity'
import { chartingKey, transformCandles } from './charting/transforms'
import { transformInWorker } from './charting/transform-async'
import {
  defaultCharting,
  transformedChartTypes,
  type ChartingSettings,
  type TransformResult,
} from './charting/types'
export type HistoryState = {
  kind: 'loading' | 'ready' | 'cached' | 'empty' | 'error'
  detail?: string
}
/** Bounded raw history retained for incremental advanced-chart transforms. */
const MAX_TRANSFORM_SOURCE = 10000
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

function sameBar(a: Candle, b: Candle) {
  return a.timestamp === b.timestamp && a.open === b.open && a.high === b.high &&
    a.low === b.low && a.close === b.close && a.volume === b.volume &&
    a.trades === b.trades && a.buyVolume === b.buyVolume
}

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
  private charting: ChartingSettings = defaultCharting
  private representation = chartingKey(defaultCharting)
  private transformedMode = false
  private result?: TransformResult
  private replacement?: TransformResult
  private seriesListener?: (result: TransformResult | undefined) => void
  constructor(
    private chart: Chart,
    private hub: ExchangeHub,
    private status: (s: HistoryState) => void,
    private latest: (b: Candle | undefined) => void,
    private dataChanged?: () => void,
    series?: (result: TransformResult | undefined) => void,
  ) {
    this.seriesListener = series
    const loader: DataLoader = {
      getBars: async ({ symbol, period, type, timestamp, callback }) => {
        if (
          symbol.ticker !== this.market ||
          period.type !== asPeriod(this.interval).type ||
          period.span !== parseInt(this.interval)
        )
          return
        if (type === 'init' && this.replacement) {
          const next = this.replacement
          this.replacement = undefined
          callback(next.bars.map((bar) => ({ ...bar })), false)
          return
        }
        const signal = this.request.signal,
          step = durationMs(this.interval),
          key = this.key(),
          replay = this.replay
        const end =
          type === 'forward' && timestamp
            ? timestamp - 1
            : (replay?.through ?? Math.floor(Date.now() / 1000) * 1000)
        const start = Math.max(0, end - step * (type === 'init' ? (this.transformedMode ? 1000 : 360) : 400))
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
          this.recordRawHistory(rows, type === 'init')
          const display = await this.displayRows(rows, type, signal)
          if (signal.aborted) return
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.replayThrough = replay?.through
          }
          callback(display.bars, {
            forward: display.forward && page.hasMore && rows.length > 0,
          })
          if (type === 'init') this.status({ kind: rows.length ? 'ready' : 'empty' })
          this.dataChanged?.()
        } catch (e) {
          const local = await cached(key)
          if (signal.aborted) return
          const available = local?.bars.filter((b) => b.timestamp <= end) ?? []
          const rows = (replay
            ? replayCandles(available, this.interval, replay.through)
            : available).slice(this.transformedMode ? -1000 : -400)
          this.recordRawHistory(rows, type === 'init')
          const display = await this.displayRows(rows, type, signal)
          if (signal.aborted) return
          if (type === 'init') {
            this.last = rows.at(-1)
            this.latest(this.last)
            this.replayThrough = replay?.through
          }
          callback(display.bars, {
            forward:
              display.forward &&
              !!rows.length &&
              (local?.bars[0].timestamp ?? 0) < rows[0].timestamp,
          })
          if (type === 'init') {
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
  /**
   * Representation settings for the current source series.
   *
   * Every candle revealed by a replay cursor is complete, so Heikin Ashi must
   * keep the final revealed bar instead of treating it as a forming candle that
   * could be dropped by "show provisional candle".
   */
  private transformSettings(): ChartingSettings {
    if (!this.replay || this.charting.type !== 'heikinAshi') return this.charting
    return { ...this.charting, heikinAshi: { ...this.charting.heikinAshi, provisional: true } }
  }
  /** Marks a replay result as confirmed: no revealed source bar is provisional. */
  private settled(result: TransformResult): TransformResult {
    if (!this.replay) return result
    return {
      ...result,
      provisional: false,
      bars: result.bars.map((bar) => (bar.provisional ? { ...bar, provisional: false } : bar)),
    }
  }
  /** Applies the active representation to a loader page. */
  private async displayRows(rows: Candle[], type: string, signal?: AbortSignal) {
    if (!this.transformedMode)
      return { bars: rows.map((b) => ({ ...b })), forward: true }
    if (type !== 'init') return { bars: [], forward: false }
    const source = this.transformSource()
    const settings = this.transformSettings()
    let result: TransformResult
    try {
      result =
        source.length >= 500
          ? await transformInWorker(source, settings, signal)
          : transformCandles(source, settings)
    } catch {
      if (signal?.aborted) return { bars: [], forward: false }
      result = transformCandles(source, settings)
    }
    if (signal?.aborted) return { bars: [], forward: false }
    result = this.settled(result)
    this.result = result
    this.seriesListener?.(result)
    return { bars: result.bars.map((b) => ({ ...b })), forward: false }
  }
  /** Switches the chart representation without touching cached raw history. */
  setCharting(settings: ChartingSettings) {
    const key = chartingKey(settings)
    this.charting = settings
    const transformed = transformedChartTypes.includes(settings.type)
    if (key === this.representation && transformed === this.transformedMode) return
    this.representation = key
    this.transformedMode = transformed
    if (this.market)
      this.select(this.market, this.interval, this.places, this.size, true, this.replay)
  }
  get series() {
    return this.result
  }
  /** Raw source candles retained while a transformed chart is active. */
  get rawCandles(): readonly Candle[] {
    return this.raw
  }
  /** Human label for a synthetic x coordinate (observation order). */
  xLabel(timestamp: number) {
    return this.result?.xLabels?.get(timestamp)
  }
  /**
   * Raw history is shared with Heartchart Script. Transformations read a
   * bounded tail so a large script history cannot force an O(n) brick rebuild
   * over an unbounded window.
   */
  private transformSource(): Candle[] {
    return this.raw.length > MAX_TRANSFORM_SOURCE
      ? this.raw.slice(-MAX_TRANSFORM_SOURCE)
      : this.raw
  }
  private syncTransform(previousSourceTime?: number) {
    if (!this.transformedMode || !this.push) return
    const settings = this.transformSettings()
    if ((settings.type !== 'heikinAshi' || !settings.heikinAshi.provisional) &&
      this.last?.timestamp === previousSourceTime) return

    const next = this.settled(transformCandles(this.transformSource(), settings))
    const before = this.result?.bars ?? []
    this.result = next
    this.seriesListener?.(next)
    let index = 0
    while (index < before.length && index < next.bars.length && sameBar(before[index], next.bars[index]))
      index++
    if (index < before.length &&
      (index !== before.length - 1 || before[index].timestamp !== next.bars[index]?.timestamp)) {
      // The subscription API can append or replace the last observation only.
      this.replaceTransform(next)
      return
    }
    for (const bar of next.bars.slice(index)) this.push({ ...bar })
  }

  private replaceTransform(next: TransformResult) {
    const { from, to } = this.chart.getVisibleRange()
    const previous = this.chart.getDataList()
    const anchorIndex = Math.floor((from + to) / 2)
    const anchor = to < previous.length ? previous[anchorIndex] : undefined
    const before = anchor ? this.chart.convertToPixel({ dataIndex: anchorIndex }) as { x?: number } : undefined
    this.replacement = next
    this.chart.resetData()
    if (anchor && before?.x !== undefined && next.bars.length) {
      const after = this.chart.convertToPixel({ timestamp: anchor.timestamp }) as { x?: number }
      if (after.x !== undefined && before.x !== after.x)
        this.chart.scrollByDistance(before.x - after.x)
    }
  }
  private accept(bar: Candle) {
    if (
      this.last &&
      (bar.timestamp < this.last.timestamp ||
        (bar.timestamp === this.last.timestamp && bar.trades < this.last.trades))
    )
      return false
    if (
      this.last &&
      bar.timestamp > this.last.timestamp &&
      (isSyntheticKey(this.market) || validCandle(this.last))
    )
      void remember(this.key(), [this.last])
    this.last = bar
    this.liveReceivedAt = Date.now()
    this.latest(bar)
    this.recordRawUpdate(bar)
    if (!this.transformedMode) this.push?.({ ...bar })
    if (Date.now() - this.cacheTime > 15000) {
      void remember(this.key(), [bar])
      this.cacheTime = Date.now()
    }
    return true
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
    const keepRange = symbolChanged && market === this.market && !periodChanged
      ? manualPriceRange(this.chart) : undefined
    this.stop()
    this.replay = replay
    this.market = market
    this.interval = interval
    this.places = places
    this.size = size
    this.transformedMode = transformedChartTypes.includes(this.charting.type)
    this.raw = []
    this.result = undefined
    this.seriesListener?.(undefined)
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
    if (keepRange) restorePriceRange(this.chart, keepRange)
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
    const previousSourceTime = this.last?.timestamp
    let changed = false
    for (const bar of rows) if (this.accept(bar)) changed = true
    if (rows.length) this.status({ kind: 'ready' })
    if (changed) {
      this.syncTransform(previousSourceTime)
      this.dataChanged?.()
    }
  }
  private flush() {
    if (!this.push || !this.pending.size) return
    const rows = mergeCandles([...this.pending.values()])
    const previousSourceTime = this.last?.timestamp
    this.pending.clear()
    let changed = false
    for (const bar of rows)
      if (this.accept(bar)) changed = true
    if (changed) {
      this.syncTransform(previousSourceTime)
      this.dataChanged?.()
    }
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
    this.replacement = undefined
    if (this.last && this.liveReceivedAt)
      void remember(this.key(), [this.last], this.liveReceivedAt)
    this.liveReceivedAt = 0
    this.pending.clear()
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}
