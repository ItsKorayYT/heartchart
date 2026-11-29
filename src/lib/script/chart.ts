import {
  registerIndicator,
  type Chart,
  type IndicatorCreate,
  type IndicatorDrawCallback,
} from 'klinecharts'
import { chartId, type ScriptInstance } from './library'
import { chartFont } from '../chart-font'
import type { ScriptDrawing } from './drawing'
import type { ScriptBar, ScriptPlot, ScriptResult } from './runtime'

const name = 'HeartchartScript'
type Values = Record<string, number>
let registered = false

function drawPlots(
  plots: ScriptPlot[],
  override?: string,
  drawings: ScriptDrawing[] = [],
  baseTime?: number,
): IndicatorDrawCallback<Values, unknown, unknown> {
  return ({ ctx, chart, indicator, bounding, xAxis, yAxis }) => {
    const { from, to } = chart.getVisibleRange()
    const first = Math.max(0, from - 1)
    const end = Math.min(indicator.result.length, to + 1)
    const x = (i: number) => xAxis.convertToPixel(i)
    const y = (value: number) => yAxis.convertToPixel(value)
    const pixel = Math.max(1, Math.abs(x(1) - x(0)) * 0.65)
    const baseline = Math.max(0, Math.min(bounding.height, y(0)))
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, bounding.width, bounding.height)
    ctx.clip()
    const base = drawings.length ? chart.getDataList().findIndex((bar) => bar.timestamp === baseTime) : 0
    const pointX = (index: number) => x(base + index)
    for (const item of drawings.filter((item) => item.kind === 'background'))
      if (base >= 0) drawObject(ctx, item, pointX, y, bounding.width, bounding.height, pixel)
    for (const plot of plots) {
      const key = 'p' + plot.id,
        lower = key + 'lower'
      const color = override ?? plot.color
      ctx.globalAlpha = plot.opacity / 100
      ctx.fillStyle = ctx.strokeStyle = color
      ctx.lineWidth = plot.width
      ctx.setLineDash(plot.style === 'dashed' ? [6, 4] : plot.style === 'dotted' ? [2, 3] : [])
      ctx.lineJoin = 'round'
      if (plot.kind === 'histogram' || plot.kind === 'shape') {
        for (let i = first; i < end; i++) {
          const value = indicator.result[i]?.[key]
          if (value === undefined) continue
          const px = x(i),
            py = y(value)
          if (plot.kind === 'histogram') {
            ctx.fillRect(
              px - pixel / 2,
              Math.min(py, baseline),
              pixel,
              Math.max(1, Math.abs(py - baseline)),
            )
          } else if (plot.shape === 'circle') {
            ctx.beginPath()
            ctx.arc(px, py, 3, 0, Math.PI * 2)
            ctx.fill()
          } else if (plot.shape === 'label') {
            ctx.font = '11px ' + chartFont
            ctx.textAlign = 'center'
            ctx.fillText(plot.text || plot.title, px, py - 5)
          } else {
            const direction = plot.shape === 'triangle_down' ? -1 : 1
            const tip = py + direction * 3
            ctx.beginPath()
            ctx.moveTo(px, tip)
            ctx.lineTo(px - 4, tip + direction * 7)
            ctx.lineTo(px + 4, tip + direction * 7)
            ctx.closePath()
            ctx.fill()
          }
        }
        continue
      }
      let run = first
      while (run < end) {
        const available = (i: number) =>
          indicator.result[i]?.[key] !== undefined &&
          (plot.kind !== 'fill' || indicator.result[i]?.[lower] !== undefined)
        if (!available(run)) {
          run++
          continue
        }
        let last = run + 1
        while (last < end && available(last)) last++
        ctx.beginPath()
        ctx.moveTo(x(run), y(indicator.result[run][key]))
        for (let i = run + 1; i < last; i++) ctx.lineTo(x(i), y(indicator.result[i][key]))
        if (plot.kind === 'fill') {
          for (let i = last - 1; i >= run; i--) ctx.lineTo(x(i), y(indicator.result[i][lower]))
          ctx.closePath()
          ctx.fill()
        } else {
          ctx.stroke()
          if (plot.kind === 'area') {
            ctx.lineTo(x(last - 1), bounding.height)
            ctx.lineTo(x(run), bounding.height)
            ctx.closePath()
            ctx.globalAlpha *= 0.2
            ctx.fill()
            ctx.globalAlpha = plot.opacity / 100
          }
        }
        run = last
      }
    }
    if (base >= 0)
      for (const item of drawings)
        if (item.kind !== 'background')
          drawObject(ctx, item, pointX, y, bounding.width, bounding.height, pixel)
    ctx.restore()
    return true
  }
}

