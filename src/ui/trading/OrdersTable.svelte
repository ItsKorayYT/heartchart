<script lang="ts">
  import { Ban, Pencil } from '@lucide/svelte'
  import { decimalsFromStep, price } from '../../lib/market'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import type { ModifyRequest } from '../../lib/trading/engine'
  import type { Order } from '../../lib/trading/types'
  import type { Instrument } from '../../lib/exchanges/types'
  import { dateTimeLabel, orderTypeLabel, quantity, statusLabel, timeLabel } from './format'

  let { desk, instrument }: { desk: TradingDesk; instrument?: Instrument } = $props()

  const account = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const orders = $derived.by(() => {
    void desk.revision
    return desk.orders()
  })

  let onlyThisMarket = $state(false)
  let editing = $state('')
  let editQty = $state('')
  let editPrice = $state('')
  let editTrigger = $state('')
  let editError = $state('')

  const openOrders = $derived.by(() => {
    const rows = orders.filter((order) => order.status === 'open')
    if (!onlyThisMarket || !instrument) return rows
    return rows.filter((order) => order.instrument.key === instrument.key)
  })
  const inactiveOrders = $derived(orders.filter((order) => order.status !== 'open').slice(0, 50))

  function parseAmount(value: string) {
    if (!value.trim()) return 0
    const parsed = Number(value.replace(/,/g, ''))
    return Number.isFinite(parsed) ? parsed : 0
  }

  function decimalsFor(order: Order) {
    return order.instrument.pricePrecision >= 0
      ? order.instrument.pricePrecision
      : decimalsFromStep(order.instrument.tickSize)
  }

  function hasLimit(order: Order) {
    return order.type === 'limit' || order.type === 'stop-limit'
  }

  function hasTrigger(order: Order) {
    return order.type === 'stop-market' || order.type === 'stop-limit'
  }

  function statusClass(order: Order) {
    if (order.status === 'filled') return 'up'
    if (order.status === 'rejected') return 'down'
    return 'muted'
  }

  function startEdit(order: Order) {
    editing = order.id
    editQty = String(order.qty)
    editPrice = order.limitPrice !== undefined ? String(order.limitPrice) : ''
    editTrigger = order.triggerPrice !== undefined ? String(order.triggerPrice) : ''
    editError = ''
  }

  function cancelEdit() {
    editing = ''
    editError = ''
  }

  function save(order: Order) {
    const patch: ModifyRequest = { qty: parseAmount(editQty) }
    if (hasLimit(order)) patch.limitPrice = parseAmount(editPrice)
    if (hasTrigger(order)) patch.triggerPrice = parseAmount(editTrigger)
    const result = desk.modify(order.id, patch)
    if (!result) {
      editError = 'The paper engine is not available for this account.'
      return
    }
    if (!result.ok) {
      editError = result.error ?? 'Modify rejected.'
      return
    }
    cancelEdit()
  }

  function cancel(order: Order) {
    desk.cancel(order.id)
    if (editing === order.id) cancelEdit()
  }
</script>

