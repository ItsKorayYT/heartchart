<script lang="ts">
  import type { Chart } from 'klinecharts'
  import type { Interval } from '../../lib/market'
  import { chartFont } from '../../lib/chart-font'
  import {
    buildFootprint,
    type FootprintBar,
    type FootprintSettings,
    type FootprintResult,
  } from '../../lib/charting/footprint'
  import type { TapeTrade } from '../../lib/charting/trade-tape'

  let {
    chart,
    host,
    settings,
    interval,
    trades,
    tradeRevision,
    tickSize,
    places,
    through,
    anchor = 0,
  }: {
    chart: Chart
    host: HTMLElement
    settings: FootprintSettings
    interval: Interval
    trades: readonly TapeTrade[]
    tradeRevision: number
    tickSize: number
    places: number
    through?: number
    anchor?: number
  } = $props()

  let canvas = $state<HTMLCanvasElement>()
  let frame = $state<{ x: number; y: number; width: number; height: number }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let result = $state.raw<FootprintResult>()
  let visibleBars = $state(0)
  let footprintKey = ''
  let footprintCache: FootprintResult | undefined

  function schedule() {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      draw()
    }, 120)
  }

  function yFor(value: number) {
    const point = chart.convertToPixel([{ value }], { paneId: 'candle_pane' })
    const p = Array.isArray(point) ? point[0] : point
    return typeof p?.y === 'number' && Number.isFinite(p.y) ? p.y : undefined
  }

  function xFor(timestamp: number) {
    const point = chart.convertToPixel([{ timestamp }], { paneId: 'candle_pane' })
    const p = Array.isArray(point) ? point[0] : point
    return typeof p?.x === 'number' && Number.isFinite(p.x) ? p.x : undefined
  }

  function draw() {
    const element = canvas
    const plot = chart.getDom('candle_pane', 'main')?.getBoundingClientRect()
    if (!element || !plot || !plot.width || !plot.height) return
    if (!settings.enabled) return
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
    const tick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.0001
    const cacheKey = [
      tradeRevision,
      interval,
      tick,
      settings.priceGrouping,
      settings.imbalanceRatio,
      settings.stacked,
      through,
      anchor,
    ].join('/')
    if (cacheKey !== footprintKey || !footprintCache) {
      footprintKey = cacheKey
      footprintCache = buildFootprint(trades, interval, tick, settings, { through, maxBars: 600, anchor })
    }
    const next = footprintCache
    result = next
    const spacing = chart.getBarSpace().bar
    const data = chart.getDataList()
    const range = chart.getVisibleRange()
    const from = data[Math.max(0, range.from)]?.timestamp
    const to = data[Math.min(data.length - 1, range.to - 1)]?.timestamp
    if (from === undefined || to === undefined) return
    const bars = next.bars.filter((bar) => bar.timestamp >= from && bar.timestamp <= to)
    visibleBars = bars.length
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, area.width, area.height)
    ctx.clip()
    const half = Math.max(1, spacing / 2)
    for (const bar of bars) {
      const x = xFor(bar.timestamp)
      if (x === undefined) continue
      const maxVolume = bar.rows.reduce((max, row) => Math.max(max, row.volume), 1)
      for (const row of bar.rows) {
        const top = yFor(row.high)
        const bottom = yFor(row.low)
        if (top === undefined || bottom === undefined) continue
        const height = Math.max(1, Math.abs(bottom - top) - 0.35)
        const y = Math.min(top, bottom)
        const intensity = Math.max(0.16, Math.min(1, row.volume / maxVolume))
        // Sell half (left), buy half (right), unknown overlay for unsided trades.
        ctx.globalAlpha = 0.35 + intensity * 0.55
        ctx.fillStyle = settings.colorMode === 'volume'
          ? intensityColor('#8daacc', intensity)
          : row.delta >= 0
            ? intensityColor('#42c7a0', Math.min(1, Math.abs(row.delta) / maxVolume + 0.16))
            : intensityColor('#eb7383', Math.min(1, Math.abs(row.delta) / maxVolume + 0.16))
        ctx.fillRect(x - half, y, half, height)
        ctx.fillRect(x, y, half, height)
        if (row.unknown > 0) {
          ctx.globalAlpha = 0.35
          ctx.fillStyle = '#777382'
          ctx.fillRect(x - half, y, half * 2, height)
        }
        ctx.globalAlpha = 1
        if (
          (row.buyImbalance || row.sellImbalance) &&
          (row.buyStack >= settings.stacked || row.sellStack >= settings.stacked)
        ) {
          ctx.strokeStyle = row.buyImbalance ? '#f4bb75' : '#d3817e'
          ctx.lineWidth = 0.8
          ctx.strokeRect(x - half, y, half * 2, height)
        }
        if (spacing >= settings.minTextSpacing && settings.showVolume) {
          ctx.fillStyle = '#e9e5f3'
          ctx.font = '8px ' + chartFont
          ctx.textAlign = 'center'
          const text = settings.showDelta && row.delta !== 0
            ? (row.delta > 0 ? '+' : '') + format(row.delta)
            : format(row.volume)
          ctx.fillText(text, x, y + height - 1)
        }
      }
      const poc = bar.poc ?? undefined
      if (poc !== undefined) {
        const y = yFor(poc)
        if (y !== undefined) {
          ctx.strokeStyle = '#f4bb75'
          ctx.globalAlpha = 0.7
          ctx.setLineDash([3, 3])
          ctx.beginPath()
          ctx.moveTo(x - half, y)
          ctx.lineTo(x + half, y)
          ctx.stroke()
          ctx.setLineDash([])
          ctx.globalAlpha = 1
        }
      }
      if (spacing > 60) {
        ctx.fillStyle = '#9895a3'
        ctx.font = '8px ' + chartFont
        ctx.textAlign = 'center'
        ctx.fillText(format(bar.delta), x, 10)
      }
    }
    ctx.restore()
  }

  function intensityColor(hex: string, intensity: number) {
    const value = Math.round(18 + intensity * 70)
    return `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${(value / 100).toFixed(2)})`
  }

  function format(value: number) {
    if (!Number.isFinite(value)) return '—'
    if (Math.abs(value) >= 1e6) return (value / 1e6).toFixed(1) + 'm'
    if (Math.abs(value) >= 1e3) return (value / 1e3).toFixed(1) + 'k'
    return value.toFixed(value >= 100 ? 0 : 2)
  }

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
    void tradeRevision
    void trades
    void settings
    void through
    if (canvas) schedule()
  })

  const coverage = $derived(result?.coverage)
  const newest = $derived(result?.bars.at(-1))
