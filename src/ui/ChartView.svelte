<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import {
    utils,
    init,
    dispose,
    type Chart,
    type KLineData,
  } from 'klinecharts'
  import { CircleDot, RotateCcw, Crosshair as CrossIcon } from '@lucide/svelte'
  import { automaticPriceScale, observePriceScale } from '../lib/price-scale'
  import { observeTouchCrosshair } from '../lib/touch-crosshair'
  import { ChartFeed, type HistoryState } from '../lib/chart-data'
  import { chartStyles, refreshFlowStudies, registerTools, syncAnalyticsPanel, syncStudies } from '../lib/chart-tools'
  import { chartFont } from '../lib/chart-font'
  import { advancedStudies, confirmedCount } from '../lib/advanced-studies'
  import type { AdvancedResult } from '../lib/advanced-study-types'
  import { observeFlow, reportedFlow, type SideVolume, type TradeFlow } from '../lib/order-flow-studies'
  import { analyticsDay, analyticsWindow, type AnalyticsMetric, type AnalyticsPoint, type WorkspaceAnalytics } from '../lib/analytics'
  import {
    toolNames,
    shortName,
    studyUnavailable,
    volumeStudyNames,
    type Study,
    type Appearance,
  } from '../lib/studies'
  import { price, compact, percent, durationMs, type Interval, type Candle } from '../lib/market'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import type { Instrument, MarketKey } from '../lib/exchanges/types'
  import { supportsVolume } from '../lib/exchanges/types'
  import {
    DrawingBook,
    emptyDraw,
    type Ink,
    type DrawingState,
  } from '../lib/drawings'
  import { drawingPrefix } from '../lib/desk'
  import { candleEnd, type ReplayCursor } from '../lib/replay'
  import {
    clampLevelY,
    levelColors,
    type ProjectedLevel,
    type ProjectedMarker,
    type TradeLevel,
    type TradeMarker,
  } from '../lib/trading/chart-overlay'
  import { timeframeSource } from '../lib/timeframes'
  import { compile } from '../lib/script/compiler'
  import type { ScriptInstance } from '../lib/script/library'
  import type { PriceAlert } from '../lib/alerts'
  import VolumeProfile from './VolumeProfile.svelte'
  import { defaultProfile, type ProfileSettings } from '../lib/volume-profile'
  import {
    Eye,
    EyeOff,
    X,
    Copy,
    Lock,
    Unlock,
    Trash2,
    Settings2,
  } from '@lucide/svelte'
  import { exportCharts } from '../lib/export-chart'
  import { copyText, saveFile } from '../lib/platform'
  import CustomSeries from './charting/CustomSeries.svelte'
  import ComparisonOverlay from './charting/ComparisonOverlay.svelte'
  import ProfilesLayer from './charting/ProfilesLayer.svelte'
  import FootprintOverlay from './charting/FootprintOverlay.svelte'
  import { observeTape, type TradeTape } from '../lib/charting/trade-tape'
  import { defaultProfileSuite, type ProfileSuite } from '../lib/charting/profiles'
  import { defaultFootprint, type FootprintSettings } from '../lib/charting/footprint'
  import {
    capabilityNote,
    chartTypeLabels,
    customChartTypes,
    defaultCharting,
    emptyCapabilities,
    transformedChartTypes,
    type ChartingSettings,
    type TransformResult,
  } from '../lib/charting/types'
  let {
    market,
    instrument,
    exchangeLabel,
    interval,
    places,
    size,
    stream,
    appearance,
    studies,
    scripts = [],
    scriptEdit,
    scriptToggle,
    scriptNotify,
    refresh,
    heights = {},
    onheights,
    onbar,
    online,
    rangeRequest,
    paneId = 'main',
    previousClose,
    clock = 0,
    action,
    onobjects,
    oncross,
    onwindow,
    magnet = 'normal',
    onstudy,
    changeStudy,
    viewport,
    replay,
    selectReplay,
    alertLevels = [],
    alertColor = '#af9aef',
    onpricealert,
    profile,
    onprofile,
    onvwapanchor,
    analytics,
    tradeLevels = [],
    tradeMarkers = [],
    onTradeLevelDrag,
    onTradeLevelSelect,
    onTradeMarkerSelect,
    charting = defaultCharting,
    comparisons,
    profiles = defaultProfileSuite,
    footprint = defaultFootprint,
    onanchorprofile,
  }: {
    paneId?: string
    previousClose?: number
    clock?: number
    action?: (key: string) => void
    onobjects?: (state: DrawingState) => void
    oncross?: (timestamp: number | undefined) => void
    onwindow?: (from: number, to: number) => void
    magnet?: 'normal' | 'weak_magnet' | 'strong_magnet'
    viewport?: import('../lib/desk').Pane['viewport']
    replay?: ReplayCursor
    selectReplay?: (time: number) => void
    alertLevels?: PriceAlert[]
    alertColor?: string
    onpricealert?: (level: number) => void
    profile?: ProfileSettings
    onprofile?: (settings: ProfileSettings) => void
    onvwapanchor?: (time: number) => void
    analytics?: WorkspaceAnalytics
    /** Simulated trade levels projected onto the price pane. */
    tradeLevels?: TradeLevel[]
    /** Simulated fills projected as markers. */
    tradeMarkers?: TradeMarker[]
    /** Fired continuously while an editable level is dragged. */
    onTradeLevelDrag?: (id: string, price: number) => void
    onTradeLevelSelect?: (id: string) => void
    onTradeMarkerSelect?: (id: string) => void
    charting?: ChartingSettings
    comparisons?: import('../lib/charting/comparison').ComparisonSpec[]
    profiles?: ProfileSuite
    footprint?: FootprintSettings
    onanchorprofile?: (time: number, price: number) => void
    changeStudy: (id: string, action: 'visibility' | 'remove') => void
    onstudy?: (id: string) => void
    market: MarketKey
    instrument: Instrument
    exchangeLabel: string
    interval: Interval
    places: number
    size: number
    stream: ExchangeHub
    appearance: Appearance
    studies: Study[]
    scripts?: ScriptInstance[]
    scriptEdit?: (id: string) => void
    scriptToggle?: (id: string) => void
    scriptNotify?: (instance: ScriptInstance, id: string, title: string, message: string, bar: number) => void
    refresh: number
    heights?: Record<string, number>
    onheights: (heights: Record<string, number>) => void
    onbar: (b: Candle | undefined) => void
    online: boolean
    rangeRequest: { seq: number; bars: number } | null
  } = $props()
  const spacing = $derived(appearance.candleSpacing),
    rightPadding = $derived(appearance.rightSpacing)
  const sourceFrame = $derived(timeframeSource(instrument, interval))
  /** Some venues/instruments (cash indices, FX, some commodity references) do not report volume. */
  const volumeAvailable = $derived(supportsVolume(instrument))
  let series = $state.raw<TransformResult>()
  const effectiveType = $derived(
    charting.type !== 'candles'
      ? charting.type
      : appearance.mode === 'line'
        ? 'line'
        : appearance.mode === 'area'
          ? 'area'
          : 'candles',
  )
  const capabilities = $derived(series?.type === effectiveType ? series.capabilities : emptyCapabilities(effectiveType))
  const customRenderer = $derived(customChartTypes.includes(charting.type))
  const observationOrder = $derived(!emptyCapabilities(charting.type).timeAxis)
  const enabledStudies = $derived(
    !capabilities.indicators
      ? []
      : studies.filter(
          (study) =>
            // Advanced indicators: data that the current market/replay context cannot supply.
            !studyUnavailable(study.name, !!instrument.synthetic, !!replay, instrument.exchange === 'binance') &&
            // Synthetic close-based series still cannot supply real VWAP volume.
            (!instrument.synthetic || !volumeStudyNames.includes(study.name)) &&
            // Global markets: no volume-derived studies for venues/instruments that do
            // not report volume (cash indices, FX, some commodity references).
            (volumeAvailable || !volumeStudyNames.includes(study.name)) &&
            (capabilities.volumeStudies || !volumeStudyNames.includes(study.name)) &&
            (appearance.volume || study.name !== 'VOL'),
        ),
  )
  const needsTradeFlow = $derived(instrument.exchange !== 'binance' &&
    enabledStudies.some((study) => study.visible !== false && advancedStudies[study.name]?.flow))
  let restoreViewport = untrack(() => viewport)
  let host = $state<HTMLDivElement>(undefined!)
  let touch: ReturnType<typeof observeTouchCrosshair> | undefined
  let chart = $state.raw<Chart>(),
    feed: ChartFeed | undefined,
    book: DrawingBook | undefined
  const analyticsMetrics: AnalyticsMetric[] = ['funding', 'interest']
  const analyticsEnd = $derived(replay ? Math.min(Date.now(), Math.ceil(replay.through / analyticsDay) * analyticsDay) : undefined)
  let analyticsRows = $state.raw<Partial<Record<AnalyticsMetric, AnalyticsPoint[]>>>({})
  let analyticsFailure = $state('')
  const analyticsNeeded = $derived.by(() => {
    const required = new Set(analyticsMetrics.filter((metric) => analytics?.[metric]))
    for (const instance of scripts) {
      for (const { operation } of compile(instance.version.source).instructions) {
        if (operation.op !== 'market') continue
        if (operation.name === 'funding_rate') required.add('funding')
        if (operation.name === 'open_interest') required.add('interest')
      }
    }
    return [...required].sort().join(',')
  })
  let status = $state<HistoryState>({ kind: 'loading' }),
    last = $state.raw<Candle>(),
    hover = $state.raw<KLineData>(),
    current = $derived(
      hover ??
        (capabilities.transformed
          ? (series?.bars.at(-1) as KLineData | undefined)
          : last),
    )
  const flowAnchor = $derived.by(() => {
    if (!last) return undefined
    if (interval !== '1M') return last.timestamp % durationMs(interval)
    const date = new Date(last.timestamp + 86400000)
    return Date.UTC(2024, 0, 1) + last.timestamp - Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
  })
  let flow: TradeFlow | undefined
  let flowRevision = 0
  let flowCovered = $state(false)
  let tape = $state.raw<TradeTape>()
  let tapeRevision = $state(0)
  const wantsTape = $derived(
    !replay &&
      !instrument.synthetic &&
      ((profiles.method === 'trades' && capabilities.profiles) ||
        (footprint.enabled && capabilities.rawPriceOverlay)),
  )
  let drawing = $state(''),
    menu = $state<{ x: number; y: number } | null>(null),
    drawMessage = $state('')
  let profilePicking = $state(false)
  let profileStart = $state<number | undefined>()
  let objects = $state.raw<DrawingState>(emptyDraw),
    contextValue = $state<{ value?: number; timestamp?: number }>({}),
    contextError = $state(''),
    syncing = false
  const selected = $derived(
    objects.items.find((i) => i.id === objects.selected),
  )
  let scriptRevision = $state(0)
  let hoverIndex = $state(-1)
  const indicatorNumber = new Intl.NumberFormat('en-US', {
    maximumSignificantDigits: 6,
  })
  function indicatorValue(id: string, index: number) {
    const study = chart?.getIndicators({ id })[0]
    if (!study || index < 0) return ''
    const sample = study.result[index] as AdvancedResult | undefined
    if (sample?.marks?.length) return sample.marks.map((mark) => mark.text).join(' · ')
    const v = sample?.[study.figures[0]?.key]
    return typeof v === 'number' && Number.isFinite(v)
      ? indicatorNumber.format(v)
      : ''
  }
  let priorRefresh = -1,
    rangeSeq = -1

  // ---- Simulated trading overlay ------------------------------------------
  // Levels and markers are plain records projected to pixels here. The overlay
  // never changes simulation state on its own: drags are reported upwards.
  let overlayLevels = $state.raw<ProjectedLevel[]>([]),
    overlayMarkers = $state.raw<ProjectedMarker[]>([]),
    overlayFrame = 0,
    draggingLevel = $state('')
  let draggedPrice = 0

  function projectTradeOverlay() {
    const c = chart
    if (!c || !host) {
      overlayLevels = []
      overlayMarkers = []
      return
    }
    const height = host.clientHeight || 0,
      width = host.clientWidth || 0
    if (!height || !width) return
    const levels: ProjectedLevel[] = []
    for (const level of tradeLevels) {
      if (!Number.isFinite(level.price) || level.price <= 0) continue
      const point = c.convertToPixel({ value: level.price }, { paneId: 'candle_pane' })
      const raw = (Array.isArray(point) ? point[0] : point)?.y
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
      if (raw < -height || raw > height * 2) continue
      levels.push({
        id: level.id,
        y: clampLevelY(raw, height),
        kind: level.kind,
        label: level.label,
        detail: level.detail,
        side: level.side,
        editable: level.editable === true,
        dashed: level.dashed === true,
      })
    }
    const markers: ProjectedMarker[] = []
    for (const marker of tradeMarkers) {
      if (!Number.isFinite(marker.time) || !Number.isFinite(marker.price)) continue
      const point = c.convertToPixel(
        { timestamp: marker.time, value: marker.price },
        { paneId: 'candle_pane' },
      )
      const resolved = Array.isArray(point) ? point[0] : point
      const x = resolved?.x,
        y = resolved?.y
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y))
        continue
      if (x < -20 || x > width + 20 || y < -10 || y > height + 10) continue
      markers.push({ id: marker.id, x, y, label: marker.label, kind: marker.kind, side: marker.side })
    }
    overlayLevels = levels
    overlayMarkers = markers
  }

  function scheduleTradeOverlay() {
    if (overlayFrame) return
    overlayFrame = requestAnimationFrame(() => {
      overlayFrame = 0
      projectTradeOverlay()
    })
  }

  function levelPointerDown(event: PointerEvent, level: ProjectedLevel) {
    if (!level.editable) return
    event.preventDefault()
    event.stopPropagation()
    draggingLevel = level.id
    draggedPrice = Number.NaN
    try {
      ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    } catch {
      /* Pointer capture is best effort. */
    }
  }

  function levelPointerMove(event: PointerEvent) {
    if (!draggingLevel || !chart || !host) return
    const box = host.getBoundingClientRect()
    const converted = chart.convertFromPixel(
      [{ x: box.width / 2, y: event.clientY - box.top }],
      { paneId: 'candle_pane' },
    )
    const point = Array.isArray(converted) ? converted[0] : converted
    const value = point?.value
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return
    if (value === draggedPrice) return
    draggedPrice = value
    onTradeLevelDrag?.(draggingLevel, value)
  }

  function levelPointerUp(event: PointerEvent) {
    const target = event.currentTarget as HTMLElement
    try {
      if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId)
    } catch {
      /* Ignore capture failures from synthetic events. */
    }
    draggingLevel = ''
    scheduleTradeOverlay()
  }

  $effect(() => {
    void chart
    void tradeLevels
    void tradeMarkers
    void refresh
    void clock
    void status
    untrack(scheduleTradeOverlay)
  })

  let automatic = $state(false)
  function syncPriceScale() {
    automatic = !!chart && automaticPriceScale(chart)
  }
  export function isAutoFit() {
    return automatic
  }

  onMount(() => {
    registerTools()
    const c = init(host, {
      timezone: 'UTC',
      locale: 'en-US',
      styles: chartStyles(appearance, charting),
      thousandsSeparator: { sign: ',' },
    })!
    c.subscribeAction('onPaneDrag', () => {
      const panes = c.getPaneOptions()
      if (Array.isArray(panes))
        onheights(
          Object.fromEntries(
            panes
              .filter(
                (p) =>
                  p.id !== 'candle_pane' &&
                  p.id !== 'x_axis_pane' &&
                  p.height !== undefined,
              )
              .map((p) => [p.id, p.height]),
          ),
        )
      scheduleTradeOverlay()
    })

    const navigable = () => !drawing && !profilePicking && !selectReplay &&
      status.kind !== 'loading' && !!c.getDataList().length
    touch = observeTouchCrosshair(c, host, () => appearance.crosshair && navigable(), () => {
      hover = undefined
      hoverIndex = -1
      if (!syncing) oncross?.(undefined)
    })
    const scale = observePriceScale(c, host, syncPriceScale, () => !touch?.active() && navigable())
    feed = new ChartFeed(
      c,
      stream,
      (s) => {
        status = s
        if (s.kind === 'loading') touch?.clear()
        scale.setLoading(s.kind === 'loading')
      },
      (bar) => {
        last = bar
        onbar(bar)
      },
      () => {
        touch?.schedule()
        if (scripts.length) scriptRevision++
      },
      (result) => {
        series = result
      },
    )
    feed.setCharting(charting)
    book = new DrawingBook(
      c,
      (state) => {
        objects = state
        drawing = state.active
        onobjects?.(state)
      },
      () => action?.('objects'),
    )
    c.subscribeAction('onVisibleRangeChange', () => {
      touch?.schedule()
      scheduleTradeOverlay()
      if (syncing) return
      const range = c.getVisibleRange(),
        bars = c.getDataList(),
        from = bars[Math.max(0, range.from)]?.timestamp,
        to = bars[Math.min(bars.length - 1, range.to - 1)]?.timestamp
      if (from && to && from < to) onwindow?.(from, to)
    })
    c.subscribeAction('onCrosshairChange', () => {
      const cr = touch?.current()
      if (!appearance.crosshair || cr?.x === undefined) {
        hover = undefined
        return
      }
      hoverIndex = cr.dataIndex ?? -1
      const previous = hover?.timestamp
      hover = cr.kLineData
      if (!syncing && previous !== hover?.timestamp) oncross?.(hover?.timestamp)
    })
    const resize = new ResizeObserver(() => {
      if (host.clientWidth && host.clientHeight) c.resize()
      touch?.schedule()
      scheduleTradeOverlay()
    })
    resize.observe(host)
    chart = c
    syncPriceScale()
    let mounted = true
    void document.fonts.load('500 11px ' + chartFont).then(() => {
      if (mounted) c.resize()
    }).catch(() => {})
    return () => {
      mounted = false
      if (overlayFrame) cancelAnimationFrame(overlayFrame)
      overlayFrame = 0
      scale.dispose()
      touch?.dispose()
      resize.disconnect()
      feed?.stop()
      dispose(host)
    }
  })
  $effect(() => {
    if (!appearance.crosshair || drawing || selectReplay || profilePicking) untrack(() => touch?.clear())
  })
  $effect(() => {
    const c = chart,
      m = market,
      i = interval,
      p = places,
      v = size,
      cursor = replay,
      r = cursor ? 0 : refresh
    if (!c) return
    untrack(() => {
      if (!touch?.active()) hover = undefined
      book?.selectMarket(drawingPrefix(paneId) + m)
      feed?.select(m, i, p, v, priorRefresh >= 0 && r !== priorRefresh, cursor)
      syncPriceScale()
      priorRefresh = r
    })
  })
  $effect(() => {
    chart?.setStyles(chartStyles(appearance, charting))
    // A representation switch can change the x-axis height (time vs observation
    // order). Repaint the full canvas so no time-axis pixels remain.
    chart?.resize()
  })
  $effect(() => {
    feed?.setCharting(charting)
  })
  $effect(() => {
    chart?.setBarSpace(spacing)
  })
  $effect(() => {
    chart?.setOffsetRightDistance(rightPadding)
  })
  $effect(() => {
    if (chart)
      syncStudies(
        chart,
        enabledStudies.filter((s) => s.visible !== false),
        heights,
        appearance.indicatorLabels,
        appearance.panelHeight,
        () => ({ interval, through: replay?.through, flow: replay ? undefined : flow?.bins, flowRevision }),
      )
  })
  $effect(() => {
    const c = chart, key = market, frame = interval, anchor = flowAnchor
    if (!c || replay || !needsTradeFlow || anchor === undefined) return
    const connection = observeFlow(stream, key, frame, anchor)
    flow = connection.series
    flowRevision++
    const observed = new Map<number, SideVolume | undefined>()
    const timer = setInterval(() => {
      const rows = c.getDataList()
      const count = confirmedCount(rows, { interval: frame })
      let changed = false
      for (let i = Math.max(0, count - 4); i < count; i++) {
        const timestamp = rows[i].timestamp, value = flow?.bins.get(timestamp)
        if (value && observed.get(timestamp) !== value) {
          observed.set(timestamp, value)
          changed = true
          if (reportedFlow(rows[i], value)) flowCovered = true
        }
      }
      for (const timestamp of observed.keys())
        if (timestamp < (rows[Math.max(0, count - 4)]?.timestamp ?? Infinity)) observed.delete(timestamp)
      if (changed) {
        flowRevision++
        refreshFlowStudies(c)
      }
    }, 350)
    return () => {
      clearInterval(timer)
      connection.close()
      flow = undefined
      flowCovered = false
      flowRevision++
    }
  })
  $effect(() => {
    if (!wantsTape) return
    const connection = observeTape(stream, market, { seed: 300 })
    tape = connection.tape
    tapeRevision = connection.tape.revision
    const stop = connection.tape.subscribe(() => {
      tapeRevision = connection.tape.revision
    })
    return () => {
      stop()
      tape = undefined
      connection.close()
    }
  })
  $effect(() => {
    const key = market
    const bounds = analyticsWindow(30, analyticsEnd)
    const included = analyticsMetrics.filter((metric) => analyticsNeeded.split(',').includes(metric) && stream.supportsAnalytics(key, metric))
    const controller = new AbortController()
    analyticsRows = {}
    analyticsFailure = ''
    for (const metric of included)
      void stream.analyticsHistory(key, metric, bounds, controller.signal).then((rows) => {
        if (!controller.signal.aborted) analyticsRows = { ...analyticsRows, [metric]: rows }
      }).catch(() => { if (!controller.signal.aborted) analyticsFailure = 'Historical analytics unavailable' })
    return () => controller.abort()
  })
  $effect(() => {
    const c = chart
    if (!c) return
    for (const metric of analyticsMetrics)
      syncAnalyticsPanel(c, metric, { interval, rows: analytics?.[metric] ? analyticsRows[metric] ?? [] : [], cutoff: replay?.through },
        instrument.base, appearance.panelHeight, heights['analytics:' + metric])
  })
  $effect(() => {
    if (
      chart &&
      rangeRequest &&
      status.kind === 'ready' &&
      rangeRequest.seq !== rangeSeq
    ) {
      rangeSeq = rangeRequest.seq
      chart.setBarSpace(
        Math.max(1, Math.min(50, (host.clientWidth - 100) / rangeRequest.bars)),
      )
      chart.scrollToRealTime()
    }
  })
  $effect(() => {
    const c = chart
    const zone = appearance.zone === 'local'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : appearance.zone
    const byObservation = observationOrder
    const use12 = appearance.hour12
    if (!c) return
    if (c.getTimezone() !== zone) c.setTimezone(zone)
    c.setFormatter({
      formatDate: ({ dateTimeFormat, timestamp, template }) => {
        if (byObservation) {
          const label = feed?.xLabel(timestamp)
          if (label) return label
          const bars = c.getDataList()
          if (!bars.length) return '#1'
          let low = 0
          let high = bars.length - 1
          while (low < high) {
            const mid = (low + high) >> 1
            if (bars[mid].timestamp < timestamp) low = mid + 1
            else high = mid
          }
          return '#' + (low + 1)
        }
        const normal = utils.formatDate(dateTimeFormat, timestamp, template)
        if (!use12 || !template.includes('HH')) return normal
        return normal.replace(
          /(\d{2}):(\d{2})/,
          (_, h, m) =>
            (Number(h) % 12 || 12) +
            ':' +
            m +
            (Number(h) >= 12 ? ' PM' : ' AM'),
        )
      },
    })
  })
  $effect(() => {
    chart?.overrideYAxis({
      paneId: 'candle_pane',
      name: appearance.scale,
      position: appearance.axisSide,
      reverse: appearance.inverted,
      gap: {
        top: appearance.topMargin / 100,
        bottom: appearance.bottomMargin / 100,
      },
    })
    syncPriceScale()
  })
  $effect(() => {
    if (book) book.mode = magnet
    void chart
  })
  $effect(() => {
    const c = chart,
      v = previousClose,
      show = appearance.previousClose
    if (!c) return
    c.removeOverlay({ id: 'reference-close' })
    if (show && v && Number.isFinite(v))
      c.createOverlay({
        id: 'reference-close',
        name: 'horizontalStraightLine',
        lock: true,
        points: [{ value: v }],
        styles: { line: { style: 'dashed', size: 1, color: '#b9a16d' } },
      })
  })
  $effect(() => {
    const c = chart
    if (!c) return
    const groupId = 'heartchart-price-alerts'
    const color = alertColor
    c.removeOverlay({ groupId })
    for (const rule of alertLevels)
      c.createOverlay({
        id: 'alert-' + rule.id, groupId, name: 'horizontalStraightLine', lock: true,
        points: [{ value: rule.threshold }],
        styles: { line: { style: 'dashed', size: 1, color } },
      })
  })
  export function scriptData() {
    const cutoff = replay?.through ?? clock
    const bars = feed?.rawBars().slice(-50_000) ?? []
    const visible = replay ? bars.filter((row) => candleEnd(row.timestamp, interval) <= cutoff) : bars
    let confirmedCount = visible.length
    while (confirmedCount && candleEnd(visible[confirmedCount - 1].timestamp, interval) > cutoff) confirmedCount--
    const { funding, interest } = analyticsRows
    const evaluatedAt = funding || interest ? visible.map((bar) => Math.min(cutoff, candleEnd(bar.timestamp, interval))) : undefined
    return { bars: visible, context: { confirmedCount, volumeAvailable: volumeAvailable && !instrument.synthetic,
      symbol: instrument.symbol, market_type: instrument.type, exchange: instrument.exchange, timeframe: interval,
      marketKey: market, quote: instrument.quote, tick_size: instrument.tickSize > 0 ? instrument.tickSize : undefined,
      quantity_precision: instrument.sizePrecision >= 0 ? instrument.sizePrecision : undefined, asOf: cutoff, funding, interest, evaluatedAt } }
  }
  export function selectObject(id: string) {
    book?.select(id)
  }
  export function editObject(id: string, p: Partial<Ink>) {
    book?.patch(id, p)
  }
  export function duplicate(id: string) {
    book?.duplicate(id)
  }
  export function deleteObject(id: string) {
    book?.removeSelected(id)
  }
  export function captureViewport() {
    if (!chart) return
    const bars = chart.getDataList(),
      end = chart.getVisibleRange().to
    return {
      market,
      interval,
      spacing: chart.getBarSpace().bar,
      right: end < bars.length ? bars[end - 1]?.timestamp : undefined,
    }
  }
  $effect(() => {
    if (chart && status.kind === 'ready' && restoreViewport) {
      const v = restoreViewport
      restoreViewport = undefined
      if (
        v.market === market &&
        v.interval === interval &&
        Number.isFinite(v.spacing)
      ) {
        chart.setBarSpace(v.spacing)
        if (v.right) chart.scrollToTimestamp(v.right)
      }
    }
  })
  export function capture() {
    const rect = host.getBoundingClientRect()
    if (!chart || status.kind === 'loading' || !rect.width || !rect.height) return null
    return {
      url: chart.getConvertPictureUrl(true, 'png', appearance.background),
      title:
        instrument.display +
        ' · ' +
        interval +
        ' · ' +
        exchangeLabel +
        (capabilities.transformed ? ' · ' + chartTypeLabels[effectiveType] + ' (transformed)' : '') +
        (instrument.synthetic ? ' synthetic' : instrument.type === 'perp' ? ' perpetual' : ' spot'),
      rect,
    }
  }
  export async function picture() {
    const p = capture()
    if (p)
      await exportCharts(
        [p],
        'Heartchart-' +
          instrument.display.replace(/[^a-z0-9]+/gi, '') +
          '-' +
          interval +
          '.png',
      )
    menu = null
  }
  export async function csv() {
    if (!chart || status.kind === 'loading') return
    const synthetic = instrument.synthetic
    const transformed = capabilities.transformed
    // Transformed charts export their raw source observations rather than
    // generated bricks, so the exported prices remain executable market data.
    const source = transformed ? (feed?.rawCandles ?? []) : chart.getDataList()
    const rows = source.map((b) =>
        (synthetic ? [new Date(b.timestamp).toISOString(), b.close] : [
          new Date(b.timestamp).toISOString(),
          b.open,
          b.high,
          b.low,
          b.close,
          b.volume,
        ]).join(','),
      )
    const name =
      instrument.display.replace(/[^a-z0-9]+/gi, '-') +
      '-' +
      interval +
      (transformed ? '-source' : '') +
      '.csv'
    return saveFile(name, new Blob(
      [[synthetic ? 'UTC,Value' : 'UTC,Open,High,Low,Close,Volume', ...rows].join('\n')],
      { type: 'text/csv' },
    ))
  }
  export function syncCross(timestamp?: number) {
    if (!chart || status.kind === 'loading' || !appearance.crosshair) return
    syncing = true
    touch?.clear()
    syncing = false
    const rect = chart.getSize('candle_pane', 'main')
    const pt = timestamp
      ? chart.convertToPixel([{ timestamp }], { paneId: 'candle_pane' })
      : null
    const x = Array.isArray(pt) ? pt[0]?.x : pt?.x
    chart.executeAction(
      'onCrosshairChange',
      x === undefined
        ? {}
        : { x, y: (rect?.height ?? 0) / 2, paneId: 'candle_pane' },
    )
    const cr = touch?.current()
    hoverIndex = x === undefined ? -1 : cr?.dataIndex ?? -1
    hover = x === undefined ? undefined : cr?.kLineData
  }
  export function syncWindow(from: number, to: number) {
    if (!chart || syncing) return
    const bars = chart.getDataList()
    const start = bars.findIndex((b) => b.timestamp >= from),
      end = bars.findIndex((b) => b.timestamp >= to)
    if (start < 0 || end <= start) return
    syncing = true
    chart.setBarSpace(
      Math.max(
        1,
        Math.min(
          50,
          (chart.getSize('candle_pane', 'main')?.width ?? host.clientWidth) /
            (end - start + 1),
        ),
      ),
    )
    chart.scrollToDataIndex(end)
    syncing = false
  }
  export function draw(tool: string) {
    if (!capabilities.drawings) {
      drawMessage =
        'Drawings are unavailable on Kagi and Point & Figure: the x-axis is observation order and does not preserve a drawable time coordinate.'
      return
    }
    drawMessage = ''
    book?.draw(tool)
  }
  export function cancel() {
    book?.cancel()
    drawMessage = ''
    menu = null
  }
  export function undo() {
    book?.undo()
  }
  export function redo() {
    book?.redo()
  }
  export function clear() {
    book?.clear()
    menu = null
  }
  export function remove() {
    book?.removeSelected()
    menu = null
  }
  export function visible(v: boolean) {
    book?.visibility(v)
  }
  export function autoScale() {
    chart?.overrideYAxis({
      paneId: 'candle_pane',
      name: appearance.scale,
      reverse: appearance.inverted,
      position: appearance.axisSide,
    })
    syncPriceScale()
  }
  export function fit() {
    autoScale()
    chart?.scrollToRealTime(150)
    menu = null
  }
  export function retry() {
    feed?.select(market, interval, places, size, true, replay)
  }
  export function nextReplayClose() {
    return feed?.nextReplayClose()
  }
  export function pickProfile() {
    if (!capabilities.profiles) return
    profilePicking = true
    profileStart = undefined
    book?.cancel()
  }
  export function cancelProfile() {
    if (!profilePicking) return false
    profilePicking = false
    profileStart = undefined
    return true
  }
  function chooseChartCandle(event: MouseEvent) {
    const plot = chart?.getDom('candle_pane', 'main')?.getBoundingClientRect()
    if (!plot) return
    const x = event.detail ? event.clientX : plot.left + plot.width / 2
    const y = event.detail ? event.clientY : plot.top + plot.height / 2
    if (x < plot.left || x > plot.right || y < plot.top || y > plot.bottom) return
    const point = chart?.convertFromPixel([{ x: x - plot.left, y: y - plot.top }], {
      paneId: 'candle_pane',
    })
    const index = (Array.isArray(point) ? point[0] : point)?.dataIndex
    const time = chart?.getDataList()[index ?? -1]?.timestamp
    if (time === undefined) return
    if (selectReplay) {
      cancelProfile()
      selectReplay(time)
    } else if (profileStart === undefined) profileStart = time
    else {
      onprofile?.({
        ...(profile ?? defaultProfile),
        mode: 'fixed',
        range: [Math.min(profileStart, time), Math.max(profileStart, time)],
      })
      cancelProfile()
    }
  }
  function countdown(t: number, i: Interval, now: number) {
    const end = candleEnd(t, i)
    const n = Math.max(0, Math.ceil((end - now) / 1000))
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
      .map((v) => String(v).padStart(2, '0'))
      .join(':')
  }
  async function copy(value: string) {
    try {
      await copyText(value)
      menu = null
    } catch {
      contextError = 'Clipboard unavailable. ' + value
    }
  }
  function context(e: MouseEvent) {
    e.preventDefault()
    showContext(e.clientX, e.clientY)
  }
  export function showContext(clientX?: number, clientY?: number) {
    const bounds = host.getBoundingClientRect(),
      plot =
        chart?.getDom('candle_pane', 'main')?.getBoundingClientRect() ?? bounds
    const x = clientX ?? plot.left + plot.width / 2,
      y = clientY ?? plot.top + plot.height / 2
    const pt =
      x >= plot.left && x <= plot.right && y >= plot.top && y <= plot.bottom
        ? chart?.convertFromPixel([{ x: x - plot.left, y: y - plot.top }], {
            paneId: 'candle_pane',
          })
        : undefined
    contextValue = (Array.isArray(pt) ? pt[0] : pt) ?? {}
    contextError = ''
    menu = {
      x: Math.max(2, Math.min(x - bounds.left, bounds.width - 200)),
      y: Math.max(2, Math.min(y - bounds.top, bounds.height - 315)),
    }
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (menu && !(e.target as Element).closest('.chart-context')) menu = null
  }}