function drawObject(
  ctx: CanvasRenderingContext2D,
  item: ScriptDrawing,
  x: (v: number) => number,
  y: (v: number) => number,
  width: number,
  height: number,
  pixel: number,
) {
  if (!item.visible) return
  ctx.globalAlpha = item.opacity / 100
  ctx.fillStyle = ctx.strokeStyle = item.color
  ctx.lineWidth = item.width ?? 1
  ctx.setLineDash([])
  const [a, b, c, d] = item.coordinates
  if (item.kind === 'background') {
    const left = Math.min(x(a), x(b))
    ctx.fillRect(left - pixel / 2, 0, Math.abs(x(a) - x(b)) + pixel, height)
  } else if (item.kind === 'level') {
    ctx.beginPath()
    ctx.moveTo(0, y(a))
    ctx.lineTo(width, y(a))
    ctx.stroke()
  } else if (item.kind === 'box') {
    ctx.fillRect(
      Math.min(x(a), x(c)),
      Math.min(y(b), y(d)),
      Math.abs(x(a) - x(c)),
      Math.abs(y(b) - y(d)),
    )
  } else if (item.kind === 'line') {
    const x1 = x(a),
      x2 = x(c),
      y1 = y(b),
      y2 = y(d)
    const slope = x2 === x1 ? 0 : (y2 - y1) / (x2 - x1)
    const left = item.extend === 'both' && x1 !== x2 ? 0 : Math.min(x1, x2)
    const right = item.extend && item.extend !== 'none' && x1 !== x2 ? width : Math.max(x1, x2)
    ctx.beginPath()
    ctx.moveTo(left, x1 === x2 ? y1 : y1 + (left - x1) * slope)
    ctx.lineTo(right, x1 === x2 ? y2 : y1 + (right - x1) * slope)
    ctx.stroke()
  } else if (item.kind === 'marker') {
    ctx.beginPath()
    ctx.arc(x(a), y(b), 4, 0, Math.PI * 2)
    ctx.fill()
  } else {
    ctx.font = '11px ' + chartFont
    if (item.kind === 'cell') {
      const cellWidth = Math.min(96, width / 4),
        px = width - (b + 1) * cellWidth - 8,
        py = 24 + a * 19
      ctx.fillStyle = '#14141e'
      ctx.fillRect(px, py, cellWidth - 1, 18)
      ctx.fillStyle = item.color
      ctx.textAlign = 'left'
      ctx.fillText(item.text ?? '', px + 5, py + 13, cellWidth - 10)
    } else {
      ctx.textAlign = 'center'
      ctx.fillText(item.text ?? '', x(a), y(b) - 4, 250)
    }
  }
}

export function removeScriptIndicators(chart: Chart, retain: ReadonlySet<string> = new Set()) {
  for (const indicator of chart.getIndicators({ name }))
    if (!retain.has(indicator.id)) chart.removeIndicator({ id: indicator.id })
}

export function displayScript(
  chart: Chart,
  instance: ScriptInstance,
  title: string,
  overlay: boolean,
  bars: ScriptBar[],
  result: ScriptResult,
  height: number,
) {
  const id = chartId(instance.id)
  const existing = chart.getIndicators({ id })[0]
  if ((!result.plots.length && !result.drawings?.length) || !instance.visible) {
    if (existing) chart.removeIndicator({ id })
    return
  }
  if (!registered) {
    registerIndicator({ name, calc: () => [] })
    registered = true
  }
  const paneId = (instance.pane ? instance.pane === 'price' : overlay) ? 'candle_pane' : id
  if (existing && existing.paneId !== paneId) chart.removeIndicator({ id })
  const timestamps = new Map(bars.map((bar, i) => [bar.timestamp, i]))
  const figures = result.plots.flatMap((plot) => [
    {
      key: 'p' + plot.id,
      title: plot.title ? plot.title + ' ' : '',
      type: 'line',
      ...(plot.kind === 'histogram' ? { baseValue: 0 } : {}),
      styles: () => ({ color: instance.plotColor ?? plot.color }),
    },
    ...(plot.lower ? [{ key: 'p' + plot.id + 'lower', type: 'line' }] : []),
  ])
  const rows = bars.map((_, index) => {
    const values: Values = {}
    for (const plot of result.plots) {
      if (Number.isFinite(plot.values[index])) values['p' + plot.id] = plot.values[index]
      if (plot.lower && Number.isFinite(plot.lower[index]))
        values['p' + plot.id + 'lower'] = plot.lower[index]
    }
    return values
  })
  const levels = (result.drawings ?? []).flatMap((item) => {
    if (!item.visible) return []
    if (item.kind === 'level') return [item.coordinates[0]]
    if (item.kind === 'line' || item.kind === 'box') return [item.coordinates[1], item.coordinates[3]]
    return item.kind === 'label' || item.kind === 'marker' ? [item.coordinates[1]] : []
  })
  const display: IndicatorCreate = {
    name,
    id,
    paneId,
    shortName: title,
    ...(paneId !== 'candle_pane' && result.plots.some((plot) => plot.kind === 'histogram')
      ? { minValue: 0, maxValue: 0 }
      : {}),
    ...(paneId !== 'candle_pane' && levels.length
      ? { minValue: Math.min(...levels), maxValue: Math.max(...levels) }
      : {}),
    figures,
    calc: (list) => list.map(({ timestamp }) => rows[timestamps.get(timestamp) ?? -1] ?? {}),
    draw: drawPlots(
      result.plots,
      instance.plotColor,
      result.drawings,
      bars[0]?.timestamp,
    ) as NonNullable<IndicatorCreate['draw']>,
    shouldUpdate: () => ({ calc: true, draw: true }),
    ...(paneId === 'candle_pane'
      ? {
          createTooltipDataSource: () => ({ name: '', calcParamsText: '', features: [], legends: [] }),
        }
      : {}),
  }
  if (existing?.paneId === paneId) chart.overrideIndicator(display)
  else {
    chart.createIndicator(display, true)
    if (paneId === id) chart.setPaneOptions({ id, height, minHeight: 45 })
  }
}
