<script lang="ts">
  import { ArrowDown, ArrowUp, Plus, Trash2, Eye, EyeOff, Search } from '@lucide/svelte'
  import type { Instrument, MarketKey } from '../../lib/exchanges/types'
  import { exchangeMeta, parseMarketKey } from '../../lib/exchanges/identity'
  import {
    comparisonModeLabels,
    comparisonScaleLabels,
    currencyWarning,
    parseComparisons,
    quoteCurrency,
    type ComparisonMode,
    type ComparisonScale,
    type ComparisonSpec,
  } from '../../lib/charting/comparison'

  let {
    specs,
    update,
    markets,
    primary,
  }: {
    specs: ComparisonSpec[]
    update: (specs: ComparisonSpec[]) => void
    markets: Instrument[]
    primary: Instrument
  } = $props()

  const palette = ['#8daacc', '#e7bf78', '#82b4a2', '#b77d9d', '#d9b37e', '#aca1d3', '#6bbfa3', '#d3817e']
  let query = $state('')
  const results = $derived.by(() => {
    const text = query.trim().toLowerCase()
    if (!text) return []
    const used = new Set(specs.map((spec) => spec.market))
    return markets
      .filter(
        (row) =>
          !used.has(row.key) &&
          (row.display.toLowerCase().includes(text) ||
            row.key.toLowerCase().includes(text) ||
            (row.name ?? '').toLowerCase().includes(text)),
      )
      .slice(0, 24)
  })

  function label(market: MarketKey) {
    const exchange = parseMarketKey(market)?.exchange
    return exchange ? exchangeMeta[exchange].label : market
  }

  function instrumentFor(market: MarketKey) {
    return markets.find((row) => row.key === market)
  }

  function add(market: MarketKey) {
    const instrument = instrumentFor(market)
    update(
      parseComparisons([
        ...specs,
        {
          id: crypto.randomUUID(),
          market,
          mode: 'percent',
          scale: 'shared',
          color: palette[specs.length % palette.length],
          width: 1.4,
          visible: true,
        },
      ]),
    )
    query = ''
    void instrument
  }

  function change(id: string, patch: Partial<ComparisonSpec>) {
    update(specs.map((spec) => (spec.id === id ? { ...spec, ...patch } : spec)))
  }

  function move(id: string, direction: -1 | 1) {
    const index = specs.findIndex((spec) => spec.id === id)
    const next = index + direction
    if (index < 0 || next < 0 || next >= specs.length) return
    const list = [...specs]
    ;[list[index], list[next]] = [list[next], list[index]]
    update(list)
  }

  function remove(id: string) {
    update(specs.filter((spec) => spec.id !== id))
  }

  function localTime(value?: number) {
    if (!value) return ''
    const date = new Date(value - new Date(value).getTimezoneOffset() * 60000)
    return date.toISOString().slice(0, 16)
  }
</script>

