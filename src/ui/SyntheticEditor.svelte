<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { ChartLine, Plus } from '@lucide/svelte'
  import MarketPicker from './MarketPicker.svelte'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import { exchangeLabel, marketLabel, parseMarketKey } from '../lib/exchanges/identity'
  import type { Instrument } from '../lib/exchanges/types'
  import { candleEnd } from '../lib/replay'
  import {
    syntheticLabel, syntheticOperations, type SyntheticDefinition, type SyntheticOperation,
  } from '../lib/synthetics'

  let { markets, definitions, hub, current, create, select, remove, inUse }: {
    markets: Instrument[]
    definitions: SyntheticDefinition[]
    hub?: ExchangeHub
    current: string
    create: (definition: SyntheticDefinition) => void
    select: (key: string) => void
    remove: (key: string) => void
    inUse: Set<string>
  } = $props()
  let a = $state(untrack(() => parseMarketKey(current) ? current : ''))
  let b = $state(''), name = $state('')
  let operation = $state<SyntheticOperation>('ratio')
  let busy = $state(false), message = $state('')
  let request: AbortController | undefined
  const marketMap = $derived(new Map(markets.map((m) => [m.key, m])))
  const first = $derived(marketMap.get(a)), second = $derived(marketMap.get(b))
  onDestroy(() => request?.abort())
  async function submit(event: SubmitEvent) {
    event.preventDefault()
    message = ''
    if (!hub || !first || !second || a === b) {
      message = 'Choose two different markets.'
      return
    }
    const definition: SyntheticDefinition = {
      key: 'synthetic:' + crypto.randomUUID(), name: name.trim(), a, b, operation,
    }
    if (operation === 'relative') {
      const controller = new AbortController()
      const end = Date.now(), start = end - 7 * 86400000
      request = controller
      busy = true
      try {
        const [left, right] = await Promise.all([
          hub.candles(a, '1h', start, end, 170, controller.signal),
          hub.candles(b, '1h', start, end, 170, controller.signal),
        ])
        if (controller.signal.aborted) return
        const prices = new Map(right.candles.map((bar) => [bar.timestamp, bar.close]))
        for (const bar of left.candles) {
          const match = prices.get(bar.timestamp)
          const through = candleEnd(bar.timestamp, '1h')
          if (match && bar.close > 0 && through <= end) {
            definition.anchor = { through, ratio: bar.close / match }
            break
          }
        }
        if (!definition.anchor) {
          message = 'No aligned hourly closes were available for the performance baseline.'
          return
        }
      } catch {
        if (!controller.signal.aborted) message = 'Could not load both markets for the performance baseline.'
        return
      } finally {
        busy = false
      }
    }
    create(definition)
  }
</script>

<div class="synthetic-editor">
  <form onsubmit={submit} aria-label="Synthetic instrument editor">
    <div class="legs">
      <MarketPicker label="Market A" {markets} bind:value={a} />
      <MarketPicker label="Market B" {markets} bind:value={b} />
    </div>
    <label>Operation
      <select bind:value={operation}>
        {#each Object.entries(syntheticOperations) as [key, text]}<option value={key}>{text}</option>{/each}
      </select>
    </label>
    <label>Instrument name<input bind:value={name} maxlength="60" placeholder="Optional" /></label>
    {#if first && second && first.quote !== second.quote}
      <small>Prices use their original quotes ({first.quote} and {second.quote}). No currency conversion is applied.</small>
    {/if}
    {#if operation === 'relative'}<small>The first matching hourly close in the past week sets the persistent baseline.</small>{/if}
    <small>Only matched close prices are charted. Synthetic instruments have no trading volume.</small>
    {#if message}<p role="alert">{message}</p>{/if}
    <button type="submit" class="primary" disabled={busy}><Plus size={15} />{busy ? 'Loading baseline…' : 'Save and open chart'}</button>
  </form>
  <h3>Saved instruments</h3>
  <ul>
    {#each definitions as definition (definition.key)}
      {@const left = marketMap.get(definition.a)}
      {@const right = marketMap.get(definition.b)}
      <li>
        <button type="button" class="open" onclick={() => select(definition.key)}>
          <ChartLine size={16} /><span><b>{syntheticLabel(definition, left, right)}</b>
          <small>{left ? left.display + ' · ' + exchangeLabel(left.exchange) : marketLabel(definition.a)} / {right ? right.display + ' · ' + exchangeLabel(right.exchange) : marketLabel(definition.b)}</small></span>
        </button>
        <button type="button" disabled={inUse.has(definition.key)}
          title={inUse.has(definition.key) ? 'Used by a workspace' : 'Remove saved instrument'}
          onclick={() => remove(definition.key)}>Remove</button>
      </li>
    {:else}<li class="empty-text">Save a comparison to reuse it in any pane.</li>{/each}
  </ul>
</div>

<style>
  .synthetic-editor { min-height: 0; overflow: auto; padding: 12px; }
  form, label { display: grid; gap: 5px; }
  form { gap: 9px; }
  .legs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  input, select, button { color: inherit; background: var(--panel); border: 1px solid var(--edge); border-radius: 4px; padding: 5px 8px; }
  button { display: inline-flex; align-items: center; gap: 6px; }
  form > button { justify-self: end; }
  h3 { margin-bottom: 5px; }
  ul { padding: 0; margin: 0; list-style: none; }
  li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--edge); }
  .open { text-align: left; min-width: 0; border-color: transparent; }
  small { display: block; color: var(--muted); overflow-wrap: anywhere; }
  @media (max-width: 580px) { .legs { grid-template-columns: minmax(0, 1fr); } }
</style>
