<script lang="ts">
  /**
   * Dependency-free inline-SVG price chart with trade markers.
   *
   * No chart library, no DOM measurement: the whole drawing is a pure function
   * of (candles, trades) rendered into a viewBox. Candles are downsampled to at
   * most 600 points for rendering only; the caller keeps the full series for
   * export. Missing data is never interpolated — a gap shows as a straight line
   * because no candle exists to draw there, and no synthetic bar is invented.
   */
  import type { Candle } from '../../lib/market'
  import type { BacktestTrade } from '../../lib/backtest/types'
  import { price } from '../../lib/market'

  let {
    bars = [],
    trades = [],
    height = 220,
    ariaLabel = 'Price chart with backtest trade markers',
  }: {
    bars?: Candle[]
    trades?: BacktestTrade[]
    height?: number
    ariaLabel?: string
  } = $props()

  /** Rendering is capped so a 60k-candle load never creates 60k SVG nodes. */
  const maxRenderPoints = 600
  /** Trade markers are capped separately; the table remains the full record. */
  const maxMarkers = 400

  const width = 800
  const padTop = 10
  const padBottom = 10
  const plotHeight = () => Math.max(40, height - padTop - padBottom)

  const renderBars = $derived.by(() => {
    if (bars.length <= maxRenderPoints) return bars
    const step = (bars.length - 1) / (maxRenderPoints - 1)
    const sampled: Candle[] = []
    for (let index = 0; index < maxRenderPoints; index += 1)
      sampled.push(bars[Math.round(index * step)])
    sampled[0] = bars[0]
    sampled[maxRenderPoints - 1] = bars[bars.length - 1]
    return sampled
  })

  const geometry = $derived.by(() => {
    if (renderBars.length === 0) return undefined
    const first = renderBars[0].timestamp
    const last = renderBars[renderBars.length - 1].timestamp
    const span = Math.max(1, last - first)
    let min = Infinity
    let max = -Infinity
    for (const bar of renderBars) {
      if (Number.isFinite(bar.low) && bar.low < min) min = bar.low
      if (Number.isFinite(bar.high) && bar.high > max) max = bar.high
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined
    if (max - min < 1e-9) {
      const pad = Math.max(Math.abs(max) * 0.001, 0.5)
      min -= pad
      max += pad
    }
    const range = max - min
    const x = (time: number) => ((time - first) / span) * width
    const y = (value: number) => padTop + (1 - (value - min) / range) * plotHeight()
    const line = renderBars
      .map(
        (bar, index) => `${index === 0 ? 'M' : 'L'}${x(bar.timestamp).toFixed(2)} ${y(bar.close).toFixed(2)}`,
      )
      .join(' ')
    const area = `${line} L${width} ${(padTop + plotHeight()).toFixed(2)} L0 ${(padTop + plotHeight()).toFixed(2)} Z`
    return { first, last, min, max, x, y, line, area }
  })

  /** Candle at or immediately before `time` (binary search; never invents one). */
  function candleFor(time: number): Candle | undefined {
    if (!bars.length) return undefined
    let low = 0
    let high = bars.length - 1
    let found: Candle | undefined
    while (low <= high) {
      const middle = (low + high) >> 1
      const bar = bars[middle]
      if (bar.timestamp <= time) {
        found = bar
        low = middle + 1
      } else high = middle - 1
    }
    return found ?? bars[0]
  }

  interface Marker {
    key: string
    x: number
    y: number
    shape: 'up' | 'down' | 'square'
    tone: 'up' | 'down' | 'neutral'
    title: string
  }

  const markers = $derived.by(() => {
    const view = geometry
    if (!view) return [] as Marker[]
    const result: Marker[] = []
    for (const trade of trades.slice(0, maxMarkers)) {
      const entryBar = candleFor(trade.entryTime)
      const exitBar = candleFor(trade.exitTime)
      if (entryBar) {
        const long = trade.side === 'long'
        result.push({
          key: `${trade.id}-entry`,
          x: view.x(entryBar.timestamp),
          y: long ? view.y(entryBar.low) + 7 : view.y(entryBar.high) - 7,
          shape: long ? 'up' : 'down',
          tone: long ? 'up' : 'down',
          title: `${long ? 'Long' : 'Short'} entry ${price(trade.entryPrice)} @ ${new Date(trade.entryTime).toISOString()}`,
        })
      }
      if (exitBar) {
        const win = trade.pnl >= 0
        result.push({
          key: `${trade.id}-exit`,
          x: view.x(exitBar.timestamp),
          y: trade.side === 'long' ? view.y(exitBar.high) - 7 : view.y(exitBar.low) + 7,
          shape: 'square',
          tone: win ? 'up' : 'down',
          title: `Exit ${price(trade.exitPrice)} @ ${new Date(trade.exitTime).toISOString()} (${trade.exitReason}, ${trade.pnl >= 0 ? '+' : ''}${trade.pnl.toFixed(2)})`,
        })
      }
    }
    return result
  })

  const markerCountLabel = $derived(
    trades.length > maxMarkers
      ? `Showing ${maxMarkers} of ${trades.length} trade markers`
      : trades.length === 1
        ? '1 trade'
        : `${trades.length} trades`,
  )
</script>

<div class="chart" style:height={`${height}px`}>
  {#if geometry}
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
    >
      <title>{ariaLabel}</title>
      <!-- Horizontal reference grid: four bands, purely visual. -->
      {#each [0.25, 0.5, 0.75] as fraction}
        <line
          class="grid"
          x1="0"
          x2={width}
          y1={padTop + fraction * plotHeight()}
          y2={padTop + fraction * plotHeight()}
        />
      {/each}
      <path class="area" d={geometry.area} />
      <path class="line" d={geometry.line} />
      {#if renderBars.length === 1}
        <circle
          class="dot"
          cx={geometry.x(renderBars[0].timestamp)}
          cy={geometry.y(renderBars[0].close)}
          r="3"
        />
      {/if}
      {#each markers as marker (marker.key)}
        {#if marker.shape === 'square'}
          <rect
            class:up={marker.tone === 'up'}
            class:down={marker.tone === 'down'}
            class="marker"
            x={marker.x - 3.5}
            y={marker.y - 3.5}
            width="7"
            height="7"
          >
            <title>{marker.title}</title>
          </rect>
        {:else if marker.shape === 'up'}
          <path
            class:up={marker.tone === 'up'}
            class="marker"
            d={`M${marker.x.toFixed(2)} ${(marker.y - 5).toFixed(2)} l5 8 h-10 Z`}
          >
            <title>{marker.title}</title>
          </path>
        {:else}
          <path
            class:down={marker.tone === 'down'}
            class="marker"
            d={`M${marker.x.toFixed(2)} ${(marker.y + 5).toFixed(2)} l5 -8 h-10 Z`}
          >
            <title>{marker.title}</title>
          </path>
        {/if}
      {/each}
    </svg>
    <div class="axis">
      <span>{price(geometry.min)}</span>
      <span class="marker-note">{markerCountLabel}</span>
      <span>{price(geometry.max)}</span>
    </div>
    <div class="axis dates">
      <span>{new Date(geometry.first).toISOString().slice(0, 10)}</span>
      <span>{new Date(geometry.last).toISOString().slice(0, 10)}</span>
    </div>
  {:else}
    <div class="empty">No candles to chart</div>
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
  .grid {
    stroke: var(--edge);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .area {
    fill: color-mix(in srgb, var(--purple) 14%, transparent);
    stroke: none;
  }
  .line {
    fill: none;
    stroke: var(--purple);
    stroke-width: 1.4;
    vector-effect: non-scaling-stroke;
  }
  .dot {
    fill: var(--purple);
  }
  .marker {
    fill: var(--muted);
    stroke: var(--bg);
    stroke-width: 1;
    vector-effect: non-scaling-stroke;
  }
  .marker.up,
  rect.up {
    fill: var(--up);
  }
  .marker.down,
  rect.down {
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
  .axis.dates {
    border-top: 0;
    padding-top: 0;
    color: var(--dim);
  }
  .marker-note {
    color: var(--dim);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .empty {
    display: grid;
    flex: 1;
    place-items: center;
    color: var(--dim);
    font-size: 12px;
  }
</style>
