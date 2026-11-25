<script lang="ts">
  import { Search, Star, X, Filter } from '@lucide/svelte'
  import { onMount } from 'svelte'
  import Coin from './Coin.svelte'
  import {
    change,
    percent,
    price,
    marketName,
    priceDecimals,
  } from '../lib/market'
  import {
    exchangeMeta,
    exchangeLabel,
  } from '../lib/exchanges/identity'
  import type {
    ExchangeId,
    Instrument,
    MarketKey,
    MarketStats,
    MarketType,
  } from '../lib/exchanges/types'
  import type { DiscoveryState } from '../lib/exchanges/hub'
  import { exchangeIds } from '../lib/exchanges/types'
  let {
    markets,
    stats,
    watch,
    select,
    toggle,
    close,
    current,
    enabled,
    discovery,
    discover,
  }: {
    markets: Instrument[]
    stats: Record<MarketKey, MarketStats>
    watch: MarketKey[]
    select: (key: MarketKey) => void
    toggle: (key: MarketKey) => void
    close: () => void
    current: MarketKey
    enabled: Record<ExchangeId, boolean>
    discovery: Record<ExchangeId, DiscoveryState>
    discover: () => void
  } = $props()
  let query = $state(''),
    onlyStars = $state(false),
    kind = $state<'all' | MarketType>('all'),
    venue = $state<'all' | ExchangeId>('all'),
    input: HTMLInputElement
  onMount(() => {
    input.focus()
    discover()
  })
  const searchText = (instrument: Instrument) =>
    [
      instrument.display,
      instrument.symbol,
      instrument.base,
      instrument.name,
      exchangeMeta[instrument.exchange].label,
      instrument.type,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
  const filtered = $derived.by(() => {
    const needle = query.trim().toLowerCase()
    return markets
      .filter(
        (instrument) =>
          enabled[instrument.exchange] !== false &&
          (venue === 'all' || instrument.exchange === venue) &&
          (kind === 'all' || instrument.type === kind) &&
          (!onlyStars || watch.includes(instrument.key)) &&
          (!needle || searchText(instrument).includes(needle)),
      )
      .sort((a, b) => {
        const av = stats[a.key]?.quoteVolume24h ?? 0
        const bv = stats[b.key]?.quoteVolume24h ?? 0
        if (av !== bv) return bv - av
        return a.display.localeCompare(b.display)
      })
      .slice(0, 250)
  })
  const available = $derived(
    markets.filter((instrument) => enabled[instrument.exchange] !== false),
  )
  const loading = $derived(
    exchangeIds.some(
      (id) => enabled[id] !== false && discovery[id]?.loading,
    ),
  )
  const failures = $derived(
    exchangeIds
      .filter(
        (id) =>
          enabled[id] !== false &&
          discovery[id]?.error &&
          discovery[id].error !== '',
      )
      .map((id) => ({ id, error: discovery[id].error })),
  )
  function pctOf(instrument: Instrument) {
    const row = stats[instrument.key]
    if (!row) return NaN
    if (row.changePct !== undefined) return row.changePct
    return row.price !== undefined && row.prevDayPrice
      ? change(row.price, row.prevDayPrice)
      : NaN
  }
</script>

<div class="dialog-head">
  <h2>Market search</h2>
  <button class="icon-btn" aria-label="Close" onclick={close}
    ><X size={18} /></button
  >
</div>
<div class="search-field">
  <Search size={17} /><input
    bind:this={input}
    bind:value={query}
    placeholder="Search markets across exchanges"
    aria-label="Search symbol or market name"
    onkeydown={(e) => {
      if (e.key === 'Enter' && filtered[0]) select(filtered[0].key)
    }}
  /><kbd>↵</kbd>
</div>
<div class="filter-tabs">
  <button class:active={!onlyStars} onclick={() => (onlyStars = false)}
    >All markets <small>{available.length}</small></button
  ><button class:active={onlyStars} onclick={() => (onlyStars = true)}
    ><Star size={12} /> Favorites</button
  ><span class="filter-spacer"></span>
  <span class="filter-label"><Filter size={12} />Type</span>
  {#each [['all', 'All'], ['spot', 'Spot'], ['perp', 'Perps']] as [value, label]}<button
      class:active={kind === value}
      onclick={() => (kind = value as 'all' | MarketType)}>{label}</button
    >{/each}
</div>
<div class="exchange-filters" role="group" aria-label="Exchange filter">
  <button class:active={venue === 'all'} onclick={() => (venue = 'all')}
    >All exchanges</button
  >
  {#each exchangeIds as id}<button
      class:active={venue === id}
      disabled={enabled[id] === false}
      onclick={() => (venue = id)}
      ><i style:background={exchangeMeta[id].color}></i>{exchangeMeta[id].label}
      <small
        >{markets.filter((m) => m.exchange === id).length}</small
      ></button
    >{/each}
</div>
{#if loading}
  <p class="search-note">Discovering markets from enabled exchanges…</p>
{/if}
{#each failures as failure}<p class="search-note error">
    {exchangeMeta[failure.id].label}: {failure.error}
    <button class="text-action" onclick={discover}>Retry</button>
  </p>{/each}
<div class="result-list">
  {#each filtered as instrument (instrument.key)}
    {@const row = stats[instrument.key]}
    {@const pct = pctOf(instrument)}
    {@const last = row?.markPrice ?? row?.midPrice ?? row?.price}
    <div class="result" class:current={instrument.key === current}>
      <button class="result-asset" onclick={() => select(instrument.key)}
        ><Coin symbol={instrument.base} /><span
          ><b>{instrument.display}</b><small
            >{instrument.name ?? marketName(instrument.base)}</small
          ></span
        ><span class="result-venue"
          ><em class="exchange-tag"
            ><i style:background={exchangeMeta[instrument.exchange].color}></i
            >{exchangeLabel(instrument.exchange)}</em
          ><em class="type-tag">{instrument.type === 'perp' ? 'PERP' : 'SPOT'}</em
          ></span
        ><span class="result-price"
          >{last !== undefined
            ? price(last, priceDecimals(instrument, last))
            : '—'}<small class:up={pct >= 0} class:down={pct < 0}
            >{percent(pct)}</small
          ></span
        ></button
      ><button
        class="icon-btn"
        class:starred={watch.includes(instrument.key)}
        aria-label={(watch.includes(instrument.key) ? 'Remove ' : 'Add ') +
          instrument.display +
          ' in watchlist'}
        onclick={() => toggle(instrument.key)}
        ><Star
          size={16}
          fill={watch.includes(instrument.key) ? 'currentColor' : 'none'}
        /></button
      >
    </div>
  {:else}<div class="empty-text">
      {available.length
        ? 'No matching markets'
        : loading
          ? 'Loading markets…'
          : 'Market discovery is unavailable. Check your connection or enable an exchange in settings.'}
    </div>{/each}
</div>
