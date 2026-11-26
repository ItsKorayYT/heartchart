<script lang="ts">
  import { decimalsFromStep, price } from '../../lib/market'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import type { Fill, InstrumentSnapshot } from '../../lib/trading/types'
  import { dateTimeLabel, feeRoleLabel, money, quantity, signedMoney } from './format'

  let { desk }: { desk: TradingDesk } = $props()

  const account = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const currency = $derived(account?.currency ?? 'USD')
  const mode = $derived(account?.mode ?? 'perp')
  const fills = $derived.by(() => {
    void desk.revision
    return desk.fills()
  })
  const instruments = $derived.by(() => {
    void desk.revision
    const source = account?.state.instruments ?? {}
    const map = new Map<string, InstrumentSnapshot>()
    for (const [key, snapshot] of Object.entries(source)) map.set(key, snapshot)
    return map
  })

  let instrumentFilter = $state('')
  let kindFilter = $state('')
  let sideFilter = $state('')
  const kinds: Fill['kind'][] = ['entry', 'exit', 'reduce', 'reverse', 'liquidation']

  const filtered = $derived.by(() => {
    const needle = instrumentFilter.trim().toLowerCase()
    return fills.filter((fill) => {
      if (kindFilter && fill.kind !== kindFilter) return false
      if (sideFilter && fill.side !== sideFilter) return false
      if (!needle) return true
      const label = instruments.get(fill.marketKey)?.display ?? fill.marketKey
      return `${label} ${fill.marketKey}`.toLowerCase().includes(needle)
    })
  })

  const totalFees = $derived(filtered.reduce((total, fill) => total + fill.fee, 0))
  const totalRealized = $derived(filtered.reduce((total, fill) => total + fill.realizedPnl, 0))

  function kindLabel(kind: Fill['kind']) {
    if (kind === 'entry') return 'Entry'
    if (kind === 'exit') return 'Exit'
    if (kind === 'reduce') return 'Reduce'
    if (kind === 'reverse') return 'Reverse'
    return 'Liquidation'
  }

  function sideLabel(side: Fill['side']) {
    return side === 'buy' ? 'Buy' : 'Sell'
  }

  function displayFor(fill: Fill) {
    return instruments.get(fill.marketKey)?.display ?? fill.marketKey
  }

  function decimalsFor(fill: Fill) {
    const snapshot = instruments.get(fill.marketKey)
    if (!snapshot) return 2
    if (snapshot.pricePrecision >= 0) return snapshot.pricePrecision
    return decimalsFromStep(snapshot.tickSize)
  }

  function precisionFor(fill: Fill) {
    return instruments.get(fill.marketKey)?.sizePrecision ?? 8
  }
</script>

