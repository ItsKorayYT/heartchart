<script lang="ts">
  /**
   * Backtest result report: headline metric cards, SVG charts, the sortable
   * trade table and the full disclosure lists.
   *
   * The report renders whatever the engine produced, verbatim. Nothing is
   * recomputed for display except the metric labels, and no number is invented:
   * a metric that the engine could not compute honestly shows `n/a`.
   */
  import { price } from '../../lib/market'
  import type { Candle } from '../../lib/market'
  import { backtestAssumptions } from '../../lib/backtest/types'
  import type { BacktestResult, StrategyConfig, TradeExitReason } from '../../lib/backtest/types'
  import { isLegacySimulation, simulationEngineVersion } from '../../lib/trading/types'
  import { describeGroup } from '../../lib/backtest/strategy'
  import { dateTimeLabel, duration, emptyValue, money, quantity, signedMoney, signedPct } from './format'
  import BacktestChart from './BacktestChart.svelte'
  import ResultChart from './ResultChart.svelte'

  let {
    result,
    bars = [],
    strategy,
  }: {
    result: BacktestResult
    /** Candles for the price chart with trade markers; optional for saved runs. */
    bars?: Candle[]
    strategy?: StrategyConfig
  } = $props()

  /** Long tables are capped in the DOM; the result object keeps every trade. */
  const maxTableRows = 500

  const currency = $derived(result.currency)
  const metrics = $derived(result.metrics)

  function amount(value: number, digits = 2) {
    return money(value, currency, digits)
  }

  const exitReasonLabels: Record<TradeExitReason, string> = {
    signal: 'Signal',
    'stop-loss': 'Stop loss',
    'take-profit': 'Take profit',
    liquidation: 'Liquidation',
    'end-of-data': 'End of data',
  }

  function profitFactorText(value: number) {
    if (!Number.isFinite(value)) return emptyValue
    if (metrics.profitFactorNoLoss || value >= 999) return '∞'
    return value.toFixed(2)
  }

  /** Accepted states written before the correctness fixes are labelled, not rewritten. */
  const legacy = $derived(isLegacySimulation({ engineVersion: result.engineVersion }))
  const fundingState = $derived(
    result.fundingSimulated === true
      ? 'simulated'
      : result.fundingSimulated === false
        ? 'not-simulated'
        : 'unknown',
  )

  const ratioHint = $derived(
    metrics.ratiosUnavailable
      ? 'Not enough completed trades (or no downside deviation) to annualise this ratio honestly; it is shown as n/a instead of a made-up number.'
      : 'Annualised per-trade return using the documented average-holding-time approximation.',
  )

  interface Card {
    label: string
    value: string
    tone?: 'up' | 'down' | 'muted'
    title?: string
  }

  const cards = $derived.by(() => {
    const list: Card[] = [
      { label: 'Starting equity', value: amount(metrics.startingEquity) },
      { label: 'Ending equity', value: amount(metrics.endingEquity) },
      {
        label: 'Net profit',
        value: signedMoney(metrics.netProfit, currency),
        tone: metrics.netProfit > 0 ? 'up' : metrics.netProfit < 0 ? 'down' : 'muted',
      },
      {
        label: 'Return',
        value: signedPct(metrics.returnPct),
        tone: metrics.returnPct > 0 ? 'up' : metrics.returnPct < 0 ? 'down' : 'muted',
      },
      { label: 'Trades', value: String(metrics.totalTrades) },
      {
        label: 'Win rate',
        value: `${metrics.winRate.toFixed(1)}%`,
        title: `${metrics.wins} wins · ${metrics.losses} losses · ${metrics.breakEven} break-even`,
      },
      {
        label: 'Profit factor',
        value: profitFactorText(metrics.profitFactor),
        tone: metrics.profitFactorNoLoss || metrics.profitFactor >= 1 ? 'up' : metrics.profitFactor > 0 ? 'down' : 'muted',
        title: metrics.profitFactorNoLoss
          ? 'Gross profit with no losing trades: the ratio is mathematically unbounded, shown as ∞ rather than a finite number.'
          : 'Gross profit divided by gross loss; n/a when there were neither profits nor losses.',
      },
      {
        label: 'Max drawdown',
        value: `${metrics.maxDrawdownPct.toFixed(2)}%`,
        tone: 'down',
        title: `Absolute peak-to-trough drawdown: ${amount(metrics.maxDrawdown)}`,
      },
      { label: 'Average win', value: signedMoney(metrics.averageWin, currency), tone: 'up' },
      { label: 'Average loss', value: signedMoney(metrics.averageLoss, currency), tone: 'down' },
      {
        label: 'Avg trade duration',
        value: metrics.averageTradeDurationMs > 0 ? duration(metrics.averageTradeDurationMs) : emptyValue,
      },
      {
        label: 'Sharpe',
        value: metrics.ratiosUnavailable ? 'n/a' : metrics.sharpe.toFixed(2),
        tone: metrics.ratiosUnavailable ? 'muted' : undefined,
        title: ratioHint,
      },
      {
        label: 'Sortino',
        value: metrics.ratiosUnavailable ? 'n/a' : metrics.sortino.toFixed(2),
        tone: metrics.ratiosUnavailable ? 'muted' : undefined,
        title: ratioHint,
      },
      { label: 'Total fees', value: amount(metrics.totalFees) },
      {
        label: 'Total funding',
        value: fundingState === 'simulated' ? amount(metrics.totalFunding) : 'n/a',
        tone: fundingState === 'simulated' ? undefined : 'muted',
        title:
          fundingState === 'simulated'
            ? 'Funding charged from verified historical funding points supplied for this run.'
            : fundingState === 'not-simulated'
              ? 'No verified funding history was supplied, so funding was NOT simulated. A zero would not mean funding was free.'
              : 'This saved result predates explicit funding provenance, so funding cannot be labelled honestly.',
      },
      { label: 'Exposure', value: `${metrics.exposurePct.toFixed(1)}%`, title: 'Share of simulated candles with an open position.' },
      {
        label: 'Long trades / PnL',
        value: `${metrics.longTrades} · ${signedMoney(metrics.longPnl, currency)}`,
        tone: metrics.longPnl > 0 ? 'up' : metrics.longPnl < 0 ? 'down' : 'muted',
      },
      {
        label: 'Short trades / PnL',
        value: `${metrics.shortTrades} · ${signedMoney(metrics.shortPnl, currency)}`,
        tone: metrics.shortPnl > 0 ? 'up' : metrics.shortPnl < 0 ? 'down' : 'muted',
      },
    ]
    return list
  })

  const equityPoints = $derived(result.equity.map((point) => ({ time: point.time, value: point.equity })))
  const drawdownPoints = $derived(result.drawdown.map((point) => ({ time: point.time, value: point.pct })))
  const monthlyBuckets = $derived(
    result.monthlyReturns.map((entry) => ({ label: entry.month, value: entry.returnPct })),
  )
  const distributionBuckets = $derived(
    result.returnDistribution.map((entry) => ({ label: entry.bucket, value: entry.count })),
  )

  const rangeText = $derived(
    `${new Date(result.from).toISOString().slice(0, 10)} → ${new Date(result.to).toISOString().slice(0, 10)} UTC`,
  )

  const entrySummary = $derived(strategy ? describeGroup(strategy.entry) : '')
  const exitSummary = $derived(strategy ? describeGroup(strategy.exit) : '')

  // -- trade table ----------------------------------------------------------

  type SortKey = 'entryTime' | 'exitTime' | 'pnl' | 'pnlPct' | 'durationMs'
  let sortKey = $state<SortKey>('entryTime')
  let sortDirection = $state<'asc' | 'desc'>('desc')

  function sortBy(key: SortKey) {
    if (sortKey === key) sortDirection = sortDirection === 'asc' ? 'desc' : 'asc'
    else {
      sortKey = key
      sortDirection = 'desc'
    }
  }

  function sortIndicator(key: SortKey) {
    if (sortKey !== key) return ''
    return sortDirection === 'asc' ? ' ▲' : ' ▼'
  }

  const sortedTrades = $derived.by(() => {
    const copy = [...result.trades]
    const factor = sortDirection === 'asc' ? 1 : -1
    copy.sort((left, right) => factor * ((left[sortKey] as number) - (right[sortKey] as number)))
    return copy
  })

  const tableRows = $derived(sortedTrades.slice(0, maxTableRows))
  const tableCapped = $derived(sortedTrades.length > maxTableRows)