<section class="orders" data-testid="paper-orders" aria-label="Open paper orders">
  <div class="toolbar">
    <strong>{openOrders.length} open order{openOrders.length === 1 ? '' : 's'}</strong>
    {#if instrument}
      <label class="toggle">
        <input
          type="checkbox"
          checked={onlyThisMarket}
          aria-label="Only show orders for this market"
          onchange={(event) => (onlyThisMarket = event.currentTarget.checked)}
        />
        This market only
      </label>
    {/if}
  </div>

  {#if openOrders.length}
    <div class="scroll">
      <div class="head" aria-hidden="true">
        <span>Type</span>
        <span>Side</span>
        <span class="right">Qty</span>
        <span class="right">Limit</span>
        <span class="right">Trigger</span>
        <span>Created</span>
        <span class="right">Actions</span>
      </div>
      {#each openOrders as order (order.id)}
        <div class="order">
          <div class="row" class:editing={editing === order.id}>
            <span class="cell type" data-label="Type">
              <b>{orderTypeLabel(order.type, order.role)}</b>
              <small>
                {order.instrument.display}
                {#if order.role !== 'entry'}
                  · {order.role === 'take-profit' ? 'TP' : 'SL'}
                {/if}
                {#if order.reduceOnly}· reduce only{/if}
              </small>
            </span>
            <span class="cell" data-label="Side">
              <b class="side" class:buy={order.side === 'buy'} class:sell={order.side === 'sell'}>
                {order.side === 'buy' ? 'Buy' : 'Sell'}
              </b>
            </span>
            <span class="cell num" data-label="Qty">
              {quantity(order.filledQty, order.instrument.sizePrecision)} /
              {quantity(order.qty, order.instrument.sizePrecision)} {order.instrument.base}
            </span>
            <span class="cell num" data-label="Limit">
              {order.limitPrice !== undefined ? price(order.limitPrice, decimalsFor(order)) : '—'}
            </span>
            <span class="cell num" data-label="Trigger">
              {order.triggerPrice !== undefined ? price(order.triggerPrice, decimalsFor(order)) : '—'}
            </span>
            <span class="cell time" data-label="Created" title={dateTimeLabel(order.createdAt)}>
              {timeLabel(order.createdAt)}
            </span>
            <span class="cell actions">
              <button
                type="button"
                class="action"
                data-testid="paper-order-modify"
                aria-label={`Modify ${orderTypeLabel(order.type, order.role)} order ${order.id}`}
                onclick={() => startEdit(order)}
                disabled={editing === order.id}
              >
                <Pencil size={12} /> Modify
              </button>
              <button
                type="button"
                class="action danger"
                data-testid="paper-cancel-order"
                aria-label={`Cancel ${orderTypeLabel(order.type, order.role)} order ${order.id}`}
                onclick={() => cancel(order)}
              >
                <Ban size={12} /> Cancel
              </button>
            </span>
          </div>
          {#if editing === order.id}
            <div class="edit" role="group" aria-label={`Modify order ${order.id}`}>
              {#if hasLimit(order)}
                <label class="field">
                  <span>Limit price</span>
                  <input
                    type="text"
                    inputmode="decimal"
                    data-testid="paper-order-modify-price"
                    aria-label="New limit price"
                    value={editPrice}
                    oninput={(event) => (editPrice = event.currentTarget.value)}
                  />
                </label>
              {/if}
              {#if hasTrigger(order)}
                <label class="field">
                  <span>Trigger price</span>
                  <input
                    type="text"
                    inputmode="decimal"
                    data-testid="paper-order-modify-trigger"
                    aria-label="New trigger price"
                    value={editTrigger}
                    oninput={(event) => (editTrigger = event.currentTarget.value)}
                  />
                </label>
              {/if}
              <label class="field">
                <span>Quantity</span>
                <input
                  type="text"
                  inputmode="decimal"
                  data-testid="paper-order-modify-qty"
                  aria-label="New order quantity"
                  value={editQty}
                  oninput={(event) => (editQty = event.currentTarget.value)}
                />
              </label>
              <div class="edit-actions">
                <button
                  type="button"
                  class="action primary"
                  data-testid="paper-order-modify-save"
                  aria-label={`Save changes to order ${order.id}`}
                  onclick={() => save(order)}
                >
                  Save
                </button>
                <button type="button" class="action" aria-label="Cancel modification" onclick={cancelEdit}>
                  Cancel
                </button>
              </div>
              {#if editError}<p class="error" role="alert">{editError}</p>{/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {:else}
    <p class="empty-text">
      {orders.some((order) => order.status === 'open')
        ? 'No open orders for this market.'
        : 'No open orders. Limit and stop orders rest here until they fill or are cancelled.'}
    </p>
  {/if}

  {#if inactiveOrders.length}
    <details class="inactive">
      <summary>Inactive orders · {inactiveOrders.length}</summary>
      <div class="inactive-list">
        {#each inactiveOrders as order (order.id)}
          <div class="inactive-row">
            <span class="status {statusClass(order)}">{statusLabel(order)}</span>
            <span class="what">
              {orderTypeLabel(order.type, order.role)} · {order.side === 'buy' ? 'Buy' : 'Sell'}
              {quantity(order.filledQty > 0 ? order.filledQty : order.qty, order.instrument.sizePrecision)}
              {order.instrument.base}
              {order.instrument.display}
            </span>
            <span class="when" title={dateTimeLabel(order.closedAt ?? order.updatedAt)}>
              {timeLabel(order.closedAt ?? order.updatedAt)}
            </span>
            {#if order.reason}<span class="reason">{order.reason}</span>{/if}
          </div>
        {/each}
      </div>
    </details>
  {/if}
</section>

<style>
  .orders {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-height: 0;
    padding: 8px;
    font-size: 12px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .toolbar strong {
    font-size: 11px;
    font-weight: 550;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  .scroll {
    min-height: 0;
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: #34313e transparent;
  }
  .head,
  .row {
    display: grid;
    grid-template-columns:
      minmax(112px, 1.4fr) 46px minmax(92px, 1fr) minmax(66px, 0.8fr)
      minmax(66px, 0.8fr) 68px minmax(140px, auto);
    gap: 4px;
    align-items: center;
    padding: 0 6px;
  }
  .head {
    position: sticky;
    top: 0;
    z-index: 1;
    height: 24px;
    background: var(--panel);
    border-bottom: 1px solid var(--edge);
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .order {
    border-bottom: 1px solid var(--edge);
  }
  .row {
    min-height: 30px;
    font-variant-numeric: tabular-nums;
  }
  .row.editing {
    background: rgba(182, 167, 255, 0.06);
  }
  .cell {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .right,
  .num {
    text-align: right;
  }
  .type b {
    font-weight: 500;
  }
  .type small {
    display: block;
    color: var(--dim);
    font-size: 9px;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .side {
    display: inline-block;
    min-width: 34px;
    text-align: center;
    border-radius: 3px;
    padding: 1px 4px;
    font-size: 10px;
    font-weight: 600;
  }
  .side.buy {
    color: var(--up);
    background: rgba(82, 206, 170, 0.12);
  }
  .side.sell {
    color: var(--down);
    background: rgba(235, 132, 148, 0.12);
  }
  .time {
    color: var(--muted);
    font-size: 11px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 4px;
  }
  .action {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 2px 6px;
    font-size: 11px;
    color: var(--muted);
  }
  .action:hover:not(:disabled) {
    border-color: var(--purple);
    color: var(--purple);
  }
  .action.danger:hover:not(:disabled) {
    border-color: var(--down);
    color: var(--down);
  }
  .action.primary {
    border-color: rgba(182, 167, 255, 0.5);
    background: var(--purple-bg);
    color: var(--purple);
  }
  .edit {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 6px;
    padding: 6px;
    border-top: 1px dashed var(--edge);
    background: var(--layer);
  }
  .field {
    display: grid;
    gap: 2px;
    font-size: 10px;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .field input {
    width: 104px;
    min-height: 26px;
    padding: 2px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    color: inherit;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    text-transform: none;
    letter-spacing: 0;
  }
  .edit-actions {
    display: flex;
    gap: 4px;
  }
  .error {
    flex-basis: 100%;
    color: var(--down);
    font-size: 11px;
  }
  .inactive {
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 4px 6px;
  }
  .inactive summary {
    cursor: pointer;
    color: var(--muted);
    font-size: 11px;
  }
  .inactive-list {
    display: grid;
    gap: 2px;
    padding-top: 4px;
  }
  .inactive-row {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 2px 8px;
    padding: 3px 0;
    border-top: 1px solid var(--edge);
    font-size: 11px;
    color: var(--muted);
  }
  .inactive-row .status {
    min-width: 62px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .inactive-row .status.muted {
    color: var(--dim);
  }
  .inactive-row .what {
    font-variant-numeric: tabular-nums;
  }
  .inactive-row .when {
    margin-inline-start: auto;
    font-variant-numeric: tabular-nums;
  }
  .inactive-row .reason {
    flex-basis: 100%;
    color: var(--down);
    opacity: 0.85;
  }
  .empty-text {
    justify-content: center;
  }
  @container (max-width: 620px) {
    .head {
      display: none;
    }
    .row {
      display: block;
      padding: 6px;
    }
    .order {
      border: 1px solid var(--edge);
      border-radius: 5px;
      margin-bottom: 6px;
    }
    .cell {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 2px 0;
      text-align: right;
    }
    .cell::before {
      content: attr(data-label);
      color: var(--dim);
      font-size: 10px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .cell.type,
    .cell.actions {
      display: flex;
      align-items: center;
      gap: 6px;
      text-align: left;
    }
    .cell.actions::before {
      content: '';
    }
    .actions {
      justify-content: flex-start;
      padding-top: 4px;
    }
  }
</style>
