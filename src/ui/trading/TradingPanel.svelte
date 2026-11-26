<script lang="ts">
  import { Crosshair, Settings2, X } from '@lucide/svelte'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import type { Instrument, MarketStats } from '../../lib/exchanges/types'
  import OrderTicket from './OrderTicket.svelte'
  import PositionsTable from './PositionsTable.svelte'
  import OrdersTable from './OrdersTable.svelte'
  import HistoryTable from './HistoryTable.svelte'
  import AccountSummary from './AccountSummary.svelte'
  import AccountManager from './AccountManager.svelte'
  import { money, signedMoney } from './format'

  let {
    desk,
    instrument,
    stats,
    replay = false,
    mobile = false,
    onClose,
    onRequestChartLevel,
    onFocusChart,
  }: {
    desk: TradingDesk
    instrument?: Instrument
    stats?: MarketStats
    replay?: boolean
    mobile?: boolean
    onClose?: () => void
    onRequestChartLevel?: (level: { kind: 'entry' | 'stop' | 'target'; price: number }) => void
    onFocusChart?: () => void
  } = $props()

  type Tab = 'trade' | 'positions' | 'orders' | 'history' | 'account'
  let tab = $state<Tab>('trade')

  const account = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const snapshot = $derived.by(() => {
    void desk.revision
    return desk.snapshot()
  })
  const positions = $derived.by(() => {
    void desk.revision
    return desk.positions()
  })
  const openOrders = $derived.by(() => {
    void desk.revision
    const orders = account?.state.orders ?? []
    return orders.filter((order) => order.status === 'open').length
  })
  const currency = $derived(account?.currency ?? 'USD')
  const mode = $derived(account?.mode ?? 'perp')

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'trade', label: 'Trade', count: 0 },
    { id: 'positions', label: 'Positions', count: 0 },
    { id: 'orders', label: 'Orders', count: 0 },
    { id: 'history', label: 'History', count: 0 },
    { id: 'account', label: 'Account', count: 0 },
  ]
  const counts = $derived<Record<Tab, number>>({
    trade: 0,
    positions: positions.length,
    orders: openOrders,
    history: 0,
    account: 0,
  })

  $effect(() => {
    if (!desk.loaded) desk.load()
  })
</script>

<section
  class="panel"
  class:mobile
  aria-label="Paper trading"
  data-testid="paper-trading-panel"
