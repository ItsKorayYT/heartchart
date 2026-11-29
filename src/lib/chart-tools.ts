import {
  registerIndicator,
  registerOverlay,
  type Chart,
  type OverlayCreate,
  type OverlayFigure,
  type DeepPartial,
  type Styles,
  type IndicatorDrawCallback,
} from 'klinecharts'
import { catalogue, shortName, type Appearance, type Study } from './studies'
import { registerDrawings } from './drawings'
import { chartFont } from './chart-font'
import { wilderAtr } from './calculations'
import { technicalStudies, validTechnicalParams, type StudyResult } from './technical-studies'
import { AdvancedStudyRunner, advancedOptions, advancedStudies, trimNativeTrix } from './advanced-studies'
import { sourcePrice, type AdvancedContext, type AdvancedResult, type AdvancedStudy } from './advanced-study-types'
import { alignAnalytics, type AnalyticsMetric, type AnalyticsPoint } from './analytics'
import type { Interval } from './market'
import { customChartTypes, emptyCapabilities, type ChartingSettings } from './charting/types'
const analyticsSeries = { funding: 'HEARTCHART_FUNDING', interest: 'HEARTCHART_OPEN_INTEREST' } as const
type PanelData = { interval: Interval; rows: AnalyticsPoint[]; cutoff?: number }
let registered = false
export function registerTools() {
  if (registered) return
  registered = true
  registerIndicator({
    name: 'ATR',
    calcParams: [14],
    figures: [{ key: 'atr', title: 'ATR ', type: 'line' }],
    calc: (data, ind) => wilderAtr(data, Number(ind.calcParams[0])),
  })
  for (const [name, definition] of Object.entries(advancedStudies)) {
    if (definition.native) continue
    registerIndicator<AdvancedResult, number>({
      name,
      series: definition.overlay ? 'price' : 'normal',
      calcParams: definition.fields.map((field) => field.value),
      figures: definition.figures.map(({ key, label, type }) => ({ key, title: label + ' ', type: type ?? 'line' })),
      calc: () => [],
    })
  }
  for (const study of technicalStudies) {
    registerIndicator<StudyResult, number>({
      name: study.name,
      series: study.overlay ? 'price' : 'normal',
      calcParams: study.params,
      figures: study.figures.map(([key, label]) => ({
        key, title: label + ' ', type: study.name === 'SAR' ? 'circle' : 'line',
      })),
      calc: (bars, indicator) => study.calc(bars,
        validTechnicalParams(study.name, indicator.calcParams) ? indicator.calcParams : study.params),
      draw: study.name === 'ICHIMOKU' ? ({ ctx, chart, indicator, xAxis, yAxis }) => {
        const { from, to } = chart.getVisibleRange()
        for (let index = Math.max(1, from); index < to; index++) {
          const a = indicator.result[index - 1], b = indicator.result[index]
          if (a?.spanA === undefined || a.spanB === undefined || b?.spanA === undefined || b.spanB === undefined) continue
          const x = xAxis.convertToPixel(index - 1), next = xAxis.convertToPixel(index)
          ctx.fillStyle = b.spanA >= b.spanB ? 'rgba(105, 188, 149, .14)' : 'rgba(226, 114, 137, .14)'
          ctx.beginPath()
          ctx.moveTo(x, yAxis.convertToPixel(a.spanA))
          ctx.lineTo(next, yAxis.convertToPixel(b.spanA))
          ctx.lineTo(next, yAxis.convertToPixel(b.spanB))
          ctx.lineTo(x, yAxis.convertToPixel(a.spanB))
          ctx.closePath()
          ctx.fill()
        }
        return false
      } : undefined,
    })
  }
  for (const metric of ['funding', 'interest'] as const) {
    registerIndicator<{ value?: number }, number, PanelData>({
      name: analyticsSeries[metric],
      figures: [{ key: 'value', title: metric === 'funding' ? 'Settled % ' : 'Open interest ', type: 'line' }],
      calc: (bars, indicator) => {
        const data = indicator.extendData
        return data ? alignAnalytics(bars, data.interval, data.rows, metric, data.cutoff) : []
      },
    })
  }
  registerDrawings()
}
export function chartStyles(a: Appearance, charting?: ChartingSettings): DeepPartial<Styles> {
  const type =
    charting && charting.type !== 'candles'
      ? charting.type
      : a.mode === 'candles'
        ? 'candles'
        : a.mode
  const custom = customChartTypes.includes(type)
  const observationOrder = charting ? !emptyCapabilities(charting.type).timeAxis : false
  const hollow = type === 'hollow'
  const barColors = custom
    ? {
        upColor: 'transparent',
        upBorderColor: 'transparent',
        upWickColor: 'transparent',
        downColor: 'transparent',
        downBorderColor: 'transparent',
        downWickColor: 'transparent',
      }
    : hollow
      ? {
          upColor: charting?.colors.hollowUp ?? a.up,
          upBorderColor: charting?.colors.hollowUp ?? a.upBorder,
          upWickColor: charting?.colors.hollowUp ?? a.upWick,
          downColor: charting?.colors.hollowDown ?? a.down,
          downBorderColor: charting?.colors.hollowDown ?? a.downBorder,
          downWickColor: charting?.colors.hollowDown ?? a.downWick,
        }
      : charting && charting.type !== 'candles'
        ? {
            upColor: charting.colors.up,
            upBorderColor: charting.colors.upBorder,
            upWickColor: charting.colors.upWick,
            downColor: charting.colors.down,
            downBorderColor: charting.colors.downBorder,
            downWickColor: charting.colors.downWick,
          }
        : {
            upColor: a.up,
            upBorderColor: a.upBorder,
            upWickColor: a.upWick,
            downColor: a.down,
            downBorderColor: a.downBorder,
            downWickColor: a.downWick,
          }
  const text = {
    color: a.axisColor,
    size: a.fontSize,
    family: chartFont,
    weight: 400,
    marginStart: 8,
    marginEnd: 7,
  }
  const axis = {
    axisLine: { show: false },
    tickLine: { show: false },
    tickText: text,
  }
  return {
    grid: {
      show: a.grid,
      horizontal: {
        show: a.horizontalGrid,
        color: a.gridColor,
        style: 'solid',
        size: 1,
      },
      vertical: {
        show: a.verticalGrid,
        color: a.gridColor,
        style: 'solid',
        size: 1,
      },
    },
    candle: {
      type: custom
        ? 'candle_solid'
        : hollow
          ? 'candle_up_stroke'
          : type === 'ohlc'
            ? 'ohlc'
            : type === 'line' || type === 'area'
              ? 'area'
              : 'candle_solid',
      bar: barColors,
      area: {
        lineColor: type === 'baseline' ? charting?.baseline.lineColor ?? '#ada0ff' : '#ada0ff',
        lineSize: type === 'baseline' ? charting?.baseline.lineWidth ?? 1.5 : 2,
        backgroundColor:
          type === 'area' || a.mode === 'area' ? 'rgba(166,149,255,.14)' : 'transparent',
        point: { show: false },
      },
      priceMark: {
        high: { show: false },
        low: { show: false },
        last: {
          show: !custom,
          upColor: a.up,
          downColor: a.down,
          noChangeColor: a.up,
          text: {
            show: !custom && a.priceLabel,
            color: a.labelColor,
            size: a.fontSize,
            family: text.family,
            paddingLeft: 5,
            paddingRight: 5,
            borderRadius: 2,
          },
          line: { show: !custom && a.priceLine, style: 'dashed', dashedValue: [4, 4] },
        },
      },
      tooltip: { showRule: 'none' },
    },
    indicator: {
      tooltip: {
        showRule: a.indicatorLabels ? 'always' : 'none',
        offsetTop: 7,
        offsetLeft: 14,
        title: { color: a.axisColor, size: a.fontSize, family: text.family },
        legend: { color: a.axisColor, size: a.fontSize, family: text.family },
      },
      lastValueMark: { show: false },
    },
    xAxis: {
      ...axis,
      show: a.timeAxis,
      size: a.timeAxis ? 29 : 0,
      tickText: { ...text, show: a.timeAxis && !observationOrder },
    },
    yAxis: { ...axis, size: 72 },
    separator: { color: a.gridColor, size: 1 },
    crosshair: {
      show: a.crosshair,
      horizontal: {
        line: { color: a.crossColor, style: a.crossStyle, dashedValue: [3, 3] },
        text: {
          backgroundColor: a.theme === 'light' ? '#e5e0ed' : '#423d50',
          color: a.theme === 'light' ? '#292332' : '#f6f3fc',
          family: text.family,
          size: a.fontSize,
        },
      },
      vertical: {
        line: { color: a.crossColor, style: a.crossStyle, dashedValue: [3, 3] },
        text: {
          show: !observationOrder,
          backgroundColor: a.theme === 'light' ? '#e5e0ed' : '#423d50',
          color: a.theme === 'light' ? '#292332' : '#f6f3fc',
          family: text.family,
          size: a.fontSize,
        },
      },
    },
    overlay: {
      line: { color: '#ac9dff', size: 1.5 },
      point: { color: '#b7aaff', borderColor: '#29233c' },
      text: {
        style: 'stroke_fill',
        color: a.theme === 'light' ? '#292332' : '#f6f3fc',
        backgroundColor: a.background,
        borderColor: a.axisColor,
        borderSize: 1,
        borderRadius: 2,
        size: a.fontSize,
        family: text.family,
        weight: text.weight,
        paddingLeft: 5,
        paddingRight: 5,
        paddingTop: 3,
        paddingBottom: 3,
      },
    },
  }
}
const nativeCalc = new Map<
  string,
  ReturnType<Chart['getIndicators']>[number]['calc']
