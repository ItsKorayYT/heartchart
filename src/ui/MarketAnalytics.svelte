<script lang="ts">
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import type { Instrument, MarketStats } from '../lib/exchanges/types'
  import { exchangeLabel } from '../lib/exchanges/identity'
  import { compact, percent } from '../lib/market'
  import {
    analyticsTitles, analyticsWindow, fundingChange8h, type AnalyticsMetric,
    type AnalyticsPoint, type WorkspaceAnalytics,
  } from '../lib/analytics'
  import AnalyticsPlot from './AnalyticsPlot.svelte'

  let { instrument, stats, hub, settings, update }: {
    instrument?: Instrument
    stats?: MarketStats
    hub?: ExchangeHub
    settings: WorkspaceAnalytics
    update: (value: WorkspaceAnalytics) => void
  } = $props()
  type Series = { loading: boolean; points: AnalyticsPoint[]; error?: string }
  const metrics: AnalyticsMetric[] = ['funding', 'interest']
  let days = $state(7), retry = $state(0)
  let results = $state.raw<Partial<Record<AnalyticsMetric, Series>>>({})
  const eligible = $derived(instrument?.type === 'perp' && !instrument.synthetic)
  const fundingPeriod = $derived(stats?.fundingIntervalHours ?? instrument?.fundingIntervalHours)
  const validNext = $derived(stats?.nextFundingAt !== undefined && stats.nextFundingAt > Date.now() ? stats.nextFundingAt : undefined)
  const formatFunding = (value: number) => (value * 100).toFixed(5) + '%'
  const formatInterest = (value: number) => compact(value) + ' ' + (instrument?.base ?? '')
  const dateLabel = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'

  $effect(() => {
    const key = instrument?.key
    const range = analyticsWindow(days)
    void retry
    results = {}
    const source = hub
    if (!key || !eligible || !source) return
    const controller = new AbortController()
    results = Object.fromEntries(metrics.filter((metric) => source.supportsAnalytics(key, metric))
      .map((metric) => [metric, { loading: true, points: [] }]))
    for (const metric of metrics) {
      if (!source.supportsAnalytics(key, metric)) continue
      void source.analyticsHistory(key, metric, range, controller.signal).then((points) => {
        if (!controller.signal.aborted) results = { ...results, [metric]: { loading: false, points } }
      }).catch((error: unknown) => {
        if (!controller.signal.aborted)
          results = { ...results, [metric]: { loading: false, points: [],
            error: error instanceof Error ? error.message : 'History request failed.' } }
      })
    }
    return () => controller.abort()
  })
</script>

<div class="market-analytics">
  {#if !eligible || !instrument}
    <p>Funding and open interest apply to directly tradable perpetual markets.</p>
  {:else}
    <div class="analytics-heading">
      <div><strong>{instrument.display} · {exchangeLabel(instrument.exchange)}</strong><small>Perpetual market</small></div>
      <select aria-label="Analytics history range" bind:value={days}>
        <option value={1}>Last 24 hours</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option>
      </select>
    </div>
    <div class="live-values" aria-label="Current perpetual statistics">
      <div><small>Current funding</small><b>{stats?.fundingRate === undefined ? '—' : formatFunding(stats.fundingRate)}</b>
        <small>{fundingPeriod ? 'Per ' + fundingPeriod + 'h' : 'Settlement interval unavailable'}</small></div>
      <div><small>Next funding</small><b>{validNext ? dateLabel(validNext) : '—'}</b></div>
      <div><small>Current open interest</small><b>{stats?.openInterest === undefined ? '—' : formatInterest(stats.openInterest)}</b>
        {#if stats?.openInterestContracts !== undefined}<small>{compact(stats.openInterestContracts)} contracts</small>{/if}
        {#if stats?.openInterestUsd !== undefined}<small>{compact(stats.openInterestUsd)} USD reported</small>
        {:else if stats?.openInterestValue !== undefined}<small>{compact(stats.openInterestValue)} {instrument.quote} notional</small>{/if}</div>
    </div>
    {#each metrics as metric}
      {@const result = results[metric]}
      {@const points = result?.points ?? []}
      {@const start = points[0]?.value}
      {@const latest = points.at(-1)}
      {@const previous = points.at(-2)}
      {@const fundingDelta = metric === 'funding' ? fundingChange8h(points) : undefined}
      <section aria-label={'Historical ' + analyticsTitles[metric].toLowerCase()}>
        <header><h3>Historical {analyticsTitles[metric].toLowerCase()}</h3>
          {#if hub?.supportsAnalytics(instrument.key, metric)}<label><input type="checkbox" checked={settings[metric] === true}
            disabled={!settings[metric] && !points.length}
            onchange={(event) => update({ ...settings, [metric]: event.currentTarget.checked })} />
            Show {analyticsTitles[metric].toLowerCase()} pane</label>{/if}</header>
        {#if !hub?.supportsAnalytics(instrument.key, metric)}<p>This venue does not provide public history for this market.</p>
        {:else if result?.loading}<p role="status">Loading venue history…</p>
        {:else if result?.error}<p role="status">
          {instrument.exchange === 'okx' && metric === 'interest' && result.error.includes('unreachable')
            ? 'OKX open interest history could not be read from this browser. Current open interest remains available.'
            : result.error}
          <button onclick={() => retry++}>Retry</button>
        </p>
        {:else if latest}
          <AnalyticsPlot {points} label={metric === 'funding' ? 'Settled rates (%)' : 'Open interest (' + instrument.base + ')'}
            format={metric === 'funding' ? formatFunding : formatInterest} />
          {#if metric === 'funding'}
            <p>Last settled {formatFunding(latest.value)} · {fundingDelta === undefined ? '8h-equivalent change unavailable' : '8h-equivalent change ' + fundingDelta.toFixed(5) + ' pp'}</p>
          {:else}
            <p>Latest {formatInterest(latest.value)}
              {#if points.length > 1 && start && previous}
                · Period change {percent((latest.value / start - 1) * 100)}
              {/if}
              {#if latest.contracts !== undefined} · {compact(latest.contracts)} contracts{/if}
              {#if latest.usdValue !== undefined} · {compact(latest.usdValue)} USD reported
              {:else if latest.quoteValue !== undefined} · {compact(latest.quoteValue)} {instrument.quote} reported{/if}
            </p>
          {/if}
        {:else}<p>No samples returned for this date range.</p>{/if}
      </section>
    {/each}
  {/if}
</div>

<style>
  .market-analytics { min-height: 0; overflow: auto; padding: 12px; }
  .analytics-heading, section header { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 7px; }
  .analytics-heading small { display: block; }
  select, button { background: var(--panel); color: inherit; border: 1px solid var(--edge); border-radius: 4px; padding: 4px 7px; }
  .live-values { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin-block: 10px; }
  .live-values > div { display: grid; align-content: start; gap: 3px; padding: 6px; border: 1px solid var(--edge); border-radius: 4px; }
  .live-values b { overflow-wrap: anywhere; }
  section { border-top: 1px solid var(--edge); padding-block: 6px; }
  section h3 { margin: 3px 0 6px; }
  small, p { color: var(--muted); }
  @media (max-width: 520px) { .live-values { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
