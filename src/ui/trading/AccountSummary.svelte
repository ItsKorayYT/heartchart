<script lang="ts">
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import EquitySparkline from './EquitySparkline.svelte'
  import { isFiniteValue, money, signedMoney, signedPct } from './format'

  let { desk }: { desk: TradingDesk } = $props()

  const account = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const snapshot = $derived.by(() => {
    void desk.revision
    return desk.snapshot()
  })
  const fills = $derived.by(() => {
    void desk.revision
    return desk.fills()
  })
  const equity = $derived.by(() => {
    void desk.revision
    return desk.equity()
  })

  const currency = $derived(account?.currency ?? 'USD')
  const mode = $derived(account?.mode ?? 'perp')

  const closingFills = $derived(fills.filter((fill) => fill.kind !== 'entry'))
  const wins = $derived(closingFills.filter((fill) => fill.realizedPnl > 0))
  const losses = $derived(closingFills.filter((fill) => fill.realizedPnl < 0))
  const winRate = $derived(
    closingFills.length ? (wins.length / closingFills.length) * 100 : Number.NaN,
  )
  const avgWin = $derived(
    wins.length ? wins.reduce((total, fill) => total + fill.realizedPnl, 0) / wins.length : Number.NaN,
  )
  const avgLoss = $derived(
    losses.length
      ? losses.reduce((total, fill) => total + fill.realizedPnl, 0) / losses.length
      : Number.NaN,
  )

  const marginRatio = $derived(snapshot?.marginRatio)
  const ratio = $derived(isFiniteValue(marginRatio) ? Math.max(0, Math.min(1, marginRatio)) : 0)
  const ratioText = $derived(isFiniteValue(marginRatio) ? `${(ratio * 100).toFixed(1)}%` : '—')
  const up = $derived((snapshot?.netPnl ?? 0) >= 0)
  const startingBalance = $derived(account?.startingBalance ?? Number.NaN)
</script>

