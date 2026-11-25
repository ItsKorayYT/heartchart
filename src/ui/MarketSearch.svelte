<script lang="ts">
  import { Search, Star, X, Filter, RefreshCw } from '@lucide/svelte'
  import { onMount, untrack } from 'svelte'
  import Coin from './Coin.svelte'
  import {
    change,
    percent,
    price,
    marketName,
    priceDecimals,
  } from '../lib/market'
  import { exchangeMeta, exchangeLabel, marketTypeLabel, assetClassLabel } from '../lib/exchanges/identity'
  import type {
    AssetClass,
    ExchangeId,
    Instrument,
    MarketKey,
    MarketStats,
  } from '../lib/exchanges/types'
  import { exchangeIds } from '../lib/exchanges/types'
  import type { ExchangeHub, DiscoveryState } from '../lib/exchanges/hub'
  import {
    emptyFilters,
    filterInstruments,
    latencyOf,
    mergeSearchResults,
    searchFacets,
    sessionHint,
    type SearchFilters,
  } from '../lib/global-search'
  import { providerSearch } from '../lib/provider-settings'

  let {
    markets,
    stats,
    watch,
    select,
    toggle,
    close,
    current,
    recent,
    enabled,
    discovery,
    discover,
    hub,
    loadSecondary,
  }: {
    markets: Instrument[]
    stats: Record<MarketKey, MarketStats>
    watch: MarketKey[]
    select: (key: MarketKey) => void
    toggle: (key: MarketKey) => void
    close: () => void
    recent: MarketKey[]
    current: MarketKey
    enabled: Record<ExchangeId, boolean>
    discovery: Record<ExchangeId, DiscoveryState>
    discover: () => void
    hub?: ExchangeHub
    loadSecondary?: () => void
  } = $props()

  type Category = 'all' | AssetClass | 'perp'
  const categories: [Category, string][] = [
    ['all', 'All'],
    ['crypto', 'Crypto'],
    ['equity', 'Stocks'],
    ['etf', 'ETFs'],
    ['forex', 'Forex'],
    ['commodity', 'Commodities'],
    ['index', 'Indices'],
    ['futures', 'Futures'],
    ['perp', 'Perpetuals'],
  ]
  const latencies = [
    ['all', 'Any latency'],
    ['realtime', 'Real time'],
    ['delayed', 'Delayed'],
    ['eod', 'End of day'],
    ['historical', 'Historical'],
  ] as const

  let cursor = $state(0)
  let query = $state(''),
    onlyRecent = $state(false),
    onlyStars = $state(false),
    category = $state<Category>('all'),
    typeFilter = $state<'all' | 'spot' | 'perp'>('all'),
    venue = $state<'all' | ExchangeId>('all'),
    country = $state('all'),
    currency = $state('all'),
    latency = $state<'all' | SearchFilters['latency']>('all'),
    showFilters = $state(false),
    limit = $state(120),
    remote = $state.raw<Instrument[]>([]),
    remotePending = $state(false),
    input: HTMLInputElement
  onMount(() => {
    input.focus()
    discover()
  })

  const enabledMarkets = $derived(
    markets.filter((instrument) => enabled[instrument.exchange] !== false),
  )
  const facets = $derived(searchFacets(enabledMarkets))
  const filters = $derived<SearchFilters>({
    ...emptyFilters(),
    query,
    assetClass: category === 'all' || category === 'perp' ? 'all' : category,
    type:
      category === 'perp'
        ? 'perp'
        : typeFilter !== 'all'
          ? typeFilter
          : 'all',
    provider: venue,
    country,
    currency,
    latency,
    favoritesOnly: onlyStars,
  })
  const filtered = $derived.by(() => {
    const volumes = untrack(() => stats)
    const local = filterInstruments(enabledMarkets, filters, {
      stats: volumes,
      favorites: watch,
      enabled,
    })
    const visible = recent.filter((key) => enabledMarkets.some((row) => row.key === key))
    const base = onlyRecent
      ? local.filter((row) => visible.includes(row.key)).sort(
          (a, b) => visible.indexOf(a.key) - visible.indexOf(b.key),
        )
      : local
    return mergeSearchResults(base, untrack(() => remote), { limit })
  })
  const available = $derived(enabledMarkets.length)
  const loading = $derived(
    exchangeIds.some((id) => enabled[id] !== false && discovery[id]?.loading),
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

  // Secondary instrument groups (e.g. Hyperliquid HIP-3 namespaces) are only
  // loaded once the user actually searches or filters for perpetuals; loading
  // every builder-deployed namespace on dialog open would be wasteful and can
  // trip venue rate limits.
  $effect(() => {
    const needle = query.trim()
    if (needle.length >= 2 || category === 'perp') loadSecondary?.()
  })

  // Provider-side search for large catalogues (Twelve Data, EODHD). Results are
  // debounced, cancellable and merged with the locally discovered instruments.
  let remoteTimer: ReturnType<typeof setTimeout> | undefined
  let remoteController: AbortController | undefined
  $effect(() => {
    const needle = query.trim()
    untrack(() => {
      clearTimeout(remoteTimer)
      remoteController?.abort()
      remote = []
      remotePending = false
      if (!hub || needle.length < 2) return
      const providers = exchangeIds.filter(
        (id) =>
          enabled[id] !== false &&
          (venue === 'all' || venue === id) &&
          hub?.providers[id]?.search !== undefined,
      )
      if (!providers.length) return
      remoteTimer = setTimeout(() => {
        const controller = new AbortController()
        remoteController = controller
        remotePending = true
        void Promise.all(
          providers.map(async (id) => {
            try {
              const page = await providerSearch(hub!, id, needle, 30, controller.signal)
              return page.instruments
            } catch {
              return []
            }
          }),
        )
          .then((groups) => {
            if (controller.signal.aborted) return
            remote = groups.flat()
          })
          .finally(() => {
            if (!controller.signal.aborted) remotePending = false
          })
      }, 260)
    })
  })
  $effect(() => {
    void query
    void venue
    limit = 120
  })
  function pctOf(instrument: Instrument) {
    const row = stats[instrument.key]
    if (!row) return NaN
    if (row.changePct !== undefined) return row.changePct
    return row.price !== undefined && row.prevDayPrice
      ? change(row.price, row.prevDayPrice)
      : NaN
  }
  function typeLabel(instrument: Instrument) {
    if (instrument.type === 'perp')
      return instrument.instrumentType === 'HIP-3 perpetual' ? 'HIP-3 PERP' : 'PERP'
    if (instrument.type === 'spot') return 'SPOT'
    return marketTypeLabel(instrument.type).toUpperCase()
  }
  const activeFilterCount = $derived(
    [venue !== 'all', country !== 'all', currency !== 'all', latency !== 'all'].filter(
      Boolean,
    ).length,
  )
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
    oninput={() => (cursor = 0)}
    placeholder="Ticker, name, ISIN, exchange or provider"
    aria-label="Search symbol or market name"
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        cursor = Math.max(
          0,
          Math.min(
            filtered.length - 1,
            cursor + (e.key === 'ArrowDown' ? 1 : -1),
          ),
        )
        document
          .getElementById('market-result-' + cursor)
          ?.scrollIntoView({ block: 'nearest' })
      }
      if (e.key === 'Enter' && filtered.length) {
        e.preventDefault()
        e.stopPropagation()
        select((filtered[cursor] ?? filtered[0]).key)
      }
    }}
  /><kbd>â†µ</kbd>