>()
type IndicatorCalc = ReturnType<Chart['getIndicators']>[number]['calc']
type StudyRuntime = { runner: AdvancedStudyRunner; flow: Map<string, IndicatorCalc> }
const runtimes = new WeakMap<Chart, StudyRuntime>()

function advancedDraw(definition: AdvancedStudy, study: Study, showLabels: boolean): IndicatorDrawCallback<AdvancedResult, unknown, unknown> {
  return ({ ctx, chart, indicator, xAxis, yAxis, bounding }) => {
    const { from, to } = chart.getVisibleRange()
    ctx.save()
    const fill = /^#[0-9a-f]{6}$/i.test(study.fillColor ?? '') ? study.fillColor! : study.color
    const opacity = Number.isFinite(study.fillOpacity) ? Math.min(100, Math.max(0, study.fillOpacity!)) : 14
    ctx.fillStyle = fill
    ctx.globalAlpha = opacity / 100
    for (const [hi, lo] of definition.fill ?? []) {
      for (let i = Math.max(1, from); i < to; i++) {
        const prior = indicator.result[i - 1], current = indicator.result[i]
        const a = prior?.[hi], b = prior?.[lo], c = current?.[hi], d = current?.[lo]
        if (typeof a !== 'number' || typeof b !== 'number' || typeof c !== 'number' || typeof d !== 'number') continue
        const x = xAxis.convertToPixel(i - 1), next = xAxis.convertToPixel(i)
        ctx.beginPath()
        ctx.moveTo(x, yAxis.convertToPixel(a))
        ctx.lineTo(next, yAxis.convertToPixel(c))
        ctx.lineTo(next, yAxis.convertToPixel(d))
        ctx.lineTo(x, yAxis.convertToPixel(b))
        ctx.closePath()
        ctx.fill()
      }
    }
    ctx.globalAlpha = 1
    ctx.strokeStyle = study.color
    ctx.setLineDash([4, 4])
    ctx.lineWidth = 0.8
    for (const level of study.thresholds ?? []) {
      if (!Number.isFinite(level)) continue
      const y = yAxis.convertToPixel(level)
      if (!Number.isFinite(y) || y < 0 || y > bounding.height) continue
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(bounding.width, y)
      ctx.stroke()
    }
    if (showLabels && study.labels !== false) {
      ctx.fillStyle = study.color
      ctx.font = '600 11px ' + chartFont
      ctx.textAlign = 'center'
      const lastLabel = { up: -Infinity, down: -Infinity }
      for (let i = Math.max(0, from); i < to; i++) {
        for (const mark of indicator.result[i]?.marks ?? []) {
          const x = xAxis.convertToPixel(i), y = yAxis.convertToPixel(mark.value)
          const direction = mark.down ? 1 : -1
          ctx.beginPath()
          ctx.moveTo(x, y)
          ctx.lineTo(x - 3, y + direction * 5)
          ctx.lineTo(x + 3, y + direction * 5)
          ctx.closePath()
          ctx.fill()
          const side = mark.down ? 'down' : 'up'
          const spacing = ctx.measureText(mark.text).width + 14
          if (x - lastLabel[side] >= spacing) {
            ctx.fillText(mark.text, x, y + (mark.down ? 16 : -8))
            lastLabel[side] = x
          }
        }
      }
    }
    ctx.restore()
    return false
  }
}

