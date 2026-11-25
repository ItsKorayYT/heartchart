<script lang="ts">
  import type { Instrument } from '../lib/exchanges/types'
  import { exchangeLabel } from '../lib/exchanges/identity'
  let {
    label,
    markets,
    value = $bindable(''),
  }: { label: string; markets: Instrument[]; value?: string } = $props()
  let query = $state('')
  const results = $derived.by(() => {
    const needle = query.trim().toUpperCase()
    const selected = markets.find((market) => market.key === value)
    const rows = markets.filter((m) =>
      [m.display, m.symbol, m.exchange, m.type, m.name].some((text) => text?.toUpperCase().includes(needle)),
    ).slice(0, 90)
    if (selected && !rows.includes(selected)) rows.unshift(selected)
    return rows
  })
</script>

<fieldset>
  <legend>{label}</legend>
  <input type="search" aria-label={'Search ' + label.toLowerCase()} placeholder="Symbol, venue or name" bind:value={query} />
  <select aria-label={label} bind:value required>
    <option value="" disabled>Select a market</option>
    {#each results as market (market.key)}
      <option value={market.key}>{market.display} · {exchangeLabel(market.exchange)} {market.type}</option>
    {/each}
  </select>
</fieldset>

<style>
  fieldset { display: grid; gap: 6px; min-width: 0; padding: 7px; border: 1px solid var(--edge); border-radius: 5px; }
  legend { padding-inline: 4px; color: var(--muted); }
  input, select { width: 100%; min-width: 0; padding: 6px 8px; background: var(--panel); color: inherit; border: 1px solid var(--edge); border-radius: 4px; }
</style>
