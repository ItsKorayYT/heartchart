<script lang="ts">
  /** Analytics panels for the (filtered) journal, rendered from pure SVG charts. */
  import type { GroupStats } from '../../lib/journal/types'
  import {
    journalFundingState,
    profitFactorDisplay,
    type JournalAnalyticsWithFunding,
  } from '../../lib/journal/analytics'
  import JournalChart from './JournalChart.svelte'
  import { duration, money, signedMoney, signedPct } from './format'

  let {
    analytics,
    empty,
    onclear,
  }: {
    analytics: JournalAnalyticsWithFunding
    empty: boolean
    onclear?: () => void
  } = $props()

  const sourceLabels: Record<string, string> = {
    manual: 'Manual',
    paper: 'Simulated (paper)',
    replay: 'Historical replay',
  }

  interface GroupTable {
    title: string
    rows: GroupStats[]
    label: (key: string) => string
  }

  const groupTables = $derived.by<GroupTable[]>(() => [
    { title: 'Performance by instrument', rows: analytics.byInstrument, label: (key) => key },
    { title: 'Performance by strategy', rows: analytics.byStrategy, label: (key) => key },
    { title: 'Performance by session (UTC exit)', rows: analytics.bySession, label: (key) => key },
    { title: 'Performance by weekday (UTC)', rows: analytics.byWeekday, label: (key) => key },
    {
      title: 'Source breakdown',
      rows: analytics.sourceBreakdown,
      label: (key) => sourceLabels[key] ?? key,
    },
  ])

  const equityValues = $derived(analytics.equity.map((point) => point.equity))
  const drawdownValues = $derived(analytics.drawdown.map((point) => point.pct))
  const monthlyValues = $derived(analytics.monthly.map((point) => point.netPnl))
  const monthlyLabels = $derived(analytics.monthly.map((point) => point.month))
  const breakEven = $derived(
    Math.max(0, analytics.totals.trades - analytics.totals.wins - analytics.totals.losses),
  )
  const distributionValues = $derived([
    analytics.totals.wins,
    analytics.totals.losses,
    breakEven,
  ])

  function percentLabel(value: number) {
    return Number.isFinite(value) ? `${value.toFixed(1)}%` : '—'
  }

  function valueLabel(value: number) {
    return Number.isFinite(value) ? value.toFixed(2) : '—'
  }

  function pnlClass(value: number) {
    return value > 0 ? 'up' : value < 0 ? 'down' : 'flat'
  }

  const totals = $derived(analytics.totals)
  // Never print the finite 999 sentinel as if it were a measured ratio.
  const profitFactor = $derived(profitFactorDisplay(totals))
  const funding = $derived(analytics.funding)
  const fundingState = $derived(journalFundingState(funding))
  const fundingTitle = $derived(
    fundingState === 'recorded'
      ? 'Sum of the funding payments recorded for these trades.'
      : fundingState === 'partial'
        ? `${funding.untracked} of ${totals.trades} trades have no recorded funding. ` +
          'Only recorded payments are summed; missing funding is unknown, not zero.'
        : 'No funding payment is recorded for these trades. Funding was not simulated or ' +
          'could not be imported, so it is unavailable rather than a zero cost.',
  )
</script>

