import {
  registerIndicator,
  registerOverlay,
  type Chart,
  type OverlayCreate,
  type OverlayFigure,
  type DeepPartial,
  type Styles,
} from 'klinecharts'
import { catalogue, shortName, type Appearance, type Study } from './studies'
import { registerDrawings } from './drawings'
import { wilderAtr, sessionVwap } from './calculations'
import { technicalStudies, validTechnicalParams, type StudyResult } from './technical-studies'
import { alignAnalytics, type AnalyticsMetric, type AnalyticsPoint } from './analytics'
import type { Interval } from './market'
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
  registerIndicator({
    name: 'VWAP',
    series: 'price',
    figures: [{ key: 'vwap', title: 'VWAP ', type: 'line' }],
    calc: sessionVwap,
  })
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
export function chartStyles(a: Appearance): DeepPartial<Styles> {
  const text = {
    color: a.axisColor,
    size: a.fontSize,
    family: 'IBM Plex Mono, monospace',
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
      type: a.mode === 'candles' ? 'candle_solid' : 'area',
      bar: {
        upColor: a.up,
        upBorderColor: a.upBorder,
        upWickColor: a.upWick,
        downColor: a.down,
        downBorderColor: a.downBorder,
        downWickColor: a.downWick,
      },
      area: {
        lineColor: '#ada0ff',
        lineSize: 2,
        backgroundColor:
          a.mode === 'area' ? 'rgba(166,149,255,.14)' : 'transparent',
        point: { show: false },
      },
      priceMark: {
        high: { show: false },
        low: { show: false },
        last: {
          upColor: a.up,
          downColor: a.down,
          noChangeColor: a.up,
          text: {
            show: a.priceLabel,
            color: a.labelColor,
            size: a.fontSize,
            family: text.family,
            paddingLeft: 5,
            paddingRight: 5,
            borderRadius: 2,
          },
          line: { show: a.priceLine, style: 'dashed', dashedValue: [4, 4] },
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
    xAxis: { ...axis, show: a.timeAxis, size: a.timeAxis ? 29 : 0 },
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
    },
  }
}
const nativeCalc = new Map<
  string,
  ReturnType<Chart['getIndicators']>[number]['calc']
>()
export function syncStudies(
  chart: Chart,
  desired: Study[],
  heights: Record<string, number>,
  labels: boolean,
  panelHeight: number,
) {
  const current = chart.getIndicators()
  for (const item of current)
    if (!item.id.startsWith('analytics:') && !desired.some((s) => s.id === item.id))
      chart.removeIndicator({ id: item.id })
  for (const s of desired) {
    const def = catalogue.find((d) => d.name === s.name)
    if (!def) continue
    let existing = current.find((i) => i.id === s.id)
    const paneId =
      s.pane === 'price' || (!s.pane && def.overlay) ? 'candle_pane' : s.id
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
    const config = {
      id: s.id,
      name: s.name,
      shortName: shortName(s.name),
      calcParams: s.params,
      visible: s.visible !== false,
      styles: {
        lines: [
          { color: s.color, size: s.width ?? 1.2, style: s.stroke ?? 'solid' },
          { color: '#8daacc', size: 1 },
          { color: '#b77d9d', size: 1 },
          { color: '#82b4a2', size: 1 },
          { color: '#d9b37e', size: 1 },
        ],
        circles: [{ upColor: s.color, downColor: s.color, noChangeColor: s.color }],
        bars,
        tooltip: {
          showRule:
            !labels || paneId === 'candle_pane'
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
                  bars.map((b) => ({ ...b, close: b[source] })),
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
