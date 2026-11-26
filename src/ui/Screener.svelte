<script lang="ts">
  import { ArrowDown, ArrowUp, Star, Plus } from '@lucide/svelte'
  import { onDestroy, untrack } from 'svelte'
  import { compact, price, priceDecimals } from '../lib/market'
  import { candleEnd } from '../lib/replay'
  import { exchangeLabel } from '../lib/exchanges/identity'
  import { admittedIds } from '../lib/exchanges'
  import type { Instrument, MarketStats } from '../lib/exchanges/types'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import { read, save } from '../lib/storage'
  import type { Watchlist } from '../lib/desk'
  import {
    emptyScreen, readScreenPresets, screenColumns, screenPresets, screenRow, selectScreenRows,
    type ScreenColumn, type ScreenFilters, type ScreenPreset, type ScreenRow, type ScreenSort,
  } from '../lib/screener'
  import Sparkline from './Sparkline.svelte'

  let { markets, stats, lists, activeList, hub, select, addToList }: {
    markets: Instrument[]
    stats: Record<string, MarketStats>
    lists: Watchlist[]
    activeList: string
    hub?: ExchangeHub
    select: (key: string) => void
    addToList: (key: string, list: string) => void
  } = $props()

  const allColumns = Object.keys(screenColumns) as ScreenColumn[]
  const initial = readScreenPresets([read<unknown>('screenerLast', null)])[0]
  let filters = $state<ScreenFilters>(initial?.filters ?? { ...emptyScreen })
  let sort = $state<ScreenSort>(initial?.sort ?? 'change')
  let descending = $state(initial?.descending ?? true)
  let presets = $state(readScreenPresets(read<unknown>('screenerPresets', [])))
  const stored = read<unknown>('screenerColumns', allColumns)
  let columns = $state(allColumns.filter((key) => Array.isArray(stored) && stored.includes(key)))
  let targetList = $state(untrack(() => activeList))
  let presetName = $state('')
  let viewport = $state<HTMLDivElement>(), height = $state(400), scrollTop = $state(0)
  let sparklines = $state.raw<Record<string, number[] | 'loading' | 'unavailable'>>({})
  const requests = new Map<string, AbortController>()
  const rows = $derived(markets.map((market) => screenRow(market, stats[market.key])))
  const quotes = $derived([...new Set(markets.map((market) => market.quote))].sort())
  const favorites = $derived(new Set(lists.find((list) => list.id === 'favorites')?.symbols))
  const membership = $derived(new Set(lists.find((list) => list.id === filters.list)?.symbols))
  const visibleRows = $derived(selectScreenRows(rows, filters, sort, descending, favorites, membership))
  const rowHeight = 38
  const start = $derived(Math.max(0, Math.min(visibleRows.length - 1, Math.floor(scrollTop / rowHeight)) - 7))
  const end = $derived(Math.min(visibleRows.length, start + Math.ceil(height / rowHeight) + 15))
  const inputs = [
    ['priceMin', 'Minimum price', true], ['priceMax', 'Maximum price', true],
    ['volumeMin', 'Minimum 24h volume', true], ['interestMin', 'Minimum open interest', true],
    ['changeMin', 'Minimum 24h change %', false], ['changeMax', 'Maximum 24h change %', false],
    ['fundingMin', 'Minimum funding % per 8h', false], ['fundingMax', 'Maximum funding % per 8h', false],
    ['volatilityMin', 'Minimum 24h range %', false],
  ] as const
  const actions = $derived(new Set(lists.find((list) => list.id === targetList)?.symbols))

  $effect(() => {
    save('screenerLast', { name: 'Current', filters, sort, descending })
    if (viewport) viewport.scrollTop = 0
    scrollTop = 0
  })
  $effect(() => {
    save('screenerPresets', presets)
    save('screenerColumns', columns)
  })
  onDestroy(() => requests.forEach((controller) => controller.abort()))

  function chooseSort(column: ScreenSort) {
    descending = sort === column ? !descending : !['symbol', 'exchange', 'type'].includes(column)
    sort = column
  }
  function choosePreset(name: string) {
    const preset = presets.find((item) => item.name === name)
    if (preset) {
      filters = { ...preset.filters }
      sort = preset.sort
      descending = preset.descending
      return
    }
    const builtIn = screenPresets.find(([label]) => label === name)
    if (!builtIn) return
    const [, metric, desc] = builtIn
    filters = {
      ...emptyScreen,
      ...(metric === 'funding' ? (desc ? { fundingMin: Number.EPSILON } : { fundingMax: -Number.EPSILON }) : {}),
      ...(metric === 'volume' || metric === 'interest' ? { quote: quotes.includes('USDT') ? 'USDT' : (quotes.includes('USD') ? 'USD' : quotes[0] ?? '') } : {}),
    }
    sort = metric
    descending = desc
  }
  function savePreset(event: SubmitEvent) {
    event.preventDefault()
    const name = presetName.trim()
    if (!name || screenPresets.some(([label]) => label === name)) return
    const preset: ScreenPreset = { name, filters: { ...filters }, sort, descending }
    presets = [...presets.filter((item) => item.name !== name), preset]
    presetName = ''
  }
  function cell(row: ScreenRow, column: Exclude<ScreenColumn, 'sparkline'>) {
    const { market, venueFunding, rates } = row
    if (column === 'exchange') return exchangeLabel(market.exchange)
    if (column === 'type') return market.reference ? 'Daily reference' : market.type === 'spot' ? 'Spot' : 'Perp'
    if (column === 'funding') return venueFunding === undefined ? '—' : venueFunding.toFixed(4) + '%'
    const value = rates[column]
    if (value === undefined || !Number.isFinite(value)) return '—'
    if (column === 'price') return price(value, priceDecimals(market, value)) + ' ' + market.quote
    if (column === 'volume' || column === 'interest') return compact(value) + ' ' + market.quote
    if (column === 'interval') return value + 'h'
    return value.toFixed(2) + (column === 'change' || column === 'volatility' ? '%' : '')
  }
  async function loadSparkline(market: Instrument) {
    if (!hub || requests.has(market.key)) return
    const controller = new AbortController()
    requests.set(market.key, controller)
    sparklines = { ...sparklines, [market.key]: 'loading' }
    try {
      const now = Date.now()
      const page = await hub.candles(market.key, '1h', now - 25 * 3600000, now,
        25, controller.signal)
      if (controller.signal.aborted) return
      const values = page.candles.filter((bar) => candleEnd(bar.timestamp, '1h') <= now).slice(-24).map((bar) => bar.close)
      sparklines = { ...sparklines, [market.key]: values.length >= 2 ? values : 'unavailable' }
    } catch {
      if (!controller.signal.aborted) sparklines = { ...sparklines, [market.key]: 'unavailable' }
    } finally {
      requests.delete(market.key)
    }
  }