</script>

<canvas
  aria-hidden="true"
  bind:this={canvas}
  data-testid="footprint-canvas"
  style:left={(frame?.x ?? 0) + 'px'}
  style:top={(frame?.y ?? 0) + 'px'}
  style:width={(frame?.width ?? 0) + 'px'}
  style:height={(frame?.height ?? 0) + 'px'}
></canvas>

<div class="footprint-legend" data-testid="footprint-legend" role="region" aria-label="Footprint coverage">
  <b>Footprint</b>
  <span>Actual trade observations only</span>
  {#if coverage?.count}
    <span class="cov">Coverage {new Date(coverage.from ?? 0).toISOString().slice(0, 16).replace('T', ' ')} → {new Date(coverage.to ?? 0).toISOString().slice(0, 16).replace('T', ' ')} · {coverage.count.toLocaleString('en-US')} trades</span>
    <span>{visibleBars} visible bar{visibleBars === 1 ? '' : 's'}{newest ? ' · Σ delta ' + format(newest.delta) : ''}</span>
    <span class="warn">Live-accumulated, incomplete history</span>
  {:else}
    <span class="warn">Waiting for trade observations; no cells are fabricated from candles.</span>
  {/if}
</div>

<style>
  canvas {
    position: absolute;
    z-index: 2;
    pointer-events: none;
  }
  .footprint-legend {
    position: absolute;
    z-index: 3;
    inset-inline-end: 8px;
    top: 48px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 1px;
    max-width: min(420px, 55%);
    padding: 3px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: color-mix(in srgb, var(--chart-bg) 88%, transparent);
    color: var(--chart-text);
    font-size: 9px;
    text-align: end;
    pointer-events: none;
  }
  .footprint-legend b {
    color: var(--accent);
    font-size: 10px;
  }
  .footprint-legend .cov {
    color: var(--muted);
    font-family: var(--mono);
  }
  .footprint-legend .warn {
    color: #d9b37e;
  }
</style>
