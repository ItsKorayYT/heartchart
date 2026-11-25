<script lang="ts">
  import type { AnalyticsPoint } from '../lib/analytics'
  let { points, label, format }: {
    points: AnalyticsPoint[]
    label: string
    format: (value: number) => string
  } = $props()
  let canvas = $state<HTMLCanvasElement>()
  let cursor = $state<number | undefined>()
  const hovered = $derived(cursor === undefined ? undefined : points[cursor])
  const range = $derived.by(() => {
    let low = Infinity, high = -Infinity
    for (const point of points) { low = Math.min(low, point.value); high = Math.max(high, point.value) }
    return { low, high, first: points[0]?.timestamp ?? 0, last: points.at(-1)?.timestamp ?? 0 }
  })
  $effect(() => {
    const element = canvas
    const context = element?.getContext('2d')
    if (!element || !context || !points.length) return
    const dpr = window.devicePixelRatio || 1
    function draw() {
      if (!element || !context) return
      const w = element.clientWidth, h = element.clientHeight
      if (!w || !h) return
      element.width = Math.ceil(w * dpr)
      element.height = Math.ceil(h * dpr)
      context.scale(dpr, dpr)
      const y = (value: number) => range.high === range.low ? h / 2 : h - 8 - (value - range.low) / (range.high - range.low) * (h - 16)
      const x = (time: number) => 6 + (range.last === range.first ? .5 : (time - range.first) / (range.last - range.first)) * (w - 12)
      const style = getComputedStyle(element)
      context.strokeStyle = style.getPropertyValue('--edge')
      for (const py of [8, h / 2, h - 8]) {
        context.beginPath()
        context.moveTo(0, py)
        context.lineTo(w, py)
        context.stroke()
      }
      context.strokeStyle = style.getPropertyValue('--accent')
      context.fillStyle = context.strokeStyle
      context.lineWidth = 1.6
      context.beginPath()
      points.forEach((point, index) => {
        const px = x(point.timestamp), py = y(point.value)
        if (index === 0) context.moveTo(px, py)
        else context.lineTo(px, py)
      })
      context.stroke()
      if (hovered) {
        const px = x(hovered.timestamp), py = y(hovered.value)
        context.beginPath()
        context.arc(px, py, 3.3, 0, 2 * Math.PI)
        context.fill()
      }
    }
    draw()
    const resize = new ResizeObserver(draw)
    resize.observe(element)
    return () => resize.disconnect()
  })
  function position(event: PointerEvent) {
    if (!canvas || !points.length) return
    const bounds = canvas.getBoundingClientRect()
    const time = range.first + Math.max(0, Math.min(1, (event.clientX - bounds.left - 6) / Math.max(1, bounds.width - 12))) * (range.last - range.first)
    const index = points.findIndex((point) => point.timestamp >= time)
    cursor = index <= 0 || points[index].timestamp - time <= time - points[index - 1].timestamp ? Math.max(0, index) : index - 1
  }
</script>

<figure aria-label={label}>
  <figcaption>{label}</figcaption>
  <div class="plot-body">
    <canvas bind:this={canvas} aria-label={label + ' line plot'}
      onpointermove={position} onpointerleave={() => (cursor = undefined)}></canvas>
    <div class="scale"><span>{format(range.high)}</span><span>{format(range.low)}</span></div>
  </div>
  <div class="dates">{#if hovered}
      <output>{new Date(hovered.timestamp).toISOString().slice(0, 16).replace('T', ' ')} UTC · {format(hovered.value)}</output>
    {:else}
      <span>{new Date(range.first).toISOString().slice(0, 10)}</span>
      <span>{new Date(range.last).toISOString().slice(0, 10)} UTC</span>
    {/if}</div>
</figure>

<style>
  figure { margin: 0; }
  figcaption { color: var(--muted); margin-bottom: 4px; }
  .plot-body { display: flex; gap: 5px; }
  canvas { width: 100%; min-width: 0; height: 105px; border: 1px solid var(--edge); border-radius: 4px; }
  .scale, .dates { display: flex; justify-content: space-between; color: var(--muted); font: 10px var(--mono); }
  .scale { padding-block: 5px; flex-direction: column; white-space: nowrap; }
  .dates { padding-top: 3px; }
</style>