</script>

<div class="screener">
  <div class="screen-toolbar">
    <input type="search" aria-label="Filter symbols" placeholder="Search symbols" bind:value={filters.query} />
    <select aria-label="Screener exchange" bind:value={filters.exchange}>
      <option value="">All exchanges</option>
      {#each admittedIds as venue}<option value={venue}>{exchangeLabel(venue)}</option>{/each}
    </select>
    <select aria-label="Screener market type" bind:value={filters.type}>
      <option value="">All market types</option><option value="spot">Spot</option><option value="perp">Perpetual</option>
      <option value="forex">FX references</option>
    </select>
    <select aria-label="Quote currency" bind:value={filters.quote}>
      <option value="">All quotes</option>{#each quotes as quote}<option>{quote}</option>{/each}
    </select>
    <select aria-label="Screener preset" onchange={(event) => choosePreset(event.currentTarget.value)}>
      <option value="">Choose a screen</option>
      <optgroup label="Preset screens">{#each screenPresets as [name]}<option>{name}</option>{/each}</optgroup>
      {#if presets.length}<optgroup label="Saved screens">{#each presets as preset}<option>{preset.name}</option>{/each}</optgroup>{/if}
    </select>
  </div>
  <div class="screen-options">
    <details>
      <summary>Filters</summary>
      <div class="screen-fields">
        <label><input type="checkbox" bind:checked={filters.favorites} /> Favorites only</label>
        <select aria-label="Watchlist membership" bind:value={filters.list}>
          <option value="">Any watchlist membership</option>
          {#each lists as list}<option value={list.id}>{list.name}</option>{/each}
        </select>
        {#each inputs as [key, label, needsQuote]}
          <label>{label}<input type="number" step="any" bind:value={filters[key]} disabled={needsQuote && !filters.quote} /></label>
        {/each}
      </div>
      {#if !filters.quote}<small>Choose a quote currency to filter by price, volume or open interest.</small>{/if}
    </details>
    <details>
      <summary>Columns</summary>
      <div class="screen-fields">
        {#each allColumns as column}
          <label><input type="checkbox" checked={columns.includes(column)} onchange={() =>
            (columns = allColumns.filter((key) => key === column ? !columns.includes(key) : columns.includes(key)))} /> {screenColumns[column]}</label>
        {/each}
      </div>
    </details>
    <details>
      <summary>Saved screens</summary>
      <form onsubmit={savePreset}>
        <input aria-label="Screen name" placeholder="Screen name" required maxlength="60" bind:value={presetName} />
        <button type="submit">Save screen</button>
      </form>
      {#each presets as preset (preset.name)}
        <div class="saved-screen"><button onclick={() => choosePreset(preset.name)}>{preset.name}</button>
          <button aria-label={'Delete screen ' + preset.name} onclick={() => (presets = presets.filter((item) => item.name !== preset.name))}>Delete</button></div>
      {/each}
    </details>
  </div>
  <div class="screen-count">
    <output aria-label="Matching markets">{visibleRows.length} markets</output>
    <label>Add to <select aria-label="Add markets to watchlist" bind:value={targetList}>
      {#each lists as list}<option value={list.id}>{list.name}</option>{/each}
    </select></label>
  </div>
  <div class="screen-viewport" bind:this={viewport} bind:clientHeight={height}
    onscroll={(event) => (scrollTop = event.currentTarget.scrollTop)}>
    <table aria-label="Market screener">
      <thead><tr>
        <th scope="col" aria-sort={sort === 'symbol' ? (descending ? 'descending' : 'ascending') : 'none'}><button onclick={() => chooseSort('symbol')}>Symbol</button></th>
        {#each columns as column (column)}
          <th scope="col" aria-sort={sort === column ? (descending ? 'descending' : 'ascending') : 'none'}>
            {#if column === 'sparkline'}{screenColumns[column]}
            {:else}<button title={column === 'funding' ? 'Sorted by equivalent 8-hour rate' : column === 'volatility' ? 'Range as percent of the high-low midpoint' : undefined}
              onclick={() => chooseSort(column)}>{screenColumns[column]}
              {#if sort === column}{#if descending}<ArrowDown size={12} />{:else}<ArrowUp size={12} />{/if}{/if}
            </button>{/if}
          </th>
        {/each}
        <th scope="col">Watchlist</th>
      </tr></thead>
      <tbody>
        {#if start > 0}<tr aria-hidden="true" class="spacer"><td colspan={columns.length + 2} style:height={start * rowHeight + 'px'}></td></tr>{/if}
        {#each visibleRows.slice(start, end) as row (row.market.key)}
          {@const series = sparklines[row.market.key]}
          <tr class="market-row">
            <th scope="row"><button class="symbol" aria-label={'Open ' + row.market.display + ' on ' + exchangeLabel(row.market.exchange) + ' ' + (row.market.reference ? 'daily reference' : row.market.type)}
              onclick={() => select(row.market.key)}>{row.market.display}</button></th>
            {#each columns as column (column)}
              <td class:gain={column === 'change' && (row.rates.change ?? 0) > 0} class:loss={column === 'change' && (row.rates.change ?? 0) < 0}>
                {#if column !== 'sparkline'}{cell(row, column)}
                {:else if row.market.reference}—
                {:else if Array.isArray(series)}<Sparkline values={series} label={row.market.display + ' hourly closes'} />
                {:else if series === 'loading'}Loading…
                {:else}<button aria-label={'Load chart for ' + row.market.display} title={series === 'unavailable' ? 'Price history unavailable. Retry' : 'Load 24 hourly closes'}
                  onclick={() => void loadSparkline(row.market)}>{series === 'unavailable' ? 'Retry' : 'Load'}</button>{/if}
              </td>
            {/each}
            <td><button class="watch-action" aria-label={'Add ' + row.market.display + ' to watchlist'} title={actions.has(row.market.key) ? 'Already on watchlist' : 'Add to watchlist'}
              disabled={actions.has(row.market.key)} onclick={() => addToList(row.market.key, targetList)}>
              {#if actions.has(row.market.key)}<Star size={14} />{:else}<Plus size={14} />{/if}
            </button></td>
          </tr>
        {:else}<tr><td colspan={columns.length + 2} class="empty-text">No markets match these filters.</td></tr>{/each}
        {#if end < visibleRows.length}<tr aria-hidden="true" class="spacer"><td colspan={columns.length + 2} style:height={(visibleRows.length - end) * rowHeight + 'px'}></td></tr>{/if}
      </tbody>
    </table>
  </div>
  {#if markets.some((item) => item.reference)}<small class="screen-foot">Daily FX reference prices · Source: ECB statistics</small>{/if}
  <small class="screen-foot">— unavailable · funding sorts by 8-hour equivalent · currency columns group by quote when all quotes are shown</small>
</div>

<style>
  .screener { display: flex; flex-direction: column; gap: 8px; min-height: 0; min-width: 0; padding: 12px; overflow: auto; }
  .screen-toolbar, .screen-options, .screen-count { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .screen-count { justify-content: space-between; color: var(--muted); }
  .screen-toolbar, .screen-options, .screen-count, .screen-foot { flex: none; }
  input:not([type='checkbox']), select, button, summary { background: var(--panel); color: inherit; border: 1px solid var(--edge); border-radius: 4px; padding: 5px 8px; min-width: 0; }
  details { position: relative; min-width: 0; }
  summary { cursor: pointer; }
  .screen-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; padding-block: 6px; }
  .screen-fields label { display: grid; gap: 3px; }
  .screen-fields label:has(input[type='checkbox']) { display: flex; align-items: center; }
  .screen-options:has(details[open]) { align-items: start; }
  .screen-options details[open] { flex: 1 1 320px; }
  .saved-screen, form { display: flex; gap: 5px; margin-top: 4px; }
  .screen-viewport { min-height: 195px; flex: 1; overflow: auto; max-height: 58dvh; border: 1px solid var(--edge); border-radius: 5px; }
  table { width: 100%; border-spacing: 0; border-collapse: separate; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; white-space: nowrap; padding: 0 8px; height: 38px; border-bottom: 1px solid var(--edge); }
  thead { position: sticky; top: 0; z-index: 1; background: var(--panel); }
  thead button { padding: 3px; display: inline-flex; align-items: center; gap: 3px; border: 0; }
  .watch-action { display: inline-flex; }
  .symbol { color: var(--ui-foreground); font-weight: 650; border: 0; background: transparent; padding-inline: 0; }
  .symbol:hover { color: var(--accent); }
  .spacer td { padding: 0; border: 0; }
  .gain { color: var(--up, #49c497); }
  .loss { color: var(--down, #f37684); }
  .screen-foot, small { color: var(--muted); }
  @media (max-width: 650px) {
    .screener { padding: 8px; }
    .screen-toolbar > * { flex: 1 1 41%; }
    .screen-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .screen-foot { font-size: 10px; }
  }
</style>
