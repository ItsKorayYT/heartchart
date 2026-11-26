<script lang="ts">
  import { untrack } from 'svelte'
  import type { Chart } from 'klinecharts'
  import { durationMs, mergeCandles, type Candle, type Interval } from '../../lib/market'
  import type { ExchangeHub } from '../../lib/exchanges/hub'
  import type { Instrument, MarketKey } from '../../lib/exchanges/types'
  import { exchangeMeta, parseMarketKey } from '../../lib/exchanges/identity'
  import {
    comparisonKey,
    currencyWarning,
    formatComparisonValue,
    normalizeComparison,
    normalizedDomain,
    quoteCurrency,
    seriesDomain,
    seriesSegments,
    visiblePoints,
    type ComparisonSpec,
  } from '../../lib/charting/comparison'

  let {
    chart,
    host,
    specs,
    interval,
    hub,
    primary,
    primaryMarket,
    revision = 0,
  }: {
    chart: Chart
    host: HTMLElement
    specs: ComparisonSpec[]
    interval: Interval
    hub: ExchangeHub
    primary: Instrument
    primaryMarket: MarketKey
    revision?: number
  } = $props()

  type Entry = { rows: Candle[]; instrument?: Instrument; error?: string; loading: boolean }
  let entries = $state.raw<Record<string, Entry>>({})
  let canvas = $state<HTMLCanvasElement>()
  let frame = $state<{ x: number; y: number; width: number; height: number }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let redraw = 0
  const normCache = new Map<string, ReturnType<typeof normalizeComparison>>()

  function normalizedFor(spec: ComparisonSpec, entry: Entry | undefined) {
    if (!entry?.instrument) return undefined
    const last = entry.rows.at(-1)
    const key = [
      spec.id,
      spec.mode,
      spec.baseTimestamp,
      entry.rows.length,
      last?.timestamp,
      last?.close,
    ].join('/')
    const cached = normCache.get(key)
    if (cached) return cached
    const value = normalizeComparison(spec, entry.rows, quoteCurrency(entry.instrument))
    if (normCache.size > 24) normCache.delete(normCache.keys().next().value!)
    normCache.set(key, value)
    return value
  }

  function schedule() {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      draw()
    }, 60)
  }

  function setEntry(id: string, patch: Partial<Entry>) {
    const base: Entry = entries[id] ?? { rows: [], loading: true }
    entries = { ...entries, [id]: { ...base, ...patch } }
    redraw++
  }

  $effect(() => {
    const key = comparisonKey(specs)
    void key
    void interval
    const controller = new AbortController()
    const stops: (() => void)[] = []
    const active = specs.filter((spec) => spec.visible)
    entries = {}
    redraw++
    for (const spec of active) {
      const market = spec.market
      void untrack(() =>
        (async () => {
          try {
            const instrument = hub.instrument(market) ?? (await hub.ensureMarket(market))
            if (controller.signal.aborted) return
            if (!instrument) {
              setEntry(spec.id, { loading: false, error: 'Instrument is not available.' })
              return
            }
            setEntry(spec.id, { loading: true, instrument })
            const step = durationMs(interval)
            const end = Math.floor(Date.now() / 1000) * 1000
            const page = await hub.candles(
              market,
              interval,
              Math.max(0, end - step * 600),
              end,
              1000,
              controller.signal,
            )
            if (controller.signal.aborted) return
            setEntry(spec.id, { loading: false, rows: mergeCandles(page.candles) })
            if (!hub.instrument(market)?.synthetic)
              stops.push(
                hub.subscribeCandles(market, interval, (bar) => {
                  if (controller.signal.aborted) return
                  const current = entries[spec.id]
                  if (!current) return
                  const rows = mergeCandles(current.rows, [bar]).slice(-1500)
                  setEntry(spec.id, { rows })
                }),
              )
          } catch (error) {
            if (!controller.signal.aborted)
              setEntry(spec.id, {
                loading: false,
                error: error instanceof Error ? error.message : 'Comparison data unavailable.',
              })
          }
        })(),
      )
    }
    return () => {
      controller.abort()
      for (const stop of stops) stop()
    }
  })

  function xFor(timestamp: number, data: ReturnType<Chart['getDataList']>) {
    if (!data.length) return
    let low = 0
    let high = data.length - 1
    while (low < high) {
      const mid = (low + high) >> 1
      if (data[mid].timestamp < timestamp) low = mid + 1
      else high = mid
    }
    const index = low
    const at = (i: number) => {
      const point = chart.convertToPixel([{ timestamp: data[i].timestamp }], { paneId: 'candle_pane' })
      const p = Array.isArray(point) ? point[0] : point
      return typeof p?.x === 'number' ? p.x : undefined
    }
    const here = at(index)
    if (here === undefined) return
    const previous = at(Math.max(0, index - 1))
    if (previous === undefined || index === 0) return here
    const t0 = data[index - 1].timestamp
    const t1 = data[index].timestamp
    if (t1 <= t0) return here
    return previous + ((timestamp - t0) / (t1 - t0)) * (here - previous)
  }

  function draw() {
    const element = canvas
    const plot = chart.getDom('candle_pane', 'main')?.getBoundingClientRect()
    if (!element || !plot || !plot.width || !plot.height) return
    const outer = host.getBoundingClientRect()
    const area = {
      x: plot.left - outer.left,
      y: plot.top - outer.top,
      width: plot.width,
      height: plot.height,
    }
    frame = area
    const dpr = window.devicePixelRatio || 1
    element.width = Math.ceil(area.width * dpr)
    element.height = Math.ceil(area.height * dpr)
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, area.width, area.height)
    const data = chart.getDataList()
    if (!data.length) return
    const range = chart.getVisibleRange()
    const from = data[Math.max(0, range.from)]?.timestamp
    const to = data[Math.min(data.length - 1, range.to - 1)]?.timestamp
    if (!from || !to || to <= from) return
    const normalized = specs
      .filter((spec) => spec.visible && entries[spec.id]?.instrument)
      .map((spec) => ({
        spec,
        instrument: entries[spec.id]!.instrument!,
        series: normalizedFor(spec, entries[spec.id])!,
      }))
      .filter((entry) => {
        // Nominal prices from different quote currencies are not directly
        // comparable. Never draw them as though they were.
        if (entry.spec.mode !== 'price') return true
        return quoteCurrency(entry.instrument) === quoteCurrency(primary)
      })
    const shared = normalizedDomain(
      normalized.map((entry) => ({ spec: entry.spec, points: entry.series.points })),
      from,
      to,
    )
    const pad = area.height * 0.08
    const toY = (value: number, domain: { min: number; max: number }) =>
      area.height - pad - ((value - domain.min) / (domain.max - domain.min)) * (area.height - pad * 2)
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, area.width, area.height)
    ctx.clip()
    for (const { spec, series } of normalized) {
      const points = visiblePoints(series.points, from, to)
      if (points.length < 2) continue
      let domain = spec.mode === 'price' && spec.scale === 'primary' ? undefined : shared
      if (spec.scale === 'independent' || (spec.scale === 'primary' && spec.mode !== 'price'))
        domain = seriesDomain(points, from, to)
      const segments = seriesSegments(points, durationMs(interval))
      ctx.strokeStyle = spec.color
      ctx.lineWidth = spec.width
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      for (const segment of segments) {
        if (segment.length < 2) continue
        ctx.beginPath()
        let started = false
        for (const point of segment) {
          const x = xFor(point.timestamp, data)
          if (x === undefined) continue
          let y: number | undefined
          if (domain) y = toY(point.value, domain)
          else {
            const converted = chart.convertToPixel([{ value: point.value }], { paneId: 'candle_pane' })
            const p = Array.isArray(converted) ? converted[0] : converted
            y = p?.y
          }
          if (y === undefined || !Number.isFinite(y)) continue
          if (!started) {
            ctx.moveTo(x, y)
            started = true
          } else ctx.lineTo(x, y)
        }
        if (started) ctx.stroke()
      }
    }
    ctx.restore()
  }

  const legend = $derived(
    specs
      .filter((spec) => spec.visible)
      .map((spec) => {
        const entry = entries[spec.id]
        const normalized = normalizedFor(spec, entry)
        const last = normalized?.points.at(-1)
        const exchange = parseMarketKey(spec.market)?.exchange
        const warning = entry?.instrument ? currencyWarning(primary, entry.instrument) : undefined
        const incompatible = spec.mode === 'price' && !!warning
        return {
          spec,
          instrument: entry?.instrument,
          value: incompatible ? '—' : formatComparisonValue(last, spec),
          label: entry?.instrument
            ? `${entry.instrument.display} · ${exchange ? exchangeMeta[exchange].label : spec.market}`
            : spec.market,
          error: entry?.error,
          warning,
          note: incompatible
            ? 'Raw nominal prices in different quote currencies are hidden. Use percent or indexed mode.'
            : normalized?.note,
        }
      }),
  )

  $effect(() => {
    const resize = new ResizeObserver(schedule)
    resize.observe(host)
    const actions = ['onVisibleRangeChange', 'onZoom', 'onScroll', 'onPaneDrag'] as const
    for (const action of actions) chart.subscribeAction(action, schedule)
    return () => {
      clearTimeout(timer)
      timer = undefined
      resize.disconnect()
      for (const action of actions) chart.unsubscribeAction(action, schedule)
    }
  })
  $effect(() => {
    void redraw
    void revision
    void specs
    void entries
    if (canvas) schedule()
  })