<div class="compare-settings">
  <p class="hint">
    Overlays reuse the shared market subscriptions and caching. Missing source
    observations create gaps; nothing is forward-filled. Percentage and indexed
    comparisons are valid across quote currencies, raw nominal prices are not.
  </p>
  <form class="search-row" onsubmit={(event) => event.preventDefault()}>
    <Search size={14} />
    <input
      type="search"
      aria-label="Search instruments to compare"
      placeholder="Add a stock, ETF, index, crypto pair or another exchange…"
      bind:value={query}
    />
  </form>
  {#if query.trim()}
    <div class="results" role="listbox" aria-label="Comparison instrument results">
      {#each results as row (row.key)}<button type="button" role="option" aria-selected="false" onclick={() => add(row.key)}
          ><span>{row.display}</span><small>{label(row.key)} · {row.type} · {row.quote}</small></button
        >{/each}
      {#if !results.length}<p class="hint">No matching unselected instrument.</p>{/if}
    </div>
  {/if}

  {#if specs.length}
    <div class="compare-list">
      {#each specs as spec, index (spec.id)}
        {@const instrument = instrumentFor(spec.market)}
        {@const warning = instrument ? currencyWarning(primary, instrument) : undefined}
        <section class="compare-row" data-testid="comparison-row">
          <header>
            <i style:background={spec.color}></i>
            <b>{instrument?.display ?? spec.market}</b>
            <small>{label(spec.market)} · {instrument?.type ?? 'market'}{instrument ? ' · ' + instrument.quote : ''}</small>
            <div class="row-actions">
              <button type="button" title="Move up" aria-label="Move comparison up" disabled={index === 0}
                onclick={() => move(spec.id, -1)}><ArrowUp size={12} /></button>
              <button type="button" title="Move down" aria-label="Move comparison down" disabled={index === specs.length - 1}
                onclick={() => move(spec.id, 1)}><ArrowDown size={12} /></button>
              <button type="button" title={spec.visible ? 'Hide' : 'Show'} aria-label={spec.visible ? 'Hide comparison' : 'Show comparison'}
                onclick={() => change(spec.id, { visible: !spec.visible })}>{#if spec.visible}<Eye size={12} />{:else}<EyeOff size={12} />{/if}</button>
              <button type="button" title="Remove" aria-label="Remove comparison" onclick={() => remove(spec.id)}><Trash2 size={12} /></button>
            </div>
          </header>
          <div class="controls">
            <label>Mode<select value={spec.mode} onchange={(e) => change(spec.id, { mode: e.currentTarget.value as ComparisonMode })}>
                {#each Object.entries(comparisonModeLabels) as [key, text]}<option value={key}>{text}</option>{/each}
              </select></label>
            <label>Scale<select value={spec.scale} onchange={(e) => change(spec.id, { scale: e.currentTarget.value as ComparisonScale })}>
                {#each Object.entries(comparisonScaleLabels) as [key, text]}<option value={key}>{text}</option>{/each}
              </select></label>
            <label>Color<input type="color" value={spec.color} oninput={(e) => change(spec.id, { color: e.currentTarget.value })} /></label>
            <label>Width<input type="number" min="1" max="6" step="0.5" value={spec.width}
                onchange={(e) => change(spec.id, { width: Math.max(1, Math.min(6, +e.currentTarget.value)) })} /></label>
            <label>Normalize from<input type="datetime-local" value={localTime(spec.baseTimestamp)}
                onchange={(e) => change(spec.id, { baseTimestamp: e.currentTarget.value ? new Date(e.currentTarget.value).getTime() : undefined })} /></label>
            <button type="button" class="reset-base" disabled={!spec.baseTimestamp}
              onclick={() => change(spec.id, { baseTimestamp: undefined })}>First observation</button>
          </div>
          {#if warning}<p class="warning" data-testid="comparison-currency-warning">{warning}</p>{/if}
          {#if spec.mode === 'price' && instrument && quoteCurrency(instrument) !== quoteCurrency(primary)}
            <p class="warning">Raw price is not normalized; switch to percent or indexed for a valid comparison.</p>
          {/if}
        </section>
      {/each}
    </div>
  {:else}
    <p class="hint">No comparison overlays. Search above to add an instrument from any enabled provider.</p>
  {/if}
</div>

<style>
  .compare-settings {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 220px;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 10px;
    line-height: 1.45;
  }
  .search-row {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
  }
  .search-row input {
    flex: 1;
    border: 0;
    background: transparent;
    padding: 7px 0;
  }
  .results {
    display: flex;
    flex-direction: column;
    max-height: 190px;
    overflow: auto;
    border: 1px solid var(--edge);
    border-radius: 4px;
  }
  .results button {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    border: 0;
    border-bottom: 1px solid var(--edge);
    border-radius: 0;
    padding: 5px 8px;
    text-align: start;
  }
  .results button small {
    color: var(--muted);
    font-size: 9px;
  }
  .compare-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .compare-row {
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 6px 7px;
  }
  .compare-row header {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .compare-row header i {
    width: 9px;
    height: 9px;
    border-radius: 50%;
  }
  .compare-row header small {
    color: var(--muted);
    font-size: 9px;
  }
  .row-actions {
    margin-inline-start: auto;
    display: flex;
    gap: 2px;
  }
  .row-actions button {
    padding: 2px 4px;
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 5px 10px;
    margin-top: 5px;
  }
  .controls label {
    display: flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font-size: 10px;
  }
  .controls select,
  .controls input {
    max-width: 150px;
  }
  .controls input[type='number'] {
    width: 54px;
  }
  .reset-base {
    align-self: end;
    font-size: 9px;
    padding: 2px 5px;
  }
  .warning {
    margin: 4px 0 0;
    color: #d9b37e;
    font-size: 9px;
  }
  @media (max-width: 640px) {
    .controls {
      flex-direction: column;
      align-items: stretch;
    }
    .controls label {
      justify-content: space-between;
    }
    .controls select,
    .controls input {
      max-width: 60%;
    }
  }
</style>