/>
<div
  class="plot"
  style:background={appearance.background}
  style:--chart-bg={appearance.background}
  style:--chart-text={appearance.axisColor}
  role="region"
  aria-label="Market price chart"
  oncontextmenu={context}
  onpointerleave={(event) => {
    if (event.pointerType === 'touch') return
    hover = undefined
    oncross?.(undefined)
  }}
>
  {#if chart && scripts.length && capabilities.scripts}
    {#await import('./ScriptLayer.svelte') then layer}
      <layer.default {chart} hub={stream} rawData={() => feed?.rawBars() ?? []} instances={scripts} {instrument} timeframe={interval} {replay}
        revision={scriptRevision} now={clock} connected={online} ready={status.kind === 'ready' || status.kind === 'cached'}
        volumeAvailable={volumeAvailable && !instrument.synthetic} observations={analyticsRows}
        {heights} panelHeight={appearance.panelHeight}
        edit={(id) => scriptEdit?.(id)} toggle={(id) => scriptToggle?.(id)}
        notify={(...args) => { if (status.kind === 'ready') scriptNotify?.(...args) }} />
    {/await}
  {/if}
  {#if appearance.watermark}<div class="chart-watermark">
      {instrument.display}<small>{interval} · Heartchart</small>
    </div>{/if}
  <div class="legend">
    <div class="chart-title">
      <span>{instrument.display}</span><i>·</i>{interval}<i>·</i
      >{exchangeLabel}<em class="market-type"
        >{instrument.synthetic ? 'SYNTHETIC' : instrument.type === 'perp' ? 'PERP' : 'SPOT'}</em
      >
      {#if effectiveType !== 'candles'}<small
          class="chart-kind"
          data-testid="chart-kind"
          title={capabilityNote(capabilities).join(' ') ||
            'Advanced chart type' + (capabilities.transformed ? ': transformed prices are not execution prices.' : '')}
          >{chartTypeLabels[effectiveType]}{capabilities.transformed ? ' · transformed' : ''}</small
        >{/if}
      {#if capabilities.transformed}<small class="chart-warning" data-testid="transformed-warning"
          >Raw prices used for execution</small
        >{/if}
      {#if instrument.synthetic}<small title="Matched candle closes. Trading volume is unavailable.">Close-based</small>{/if}
      {#if scripts.length && !capabilities.scripts}<small
          class="chart-warning"
          data-testid="scripts-unsupported"
          title="Heartchart Script plots are timestamp-aligned. This representation uses observation order, so script output would be misplaced. The script remains saved and runs on a time-based chart."
          >Scripts disabled on this chart type</small
        >{/if}
      {#if analyticsFailure}<small>{analyticsFailure}</small>{/if}
      {#if needsTradeFlow}<small title="Historical trade-side data is unavailable. Complete live buckets appear after reconciliation.">{flowCovered ? 'Live trade-side buckets available' : 'Waiting for live trade-side coverage'}</small>{/if}
      {#if sourceFrame && sourceFrame !== interval}<small title="Missing source bars leave chart gaps">From {sourceFrame}</small>{/if}
      <b class:streaming={online && !replay}></b>{#if replay}<small>Historical replay</small
        >{:else if !online}<small>Feed paused</small
        >{/if}
    </div>
    {#if !replay && appearance.countdown && last}<small class="candle-clock"
        >Close in {countdown(last.timestamp, interval, clock)}</small
      >{/if}
    {#if appearance.ohlc}<div class="ohlc" class:inspecting={!!hover}
        title={capabilities.transformed
          ? 'Transformed representation values. Execution and paper fills use the raw market prices shown in the summary.'
          : undefined}>
        {#each (instrument.synthetic ? [['Value', current?.close]] : [['O', current?.open], ['H', current?.high], ['L', current?.low], ['C', current?.close]]) as item}<span
            >{item[0]}
            <strong
              class:up={current && current.close >= current.open}
              class:down={current && current.close < current.open}
              >{price(item[1], places)}</strong
          ></span
        >{/each}{#if hover && hover.open && !instrument.synthetic}<span
          class:up={hover.close >= hover.open} class:down={hover.close < hover.open}
          title="Candle change">{percent((hover.close - hover.open) / Math.abs(hover.open) * 100)}</span
        >{/if}{#if !instrument.synthetic}<span
          class="legend-vol"
          title={volumeAvailable
            ? undefined
            : 'This venue does not report volume for this instrument.'}
          >Vol <strong
            >{volumeAvailable
              ? current
                ? compact(current.volume ?? 0)
                : '—'
              : 'n/a'}</strong
          ></span
        >{/if}
      </div>
    {/if}{#if appearance.indicatorLabels && enabledStudies.length}<div
        class="study-legend"
      >
        {#each enabledStudies.filter((study) => study.labels !== false) as s}<span
            class="study-chip"
            class:muted-study={s.visible === false}
            ><button
              title={'Configure ' + shortName(s.name)}
              onclick={() => onstudy?.(s.id)}
              ><i style:background={s.color}></i>{shortName(s.name)}
              {s.name === 'AVWAP' ? (s.params[0] ? new Date(s.params[0]).toISOString().slice(0, 10) : 'Loaded range') : s.params.join(', ')}{#if hover && s.visible !== false}<strong
                  class="study-value">{indicatorValue(s.id, hoverIndex)}</strong
                >{/if}</button
            ><button
              class="study-action"
              aria-label={(s.visible === false ? 'Show ' : 'Hide ') + s.name}
              onclick={() => changeStudy(s.id, 'visibility')}
              >{#if s.visible === false}<EyeOff size={12} />{:else}<Eye
                  size={12}
                />{/if}</button
            ><button
              class="study-action"
              aria-label={'Remove ' + s.name + ' from chart'}
              onclick={() => changeStudy(s.id, 'remove')}
              ><X size={12} /></button
            ></span
          >{/each}
      </div>{/if}
  </div>
  <div
    class="chart-canvas"
    bind:this={host}
    style:visibility={status.kind === 'loading' ? 'hidden' : 'visible'}
  ></div>
  {#if chart && (customRenderer || observationOrder) && (status.kind === 'ready' || status.kind === 'cached')}
    <CustomSeries {chart} {host} result={series} settings={charting} {appearance} latest={last} />
  {/if}
  {#if chart && capabilities.comparison && comparisons?.length && !instrument.synthetic && (status.kind === 'ready' || status.kind === 'cached')}
    <ComparisonOverlay
      {chart}
      {host}
      specs={comparisons}
      {interval}
      hub={stream}
      primary={instrument}
      primaryMarket={market}
      revision={refresh}
    />
  {/if}
  {#if chart && capabilities.profiles && (profiles.session.enabled || profiles.anchored.length || profiles.method === 'trades') && !instrument.synthetic && (status.kind === 'ready' || status.kind === 'cached')}
    <ProfilesLayer
      {chart}
      {host}
      suite={profiles}
      latest={last}
      {appearance}
      {interval}
      {places}
      replayThrough={replay ? (last?.timestamp ?? replay.through) : undefined}
      trades={tape?.trades ?? []}
      tradeRevision={tapeRevision}
      instrumentZone={instrument.timezone ?? 'UTC'}
    />
  {/if}
  {#if chart && footprint.enabled && capabilities.rawPriceOverlay && !replay && !instrument.synthetic && (status.kind === 'ready' || status.kind === 'cached')}
    <FootprintOverlay
      {chart}
      {host}
      settings={footprint}
      {interval}
      trades={tape?.trades ?? []}
      tradeRevision={tapeRevision}
      tickSize={instrument.tickSize}
      {places}
      anchor={flowAnchor ?? 0}
    />
  {/if}
  {#if series?.note && effectiveType !== 'candles'}<div class="chart-note" class:above-axis={appearance.timeAxis} role="status">
      {series.note}
    </div>{/if}
  {#if capabilities.rawPriceOverlay && (overlayLevels.length || overlayMarkers.length)}
    <div class="trade-layer" data-testid="chart-trade-overlay">
      {#each overlayLevels as level (level.id)}
        <div
          class="trade-level"
          class:dragging={draggingLevel === level.id}
          style:top={level.y + 'px'}
          style:--level-color={levelColors[level.kind]}
          data-testid="chart-trade-level"
        >
          <span class="trade-line" class:dashed={level.dashed}></span>
          <button
            type="button"
            class="trade-tag"
            class:editable={level.editable}
            title={level.editable
              ? level.label + ' — drag to modify, click to select'
              : level.label}
            aria-label={'Simulated trading level: ' + level.label}
            onclick={() => onTradeLevelSelect?.(level.id)}
            onpointerdown={(event) => levelPointerDown(event, level)}
            onpointermove={levelPointerMove}
            onpointerup={levelPointerUp}
            onpointercancel={levelPointerUp}>{level.label}{#if level.detail}<small
                >{level.detail}</small
              >{/if}{#if level.editable}<span class="grip" aria-hidden="true">↕</span
              >{/if}</button
          >
        </div>
      {/each}
      {#each overlayMarkers as marker (marker.id)}
        <button
          type="button"
          class="trade-marker"
          class:buy={marker.side === 'buy'}
          class:liquidation={marker.kind === 'liquidation'}
          style:left={marker.x + 'px'}
          style:top={marker.y + 'px'}
          title={marker.label}
          aria-label={'Simulated trade marker: ' + marker.label}
          onclick={() => onTradeMarkerSelect?.(marker.id)}
        ></button>
      {/each}
    </div>
  {/if}
  {#if chart && profile && profile.mode !== 'off' && capabilities.profiles && !instrument.synthetic && (status.kind === 'ready' || status.kind === 'cached')}
    <VolumeProfile {chart} {host} settings={profile} latest={last} {appearance} {places} />
  {/if}
  {#if (selectReplay || profilePicking) && capabilities.profiles && (status.kind === 'ready' || status.kind === 'cached')}
    <button type="button" class="replay-picker"
      aria-label={selectReplay ? 'Select replay candle in this pane' : 'Select volume profile boundary'}
      title="Select the candle at this position" onclick={chooseChartCandle}></button>
  {/if}
  {#if profilePicking && !selectReplay}<div class="profile-pick-hint" role="status">
    {profileStart === undefined ? 'Select the first candle' : 'Select the last candle'}<button onclick={cancelProfile}>Cancel</button>
  </div>{/if}
  {#if drawing}<div class="draw-hint">
      <CrossIcon size={13} />{toolNames[drawing]}<button onclick={cancel}
        >Cancel</button
      >
    </div>{:else if drawMessage}<div class="draw-hint draw-unavailable" role="status" title={drawMessage}>
      {drawMessage}<button onclick={() => (drawMessage = '')}>Dismiss</button>
    </div>{/if}
  {#if status.kind === 'loading'}
    <div class="chart-message chart-loading" role="status">
      <div class="loading-history">
        <div class="loading-candles" aria-hidden="true">
          {#each [10, 15, 12, 19, 15] as height, index}
            <i style:--body={height + 'px'} style:--delay={index * 105 + 'ms'}></i>
          {/each}
        </div>
        <b>Loading candles</b>
        <span>{instrument.display} · {interval} · {exchangeLabel}</span>
      </div>
    </div>
  {:else if (status.kind === 'error' || status.kind === 'empty') && !last}
    <div class="chart-message">
      <CircleDot size={22} /><b
        >{status.kind === 'empty'
            ? 'No candles in this interval'
            : 'Candle history unavailable'}</b
      >
      <span
          >{online
            ? 'The exchange did not return history.'
            : 'Check your connection to ' + exchangeLabel + '.'}</span
        ><button onclick={retry}><RotateCcw size={13} /> Retry</button>
    </div>
  {:else if status.kind === 'cached' || status.kind === 'error' || status.kind === 'empty'}<button
      class="cache-note"
      onclick={retry}
      >{status.kind === 'cached'
        ? 'Cached history · ' + status.detail
        : 'Historical candles unavailable'} · Retry</button
    >{/if}
  {#if selected && !drawing && status.kind !== 'loading'}<div
      class="floating-editor"
      aria-label="Selected drawing controls"
    >
      <input
        type="color"
        aria-label="Drawing color"
        value={selected.color}
        onchange={(e) =>
          editObject(selected!.id, { color: e.currentTarget.value })}
      /><button title="Drawing properties" onclick={() => action?.('objects')}
        ><Settings2 size={15} /></button
      ><button title="Duplicate drawing" onclick={() => duplicate(selected!.id)}
        ><Copy size={14} /></button
      ><button
        title="Lock drawing"
        onclick={() => editObject(selected!.id, { lock: !selected!.lock })}
        >{#if selected.lock}<Lock size={14} />{:else}<Unlock
            size={14}
          />{/if}</button
      ><button title="Delete drawing (Backspace)" aria-label="Delete drawing" onclick={() => remove()}
        ><Trash2 size={14} /></button
      >
    </div>{/if}
  {#if menu}<div
      class="chart-context pop"
      style:left={menu.x + 'px'}
      style:top={menu.y + 'px'}
    >
      <button onclick={fit}>Reset chart view</button>
      <button
        disabled={contextValue.value === undefined}
        title={capabilities.transformed
          ? 'Transformed representation value; not an executable market price.'
          : undefined}
        onclick={() => copy(String(contextValue.value?.toFixed(places)))}
        >{capabilities.transformed ? 'Copy transformed price' : 'Copy price'}</button
      >
      <button
        disabled={!contextValue.timestamp}
        onclick={() => copy(new Date(contextValue.timestamp!).toISOString())}
        >Copy timestamp</button
      >
      <button
        disabled={contextValue.value === undefined}
        onclick={() => {
          book?.at(contextValue.value!, contextValue.timestamp ?? Date.now())
          menu = null
        }}>Add horizontal line here</button
      >
      {#if onpricealert && capabilities.rawPriceOverlay}<button disabled={contextValue.value === undefined}
        onclick={() => {
          if (contextValue.value !== undefined) onpricealert?.(contextValue.value)
          menu = null
        }}>Create price alert here</button>{/if}
      {#if !instrument.synthetic && capabilities.profiles}<button onclick={() => {
        if (contextValue.timestamp) {
          pickProfile()
          profileStart = contextValue.timestamp
        } else pickProfile()
        menu = null
      }}>Select fixed volume profile</button>{/if}
      {#if onanchorprofile && capabilities.profiles}<button disabled={!contextValue.timestamp} onclick={() => {
        if (contextValue.timestamp)
          onanchorprofile?.(contextValue.timestamp, contextValue.value ?? 0)
        menu = null
      }}>Anchor volume profile here</button>{/if}
      {#if onvwapanchor && capabilities.timeAxis}<button disabled={!contextValue.timestamp} onclick={() => {
        if (contextValue.timestamp) onvwapanchor?.(contextValue.timestamp)
        menu = null
      }}>Anchor VWAP here</button>{/if}
      {#each [['indicators', 'Manage indicators'], ['objects', 'Drawing objects'], ['clear', 'Clear drawings'], ['settings', 'Chart settings']] as [k, label]}<button
          onclick={() => {
            menu = null
            action?.(k)
          }}>{label}</button
        >{/each}
      <button
        onclick={() => {
          visible(objects.hidden)
          menu = null
        }}>{objects.hidden ? 'Show' : 'Hide'} drawings</button
      ><button onclick={picture}>Export chart PNG</button
      >{#if contextError}<small>{contextError}</small>{/if}
    </div>{/if}
</div>

<style>
  .ohlc.inspecting .legend-vol { display: inline; }
  .chart-loading {
    z-index: 5;
    background: radial-gradient(ellipse at center, color-mix(in srgb, var(--purple) 6%, var(--chart-bg)), var(--chart-bg) 68%);
    color: var(--ui-foreground);
    padding: 12px;
  }
  .loading-history {
    display: grid;
    justify-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 16px 24px;
    text-align: center;
  }
  .loading-history b { font-size: 14px; font-weight: 600; }
  .loading-history span { font-size: 11px; font-variant-numeric: tabular-nums; }
  .loading-candles { display: flex; gap: 5px; align-items: center; height: 34px; margin-bottom: 5px; color: var(--purple); }
  .loading-candles i {
    position: relative;
    width: 5px;
    height: var(--body);
    border-radius: 2px;
    background: currentColor;
    animation: candle-pulse 1.2s var(--delay) ease-in-out infinite alternate;
  }
  .loading-candles i::before {
    content: '';
    position: absolute;
    inset: -3px 2px;
    background: currentColor;
  }
  @keyframes candle-pulse {
    from { opacity: .32; }
    to { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .loading-candles i { animation: none; }
  }
  .plot { position: relative; }
  .chart-kind { padding: 1px 5px; border: 1px solid #7b6bb3; border-radius: 3px; color: #c9bdf7; font-size: 9px; text-transform: uppercase; letter-spacing: 0.04em; }
  .chart-warning { color: #d9b37e; font-size: 9px; }
  .chart-note { position: absolute; z-index: 4; inset-inline-start: 8px; bottom: 4px; max-width: min(560px, calc(100% - 120px)); padding: 3px 6px; border: 1px solid var(--edge); border-radius: 3px; color: var(--muted); background: color-mix(in srgb, var(--chart-bg) 88%, transparent); font-size: 9px; pointer-events: none; }
  .chart-note.above-axis { bottom: 33px; }
  .trade-layer { position: absolute; inset: 0; z-index: 3; overflow: hidden; pointer-events: none; }
  .trade-level { position: absolute; inset-inline: 0; height: 0; }
  .trade-line { position: absolute; inset-inline: 0; top: 0; border-top: 1px solid var(--level-color); opacity: 0.7; }
  .trade-line.dashed { border-top-style: dashed; }
  .trade-tag { position: absolute; inset-inline-end: 4px; transform: translateY(-50%); display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border: 1px solid var(--level-color); border-radius: 3px; background: color-mix(in srgb, var(--panel) 88%, transparent); color: var(--level-color); font-size: 10px; font-weight: 500; font-variant-numeric: tabular-nums; white-space: nowrap; pointer-events: auto; }
  .trade-tag.editable { cursor: ns-resize; }
  .trade-tag small { color: var(--muted); font-weight: 400; }
  .trade-tag .grip { font-size: 9px; opacity: 0.65; }
  .trade-level.dragging .trade-tag { background: var(--level-color); color: #111115; }
  .trade-marker { position: absolute; width: 8px; height: 8px; padding: 0; border: 1px solid #0d0d11; border-radius: 50%; background: var(--down); transform: translate(-50%, -50%); pointer-events: auto; box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35); }
  .trade-marker.buy { background: var(--up); }
  .trade-marker.liquidation { background: #e7bf78; }
  .trade-marker:hover { width: 11px; height: 11px; background-color: inherit; }
  .replay-picker { position: absolute; inset: 0; z-index: 5; cursor: crosshair; background: transparent; border: 0; border-radius: 0; }
  .replay-picker:hover { background: transparent; }
  .profile-pick-hint { position: absolute; top: 80px; left: 8px; z-index: 6; display: flex; align-items: center; gap: 6px; padding: 5px 7px; border: 1px solid var(--edge); border-radius: 4px; background: var(--panel); }
  .profile-pick-hint button { padding: 3px 5px; }
</style>
