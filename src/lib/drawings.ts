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
import { calculateVolumeProfile } from './volume-profile'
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
  const steps: Record<string, number> = {
    note: 2,
    callout: 2,
    anchoredVwap: 2,
    anchoredVolumeProfile: 2,
    brush: 1,
    elliottWave: 7,
    priceTimeProjection: 4,
    fibonacciTimeZones: 3,
    fibonacciFan: 3,
    gannFan: 3,
    andrewsPitchfork: 4,
    regressionChannel: 3,
    trendFibExtension: 4,
    supportResistance: 3,
    measure: 3,
  }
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
      totalStep: base?.totalStep ?? steps[name] ?? (three ? 4 : 3),
      drawingMode: name === 'brush' ? 'continuous' : 'step',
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
        else if (name === 'callout') {
          figs.push(
            poly([
              { x: a.x - 8, y: a.y + 8 },
              { x: a.x + 8, y: a.y + 8 },
              { x: a.x, y: a.y },
            ]),
            {
              ...txt(a, d.label || 'Callout'),
              attrs: { x: a.x + 8, y: a.y - 6, text: d.label || 'Callout', baseline: 'bottom' },
            },
          )
        } else if (name === 'brush') {
          for (let index = 1; index < coordinates.length; index++)
            figs.push(line(coordinates[index - 1], coordinates[index]))
        } else if (name === 'elliottWave') {
          for (let index = 1; index < coordinates.length; index++)
            figs.push(line(coordinates[index - 1], coordinates[index]))
          const labels = ['1', '2', '3', '4', '5', 'A', 'B', 'C']
          coordinates.forEach((point, index) =>
            figs.push(txt({ x: point.x, y: point.y - 14 }, d.label || labels[index] || String(index + 1))),
          )
        } else if (name === 'supportResistance') {
          if (b) {
            const top = Math.min(a.y, b.y)
            const bottom = Math.max(a.y, b.y)
            figs.push({
              ...poly([
                { x: a.x, y: top },
                { x: b.x, y: top },
                { x: b.x, y: bottom },
                { x: a.x, y: bottom },
              ]),
              styles: {
                ...graphics(d).polygon,
                color: rgba('#d9b37e', 18),
                borderColor: rgba('#d9b37e', 70),
              },
            })
            figs.push(txt({ x: Math.min(a.x, b.x), y: top }, d.label || 'Support / resistance'))
          }
        } else if (name === 'fibonacciTimeZones') {
          if (b) {
            const span = b.x - a.x
            for (const ratio of [0, 1, 2, 3, 5, 8, 13, 21]) {
              const x = a.x + span * ratio
              figs.push(line({ x, y: 0 }, { x, y: args.bounding.height }))
              figs.push(txt({ x, y: 10 }, String(ratio)))
            }
          }
        } else if (name === 'fibonacciFan') {
          if (b) {
            for (const ratio of [0.236, 0.382, 0.5, 0.618, 0.786, 1]) {
              const target = { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio }
              const dx = target.x - a.x
              const dy = target.y - a.y
              const end =
                Math.abs(dx) < 1
                  ? target
                  : {
                      x: dx >= 0 ? args.bounding.width : 0,
                      y: a.y + (dy / dx) * ((dx >= 0 ? args.bounding.width : 0) - a.x),
                    }
              figs.push(line(a, end))
              figs.push(txt(target, ratio.toFixed(3)))
            }
          }
        } else if (name === 'gannFan') {
          if (b) {
            const dx = b.x - a.x
            const dy = b.y - a.y
            for (const ratio of [0.125, 0.25, 0.333, 0.5, 1, 2, 3, 4, 8]) {
              const endX = args.bounding.width
              const endY = a.y + (dy / (dx || 1)) * ratio * (endX - a.x)
              figs.push(line(a, { x: endX, y: endY }))
              figs.push(txt({ x: a.x + (endX - a.x) * 0.55, y: a.y + (endY - a.y) * 0.55 }, ratio + 'x'))
            }
          }
        } else if (name === 'andrewsPitchfork') {
          if (b && c) {
            const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
            const dx = mid.x - c.x
            const dy = mid.y - c.y
            const extend = (point: Coordinate) => ({
              x: point.x + dx * 6,
              y: point.y + dy * 6,
            })
            figs.push(line(c, extend(c)))
            figs.push(line(a, extend(a)))
            figs.push(line(b, extend(b)))
            figs.push(txt(extend(c), d.label || "Andrews' pitchfork"))
          }
        } else if (name === 'trendFibExtension') {
          if (b && c) {
            const span = w - v
            for (const ratio of [0.618, 1, 1.272, 1.618, 2, 2.618]) {
              const value = z + span * ratio
              const y = args.yAxis?.convertToPixel(value)
              if (y === undefined) continue
              figs.push(line({ x: c.x, y }, { x: args.bounding.width, y }))
              figs.push(txt({ x: c.x, y }, ratio + ' · ' + value.toPrecision(6)))
            }
          }
        } else if (name === 'regressionChannel') {
          if (b) {
            const rows = args.chart
              .getDataList()
              .filter(
                (row) =>
                  row.timestamp >= (overlay.points[0]?.timestamp ?? 0) &&
                  row.timestamp <= (overlay.points[1]?.timestamp ?? 0),
              )
            if (rows.length >= 2) {
              const x0 = rows[0].timestamp
              const xs = rows.map((row) => row.timestamp - x0)
              const ys = rows.map((row) => row.close)
              const meanX = xs.reduce((sum, item) => sum + item, 0) / xs.length
              const meanY = ys.reduce((sum, item) => sum + item, 0) / ys.length
              let numerator = 0
              let denominator = 0
              for (let i = 0; i < xs.length; i++) {
                numerator += (xs[i] - meanX) * (ys[i] - meanY)
                denominator += (xs[i] - meanX) ** 2
              }
              const slope = denominator ? numerator / denominator : 0
              const intercept = meanY - slope * meanX
              let above = -Infinity
              let below = Infinity
              for (let i = 0; i < xs.length; i++) {
                const residual = ys[i] - (intercept + slope * xs[i])
                above = Math.max(above, residual)
                below = Math.min(below, residual)
              }
              const valueAt = (timestamp: number) => intercept + slope * (timestamp - x0)
              const start = args.chart.convertToPixel(
                [{ timestamp: rows[0].timestamp, value: valueAt(rows[0].timestamp) }],
                { paneId: 'candle_pane' },
              )
              const end = args.chart.convertToPixel(
                [{ timestamp: rows.at(-1)!.timestamp, value: valueAt(rows.at(-1)!.timestamp) }],
                { paneId: 'candle_pane' },
              )
              const s = Array.isArray(start) ? start[0] : start
              const e = Array.isArray(end) ? end[0] : end
              if (s && e && typeof s.x === 'number' && typeof e.x === 'number') {
                figs.push(line({ x: s.x, y: s.y! }, { x: e.x, y: e.y! }))
                for (const residual of [above, below]) {
                  const y0 = args.yAxis?.convertToPixel(valueAt(rows[0].timestamp) + residual)
                  const y1 = args.yAxis?.convertToPixel(valueAt(rows.at(-1)!.timestamp) + residual)
                  if (y0 !== undefined && y1 !== undefined)
                    figs.push(line({ x: s.x, y: y0 }, { x: e.x, y: y1 }))
                }
                figs.push(txt({ x: s.x, y: s.y! }, d.label || 'Regression channel'))
              }
            }
          }
        } else if (name === 'priceTimeProjection') {
          if (b && c) {
            const wave = { x: b.x - a.x, y: b.y - a.y }
            const target = { x: c.x + wave.x, y: c.y + wave.y }
            figs.push(line(a, b), line(b, c))
            figs.push(
              {
                ...poly([
                  c,
                  { x: target.x, y: c.y },
                  target,
                  { x: c.x, y: target.y },
                ]),
                styles: { ...graphics(d).polygon, color: rgba(d.color, 12) },
              },
              txt(target, d.label || 'Projection'),
            )
          }
        } else if (name === 'anchoredVwap') {
          const anchor = overlay.points[0]?.timestamp ?? 0
          const rows = args.chart.getDataList().filter((row) => row.timestamp >= anchor && (row.volume ?? 0) > 0)
          if (rows.length > 1) {
            let pv = 0
            let volume = 0
            const points: Coordinate[] = []
            const step = Math.max(1, Math.ceil(rows.length / 240))
            for (let i = 0; i < rows.length; i += step) {
              const row = rows[i]
              const typical = (row.high + row.low + row.close) / 3
              pv += typical * (row.volume ?? 0)
              volume += row.volume ?? 0
              const y = args.yAxis?.convertToPixel(pv / volume)
              const converted = args.chart.convertToPixel(
                [{ timestamp: row.timestamp, value: pv / volume }],
                { paneId: 'candle_pane' },
              )
              const point = Array.isArray(converted) ? converted[0] : converted
              if (y !== undefined && typeof point?.x === 'number') points.push({ x: point.x, y })
            }
            for (let i = 1; i < points.length; i++) figs.push(line(points[i - 1], points[i]))
            if (points.length) figs.push(txt(points.at(-1)!, d.label || 'Anchored VWAP'))
          }
        } else if (name === 'anchoredVolumeProfile') {
          const anchor = overlay.points[0]?.timestamp ?? 0
          const rows = args.chart.getDataList().filter((row) => row.timestamp >= anchor)
          if (rows.length) {
            const profile = calculateVolumeProfile(rows, 32, 70)
            if (profile) {
              const width = 90
              const peak = profile.bins[profile.point].volume || 1
              for (const [index, bin] of profile.bins.entries()) {
                const y0 = args.yAxis?.convertToPixel(bin.high)
                const y1 = args.yAxis?.convertToPixel(bin.low)
                if (y0 === undefined || y1 === undefined) continue
                const w = (bin.volume / peak) * width
                figs.push({
                  ...poly([
                    { x: a.x, y: y0 },
                    { x: a.x + w, y: y0 },
                    { x: a.x + w, y: y1 },
                    { x: a.x, y: y1 },
                  ]),
                  styles: {
                    ...graphics(d).polygon,
                    color: rgba(index === profile.point ? d.color : d.color, 30),
                    borderColor: rgba(d.color, 50),
                  },
                })
              }
              figs.push(txt({ x: a.x, y: args.yAxis?.convertToPixel(profile.poc) ?? a.y }, d.label || 'Anchored profile'))
            }
          }
        } else if (b) {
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