export function refreshFlowStudies(chart: Chart) {
  const flow = runtimes.get(chart)?.flow
  if (!flow?.size) return
  for (const item of chart.getIndicators()) {
    const calculate = flow.get(item.id)
    if (calculate) chart.overrideIndicator({ id: item.id, name: item.name, calc: (rows, indicator) => calculate(rows, indicator) })
  }
}

export function syncStudies(
  chart: Chart,
  desired: Study[],
  heights: Record<string, number>,
  labels: boolean,
  panelHeight: number,
  context: () => AdvancedContext & { flowRevision: number },
) {
  let runtime = runtimes.get(chart)
  if (!runtime) {
    runtime = { runner: new AdvancedStudyRunner(), flow: new Map() }
    runtimes.set(chart, runtime)
  }
  const runner = runtime.runner
  runner.retain(new Set(desired.map((study) => study.name)))
  runtime.flow.clear()
  const current = chart.getIndicators()
  for (const item of current)
    if (!item.id.startsWith('analytics:') && !item.id.startsWith('hcs:') && !desired.some((s) => s.id === item.id))
      chart.removeIndicator({ id: item.id })
  for (const s of desired) {
    const def = catalogue.find((d) => d.name === s.name)
    if (!def) continue
    const advanced = advancedStudies[s.name]
    let existing = current.find((i) => i.id === s.id)
    const paneId =
      (advanced?.pattern && !advanced.figures.length) || s.pane === 'price' || (!s.pane && def.overlay) ? 'candle_pane' : s.id
    if (existing && existing.paneId !== paneId) {
      chart.removeIndicator({ id: s.id })
      existing = undefined
    }

    const bars = [
      {
        upColor: s.color + 'a6',
        downColor: '#c46272a6',
        noChangeColor: '#88828e',
      },
    ]
    const options = advancedOptions({ ...s.advanced, source: s.advanced?.source ?? s.source })
    const makeCalculation = (native?: IndicatorCalc): IndicatorCalc => (rows, indicator) => {
      const { flowRevision, ...inputs } = context()
      return runner.calculate(s.name, rows, s.params, { ...inputs, ...options }, flowRevision,
        native ? (segment, params, settings) => {
          const source = settings.source ?? 'close'
          const mapped = segment.map((bar) => ({ ...bar, close: sourcePrice(bar, source) }))
          const result = native(mapped, { ...indicator, calcParams: params })
          return Array.isArray(result) ? trimNativeTrix(result as AdvancedResult[], params[0], params[1]) : []
        } : undefined)
    }
    const calc = advanced && !advanced.native ? makeCalculation() : undefined
    if (calc && advanced?.flow) runtime.flow.set(s.id, calc)
    const palette = [s.color, '#8daacc', '#b77d9d', '#82b4a2', '#d9b37e', '#aca1d3']
    const config = {
      id: s.id,
      name: s.name,
      shortName: shortName(s.name),
      calcParams: s.params,
      visible: s.visible !== false,
      ...(calc ? { calc } : {}),
      ...(advanced ? { draw: advancedDraw(advanced, s, labels) as NonNullable<ReturnType<Chart['getIndicators']>[number]['draw']> } : {}),
      styles: {
        lines: Array.from({ length: advanced?.figures.length || 5 }, (_, i) => ({
          color: s.colors?.[i] || palette[i % palette.length], size: s.width ?? (i ? 1 : 1.2), style: s.stroke ?? 'solid',
        })),
        circles: [{ upColor: s.color, downColor: s.color, noChangeColor: s.color },
          { upColor: '#938d9f', downColor: '#938d9f', noChangeColor: '#938d9f' }],
        bars,
        tooltip: {
          showRule:
            !labels || s.labels === false || paneId === 'candle_pane'
              ? ('none' as const)
              : ('always' as const),
        },
      },
    }
    const display =
      paneId === 'candle_pane'
        ? {
            ...config,
            createTooltipDataSource: () => ({
              name: '',
              calcParamsText: '',
              features: [],
              legends: [],
            }),
          }
        : config
    if (existing) chart.overrideIndicator(display)
    else {
      chart.createIndicator({ ...display, paneId }, true)
    }
    if (advanced?.native) {
      const instance = chart.getIndicators({ id: s.id })[0]
      if (instance) {
        if (!nativeCalc.has(s.name)) nativeCalc.set(s.name, instance.calc)
        chart.overrideIndicator({ id: s.id, name: s.name, calc: makeCalculation(nativeCalc.get(s.name)) })
      }
    }
    if (paneId !== 'candle_pane') {
      const saved = heights[s.id]
      chart.setPaneOptions({
        id: s.id,
        height: Math.min(window.innerHeight / 2, saved ?? panelHeight),
        minHeight: 45,
      })
    }
    if (['MA', 'EMA', 'RSI', 'BOLL', 'MACD'].includes(s.name)) {
      const current = chart.getIndicators({ id: s.id })[0]
      if (!current) continue
      if (!nativeCalc.has(s.name)) nativeCalc.set(s.name, current.calc)
      const original = nativeCalc.get(s.name)!,
        source = s.source ?? 'close'
      chart.overrideIndicator({
        id: s.id,
        name: s.name,
        calc:
          source === 'close'
            ? original
            : (bars, indicator) =>
                original(
                  bars.map((b) => ({ ...b, close: sourcePrice(b, source) })),
                  indicator,
                ),
      })
    }
  }
}

export function syncAnalyticsPanel(chart: Chart, metric: AnalyticsMetric, data: PanelData,
  base: string, height: number, saved?: number) {
  const id = 'analytics:' + metric
  const existing = chart.getIndicators({ id })[0]
  if (!data.rows.length) {
    if (existing) chart.removeIndicator({ id })
    return
  }
  const indicator = {
    id, name: analyticsSeries[metric],
    shortName: metric === 'funding' ? 'Historical funding (%)' : 'Historical open interest (' + base + ')',
    precision: metric === 'funding' ? 5 : 2,
    extendData: data,
    styles: { lines: [{ color: metric === 'funding' ? '#ad9de9' : '#6bbfa3', size: 1.35 }] },
  }
  if (existing) chart.overrideIndicator(indicator)
  else {
    chart.createIndicator({ ...indicator, paneId: id }, true)
    chart.setPaneOptions({ id, height: Math.min(window.innerHeight / 2, saved ?? height), minHeight: 45 })
  }
}
