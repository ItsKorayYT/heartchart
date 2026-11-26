<script lang="ts">
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import type { Instrument, ReferencePoint } from '../lib/exchanges/types'

  let { market, hub, publication, accent, theme, days }: {
    market: Instrument
    hub: ExchangeHub
    publication?: number
    accent: string
    theme: 'dark' | 'light'
    days?: number
  } = $props()

  const day = 86_400_000
  let points = $state.raw<ReferencePoint[]>([])
  let selected = $state<number>()
  let surface = $state<HTMLCanvasElement>()
  let width = $state(0), height = $state(0)
  let retry = $state(0), pending = $state(true), failure = $state('')
  const latest = $derived(points.at(-1))
  const visible = $derived(days && latest
    ? points.filter((point) => point.timestamp > latest.timestamp - days * day)
    : points)
  const displayed = $derived(visible[selected ?? -1] ?? visible.at(-1))
  const grid = $derived({ left: 8, right: Math.max(9, width - 76), top: 18, bottom: Math.max(19, height - 28) })
  const firstDate = $derived(visible[0]?.timestamp ?? 0)
  const dateSpan = $derived((visible.at(-1)?.timestamp ?? 0) - firstDate)
  const dateX = (timestamp: number) => dateSpan
    ? grid.left + (timestamp - firstDate) / dateSpan * (grid.right - grid.left)
    : (grid.left + grid.right) / 2

  $effect(() => {
    const key = market.key
    void publication
    void retry
    const controller = new AbortController()
    pending = true
    failure = ''
    void hub.referencePoints(key, controller.signal).then((series) => {
      if (!controller.signal.aborted) points = series
    }).catch((error: unknown) => {
      if (!controller.signal.aborted)
        failure = error instanceof Error ? error.message : 'Reference history is unavailable.'
    }).finally(() => {
      if (!controller.signal.aborted) pending = false
    })
    return () => controller.abort()
  })

  $effect(() => {
    if (!surface || !width || !height) return
    const context = surface.getContext('2d')
    if (!context) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    surface.width = Math.round(width * dpr)
    surface.height = Math.round(height * dpr)
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!visible.length) return
    let low = Infinity, high = -Infinity
    for (const { value } of visible) {
      low = Math.min(low, value)
      high = Math.max(high, value)
    }
    const padding = high === low ? Math.max(low * 0.005, 0.000001) : (high - low) * 0.08
    low -= padding
    high += padding
    const priceY = (value: number) => grid.bottom - (value - low) / (high - low) * (grid.bottom - grid.top)
    const dark = theme === 'dark'
    context.font = '11px monospace'
    context.textBaseline = 'middle'
    for (let i = 0; i <= 4; i++) {
      const value = low + (high - low) * i / 4
      const y = priceY(value)
      context.strokeStyle = dark ? '#34363f' : '#dfe2e8'
      context.beginPath()
      context.moveTo(grid.left, y)
      context.lineTo(grid.right, y)
      context.stroke()
      context.fillStyle = dark ? '#a9adbb' : '#535866'
      context.fillText(value.toFixed(market.pricePrecision), grid.right + 7, y)
    }
    context.textBaseline = 'top'
    context.fillText(visible[0].date, grid.left, grid.bottom + 8)
    if (dateSpan) {
      context.textAlign = 'right'
      context.fillText(visible.at(-1)!.date, grid.right, grid.bottom + 8)
      context.textAlign = 'left'
    }
    context.strokeStyle = accent
    context.lineWidth = 1.6
    context.beginPath()
    for (const [index, point] of visible.entries()) {
      const x = dateX(point.timestamp), y = priceY(point.value)
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    }
    context.stroke()
    if (displayed) {
      context.fillStyle = accent
      context.beginPath()
      context.arc(dateX(displayed.timestamp), priceY(displayed.value), 3.5, 0, 2 * Math.PI)
      context.fill()
    }
  })

  function inspect(event: PointerEvent) {
    if (!surface || !visible.length) return
    const x = event.clientX - surface.getBoundingClientRect().left
    const time = firstDate + dateSpan * (x - grid.left) / (grid.right - grid.left)
    let left = 0, right = visible.length - 1
    while (left < right) {
      const mid = (left + right) >>> 1
      const midpoint = (visible[mid].timestamp + visible[mid + 1].timestamp) / 2
      if (time > midpoint) left = mid + 1
      else right = mid
    }
    selected = left
  }

  function move(event: KeyboardEvent) {
    if (!visible.length || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const index = selected ?? visible.length - 1
    selected = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
      : Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowRight' ? 1 : -1)))
  }
</script>

<div class="reference-chart">
  <header>
    <div><b>{market.display}</b><span>Daily reference rate · End of day</span></div>
    {#if displayed}<output>{displayed.published} {market.quote} · {displayed.date}</output>{/if}
  </header>
  <div class="plot" bind:clientWidth={width} bind:clientHeight={height}>
    <canvas bind:this={surface} data-testid="reference-chart" role="slider" tabindex="0"
      aria-valuemin={1} aria-valuemax={Math.max(1, visible.length)}
      aria-valuenow={1 + (visible[selected ?? -1] ? selected! : Math.max(0, visible.length - 1))}
      aria-valuetext={displayed ? displayed.published + ' ' + market.quote + ' on ' + displayed.date : undefined}
      aria-label={market.display + ' reference rate history. Arrow keys inspect published observations.'}
      onpointermove={inspect} onpointerleave={() => (selected = undefined)} onkeydown={move}></canvas>
    {#if failure || !points.length}
      <div class="chart-message">
        <b>{failure || (pending ? 'Loading ECB observations…' : 'No ECB observations available')}</b>
        {#if !pending}<button onclick={() => retry++}>Retry reference history</button>{/if}
      </div>
    {/if}
  </div>
  <footer>
    <a href={market.docs} target="_blank" rel="noreferrer">Source: ECB statistics</a>
    <span>{points.length ? points[0].date + ' to ' + latest?.date + ' · ' : ''}TARGET working days · No traded volume</span>
  </footer>
</div>

<style>
  .reference-chart { height: 100%; min-height: 0; display: flex; flex-direction: column; padding: 10px 12px 8px; }
  header, footer { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; }
  header { padding-right: 34px; }
  header b { margin-right: 8px; }
  header span, footer { color: var(--muted); font-size: 11px; }
  output { font-family: monospace; }
  .plot { position: relative; flex: 1; min-height: 40px; }
  canvas { display: block; width: 100%; height: 100%; position: absolute; inset: 0; }
  footer a { color: var(--text); text-underline-offset: 2px; }
  .chart-message { position: absolute; inset: 0; }
</style>
