import {
  getOverlayClass,
  registerOverlay,
  type Chart,
  type OverlayCreate,
  type OverlayFigure,
  type OverlayMode,
  type Coordinate,
  type Point,
} from 'klinecharts'
import { read, save } from './storage'
import { toolNames } from './studies'
export interface Ink {
  color: string
  width: number
  style: 'solid' | 'dashed'
  opacity: number
  label: string
  lock: boolean
  visible: boolean
}
export interface Drawing extends Ink {
  id: string
  name: string
  points: Partial<Point>[]
}
export interface DrawingState {
  items: Drawing[]
  selected: string
  active: string
  undo: boolean
  redo: boolean
  hidden: boolean
}
export const emptyDraw: DrawingState = {
  items: [],
  selected: '',
  active: '',
  undo: false,
  redo: false,
  hidden: false,
}
export const ink: Ink = {
  color: '#ad9cfa',
  width: 2,
  style: 'solid',
  opacity: 90,
  label: '',
  lock: false,
  visible: true,
}
const groupId = 'heartchart-drawings'
const rgba = (hex: string, opacity: number) =>
  hex +
  Math.round(opacity * 2.55)
    .toString(16)
    .padStart(2, '0')
function graphics(d: Ink) {
  const color = rgba(d.color, d.opacity)
  return {
    line: { color, size: d.width, style: d.style },
    polygon: {
      style: 'stroke_fill' as const,
      color: rgba(d.color, d.opacity * 0.13),
      borderColor: color,
      borderSize: d.width,
      borderStyle: d.style,
    },
    text: { color, backgroundColor: 'transparent' },
    point: { color },
  }
}
const txt = (p: Coordinate, label: string): OverlayFigure => ({
  type: 'text',
  attrs: { x: p.x + 4, y: p.y - 4, text: label, baseline: 'bottom' },
  ignoreEvent: true,
})
const line = (a: Coordinate, b: Coordinate): OverlayFigure => ({
  type: 'line',
  attrs: { coordinates: [a, b] },
})
const poly = (coordinates: Coordinate[]): OverlayFigure => ({
  type: 'polygon',
  attrs: { coordinates },
})
export function registerDrawings() {
  for (const name of Object.keys(toolNames)) {
    const Base = getOverlayClass(name),
      base = Base ? new Base() : null
    const three = [
      'triangle',
      'fibonacciExtension',
      'longPosition',
      'shortPosition',
    ].includes(name)
    registerOverlay({
      name: 'hc_' + name,
      totalStep: base?.totalStep ?? (name === 'note' ? 2 : three ? 4 : 3),
      needDefaultPointFigure: true,
      needDefaultXAxisFigure: base?.needDefaultXAxisFigure,
      needDefaultYAxisFigure: base?.needDefaultYAxisFigure,
      performEventMoveForDrawing: base?.performEventMoveForDrawing,
      performEventPressedMove: base?.performEventPressedMove,
      createPointFigures(args) {
        const { coordinates, overlay } = args,
          [a, b, c] = coordinates,
          [v, w, z] = overlay.points.map((p) => p.value ?? 0)
        if (!a) return []
        const d = (overlay.extendData as Ink | undefined) ?? ink,
          figs: OverlayFigure[] = []
        if (base?.createPointFigures) {
          const native = base.createPointFigures(args)
          figs.push(...(Array.isArray(native) ? native : [native]))
        } else if (name === 'note')
          figs.push({
            ...txt(a, d.label || 'Text annotation'),
            ignoreEvent: false,
          })
        else if (b) {
          const corners = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]
          if (name === 'circle' || name === 'ellipse') {
            const x = (a.x + b.x) / 2,
              y = (a.y + b.y) / 2,
              rx = Math.abs(b.x - a.x) / 2,
              ry = name === 'circle' ? rx : Math.abs(b.y - a.y) / 2
            figs.push(
              poly(
                Array.from({ length: 60 }, (_, i) => ({
                  x: x + rx * Math.cos((i * Math.PI) / 30),
                  y: y + ry * Math.sin((i * Math.PI) / 30),
                })),
              ),
            )
          } else if (name === 'arrow') {
            const angle = Math.atan2(b.y - a.y, b.x - a.x)
            figs.push(
              line(a, b),
              poly([
                b,
                ...[-0.46, 0.46].map((t) => ({
                  x: b.x - 12 * Math.cos(angle + t),
                  y: b.y - 12 * Math.sin(angle + t),
                })),
              ]),
            )
          } else if (name === 'triangle')
            figs.push(c ? poly([a, b, c]) : line(a, b))
          else if (name === 'fibonacciExtension') {
            figs.push(line(a, b))
            if (c && args.yAxis) {
              figs.push(line(b, c))
              for (const ratio of [0.618, 1, 1.618, 2.618]) {
                const y = args.yAxis.convertToPixel(z + (w - v) * ratio)
                figs.push(
                  line({ x: c.x, y }, { x: args.bounding.width, y }),
                  txt({ x: c.x, y }, String(ratio)),
                )
              }
            }
          } else if (name === 'longPosition' || name === 'shortPosition') {
            const sign = name === 'longPosition' ? 1 : -1,
              end = c?.x ?? b.x
            const target = v + sign * Math.abs(w - v),
              stop = v - sign * Math.abs((z || v) - v)
            for (const [value, color, title] of [
              [target, '#46c8a4', 'Target'],
              [stop, '#e67484', 'Stop'],
            ] as const) {
              if (!c && title === 'Stop') continue
              const y = args.yAxis?.convertToPixel(value) ?? b.y
              figs.push(
                {
                  ...poly([
                    a,
                    { x: end, y: a.y },
                    { x: end, y },
                    { x: a.x, y },
                  ]),
                  styles: {
                    ...graphics(d).polygon,
                    color: rgba(color, d.opacity * 0.15),
                  },
                },
                txt(
                  { x: a.x, y },
                  title +
                    ' ' +
                    value.toLocaleString('en-US', {
                      maximumSignificantDigits: 6,
                    }),
                ),
              )
            }
            if (c && stop !== v)
              figs.push(
                txt(a, 'R/R ' + Math.abs((target - v) / (stop - v)).toFixed(2)),
              )
          } else {
            figs.push(poly(corners))
            const seconds =
              Math.abs(
                (overlay.points[1]?.timestamp ?? 0) -
                  (overlay.points[0]?.timestamp ?? 0),
              ) / 1000
            const duration =
              seconds >= 86400
                ? (seconds / 86400).toFixed(1) + 'd'
                : seconds >= 3600
                  ? (seconds / 3600).toFixed(1) + 'h'
                  : Math.round(seconds / 60) + 'm'
            if (name !== 'rectangle') {
              const pct = v ? ((w / v - 1) * 100).toFixed(2) + '%' : '—'
              figs.push(
                txt(
                  { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
                  name === 'dateRange'
                    ? duration
                    : name === 'combinedRange'
                      ? pct + ' · ' + duration
                      : pct + ' · ' + (w - v).toPrecision(5),
                ),
              )
            }
          }
        }
        if (d.label && name !== 'note') figs.push(txt(a, d.label))
        return figs
      },
    })
  }
}
export class DrawingBook {
  private key = ''
  private data: Drawing[] = []
  private past: Drawing[][] = []
  private future: Drawing[][] = []
  private selected = ''
  private pending = ''
  private active = ''
  private hidden = false
  private snap: OverlayMode = 'normal'
  set mode(value: OverlayMode) {
    if (value !== this.snap) {
      this.snap = value
      this.chart.overrideOverlay({ groupId, mode: value })
    }
  }
  get mode() {
    return this.snap
  }
  constructor(
    private chart: Chart,
    private change: (s: DrawingState) => void,
  ) {}
  selectMarket(key: string) {
    if (key === this.key) return
    this.key = key
    this.data = read<Drawing[]>(key, []).map((d) => ({ ...ink, ...d }))
    this.past = []
    this.future = []
    this.hidden = false
    this.restore()
  }
  private notify() {
    this.change({
      items: this.data,
      selected: this.selected,
      active: this.active,
      undo: !!this.past.length,
      redo: !!this.future.length,
      hidden: this.hidden,
    })
  }
  private commit(next: Drawing[]) {
    if (JSON.stringify(next) !== JSON.stringify(this.data)) {
      this.past.push(this.data)
      this.future = []
      this.data = next
      save(this.key, next)
    }
    this.notify()
  }
  private create(name: string, d?: Drawing, points?: Partial<Point>[]) {
    const model = d ?? {
      ...ink,
      label: name === 'note' ? 'Text annotation' : '',
    }
    const options: OverlayCreate = {
      name: 'hc_' + name,
      id: d?.id,
      groupId,
      points: d?.points ?? points,
      mode: this.mode,
      extendData: model,
      styles: graphics(model),
      visible: model.visible && !this.hidden,
      lock: model.lock,
      onDrawEnd: ({ overlay }) => {
        this.pending = ''
        this.active = ''
        this.selected = overlay.id
        this.commit([
          ...this.data,
          {
            ...model,
            name,
            id: overlay.id,
            points: overlay.points.map((p) => ({
              timestamp: p.timestamp,
              value: p.value,
            })),
          },
        ])
      },
      onPressedMoveEnd: ({ overlay }) =>
        this.commit(
          this.data.map((i) =>
            i.id === overlay.id
              ? {
                  ...i,
                  points: overlay.points.map((p) => ({
                    timestamp: p.timestamp,
                    value: p.value,
                  })),
                }
              : i,
          ),
        ),
      onSelected: ({ overlay }) => {
        this.selected = overlay.id
        this.notify()
      },
      onDeselected: ({ overlay }) => {
        if (this.selected === overlay.id) this.selected = ''
        this.notify()
      },
      onRightClick: ({ overlay }) => {
        this.selected = overlay.id
        this.notify()
      },
    }
    return this.chart.createOverlay(options) as string
  }
  private restore() {
    this.chart.removeOverlay({ groupId })
    this.selected = ''
    this.pending = ''
    this.active = ''
    for (const d of this.data) this.create(d.name, d)
    this.notify()
  }
  select(id: string) {
    this.selected = id
    this.notify()
  }
  cancel() {
    if (this.pending) this.chart.removeOverlay({ id: this.pending })
    this.pending = ''
    this.active = ''
    this.notify()
  }
  draw(name: string) {
    this.cancel()
    this.hidden = false
    this.active = name
    this.pending = this.create(name)
    this.notify()
  }
  at(value: number, timestamp: number) {
    const d = {
      ...ink,
      id: crypto.randomUUID(),
      name: 'horizontalStraightLine',
      points: [{ value, timestamp }],
    }
    this.create(d.name, d)
    this.selected = d.id
    this.commit([...this.data, d])
  }
  patch(id: string, patch: Partial<Ink>) {
    const next = this.data.map((d) => (d.id === id ? { ...d, ...patch } : d))
    const d = next.find((i) => i.id === id)
    if (!d) return
    this.chart.overrideOverlay({
      id,
      styles: graphics(d),
      extendData: d,
      lock: d.lock,
      visible: !this.hidden && d.visible,
    })
    this.commit(next)
  }
  duplicate(id: string) {
    const old = this.data.find((d) => d.id === id)
    if (!old) return
    const bars = this.chart.getDataList(),
      step = bars.length > 1 ? bars[1].timestamp - bars[0].timestamp : 0
    const d = {
      ...old,
      id: crypto.randomUUID(),
      points: old.points.map((p) => ({
        ...p,
        timestamp: (p.timestamp ?? 0) + step,
        value: (p.value ?? 0) * 1.001,
      })),
    }
    this.create(d.name, d)
    this.selected = d.id
    this.commit([...this.data, d])
  }
  removeSelected(id = this.selected) {
    if (this.pending) {
      this.cancel()
      return
    }
    if (!id) return
    this.chart.removeOverlay({ id })
    this.selected = ''
    this.commit(this.data.filter((d) => d.id !== id))
  }
  clear() {
    this.cancel()
    this.chart.removeOverlay({ groupId })
    this.selected = ''
    this.commit([])
  }
  visibility(v: boolean) {
    this.hidden = !v
    for (const d of this.data)
      this.chart.overrideOverlay({ id: d.id, visible: v && d.visible })
    this.notify()
  }
  undo() {
    const prev = this.past.pop()
    if (prev) {
      this.future.push(this.data)
      this.data = prev
      save(this.key, prev)
      this.restore()
    }
  }
  redo() {
    const next = this.future.pop()
    if (next) {
      this.past.push(this.data)
      this.data = next
      save(this.key, next)
      this.restore()
    }
  }
}
