<script lang="ts">
  import {
    Search,
    Star,
    X,
    Filter,
    RefreshCw,
    ChevronDown,
    ChevronUp,
    Settings2,
    History, List, ArrowDownWideNarrow, Layers, Coins, Repeat2, CalendarDays,
    Building2, LayoutGrid, ArrowLeftRight, Gem, ChartLine,
  } from '@lucide/svelte'
  import { onMount, untrack } from 'svelte'
  import Coin from './Coin.svelte'
  import {
    percent,
    price,
    marketName,
    priceDecimals,
  } from '../lib/market'
  import {
    exchangeMeta,
    exchangeLabel,
    marketTypeLabel,
    assetClassLabel,
  } from '../lib/exchanges/identity'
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
    marketChange,
    type MarketOrder,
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
    retry,
    openSettings,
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
    retry?: (exchange?: ExchangeId) => void
    openSettings?: () => void
    hub?: ExchangeHub
    loadSecondary?: () => void
  } = $props()

  type Category = 'all' | AssetClass | 'perp'
  const categoryIcons = { all: Layers, crypto: Coins, perp: Repeat2, futures: CalendarDays,
    equity: Building2, etf: LayoutGrid, forex: ArrowLeftRight, commodity: Gem, index: ChartLine }
  const allCategories: [Category, string][] = [
    ['all', 'All'],
    ['crypto', 'Crypto'],
    ['perp', 'Perpetuals'],
    ['futures', 'Futures'],
    ['equity', 'Stocks'],
    ['etf', 'ETFs'],
    ['forex', 'Forex'],
    ['commodity', 'Commodities'],
    ['index', 'Indices'],
  ]
  const latencies = [
    ['all', 'Any latency'],
    ['realtime', 'Real time'],
    ['delayed', 'Delayed'],
    ['eod', 'End of day'],
    ['historical', 'Historical'],
  ] as const

  let cursor = $state(0)
  let order = $state<MarketOrder>('relevance')
  let query = $state(''),
    onlyRecent = $state(false),
    onlyStars = $state(false),
    category = $state<Category>('all'),
    typeFilter = $state<'all' | 'spot' | 'perp' | 'futures'>('all'),
    venue = $state<'all' | ExchangeId>('all'),
    country = $state('all'),
    currency = $state('all'),
    latency = $state<'all' | SearchFilters['latency']>('all'),
    showFilters = $state(false),
    showStatus = $state(false),
    limit = $state(120),
    remote = $state.raw<Instrument[]>([]),
    remotePending = $state(false),
    clock = $state(Date.now()),
    input: HTMLInputElement

  onMount(() => {
    input.focus()
    discover()
    const timer = setInterval(() => {
      clock = Date.now()
    }, 1000)
    return () => clearInterval(timer)
  })

  const enabledMarkets = $derived(
    markets.filter((instrument) => enabled[instrument.exchange] !== false),
  )

  const marketCounts = $derived.by(() => {
    const counts = new Map<ExchangeId, number>()
    for (const m of enabledMarkets)
      counts.set(m.exchange, (counts.get(m.exchange) ?? 0) + 1)
    return counts
  })

  const hasFutures = $derived(
    enabledMarkets.some((m) => m.type === 'futures'),
  )

  const facets = $derived(searchFacets(enabledMarkets))

  /** Show only categories that are relevant to loaded markets (plus All/Crypto/Perps). */
  const visibleCategories = $derived.by(() => {
    const present = new Set<Category>(['all', 'crypto', 'perp'])
    for (const assetClass of facets.assetClasses) present.add(assetClass)
    if (hasFutures) present.add('futures')
    return allCategories.filter(([value]) => present.has(value) || category === value)
  })

  /**
   * Active exchange filter chips: only enabled providers that actually have
   * markets (live or cached), plus the currently selected venue if any.
   * Unavailable or unconfigured providers stay out of the active filter bar.
   */
  const activeExchanges = $derived(
    exchangeIds.filter(
      (id) =>
        enabled[id] !== false &&
        ((marketCounts.get(id) ?? 0) > 0 || venue === id),
    ),
  )

  const disabledExchanges = $derived(
    exchangeIds.filter((id) => enabled[id] === false),
  )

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

  const searchMarkets = $derived(remote.length ? mergeSearchResults(enabledMarkets, remote) : enabledMarkets)
  const matches = $derived.by(() => {
    const scope = onlyRecent ? searchMarkets.filter((m) => recent.includes(m.key)) : searchMarkets
    const rows = filterInstruments(scope, filters, {
      stats: untrack(() => stats),
      favorites: watch,
      enabled,
      order,
    })
    if (onlyRecent && order === 'relevance')
      rows.sort((a, b) => recent.indexOf(a.key) - recent.indexOf(b.key))
    return rows
  })
  const filtered = $derived(matches.slice(0, limit))

  const available = $derived(enabledMarkets.length)
  const loading = $derived(
    exchangeIds.some((id) => enabled[id] !== false && discovery[id]?.loading),
  )

  type StatusSeverity = 'ok' | 'stale' | 'restricted' | 'warn' | 'error'
  interface ProviderIssue {
    id: ExchangeId
    label: string
    badge: string
    message: string
    severity: StatusSeverity
    count: number
    loading: boolean
    cooldownSeconds: number
    canRetry: boolean
    needsConfig: boolean
  }

  const providerIssues = $derived.by<ProviderIssue[]>(() => {
    const out: ProviderIssue[] = []
    for (const id of exchangeIds) {
      if (enabled[id] === false) continue
      const state = discovery[id]
      if (!state) continue
      const count = marketCounts.get(id) ?? 0
      const hasError = !!state.error
      const isStale = !!state.stale && count > 0
      if (!hasError && !isStale) continue
      const cooldownMs =
        state.errorKind === 'rate-limit' && state.nextRetryAt
          ? Math.max(0, state.nextRetryAt - clock)
          : 0
      const cooldownSeconds = Math.ceil(cooldownMs / 1000)
      const kind = state.errorKind ?? ''
      let badge = 'Unavailable'
      let severity: StatusSeverity = 'warn'
      let needsConfig = false
      if (kind === 'credentials') needsConfig = true
      if (hasError && count > 0) {
        // A usable cached catalogue whose refresh failed is stale, whatever the
        // failure kind. Reporting only "connected" would imply that the listed
        // markets and prices are current.
        badge = 'Cached (stale)'
        severity = 'stale'
      } else if (kind === 'cors' || state.browserRestricted) {
        badge = 'Browser CORS'
        severity = 'restricted'
      } else if (kind === 'credentials') {
        badge = 'Needs key'
        severity = 'restricted'
      } else if (kind === 'rate-limit') {
        badge = cooldownSeconds > 0 ? `Rate limit (${cooldownSeconds}s)` : 'Rate limited'
        severity = 'warn'
      } else if (kind === 'timeout') {
        badge = 'Timed out'
        severity = 'warn'
      } else if (kind === 'outage') {
        badge = 'Temp outage'
        severity = 'warn'
      } else if (kind === 'offline') {
        badge = 'Offline'
        severity = 'warn'
      } else if (isStale && !hasError) {
        badge = 'Cached (stale)'
        severity = 'stale'
      } else if (hasError) {
        badge = count > 0 ? 'Cached (stale)' : 'Error'
        severity = count > 0 ? 'stale' : 'error'
      }
      const message = hasError
        ? state.error
        : `Showing ${count} cached markets while waiting to refresh.`
      out.push({
        id,
        label: exchangeMeta[id].label,
        badge,
        message,
        severity,
        count,
        loading: state.loading,
        cooldownSeconds,
        canRetry:
          !state.loading &&
          cooldownSeconds === 0 &&
          !state.browserRestricted &&
          kind !== 'credentials',
        needsConfig,
      })
    }
    return out
  })

  const connectedCount = $derived(
    exchangeIds.filter(
      (id) =>
        enabled[id] !== false &&
        (marketCounts.get(id) ?? 0) > 0 &&
        !discovery[id]?.stale &&
        !discovery[id]?.error,
    ).length,
  )
  const staleCount = $derived(
    providerIssues.filter((item) => item.count > 0 && item.severity === 'stale').length,
  )
  const unavailableCount = $derived(
    providerIssues.filter((item) => item.count === 0).length,
  )
  const retryableCount = $derived(
    providerIssues.filter((item) => item.canRetry && !item.needsConfig).length,
  )

  function retryOne(id: ExchangeId) {
    if (retry) retry(id)
    else if (hub) void hub.retryProvider(id)
    else discover()
  }

  function retryAll() {
    if (retry) retry()
    else if (hub) void hub.retryFailed()
    else discover()
  }

  // Reset venue if an exchange gets disabled while selected.
  $effect(() => {
    if (venue !== 'all' && enabled[venue] === false) venue = 'all'
  })

  // Secondary instrument groups (e.g. Hyperliquid HIP-3 namespaces) are only
  // loaded once the user actually searches or filters for perpetuals.
  $effect(() => {
    const needle = query.trim()
    if (needle.length >= 2 || category === 'perp') loadSecondary?.()
  })

  // Provider-side search for large catalogues (Twelve Data, EODHD).
  let remoteTimer: ReturnType<typeof setTimeout> | undefined
  let remoteController: AbortController | undefined
  $effect(() => {
    const needle = query.trim()
    const activeVenue = venue
    untrack(() => {
      clearTimeout(remoteTimer)
      remoteController?.abort()
      remote = []
      remotePending = false
      if (!hub || needle.length < 2) return
      const providers = exchangeIds.filter(
        (id) =>
          enabled[id] !== false &&
          (activeVenue === 'all' || activeVenue === id) &&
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
              const page = await providerSearch(
                hub!,
                id,
                needle,
                30,
                controller.signal,
              )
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
    void filters
    void onlyRecent
    void order
    limit = 120
    cursor = 0
  })
  // Cancel pending provider-side searches when the dialog closes.
  $effect(() => () => {
    clearTimeout(remoteTimer)
    remoteController?.abort()
  })

  function registerResult(instrument: Instrument) {
    if (hub && !hub.instrument(instrument.key)) hub.registerInstrument(instrument)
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
        const instrument = filtered[cursor] ?? filtered[0]
        registerResult(instrument)
        select(instrument.key)
      }
    }}
  /><kbd>↵</kbd>
</div>

<div class="filter-tabs" role="toolbar" aria-label="Market scope and type filters">
  <div class="filter-group" role="group" aria-label="List scope">
    <button
      class:active={!onlyStars && !onlyRecent}
      onclick={() => {
        onlyStars = false
        onlyRecent = false
      }}><List size={12} />All <small>{available}</small></button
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
      }}><History size={12} />Recent</button
    >
  </div>
  <div class="filter-group" role="group" aria-label="Market type">
    <button
      class:active={category !== 'perp' && typeFilter === 'all'}
      onclick={() => {
        if (category === 'perp') category = 'all'
        typeFilter = 'all'
      }}>All types</button
    ><button
      class:active={category !== 'perp' && typeFilter === 'spot'}
      onclick={() => {
        if (category === 'perp') category = 'all'
        typeFilter = 'spot'
      }}>Spot</button
    ><button
      class:active={typeFilter === 'perp' || category === 'perp'}
      onclick={() => {
        if (category === 'perp') category = 'all'
        typeFilter = 'perp'
      }}>Perps</button
    >{#if hasFutures}<button
        class:active={typeFilter === 'futures'}
        onclick={() => (typeFilter = 'futures')}>Futures</button
      >{/if}
  </div>
  <button
    class="filters-toggle"
    class:active={showFilters || activeFilterCount > 0}
    onclick={() => (showFilters = !showFilters)}
    ><Filter size={12} /> Filters{#if activeFilterCount}&nbsp;({activeFilterCount}){/if}</button
  >
</div>

<div class="exchange-filters" role="group" aria-label="Exchange filter">
  <button class:active={venue === 'all'} onclick={() => (venue = 'all')}
    >All exchanges</button
  >
  {#each activeExchanges as id (id)}{@const info = discovery[id]}<button
      class:active={venue === id}
      class:stale-chip={!!info?.stale}
      title={info?.stale
        ? `${exchangeMeta[id].label} — showing cached markets (stale)`
        : exchangeMeta[id].label}
      onclick={() => (venue = id)}
      ><i style:background={exchangeMeta[id].color}></i>{exchangeMeta[id].label}
      <small>{marketCounts.get(id) ?? 0}</small>{#if info?.stale}<span
          class="stale-dot"
          aria-label="Cached stale data"
        ></span>{/if}</button
    >{/each}
</div>

{#if visibleCategories.length > 1}
  <div class="asset-tabs" role="group" aria-label="Asset class">
    {#each visibleCategories as [value, label] (value)}{@const Icon = categoryIcons[value]}<button
        aria-pressed={category === value}
        class:active={category === value}
        onclick={() => (category = value)}><Icon size={12} />{label}</button
      >{/each}
  </div>
{/if}

{#if showFilters}
  <div class="search-filters">
    <label>Provider<select
        value={venue}
        onchange={(e) => {
          venue = e.currentTarget.value as 'all' | ExchangeId
          cursor = 0
        }}
        ><option value="all">All active providers</option>{#each activeExchanges as id (id)}<option
            value={id}
            >{exchangeMeta[id].label} ({marketCounts.get(id) ?? 0})</option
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

{#if loading || remotePending || providerIssues.length > 0 || disabledExchanges.length > 0}
  <div class="connection-status-bar">
    <button
      type="button"
      class="status-summary-btn"
      aria-expanded={showStatus}
      aria-controls="market-provider-status-panel"
      onclick={() => (showStatus = !showStatus)}
    >
      <span class="status-dots" aria-hidden="true">
        {#if connectedCount > 0}<i class="dot ok"></i>{/if}
        {#if staleCount > 0}<i class="dot stale"></i>{/if}
        {#if unavailableCount > 0}<i class="dot muted"></i>{/if}
      </span>
      <span class="status-summary-text">
        {#if loading}
          Updating exchanges…
        {:else if remotePending}
          Searching catalogues…
        {:else}
          {connectedCount} connected{#if staleCount > 0} · {staleCount} stale{/if}{#if unavailableCount > 0} · {unavailableCount} unavailable{/if}{#if disabledExchanges.length > 0 && unavailableCount === 0} · {disabledExchanges.length} off{/if}
        {/if}
      </span>
      {#if showStatus}<ChevronUp size={13} />{:else}<ChevronDown size={13} />{/if}
    </button>
    {#if retryableCount > 0}
      <button
        type="button"
        class="status-retry-all"
        onclick={retryAll}
        disabled={loading}
      >
        <RefreshCw size={11} /> Retry all
      </button>
    {/if}
  </div>

  {#if showStatus}
    <section
      id="market-provider-status-panel"
      class="connection-status-panel"
      aria-label="Provider connection status"
    >
      {#if providerIssues.length > 0}
        <ul class="provider-issue-list">
          {#each providerIssues as issue (issue.id)}
            <li class="provider-issue-row">
              <div class="issue-main">
                <span class="issue-head">
                  <i class={'dot ' + issue.severity} aria-hidden="true"></i>
                  <b>{issue.label}</b>
                  <span class={'issue-badge ' + issue.severity}>{issue.badge}</span>
                </span>
                <p class="issue-desc">{issue.message}</p>
              </div>
              <div class="issue-actions">
                {#if issue.needsConfig && openSettings}
                  <button
                    type="button"
                    class="issue-btn"
                    onclick={openSettings}
                  >Configure</button>
                {:else}
                  <button
                    type="button"
                    class="issue-btn"
                    disabled={!issue.canRetry}
                    onclick={() => retryOne(issue.id)}
                  >{issue.loading
                    ? 'Retrying…'
                    : issue.cooldownSeconds > 0
                      ? `Wait ${issue.cooldownSeconds}s`
                      : 'Retry'}</button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="status-all-ok">All enabled providers are connected.</p>
      {/if}
      {#if disabledExchanges.length > 0 || openSettings}
        <div class="status-panel-foot">
          {#if disabledExchanges.length > 0}
            <span class="status-off-note">
              Off / unconfigured: {disabledExchanges.map((id) => exchangeMeta[id].label).join(', ')}
            </span>
          {/if}
          {#if openSettings}
            <button type="button" class="issue-btn" onclick={openSettings}>
              <Settings2 size={11} /> Provider settings
            </button>
          {/if}
        </div>
      {/if}
    </section>
  {/if}
{/if}

<div class="results-heading">
  <span>{matches.length.toLocaleString()} {matches.length === 1 ? 'symbol' : 'symbols'}</span>
  <label><ArrowDownWideNarrow size={14} /><select bind:value={order} aria-label="Sort symbols">
    <option value="relevance">{onlyRecent ? 'Recently viewed' : 'Best match'}</option>
    <option value="symbol">Symbol A–Z</option><option value="volume">Highest 24h volume</option>
    <option value="gainers">Biggest gainers</option><option value="losers">Biggest losers</option>
  </select></label>
</div>
<div class="result-list">
  {#each filtered as instrument, index (instrument.key)}
    {@const row = stats[instrument.key]}
    {@const pct = marketChange(row)}
    {@const last = row?.markPrice ?? row?.midPrice ?? row?.price}
    {@const latency = latencyOf(instrument)}
    <div
      id={'market-result-' + index}
      class:cursor-result={index === cursor}
      class="result"
      class:current={instrument.key === current}
    >
      <button class="result-asset" onclick={() => { registerResult(instrument); select(instrument.key) }}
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
            class:delayed={latency === 'delayed' ||
              latency === 'eod' ||
              latency === 'historical'}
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
          >{#if instrument.linkedAssetClass}<em
              class="asset-tag"
              title={sessionHint(instrument)}
              >{assetClassLabel(instrument.linkedAssetClass)}-linked</em
            >{/if}</span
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
        onclick={() => { registerResult(instrument); toggle(instrument.key) }}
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
          ? 'Loading markets…'
          : 'No active markets available. Check connection status above or configure providers in settings.'}
    </div>{/each}
  {#if matches.length > limit}
    <button class="text-action load-more" onclick={() => (limit += 120)}
      >Show more results</button
    >
  {/if}
</div>

<style>
  .results-heading, .results-heading label, .asset-tabs button {
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .results-heading {
    justify-content: space-between;
    flex: none;
    padding: 5px 14px;
    border-bottom: 1px solid var(--edge);
    color: var(--muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .results-heading select {
    color: var(--ui-foreground);
    font: inherit;
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 3px 5px;
  }
  .filter-tabs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
    padding: 0 16px 9px;
    border-bottom: 1px solid var(--edge);
    flex: none;
    min-width: 0;
  }
  .filter-group {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-wrap: nowrap;
    min-width: 0;
  }
  .filters-toggle {
    margin-left: auto;
    white-space: nowrap;
  }
  .exchange-filters {
    display: flex;
    flex-wrap: nowrap;
    overflow-x: auto;
    overflow-y: hidden;
    align-items: center;
    gap: 5px;
    padding: 7px 16px;
    border-bottom: 1px solid var(--edge);
    flex: none;
    scrollbar-width: thin;
    max-width: 100%;
    -webkit-overflow-scrolling: touch;
  }
  .exchange-filters button {
    flex: none;
    white-space: nowrap;
  }
  .exchange-filters button.stale-chip {
    border-color: color-mix(in srgb, #e8b55d 45%, var(--edge));
  }
  .stale-dot {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: #e8b55d;
    display: inline-block;
    margin-left: 1px;
  }
  .asset-tabs {
    display: flex;
    flex-wrap: nowrap;
    overflow-x: auto;
    gap: 4px;
    padding: 6px 16px;
    border-bottom: 1px solid var(--edge);
    flex: none;
    scrollbar-width: none;
    max-width: 100%;
  }
  .asset-tabs::-webkit-scrollbar {
    display: none;
  }
  .asset-tabs button {
    flex: none;
    white-space: nowrap;
    border: 1px solid var(--edge);
    background: transparent;
    color: var(--muted);
    border-radius: 999px;
    padding: 2px 9px;
    font-size: 11px;
    cursor: pointer;
  }
  .asset-tabs button.active {
    color: var(--purple);
    border-color: color-mix(in srgb, var(--purple) 60%, var(--edge));
    background: var(--purple-bg);
  }
  .connection-status-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 16px;
    border-bottom: 1px solid var(--edge);
    background: color-mix(in srgb, currentColor 2.5%, transparent);
    flex: none;
    min-width: 0;
  }
  .status-summary-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    padding: 2px 4px;
    border-radius: 4px;
    font-size: 11px;
    color: var(--muted);
    text-align: left;
  }
  .status-summary-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .status-dots {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex: none;
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    display: inline-block;
    flex: none;
  }
  .dot.ok {
    background: #52ceaa;
  }
  .dot.stale,
  .dot.warn {
    background: #e8b55d;
  }
  .dot.muted,
  .dot.restricted {
    background: #7d798c;
  }
  .dot.error {
    background: #eb8494;
  }
  .status-retry-all {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    padding: 3px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    font-size: 11px;
    color: var(--purple);
    white-space: nowrap;
  }
  .connection-status-panel {
    flex: none;
    max-height: 185px;
    overflow-y: auto;
    border-bottom: 1px solid var(--edge);
    background: color-mix(in srgb, currentColor 3%, transparent);
    padding: 8px 16px;
    scrollbar-width: thin;
  }
  .provider-issue-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 7px;
  }
  .provider-issue-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    padding-bottom: 6px;
    border-bottom: 1px solid color-mix(in srgb, var(--edge) 60%, transparent);
  }
  .provider-issue-row:last-child {
    padding-bottom: 0;
    border-bottom: 0;
  }
  .issue-main {
    min-width: 0;
    flex: 1;
  }
  .issue-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 11.5px;
  }
  .issue-badge {
    font: 9px var(--mono);
    text-transform: uppercase;
    letter-spacing: 0.03em;
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid var(--edge);
    color: var(--muted);
  }
  .issue-badge.warn,
  .issue-badge.stale {
    color: #e8b55d;
    border-color: color-mix(in srgb, #e8b55d 45%, transparent);
  }
  .issue-badge.error {
    color: #eb8494;
    border-color: color-mix(in srgb, #eb8494 45%, transparent);
  }
  .issue-desc {
    margin-top: 3px;
    font-size: 11px;
    line-height: 1.4;
    color: var(--muted);
    word-break: break-word;
  }
  .issue-actions {
    flex: none;
    display: flex;
    align-items: center;
  }
  .issue-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 3px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    font-size: 11px;
    color: var(--purple);
    white-space: nowrap;
  }
  .status-all-ok {
    font-size: 11px;
    color: var(--muted);
  }
  .status-panel-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 8px;
    padding-top: 7px;
    border-top: 1px solid var(--edge);
  }
  .status-off-note {
    font-size: 10.5px;
    color: var(--muted);
    min-width: 0;
  }
  .result-lines {
    display: grid;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .result-lines b,
  .result-lines small {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .result-venue {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
    justify-content: flex-end;
    min-width: 0;
  }
  .search-filters {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
    gap: 8px;
    align-items: end;
    padding: 8px 16px;
    border-bottom: 1px solid var(--edge);
    flex: none;
  }
  .search-filters label {
    display: grid;
    gap: 3px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    min-width: 0;
  }
  .search-filters select {
    background: var(--panel);
    color: var(--text, inherit);
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 4px 6px;
    font-size: 12px;
    width: 100%;
    min-width: 0;
  }
  .latency-tag,
  .asset-tag {
    font-style: normal;
    font-size: 9px;
    padding: 1px 5px;
    border-radius: 3px;
    border: 1px solid var(--edge);
    color: var(--muted);
    white-space: nowrap;
  }
  .latency-tag.delayed {
    color: #f7b955;
    border-color: #f7b955;
  }
  .load-more {
    margin: 10px auto 18px;
  }
  @media (max-width: 700px) {
    .filter-tabs {
      padding: 0 12px 8px;
      gap: 5px;
    }
    .filter-tabs button {
      padding: 5px 7px;
      font-size: 11px;
    }
    .exchange-filters,
    .asset-tabs,
    .connection-status-bar,
    .connection-status-panel,
    .search-filters {
      padding-inline: 12px;
    }
    .result-venue .latency-tag,
    .result-venue .asset-tag {
      display: none;
    }
  }
</style>
