import type { MarketKey } from '../exchanges/types'
import { price as formatPrice } from '../market'
import type { TradeLevel, TradeMarker } from './chart-overlay'
import type { EngineState, Fill, Order, Position } from './types'

/**
 * Turns simulated account state into chart overlay records.
 *
 * Kept separate from Svelte components so it is unit-testable and so the chart
 * never needs to know about the engine.
 */

const inactive = (order: Order) =>
  order.status === 'filled' || order.status === 'cancelled' || order.status === 'rejected'

export function orderKind(order: Order): TradeLevel['kind'] {
  if (order.role === 'stop-loss') return 'stop'
  if (order.role === 'take-profit') return 'target'
  return 'order'
}

export function orderTitle(order: Order, decimals: number) {
  const side = order.side === 'buy' ? 'Buy' : 'Sell'
  const kind =
    order.role === 'stop-loss'
      ? 'stop-loss'
      : order.role === 'take-profit'
        ? 'take-profit'
        : order.type === 'limit'
          ? 'limit'
          : order.type === 'stop-market'
            ? 'stop-market'
            : order.type === 'stop-limit'
              ? 'stop-limit'
              : 'market'
  return `${side} ${kind} · ${order.qty}`
}

/** Horizontal levels for the open orders and position of one market. */
export function tradeLevelsFor(
  state: EngineState,
  market: MarketKey,
  decimals: number,
): TradeLevel[] {
  const levels: TradeLevel[] = []
  const priceText = (value: number) => formatPrice(value, decimals)
  for (const order of state.orders) {
    if (inactive(order) || order.instrument.key !== market) continue
    const anchor = order.triggerPrice ?? order.limitPrice
    const orderPrice = anchor ?? state.lastPrices[market]?.price
    if (!orderPrice || !Number.isFinite(orderPrice)) continue
    const kind = orderKind(order)
    const qty = order.qty - order.filledQty
    levels.push({
      id: order.id,
      kind,
      price: orderPrice,
      label: `${kind === 'stop' ? 'SL' : kind === 'target' ? 'TP' : order.side === 'buy' ? 'Buy' : 'Sell'} · ${priceText(orderPrice)}`,
      detail: `${qty}`,
      side: order.side,
      editable: true,
      dashed: kind === 'order',
    })
  }
  for (const position of state.positions) {
    if (position.instrument.key !== market) continue
    levels.push({
      id: `position:${position.id}`,
      kind: 'entry',
      price: position.entryPrice,
      label: `${position.side === 'long' ? 'Long' : 'Short'} · ${priceText(position.entryPrice)}`,
      detail: `${position.qty}`,
      side: position.side,
      editable: false,
    })
    if (position.liquidationPrice > 0)
      levels.push({
        id: `position:${position.id}:liq`,
        kind: 'liquidation',
        price: position.liquidationPrice,
        label: `Liq · ${priceText(position.liquidationPrice)}`,
        side: position.side,
        editable: false,
        dashed: true,
      })
  }
  return levels.sort((a, b) => b.price - a.price)
}

/**
 * Executed-trade markers. Only closing fills are drawn as trades; entry fills
 * are implicit in the position entry line.
 */
export function tradeMarkersFor(state: EngineState, market: MarketKey, limit = 60): TradeMarker[] {
  const fills = state.fills.filter((fill) => fill.marketKey === market).slice(-limit)
  return fills.map((fill) => ({
    id: fill.id,
    time: fill.time,
    price: fill.price,
    side: fill.side,
    kind: markerKind(fill),
    label: `${fill.side === 'buy' ? 'Buy' : 'Sell'} ${fill.qty} @ ${Number(fill.price.toFixed(6))} · ${fill.kind}`,
  }))
}

function markerKind(fill: Fill): TradeMarker['kind'] {
  if (fill.kind === 'liquidation') return 'liquidation'
  if (fill.kind === 'entry') return 'entry'
  return 'exit'
}

/** Position summary used by the chart badge and the ticket. */
export function positionLabel(position: Position, decimals: number) {
  return `${position.side === 'long' ? 'Long' : 'Short'} ${position.qty} @ ${formatPrice(position.entryPrice, decimals)}`
}

/** Markets a live paper account still needs price updates for. */
export function trackedMarkets(state: EngineState) {
  const keys = new Set<MarketKey>()
  for (const order of state.orders) if (!inactive(order)) keys.add(order.instrument.key)
  for (const position of state.positions) keys.add(position.instrument.key)
  return [...keys]
}
