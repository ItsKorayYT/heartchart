<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import {
    Save,
    Camera,
    Command as CommandIcon,
    Columns2,
    Rows2,
    Grid2X2,
    Square,
    Layers2,
    Undo2,
    Redo2,
    Ellipsis,
    FolderOpen,
    Link2,
    Plus,
    Check,
    ArrowDownRight,
    ArrowUpRight,
    ChartArea,
    ChartCandlestick,
    ChartLine,
    ChartNoAxesCombined,
    ChevronDown,
    Expand,
    Keyboard,
    LayoutGrid,
    ListFilter,
    Maximize,
    Minimize,
    PanelRightClose,
    PanelRightOpen,
    PencilRuler,
    RotateCcw,
    Search,
    Settings2,
    SlidersHorizontal,
    Star,
    X,
  } from '@lucide/svelte'
  import Brand from './ui/Brand.svelte'
  import DayTrend from './ui/DayTrend.svelte'
  import Coin from './ui/Coin.svelte'
  import Sidebar from './ui/Sidebar.svelte'
  import ChartView from './ui/ChartView.svelte'
  import DrawingTools from './ui/DrawingTools.svelte'
  import { MarketSession } from './lib/workspace.svelte'
  import {
    intervals,
    change,
    price,
    precision,
    percent,
    compact,
    marketName,
    type Candle,
    type Interval,
  } from './lib/market'
  import {
    defaultAppearance,
    defaults,
    type Study,
    type Appearance,
  } from './lib/studies'
  import { read, save } from './lib/storage'
  import { exportCharts, type Capture } from './lib/export-chart'
  import ChartSettings from './ui/ChartSettings.svelte'
  import AppSettings from './ui/AppSettings.svelte'
  import CommandPalette from './ui/CommandPalette.svelte'
  import ObjectManager from './ui/ObjectManager.svelte'
  import Workspaces from './ui/Workspaces.svelte'
  import {
    drawingPrefix,
    globalDefaults,
    initialDesk,
    validateDesk,
    changeLayout,
    layouts,
    paneCount,
    snapshot,
    restore,
    clone,
    keyChord,
    defaultKeys,
    commandLabels,
    type Desk,
    type Layout,
    type Command,
    type SavedDesk,
    type GlobalOptions,
  } from './lib/desk'
  import { emptyDraw, type DrawingState } from './lib/drawings'
  type Modal =
    | 'layouts'
    | 'workspaces'
    | 'application'
    | 'palette'
    | 'objects'
    | 'markets'
    | 'indicators'
    | 'settings'
    | 'tools'
    | 'keys'
    | 'clear'
    | null
  let options = $state<GlobalOptions>(read('options', globalDefaults)),
    named = $state<SavedDesk[]>(read('named', [])),
    savedId = $state(read('savedId', ''))
  const launch = untrack(() => named.find((w) => w.id === options.startup))
  function initial() {
    try {
      return launch
        ? restore(launch)
        : validateDesk(read('desk', initialDesk(options)))
    } catch {
      return initialDesk(options)
    }
  }
  let desk = $state<Desk>(initial()),
    pane = $derived(desk.panes[desk.active]),
    symbol = $derived(pane.symbol),
    interval = $derived(pane.interval),
    appearance = $derived(pane.appearance),
    studies = $derived(pane.studies)
  let loadRevision = $state(0)
  let session = $state.raw<MarketSession>(),
    views = $state<Record<string, ChartView>>({}),
    view = $derived(views[pane.id])
  let lists = $state<{ id: string; name: string; symbols: string[] }[]>(
      read('lists', [
        {
          id: 'favorites',
          name: 'Favorites',
          symbols: [
            'BTC',
            'ETH',
            'SOL',
            'HYPE',
            'XRP',
            'DOGE',
            'AVAX',
            'LINK',
          ],
        },
      ]),
    ),
    listId = $state(launch?.watchId ?? read('listId', 'favorites'))
  let watch = $derived((lists.find((l) => l.id === listId) ?? lists[0]).symbols)
  let drawingStates = $state<Record<string, DrawingState>>({}),
    ds = $derived(drawingStates[pane.id] ?? emptyDraw),
    activeTool = $derived(ds.active),
    canUndo = $derived(ds.undo),
    canRedo = $derived(ds.redo),
    hidden = $derived(ds.hidden)
  let bars = $state<Record<string, Candle | undefined>>({}),
    bar = $derived(bars[pane.id]),
    magnet = $state<'normal' | 'weak_magnet' | 'strong_magnet'>(
      read('magnet', 'normal'),
    )
  let keys = $state<Partial<Record<Command, string>>>(
      read('keys', defaultKeys),
    ),
    quick = $state<Interval[]>(read('quick', ['15m', '1h', '4h', '1d']))
  let studyId = $state(''),
    appGroup = $state('Appearance'),
    toast = $state(''),
    toastTimer: ReturnType<typeof setTimeout>
  let name = $derived(
    named.find((w) => w.id === savedId)?.name ?? 'My workspace',
  )
  const layoutIcons = {
    single: Square,
    horizontal: Columns2,
    vertical: Rows2,
    grid: Grid2X2,
  }
  let sidebar = $state(launch?.sidebar ?? read('sidebar', true)),
    sideSize = $state(launch?.width ?? read('width', 312)),
    resizeStart: { x: number; width: number } | null = null
  let mobileWatch = $state(false),
    modal = $state<Modal>(null),
    pop = $state<'interval' | 'mode' | 'more' | null>(null)
  let now = $state(Date.now()),
    full = $state(false),
    workspace: HTMLElement,
    dialog = $state<HTMLDivElement>(),
    previousFocus: HTMLElement | null = null
  let updateWorker = $state.raw<ServiceWorker>(),
    updateEnabled = false
  let rangeRequest = $state<{ seq: number; bars: number } | null>(null),
    selectedRange = $state('')

  const ranges = [
    ['1D', '15m', 96],
    ['5D', '1h', 120],
    ['1M', '4h', 180],
    ['3M', '1d', 90],
    ['6M', '1d', 180],
    ['1Y', '1d', 365],
  ] as const
  const modeItems = [
    ['candles', 'Candles', ChartCandlestick],
    ['line', 'Line', ChartLine],
    ['area', 'Area', ChartArea],
  ] as const
  const current = $derived(session?.markets.find((m) => m.symbol === symbol)),
    ctx = $derived(session?.context ?? current?.context)
  const lastPrice = $derived(ctx ? Number(ctx.markPx) : undefined),
    pct = $derived(ctx && lastPrice ? change(lastPrice, +ctx.prevDayPx) : NaN)
  const places = $derived(
    precision(
      lastPrice ?? (symbol === 'BTC' ? 100000 : 10),
      current?.sizeDecimals,
    ),
  )
  const connected = $derived(session?.state === 'Connected')
  const feedLabel = $derived(
    connected ? 'Live feed' : (session?.state ?? 'Connecting'),
  )
  let marketDialog =
    $state.raw<Promise<typeof import('./ui/MarketSearch.svelte')>>()
  let studyDialog =
    $state.raw<Promise<typeof import('./ui/StudyMenu.svelte')>>()
  $effect(() => {
    save('desk', desk)
    save('named', named)
    save('savedId', savedId)
    save('keys', keys)
    save('quick', quick)
    save('magnet', magnet)
    save('lists', lists)
    save('listId', listId)
    save('options', options)
    save('sidebar', sidebar)
    save('width', sideSize)
  })
  $effect(() => {
    session?.setBatch(options.batch)
  })
  $effect(() => {
    session?.select(symbol)
  })
  $effect(() => {
    document.title = symbol + ' · ' + interval + ' | Heartchart'
  })
  onMount(() => {
    if (launch) savedId = launch.id
    const s = new MarketSession()
    session = s
    const timer = setInterval(() => (now = Date.now()), 1000)
    const fullscreen = () => (full = !!document.fullscreenElement)
    document.addEventListener('fullscreenchange', fullscreen)
    let reg: ServiceWorkerRegistration | undefined
    const found = () => {
      const w = reg?.installing
      if (w)
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller)
            updateWorker = w
        })
    }
    const activated = () => {
      if (updateEnabled) location.reload()
    }
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js')
        .then((r) => {
          reg = r
          updateWorker = r.waiting ?? undefined
          r.addEventListener('updatefound', found)
        })
        .catch(() => {})
      navigator.serviceWorker.addEventListener('controllerchange', activated)
    }
    return () => {
      clearTimeout(toastTimer)
      s.close()
      clearInterval(timer)
      document.removeEventListener('fullscreenchange', fullscreen)
      reg?.removeEventListener('updatefound', found)
      navigator.serviceWorker?.removeEventListener(
        'controllerchange',
        activated,
      )
    }
  })
  async function open(m: Modal) {
    if (m !== 'indicators') studyId = ''
    previousFocus = document.activeElement as HTMLElement
    pop = null
    if (m === 'markets') marketDialog ??= import('./ui/MarketSearch.svelte')
    if (m === 'indicators') studyDialog ??= import('./ui/StudyMenu.svelte')
    modal = m
    await tick()
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus()
  }
  function close() {
    modal = null
    pop = null
    previousFocus?.focus()
    previousFocus = null
  }
  function select(s: string) {
    for (const p of desk.panes)
      if (p.id === pane.id || desk.linkMarket) p.symbol = s
    mobileWatch = false
    close()
  }
  function toggleWatch(s: string) {
    const l = lists.find((l) => l.id === listId) ?? lists[0]
    l.symbols = l.symbols.includes(s)
      ? l.symbols.filter((x) => x !== s)
      : [...l.symbols, s]
  }
  function pickInterval(i: Interval) {
    for (const p of desk.panes)
      if (p.id === pane.id || desk.linkTime) p.interval = i
    selectedRange = ''
    rangeRequest = null
    pop = null
  }
  function range(r: (typeof ranges)[number]) {
    pickInterval(r[1])
    selectedRange = r[0]
    rangeRequest = { seq: Date.now(), bars: r[2] }
  }
  function draw(s: string) {
    view?.visible(true)
    view?.draw(s)
    close()
    mobileWatch = false
  }
  function toolAction(a: string) {
    if (a === 'cross') {
      view?.cancel()
      pane.appearance.crosshair = !appearance.crosshair
    } else if (a === 'visibility') view?.visible(hidden)
    else if (a === 'clear' || a === 'objects') {
      void open(a)
      return
    } else if (a === 'undo') view?.undo()
    else if (a === 'redo') view?.redo()
    if (modal === 'tools') close()
  }
  function tell(t: string) {
    toast = t
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => (toast = ''), 2600)
  }
  function shortcut(key: Command) {
    const chord = keys[key] ?? ''
    return chord.replace(
      'Mod',
      /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl',
    )
  }
  function hint(label: string, key: Command) {
    return keys[key] ? label + ' (' + shortcut(key) + ')' : label
  }
  function workspaceAction(key: string, id: string, n = '') {
    const w = named.find((s) => s.id === id)
    if (key === 'new') {
      const fresh = snapshot(n, desk, listId, sidebar, sideSize)
      named = [...named, fresh]
      savedId = fresh.id
      tell('Workspace saved')
    }
    if (!w) return
    if (key === 'save') {
      named = named.map((v) =>
        v.id === id ? snapshot(w.name, desk, listId, sidebar, sideSize, id) : v,
      )
      tell('Workspace saved')
    }
    if (key === 'load') {
      desk = restore(w)
      loadRevision++
      savedId = id
      listId = lists.some((l) => l.id === w.watchId) ? w.watchId : lists[0].id
      sidebar = w.sidebar
      sideSize = w.width
      rangeRequest = null
      selectedRange = ''
      close()
      tell('Workspace loaded')
    }
    if (key === 'rename') w.name = n
    if (key === 'duplicate')
      named = [
        ...named,
        { ...clone(w), id: crypto.randomUUID(), name: w.name + ' copy' },
      ]
    if (key === 'delete') {
      named = named.filter((v) => v.id !== id)
      if (savedId === id) savedId = ''
      if (options.startup === id) options.startup = ''
    }
  }
  function run(k: Command | string) {
    close()
    if (k === 'save') {
      if (savedId) workspaceAction('save', savedId)
      else void open('workspaces')
      return
    }
    if (k === 'application') appGroup = 'Appearance'
    if (
      [
        'markets',
        'palette',
        'indicators',
        'settings',
        'layouts',
        'workspaces',
        'application',
        'objects',
        'clear',
        'tools',
      ].includes(k)
    ) {
      studyId = ''
      void open(k as Modal)
      return
    }
    if (k === 'screenshot') {
      const cells = desk.panes
        .slice(0, paneCount(desk.layout))
        .map((p) => views[p.id]?.capture())
        .filter((p): p is Capture => !!p)
      void exportCharts(cells, 'Heartchart-workspace.png').catch((e) =>
        tell(String(e)),
      )
    }
    if (k === 'export') void view?.picture().catch((e) => tell(String(e)))
    if (k === 'csv') view?.csv()
    if (k === 'fullscreen') void fullscreen()
    if (k === 'sidebar') {
      if (window.innerWidth <= 700) mobileWatch = !mobileWatch
      else sidebar = !sidebar
    }
    if (k === 'undo') view?.undo()
    if (k === 'redo') view?.redo()
    if (k === 'remove') view?.remove()
    if (k === 'fit') view?.fit()
    if (k === 'context') view?.showContext()
    if (k === 'cycle') {
      const list = quick.length ? quick : intervals
      pickInterval(list[(list.indexOf(interval) + 1) % list.length])
    }
  }
  async function fullscreen() {
    if (document.fullscreenElement) {
      await document.exitFullscreen()
      return
    }
    if (full) {
      full = false
      return
    }
    if (workspace.requestFullscreen) {
      try {
        await workspace.requestFullscreen()
        return
      } catch {
        /* Use an edge-to-edge chart when the host disallows native fullscreen. */
      }
    }
    full = true
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (modal || pop) close()
      else {
        view?.cancel()
        mobileWatch = false
        if (!document.fullscreenElement) full = false
      }
      return
    }
    if (modal) {
      if (e.key === 'Tab' && dialog) {
        const all = [
          ...dialog.querySelectorAll<HTMLElement>(
            'button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]',
          ),
        ].filter((el) => el.offsetParent !== null)
        if (
          all.length &&
          e.shiftKey &&
          (document.activeElement === all[0] ||
            document.activeElement === dialog)
        ) {
          e.preventDefault()
          all.at(-1)?.focus()
        } else if (
          all.length &&
          !e.shiftKey &&
          document.activeElement === all.at(-1)
        ) {
          e.preventDefault()
          all[0].focus()
        }
      }
      return
    }
    if (
      (e.target as Element).closest(
        'input:not([type=checkbox],[type=radio]),select,textarea,[contenteditable=true]',
      )
    )
      return
    if (e.repeat) return
    const shortcut = Object.entries(keys).find(([, v]) => v === keyChord(e))
    if (shortcut) {
      e.preventDefault()
      run(shortcut[0])
    } else if (e.key === '?') {
      appGroup = 'Keyboard shortcuts'
      void open('application')
    }
  }
  function pointerDown(e: PointerEvent) {
    resizeStart = { x: e.clientX, width: sideSize }
    e.currentTarget instanceof HTMLElement &&
      e.currentTarget.setPointerCapture(e.pointerId)
  }
  function resize(e: PointerEvent) {
    if (resizeStart)
      sideSize = Math.min(
        480,
        Math.max(250, resizeStart.width + resizeStart.x - e.clientX),
      )
  }
