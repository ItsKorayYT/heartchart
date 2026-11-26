<script lang="ts">
  import { ArrowLeftRight, X } from '@lucide/svelte'
  import { decimalsFromStep, price } from '../../lib/market'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import type {
    InstrumentSnapshot,
    Order,
    OrderRole,
    OrderSide,
    PositionView,
  } from '../../lib/trading/types'
  import {
    money,
    priceSourceLabel,
    quantity,
    signedMoney,
    signedPct,
  } from './format'

  let {
    desk,
    onModify,
  }: {
    desk: TradingDesk
    onModify?: (view: PositionView) => void
  } = $props()

  const account = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const views = $derived.by(() => {
    void desk.revision
    return desk.positions()
  })
  const orders = $derived.by(() => {
    void desk.revision
    return desk.orders()
  })
  const currency = $derived(account?.currency ?? 'USD')
  const perp = $derived((account?.mode ?? 'perp') === 'perp')

  let editorFor = $state('')
  let tpText = $state('')
  let slText = $state('')
  let feedback = $state<{ key: string; ok: boolean; text: string } | null>(null)

  const protective = $derived(
    orders.filter(
      (order) => order.status === 'open' && !!order.parentPositionId && order.role !== 'entry',
    ),
  )

  function parseAmount(value: string) {
    if (!value.trim()) return 0
    const parsed = Number(value.replace(/,/g, ''))
    return Number.isFinite(parsed) ? parsed : 0
  }

  function decimalsFor(instrument: InstrumentSnapshot) {
    return instrument.pricePrecision >= 0
      ? instrument.pricePrecision
      : decimalsFromStep(instrument.tickSize)
  }

  function attachedFor(positionId: string, role: OrderRole): Order | undefined {
    return protective.find((order) => order.parentPositionId === positionId && order.role === role)
  }

  function openEditor(view: PositionView) {
    const id = view.position.id
    if (editorFor === id) {
      editorFor = ''
      return
    }
    editorFor = id
    const tp = attachedFor(id, 'take-profit')
    const sl = attachedFor(id, 'stop-loss')
    tpText = tp?.triggerPrice !== undefined ? String(tp.triggerPrice) : ''
    slText = sl?.triggerPrice !== undefined ? String(sl.triggerPrice) : ''
    feedback = null
  }

  function closePosition(view: PositionView, fraction: number) {
    const id = view.position.id
    const result = desk.closePosition(id, fraction)
    if (!result) {
      feedback = { key: id, ok: false, text: 'This position is too small to close at that fraction.' }
      return
    }
    if (!result.ok) {
      feedback = { key: id, ok: false, text: result.error ?? 'Close rejected.' }
      return
    }
    const label = fraction >= 1 ? 'Closed the position' : `Closed ${Math.round(fraction * 100)}%`
    feedback = {
      key: id,
      ok: true,
      text: `${label} at ${price(result.order.avgFillPrice, decimalsFor(view.position.instrument))}.`,
    }
    if (editorFor === id) editorFor = ''
  }

  function reversePosition(view: PositionView) {
    const id = view.position.id
    const key = view.position.instrument.key
    const result = desk.reversePosition(id)
    if (!result) {
      feedback = { key, ok: false, text: 'This position cannot be reversed right now.' }
      return
    }
    if (!result.ok) {
      feedback = { key, ok: false, text: result.error ?? 'Reverse rejected.' }
      return
    }
    // Reversing replaces the position, so the feedback follows the market, not
    // the old position id.
    feedback = { key, ok: true, text: 'Position reversed with a simulated market order.' }
  }

  function saveProtective(view: PositionView) {
    const position = view.position
    const id = position.id
    const closeSide: OrderSide = position.side === 'long' ? 'sell' : 'buy'
    const tp = parseAmount(tpText)
    const sl = parseAmount(slText)
    const hasTp = attachedFor(id, 'take-profit')
    const hasSl = attachedFor(id, 'stop-loss')
    if (!(tp > 0) && !(sl > 0) && !hasTp && !hasSl) {
      feedback = { key: id, ok: false, text: 'Enter a take-profit and/or stop-loss trigger price.' }
      return
    }
    let ok = true
    const messages: string[] = []
    const apply = (role: OrderRole, value: number, label: string, existing: Order | undefined) => {
      if (!(value > 0)) return
      if (existing) {
        const result = desk.modify(existing.id, { triggerPrice: value })
        if (!result || !result.ok) {
          ok = false
          messages.push(`${label}: ${result?.error ?? 'engine unavailable'}`)
        } else messages.push(`${label} updated`)
        return
      }
      const result = desk.place({
        instrument: position.instrument,
        side: closeSide,
        type: 'stop-market',
        role,
        qty: position.qty,
        triggerPrice: value,
        reduceOnly: true,
        leverage: position.leverage,
        parentPositionId: id,
      })
      if (!result || !result.ok) {
        ok = false
        messages.push(`${label}: ${result?.error ?? 'engine unavailable'}`)
      } else messages.push(`${label} placed`)
    }
    apply('take-profit', tp, 'Take profit', hasTp)
    apply('stop-loss', sl, 'Stop loss', hasSl)
    feedback = { key: id, ok, text: messages.join(' · ') || 'No changes.' }
    if (ok) editorFor = ''
  }

  function removeProtective(view: PositionView, role: OrderRole) {
    const existing = attachedFor(view.position.id, role)
    if (!existing) return
    desk.cancel(existing.id)
    feedback = {
      key: view.position.id,
      ok: true,
      text: role === 'take-profit' ? 'Take profit removed.' : 'Stop loss removed.',
    }
  }
