<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { Instrument } from '../../lib/exchanges/types'
  import type { OrderBook } from '../../lib/exchanges/types'
  import { read, save } from '../../lib/storage'
  import {
    defaultDepthSettings,
    DepthHistory,
    depthCurves,
    parseDepthSettings,
    type DepthSettings,
  } from '../../lib/charting/depth'
  import { priceDecimals, price, compact } from '../../lib/market'

  let {
    book,
    instrument,
  }: {
    book?: OrderBook
    instrument?: Instrument
  } = $props()

  let settings = $state<DepthSettings>(parseDepthSettings(read('depthSettings', defaultDepthSettings)))
  let view = $state<'curves' | 'heatmap'>('curves')
  let canvas = $state<HTMLCanvasElement>()
  let host = $state<HTMLDivElement>()
  let revision = $state(0)
  let history = new DepthHistory(defaultDepthSettings)

  const tick = $derived(
    instrument && instrument.tickSize > 0
      ? instrument.tickSize
      : book?.bids[0]?.price
        ? book.bids[0].price / 10000
        : 0.01,
  )
  const curves = $derived(depthCurves(book, tick, settings))
  const coverage = $derived.by(() => {
    void revision
    return history.coverage
  })

  function persist() {
    save('depthSettings', settings)
  }

  $effect(() => {
    const settingsKey = JSON.stringify(settings)
    void settingsKey
    history = new DepthHistory(settings)
  })

  $effect(() => {
    if (!book || !settings.enabled) return
    if (history.accept(book, tick, Date.now())) revision++
  })

  $effect(() => {
    void revision
    void view
    void curves
    if (canvas && host) draw()
  })

  let frame = 0
  function schedule() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      draw()
    })
  }

  function draw() {
    const element = canvas
    if (!element || !host) return
    const rect = host.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const dpr = window.devicePixelRatio || 1
    element.width = Math.ceil(rect.width * dpr)
    element.height = Math.ceil(rect.height * dpr)
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, rect.width, rect.height)
    if (view === 'heatmap') drawHeatmap(ctx, rect.width, rect.height)
    else drawCurves(ctx, rect.width, rect.height)
  }

  function drawCurves(ctx: CanvasRenderingContext2D, width: number, height: number) {
    const left = 8
    const right = width - 8
    const top = 10
    const bottom = height - 20
    if (bottom <= top || right <= left) return
    const rows = [...curves.bids, ...curves.asks]
    if (!rows.length) return
    const maxTotal = Math.max(curves.bidVolume, curves.askVolume, 1)
    const prices = rows.map((row) => row.price)
    const min = Math.min(...prices)
    const max = Math.max(...prices)
    const span = Math.max(1e-9, max - min)
    const yOf = (value: number) => top + ((max - value) / span) * (bottom - top)
    const midX = (left + right) / 2
    ctx.strokeStyle = '#42c7a0'
    ctx.fillStyle = 'rgba(66,199,160,0.16)'
    ctx.lineWidth = 1.2
    ctx.beginPath()
    ctx.moveTo(midX, yOf(curves.bids[0]?.price ?? min))
    for (const row of curves.bids) {
      const x = midX - (row.total / maxTotal) * (midX - left)
      ctx.lineTo(x, yOf(row.price))
    }
    ctx.lineTo(left, yOf(curves.bids.at(-1)?.price ?? min))
    ctx.lineTo(left, bottom)
    ctx.lineTo(midX, bottom)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = '#eb7383'
    ctx.fillStyle = 'rgba(235,115,131,0.16)'
    ctx.beginPath()
    ctx.moveTo(midX, yOf(curves.asks[0]?.price ?? max))
    for (const row of curves.asks) {
      const x = midX + (row.total / maxTotal) * (right - midX)
      ctx.lineTo(x, yOf(row.price))
    }
    ctx.lineTo(right, yOf(curves.asks.at(-1)?.price ?? max))
    ctx.lineTo(right, bottom)
    ctx.lineTo(midX, bottom)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()
    // Mid / spread marker.
    if (curves.mid !== undefined) {
      const y = yOf(curves.mid)
      ctx.strokeStyle = '#d9b37e'
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(left, y)
      ctx.lineTo(right, y)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = '#9895a3'
      ctx.font = '9px IBM Plex Mono, monospace'
      ctx.fillText(price(curves.mid, priceDecimals(instrument, curves.mid)), left, Math.max(9, y - 3))
    }
    ctx.fillStyle = '#9895a3'
    ctx.font = '9px IBM Plex Mono, monospace'
    ctx.fillText('Bids · resting size →', left, height - 6)
    ctx.textAlign = 'end'
    ctx.fillText('← Asks · resting size', right, height - 6)
    ctx.textAlign = 'start'
  }

  function drawHeatmap(ctx: CanvasRenderingContext2D, width: number, height: number) {
    const matrix = history.heatmap(48)
    if (!matrix.times.length || !matrix.cells.length) return
    const top = 8
    const bottom = height - 16
    const left = 4
    const right = width - 4
    const minTime = matrix.times[0]
    const maxTime = matrix.times.at(-1) ?? minTime + 1
    const minPrice = matrix.prices[0]
    const maxPrice = matrix.prices.at(-1)!
    const maxSize = matrix.cells.reduce((max, cell) => Math.max(max, cell.size), 1)
    const xOf = (time: number) => left + ((time - minTime) / Math.max(1, maxTime - minTime)) * (right - left)
    const yOf = (p: number) => top + ((maxPrice - p) / Math.max(1e-9, maxPrice - minPrice)) * (bottom - top)
    const cellW = Math.max(1, (right - left) / matrix.times.length)
    const cellH = Math.max(1, (bottom - top) / matrix.prices.length)
    for (const cell of matrix.cells) {
      const alpha = 0.08 + Math.min(1, cell.size / maxSize) * 0.72
      ctx.fillStyle =
        cell.side === 'bid'
          ? `rgba(66, 199, 160, ${alpha.toFixed(2)})`
          : `rgba(235, 115, 131, ${alpha.toFixed(2)})`
      ctx.fillRect(xOf(cell.time), yOf(cell.price), cellW, cellH)
    }
    ctx.fillStyle = '#9895a3'
    ctx.font = '9px IBM Plex Mono, monospace'
    ctx.fillText('Resting book liquidity · heatmap starts at ' + new Date(coverage.startedAt).toISOString().slice(11, 19) + ' UTC', left, height - 4)
  }

  $effect(() => {
    if (!host) return
    const observer = new ResizeObserver(schedule)
    observer.observe(host)
    return () => observer.disconnect()
  })

  onDestroy(() => {
    if (frame) cancelAnimationFrame(frame)
  })