>
  <header class="head">
    <div class="identity">
      <strong>Paper trading</strong>
      <span class="badge">Paper · Simulated</span>
      {#if account?.kind === 'replay'}
        <span class="badge replay">Replay practice</span>
      {/if}
    </div>
    <div class="head-actions">
      <label class="account-select">
        <span class="sr">Paper account</span>
        <select
          aria-label="Paper account"
          value={desk.activeId}
          onchange={(event) => desk.selectAccount(event.currentTarget.value)}
        >
          {#each desk.accounts as row (row.id)}
            <option value={row.id}>{row.name}</option>
          {/each}
        </select>
      </label>
      {#if onFocusChart}
        <button
          type="button"
          class="icon"
          aria-label="Focus chart"
          title="Focus chart"
          onclick={onFocusChart}
        >
          <Crosshair size={15} />
        </button>
      {/if}
      <button
        type="button"
        class="icon"
        aria-label="Paper trading account settings"
        title="Account and simulation settings"
        onclick={() => (tab = 'account')}
      >
        <Settings2 size={15} />
      </button>
      {#if onClose}
        <button
          type="button"
          class="icon"
          aria-label="Close paper trading panel"
          title="Close paper trading panel"
          onclick={onClose}
        >
          <X size={16} />
        </button>
      {/if}
    </div>
  </header>

  <div class="tabs" role="group" aria-label="Paper trading views">
    {#each tabs as item (item.id)}
      {@const count = counts[item.id]}
      <button
        type="button"
        class="tab"
        class:active={tab === item.id}
        aria-pressed={tab === item.id}
        onclick={() => (tab = item.id)}
      >
        {item.label}
        {#if count > 0}<small>{count}</small>{/if}
      </button>
    {/each}
  </div>

  <div class="content">
    {#if tab === 'trade'}
      <div class="trade-tab">
        <OrderTicket {desk} {instrument} {stats} {replay} {onRequestChartLevel} />
        <p class="disclosure">Simulated fills · no orders are sent to any exchange</p>
      </div>
    {:else if tab === 'positions'}
      <PositionsTable {desk} onModify={() => (tab = 'trade')} />
    {:else if tab === 'orders'}
      <OrdersTable {desk} {instrument} />
    {:else if tab === 'history'}
      <HistoryTable {desk} />
    {:else}
      <div class="account-tab">
        <AccountSummary {desk} />
        <AccountManager {desk} />
      </div>
    {/if}
  </div>

  <footer class="strip" aria-label="Account summary">
    <div class="strip-item">
      <span>Equity</span>
      <b>{money(snapshot?.equity, currency)}</b>
    </div>
    <div class="strip-item">
      <span>uPnL</span>
      <b
        class:up={(snapshot?.unrealizedPnl ?? 0) > 0}
        class:down={(snapshot?.unrealizedPnl ?? 0) < 0}
      >
        {signedMoney(snapshot?.unrealizedPnl, currency)}
      </b>
    </div>
    <div class="strip-item">
      <span>Available</span>
      <b>{money(snapshot?.available, currency)}</b>
    </div>
    <div class="strip-item">
      <span>{mode === 'perp' ? 'Margin' : 'Reserved'}</span>
      <b>{money(snapshot?.reservedMargin, currency)}</b>
    </div>
  </footer>
</section>

<style>
  .panel {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    min-width: 0;
    background: var(--panel);
    border-top: 1px solid var(--edge);
    font-size: 12px;
    overflow: hidden;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border-bottom: 1px solid var(--edge);
    flex: none;
  }
  .identity {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .identity strong {
    font-size: 13px;
    font-weight: 650;
    letter-spacing: -0.2px;
    white-space: nowrap;
  }
  .badge {
    border: 1px solid rgba(182, 167, 255, 0.5);
    background: var(--purple-bg);
    color: var(--purple);
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 9px;
    font-weight: 600;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .badge.replay {
    border-color: rgba(82, 206, 170, 0.5);
    background: rgba(82, 206, 170, 0.12);
    color: var(--up);
  }
  .head-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-inline-start: auto;
  }
  .account-select {
    display: inline-flex;
    min-width: 0;
  }
  .account-select select {
    max-width: 150px;
    min-height: 25px;
    padding: 1px 5px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
    color: inherit;
    font-size: 11px;
  }
  .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 25px;
    height: 25px;
    border-radius: 4px;
    border: 1px solid transparent;
    color: var(--muted);
  }
  .icon:hover:not(:disabled) {
    border-color: var(--edge);
    color: var(--purple);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .tabs {
    display: flex;
    gap: 2px;
    padding: 0 6px;
    border-bottom: 1px solid var(--edge);
    flex: none;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tab {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    padding: 7px 8px 6px;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }
  .tab.active {
    color: var(--purple);
    font-weight: 550;
  }
  .tab.active::after {
    content: '';
    position: absolute;
    left: 6px;
    right: 6px;
    bottom: -1px;
    height: 2px;
    background: var(--purple);
    border-radius: 1px;
  }
  .tab small {
    min-width: 15px;
    padding: 0 3px;
    border-radius: 7px;
    background: var(--layer);
    color: var(--muted);
    font-size: 9px;
    line-height: 14px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .tab.active small {
    background: var(--purple-bg);
    color: var(--purple);
  }
  .content {
    flex: 1;
    min-height: 0;
    overflow: auto;
    scrollbar-width: thin;
    scrollbar-color: #34313e transparent;
  }
  .trade-tab {
    display: flex;
    flex-direction: column;
  }
  .disclosure {
    padding: 0 8px 9px;
    color: var(--dim);
    font-size: 10px;
    line-height: 1.45;
  }
  .account-tab {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .strip {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1px;
    border-top: 1px solid var(--edge);
    background: var(--edge);
    flex: none;
  }
  .strip-item {
    display: grid;
    gap: 1px;
    padding: 4px 7px;
    background: var(--bg);
    min-width: 0;
  }
  .strip-item span {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .strip-item b {
    font-size: 11px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .panel.mobile .head {
    padding: 4px 6px;
  }
  .panel.mobile .account-select select {
    max-width: 110px;
  }
  @container (max-width: 340px) {
    .strip {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .identity strong {
      font-size: 12px;
    }
  }
  @media (max-width: 700px) {
    .panel.mobile .strip {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
</style>