</script>

<svelte:window
  onkeydown={key}
  onpointerdown={(e) => {
    if (pop && !(e.target as Element).closest('.pop-host')) pop = null
  }}
/>
<main
  class="terminal"
  bind:this={workspace}
  class:focus-mode={full}
  class:light-ui={options.theme === 'light'}
>
  <header class="appbar">
    <Brand />
    <div class="app-divider"></div>
    <nav class="main-nav">
      <button
        class="workspace-chooser"
        title="Load or manage workspaces"
        onclick={() => open('workspaces')}
        ><FolderOpen size={15} /><span>{name}</span><ChevronDown
          size={12}
        /></button
      ><button
        class="save-work"
        title="Save workspace"
        aria-label="Save workspace"
        onclick={() => run('save')}><Save size={15} />Save</button
      >
    </nav>
    <div class="app-actions">
      {#if appearance.connection}<span class="feed" class:connected
          ><i></i>{feedLabel}</span
        >{/if}<button
        class="global-search"
        aria-label="Command palette"
        title={hint('Command palette', 'palette')}
        onclick={() => open('palette')}
        ><CommandIcon size={15} /><span>Command palette</span
        >{#if keys.palette}<kbd>{shortcut('palette')}</kbd>{/if}</button
      ><button
        class="icon-btn settings-top"
        title="Workspace settings"
        aria-label="Workspace settings"
        onclick={() => run('application')}><Settings2 size={17} /></button
      ><button
        class="icon-btn full-btn"
        title={hint('Fullscreen', 'fullscreen')}
        aria-label="Fullscreen"
        onclick={fullscreen}
        >{#if full}<Minimize size={16} />{:else}<Expand
            size={17}
          />{/if}</button
      >
    </div>
  </header>
  <section
    class="summary"
    class:hide-summary={!appearance.marketInfo}
    aria-label="Market overview"
  >
    <button class="instrument" onclick={() => open('markets')}
      ><Coin {symbol} size={39} /><span
        ><span class="pair"
          ><b class="pair-symbol">{symbol}</b><i>/</i>USD <em>PERP</em></span
        ><small>{marketName(symbol)} perpetual</small></span
      ><ChevronDown size={15} /></button
    >
    <div class="main-price" hidden={!appearance.mark}>
      <span class="meta">Mark price</span><strong
        >{price(lastPrice, places)}</strong
      >
    </div>
    <DayTrend {symbol} latest={bar?.close} live={connected} />
    <div class="metric daily" hidden={!appearance.stats}>
      <span class="meta">24h change</span><strong
        class="delta"
        class:up={pct >= 0}
        class:down={pct < 0}
        >{#if pct >= 0}<ArrowUpRight
            size={13}
          />{:else if pct < 0}<ArrowDownRight size={13} />{/if}{percent(
          pct,
        )}</strong
      >
    </div>
    <div class="metric volume-stat" hidden={!appearance.stats}>
      <span class="meta">24h volume</span><strong
        >{ctx ? '$' + compact(+ctx.dayNtlVlm) : '—'}</strong
      >
    </div>
    <div class="metric oi-stat" hidden={!appearance.interest}>
      <span class="meta">Open interest</span><strong
        >{ctx ? '$' + compact(+ctx.openInterest * +ctx.markPx) : '—'}</strong
      >
    </div>
    <div class="metric funding-stat" hidden={!appearance.funding}>
      <span class="meta">Funding <i>/ 1h</i></span><strong
        class:up={ctx && +ctx.funding >= 0}
        class:down={ctx && +ctx.funding < 0}
        >{ctx ? (+ctx.funding * 100).toFixed(4) + '%' : '—'}</strong
      >
    </div>
    <span class="venue"
      ><svg viewBox="0 0 30 22" width="23" height="18"
        ><path
          fill="currentColor"
          d="M1 13c3 0 4-8 7-8 4 0 4 10 8 10 4 0 4-13 9-12 5 1 5 12 1 14-4 3-6-3-10-2-4 2-6 5-9 4-3-1-4-4-6-6z"
        /></svg
      >Hyperliquid</span
    >
  </section>
  <div class="workarea" class:watch-open={mobileWatch}>
    <div class="chart-work">
      <div class="controls">
        <div class="control-lead">
          <button
            class="toolbar-symbol"
            onclick={() => open('markets')}
            title={hint('Search markets', 'markets')}
            ><Search size={14} /><b>{symbol}</b></button
          ><button
            class:starred={lists[0].symbols.includes(symbol)}
            aria-label="Favorite current market"
            title="Favorite current market"
            onclick={() => {
              const l = lists[0]
              l.symbols = l.symbols.includes(symbol)
                ? l.symbols.filter((s) => s !== symbol)
                : [...l.symbols, symbol]
            }}><Star size={13} /></button
          >
        </div>
        <div class="vr"></div>
        <div class="interval-group pop-host">
          <div class="quick-strip">
            {#each quick as i}<button
                class="quick"
                class:chosen={interval === i}
                onclick={() => pickInterval(i)}>{i}</button
              >{/each}
          </div>
          <button
            class="interval-more"
            class:chosen={!quick.some((q) => q === interval)}
            aria-label="All timeframes"
            title="All timeframes"
            onclick={() => (pop = pop === 'interval' ? null : 'interval')}
            ><span class="compact-interval">{interval}</span
            >{#if !quick.some((q) => q === interval)}<span class="wide-interval"
                >{interval}</span
              >{/if}<ChevronDown size={13} /></button
          >
          {#if pop === 'interval'}<div class="pop interval-pop">
              <h3>Timeframe</h3>
              <div>
                {#each intervals as i}<div class="interval-choice">
                    <button
                      class:chosen={i === interval}
                      onclick={() => pickInterval(i)}>{i}</button
                    ><button
                      aria-label={'Favorite timeframe ' + i}
                      class:starred={quick.includes(i)}
                      onclick={() =>
                        (quick = quick.includes(i)
                          ? quick.filter((q) => q !== i)
                          : intervals.filter(
                              (q) => q === i || quick.includes(q),
                            ))}><Star size={11} /></button
                    >
                  </div>{/each}
              </div>
            </div>{/if}
        </div>
        <div class="vr"></div>
        <div class="pop-host">
          <button
            class="ctrl"
            aria-label="Chart type"
            onclick={() => (pop = pop === 'mode' ? null : 'mode')}
            >{#if appearance.mode === 'candles'}<ChartCandlestick
                size={16}
              />{:else if appearance.mode === 'line'}<ChartLine
                size={16}
              />{:else}<ChartArea size={16} />{/if}<span class="type-text"
              >{modeItems.find((m) => m[0] === appearance.mode)?.[1]}</span
            ><ChevronDown size={12} /></button
          >
          {#if pop === 'mode'}<div class="pop mode-pop">
              {#each modeItems as [key, label, Icon]}<button
                  class:selected={key === appearance.mode}
                  onclick={() => {
                    pane.appearance = { ...appearance, mode: key }
                    pop = null
                  }}><Icon size={15} />{label}</button
                >{/each}
            </div>{/if}
        </div>
        <div class="vr"></div>
        <button
          class="ctrl indicator-ctrl"
          title={hint('Indicators', 'indicators')}
          onclick={() => open('indicators')}
          ><ChartNoAxesCombined size={16} /><span>Indicators</span></button
        >
        <button
          class="ctrl layout-ctrl"
          title="Chart layout"
          aria-label="Chart layout"
          onclick={() => open('layouts')}
          ><LayoutGrid size={15} /><span>Layout</span></button
        >
        <div class="toolbar-history">
          <button
            class="icon-btn"
            aria-label="Undo drawing"
            title={hint('Undo drawing', 'undo')}
            disabled={!canUndo}
            onclick={() => view?.undo()}><Undo2 size={15} /></button
          ><button
            class="icon-btn"
            aria-label="Redo drawing"
            title={hint('Redo drawing', 'redo')}
            disabled={!canRedo}
            onclick={() => view?.redo()}><Redo2 size={15} /></button
          >
        </div>
        <div class="control-end">
          <button
            class="icon-btn desktop-export"
            aria-label="Export chart image"
            title="Export chart image"
            onclick={() => view?.picture()}><Camera size={16} /></button
          >
          <div class="pop-host">
            <button
              class="icon-btn"
              aria-label="More chart actions"
              title="More chart actions"
              onclick={() => (pop = pop === 'more' ? null : 'more')}
              ><Ellipsis size={16} /></button
            >{#if pop === 'more'}<div class="pop more-pop">
                {#each [['markets', 'Search markets'], ['palette', 'Command palette'], ['layouts', 'Chart layouts'], ['objects', 'Drawing objects'], ['context', 'Chart context menu'], ['save', 'Save workspace'], ['workspaces', 'Load workspace'], ['export', 'Export chart PNG'], ['screenshot', 'Export layout PNG'], ['fullscreen', 'Full screen'], ['csv', 'Export candle CSV'], ['application', 'Application settings']] as [k, label]}<button
                    onclick={() => run(k)}>{label}</button
                  >{/each}
              </div>{/if}
          </div>
          <button
            class="icon-btn"
            aria-label="Chart settings"
            title={hint('Chart settings', 'settings')}
            onclick={() => open('settings')}
            ><SlidersHorizontal size={16} /></button
          ><button
            class="icon-btn chart-expand"
            title={full ? 'Exit full screen' : 'Expand chart'}
            aria-label={full ? 'Exit full screen' : 'Expand chart'}
            onclick={fullscreen}
            >{#if full}<Minimize size={15} />{:else}<Maximize
                size={15}
              />{/if}</button
          ><button
            class="icon-btn collapse"
            title={hint('Toggle sidebar', 'sidebar')}
            aria-label="Toggle sidebar"
            onclick={() => (sidebar = !sidebar)}
            >{#if sidebar}<PanelRightClose size={16} />{:else}<PanelRightOpen
                size={16}
              />{/if}</button
          >
        </div>
      </div>
      <div class="chart-body">
        <aside class="rail">
          <DrawingTools
            active={activeTool}
            {hidden}
            {canUndo}
            {canRedo}
            select={draw}
            action={toolAction}
            cross={appearance.crosshair}
            {magnet}
            setMagnet={(v) => (magnet = v)}
          /><button
            class="rail-help tool"
            aria-label="Keyboard shortcuts"
            data-tip="Keyboard shortcuts"
            onclick={() => {
              appGroup = 'Keyboard shortcuts'
              void open('application')
            }}><Keyboard /></button
          >
        </aside>
        <div class="chart-stack">
          <div class="chart-grid" data-layout={desk.layout}>
            {#if session}{#each desk.panes.slice(0, paneCount(desk.layout)) as p, index (p.id + ':' + loadRevision)}
                {@const m = session.markets.find((m) => m.symbol === p.symbol)}
                <section
                  class="chart-cell"
                  class:current-cell={index === desk.active}
                  aria-label={'Chart ' + (index + 1) + ' ' + p.symbol}
                  onpointerdowncapture={() => {
                    if (desk.active !== index) {
                      desk.active = index
                      rangeRequest = null
                      selectedRange = ''
                    }
                  }}
                  onfocusin={() => (desk.active = index)}
                >
                  {#if desk.layout !== 'single'}<button
                      class="pane-index"
                      aria-label={'Activate chart ' + (index + 1)}
                      onclick={() => (desk.active = index)}>{index + 1}</button
                    >{/if}
                  <ChartView
                    bind:this={views[p.id]}
                    paneId={p.id}
                    symbol={p.symbol}
                    interval={p.interval}
                    places={p.appearance.precision >= 0
                      ? p.appearance.precision
                      : precision(
                          +(
                            m?.context.markPx ??
                            (p.symbol === 'BTC' ? 60000 : 10)
                          ),
                          m?.sizeDecimals,
                        )}
                    size={m?.sizeDecimals ?? 5}
                    stream={session.stream}
                    appearance={p.appearance}
                    studies={p.studies}
                    heights={p.heights}
                    onheights={(heights) =>
                      (p.heights = { ...p.heights, ...heights })}
                    refresh={session.revision}
                    online={connected}
                    clock={now}
                    {magnet}
                    previousClose={m ? +m.context.prevDayPx : undefined}
                    rangeRequest={index === desk.active ? rangeRequest : null}
                    onbar={(v) => (bars[p.id] = v)}
                    onobjects={(v) => (drawingStates[p.id] = v)}
                    action={(k) => {
                      desk.active = index
                      run(k)
                    }}
                    onstudy={(id) => {
                      desk.active = index
                      studyId = id
                      void open('indicators')
                    }}
                    oncross={(t) => {
                      if (desk.linkCross && index === desk.active)
                        for (const other of desk.panes)
                          if (other.id !== p.id) views[other.id]?.syncCross(t)
                    }}
                    onwindow={(a, b) => {
                      if (desk.linkRange && index === desk.active)
                        for (const other of desk.panes)
                          if (other.id !== p.id)
                            views[other.id]?.syncWindow(a, b)
                    }}
                  />
                </section>{/each}{/if}
          </div>
          <div class="chart-foot">
            <div class="ranges">
              {#each ranges as r}<button
                  class:chosen={selectedRange === r[0]}
                  onclick={() => range(r)}>{r[0]}</button
                >{/each}
            </div>
            <div class="chart-foot-right">
              {#if desk.layout !== 'single'}<select
                  aria-label="Active chart"
                  value={desk.active}
                  onchange={(e) => (desk.active = +e.currentTarget.value)}
                  >{#each desk.panes.slice(0, paneCount(desk.layout)) as p, i}<option
                      value={i}>{i + 1} · {p.symbol}</option
                    >{/each}</select
                >{/if}<span>{appearance.zone}</span><i></i><button
                title="Reset price scale and return to latest candle"
                onclick={() => view?.fit()}>Auto fit</button
              >
            </div>
          </div>
        </div>
      </div>
    </div>
    <aside
      class="sidebar"
      class:collapsed={!sidebar}
      style:--sidebar-width={sideSize + 'px'}
    >
      <button
        class="resize-handle"
        aria-label="Resize sidebar"
        title="Drag or use arrow keys to resize"
        onpointerdown={pointerDown}
        onpointermove={resize}
        onpointerup={() => (resizeStart = null)}
        onlostpointercapture={() => (resizeStart = null)}
        onkeydown={(e) => {
          if (e.key === 'ArrowLeft') sideSize = Math.min(480, sideSize + 12)
          if (e.key === 'ArrowRight') sideSize = Math.max(250, sideSize - 12)
        }}
      ></button>
      <Sidebar
        markets={session?.markets ?? []}
        {symbol}
        {watch}
        {lists}
        {listId}
        setLists={(v) => (lists = v)}
        setList={(id) => (listId = id)}
        stream={session?.stream}
        activeContext={ctx}
        objects={() => open('objects')}
        mids={session?.mids ?? {}}
        trades={session?.trades ?? []}
        {select}
        search={() => open('markets')}
        live={connected}
        mobile={mobileWatch}
      />
    </aside>
  </div>
  <footer class="statusbar">
    <span class="status-left"
      ><i class:connected></i>{connected
        ? 'Exchange connected'
        : feedLabel}</span
    ><span class="exchange-foot">Hyperliquid Mainnet</span>
    <div class="status-right">
      {#if appearance.updated && session?.updated}<span
          >Last update {new Date(session.updated).toISOString().slice(11, 19)} UTC</span
        >{/if}
      {#if updateWorker}<button
          onclick={() => {
            updateEnabled = true
            updateWorker?.postMessage('activate')
          }}>Update available · Reload</button
        >{/if}<span>{new Date(now).toISOString().slice(11, 19)} UTC</span><i
      ></i><button
        aria-label="Show keyboard shortcuts"
        title="Keyboard shortcuts"
        onclick={() => open('keys')}><Keyboard size={15} /></button
      >
    </div>
  </footer>
  <nav class="mobile-nav">
    <button
      class:active={!mobileWatch && !modal}
      onclick={() => {
        mobileWatch = false
        close()
      }}><ChartCandlestick />Chart</button
    ><button
      class:active={mobileWatch}
      onclick={() => {
        mobileWatch = true
        close()
      }}><Star />Watchlist</button
    ><button onclick={() => open('markets')}><Search />Markets</button><button
      onclick={() => open('tools')}><PencilRuler />Draw</button
    ><button onclick={() => open('settings')}><Settings2 />Settings</button>
  </nav>
  {#if toast}<div class="toast" role="status">
      <Check size={14} />{toast}
    </div>{/if}
  {#if modal}
    <div class="backdrop">
      <button
        class="dismiss"
        tabindex="-1"
        aria-label="Dismiss dialog"
        onclick={close}
      ></button>
      <div
        class="dialog"
        class:wide-dialog={modal === 'settings' || modal === 'application'}
        bind:this={dialog}
        tabindex="-1"
        role="dialog"
        aria-modal="true"
        aria-label={modal}
      >
        {#if modal === 'markets'}{#await marketDialog then mod}{#if mod}<mod.default
                markets={session?.markets ?? []}
                {watch}
                {select}
                {symbol}
                toggle={toggleWatch}
                {close}
              />{/if}{/await}
        {:else if modal === 'indicators'}{#await studyDialog then mod}{#if mod}<mod.default
                {studies}
                initialId={studyId}
                update={(s) => (pane.studies = s)}
                {close}
              />{/if}{/await}
        {:else}<div class="dialog-head">
            <h2>
              {{
                settings: 'Chart settings',
                keys: 'Keyboard shortcuts',
                clear: 'Clear drawings?',
                tools: 'Drawing tools',
                layouts: 'Chart layout',
                objects: 'Drawing objects',
                palette: 'Command palette',
                application: 'Application settings',
                workspaces: 'Workspaces',
              }[modal]}
            </h2>
            <button class="icon-btn" aria-label="Close" onclick={close}
              ><X size={18} /></button
            >
          </div>
          {#if modal === 'settings'}<ChartSettings
              value={appearance}
              update={(v) => {
                if (
                  v.volume &&
                  !appearance.volume &&
                  !studies.some((s) => s.name === 'VOL')
                )
                  pane.studies = [...studies, clone(defaults[1])]
                pane.appearance = v
              }}
              fit={() => view?.fit()}
            />
          {:else if modal === 'application' || modal === 'keys'}<AppSettings
              {options}
              update={(v) => (options = v)}
              {keys}
              updateKeys={(v) => (keys = v)}
              markets={session?.markets ?? []}
              workspaces={named}
              openWorkspaces={() => open('workspaces')}
              status={feedLabel}
              updated={session?.updated ?? 0}
              initial={appGroup}
              worker={updateWorker
                ? () => {
                    updateEnabled = true
                    updateWorker?.postMessage('activate')
                  }
                : undefined}
            />
          {:else if modal === 'palette'}<CommandPalette {run} {keys} />
          {:else if modal === 'workspaces'}<Workspaces
              items={named}
              current={savedId}
              act={workspaceAction}
            />
          {:else if modal === 'objects'}<ObjectManager
              state={ds}
              select={(id) => view?.selectObject(id)}
              patch={(id, p) => view?.editObject(id, p)}
              remove={(id) => view?.deleteObject(id)}
              duplicate={(id) => view?.duplicate(id)}
            />
          {:else if modal === 'layouts'}<div class="settings-body">
              <div class="layout-options">
                {#each Object.entries(layouts) as [key, label]}{@const k =
                    key as Layout}{@const Icon = layoutIcons[k]}<button
                    class:active={desk.layout === k}
                    onclick={() => {
                      desk = changeLayout(desk, k, options)
                      rangeRequest = null
                    }}><Icon size={29} /><span>{label}</span></button
                  >{/each}
              </div>
              <h3 class="minor-heading">
                <Link2 size={14} />Synchronize charts
              </h3>
              {#each [['linkMarket', 'Market'], ['linkTime', 'Timeframe'], ['linkCross', 'Crosshair time'], ['linkRange', 'Visible time range']] as [key, label]}<label
                  class="setting-row"
                  >{label}<input
                    type="checkbox"
                    role="switch"
                    checked={desk[key as 'linkMarket']}
                    onchange={(e) => {
                      desk[key as 'linkMarket'] = e.currentTarget.checked
                      if (e.currentTarget.checked) {
                        if (key === 'linkMarket')
                          for (const p of desk.panes) p.symbol = symbol
                        if (key === 'linkTime')
                          for (const p of desk.panes) p.interval = interval
                      }
                    }}
                  /></label
                >{/each}
            </div>
          {:else if modal === 'clear'}<div class="confirm">
              <p>
                Remove all drawings from the {symbol} chart? You can undo this change.
              </p>
              <button
                class="primary"
                onclick={() => {
                  view?.clear()
                  close()
                }}>Clear drawings</button
              >
            </div>
          {:else}<div class="mobile-tools">
              <DrawingTools
                active={activeTool}
                {hidden}
                {canUndo}
                {canRedo}
                select={draw}
                action={toolAction}
                cross={appearance.crosshair}
                {magnet}
                setMagnet={(v) => (magnet = v)}
              />
            </div>{/if}{/if}
      </div>
    </div>
  {/if}
</main>
