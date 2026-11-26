<script lang="ts">
  /**
   * Dependency-free inline SVG charts for the trading journal.
   *
   * The plot is drawn in a `0 0 600 height` viewBox stretched to the container
   * width (`preserveAspectRatio="none"`), so vertical coordinates map 1:1 to
   * pixels while horizontal space always fills the panel. Strokes use
   * `vector-effect="non-scaling-stroke"` so the horizontal stretch cannot make a
   * line thicker, and every path is computed from finite numbers only.
   */
  type ChartKind = 'equity' | 'drawdown' | 'bars' | 'distribution'

  let {
    kind,
    values,
    labels = [],
    label,
    height = 108,
    format = (value: number) => value.toFixed(2),
  }: {
    kind: ChartKind
    values: number[]
    labels?: string[]
    label: string
    height?: number
    format?: (value: number) => string
  } = $props()

  const width = 600
  const padX = 8
  const padY = 10
  const innerWidth = width - padX * 2
  const innerHeight = $derived(height - padY * 2)

  const series = $derived(values.filter((value) => Number.isFinite(value)))

  const domain = $derived.by<[number, number]>(() => {
    if (!series.length) return [0, 1]
    if (kind === 'drawdown' || kind === 'distribution') return [0, Math.max(1, ...series)]
    const low = Math.min(0, ...series)
    const high = Math.max(0, ...series)
    return low === high ? [low - 1, high + 1] : [low, high]
  })

  const low = $derived(domain[0])
  const high = $derived(domain[1])

  function round(value: number) {
    return Math.round(value * 100) / 100
  }

  function xFor(index: number) {
    if (series.length <= 1) return padX + innerWidth / 2
    return padX + (index / (series.length - 1)) * innerWidth
  }

  function yFor(value: number) {
    const span = high - low || 1
    if (kind === 'drawdown') return padY + ((value - low) / span) * innerHeight
    return padY + ((high - value) / span) * innerHeight
  }

  const zeroY = $derived(yFor(0))

  const points = $derived(series.map((value, index) => ({ x: xFor(index), y: yFor(value) })))

  const linePath = $derived(
    points
      .map((point, index) => `${index === 0 ? 'M' : 'L'}${round(point.x)} ${round(point.y)}`)
      .join(' '),
  )

  const areaPath = $derived.by(() => {
    if (!points.length) return ''
    const base = kind === 'drawdown' ? padY : zeroY
    const first = points[0]
    const last = points[points.length - 1]
    const line = points.map((point) => `L${round(point.x)} ${round(point.y)}`).join(' ')
    return `M${round(first.x)} ${round(base)} ${line} L${round(last.x)} ${round(base)} Z`
  })

  const bars = $derived.by(() => {
    if (!series.length || (kind !== 'bars' && kind !== 'distribution')) return []
    const step = innerWidth / series.length
    const barWidth = Math.max(1, step * 0.62)
    return series.map((value, index) => {
      const x = padX + index * step + (step - barWidth) / 2
      const y = yFor(value)
      return {
        x: round(x),
        y: round(Math.min(y, zeroY)),
        width: round(barWidth),
        height: round(Math.max(1, Math.abs(zeroY - y))),
        tone: barTone(index, value),
      }
    })
  })

  function barTone(index: number, value: number) {
    if (kind !== 'distribution') return value >= 0 ? 'up' : 'down'
    if (index === 0) return 'up'
    if (index === 1) return 'down'
    return 'flat'
  }

  const latest = $derived(series.length ? series[series.length - 1] : 0)
  const minimum = $derived(series.length ? Math.min(...series) : 0)
  const maximum = $derived(series.length ? Math.max(...series) : 0)

  const summary = $derived.by(() => {
    if (!series.length) return 'No data.'
    if (kind === 'distribution')
      return labels
        .map((text, index) => `${text} ${format(series[index] ?? 0)}`)
        .join(', ')
    return `Range ${format(minimum)} to ${format(maximum)}, latest ${format(latest)}.`
  })

  const ariaLabel = $derived(label + '. ' + summary)
</script>

<figure class="chart" class:empty={!series.length}>
  {#if !series.length}
    <p class="chart-empty">{label}: no data.</p>
  {:else}
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
      style:height={`${height}px`}
    >
      {#if kind === 'equity' || kind === 'drawdown'}
        <line
          class="grid"
          x1={padX}
          x2={width - padX}
          y1={round(zeroY)}
          y2={round(zeroY)}
          vector-effect="non-scaling-stroke"
        />
        <path class:negative={kind === 'drawdown'} class="area" d={areaPath} />
        <path class:negative={kind === 'drawdown'} class="line" d={linePath} vector-effect="non-scaling-stroke" />
        {#if points.length === 1}
          <!-- A single trade has no line segment; mark the value instead. -->
          <circle class:negative={kind === 'drawdown'} class="point" cx={points[0].x} cy={points[0].y} r="2.5" />
        {/if}
      {:else}
        <line
          class="grid"
          x1={padX}
          x2={width - padX}
          y1={round(zeroY)}
          y2={round(zeroY)}
          vector-effect="non-scaling-stroke"
        />
        {#each bars as bar}
          <rect
            class={`bar ${bar.tone}`}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={bar.height}
          />
        {/each}
      {/if}
    </svg>

    {#if kind === 'distribution'}
      <figcaption class="chart-legend">
        {#each series as value, index}
          <span>
            <i class={`dot ${barTone(index, value)}`}></i>
            {labels[index] ?? '—'} {format(value)}
          </span>
        {/each}
      </figcaption>
    {:else}
      <figcaption class="scale">
        <span>{format(minimum)}</span>
        <span>{label}</span>
        <span>{format(maximum)}</span>
      </figcaption>
    {/if}
  {/if}
</figure>

<style>
  .chart {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    min-width: 0;
  }
  svg {
    display: block;
    width: 100%;
    overflow: visible;
  }
  .grid {
    stroke: var(--edge);
    stroke-width: 1;
    stroke-dasharray: 3 4;
  }
  .line {
    fill: none;
    stroke: var(--purple);
    stroke-width: 1.6;
    stroke-linejoin: round;
  }
  .line.negative {
    stroke: var(--down);
  }
  .area {
    fill: color-mix(in srgb, var(--purple) 14%, transparent);
    stroke: none;
  }
  .area.negative {
    fill: color-mix(in srgb, var(--down) 14%, transparent);
  }
  .point {
    fill: var(--purple);
  }
  .point.negative {
    fill: var(--down);
  }
  .bar {
    stroke: none;
  }
  .bar.up,
  .dot.up {
    fill: var(--up);
    background: var(--up);
  }
  .bar.down,
  .dot.down {
    fill: var(--down);
    background: var(--down);
  }
  .bar.flat,
  .dot.flat {
    fill: var(--muted);
    background: var(--muted);
  }
  .chart-legend,
  .scale {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    color: var(--dim);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .chart-legend span {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
  }
  .dot {
    inline-size: 7px;
    block-size: 7px;
    border-radius: 2px;
    display: inline-block;
  }
  .scale span:nth-child(2) {
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    font-size: 9px;
  }
  .chart-empty {
    color: var(--dim);
    font-size: 11px;
    padding: 8px 0;
  }
</style>