</script>

<section class="positions" data-testid="paper-positions" aria-label="Open positions">
  {#if views.length}
    <div class="scroll">
      <div class="head" class:perp aria-hidden="true">
        <span>Instrument</span>
        <span>Side</span>
        <span class="right">Size</span>
        <span class="right">Entry</span>
        <span class="right">Mark</span>
        {#if perp}
          <span class="right">Liq. price</span>
          <span class="right">Margin</span>
        {/if}
        <span class="right">uPnL</span>
        <span class="right">Actions</span>
      </div>
      {#each views as view (view.position.id)}
        {@const instrument = view.position.instrument}
        {@const decimals = decimalsFor(instrument)}
        <div class="position">
          <div class="row" class:perp class:editing={editorFor === view.position.id}>
            <span class="cell instrument" data-label="Instrument">
              <b>{instrument.display}</b>
              <small>
                {instrument.base} / {instrument.quote}
                {#if perp}· {view.position.leverage}×{/if}
              </small>
            </span>
            <span class="cell" data-label="Side">
              <b class="side" class:long={view.position.side === 'long'} class:short={view.position.side === 'short'}>
                {view.position.side === 'long' ? 'Long' : 'Short'}
              </b>
            </span>
            <span class="cell num" data-label="Size">
              {quantity(view.position.qty, instrument.sizePrecision)} {instrument.base}
            </span>
            <span class="cell num" data-label="Entry">{price(view.position.entryPrice, decimals)}</span>
            <span class="cell num" data-label="Mark" title={`${priceSourceLabel(view.priceSource)} price`}>
              {price(view.markPrice, decimals)}
            </span>
            {#if perp}
              <span class="cell num" data-label="Liq. price">
                {view.position.liquidationPrice > 0
                  ? price(view.position.liquidationPrice, decimals)
                  : '—'}
                {#if view.position.liquidationPrice > 0}
                  <small>{signedPct(view.liquidationDistancePct, 1)}</small>
                {/if}
              </span>
              <span class="cell num" data-label="Margin">
                {money(view.position.initialMargin, currency)}
              </span>
            {/if}
            <span
              class="cell num pnl"
              class:up={view.unrealizedPnl > 0}
              class:down={view.unrealizedPnl < 0}
              data-label="uPnL"
            >
              {signedMoney(view.unrealizedPnl, currency)}
              <small>{signedPct(view.returnOnMargin * 100)}</small>
            </span>
            <span class="cell actions">
              <span class="close-group" role="group" aria-label="Close position">
                {#each [0.25, 0.5, 1] as fraction}
                  <button
                    type="button"
                    class="action"
                    data-testid="paper-close-position"
                    data-fraction={fraction}
                    aria-label={`Close ${Math.round(fraction * 100)}% of the ${instrument.display} position`}
                    onclick={() => closePosition(view, fraction)}
                  >
                    {Math.round(fraction * 100)}%
                  </button>
                {/each}
              </span>
              <button
                type="button"
                class="action"
                data-testid="paper-reverse-position"
                aria-label={`Reverse the ${instrument.display} position`}
                title="Reverse with a simulated market order"
                onclick={() => reversePosition(view)}
              >
                <ArrowLeftRight size={12} /> Reverse
              </button>
              <button
                type="button"
                class="action"
                class:active={editorFor === view.position.id}
                aria-expanded={editorFor === view.position.id}
                aria-label={`Edit take-profit and stop-loss for ${instrument.display}`}
                onclick={() => openEditor(view)}
              >
                TP/SL
              </button>
              {#if onModify}
                <button
                  type="button"
                  class="action"
                  aria-label={`Open the order ticket for ${instrument.display}`}
                  onclick={() => onModify(view)}
                >
                  Trade
                </button>
              {/if}
            </span>
          </div>

          {#if editorFor === view.position.id}
            <div class="edit" role="group" aria-label={`Protective orders for ${instrument.display}`}>
              <label class="field">
                <span>Take-profit trigger</span>
                <input
                  type="text"
                  inputmode="decimal"
                  aria-label="Take-profit trigger price"
                  placeholder={attachedFor(view.position.id, 'take-profit')?.triggerPrice
                    ? String(attachedFor(view.position.id, 'take-profit')?.triggerPrice)
                    : '—'}
                  value={tpText}
                  oninput={(event) => (tpText = event.currentTarget.value)}
                />
              </label>
              <label class="field">
                <span>Stop-loss trigger</span>
                <input
                  type="text"
                  inputmode="decimal"
                  aria-label="Stop-loss trigger price"
                  placeholder={attachedFor(view.position.id, 'stop-loss')?.triggerPrice
                    ? String(attachedFor(view.position.id, 'stop-loss')?.triggerPrice)
                    : '—'}
                  value={slText}
                  oninput={(event) => (slText = event.currentTarget.value)}
                />
              </label>
              <div class="edit-actions">
                <button type="button" class="action primary" onclick={() => saveProtective(view)}>
                  Save TP/SL
                </button>
                <button type="button" class="action" onclick={() => (editorFor = '')}>Cancel</button>
              </div>
              <p class="attached">
                {#if attachedFor(view.position.id, 'take-profit')}
                  <span>
                    TP {price(attachedFor(view.position.id, 'take-profit')?.triggerPrice ?? 0, decimals)} resting
                    <button
                      type="button"
                      class="remove"
                      aria-label="Remove take-profit order"
                      onclick={() => removeProtective(view, 'take-profit')}
                    >
                      <X size={11} />
                    </button>
                  </span>
                {/if}
                {#if attachedFor(view.position.id, 'stop-loss')}
                  <span>
                    SL {price(attachedFor(view.position.id, 'stop-loss')?.triggerPrice ?? 0, decimals)} resting
                    <button
                      type="button"
                      class="remove"
                      aria-label="Remove stop-loss order"
                      onclick={() => removeProtective(view, 'stop-loss')}
                    >
                      <X size={11} />
                    </button>
                  </span>
                {/if}
                <span class="note">Trigger orders fill only from later simulated candles or ticks.</span>
              </p>
            </div>
          {/if}

          {#if feedback && (feedback.key === view.position.id || feedback.key === instrument.key)}
            <p class="feedback" class:bad={!feedback.ok} role="status">{feedback.text}</p>
          {/if}
        </div>
      {/each}
    </div>
  {:else}
    <p class="empty-text">
      No open positions. Simulated fills from the Trade tab will appear here.
    </p>
  {/if}
</section>

<style>
  .positions {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    min-height: 0;
    padding: 8px;
    font-size: 12px;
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
      minmax(104px, 1.3fr) 52px minmax(84px, 0.9fr) minmax(68px, 0.75fr)
      minmax(68px, 0.75fr) minmax(92px, 1fr) minmax(160px, auto);
    gap: 4px;
    align-items: center;
    padding: 0 6px;
  }
  .head.perp,
  .row.perp {
    grid-template-columns:
      minmax(104px, 1.3fr) 52px minmax(84px, 0.9fr) minmax(68px, 0.75fr)
      minmax(68px, 0.75fr) minmax(92px, 0.95fr) minmax(78px, 0.8fr)
      minmax(96px, 1fr) minmax(160px, auto);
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
  .position {
    border-bottom: 1px solid var(--edge);
  }
  .row {
    min-height: 34px;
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
  .instrument b {
    font-weight: 500;
  }
  .instrument small {
    display: block;
    color: var(--dim);
    font-size: 9px;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .side {
    display: inline-block;
    min-width: 44px;
    text-align: center;
    border-radius: 3px;
    padding: 1px 4px;
    font-size: 10px;
    font-weight: 600;
  }
  .side.long {
    color: var(--up);
    background: rgba(82, 206, 170, 0.12);
  }
  .side.short {
    color: var(--down);
    background: rgba(235, 132, 148, 0.12);
  }
  .cell small {
    color: var(--dim);
    font-size: 9px;
    margin-inline-start: 3px;
  }
  .pnl small {
    display: block;
    font-size: 9px;
    margin: 0;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: center;
    gap: 3px;
  }
  .close-group {
    display: inline-flex;
    gap: 3px;
  }
  .action {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 2px 5px;
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .action:hover:not(:disabled) {
    border-color: var(--purple);
    color: var(--purple);
  }
  .action.active {
    border-color: var(--purple);
    color: var(--purple);
    background: var(--purple-bg);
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
    gap: 8px;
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
    width: 116px;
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
  .attached {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 10px;
    color: var(--muted);
    font-size: 11px;
  }
  .attached span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-variant-numeric: tabular-nums;
  }
  .attached .note {
    flex-basis: 100%;
    color: var(--dim);
    font-size: 10px;
  }
  .remove {
    display: inline-flex;
    align-items: center;
    padding: 1px;
    color: var(--dim);
    border-radius: 3px;
  }
  .remove:hover {
    color: var(--down);
  }
  .feedback {
    padding: 2px 6px 5px;
    font-size: 11px;
    color: var(--muted);
  }
  .feedback.bad {
    color: var(--down);
  }
  .empty-text {
    justify-content: center;
  }
  @container (max-width: 720px) {
    .head {
      display: none;
    }
    .row,
    .row.perp {
      display: block;
      padding: 6px;
    }
    .position {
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
    .cell.instrument,
    .cell.actions {
      display: flex;
      align-items: center;
      gap: 6px;
      text-align: left;
      white-space: normal;
    }
    .cell.instrument::before,
    .cell.actions::before {
      content: '';
    }
    .instrument small {
      display: inline;
    }
    .actions {
      justify-content: flex-start;
      padding-top: 4px;
    }
  }
</style>
