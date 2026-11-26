<script lang="ts">
  import type { Chart } from 'klinecharts'
  import type { ChartingSettings, TransformResult } from '../../lib/charting/types'
  import { emptyCapabilities } from '../../lib/charting/types'
  import type { Appearance } from '../../lib/studies'

  let {
    chart,
    host,
    result,
    settings,
    appearance,
    latest,
  }: {
    chart: Chart
    host: HTMLElement
    result?: TransformResult
    settings: ChartingSettings
    appearance: Appearance
    latest?: unknown
  } = $props()

  let canvas = $state<HTMLCanvasElement>()
  let frame = $state<{ x: number; y: number; width: number; height: number }>()
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule() {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      draw()
    }, 40)
  }

  function point(timestamp: number, value: number) {
    const converted = chart.convertToPixel([{ timestamp, value }], { paneId: 'candle_pane' })
    const p = Array.isArray(converted) ? converted[0] : converted
    if (typeof p?.x !== 'number' || typeof p?.y !== 'number') return
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return
    return { x: p.x, y: p.y }
  }

  function draw() {
    const element = canvas
    const plot = chart.getDom('candle_pane', 'main')?.getBoundingClientRect()
    if (!plot || !element || !plot.width || !plot.height) return
    const outer = host.getBoundingClientRect()
    const area = {
      x: 0,
      y: 0,
      width: outer.width,
      height: outer.height,
    }
    frame = area
    const dpr = window.devicePixelRatio || 1
    element.width = Math.ceil(area.width * dpr)
    element.height = Math.ceil(area.height * dpr)
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, area.width, area.height)
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, plot.width, plot.height)
    ctx.clip()
    const type = settings.type
    const bars = chart.getDataList()
    const range = chart.getVisibleRange()
    if (type === 'kagi' && result?.render?.kind === 'kagi') drawKagi(ctx, result)
    else if (type === 'pointFigure' && result?.render?.kind === 'pointFigure') drawColumns(ctx, result, bars)
    else if (type === 'stepLine') drawStep(ctx, bars, range)
    else if (type === 'baseline') drawBaseline(ctx, bars, range)
    else if (type === 'highLow') drawHighLow(ctx, bars, range)
    ctx.restore()
    if (!emptyCapabilities(type).timeAxis) drawObservationAxis(ctx, bars, range, area, plot.height)
  }

  /**
   * Non-time representations hide KLineChart's date labels and print their own
   * observation-order labels inside the plot, so the axis cannot be mistaken for
   * elapsed time.
   */
  function drawObservationAxis(
    ctx: CanvasRenderingContext2D,
    bars: ReturnType<Chart['getDataList']>,
    range: { from: number; to: number },
    area: { width: number; height: number },
    plotHeight: number,
  ) {
    void plotHeight
    const from = Math.max(0, range.from)
    const to = Math.min(bars.length, range.to)
    if (to <= from) return
    const count = to - from
    const step = Math.max(1, Math.ceil(count / 12))
    // Always reserve the bottom strip of the plot for observation labels. This
    // also removes any time-axis pixels left behind by a representation switch.
    const stripTop = Math.max(0, area.height - 30)
    ctx.fillStyle = appearance.background
    ctx.fillRect(0, stripTop, area.width, area.height - stripTop)
    ctx.fillStyle = appearance.axisColor
    ctx.globalAlpha = 0.9
    ctx.font = '9px IBM Plex Mono, monospace'
    ctx.textAlign = 'center'
    for (let index = from; index < to; index += step) {
      const x = point(bars[index].timestamp, bars[index].close)?.x
      if (x === undefined) continue
      ctx.fillText('#' + (index + 1), x, area.height - 9)
    }
    ctx.globalAlpha = 1
    ctx.textAlign = 'start'
  }

  function drawKagi(ctx: CanvasRenderingContext2D, data: TransformResult) {
    if (data.render?.kind !== 'kagi') return
    for (const segment of data.render.segments) {
      const a = point(segment.fromTime, segment.fromValue)
      const b = point(segment.toTime, segment.toValue)
      if (!a || !b) continue
      ctx.strokeStyle = segment.direction === 'up' ? settings.colors.up : settings.colors.down
      ctx.lineWidth = segment.thick ? 2.6 : 1.1
      ctx.lineCap = 'round'
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.stroke()
    }
  }

  function drawColumns(
    ctx: CanvasRenderingContext2D,
    data: TransformResult,
    bars: ReturnType<Chart['getDataList']>,
  ) {
    if (data.render?.kind !== 'pointFigure') return
    const { columns, boxSize } = data.render
    const spacing = chart.getBarSpace().bar
    const visible = chart.getVisibleRange()
    const first = Math.max(0, visible.from - 2)
    const last = Math.min(columns.length, visible.to + 2)
    // Pixel height of one box, measured from the actual price scale.
    const a = point(bars[first]?.timestamp ?? bars[0]?.timestamp ?? 0, 0)
    const b = point(bars[first]?.timestamp ?? bars[0]?.timestamp ?? 0, boxSize)
    const unit = a && b ? Math.abs(a.y - b.y) : 0
    if (!(unit > 2)) return
    const glyph = Math.max(2, Math.min(spacing * 0.66, unit * 0.72, 12))
    ctx.lineWidth = Math.max(1, Math.min(1.6, unit / 8))
    for (let index = first; index < last; index++) {
      const column = columns[index]
      const bar = data.bars[index] ?? bars[index]
      if (!column || !bar) continue
      const x = point(bar.timestamp, column.direction === 'X' ? column.high : column.low)?.x
      if (x === undefined) continue
      ctx.strokeStyle = column.direction === 'X' ? settings.colors.up : settings.colors.down
      for (const level of column.boxes) {
        const center = point(bar.timestamp, level * boxSize)
        if (!center) continue
        const half = glyph / 2
        ctx.beginPath()
        if (column.direction === 'X') {
          ctx.moveTo(center.x - half, center.y - half)
          ctx.lineTo(center.x + half, center.y + half)
          ctx.moveTo(center.x + half, center.y - half)
          ctx.lineTo(center.x - half, center.y + half)
        } else {
          ctx.ellipse(center.x, center.y, half, half * 0.85, 0, 0, Math.PI * 2)
        }
        ctx.stroke()
      }
    }
  }

  function drawStep(
    ctx: CanvasRenderingContext2D,
    bars: ReturnType<Chart['getDataList']>,
    range: { from: number; to: number },
  ) {
    const rows = bars.slice(Math.max(0, range.from), Math.min(bars.length, range.to))
    if (rows.length < 2) return
    ctx.strokeStyle = settings.colors.step
    ctx.lineWidth = settings.stepWidth
    ctx.lineJoin = 'miter'
    ctx.beginPath()
    let started = false
    for (const bar of rows) {
      const p = point(bar.timestamp, bar.close)
      if (!p) continue
      if (!started) {
        ctx.moveTo(p.x, p.y)
        started = true
      } else ctx.lineTo(p.x, p.y)
    }
    ctx.stroke()
  }

  function drawBaseline(
    ctx: CanvasRenderingContext2D,
    bars: ReturnType<Chart['getDataList']>,
    range: { from: number; to: number },
  ) {
    const rows = bars.slice(Math.max(0, range.from), Math.min(bars.length, range.to))
    if (rows.length < 2) return
    const baseline =
      settings.baseline.price && settings.baseline.price > 0
        ? settings.baseline.price
        : rows[0].close
    const baseY = point(rows[0].timestamp, baseline)?.y
    if (baseY === undefined) return
    ctx.globalAlpha = settings.baseline.fillOpacity / 100
    for (let i = 1; i < rows.length; i++) {
      const a = point(rows[i - 1].timestamp, rows[i - 1].close)
      const b = point(rows[i].timestamp, rows[i].close)
      if (!a || !b) continue
      ctx.fillStyle = b.y <= baseY ? settings.baseline.aboveColor : settings.baseline.belowColor
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      ctx.lineTo(b.x, baseY)
      ctx.lineTo(a.x, baseY)
      ctx.closePath()
      ctx.fill()
    }
    ctx.globalAlpha = 1
    ctx.strokeStyle = settings.baseline.lineColor
    ctx.lineWidth = settings.baseline.lineWidth
    ctx.beginPath()
    let started = false
    for (const bar of rows) {
      const p = point(bar.timestamp, bar.close)
      if (!p) continue
      if (!started) {
        ctx.moveTo(p.x, p.y)
        started = true
      } else ctx.lineTo(p.x, p.y)
    }
    ctx.stroke()
    ctx.strokeStyle = settings.baseline.lineColor
    ctx.globalAlpha = 0.55
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(0, baseY)
    ctx.lineTo(frame?.width ?? 0, baseY)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  function drawHighLow(
    ctx: CanvasRenderingContext2D,
    bars: ReturnType<Chart['getDataList']>,
    range: { from: number; to: number },
  ) {
    const rows = bars.slice(Math.max(0, range.from), Math.min(bars.length, range.to))
    const spacing = chart.getBarSpace().bar
    const tick = Math.max(1.5, Math.min(4, spacing * 0.22))
    ctx.strokeStyle = settings.colors.highLow
    ctx.lineWidth = 1.2
    for (const bar of rows) {
      const high = point(bar.timestamp, bar.high)
      const low = point(bar.timestamp, bar.low)
      if (!high || !low) continue
      const x = high.x
      ctx.beginPath()
      ctx.moveTo(x, high.y)
      ctx.lineTo(x, low.y)
      ctx.moveTo(x - tick, high.y)
      ctx.lineTo(x + tick, high.y)
      ctx.moveTo(x - tick, low.y)
      ctx.lineTo(x + tick, low.y)
      ctx.stroke()
    }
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
    void result
    void latest
    void settings
    void appearance
    if (canvas) schedule()
  })
</script>

<canvas
  aria-hidden="true"
  bind:this={canvas}
  data-testid="advanced-chart-canvas"
  style:left={(frame?.x ?? 0) + 'px'}
  style:top={(frame?.y ?? 0) + 'px'}
  style:width={(frame?.width ?? 0) + 'px'}
  style:height={(frame?.height ?? 0) + 'px'}
></canvas>

<style>
  canvas {
    position: absolute;
    z-index: 2;
    pointer-events: none;
  }
</style>
