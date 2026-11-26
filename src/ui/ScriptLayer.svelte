<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import type { Chart } from 'klinecharts'
  import { candleEnd, type ReplayCursor } from '../lib/replay'
  import type { Interval } from '../lib/market'
  import type { AnalyticsMetric, AnalyticsPoint } from '../lib/analytics'
  import type { Instrument } from '../lib/exchanges/types'
  import { chartId, type ScriptInstance } from '../lib/script/library'
  import { compile } from '../lib/script/compiler'
  import { displayScript, removeScriptIndicators } from '../lib/script/chart'
  import { loadRequestedSeries } from '../lib/script/market-requests'
  import type { ScriptBar } from '../lib/script/runtime'
  import type { RequestedSeries } from '../lib/script/market-series'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import { ScriptRunner } from '../lib/script/runner'
  import { limits } from '../lib/script/syntax'
  import { liveScriptAlert, type ScriptAlertState } from '../lib/script/live-alerts'

  let {
    chart,
    hub,
    rawData,
    instances,
    instrument,
    timeframe,
    replay,
    revision,
    now,
    connected,
    ready,
    volumeAvailable,
    observations,
    heights,
    panelHeight,
    edit,
    toggle,
    notify,
  }: {
    chart: Chart
    hub: ExchangeHub
    rawData: () => readonly ScriptBar[]
    instances: ScriptInstance[]
    instrument: Instrument
    timeframe: Interval
    replay?: ReplayCursor
    revision: number
    now: number
    connected: boolean
    ready: boolean
    volumeAvailable: boolean
    observations: Partial<Record<AnalyticsMetric, AnalyticsPoint[]>>
    heights: Record<string, number>
    panelHeight: number
    edit: (id: string) => void
    toggle: (id: string) => void
    notify: (instance: ScriptInstance, id: string, title: string, message: string, bar: number) => void
  } = $props()

  const runner = new ScriptRunner()
  const alertStates = new Map<string, ScriptAlertState>()
  let errors = $state.raw<Record<string, string>>({})
  let pending = $state(false)
  const definitions = $derived(
    instances.map((instance) => ({ instance, program: compile(instance.version.source) })),
  )
  const selection = $derived(instrument.key + '/' + timeframe + '/' + (replay?.revision ?? 'live'))
  let lastSelection = ''
  let lastStreamAvailable = false
  const confirmedTimestamp = $derived.by(() => {
    void revision
    const until = replay?.through ?? now
    const rows = rawData()
    let i = rows.length - 1
    while (i >= 0 && candleEnd(rows[i].timestamp, timeframe) > until) i--
    return rows[i]?.timestamp
  })
  const provisional = $derived.by(() => {
    void revision
    return !replay && ready && confirmedTimestamp !== rawData().at(-1)?.timestamp
  })
  const requested = $derived(definitions.flatMap(({ program }) => program.requests))
  const marketWindow = $derived.by(() => {
    if (!requested.length || !ready) return ''
    void revision
    const bars = rawData()
    const first = bars[Math.max(0, bars.length - limits.bars)]
    const last = bars.at(-1)
    if (!first || !last) return ''
    const through = Math.min(replay?.through ?? now, candleEnd(last.timestamp, timeframe))
    return JSON.stringify([
      selection,
      first.timestamp,
      last.timestamp,
      Math.floor(through / 60000),
      requested,
    ])
  })
  let marketData = $state.raw<{
    window: string
    selection: string
    series: Record<string, RequestedSeries>
  }>()
  $effect(() => {
    const window = marketWindow
    if (!window) return
    const selected = selection,
      key = instrument.key,
      frame = timeframe,
      feed = hub,
      descriptors = requested
    const snapshot = untrack(() => ({
      bars: rawData().slice(-limits.bars),
      through: replay?.through ?? now,
    }))
    const controller = new AbortController()
    void loadRequestedSeries(
      feed,
      descriptors,
      key,
      frame,
      snapshot.bars,
      snapshot.through,
      controller.signal,
    )
      .then((series) => {
        if (!controller.signal.aborted) marketData = { window, selection: selected, series }
      })
      .catch(() => {})
    return () => controller.abort()
  })
  let lastRequest = ''
  let loadedObservations: typeof observations | undefined

  $effect(() => {
    const c = chart,
      selected = selection,
      canAlert = !replay && connected && ready
    if (lastSelection !== selected || !ready) {
      removeScriptIndicators(c)
      alertStates.clear()
      errors = {}
      lastSelection = selected
      lastRequest = ''
    }
    const { funding, interest } = observations
    const external = marketData?.selection === selected ? marketData : undefined
    const externalReady = external?.window === marketWindow
    if (loadedObservations !== observations) {
      loadedObservations = observations
      alertStates.clear()
      lastRequest = ''
    }
    if (lastStreamAvailable !== canAlert) {
      alertStates.clear()
      lastStreamAvailable = canAlert
      lastRequest = ''
    }
    const desired = definitions.filter(
      ({ instance }) => instance.visible || instance.alerts.some((rule) => rule.enabled),
    )
    removeScriptIndicators(
      c,
      new Set(
        desired.filter(({ instance }) => instance.visible).map(({ instance }) => chartId(instance.id)),
      ),
    )
    if (!ready || !desired.length) {
      pending = false
      return
    }
    void revision
    const confirmed = confirmedTimestamp
    const rows = rawData()
    const last = rows.at(-1)
    if (!last) {
      pending = false
      return
    }
    const frame = timeframe,
      market = instrument
    const jobs = desired.map(({ instance }) => ({
      id: instance.id,
      source: instance.version.source,
      inputs: { ...instance.inputs },
    }))
    const requestKey = JSON.stringify([
      rows.length,
      rows[0].timestamp,
      last,
      confirmed,
      volumeAvailable,
      external?.window,
      desired.map(({ instance }) => instance),
    ])
    if (requestKey === lastRequest) return
    const controller = new AbortController()
    pending = true
    const timer = setTimeout(async () => {
      const cutoff = untrack(() => replay?.through)
      const clock = cutoff ?? Date.now()
      const bars = rawData()
        .slice(-limits.bars)
        .filter((bar) => cutoff === undefined || candleEnd(bar.timestamp, frame) <= cutoff)
      let count = bars.length
      while (count && (confirmed === undefined || bars[count - 1].timestamp > confirmed)) count--
      try {
        const results = await runner.run(
          {
            jobs,
            bars,
            stream: selected,
            context: {
              symbol: market.symbol,
              exchange: market.exchange,
              market_type: market.type,
              timeframe: frame,
              marketKey: market.key,
              quote: market.quote,
              tick_size: market.tickSize > 0 ? market.tickSize : undefined,
              quantity_precision: market.sizePrecision >= 0 ? market.sizePrecision : undefined,
              asOf: clock,
              requested: external?.series,
              volumeAvailable,
              confirmedCount: count,
              funding,
              interest,
              evaluatedAt:
                funding || interest
                  ? bars.map((bar) => Math.min(clock, candleEnd(bar.timestamp, frame)))
                  : undefined,
            },
          },
          controller.signal,
        )
        if (controller.signal.aborted) return
        const next: Record<string, string> = {}
        for (const item of results) {
          const { instance, program } = desired.find(({ instance }) => instance.id === item.id)!
          if ('diagnostic' in item) {
            next[item.id] = item.diagnostic.message
            c.removeIndicator({ id: chartId(item.id) })
            continue
          }
          const height = untrack(() =>
            Math.min(window.innerHeight / 2, heights[chartId(instance.id)] ?? panelHeight),
          )
          displayScript(c, instance, program.title, program.overlay, bars, item.result, height)
          if (canAlert && (!program.requests.length || externalReady))
            for (const rule of instance.alerts) {
              if (!rule.enabled) continue
              const current = untrack(() =>
                instances.find((row) => row.id === item.id)?.alerts.find((row) => row.id === rule.id),
              )
              if (!current?.enabled) continue
              const output = item.result.alerts.find((entry) => entry.title === rule.title)
              const index = (rule.provisional ? item.result.length : item.result.confirmedCount) - 1
              if (!output || index < 0) continue
              const bar = bars[index].timestamp,
                clock = Date.now()
              const key = JSON.stringify([
                instance.id,
                instance.version.id,
                rule.id,
                rule.created,
                instance.inputs,
              ])
              const verdict = liveScriptAlert(
                rule,
                market.key,
                alertStates.get(key),
                !!output.matches[index],
                bar,
                rule.provisional ? clock : candleEnd(bar, frame),
                clock,
              )
              alertStates.set(key, verdict.state)
              if (verdict.triggered)
                notify(instance, rule.id, output.title, rule.message || output.message, bar)
            }
        }
        lastRequest = requestKey
        errors = next
      } catch (error) {
        if (controller.signal.aborted) return
        lastRequest = requestKey
        errors = Object.fromEntries(
          jobs.map(({ id }) => [id, error instanceof Error ? error.message : String(error)]),
        )
        removeScriptIndicators(c)
      } finally {
        if (!controller.signal.aborted) pending = false
      }
    }, 65)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  })

  onDestroy(() => {
    runner.close()
    removeScriptIndicators(chart)
  })
