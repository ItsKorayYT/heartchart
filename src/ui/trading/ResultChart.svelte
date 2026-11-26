<script lang="ts">
  /**
   * Dependency-free inline-SVG line/area/bars chart.
   *
   * Used for the equity curve, the drawdown curve, monthly returns and the trade
   * return histogram. Everything is derived from the supplied data in a viewBox;
   * no chart library, no DOM measurement, no interpolation of missing points.
   * Series longer than 600 points are evenly downsampled for rendering only.
   */
  let {
    mode = 'area',
    points = [],
    buckets = [],
    height = 160,
    tone = 'neutral',
    ariaLabel,
    baseline,
    formatValue,
    barLabelLimit = 36,
  }: {
    mode?: 'area' | 'line' | 'bars'
    points?: { time: number; value: number }[]
    buckets?: { label: string; value: number }[]
    height?: number
    tone?: 'equity' | 'drawdown' | 'neutral'
    ariaLabel: string
    baseline?: number
    formatValue?: (value: number) => string
    barLabelLimit?: number
  } = $props()

  const maxRenderPoints = 600
  const width = 800
  const padTop = 8
  const padBottom = 8
  const plotHeight = () => Math.max(40, height - padTop - padBottom)

  const numberFormat = $derived(
    formatValue ??
      ((value: number) =>
        Number.isFinite(value)
          ? value.toLocaleString('en-US', { maximumFractionDigits: 2 })
          : '—'),
  )

  const sampledPoints = $derived.by(() => {
    if (points.length <= maxRenderPoints) return points
    const step = (points.length - 1) / (maxRenderPoints - 1)
    const sampled: { time: number; value: number }[] = []
    for (let index = 0; index < maxRenderPoints; index += 1)
      sampled.push(points[Math.round(index * step)])
    sampled[0] = points[0]
    sampled[maxRenderPoints - 1] = points[points.length - 1]
    return sampled
  })

  const lineGeometry = $derived.by(() => {
    if (mode === 'bars' || sampledPoints.length === 0) return undefined
    const first = sampledPoints[0].time
    const last = sampledPoints[sampledPoints.length - 1].time
    const span = Math.max(1, last - first)
    let min = Infinity
    let max = -Infinity
    for (const point of sampledPoints) {
      if (Number.isFinite(point.value)) {
        if (point.value < min) min = point.value
        if (point.value > max) max = point.value
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined
    if (typeof baseline === 'number' && Number.isFinite(baseline)) {
      min = Math.min(min, baseline)
      max = Math.max(max, baseline)
    }
    if (max - min < 1e-9) {
      const pad = Math.max(Math.abs(max) * 0.001, 0.5)
      min -= pad
      max += pad
    }
    const range = max - min
    const x = (time: number) => ((time - first) / span) * width
    const y = (value: number) =>
      padTop + (1 - (value - min) / range) * plotHeight()
    const line = sampledPoints
      .map(
        (point, index) =>
          `${index === 0 ? 'M' : 'L'}${x(point.time).toFixed(2)} ${y(point.value).toFixed(2)}`,
      )
      .join(' ')
    const floor = typeof baseline === 'number' && Number.isFinite(baseline) ? y(baseline) : padTop + plotHeight()
    const area = `${line} L${width} ${floor.toFixed(2)} L0 ${floor.toFixed(2)} Z`
    return { first, last, min, max, line, area, baselineY: floor }
  })

  const barGeometry = $derived.by(() => {
    if (mode !== 'bars' || buckets.length === 0) return undefined
    const list = buckets.slice(0, maxRenderPoints)
    let maxPositive = 0
    let maxNegative = 0
    for (const bucket of list) {
      if (!Number.isFinite(bucket.value)) continue
      if (bucket.value > maxPositive) maxPositive = bucket.value
      if (-bucket.value > maxNegative) maxNegative = -bucket.value
    }
    const hasPositive = maxPositive > 0
    const hasNegative = maxNegative > 0
    // The zero line sits at the bottom for an all-positive series, at the top for
    // an all-negative one, and in the middle when the data straddles zero.
    const zero = hasPositive && hasNegative
      ? padTop + plotHeight() / 2
      : hasNegative
        ? padTop
        : padTop + plotHeight()
    const positiveScale = hasPositive ? (zero - padTop) / maxPositive : 0
    const negativeScale = hasNegative ? (padTop + plotHeight() - zero) / maxNegative : 0
    const slot = width / list.length
    const barWidth = Math.max(1, slot * 0.68)
    const bars = list.map((bucket, index) => {
      const value = Number.isFinite(bucket.value) ? bucket.value : 0
      const scale = value >= 0 ? positiveScale : negativeScale
      const barHeight = Math.abs(value) * scale
      const center = slot * index + slot / 2
      return {
        key: `${bucket.label}-${index}`,
        x: center - barWidth / 2,
        y: value >= 0 ? zero - barHeight : zero,
        width: barWidth,
        height: barHeight,
        positive: value >= 0,
        label: bucket.label,
        value,
        center,
      }
    })
    const showEvery = list.length > barLabelLimit ? Math.ceil(list.length / barLabelLimit) : 1
    return { list, zero, bars, showEvery }
  })

  const lineToneClass = $derived(tone === 'drawdown' ? 'down' : tone === 'equity' ? 'accent' : 'neutral')
</script>

<div class="chart" style:height={`${height}px`}>
  {#if mode === 'bars'}
    {#if barGeometry}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={ariaLabel}
      >
        <title>{ariaLabel}</title>
        <line
          class="zero"
          x1="0"
          x2={width}
          y1={barGeometry.zero}
          y2={barGeometry.zero}
        />
        {#each barGeometry.bars as bar (bar.key)}
          <rect
            class:up={bar.positive}
            class:down={!bar.positive}
            x={bar.x}
            y={bar.y}
            width={bar.width}
            height={Math.max(0.5, bar.height)}
          >
            <title>{`${bar.label}: ${numberFormat(bar.value)}`}</title>
          </rect>
        {/each}
      </svg>
      <div class="labels">
        {#each barGeometry.bars as bar, index (bar.key)}
          {#if index % barGeometry.showEvery === 0}
            <span title={bar.label}>{bar.label}</span>
          {/if}
        {/each}
      </div>
    {:else}
      <div class="empty">No data for this chart</div>
    {/if}
  {:else if lineGeometry}
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
    >
      <title>{ariaLabel}</title>
      {#if typeof baseline === 'number' && Number.isFinite(baseline)}
        <line
          class="zero"
          x1="0"
          x2={width}
          y1={lineGeometry.baselineY}
          y2={lineGeometry.baselineY}
        />
      {/if}
      {#if mode === 'area'}
        <path
          class="area"
          class:accent={lineToneClass === 'accent'}
          class:down={lineToneClass === 'down'}
          d={lineGeometry.area}
        />
      {/if}
      <path
        class="line"
        class:accent={lineToneClass === 'accent'}
        class:down={lineToneClass === 'down'}
        d={lineGeometry.line}
      />
      {#if sampledPoints.length === 1}
        <circle
          class="dot"
          class:accent={lineToneClass === 'accent'}
          class:down={lineToneClass === 'down'}
          cx={width / 2}
          cy={padTop + plotHeight() / 2}
          r="3"
        />
      {/if}
    </svg>
    <div class="axis">
      <span>{numberFormat(lineGeometry.min)}</span>
      <span class="dates">
        {new Date(lineGeometry.first).toISOString().slice(0, 10)} → {new Date(lineGeometry.last)
          .toISOString()
          .slice(0, 10)}
      </span>
      <span>{numberFormat(lineGeometry.max)}</span>
    </div>
  {:else}
    <div class="empty">No data for this chart</div>
  {/if}
</div>

<style>
  .chart {
    display: flex;
    flex-direction: column;
    min-width: 0;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
    overflow: hidden;
  }
  svg {
    display: block;
    width: 100%;
    flex: 1;
    min-height: 0;
  }
  .zero {
    stroke: var(--edge);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .line {
    fill: none;
    stroke: var(--muted);
    stroke-width: 1.4;
    vector-effect: non-scaling-stroke;
  }
  .line.accent {
    stroke: var(--purple);
  }
  .line.down {
    stroke: var(--down);
  }
  .area {
    fill: color-mix(in srgb, var(--muted) 12%, transparent);
    stroke: none;
  }
  .area.accent {
    fill: color-mix(in srgb, var(--purple) 14%, transparent);
  }
  .area.down {
    fill: color-mix(in srgb, var(--down) 14%, transparent);
  }
  rect.up {
    fill: var(--up);
  }
  rect.down {
    fill: var(--down);
  }
  .dot.accent {
    fill: var(--purple);
  }
  .dot.down {
    fill: var(--down);
  }
  .axis {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 6px;
    border-top: 1px solid var(--edge);
    color: var(--muted);
    font: 10px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  .axis .dates {
    color: var(--dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .labels {
    display: flex;
    gap: 2px;
    padding: 3px 4px;
    border-top: 1px solid var(--edge);
    color: var(--dim);
    font: 9px var(--mono);
    overflow: hidden;
    white-space: nowrap;
  }
  .labels span {
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: center;
  }
  .empty {
    display: grid;
    flex: 1;
    place-items: center;
    color: var(--dim);
    font-size: 12px;
  }
</style>