</script>

<canvas
  aria-hidden="true"
  bind:this={canvas}
  data-testid="comparison-canvas"
  style:left={(frame?.x ?? 0) + 'px'}
  style:top={(frame?.y ?? 0) + 'px'}
  style:width={(frame?.width ?? 0) + 'px'}
  style:height={(frame?.height ?? 0) + 'px'}
></canvas>

{#if legend.length}
  <div class="comparison-legend" data-testid="comparison-legend" aria-label="Comparison overlays">
    {#each legend as row (row.spec.id)}<span
        class="chip"
        title={[row.note, row.warning, row.error].filter(Boolean).join(' ') || row.label}
        ><i style:background={row.spec.color}></i><b>{row.label}</b><em>{row.value}</em>{#if row.warning}<small
            class="warn"
            data-testid="comparison-currency-warning">≠ currency</small
          >{/if}{#if row.error}<small class="warn">{row.error}</small>{/if}</span
      >{/each}
  </div>
{/if}

<style>
  canvas {
    position: absolute;
    z-index: 2;
    pointer-events: none;
  }
  .comparison-legend {
    position: absolute;
    z-index: 3;
    top: 82px;
    left: 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
    max-width: calc(100% - 110px);
    pointer-events: none;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 5px;
    border: 1px solid var(--edge);
    border-radius: 3px;
    background: color-mix(in srgb, var(--chart-bg) 85%, transparent);
    color: var(--chart-text);
    font-size: 9px;
    white-space: nowrap;
    pointer-events: auto;
  }
  .chip i {
    width: 7px;
    height: 7px;
    border-radius: 50%;
  }
  .chip b {
    font-weight: 500;
  }
  .chip em {
    color: var(--muted);
    font-style: normal;
    font-family: var(--mono);
  }
  .warn {
    color: #d9b37e;
  }
</style>