</div>
<div class="filter-tabs">
  <button
    class:active={!onlyStars && !onlyRecent}
    onclick={() => {
      onlyStars = false
      onlyRecent = false
    }}>All <small>{available}</small></button
  ><button
    class:active={onlyStars}
    onclick={() => {
      onlyStars = true
      onlyRecent = false
    }}><Star size={12} /> Favorites</button
  ><button
    class:active={onlyRecent}
    onclick={() => {
      onlyRecent = true
      onlyStars = false
    }}>Recent</button
  ><span class="filter-spacer"></span>
  <button class:active={typeFilter === 'all'} onclick={() => (typeFilter = 'all')}
    >All types</button
  ><button class:active={typeFilter === 'spot'} onclick={() => (typeFilter = 'spot')}
    >Spot</button
  ><button class:active={typeFilter === 'perp'} onclick={() => (typeFilter = 'perp')}
    >Perps</button
  ><span class="filter-spacer"></span>
  <button
    class:active={showFilters || activeFilterCount > 0}
    onclick={() => (showFilters = !showFilters)}
    ><Filter size={12} /> Filters{#if activeFilterCount}&nbsp;({activeFilterCount}){/if}</button
  >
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
      <small>{markets.filter((m) => m.exchange === id).length}</small></button
    >{/each}
</div>
<div class="asset-tabs" role="group" aria-label="Asset class">
  {#each categories as [value, label]}<button
      class:active={category === value}
      onclick={() => (category = value)}>{label}</button
    >{/each}
</div>
{#if showFilters}
  <div class="search-filters">
    <label>Provider<select
        value={venue}
        onchange={(e) => {
          venue = e.currentTarget.value as 'all' | ExchangeId
          cursor = 0
        }}
        ><option value="all">All providers</option>{#each exchangeIds as id}<option
            value={id}
            disabled={enabled[id] === false}
            >{exchangeMeta[id].label}</option
          >{/each}</select
      ></label
    >
    <label>Country<select
        value={country}
        onchange={(e) => (country = e.currentTarget.value)}
        ><option value="all">All countries</option>{#each facets.countries as value}<option
            >{value}</option
          >{/each}</select
      ></label
    >
    <label>Currency<select
        value={currency}
        onchange={(e) => (currency = e.currentTarget.value)}
        ><option value="all">All currencies</option>{#each facets.currencies as value}<option
            >{value}</option
          >{/each}</select
      ></label
    >
    <label>Data latency<select
        value={latency}
        onchange={(e) =>
          (latency = e.currentTarget.value as SearchFilters['latency'])}
        >{#each latencies as [value, label]}<option value={value}>{label}</option
          >{/each}</select
      ></label
    >
    <button
      class="text-action"
      onclick={() => {
        venue = 'all'
        country = 'all'
        currency = 'all'
        latency = 'all'
      }}>Reset filters</button
    >
  </div>
{/if}
{#if loading}
  <p class="search-note">Discovering markets from enabled providers...</p>
{/if}
{#if remotePending}
  <p class="search-note"><RefreshCw size={12} /> Searching provider catalogues...</p>
{/if}
{#each failures as failure}<p class="search-note error">
    {exchangeMeta[failure.id].label}: {failure.error}
    <button class="text-action" onclick={discover}>Retry</button>
  </p>{/each}
<div class="result-list">
  {#each filtered as instrument, index (instrument.key)}
    {@const row = stats[instrument.key]}
    {@const pct = pctOf(instrument)}
    {@const last = row?.markPrice ?? row?.midPrice ?? row?.price}
    {@const latency = latencyOf(instrument)}
    <div
      id={'market-result-' + index}
      class:cursor-result={index === cursor}
      class="result"
      class:current={instrument.key === current}
    >
      <button class="result-asset" onclick={() => select(instrument.key)}
        ><Coin symbol={instrument.base} /><span class="result-lines"
          ><b>{instrument.display}</b><small
            >{instrument.name ?? marketName(instrument.base)}
            {#if instrument.listingExchange && instrument.listingExchange !== exchangeMeta[instrument.exchange].label}· {instrument.listingExchange}{/if}</small
          ></span
        ><span class="result-venue"
          ><em class="exchange-tag"
            ><i style:background={exchangeMeta[instrument.exchange].color}
            ></i>{exchangeLabel(instrument.exchange)}</em
          ><em class="type-tag">{typeLabel(instrument)}</em
          ><em
            class="latency-tag"
            class:delayed={latency === 'delayed' || latency === 'eod' || latency === 'historical'}
            title={latency === 'realtime'
              ? 'Provider reports real-time data'
              : 'Provider reports ' + latency + ' data'}
            >{latency === 'realtime'
              ? 'LIVE'
              : latency === 'eod'
                ? 'EOD'
                : latency === 'delayed'
                  ? 'DELAYED'
                  : latency === 'historical'
                    ? 'HISTORICAL'
                    : 'LATENCY?'}</em
          ><em class="asset-tag" title={sessionHint(instrument)}
            >{instrument.assetClass ? assetClassLabel(instrument.assetClass) : ''}{#if instrument.linkedAssetClass}&nbsp;· {assetClassLabel(instrument.linkedAssetClass)}-linked{/if}</em
          ></span
        ><span
          class="result-price"
          title={row?.markPrice != null
            ? 'Mark price'
            : row?.midPrice != null
              ? 'Mid price'
              : 'Last traded price'}
          >{last !== undefined
            ? price(last, priceDecimals(instrument, last))
            : '-'}<small class:up={pct >= 0} class:down={pct < 0}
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
      {available
        ? 'No matching markets'
        : loading
          ? 'Loading markets...'
          : 'Market discovery is unavailable. Check your connection or enable a provider in Market data settings.'}
    </div>{/each}
  {#if filtered.length >= limit}
    <button class="text-action load-more" onclick={() => (limit += 120)}
      >Show more results</button
    >
  {/if}
</div>

<style>
  .result-lines {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .result-venue {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    justify-content: flex-end;
  }
  .asset-tabs {
    display: flex;
    gap: 4px;
    padding: 6px 14px 0;
    flex-wrap: wrap;
  }
  .asset-tabs button {
    border: 1px solid var(--edge);
    background: transparent;
    color: var(--muted);
    border-radius: 999px;
    padding: 3px 10px;
    font-size: 11px;
    cursor: pointer;
  }
  .asset-tabs button.active {
    color: var(--text);
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
  }
  .search-filters {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 8px;
    align-items: end;
    padding: 8px 14px;
    border-bottom: 1px solid var(--edge);
  }
  .search-filters label {
    display: grid;
    gap: 3px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .search-filters select {
    background: var(--panel);
    color: var(--text);
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 4px 6px;
    font-size: 12px;
  }
  .latency-tag {
    font-style: normal;
    font-size: 9px;
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid var(--edge);
    color: var(--muted);
  }
  .latency-tag.delayed {
    color: #f7b955;
    border-color: #f7b955;
  }
  .load-more {
    margin: 10px auto 18px;
  }
</style>
