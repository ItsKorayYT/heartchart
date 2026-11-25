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
    priceDecimals,
    marketName,
  } from '../lib/market'
  import type {
    ExchangeId,
    Instrument,
    MarketKey,
    MarketStats,
    OrderBook,
    Trade,
  } from '../lib/exchanges/types'
  import {
    exchangeLabel,
    exchangeMeta,
    parseMarketKey,
  } from '../lib/exchanges/identity'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import { read, save } from '../lib/storage'
  let {
    markets,
    stats,
    market,
    watch,
    trades,
    select,
    search,
    live,
    mobile = false,
    lists,
    listId,
    setLists,
    setList,
    hub,
    activeContext,
    objects,
    enabled,
  }: {
    lists: { id: string; name: string; symbols: MarketKey[] }[]
    listId: string
    setLists: (v: typeof lists) => void
    setList: (id: string) => void
    hub: ExchangeHub
    activeContext?: MarketStats
    objects: () => void
    markets: Instrument[]
    stats: Record<MarketKey, MarketStats>
    market: MarketKey
    watch: MarketKey[]
    trades: Trade[]
    select: (key: MarketKey) => void
    search: () => void
    live: boolean
    mobile?: boolean
    enabled: Record<ExchangeId, boolean>
  } = $props()
  let bookHeight = $state(0)
  const depth = $derived(
    Math.max(1, Math.min(8, Math.floor((bookHeight - 34) / 44))),
  )
  let tab = $state<'trades' | 'details' | 'book'>('trades'),
    book = $state.raw<OrderBook>(),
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
    const key = market
    const active = tab === 'book'
    book = undefined
    if (!active) return
    const controller = new AbortController()
    let live = false
    void hub.book(key, 50).then((snapshot) => {
      if (!controller.signal.aborted && !live && snapshot) book = snapshot
    })
    const stop = hub.subscribeBook(key, (update) => {
      if (controller.signal.aborted) return
      live = true
      book = update
    })
    return () => {
      controller.abort()
      stop()
    }
  })
  $effect(() => {
    save('watchCollapsed', collapsed)
    save('watchHeight', split)
    save('watchSort', sortKey)
    save('watchReverse', reverse)
    save('watchPx', showPx)
    save('watchPct', showPct)
  })
  function reorder(s: MarketKey, to: MarketKey) {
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
  const lookup = $derived(new Map(markets.map((m) => [m.key, m])))
  const chosen = $derived(lookup.get(market))
  const ctx = $derived(activeContext ?? stats[market])
  const base = $derived(
    chosen?.base ?? parseMarketKey(market)?.symbol.split(/[-/]/)[0] ?? market,
  )
  const rows = $derived.by(() => {
    const a = [...watch]
    if (sortKey === 'custom') return a
    const value = (key: MarketKey) => {
      const instrument = lookup.get(key)
      const row = stats[key]
      const mid = row?.midPrice ?? row?.markPrice ?? row?.price
      return sortKey === 'price'
        ? (mid ?? Number.NaN)
        : (row?.changePct ??
          (mid !== undefined && row?.prevDayPrice
            ? change(mid, row.prevDayPrice)
            : Number.NaN))
    }
    a.sort((x, y) =>
      sortKey === 'symbol'
        ? (lookup.get(x)?.display ?? x).localeCompare(
            lookup.get(y)?.display ?? y,
          )
        : value(y) - value(x),
    )
    return reverse ? a.reverse() : a
  })
  const clock = (t: number) => new Date(t).toISOString().slice(11, 19)
  const volume = $derived(ctx?.quoteVolume24h)
  const changeValue = $derived(
    ctx?.changePct ??
      (ctx?.price !== undefined && ctx.prevDayPrice
        ? change(ctx.price, ctx.prevDayPrice)
        : Number.NaN),
  )
  const formatInterval = (hours: number) =>
    Number.isInteger(hours) ? hours + 'h' : hours.toFixed(1) + 'h'
  const detailRows = $derived.by(() => {
    const instrument = chosen
    if (!instrument) return []
    const rows: [string, string][] = [
      ['Exchange', exchangeLabel(instrument.exchange)],
      ['Market type', instrument.type === 'perp' ? 'Perpetual' : 'Spot'],
      ['Base / quote', instrument.base + ' / ' + instrument.quote],
    ]
    if (ctx?.markPrice !== undefined)
      rows.push([
        'Mark price',
        price(ctx.markPrice, priceDecimals(instrument, ctx.markPrice)),
      ])
    if (ctx?.midPrice !== undefined)
      rows.push([
        'Mid price',
        price(ctx.midPrice, priceDecimals(instrument, ctx.midPrice)),
      ])
    if (ctx?.price !== undefined)
      rows.push([
        'Last price',
        price(ctx.price, priceDecimals(instrument, ctx.price)),
      ])
    if (trades[0])
      rows.push([
        'Last trade',
        price(trades[0].price, priceDecimals(instrument, trades[0].price)),
      ])
    rows.push(['24h change', percent(changeValue)])
    if (volume !== undefined) rows.push(['24h volume', '$' + compact(volume)])
    if (instrument.type === 'perp') {
      if (ctx?.openInterest !== undefined)
        rows.push([
          'Open interest',
          compact(ctx.openInterest) + ' ' + instrument.base,
        ])
      if (ctx?.openInterestValue !== undefined)
        rows.push(['OI notional', '$' + compact(ctx.openInterestValue)])
      if (ctx?.fundingRate !== undefined)
        rows.push([
          'Funding' +
            (ctx.fundingIntervalHours
              ? ' / ' + formatInterval(ctx.fundingIntervalHours)
              : ''),
          (ctx.fundingRate * 100).toFixed(4) + '%',
        ])
      if (instrument.maxLeverage)
        rows.push(['Max leverage', instrument.maxLeverage + '×'])
    }
    if (ctx?.oraclePrice !== undefined)
      rows.push([
        'Oracle price',
        price(ctx.oraclePrice, priceDecimals(instrument, ctx.oraclePrice)),
      ])
    if (ctx?.indexPrice !== undefined)
      rows.push([
        'Index price',
        price(ctx.indexPrice, priceDecimals(instrument, ctx.indexPrice)),
      ])
    if (instrument.tickSize)
      rows.push(['Price tick', String(instrument.tickSize)])
    if (instrument.stepSize)
      rows.push([
        'Quantity step',
        instrument.stepSize.toLocaleString('en-US', {
          maximumFractionDigits: 12,
        }),
      ])
    if (instrument.contractSize !== 1)
      rows.push([
        'Contract size',
        instrument.contractSize + ' ' + instrument.base,
      ])
    if (instrument.minNotional)
      rows.push(['Min notional', '$' + instrument.minNotional])
    return rows
  })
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
        style:grid-template-columns={'minmax(94px,1fr) ' +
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
            >Price</button
          >{/if}{#if showPct}<button
            class="sort-num"
            onclick={() => sortBy('change')}>24h %</button
          >{/if}
      </div>
      <div class="watch-rows">
        {#each rows as key (key)}
          {@const instrument = lookup.get(key)}
          {@const row = stats[key]}
          {@const px = instrument
            ? (row?.midPrice ?? row?.markPrice ?? row?.price ?? undefined)
            : undefined}
          {@const pct =
            row?.changePct ??
            (px !== undefined && row?.prevDayPrice
              ? change(px, row.prevDayPrice)
              : Number.NaN)}
          <button
            draggable="true"
            ondragstart={() => (drag = key)}
            ondragover={(e) => e.preventDefault()}
            ondrop={(e) => {
              e.preventDefault()
              reorder(drag, key)
            }}
            onkeydown={(e) => {
              if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                e.preventDefault()
                reorder(
                  key,
                  watch[watch.indexOf(key) + (e.key === 'ArrowUp' ? -1 : 1)],
                )
              }
            }}
            title={instrument
              ? 'Drag to reorder, or use Alt + arrow keys'
              : enabled[parseMarketKey(key)?.exchange ?? 'hyperliquid'] === false
                ? 'Enable this exchange in Application settings'
                : 'Discovering this market'}
            disabled={enabled[parseMarketKey(key)?.exchange ?? 'hyperliquid'] ===
              false}
            style:grid-template-columns={'minmax(94px,1fr) ' +
              (showPx ? 'minmax(54px,.65fr) ' : '') +
              (showPct ? 'minmax(52px,.5fr)' : '')}
            class="watch-row"
            class:selected={market === key}
            onclick={() => select(key)}
          >
            <span class="watch-asset"
              ><Coin symbol={instrument?.base ?? base} size={26} /><span
                ><b>{instrument?.display ?? parseMarketKey(key)?.symbol ?? key}</b
                ><small
                  >{instrument
                    ? marketName(instrument.base) +
                      ' · ' +
                      exchangeMeta[instrument.exchange].short +
                      (instrument.type === 'spot' ? ' SPOT' : '')
                    : 'Unavailable'}</small
                ></span
              ></span
            >{#if showPx}<span class="num"
                >{px !== undefined
                  ? price(px, priceDecimals(instrument, px))
                  : '—'}</span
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
          >{live ? 'Live' : 'Feed paused'} · {chosen?.display ?? base}</small
        >
      </div>
      <div class="book-level head">
        <span>Price {chosen?.quote ?? 'USD'}</span><span>Size {base}</span
        ><span>Orders</span>
      </div>
      {#if book && book.bids[0] && book.asks[0]}<div
          class="book-rows"
          bind:clientHeight={bookHeight}
        >
          {#each [1, 0] as side}{@const levels =
            (side ? book.asks : book.bids).slice(0, depth)}{#if !side}<div
                class="spread"
              >
                Spread<strong
                  >{price(
                    book.asks[0].price - book.bids[0].price,
                    priceDecimals(
                      chosen,
                      book.asks[0].price - book.bids[0].price,
                    ),
                  )}</strong
                >
              </div>{/if}{#each side ? [...levels].reverse() : levels as level}<div
                class="book-level"
                class:ask={!!side}
                style:--depth={(100 * level.size) /
                  Math.max(0.00000001, ...levels.map((v) => v.size)) +
                  '%'}
              >
                <span class:up={!side} class:down={!!side}
                  >{price(
                    level.price,
                    priceDecimals(chosen, level.price),
                  )}</span
                ><span
                  >{level.size.toLocaleString('en-US', {
                    maximumFractionDigits: chosen?.sizePrecision ?? 6,
                  })}</span
                ><span>{level.orders ?? '—'}</span>
              </div>{/each}{/each}
        </div>{:else}<p class="empty-text">Waiting for order book…</p>{/if}
    {:else if details}
      <div class="detail-title">
        <Coin symbol={base} size={29} /><span
          >{chosen?.display ?? base}
          <small
            >{exchangeLabel(chosen?.exchange)} ·
            {chosen?.type === 'perp' ? 'Perpetual' : 'Spot'}</small
          ></span
        >
      </div>
      {#each detailRows as v}<div class="detail-row">
          <span>{v[0]}</span><b>{v[1]}</b>
        </div>{/each}
      {#if !chosen}<p class="empty-text">
          {enabled[parseMarketKey(market)?.exchange ?? 'hyperliquid'] === false
            ? 'This market is unavailable while its exchange is disabled.'
            : 'Loading market details…'}
        </p>{/if}
    {:else}
      <div class="trade-head">
        <span>Price <em>{chosen?.quote ?? 'USD'}</em></span
        ><span>Size <em>{base}</em></span><span>Time <em>UTC</em></span>
      </div>
      <div class="trade-rows">
        {#each trades.slice(0, 32) as t (t.id)}<div class="trade-row">
            <span class:up={t.side === 'buy'} class:down={t.side === 'sell'}
              >{price(
                t.price,
                priceDecimals(chosen, t.price),
              )}</span
            ><span
              >{t.size.toLocaleString('en-US', {
                maximumFractionDigits: chosen?.sizePrecision ?? 6,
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

<style>
  .watch-asset b {
    white-space: nowrap;
  }
  .detail-title small {
    display: block;
    font-weight: 400;
    opacity: 0.65;
    margin-top: 2px;
  }
</style>
