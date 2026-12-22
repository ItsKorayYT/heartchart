import type { Chart, Crosshair } from 'klinecharts'

type Point = { x: number; y: number }
type Bounds = { width: number; height: number }
const tapSlop = 4
const shortTap = 450

// Keep the virtual mouse separate from KLineCharts' snapped realX. The first
// committed move includes the full distance travelled inside the tap slop.
export class TouchCursor {
  private last?: Point
  private moving = false
  constructor(public x: number, public y: number) {}

  down(x: number, y: number) {
    this.last = { x, y }
    this.moving = false
  }

  move(x: number, y: number, bounds: Bounds) {
    if (!this.last) return false
    const dx = x - this.last.x, dy = y - this.last.y
    if (!this.moving && Math.hypot(dx, dy) < tapSlop) return false
    this.moving = true
    this.last.x = x
    this.last.y = y
    this.x += dx
    this.y += dy
    this.clamp(bounds)
    return true
  }

  clamp({ width, height }: Bounds) {
    this.x = Math.max(0, Math.min(this.x, width - 1))
    this.y = Math.max(0, Math.min(this.y, height - 1))
  }

  release(elapsed: number) {
    const dismiss = !!this.last && !this.moving && elapsed < shortTap
    this.last = undefined
    return dismiss
  }
}

// KLineCharts 10.1.1 uses separate touch handlers for pinch and single-touch
// scroll. Keep its widget hit testing, drawing dispatch and pinch recognizer.
type TouchChart = Chart & {
  _chartEvent: {
    _touchCoordinate: Point | null
    _touchCancelCrosshair: boolean
    _startScrollCoordinate: Point | null
    _event: {
      _clearLongTapTimeout(): void
      _resetTapTimeout(): void
      _preventTouchDragProcess: boolean
      _cancelTap: boolean
    }
  }
  getChartStore(): {
    getCrosshair(): Crosshair
    getPressedOverlayInfo(): { overlay: unknown }
    setCrosshair(point?: Crosshair, options?: { forceInvalidate: boolean }): void
  }
}

export function observeTouchCrosshair(chart: Chart, host: HTMLElement,
  enabled: () => boolean, onClear: () => void) {
  const engine = chart as TouchChart
  const events = engine._chartEvent
  const input = events._event
  const store = engine.getChartStore()
  const controller = new AbortController()
  const options = { signal: controller.signal, passive: true }
  const capture = { ...options, capture: true }
  let cursor: TouchCursor | undefined
  let pane = ''
  let frame = 0
  let contact: { finger: Touch; time: number; tracking: boolean; interrupted: boolean } | undefined

  function clear() {
    cancelAnimationFrame(frame)
    frame = 0
    contact = undefined
    events._touchCoordinate = null
    if (cursor) {
      cursor = undefined
      store.setCrosshair()
      onClear()
    }
  }

  function paint() {
    frame = 0
    if (!cursor) return
    const bounds = chart.getSize(pane, 'main')
    if (!bounds || !bounds.width || !bounds.height) return clear()
    cursor.clamp(bounds)
    // executeAction suppresses onCrosshairChange. The store updates both the
    // native overlay and subscribers, including after a zoom at unchanged x.
    store.setCrosshair({ paneId: pane, x: cursor.x, y: cursor.y }, { forceInvalidate: true })
  }
  function schedule() {
    if (cursor && !frame) frame = requestAnimationFrame(paint)
  }

  function interrupt() {
    if (!contact) return
    contact.interrupted = true
    input._cancelTap = true
    input._preventTouchDragProcess = true
    input._clearLongTapTimeout()
    events._startScrollCoordinate = null
    cursor?.release(Infinity)
  }

  host.addEventListener('touchstart', event => {
    if (event.touches.length !== 1) {
      interrupt()
      return
    }
    if (!enabled()) return
    const panes = chart.getPaneOptions()
    if (!Array.isArray(panes) || !panes.some(p => p.id && p.id !== 'x_axis_pane' &&
      chart.getDom(p.id, 'main')?.contains(event.target as Node))) return
    // Never let the native proximity check move an existing cursor on down.
    events._touchCoordinate = null
    events._touchCancelCrosshair = false
    input._resetTapTimeout()
    const finger = event.changedTouches[0]
    contact = { finger, time: event.timeStamp, tracking: !!cursor, interrupted: false }
    cursor?.down(finger.clientX, finger.clientY)
  }, capture)

  // Bubble after the engine's touchstart so drawings get first refusal.
  host.addEventListener('touchstart', () => {
    if (!contact || contact.interrupted) return
    if (events._touchCancelCrosshair || store.getPressedOverlayInfo().overlay) return clear()
    input._clearLongTapTimeout()
    if (contact.tracking) {
      input._cancelTap = true
      input._preventTouchDragProcess = true
      events._startScrollCoordinate = null
    }
  }, options)

  function move(finger: Touch | PointerEvent) {
    if (!contact || contact.interrupted) return
    if (!cursor || !contact.tracking) {
      if (Math.hypot(finger.clientX - contact.finger.clientX, finger.clientY - contact.finger.clientY) >= tapSlop)
        input._cancelTap = true
      return
    }
    const bounds = chart.getSize(pane, 'main')
    if (bounds && cursor.move(finger.clientX, finger.clientY, bounds)) schedule()
  }
  // Chromium may withhold touchmove until its scroll threshold. Pointer
  // events carry the earlier subpixel motion, including just before a pinch.
  host.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse' && cursor) clear()
    if (event.pointerType === 'touch' && event.isPrimary) move(event)
  }, capture)
  window.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' && !event.isPrimary) interrupt()
  }, capture)

  host.addEventListener('touchend', event => {
    if (!contact) return
    if (contact.tracking || contact.interrupted) {
      if (event.cancelable) event.preventDefault()
    }
    if (event.timeStamp - contact.time >= shortTap) input._cancelTap = true
  }, { signal: controller.signal, capture: true, passive: false })

  // The engine resolves taps on documentElement. Adopt only an unconsumed
  // native plot tap, then detach its absolute-coordinate drag state.
  window.addEventListener('touchend', event => {
    if (!contact) return
    const finger = Array.from(event.changedTouches).find(t => t.identifier === contact?.finger.identifier)
    if (!finger) return
    const gesture = contact
    if (gesture.tracking && !gesture.interrupted) {
      move(finger)
      if (cursor?.release(event.timeStamp - gesture.time)) clear()
    } else if (!gesture.interrupted && events._touchCoordinate && enabled()) {
      const cr = store.getCrosshair()
      if (cr.paneId && cr.x !== undefined && cr.y !== undefined) {
        pane = cr.paneId
        cursor = new TouchCursor(cr.x, cr.y)
      }
    }
    events._touchCoordinate = null
    contact = undefined
    schedule()
  }, options)

  function cancel() {
    interrupt()
    contact = undefined
    schedule()
  }
  host.addEventListener('pointercancel', cancel, capture)
  host.addEventListener('touchcancel', cancel, capture)
  window.addEventListener('blur', cancel, options)
  document.addEventListener('visibilitychange', cancel, options)

  return {
    active: () => !!cursor,
    current: () => store.getCrosshair(),
    clear, schedule,
    dispose() {
      controller.abort()
      cancelAnimationFrame(frame)
    },
  }
}