<section class="history" data-testid="paper-history" aria-label="Fill history">
  <div class="toolbar">
    <input
      type="text"
      class="filter"
      placeholder="Filter instrument"
      aria-label="Filter fills by instrument"
      value={instrumentFilter}
      oninput={(event) => (instrumentFilter = event.currentTarget.value)}
    />
    <label class="filter-field">
      <span>Kind</span>
      <select
        aria-label="Filter fills by kind"
        value={kindFilter}
        onchange={(event) => (kindFilter = event.currentTarget.value)}
      >
        <option value="">All kinds</option>
        {#each kinds as kind}
          <option value={kind}>{kindLabel(kind)}</option>
        {/each}
      </select>
    </label>
    <label class="filter-field">
      <span>Side</span>
      <select
        aria-label="Filter fills by side"
        value={sideFilter}
        onchange={(event) => (sideFilter = event.currentTarget.value)}
      >
        <option value="">Both sides</option>
        <option value="buy">Buy</option>
        <option value="sell">Sell</option>
      </select>
    </label>
  </div>

  <p class="totals" aria-live="polite">
    <span>{filtered.length} of {fills.length} fills</span>
    <span>Fees <b>{money(totalFees, currency, 4)}</b></span>
    <span>
      Realized
      <b class:up={totalRealized > 0} class:down={totalRealized < 0}
        >{signedMoney(totalRealized, currency, 4)}</b
      >
    </span>
  </p>

  {#if filtered.length}
    <div class="scroll">
      <div class="head" aria-hidden="true">
        <span>Time</span>
        <span>Instrument</span>
        <span>Side</span>
        <span class="right">Price</span>
        <span class="right">Qty</span>
        <span class="right">Notional</span>
        <span class="right">Fee</span>
        <span>Kind</span>
        <span class="right">Realized</span>
      </div>
      {#each filtered as fill (fill.id)}
        <div class="row">
          <span class="cell time" data-label="Time" title={dateTimeLabel(fill.time)}
            >{dateTimeLabel(fill.time)}</span
          >
          <span class="cell instrument" data-label="Instrument" title={fill.marketKey}
            >{displayFor(fill)}</span
          >
          <span class="cell" data-label="Side">
            <b class="side" class:buy={fill.side === 'buy'} class:sell={fill.side === 'sell'}
              >{sideLabel(fill.side)}</b
            >
          </span>
          <span class="cell num" data-label="Price">{price(fill.price, decimalsFor(fill))}</span>
          <span class="cell num" data-label="Qty"
            >{quantity(fill.qty, precisionFor(fill))}
            {instruments.get(fill.marketKey)?.base ?? ''}</span
          >
          <span class="cell num" data-label="Notional">{money(fill.notional, currency)}</span>
          <span class="cell num fee" data-label="Fee"
            >{money(fill.fee, currency, 4)} <small>{feeRoleLabel(fill.feeRole)}</small></span
          >
          <span class="cell kind" data-label="Kind">{kindLabel(fill.kind)}</span>
          <span
            class="cell num realized"
            class:up={fill.realizedPnl > 0}
            class:down={fill.realizedPnl < 0}
            data-label="Realized">{signedMoney(fill.realizedPnl, currency, 4)}</span
          >
        </div>
      {/each}
    </div>
  {:else}
    <p class="empty-text">
      {fills.length
        ? 'No fills match these filters.'
        : mode === 'spot'
          ? 'No fills yet. Simulated spot executions will appear here.'
          : 'No fills yet. Simulated perpetual executions will appear here.'}
    </p>
  {/if}
</section>

<style>
  .history {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    min-height: 0;
    gap: 6px;
    padding: 8px;
    font-size: 12px;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: center;
  }
  .filter {
    flex: 1 1 130px;
    min-width: 0;
  }
  input,
  select {
    min-height: 26px;
    padding: 2px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    color: inherit;
    font-size: 12px;
  }
  .filter-field {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  .totals {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    color: var(--muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .totals b {
    font-weight: 500;
  }
  .scroll {
    overflow: auto;
    min-height: 0;
    scrollbar-width: thin;
    scrollbar-color: #34313e transparent;
  }
  .head,
  .row {
    display: grid;
    grid-template-columns:
      132px minmax(84px, 1.3fr) 42px minmax(62px, 0.8fr) minmax(66px, 0.9fr)
      minmax(74px, 0.9fr) 92px 66px 84px;
    align-items: center;
    gap: 4px;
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
  .row {
    min-height: 27px;
    border-bottom: 1px solid var(--edge);
    font-variant-numeric: tabular-nums;
  }
  .row:hover {
    background: rgba(182, 167, 255, 0.05);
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
  .time {
    color: var(--muted);
    font-size: 11px;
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
  .fee small {
    color: var(--dim);
    font-size: 9px;
    margin-inline-start: 2px;
  }
  .kind {
    color: var(--muted);
    font-size: 11px;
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
      border: 1px solid var(--edge);
      border-radius: 5px;
      margin-bottom: 6px;
    }
    .cell {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      white-space: nowrap;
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
    .cell.time::before {
      content: 'Time';
    }
  }
</style>
