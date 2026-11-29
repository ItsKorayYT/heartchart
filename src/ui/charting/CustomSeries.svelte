<script lang="ts">
  import type { Chart, Coordinate } from 'klinecharts'
  import type { ChartingSettings, KagiRenderData, PointFigureRenderData, TransformResult } from '../../lib/charting/types'
  import { emptyCapabilities } from '../../lib/charting/types'
  import type { Appearance } from '../../lib/studies'
  import { chartFont } from '../../lib/chart-font'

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
  let frame = 0

  function schedule() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      draw()
    })
  }

  function scaleY(value: number) {
    return (chart.convertToPixel({ value }) as { y?: number }).y ?? NaN
  }

  function draw() {
    const element = canvas
    const area = chart.getSize()
    const plot = chart.getSize('candle_pane', 'main')
    if (!area?.width || !area.height || !plot?.width || !plot.height || !element) return
    const dpr = window.devicePixelRatio || 1
    const width = Math.round(area.width * dpr)
    const height = Math.round(area.height * dpr)
    if (element.width !== width) element.width = width
    if (element.height !== height) element.height = height
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, area.width, area.height)
    const bars = chart.getDataList()
    const range = chart.getVisibleRange()
    const from = Math.max(0, range.from)
    const to = Math.min(bars.length, range.to)
    if (to <= from) return

    const first = Math.max(0, from - 1)
    const end = Math.min(bars.length, to + 1)
    const points = chart.convertToPixel(
      bars.slice(first, end).map(({ close }, index) => ({ dataIndex: first + index, value: close })),
    ) as Coordinate[]
    ctx.save()
    ctx.translate(plot.left, chart.getSize('candle_pane')?.top ?? 0)
    ctx.beginPath()
    ctx.rect(0, 0, plot.width, plot.height)
    ctx.clip()
    const type = settings.type
    if (type === 'kagi' && result?.render?.kind === 'kagi') drawKagi(ctx, result.render, points, first)
    else if (type === 'pointFigure' && result?.render?.kind === 'pointFigure')
      drawColumns(ctx, result.render, points, first, plot.height)
    else if (type === 'stepLine') drawStep(ctx, points)
    else if (type === 'baseline') drawBaseline(ctx, points, bars[from].close, plot.width, plot.height)
    else if (type === 'highLow') drawHighLow(ctx, points, bars, first)
    ctx.restore()
    if (appearance.timeAxis && !emptyCapabilities(type).timeAxis)
      drawObservationAxis(ctx, points, first, from, to, plot.left, plot.width)
  }

  function drawObservationAxis(
    ctx: CanvasRenderingContext2D,
    points: Coordinate[],
    first: number,
    from: number,
    to: number,
    left: number,
    width: number,
  ) {
    const axis = chart.getSize('x_axis_pane')
    if (!axis?.height) return
    const step = Math.max(1, Math.ceil(62 / chart.getBarSpace().bar))
    ctx.save()
    ctx.beginPath()
    ctx.rect(left, axis.top, width, axis.height)
    ctx.clip()
    ctx.fillStyle = appearance.axisColor
    ctx.font = appearance.fontSize + 'px ' + chartFont
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (let index = Math.ceil(from / step) * step; index < to; index += step) {
      ctx.fillText('#' + (index + 1), left + points[index - first].x, axis.top + axis.height / 2)
    }
    ctx.restore()
  }

  function drawKagi(
    ctx: CanvasRenderingContext2D,
    data: KagiRenderData,
    points: Coordinate[],
    first: number,
  ) {
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    for (const direction of ['up', 'down'] as const) {
      ctx.strokeStyle = settings.colors[direction]
      ctx.lineWidth = direction === 'up' ? 2.6 : 1.1
      ctx.beginPath()
      for (let offset = 1; offset < points.length; offset++) {
        const segment = data.segments[first + offset - 1]
        if (segment?.direction !== direction) continue
        const a = points[offset - 1]
        const b = points[offset]
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(b.x, a.y)
        ctx.lineTo(b.x, b.y)
      }
      ctx.stroke()
    }
  }

  function drawColumns(
    ctx: CanvasRenderingContext2D,
    { columns, boxSize }: PointFigureRenderData,
    points: Coordinate[],
    first: number,
    height: number,
  ) {
    const spacing = chart.getBarSpace().bar
    const [upper, lower] = chart.convertFromPixel([{ y: -12 }, { y: height + 12 }]) as { value: number }[]
    const minLevel = Math.ceil(Math.min(upper.value, lower.value) / boxSize)
    const maxLevel = Math.floor(Math.max(upper.value, lower.value) / boxSize)
    ctx.lineWidth = 1.2
    for (const direction of ['X', 'O'] as const) {
      ctx.strokeStyle = direction === 'X' ? settings.colors.up : settings.colors.down
      ctx.beginPath()
      for (const [offset, { x }] of points.entries()) {
        const column = columns[first + offset]
        if (column?.direction !== direction) continue
        const low = scaleY(column.low)
        const high = scaleY(column.high)
        const unit = column.boxes.length > 1
          ? Math.abs(high - low) / (column.boxes.length - 1)
          : Math.abs(scaleY(column.high + boxSize) - high)
        if (!Number.isFinite(unit)) continue
        if (unit <= 2 || spacing <= 2) {
          ctx.moveTo(x, low)
          ctx.lineTo(x, low === high ? high + 1 : high)
          continue
        }
        const half = Math.max(1, Math.min(spacing * 0.33, unit * 0.36, 6))
        const base = column.boxes[0]
        const start = Math.max(0, minLevel - base)
        const end = Math.min(column.boxes.length, maxLevel - base + 1)
        const levels = column.boxes.slice(start, Math.max(start, end))
        const centers = chart.convertToPixel(levels.map((level) => ({ value: level * boxSize }))) as { y: number }[]
        for (const { y } of centers) {
          if (direction === 'X') {
            ctx.moveTo(x - half, y - half)
            ctx.lineTo(x + half, y + half)
            ctx.moveTo(x + half, y - half)
            ctx.lineTo(x - half, y + half)
          } else {
            ctx.moveTo(x + half, y)
            ctx.ellipse(x, y, half, half * 0.85, 0, 0, Math.PI * 2)
          }
        }
      }
      ctx.stroke()
    }
  }

  function drawStep(ctx: CanvasRenderingContext2D, points: Coordinate[]) {
    ctx.strokeStyle = settings.colors.step
    ctx.lineWidth = settings.stepWidth
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (let index = 1; index < points.length; index++) {
      const { x, y } = points[index]
      ctx.lineTo(x, points[index - 1].y)
      ctx.lineTo(x, y)
    }
    ctx.stroke()
  }

  function drawBaseline(
    ctx: CanvasRenderingContext2D,
    points: Coordinate[],
    visibleClose: number,
    width: number,
    height: number,
  ) {
    const { price, aboveColor, belowColor, fillOpacity, lineColor, lineWidth } = settings.baseline
    const baseY = scaleY(price ?? visibleClose)
    if (!Number.isFinite(baseY)) return

    const path = new Path2D()
    path.moveTo(points[0].x, points[0].y)
    for (const { x, y } of points.slice(1)) path.lineTo(x, y)
    const area = new Path2D(path)
    area.lineTo(points.at(-1)!.x, baseY)
    area.lineTo(points[0].x, baseY)
    area.closePath()
    const boundary = Math.max(0, Math.min(height, baseY))
    for (const top of [true, false]) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, top ? 0 : boundary, width, top ? boundary : height - boundary)
      ctx.clip()
      ctx.fillStyle = top !== appearance.inverted ? aboveColor : belowColor
      ctx.globalAlpha = fillOpacity / 100
      ctx.fill(area)
      ctx.restore()
    }

    ctx.strokeStyle = lineColor
    ctx.lineWidth = lineWidth
    ctx.stroke(path)
    ctx.globalAlpha = 0.55
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(0, baseY)
    ctx.lineTo(width, baseY)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  function drawHighLow(
    ctx: CanvasRenderingContext2D,
    points: Coordinate[],
    bars: ReturnType<Chart['getDataList']>,
    first: number,
  ) {
    const spacing = chart.getBarSpace().bar
    const tick = Math.max(1.5, Math.min(4, spacing * 0.22))
    const prices = bars.slice(first, first + points.length)
      .flatMap(({ high, low }) => [{ value: high }, { value: low }])
    const ys = chart.convertToPixel(prices) as { y: number }[]
    ctx.strokeStyle = settings.colors.highLow
    ctx.lineWidth = 1.2
    ctx.beginPath()
    for (const [index, { x }] of points.entries()) {
      const high = ys[index * 2].y
      const low = ys[index * 2 + 1].y
      ctx.moveTo(x, high)
      ctx.lineTo(x, low)
      ctx.moveTo(x - tick, high)
      ctx.lineTo(x + tick, high)
      ctx.moveTo(x - tick, low)
      ctx.lineTo(x + tick, low)
    }
    ctx.stroke()
  }

  $effect(() => {
    const resize = new ResizeObserver(schedule)
    resize.observe(host)
    const plot = chart.getDom('candle_pane', 'main')
    if (plot) resize.observe(plot)
    const axisDrag = (event: PointerEvent) => {
      if (event.buttons === 1) schedule()
    }
    // The price axis can change without an x-axis scroll or zoom action.
    host.addEventListener('pointermove', axisDrag, { passive: true })
    host.addEventListener('dblclick', schedule)
    const actions = ['onVisibleRangeChange', 'onZoom', 'onScroll', 'onPaneDrag'] as const
    for (const action of actions) chart.subscribeAction(action, schedule)
    return () => {
      cancelAnimationFrame(frame)
      frame = 0
      resize.disconnect()
      host.removeEventListener('pointermove', axisDrag)
      host.removeEventListener('dblclick', schedule)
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
></canvas>

<style>
  canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    z-index: 2;
    pointer-events: none;
  }
</style>