</script>

{#if definitions.length}
  <div class="script-legend" aria-label="Script indicators" aria-busy={pending}>
    {#each definitions as { instance, program } (instance.id)}
      <span class:muted={!instance.visible}>
        <button
          type="button"
          onclick={() => edit(instance.id)}
          title={errors[instance.id] ?? 'Script settings'}>{program.title}</button
        >
        <button
          type="button"
          class="eye"
          aria-label={(instance.visible ? 'Hide ' : 'Show ') + program.title}
          onclick={() => toggle(instance.id)}>{instance.visible ? '◉' : '○'}</button
        >
        {#if errors[instance.id]}<small role="status">{errors[instance.id]}</small>{/if}
      </span>
    {/each}
    {#if provisional}<small class="provisional">Latest bar provisional</small>{/if}
  </div>
{/if}

<style>
  .script-legend {
    position: absolute;
    right: 64px;
    top: 7px;
    display: flex;
    flex-wrap: wrap;
    justify-content: end;
    gap: 4px;
    max-width: calc(100% - 100px);
    z-index: 3;
    pointer-events: none;
  }
  .script-legend span {
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: 5px;
    display: inline-flex;
    align-items: center;
    pointer-events: auto;
  }
  .script-legend button {
    background: transparent;
    border: 0;
    padding: 4px 6px;
    color: var(--user-accent, var(--purple));
    font-size: 10px;
  }
  .script-legend .eye {
    opacity: 0.7;
  }
  .script-legend small {
    color: var(--negative, #ef8498);
    max-width: 180px;
  }
  .script-legend .provisional {
    color: var(--muted);
    align-self: center;
    font-size: 10px;
  }
  .muted {
    opacity: 0.6;
  }
  @media (max-width: 700px) {
    .script-legend {
      top: 47px;
      right: 56px;
    }
  }
</style>