</script>

<div class="report">
  <header class="report-head">
    <div>
      <h3>{result.strategyName}</h3>
      <p>
        <span>{result.instrumentDisplay || result.instrumentKey}</span>
        <span class="sep">·</span>
        <span>{result.interval}</span>
        <span class="sep">·</span>
        <span>{rangeText}</span>
        <span class="sep">·</span>
        <span>{result.bars.toLocaleString('en-US')} bars</span>
        <span class="sep">·</span>
        <span>{currency}</span>
      </p>
      {#if strategy && (entrySummary || exitSummary)}
        <p class="rules">
          <span class="tag">Entry</span>{entrySummary}
          <span class="tag">Exit</span>{exitSummary || 'no signal exit (stop/target or end of data only)'}
        </p>
      {/if}
    </div>
    <div class="headline" class:up={metrics.netProfit > 0} class:down={metrics.netProfit < 0}>
      <strong>{signedPct(metrics.returnPct)}</strong>
      <span>{signedMoney(metrics.netProfit, currency)}</span>
    </div>
  </header>

  {#if result.status === 'invalid'}
    <p class="notice invalid" role="alert" data-testid="invalid-backtest">
      <strong>Not simulated.</strong>
      {result.invalidReason ?? 'This configuration cannot be simulated honestly.'}
    </p>
  {:else if legacy}
    <p class="notice legacy" role="status" data-testid="legacy-backtest">
      <strong>Legacy engine result.</strong>
      This run was produced by simulation engine v{result.engineVersion ?? 1}, before the correctness fixes
      (take-profit trigger direction, isolated-margin loss cap, liquidation precedence, limit-price bounds).
      Its numbers may be unreliable. Rerun the strategy with the current engine v{simulationEngineVersion} to compare.
    </p>
  {/if}

  <section class="cards" aria-label="Headline metrics">
    {#each cards as card (card.label)}
      <div class="card" title={card.title ?? card.label}>
        <span class="label">{card.label}</span>
        <span class="value" class:up={card.tone === 'up'} class:down={card.tone === 'down'} class:muted={card.tone === 'muted'}>
          {card.value}
        </span>
      </div>
    {/each}
  </section>

  <section class="charts" aria-label="Result charts">
    <div class="chart-block wide">
      <h4>Equity curve</h4>
      <ResultChart
        mode="area"
        tone="equity"
        points={equityPoints}
        baseline={metrics.startingEquity}
        height={190}
        ariaLabel="Equity curve from starting to ending equity"
      />
    </div>
    <div class="chart-block">
      <h4>Drawdown</h4>
      <ResultChart
        mode="area"
        tone="drawdown"
        points={drawdownPoints}
        baseline={0}
        height={140}
        formatValue={(value) => `${value.toFixed(2)}%`}
        ariaLabel="Drawdown percentage below the running equity peak"
      />
    </div>
    <div class="chart-block">
      <h4>Monthly returns</h4>
      <ResultChart
        mode="bars"
        buckets={monthlyBuckets}
        height={140}
        formatValue={(value) => `${value.toFixed(2)}%`}
        ariaLabel="Monthly return percentage bars"
      />
    </div>
    <div class="chart-block">
      <h4>Trade return distribution</h4>
      <ResultChart
        mode="bars"
        buckets={distributionBuckets}
        height={140}
        formatValue={(value) => `${value} trades`}
        ariaLabel="Histogram of trade returns"
      />
    </div>
    <div class="chart-block wide">
      <h4>Price with trade markers</h4>
      {#if bars.length}
        <BacktestChart {bars} trades={result.trades} height={220} ariaLabel="Price chart with entry and exit trade markers" />
      {:else}
        <p class="hint">Reload candles for this result to see the price chart with trade markers.</p>
      {/if}
    </div>
  </section>

  <section class="trades" aria-label="Trade history">
    <h4>
      Trades
      <span class="count">{result.trades.length.toLocaleString('en-US')}</span>
      {#if tableCapped}<span class="hint">Showing the first {maxTableRows} sorted rows of {result.trades.length}.</span>{/if}
    </h4>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Side</th>
            <th><button onclick={() => sortBy('entryTime')}>Entry time{sortIndicator('entryTime')}</button></th>
            <th><button onclick={() => sortBy('exitTime')}>Exit time{sortIndicator('exitTime')}</button></th>
            <th class="num">Entry</th>
            <th class="num">Exit</th>
            <th class="num">Qty</th>
            <th class="num">Notional</th>
            <th class="num"><button onclick={() => sortBy('pnl')}>PnL{sortIndicator('pnl')}</button></th>
            <th class="num"><button onclick={() => sortBy('pnlPct')}>PnL %{sortIndicator('pnlPct')}</button></th>
            <th class="num">Fees</th>
            <th class="num">Funding</th>
            <th class="num"><button onclick={() => sortBy('durationMs')}>Duration{sortIndicator('durationMs')}</button></th>
            <th>Exit reason</th>
            <th class="num">MAE %</th>
            <th class="num">MFE %</th>
          </tr>
        </thead>
        <tbody>
          {#each tableRows as trade, index (trade.id)}
            <tr>
              <td class="dim">{index + 1}</td>
              <td class:up={trade.side === 'long'} class:down={trade.side === 'short'}>{trade.side}</td>
              <td class="mono">{dateTimeLabel(trade.entryTime)}</td>
              <td class="mono">{dateTimeLabel(trade.exitTime)}</td>
              <td class="num mono">{price(trade.entryPrice)}</td>
              <td class="num mono">{price(trade.exitPrice)}</td>
              <td class="num mono">{quantity(trade.qty, 8)}</td>
              <td class="num mono">{amount(trade.notional)}</td>
              <td class="num mono" class:up={trade.pnl > 0} class:down={trade.pnl < 0}>{signedMoney(trade.pnl, currency)}</td>
              <td class="num mono" class:up={trade.pnlPct > 0} class:down={trade.pnlPct < 0}>{signedPct(trade.pnlPct)}</td>
              <td class="num mono">{amount(trade.fees)}</td>
              <td class="num mono">{amount(trade.funding)}</td>
              <td class="num mono">{duration(trade.durationMs)}</td>
              <td>{exitReasonLabels[trade.exitReason]}</td>
              <td class="num mono" class:down={trade.maePct < 0}>{signedPct(trade.maePct)}</td>
              <td class="num mono" class:up={trade.mfePct > 0}>{signedPct(trade.mfePct)}</td>
            </tr>
          {:else}
            <tr><td class="empty" colspan="16">No trades were simulated for this run.</td></tr>
          {/each}
        </tbody>
      </table>
    </div>
  </section>

  <section class="disclosures" aria-label="Warnings and assumptions">
    <details class="warnings" open={result.warnings.length > 0}>
      <summary>Warnings ({result.warnings.length})</summary>
      {#if result.warnings.length}
        <ul>
          {#each result.warnings as warning, index (index)}<li>{warning}</li>{/each}
        </ul>
      {:else}
        <p class="hint">The engine reported no data warnings for this run.</p>
      {/if}
    </details>
    <details>
      <summary>Simulation assumptions ({result.assumptions.length})</summary>
      <ul>
        {#each result.assumptions as assumption, index (index)}<li>{assumption}</li>{/each}
      </ul>
    </details>
    <details>
      <summary>Documented model assumptions ({backtestAssumptions.length})</summary>
      <ul>
        {#each backtestAssumptions as assumption, index (index)}<li>{assumption}</li>{/each}
      </ul>
    </details>
  </section>

  <p class="disclaimer">
    Simulated historical results. Not investment advice. Fills use the documented candle-based assumptions.
  </p>
</div>

<style>
  .report {
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-width: 0;
    font-size: 12px;
  }
  .notice {
    margin: 0;
    padding: 9px 11px;
    border-radius: 6px;
    line-height: 1.45;
    font-size: 11.5px;
  }
  .notice.legacy {
    color: #d7c48a;
    background: #2b2517;
    border: 1px solid #4a3f22;
  }
  .notice.invalid {
    color: #f0a9a9;
    background: #2c1818;
    border: 1px solid #5a2a2a;
  }
  .report-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 12px;
    flex-wrap: wrap;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--edge);
  }
  .report-head h3 {
    margin: 0 0 4px;
    font-size: 15px;
    font-weight: 600;
    letter-spacing: -0.2px;
  }
  .report-head p {
    margin: 0;
    color: var(--muted);
    font: 11px var(--mono);
    font-variant-numeric: tabular-nums;
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    align-items: center;
  }
  .report-head .sep {
    color: var(--edge);
  }
  .report-head .rules {
    margin-top: 6px;
    color: var(--dim);
    font: 11px var(--mono);
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    align-items: baseline;
  }
  .tag {
    padding: 1px 4px;
    border: 1px solid var(--edge);
    border-radius: 3px;
    color: var(--purple);
    background: var(--purple-bg);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }
  .headline {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .headline strong {
    font: 600 20px var(--mono);
    color: var(--muted);
  }
  .headline.up strong {
    color: var(--up);
  }
  .headline.down strong {
    color: var(--down);
  }
  .headline span {
    font: 11px var(--mono);
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
    gap: 6px;
  }
  .card {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding: 7px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
  }
  .card .label {
    color: var(--dim);
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .card .value {
    font: 12px var(--mono);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .charts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }
  .chart-block {
    min-width: 0;
  }
  .chart-block.wide {
    grid-column: 1 / -1;
  }
  .chart-block h4,
  .trades h4 {
    margin: 0 0 5px;
    color: var(--muted);
    font-size: 11px;
    font-weight: 550;
    display: flex;
    gap: 6px;
    align-items: baseline;
  }
  .count {
    color: var(--dim);
    font: 10px var(--mono);
  }
  .hint {
    margin: 0;
    color: var(--dim);
    font-size: 11px;
  }
  .table-wrap {
    max-height: 340px;
    overflow: auto;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  th,
  td {
    padding: 4px 7px;
    text-align: left;
    border-bottom: 1px solid var(--edge);
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--layer);
    color: var(--dim);
    font-size: 9.5px;
    font-weight: 550;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  thead th button {
    color: inherit;
    font: inherit;
    text-transform: inherit;
    letter-spacing: inherit;
    padding: 0;
  }
  thead th button:hover {
    color: var(--purple);
  }
  tbody tr:hover {
    background: color-mix(in srgb, var(--layer) 60%, transparent);
  }
  .num {
    text-align: right;
  }
  .mono {
    font-family: var(--mono);
  }
  .dim {
    color: var(--dim);
  }
  .up {
    color: var(--up);
  }
  .down {
    color: var(--down);
  }
  .muted {
    color: var(--muted);
  }
  .empty {
    padding: 18px;
    text-align: center;
    color: var(--dim);
  }
  .disclosures {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .disclosures details {
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
    padding: 6px 9px;
  }
  .disclosures summary {
    cursor: pointer;
    color: var(--muted);
    font-size: 11px;
    font-weight: 550;
  }
  .disclosures details.warnings summary {
    color: var(--down);
  }
  .disclosures ul {
    margin: 6px 0 2px;
    padding-left: 18px;
    color: var(--dim);
    font-size: 11px;
    line-height: 1.45;
  }
  .disclaimer {
    margin: 0;
    padding: 7px 9px;
    border: 1px dashed var(--edge);
    border-radius: 4px;
    color: var(--dim);
    font-size: 10.5px;
  }
  @media (max-width: 640px) {
    .charts {
      grid-template-columns: minmax(0, 1fr);
    }
    .chart-block.wide {
      grid-column: auto;
    }
    .cards {
      grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
    }
  }
</style>
