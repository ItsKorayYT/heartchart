<script lang="ts">
  import {
    Plus,
    ChevronDown,
    Star,
    Activity,
    SlidersHorizontal,
    Radio,
    BookOpen,
    Layers2,
    ChevronRight,
    ChevronUp,
    Settings2,
    ArrowUp,
    ArrowDown,
  } from '@lucide/svelte'
  import Coin from './Coin.svelte'
  import {
    change,
    percent,
    price,
    compact,
    precision,
    marketName,
    type Market,
    type Trade,
  } from '../lib/market'
  let {
    markets,
    symbol,
    watch,
    mids,
    trades,
    select,
    search,
    live,
    mobile = false,
    lists,
    listId,
    setLists,
    setList,
    stream,
    activeContext,
    objects,
  }: {
    lists: { id: string; name: string; symbols: string[] }[]
    listId: string
    setLists: (v: typeof lists) => void
    setList: (id: string) => void
    stream?: ExchangeStream
    activeContext?: Context
    objects: () => void
    markets: Market[]
    symbol: string
    watch: string[]
    mids: Record<string, string>
    trades: Trade[]
    select: (s: string) => void
    search: () => void
    live: boolean
    mobile?: boolean
  } = $props()
  import type { ExchangeStream } from '../lib/stream'
  import type { Context } from '../lib/market'
  import { read, save } from '../lib/storage'
  interface Level {
    px: string
    sz: string
    n: number
  }
  interface Book {
    coin: string
    time: number
    levels: [Level[], Level[]]
  }
  let bookHeight = $state(0)
  const depth = $derived(
    Math.max(1, Math.min(12, Math.floor((bookHeight - 34) / 44))),
  )
  let tab = $state<'trades' | 'details' | 'book'>('trades'),
    book = $state.raw<Book>(),
    config = $state(false),
    collapsed = $state(read('watchCollapsed', false)),
    name = $state(''),
    confirm = $state(false),
    drag = '',
    sortKey = $state(read('watchSort', 'custom')),
    reverse = $state(read('watchReverse', false)),
    showPx = $state(read('watchPx', true)),
    showPct = $state(read('watchPct', true))
  let split = $state(read('watchHeight', 0)),
    inner: HTMLDivElement,
    dragSplit = false
  function splitTo(y: number) {
    split = Math.max(
      20,
      Math.min(
        82,
        (100 * (y - inner.getBoundingClientRect().top)) / inner.clientHeight,
      ),
    )
  }
  const list = $derived(lists.find((l) => l.id === listId) ?? lists[0])
  $effect(() => {
    const coin = symbol,
      ws = stream
    book = undefined
    if (!ws || tab !== 'book') return
    return ws.subscribe<Book>({ type: 'l2Book', coin }, (d) => {
      if (d.coin === coin && d.levels?.length === 2) book = d
    })
  })
  $effect(() => {
    save('watchCollapsed', collapsed)
    save('watchHeight', split)
    save('watchSort', sortKey)
    save('watchReverse', reverse)
    save('watchPx', showPx)
    save('watchPct', showPct)
  })
  function reorder(s: string, to: string) {
    const a = [...watch],
      i = a.indexOf(s),
      j = a.indexOf(to)
    if (i < 0 || j < 0 || i === j) return
    a.splice(i, 1)
    a.splice(j, 0, s)
    setLists(lists.map((l) => (l.id === list.id ? { ...l, symbols: a } : l)))
    sortKey = 'custom'
  }
  function sortBy(k: string) {
    if (sortKey === k) reverse = !reverse
    else {
      sortKey = k
      reverse = false
    }
  }
  function createList() {
    if (!name.trim()) return
    const id = crypto.randomUUID()
    setLists([...lists, { id, name: name.trim(), symbols: [] }])
    setList(id)
    name = ''
  }
  const details = $derived(tab === 'details')
  const lookup = $derived(new Map(markets.map((m) => [m.symbol, m])))
  const chosen = $derived(lookup.get(symbol))
  const ctx = $derived(activeContext ?? chosen?.context)
  const rows = $derived.by(() => {
    const a = [...watch]
    if (sortKey === 'custom') return a
    const value = (s: string) => {
      const c = lookup.get(s)?.context
      const mid = +(mids[s] ?? c?.midPx ?? NaN)
      return sortKey === 'price' ? mid : change(mid, +(c?.prevDayPx ?? 0))
    }
    a.sort((x, y) =>
      sortKey === 'symbol' ? x.localeCompare(y) : value(y) - value(x),
    )
    return reverse ? a.reverse() : a
  })
  const clock = (t: number) => new Date(t).toISOString().slice(11, 19)
</script>

