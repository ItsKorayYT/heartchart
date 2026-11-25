<script lang="ts">
  import { Search, Star, X } from '@lucide/svelte'
  import { onMount } from 'svelte'
  import Coin from './Coin.svelte'
  import {
    change,
    percent,
    price,
    marketName,
    type Market,
  } from '../lib/market'
  let {
    markets,
    watch,
    select,
    toggle,
    close,
    symbol,
  }: {
    markets: Market[]
    watch: string[]
    select: (s: string) => void
    toggle: (s: string) => void
    close: () => void
    symbol: string
  } = $props()
  let query = $state(''),
    onlyStars = $state(false),
    input: HTMLInputElement
  onMount(() => input.focus())
  const filtered = $derived(
    markets
      .filter(
        (m) =>
          (!onlyStars || watch.includes(m.symbol)) &&
          (m.symbol + ' ' + marketName(m.symbol))
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
      .sort((a, b) => +b.context.dayNtlVlm - +a.context.dayNtlVlm),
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
    placeholder="Search symbol or market name"
    aria-label="Search symbol or market name"
    onkeydown={(e) => {
      if (e.key === 'Enter' && filtered[0]) select(filtered[0].symbol)
    }}
  /><kbd>↵</kbd>
</div>
<div class="filter-tabs">
  <button class:active={!onlyStars} onclick={() => (onlyStars = false)}
    >All markets <small>{markets.length}</small></button
  ><button class:active={onlyStars} onclick={() => (onlyStars = true)}
    ><Star size={12} /> Watchlist</button
  >
</div>
<div class="result-list">
  {#each filtered as m (m.symbol)}
    {@const pct = change(+m.context.markPx, +m.context.prevDayPx)}
    <div class="result" class:current={m.symbol === symbol}>
      <button class="result-asset" onclick={() => select(m.symbol)}
        ><Coin symbol={m.symbol} /><span
          ><b>{m.symbol}</b><small>{marketName(m.symbol)}</small></span
        ><span class="result-price"
          >{price(m.context.markPx)}<small
            class:up={pct >= 0}
            class:down={pct < 0}>{percent(pct)}</small
          ></span
        ></button
      ><button
        class="icon-btn"
        class:starred={watch.includes(m.symbol)}
        aria-label={(watch.includes(m.symbol) ? 'Remove ' : 'Add ') +
          m.symbol +
          ' in watchlist'}
        onclick={() => toggle(m.symbol)}
        ><Star
          size={16}
          fill={watch.includes(m.symbol) ? 'currentColor' : 'none'}
        /></button
      >
    </div>
  {:else}<div class="empty-text">
      {markets.length
        ? 'No matching markets'
        : 'Market discovery is unavailable. Reconnect to load markets.'}
    </div>{/each}
</div>