<section class="analytics" data-testid="journal-analytics" aria-label="Journal analytics">
  {#if empty}
    <div class="empty" role="status">
      <h3>No trades match these filters</h3>
      <p>Adjust or clear the search and filters to see analytics.</p>
      {#if onclear}
        <button type="button" onclick={onclear}>Clear filters</button>
      {/if}
    </div>
  {:else}
    <div class="totals" aria-label="Journal totals">
      <div class="journal-metric"><small>Trades</small><b>{totals.trades}</b></div>
      <div class="journal-metric"><small>Win rate</small><b>{percentLabel(totals.winRate)}</b></div>
      <div class="journal-metric">
        <small>Net PnL</small>
        <b class={pnlClass(totals.netPnl)}>{signedMoney(totals.netPnl, '')}</b>
      </div>
      <div class="journal-metric"><small>Average PnL</small><b class={pnlClass(totals.averagePnl)}>{signedMoney(totals.averagePnl, '')}</b></div>
      <div class="journal-metric">
        <small>Profit factor</small>
        <b title={profitFactor.title} data-testid="journal-profit-factor">{profitFactor.text}</b>
      </div>
      <div class="journal-metric"><small>Average win</small><b class="up">{signedMoney(totals.averageWin, '')}</b></div>
      <div class="journal-metric"><small>Average loss</small><b class="down">{signedMoney(totals.averageLoss, '')}</b></div>
      <div class="journal-metric"><small>Fees paid</small><b>{money(totals.totalFees, '')}</b></div>
      <div class="journal-metric">
        <small>Funding</small>
        {#if fundingState === 'unavailable'}
          <b title={fundingTitle} data-testid="journal-funding">Unavailable</b>
        {:else}
          <b title={fundingTitle} data-testid="journal-funding"
            >{fundingState === 'partial' ? '≥ ' : ''}{money(funding.total, '')}</b
          >
        {/if}
      </div>
      <div class="journal-metric"><small>Average hold</small><b>{duration(totals.averageHoldMs)}</b></div>
      <div class="journal-metric"><small>Wins / losses</small><b>{totals.wins} / {totals.losses}</b></div>
    </div>

    <div class="charts">
      <section class="card" aria-label="Equity curve">
        <h4>Equity development</h4>
        <p class="sub">Cumulative realised PnL in exit-time order.</p>
        <JournalChart kind="equity" values={equityValues} label="Equity curve" format={valueLabel} />
      </section>
      <section class="card" aria-label="Drawdown curve">
        <h4>Drawdown</h4>
        <p class="sub">Percentage below the running equity peak.</p>
        <JournalChart
          kind="drawdown"
          values={drawdownValues}
          label="Drawdown curve"
          format={(value) => `${value.toFixed(1)}%`}
        />
      </section>
      <section class="card" aria-label="Monthly net PnL">
        <h4>Monthly net PnL</h4>
        <p class="sub">Realised PnL grouped by UTC exit month.</p>
        <JournalChart kind="bars" values={monthlyValues} labels={monthlyLabels} label="Monthly net PnL" format={valueLabel} />
      </section>
      <section class="card" aria-label="Win/loss distribution">
        <h4>Win / loss distribution</h4>
        <p class="sub">Trade outcomes; break-even trades are counted separately.</p>
        <JournalChart
          kind="distribution"
          values={distributionValues}
          labels={['Wins', 'Losses', 'Break-even']}
          label="Win/loss distribution"
          format={(value) => String(Math.round(value))}
        />
      </section>
    </div>

    <div class="splits">
      <section class="card" aria-label="Long versus short">
        <h4>Long vs short</h4>
        <div class="split-grid">
          <div class="split">
            <span class="split-title long">Long</span>
            <span>{analytics.longVsShort.long.trades} trades</span>
            <span>Win {percentLabel(analytics.longVsShort.long.winRate)}</span>
            <b class={pnlClass(analytics.longVsShort.long.netPnl)}>{signedMoney(analytics.longVsShort.long.netPnl, '')}</b>
          </div>
          <div class="split">
            <span class="split-title short">Short</span>
            <span>{analytics.longVsShort.short.trades} trades</span>
            <span>Win {percentLabel(analytics.longVsShort.short.winRate)}</span>
            <b class={pnlClass(analytics.longVsShort.short.netPnl)}>{signedMoney(analytics.longVsShort.short.netPnl, '')}</b>
          </div>
        </div>
      </section>

      <section class="card" aria-label="Streaks">
        <h4>Streaks</h4>
        <div class="split-grid">
          <div class="split">
            <span class="split-title">Best win streak</span>
            <b>{analytics.streaks.maxWins}</b>
          </div>
          <div class="split">
            <span class="split-title">Worst loss streak</span>
            <b>{analytics.streaks.maxLosses}</b>
          </div>
          <div class="split">
            <span class="split-title">Current streak</span>
            <b>
              {analytics.streaks.current === 'none'
                ? '—'
                : `${analytics.streaks.current === 'win' ? 'Win' : 'Loss'} × ${analytics.streaks.currentLength}`}
            </b>
          </div>
        </div>
      </section>

      <section class="card" aria-label="Trade frequency">
        <h4>Trade frequency</h4>
        <div class="split-grid">
          <div class="split">
            <span class="split-title">Per week</span>
            <b>{analytics.frequency.perWeek.toFixed(2)}</b>
          </div>
          <div class="split">
            <span class="split-title">Per month</span>
            <b>{analytics.frequency.perMonth.toFixed(2)}</b>
          </div>
          <div class="split">
            <span class="split-title">Average hold</span>
            <b>{duration(analytics.frequency.averageHoldMs)}</b>
          </div>
        </div>
      </section>
    </div>

    <div class="groups">
      {#each groupTables as table (table.title)}
        <section class="card table-card" aria-label={table.title}>
          <h4>{table.title}</h4>
          {#if table.rows.length}
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Bucket</th>
                    <th scope="col">Trades</th>
                    <th scope="col">Win rate</th>
                    <th scope="col">Net PnL</th>
                    <th scope="col">Avg PnL</th>
                  </tr>
                </thead>
                <tbody>
                  {#each table.rows as row (row.key)}
                    <tr>
                      <td>{table.label(row.key)}</td>
                      <td class="num">{row.trades}</td>
                      <td class="num">{percentLabel(row.winRate)}</td>
                      <td class={`num ${pnlClass(row.netPnl)}`}>{signedMoney(row.netPnl, '')}</td>
                      <td class={`num ${pnlClass(row.averagePnl)}`}>{signedMoney(row.averagePnl, '')}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {:else}
            <p class="sub">No completed trades in this grouping.</p>
          {/if}
        </section>
      {/each}
    </div>

    <section class="card" aria-label="Monthly breakdown">
      <h4>Monthly breakdown</h4>
      {#if analytics.monthly.length}
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Month (UTC)</th>
                <th scope="col">Trades</th>
                <th scope="col">Net PnL</th>
                <th scope="col">Win rate</th>
              </tr>
            </thead>
            <tbody>
              {#each analytics.monthly as row (row.month)}
                <tr>
                  <td>{row.month}</td>
                  <td class="num">{row.trades}</td>
                  <td class={`num ${pnlClass(row.netPnl)}`}>{signedMoney(row.netPnl, '')}</td>
                  <td class="num">{percentLabel(row.winRate)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else}
        <p class="sub">No monthly data for the current filters.</p>
      {/if}
    </section>

    <p class="note">
      Analytics use the filtered trades. Sessions and weekdays are bucketed in UTC; percentages
      are win rates (0–100). PnL is shown without a currency because manual entries are not tied
      to one account.
    </p>
    {#if fundingState !== 'recorded'}
      <p class="note" data-testid="journal-funding-note">
        Funding is summed only from recorded funding payments. {funding.untracked} trade{funding
          .untracked === 1
          ? ''
          : 's'} have no funding record; that funding is unknown, not zero.
      </p>
    {/if}
  {/if}
</section>

<style>
  .analytics {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 10px 12px 16px;
    font-size: 12px;
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(104px, 1fr));
    gap: 5px;
  }
  .journal-metric {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 7px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
    min-width: 0;
  }
  .journal-metric small {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .journal-metric b {
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .charts {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 7px;
  }
  .splits {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 7px;
  }
  .groups {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 7px;
  }
  .card {
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 8px;
    background: var(--panel);
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .table-card {
    overflow: hidden;
  }
  h4 {
    font-size: 10px;
    font-weight: 600;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .sub {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.45;
  }
  .split-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .split {
    flex: 1 1 90px;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding: 5px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    color: var(--muted);
  }
  .split-title {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .split-title.long {
    color: var(--up);
  }
  .split-title.short {
    color: var(--down);
  }
  .split b {
    color: inherit;
    font-size: 13px;
  }
  .table-wrap {
    overflow: auto;
    max-height: 260px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--layer);
    color: var(--dim);
    font-size: 9px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    text-align: left;
    padding: 4px 5px;
    border-block-end: 1px solid var(--edge);
    white-space: nowrap;
  }
  td {
    padding: 4px 5px;
    border-block-end: 1px solid var(--edge);
    color: var(--muted);
  }
  td.num {
    text-align: right;
  }
  .up {
    color: var(--up);
  }
  .down {
    color: var(--down);
  }
  .flat {
    color: var(--muted);
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 18px 6px;
    color: var(--muted);
  }
  .empty h3 {
    font-size: 13px;
    color: var(--fg, inherit);
  }
  .empty p {
    font-size: 11px;
    color: var(--dim);
  }
  .empty button,
  .note {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.5;
  }
  .empty button {
    min-height: 27px;
    padding: 3px 10px;
    border: 1px solid rgba(182, 167, 255, 0.5);
    border-radius: 4px;
    background: var(--purple-bg);
    color: var(--purple);
    font-size: 11px;
  }
  @media (max-width: 760px) {
    .charts,
    .splits,
    .groups {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
