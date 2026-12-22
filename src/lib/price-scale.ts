import type { AxisRange, Chart, YAxis } from 'klinecharts'

// KLineCharts 10.1.1 returns the actual axis from getYAxes, but omits these
// methods from the public declarations. Keep the version-specific access here.
type PriceAxis = YAxis & {
  getAutoCalcTickFlag(): boolean
  setRange(range: AxisRange): void
}
type ChartWithStore = Chart & {
  getChartStore(): { getPressedOverlayInfo(): { overlay: unknown } }
  _chartEvent: {
    stopFlingScroll(): void
    touchCancelEvent(event: { x: number; y: number }): void
    _prevYAxisRanges: Map<YAxis, AxisRange>
    _mouseDownWidget: unknown
    _event: {
      _clearLongTapTimeout(): void
      _resetTapTimeout(): void
      _resetClickTimeout(): void
      _stopPinch(): void
      _unsubscribeRootTouchEvents: (() => void) | null
      _unsubscribeRootMouseEvents: (() => void) | null
      _mousePressed: boolean
      _activeTouchId: number | null
      _touchMoveStartCoordinate: unknown
      _longTapActive: boolean
    }
  }
}

// setSymbol/setPeriod reset Auto Fit but retain the axis object and its
// gesture history. End this chart's document-level drag listeners as well.
function cancelGesture(chart: ChartWithStore) {
  const events = chart._chartEvent
  const input = events._event
  events.stopFlingScroll()
  input._clearLongTapTimeout()
  input._resetTapTimeout()
  input._resetClickTimeout()
  input._stopPinch()
  input._unsubscribeRootTouchEvents?.()
  input._unsubscribeRootMouseEvents?.()
  input._unsubscribeRootTouchEvents = input._unsubscribeRootMouseEvents = null
  input._mousePressed = input._longTapActive = false
  input._activeTouchId = input._touchMoveStartCoordinate = null
  events._mouseDownWidget = null
  // Use the engine's cancel path to clear scaling, scroll and range snapshots
  // without dispatching a click to a widget on the replacement chart.
  events.touchCancelEvent({ x: -1, y: -1 })
}

function priceAxis(chart: Chart) {
  return chart.getYAxes({ paneId: 'candle_pane' })[0] as PriceAxis | undefined
}

export function automaticPriceScale(chart: Chart) {
  return priceAxis(chart)?.getAutoCalcTickFlag() ?? false
}

// setSymbol also resets the axis for precision-only metadata updates.
export function manualPriceRange(chart: Chart) {
  const axis = priceAxis(chart)
  return axis && !axis.getAutoCalcTickFlag() ? axis.getRange() : undefined
}

export function restorePriceRange(chart: Chart, range: AxisRange) {
  priceAxis(chart)?.setRange(range)
}

// Match KLineCharts' vertical pan, including percentage, log and reversed axes.
function pan(axis: PriceAxis, range: AxisRange, fraction: number) {
  const offset = range.range * (axis.reverse ? -fraction : fraction)
  const from = range.from + offset
  const to = range.to + offset
  const realFrom = axis.valueToRealValue(from, { range })
  const realTo = axis.valueToRealValue(to, { range })
  const displayFrom = axis.realValueToDisplayValue(realFrom, { range })
  const displayTo = axis.realValueToDisplayValue(realTo, { range })
  axis.setRange({
    from, to, range: to - from,
    realFrom, realTo, realRange: realTo - realFrom,
    displayFrom, displayTo, displayRange: displayTo - displayFrom,
  })
}

export function observePriceScale(chart: Chart, host: HTMLElement, sync: () => void, canPan: () => boolean) {
  const engine = chart as ChartWithStore
  const controller = new AbortController()
  const options = { signal: controller.signal, capture: true, passive: true }
  let frame = 0
  let loading = false
  function schedule() {
    // Axis drags and double taps mutate the flag without emitting onZoom.
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; sync() })
  }

  // KLineCharts only snapshots the pan range for axes already in manual mode
  // at pointer down. Handle the first vertical gesture, then leave it to KLine.
  let activePointer: number | undefined
  let start: { pointer: PointerEvent; axis: PriceAxis; range: AxisRange; height: number; moving: boolean } | undefined
  // Old bars remain in getDataList() until the init callback. Don't let
  // native axis drags or wheel zoom freeze those prices in manual mode.
  for (const name of ['mousedown', 'touchstart', 'wheel'] as const) {
    host.addEventListener(name, event => {
      if (loading) event.stopPropagation()
    }, options)
  }
  host.addEventListener('pointerdown', (event) => {
    start = undefined
    if (loading || !event.isPrimary || event.button !== 0) return
    // touchEndEvent skips cleanup when the finger leaves every widget.
    // Only the upcoming native down event may seed this gesture's ranges.
    engine._chartEvent._prevYAxisRanges.clear()
    activePointer = event.pointerId
    if (!canPan()) return
    const axis = priceAxis(chart)
    if (!axis?.getAutoCalcTickFlag() || !axis.scrollZoomEnabled) return
    const plot = chart.getDom('candle_pane', 'main')
    if (!plot?.contains(event.target as Node) || !plot.clientHeight) return
    start = { pointer: event, axis, range: { ...axis.getRange() }, height: plot.clientHeight, moving: false }
  }, options)
  window.addEventListener('pointermove', (event) => {
    if (!event.buttons || event.pointerId !== activePointer) return
    schedule()
    if (!start) return
    const { pointer, axis, range, height } = start
    const dx = event.clientX - pointer.clientX
    const dy = event.clientY - pointer.clientY
    if (!start.moving) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return
      if (Math.abs(dx) >= Math.abs(dy) || !canPan() ||
          (event.pointerType === 'touch' && event.timeStamp - pointer.timeStamp > 450) ||
          engine.getChartStore().getPressedOverlayInfo().overlay) {
        start = undefined
        return
      }
      start.moving = true
    }
    pan(axis, range, dy / height)
  }, options)
  for (const name of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(name, (event) => {
      if (event.pointerId !== activePointer) return
      activePointer = undefined
      start = undefined
      schedule()
    }, options)
  }
  for (const name of ['wheel', 'dblclick', 'touchend'] as const) host.addEventListener(name, schedule, options)
  return {
    setLoading(value: boolean) {
      if (value) {
        loading = true
        activePointer = start = undefined
        cancelAnimationFrame(frame)
        frame = 0
        cancelGesture(engine)
      } else if (loading) {
        // Request layout even when indicator calculations defer the usual
        // tick build. KLineCharts flushes layout before the next input task.
        chart.resize()
        loading = false
        sync()
      }
    },
    dispose() {
      controller.abort()
      cancelAnimationFrame(frame)
    },
  }
}
