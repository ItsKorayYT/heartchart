<script lang="ts">
  /** Search and filter controls for the journal list and analytics. */
  import { RotateCcw, Search } from '@lucide/svelte'
  import {
    journalMarkets,
    journalStrategies,
    journalTags,
  } from '../../lib/journal'
  import type { JournalFilter, JournalTrade } from '../../lib/journal/types'
  import type { PositionSide } from '../../lib/trading/types'

  let {
    filter,
    entries,
    shown,
    total,
    update,
  }: {
    filter: JournalFilter
    entries: JournalTrade[]
    shown: number
    total: number
    update: (filter: JournalFilter) => void
  } = $props()

  function pad(value: number) {
    return String(value).padStart(2, '0')
  }

  function set<K extends keyof JournalFilter>(key: K, value: JournalFilter[K]) {
    const next: JournalFilter = { ...filter }
    if (value === undefined || value === '' || value === 'all') delete next[key]
    else next[key] = value
    update(next)
  }

  function dateValue(ms: number | undefined) {
    if (ms === undefined || !Number.isFinite(ms)) return ''
    const date = new Date(ms)
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  }

  function dayStart(text: string) {
    const value = text.trim()
    if (!value) return undefined
    const [year, month, day] = value.split('-').map(Number)
    if (!year || !month || !day) return undefined
    const ms = new Date(year, month - 1, day, 0, 0, 0, 0).getTime()
    return Number.isFinite(ms) ? ms : undefined
  }

  function dayEnd(text: string) {
    const start = dayStart(text)
    return start === undefined ? undefined : start + 86_400_000 - 1
  }

  const strategies = $derived(journalStrategies(entries))
  const tags = $derived(journalTags(entries))
  const markets = $derived(journalMarkets(entries))
  const active = $derived.by(() => {
    const count = [
      filter.search,
      filter.source,
      filter.direction,
      filter.outcome,
      filter.marketKey,
      filter.strategy,
      filter.tag,
      filter.minRating,
      filter.from,
      filter.to,
    ].filter((value) => value !== undefined && value !== '' && value !== 'all').length
    return count
  })
  const ratingOptions = [1, 2, 3, 4, 5]
</script>

<section class="filters" aria-label="Journal filters">
  <label class="search">
    <Search size={13} aria-hidden="true" />
    <input
      type="search"
      data-testid="journal-search"
      aria-label="Search journal"
      placeholder="Search instrument, strategy, tags or notes"
      value={filter.search ?? ''}
      oninput={(event) => set('search', event.currentTarget.value)}
    />
  </label>

  <div class="filter-grid">
    <label class="field">
      <span>Source</span>
      <select
        data-testid="journal-source-filter"
        aria-label="Filter by source"
        value={filter.source ?? 'all'}
        onchange={(event) =>
          set('source', event.currentTarget.value as JournalFilter['source'])}
      >
        <option value="all">All sources</option>
        <option value="manual">Manual</option>
        <option value="paper">Simulated (paper)</option>
        <option value="replay">Historical replay</option>
      </select>
    </label>

    <label class="field">
      <span>Instrument</span>
      <select
        aria-label="Filter by instrument"
        value={filter.marketKey ?? ''}
        onchange={(event) => set('marketKey', event.currentTarget.value)}
      >
        <option value="">All instruments</option>
        {#each markets as market (market.key)}
          <option value={market.key}>{market.display}</option>
        {/each}
      </select>
    </label>

    <label class="field">
      <span>Strategy</span>
      <select
        aria-label="Filter by strategy"
        value={filter.strategy ?? ''}
        onchange={(event) => set('strategy', event.currentTarget.value)}
      >
        <option value="">All strategies</option>
        {#each strategies as strategy (strategy)}
          <option value={strategy}>{strategy}</option>
        {/each}
      </select>
    </label>

    <label class="field">
      <span>Tag</span>
      <select
        aria-label="Filter by tag"
        value={filter.tag ?? ''}
        onchange={(event) => set('tag', event.currentTarget.value)}
      >
        <option value="">All tags</option>
        {#each tags as tag (tag)}
          <option value={tag}>{tag}</option>
        {/each}
      </select>
    </label>

    <label class="field">
      <span>Direction</span>
      <select
        aria-label="Filter by direction"
        value={filter.direction ?? 'all'}
        onchange={(event) =>
          set(
            'direction',
            event.currentTarget.value === 'long' || event.currentTarget.value === 'short'
              ? (event.currentTarget.value as PositionSide)
              : 'all',
          )}
      >
        <option value="all">Long &amp; short</option>
        <option value="long">Long</option>
        <option value="short">Short</option>
      </select>
    </label>

    <label class="field">
      <span>Outcome</span>
      <select
        aria-label="Filter by outcome"
        value={filter.outcome ?? 'all'}
        onchange={(event) =>
          set('outcome', event.currentTarget.value as JournalFilter['outcome'])}
      >
        <option value="all">All outcomes</option>
        <option value="win">Wins</option>
        <option value="loss">Losses</option>
      </select>
    </label>

    <label class="field">
      <span>Min rating</span>
      <select
        aria-label="Filter by minimum rating"
        value={filter.minRating === undefined ? '' : String(filter.minRating)}
        onchange={(event) => {
          const value = event.currentTarget.value
          set('minRating', value ? Number(value) : undefined)
        }}
      >
        <option value="">Any rating</option>
        {#each ratingOptions as rating (rating)}
          <option value={String(rating)}>{rating}+ stars</option>
        {/each}
      </select>
    </label>

    <label class="field">
      <span>From (exit)</span>
      <input
        type="date"
        aria-label="Filter from exit date"
        value={dateValue(filter.from)}
        onchange={(event) => set('from', dayStart(event.currentTarget.value))}
      />
    </label>

    <label class="field">
      <span>To (exit)</span>
      <input
        type="date"
        aria-label="Filter to exit date"
        value={dateValue(filter.to)}
        onchange={(event) => set('to', dayEnd(event.currentTarget.value))}
      />
    </label>
  </div>

  <div class="filter-foot">
    <span class="count" role="status" aria-live="polite">
      <b>{shown}</b> of <b>{total}</b> trades
      {#if active}<em>{active} filter{active === 1 ? '' : 's'} active</em>{/if}
    </span>
    <button type="button" aria-label="Clear all journal filters" onclick={() => update({})}>
      <RotateCcw size={12} /> Clear
    </button>
  </div>
</section>

<style>
  .filters {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 7px 12px;
    border-block-end: 1px solid var(--edge);
    background: var(--panel);
    flex: none;
    font-size: 12px;
  }
  .search {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    color: var(--dim);
  }
  .search:focus-within {
    border-color: var(--purple);
  }
  .search input {
    flex: 1;
    min-width: 0;
    min-height: 26px;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 12px;
    outline: none;
  }
  .filter-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(118px, 1fr));
    gap: 5px;
  }
  .field {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .field span {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  select,
  input[type='date'] {
    width: 100%;
    min-height: 25px;
    padding: 1px 4px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    color: inherit;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .filter-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
  }
  .count {
    color: var(--muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  .count em {
    color: var(--dim);
    font-style: normal;
    margin-inline-start: 4px;
  }
  .count b {
    color: var(--fg, inherit);
    font-weight: 600;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 25px;
    padding: 2px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  button:hover {
    color: var(--purple);
    border-color: var(--purple);
  }
  @media (max-width: 520px) {
    .filters {
      padding: 6px 9px;
    }
    .filter-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    select,
    input[type='date'] {
      min-height: 30px;
    }
  }
</style>