</script>

<div class="depth-panel" bind:this={host} data-testid="depth-panel">
  <div class="depth-tools">
    <button type="button" class:active={view === 'curves'} onclick={() => (view = 'curves')}>Depth</button>
    <button type="button" class:active={view === 'heatmap'} onclick={() => { view = 'heatmap'; settings = { ...settings, showHeatmap: true, enabled: true }; persist(); }}>Heatmap</button>
    <label title="Accumulate live book snapshots"><input type="checkbox" bind:checked={settings.enabled} onchange={persist} /> Live</label>
  </div>
  <div class="depth-settings">
    <label>Range %<input type="number" min="0.01" max="20" step="0.05" bind:value={settings.rangePercent} onchange={persist} /></label>
    <label>Group<input type="number" min="1" max="100" step="1" bind:value={settings.tickMultiple} onchange={persist} /></label>
    <label>Sample ms<input type="number" min="50" max="60000" step="50" bind:value={settings.sampleMs} onchange={persist} /></label>
  </div>
  <canvas bind:this={canvas} aria-label="Order book depth visualization"></canvas>
  <div class="depth-stats">
    <span>Spread <b>{curves.spread !== undefined ? price(curves.spread, priceDecimals(instrument, curves.mid ?? book?.bids[0]?.price)) : '—'}</b></span>
    <span>Bid <b class="up">{compact(curves.bidVolume)}</b></span>
    <span>Ask <b class="down">{compact(curves.askVolume)}</b></span>
    <span>Imbalance <b>{curves.imbalance >= 0 ? '+' : ''}{(curves.imbalance * 100).toFixed(1)}%</b></span>
  </div>
  <p class="depth-note">
    Resting liquidity only; book size is not executed volume. {#if settings.enabled}Heatmap samples: {coverage.count} since {coverage.startedAt ? new Date(coverage.startedAt).toISOString().slice(11, 19) : '—'} UTC.{:else}Enable Live to accumulate snapshots after this point.{/if}
  </p>
</div>

<style>
  .depth-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 280px;
    gap: 4px;
    padding: 4px 6px;
  }
  .depth-tools {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .depth-tools button.active {
    color: var(--purple);
    background: var(--purple-bg);
  }
  .depth-tools label {
    margin-inline-start: auto;
    display: flex;
    align-items: center;
    gap: 3px;
    color: var(--muted);
    font-size: 10px;
  }
  .depth-settings {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    color: var(--muted);
    font-size: 9px;
  }
  .depth-settings label {
    display: flex;
    align-items: center;
    gap: 3px;
  }
  .depth-settings input {
    width: 52px;
  }
  canvas {
    flex: 1;
    width: 100%;
    min-height: 160px;
  }
  .depth-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 10px;
    color: var(--muted);
    font-size: 9px;
  }
  .depth-stats b {
    color: var(--text);
    font-family: var(--mono);
  }
  .depth-stats .up {
    color: var(--up);
  }
  .depth-stats .down {
    color: var(--down);
  }
  .depth-note {
    margin: 0;
    color: var(--muted);
    font-size: 9px;
    line-height: 1.35;
  }
</style>