<div bind:this={inner} class="side-inner" class:mobile-view={mobile}>
  <section
    style:flex-basis={split && !collapsed ? split + '%' : undefined}
    style:max-height={split && !collapsed ? '82%' : undefined}
    class="watch-pane"
    class:watch-collapsed={collapsed}
  >
    <div class="pane-title">
      <h2>
        <button
          class="pane-toggle"
          aria-label="Collapse watchlist"
          onclick={() => (collapsed = !collapsed)}
          >{#if collapsed}<ChevronRight size={13} />{:else}<ChevronDown
              size={13}
            />{/if}</button
        >Watchlist
      </h2>
      <div class="side-head-actions">
        <button
          class="icon-btn small"
          title="Watchlist options"
          aria-label="Watchlist options"
          onclick={() => {
            config = !config
            collapsed = false
          }}><Settings2 size={14} /></button
        >
        <button
          class="icon-btn small"
          title="Manage watchlist"
          aria-label="Manage watchlist"
          onclick={search}><Plus size={17} /></button
        >
      </div>
    </div>
    {#if !collapsed}<div class="list-picker">
        <Star size={12} /><select
          aria-label="Active watchlist"
          value={list.id}
          onchange={(e) => {
            setList(e.currentTarget.value)
            confirm = false
          }}
          >{#each lists as l}<option value={l.id}>{l.name}</option
            >{/each}</select
        ><span>{watch.length} symbols</span>
      </div>
      {#if config}<div class="watch-config">
          <div class="inline-form">
            <input
              aria-label="Watchlist name"
              placeholder="Watchlist name"
              bind:value={name}
            /><button disabled={!name.trim()} onclick={createList}
              >Create</button
            >
          </div>
          {#if list.id !== 'favorites'}<button
              disabled={!name.trim()}
              onclick={() => {
                setLists(
                  lists.map((l) =>
                    l.id === list.id ? { ...l, name: name.trim() } : l,
                  ),
                )
                name = ''
              }}>Rename</button
            ><button onclick={() => (confirm = !confirm)}>Delete list</button
            >{#if confirm}<button
                onclick={() => {
                  const id = list.id
                  setList(lists[0].id)
                  setLists(lists.filter((l) => l.id !== id))
                  confirm = false
                }}>Confirm delete</button
              >{/if}{/if}<label
            ><input type="checkbox" bind:checked={showPx} />Mid price</label
          ><label><input type="checkbox" bind:checked={showPct} />24h %</label
          ><button onclick={() => (sortKey = 'custom')}>Custom order</button>
        </div>{/if}
      <div
        class="watch-head"
        style:grid-template-columns={'minmax(74px,1fr) ' +
          (showPx ? 'minmax(54px,.65fr) ' : '') +
          (showPct ? 'minmax(52px,.5fr)' : '')}
      >
        <button
          onclick={() => sortBy('symbol')}
          title="Toggle alphabetical order"
          >Symbol <ChevronDown
            size={11}
            class={reverse ? 'rotated' : ''}
          /></button
        >{#if showPx}<button class="sort-num" onclick={() => sortBy('price')}
            >Mid price</button
          >{/if}{#if showPct}<button
            class="sort-num"
            onclick={() => sortBy('change')}>24h %</button
          >{/if}
      </div>
      <div class="watch-rows">
        {#each rows as s (s)}
          {@const m = lookup.get(s)}{@const px =
            mids[s] ?? m?.context.midPx ?? undefined}{@const pct =
            m && px ? change(+px, +m.context.prevDayPx) : NaN}
          <button
            draggable="true"
            ondragstart={() => (drag = s)}
            ondragover={(e) => e.preventDefault()}
            ondrop={(e) => {
              e.preventDefault()
              reorder(drag, s)
            }}
            onkeydown={(e) => {
              if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault()
                reorder(
                  s,
                  watch[watch.indexOf(s) + (e.key === 'ArrowUp' ? -1 : 1)],
                )
              }
            }}
            title="Drag to reorder, or use Alt + arrow keys"
            style:grid-template-columns={'minmax(74px,1fr) ' +
              (showPx ? 'minmax(54px,.65fr) ' : '') +
              (showPct ? 'minmax(52px,.5fr)' : '')}
            class="watch-row"
            class:selected={symbol === s}
            onclick={() => select(s)}
          >
            <span class="watch-asset"
              ><Coin symbol={s} size={26} /><span
                ><b>{s}</b><small>{marketName(s)}</small></span
              ></span
            >{#if showPx}<span class="num"
                >{price(
                  px,
                  px ? precision(+px, m?.sizeDecimals) : undefined,
                )}</span
              >{/if}{#if showPct}<span
                class="change num"
                class:up={pct >= 0}
                class:down={pct < 0}>{percent(pct)}</span
              >{/if}
          </button>{/each}
        {#if !rows.length}<div class="empty-text">
            Star a market to add it here.
          </div>{/if}
      </div>
      <button class="add-symbol" onclick={search}
        ><Plus size={14} /> Add symbol</button
      >
    {/if}
  </section>
  <button
    class="section-resize"
    aria-label="Resize watchlist height"
    title="Resize watchlist height"
    onpointerdown={(e) => {
      dragSplit = true
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onpointermove={(e) => {
      if (dragSplit) splitTo(e.clientY)
    }}
    onlostpointercapture={() => (dragSplit = false)}
    onkeydown={(e) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        split = Math.max(
          20,
          Math.min(82, (split || 60) + (e.key === 'ArrowUp' ? -3 : 3)),
        )
      }
    }}
  ></button>
  <section class="tape-pane">
    <div class="tape-tabs">
      <button class:active={tab === 'trades'} onclick={() => (tab = 'trades')}
        ><Activity size={15} />Trades</button
      ><button
        class:active={details}
        onclick={() => (tab = 'details')}
        title="Market details"><SlidersHorizontal size={14} />Details</button
      ><button class:active={tab === 'book'} onclick={() => (tab = 'book')}
        ><BookOpen size={14} />Book</button
      ><button
        class="side-objects"
        title="Drawing object manager"
        aria-label="Open object manager"
        onclick={objects}><Layers2 size={14} /></button
      >
    </div>
    {#if tab === 'book'}<div class="book-head">
        <b>Order book</b><small
          >{live ? 'Level 2' : 'Feed paused'} · {symbol}</small
        >
      </div>
      <div class="book-level head">
        <span>Price USD</span><span>Size {symbol}</span><span>Orders</span>
      </div>
      {#if book && book.levels[0][0] && book.levels[1][0]}<div
          class="book-rows"
          bind:clientHeight={bookHeight}
        >
          {#each [1, 0] as side}{@const levels = book.levels[side].slice(
              0,
              depth,
            )}{#if !side}<div class="spread">
                Spread<strong
                  >{price(
                    +book.levels[1][0].px - +book.levels[0][0].px,
                    precision(+book.levels[0][0].px, chosen?.sizeDecimals),
                  )}</strong
                >
              </div>{/if}{#each side ? levels.reverse() : levels as l}<div
                class="book-level"
                class:ask={!!side}
                style:--depth={(100 * +l.sz) /
                  Math.max(...levels.map((v) => +v.sz)) +
                  '%'}
              >
                <span class:up={!side} class:down={!!side}>{price(l.px)}</span
                ><span>{l.sz}</span><span>{l.n}</span>
              </div>{/each}{/each}
        </div>{:else}<p class="empty-text">Waiting for order book…</p>{/if}
    {:else if details}
      <div class="detail-title">
        <Coin {symbol} size={29} /><span>{marketName(symbol)} perpetual</span>
      </div>
      {#each [['Mark price', price(ctx?.markPx)], ['Mid price', price(mids[symbol] ?? ctx?.midPx ?? undefined)], ['Last trade', price(trades[0]?.px)], ['24h change', ctx ? percent(change(+ctx.markPx, +ctx.prevDayPx)) : '—'], ['Oracle price', price(ctx?.oraclePx)], ['24h volume', ctx ? '$' + compact(+ctx.dayNtlVlm) : '—'], ['Open interest', ctx ? compact(+ctx.openInterest) + ' ' + symbol : '—'], ['Hourly funding', ctx ? (+ctx.funding * 100).toFixed(4) + '%' : '—'], ['Max leverage', chosen ? chosen.maxLeverage + '×' : '—']] as v}<div
          class="detail-row"
        >
          <span>{v[0]}</span><b>{v[1]}</b>
        </div>{/each}
    {:else}
      <div class="trade-head">
        <span>Price <em>USD</em></span><span>Size <em>{symbol}</em></span><span
          >Time <em>UTC</em></span
        >
      </div>
      <div class="trade-rows">
        {#each trades.slice(0, 32) as t (t.tid)}<div class="trade-row">
            <span class:up={t.side === 'B'} class:down={t.side === 'A'}
              >{price(t.px, precision(+t.px, chosen?.sizeDecimals))}</span
            ><span
              >{Number(t.sz).toLocaleString('en-US', {
                maximumFractionDigits: chosen?.sizeDecimals ?? 6,
              })}</span
            ><time>{clock(t.time)}</time>
          </div>{/each}
        {#if !trades.length}<div class="empty-text">
            <Radio size={15} />{live
              ? 'Waiting for trades'
              : 'Waiting for exchange feed'}
          </div>{/if}
      </div>
    {/if}
  </section>
</div>