<section class="summary" aria-label="Account performance">
  <header class="head">
    <h3>Account performance</h3>
    <span class="badge">Simulated account</span>
    <span class="currency">{currency} · {mode === 'perp' ? 'Perpetual' : 'Spot'}</span>
  </header>

  <div class="grid">
    <div class="cell">
      <span>Starting balance</span>
      <b>{money(startingBalance, currency)}</b>
    </div>
    <div class="cell">
      <span>Balance</span>
      <b>{money(snapshot?.balance, currency)}</b>
    </div>
    <div class="cell">
      <span>Equity</span>
      <b>{money(snapshot?.equity, currency)}</b>
    </div>
    <div class="cell">
      <span>Available</span>
      <b>{money(snapshot?.available, currency)}</b>
    </div>
    <div class="cell">
      <span>Reserved margin</span>
      <b>{money(snapshot?.reservedMargin, currency)}</b>
      <small>positions {money(snapshot?.positionMargin, currency)} · orders {money(snapshot?.orderMargin, currency)}</small>
    </div>
    <div class="cell">
      <span>Unrealized PnL</span>
      <b class:up={(snapshot?.unrealizedPnl ?? 0) > 0} class:down={(snapshot?.unrealizedPnl ?? 0) < 0}
        >{signedMoney(snapshot?.unrealizedPnl, currency)}</b
      >
    </div>
    <div class="cell">
      <span>Realized PnL</span>
      <b class:up={(snapshot?.realizedPnl ?? 0) > 0} class:down={(snapshot?.realizedPnl ?? 0) < 0}
        >{signedMoney(snapshot?.realizedPnl, currency)}</b
      >
    </div>
    <div class="cell">
      <span>Fees paid</span>
      <b>{money(snapshot?.fees, currency, 4)}</b>
    </div>
    <div
      class="cell"
      title="Funding is charged only from verified funding observations. Live paper trading receives no funding data, so 0 here means 'not simulated', not 'free'."
    >
      <span>Funding paid</span>
      <b class:up={(snapshot?.funding ?? 0) < 0} class:down={(snapshot?.funding ?? 0) > 0}
        >{signedMoney(snapshot?.funding, currency, 4)}</b
      >
    </div>
    {#if (snapshot?.insuranceAbsorbed ?? 0) > 0}
      <div
        class="cell"
        title="A loss larger than a position's isolated margin. The simulated insurance fund absorbed it; the wallet did not pay it."
      >
        <span>Insurance absorbed</span>
        <b>{money(snapshot?.insuranceAbsorbed, currency, 4)}</b>
      </div>
    {/if}
    <div class="cell wide">
      <span>Net PnL</span>
      <b class:up={(snapshot?.netPnl ?? 0) > 0} class:down={(snapshot?.netPnl ?? 0) < 0}
        >{signedMoney(snapshot?.netPnl, currency)}
        <small>{signedPct(snapshot?.netPnlPct)}</small></b
      >
    </div>
  </div>

  <section class="curve" aria-label="Equity curve">
    <div class="section-head">
      <h4>Equity curve</h4>
      <span>{equity.length} sample{equity.length === 1 ? '' : 's'}</span>
    </div>
    <EquitySparkline points={equity} width={260} height={44} up={up} />
    <div class="curve-foot">
      <span>First {money(equity[0]?.equity, currency)}</span>
      <span>Now {money(equity.at(-1)?.equity ?? snapshot?.equity, currency)}</span>
    </div>
  </section>

  <section class="margin" aria-label="Margin usage">
    <div class="section-head">
      <h4>Margin available</h4>
      <span>{ratioText}</span>
    </div>
    <div
      class="bar"
      class:low={ratio < 0.25}
      role="img"
      aria-label={`Free margin ${ratioText} of equity`}
    >
      <i style:width={`${Math.round(ratio * 100)}%`}></i>
    </div>
    <div class="curve-foot">
      <span>Positions {money(snapshot?.positionMargin, currency)}</span>
      <span>Open orders {money(snapshot?.orderMargin, currency)}</span>
    </div>
    {#if snapshot?.marginCall}
      <p class="warning" role="status">
        Reserved margin is above half of equity. Closing positions is required to free margin.
      </p>
    {/if}
  </section>

  <div class="stats">
    <div>
      <span>Trades</span>
      <b>{closingFills.length}</b>
    </div>
    <div>
      <span>Win rate</span>
      <b>{isFiniteValue(winRate) ? `${winRate.toFixed(1)}%` : '—'}</b>
    </div>
    <div>
      <span>Average win</span>
      <b class="up">{signedMoney(avgWin, currency)}</b>
    </div>
    <div>
      <span>Average loss</span>
      <b class="down">{signedMoney(avgLoss, currency)}</b>
    </div>
  </div>
</section>

<style>
  .summary {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
    font-size: 12px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .head h3 {
    font-size: 12px;
    font-weight: 600;
  }
  .badge {
    border: 1px solid rgba(182, 167, 255, 0.45);
    background: var(--purple-bg);
    color: var(--purple);
    border-radius: 3px;
    padding: 1px 5px;
    font-size: 9px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .currency {
    color: var(--muted);
    font-size: 11px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    background: var(--edge);
    overflow: hidden;
  }
  .cell {
    display: grid;
    gap: 2px;
    padding: 5px 7px;
    background: var(--panel);
  }
  .cell span {
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cell b {
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .cell b small {
    color: var(--muted);
    font-size: 10px;
    margin-inline-start: 3px;
  }
  .cell > small {
    color: var(--dim);
    font-size: 10px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cell.wide {
    grid-column: 1 / -1;
  }
  .curve,
  .margin {
    display: grid;
    gap: 4px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 6px 8px;
  }
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .section-head h4 {
    margin: 0;
    font-size: 10px;
    font-weight: 550;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .section-head span {
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .curve :global(.equity-sparkline) {
    max-width: 100%;
  }
  .curve-foot {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 4px 10px;
    color: var(--muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .bar {
    height: 6px;
    border-radius: 3px;
    background: var(--layer);
    overflow: hidden;
  }
  .bar i {
    display: block;
    height: 100%;
    background: var(--purple);
    border-radius: 3px;
    transition: width 0.15s;
  }
  .bar.low i {
    background: var(--down);
  }
  .warning {
    color: var(--down);
    font-size: 11px;
    line-height: 1.4;
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    background: var(--edge);
    overflow: hidden;
  }
  .stats > div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 7px;
    background: var(--panel);
  }
  .stats span {
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .stats b {
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  @container (max-width: 360px) {
    .grid,
    .stats {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
