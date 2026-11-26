<script lang="ts">
  /**
   * Minimal equity curve. Pure inline SVG: no canvas, no dependencies, no
   * animation. Handles zero and single samples without inventing a series.
   */
  let {
    points,
    width = 150,
    height = 38,
    up = true,
  }: {
    points: { time: number; equity: number }[]
    width?: number
    height?: number
    up?: boolean
  } = $props()

  const samples = $derived.by(() =>
    points.filter((point) => Number.isFinite(point.equity) && Number.isFinite(point.time)),
  )

  const chart = $derived.by(() => {
    const rows = samples
    const w = Math.max(24, width)
    const h = Math.max(12, height)
    if (!rows.length) return { line: '', area: '', dot: undefined as { x: number; y: number } | undefined, w, h }
    const values = rows.map((row) => row.equity)
    const low = Math.min(...values)
    const high = Math.max(...values)
    const span = high - low
    const pad = 2
    const x = (index: number) =>
      rows.length === 1 ? w / 2 : pad + (index / (rows.length - 1)) * (w - pad * 2)
    const y = (value: number) =>
      span > 0 ? pad + ((high - value) / span) * (h - pad * 2) : h / 2
    const coords = rows.map((row, index) => [x(index), y(row.equity)] as const)
    if (coords.length === 1) {
      const [cx, cy] = coords[0]
      return {
        line: '',
        area: '',
        dot: { x: cx, y: cy },
        w,
        h,
      }
    }
    const line = coords.map(([cx, cy], index) => `${index === 0 ? 'M' : 'L'}${cx.toFixed(2)} ${cy.toFixed(2)}`).join(' ')
    const area = `${line} L${(w - pad).toFixed(2)} ${h} L${pad} ${h} Z`
    return { line, area, dot: undefined, w, h }
  })
</script>

<svg
  class="equity-sparkline"
  class:down={!up}
  width={chart.w}
  height={chart.h}
  viewBox={`0 0 ${chart.w} ${chart.h}`}
  aria-hidden="true"
  focusable="false"
>
  {#if chart.area}
    <path class="area" d={chart.area} />
    <path class="line" d={chart.line} />
  {:else if chart.dot}
    <circle class="line" cx={chart.dot.x} cy={chart.dot.y} r="2.4" />
  {:else}
    <line class="baseline" x1="2" y1={chart.h / 2} x2={chart.w - 2} y2={chart.h / 2} />
  {/if}
</svg>

<style>
  .equity-sparkline {
    display: block;
    color: var(--up);
    overflow: visible;
  }
  .equity-sparkline.down {
    color: var(--down);
  }
  .line {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.5;
    stroke-linejoin: round;
    stroke-linecap: round;
  }
  .area {
    fill: currentColor;
    fill-opacity: 0.12;
    stroke: none;
  }
  .baseline {
    stroke: var(--edge);
    stroke-width: 1;
    stroke-dasharray: 3 3;
  }
</style>
