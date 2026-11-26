/**
 * Chart overlay contracts for simulated trading.
 *
 * These are plain records: `ChartView` projects them onto pixels and reports
 * drags back through callbacks. No Svelte or chart library types leak out, so
 * the paper trading UI can build them without importing klinecharts.
 */
import type { PositionSide } from './types'

/** Visual role of a horizontal level on the chart. */
export type TradeLevelKind = 'entry' | 'stop' | 'target' | 'liquidation' | 'order'

export interface TradeLevel {
  /** Stable id: an order id, `position:<id>`, or `position:<id>:liq`. */
  id: string
  kind: TradeLevelKind
  price: number
  /** Short label drawn on the level, e.g. `SL · 61250.5`. */
  label: string
  /** Optional trailing detail, e.g. the order quantity. */
  detail?: string
  /** Direction the level protects, used for colouring. */
  side?: PositionSide | 'buy' | 'sell'
  /** True when dragging the handle may modify the underlying order. */
  editable?: boolean
  /** Draw a dashed line (liquidation, resting orders). */
  dashed?: boolean
}

/** A trade print or order fill drawn as a marker at a candle. */
export interface TradeMarker {
  id: string
  time: number
  price: number
  side: 'buy' | 'sell'
  label: string
  kind: 'fill' | 'entry' | 'exit' | 'liquidation'
}

/** Pixel projection of a level, produced by `ChartView`. */
export interface ProjectedLevel {
  id: string
  y: number
  kind: TradeLevelKind
  label: string
  detail?: string
  side?: TradeLevel['side']
  editable: boolean
  dashed: boolean
}

/** Pixel projection of a marker. */
export interface ProjectedMarker {
  id: string
  x: number
  y: number
  label: string
  kind: TradeMarker['kind']
  side: TradeMarker['side']
}

export const levelColors: Record<TradeLevelKind, string> = {
  entry: '#b6a7ff',
  stop: '#eb8494',
  target: '#52ceaa',
  liquidation: '#e7bf78',
  order: '#9795a3',
}

/** Label for an order-derived level. */
export function orderLevelLabel(
  kind: TradeLevelKind,
  price: number,
  decimals: number,
  detail?: string,
) {
  const name =
    kind === 'stop' ? 'SL' : kind === 'target' ? 'TP' : kind === 'entry' ? 'Entry' : kind === 'liquidation' ? 'Liq' : 'Order'
  const value = Number.isFinite(price) ? price.toFixed(decimals) : '—'
  return detail ? `${name} · ${value} · ${detail}` : `${name} · ${value}`
}

/** Clamps a projected level so its label stays inside the pane. */
export function clampLevelY(y: number, height: number) {
  return Math.max(14, Math.min(height - 14, y))
}
