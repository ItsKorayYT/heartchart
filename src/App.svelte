<script lang="ts">
  import { fade, fly } from 'svelte/transition'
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
    ChartBar, Table2, PanelsTopLeft, MousePointer2,
    GitCompareArrows,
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
    ChevronRight,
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
    Rewind,
    Bell,
    ScanSearch,
    Combine,
    Activity,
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
  import StudyMenu from './ui/StudyMenu.svelte'
  import ChartTypeGlyph from './ui/charting/ChartTypeGlyph.svelte'
  import ReplayControls from './ui/ReplayControls.svelte'
  import MarketStatusBadge from './ui/MarketStatusBadge.svelte'
  import { applyStoredCredentials } from './lib/provider-settings'
  import { candleEnd, type ReplayCursor } from './lib/replay'
  import DrawingTools, { drawingLibrary, drawingToolCount } from './ui/DrawingTools.svelte'
  import DrawingLibrary from './ui/DrawingLibrary.svelte'
  import { MarketSession } from './lib/workspace.svelte'
  import {
    intervals,
    change,
    price,
    percent,
    compact,
    priceDecimals,
    durationMs,
    isInterval,
    type Candle,
    type Interval,
    type TimeframeUnit,
  } from './lib/market'
  import { readTimeframes, timeframeSource } from './lib/timeframes'
  import { isSyntheticDefinition, type SyntheticDefinition } from './lib/synthetics'
  import {
    alertConditions, alertList, alertMetric, alertValue, evaluateAlert, isAlertActive,
    isAlertEvent, isPriceAlert, type AlertEvent, type AlertMemory, type PriceAlert,
  } from './lib/alerts'
  import { defaults, type Study, type Appearance } from './lib/studies'
  import { read, save } from './lib/storage'
  import { exportCharts, type Capture } from './lib/export-chart'
  import { nativeApp, nativeDesktop, nativeMobile, nativeNotificationPermission, openNativeLink, sendNativeNotification } from './lib/platform'
  import { updates as nativeUpdates } from './lib/updates.svelte'
  import ChartSettings from './ui/ChartSettings.svelte'
  import ComparisonSettings from './ui/charting/ComparisonSettings.svelte'
  import OrderFlowPanel from './ui/charting/OrderFlowPanel.svelte'
  import type { ComparisonSpec } from './lib/charting/comparison'
  import { defaultProfileSuite } from './lib/charting/profiles'
  import { defaultFootprint } from './lib/charting/footprint'
  import {
    chartTypeLabels,
    defaultCharting,
    emptyCapabilities,
    type ChartType,
    type ChartingSettings,
  } from './lib/charting/types'
  import { chartTypeOptions, withChartType } from './lib/charting/settings'
  let appDialog =
    $state.raw<Promise<typeof import('./ui/AppSettings.svelte')>>()
  import CommandPalette from './ui/CommandPalette.svelte'
  import ObjectManager from './ui/ObjectManager.svelte'
  import ProfileSettings from './ui/ProfileSettings.svelte'
  import { defaultProfile } from './lib/volume-profile'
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
    parseOptions,
    parseLists,
    type Watchlist,
    type Desk,
    type Layout,
    type Command,
    type SavedDesk,
    type GlobalOptions,
  } from './lib/desk'
  import { emptyDraw, type DrawingState } from './lib/drawings'
  import {
    exchangeIds,
    type ExchangeId,
    type FeedState,
    type MarketKey,
    type MarketStats,
    type MarketType,
  } from './lib/exchanges/types'
  import {
    exchangeMeta,
    exchangeLabel,
    marketLabel,
    marketSymbol,
    marketTypeLabel,
    parseMarketKey,
    isSyntheticKey,
  } from './lib/exchanges/identity'
  import { migrateDrawingStorage } from './lib/storage'
  import { tradingDesk } from './lib/trading/desk.svelte'
  import { instrumentSnapshot } from './lib/trading/store'
  import { trackedMarkets, tradeLevelsFor, tradeMarkersFor } from './lib/trading/presentation'
  import type { TradeLevel, TradeMarker } from './lib/trading/chart-overlay'
  import { replayPriceBars, replaySeedBars } from './lib/trading/replay-feed'
  import TradingPanel from './ui/trading/TradingPanel.svelte'
  import type { Pane } from './lib/desk'
  import type { ScriptInstance } from './lib/script/library'
  import { Code } from '@lucide/svelte'
  import { FlaskConical, NotebookPen, Wallet } from '@lucide/svelte'
  type Modal =
    | 'more'
    | 'layouts'
    | 'workspaces'
    | 'application'
    | 'palette'
    | 'objects'
    | 'markets'
    | 'indicators'
    | 'settings'
    | 'tools'
    | 'drawingLibrary'
    | 'keys'
    | 'clear'
    | 'alerts'
    | 'screener'
    | 'synthetics'
    | 'profile'
    | 'compare'
    | 'flow'
    | 'analytics'
    | 'strategies'
    | 'scripts'
    | 'journal'
    | null
  let options = $state<GlobalOptions>(
      parseOptions(read('options', globalDefaults)),
    ),
    named = $state<SavedDesk[]>(read('named', [])),
    savedId = $state(read('savedId', ''))
  const launch = untrack(() => named.find((w) => w.id === options.startup))
  const savedSynthetics = read<unknown>('syntheticInstruments', [])
  let synthetics = $state.raw(Array.isArray(savedSynthetics) ? savedSynthetics.filter(isSyntheticDefinition) : [])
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
    market = $derived(pane.market),
    interval = $derived(pane.interval),
    appearance = $derived(pane.appearance),
    studies = $derived(pane.studies)
  let maximized = $state(false),
    immersive = $state(false)
  let recent = $state(read<MarketKey[]>('recentMarkets', []))
  const storedTools = read<Record<string, string>>('lastDrawingTools', {})
  let lastTools = $state<Record<string, string>>(Object.fromEntries(
    drawingLibrary.map(({ key, tools }) => [key, tools.includes(storedTools[key]) ? storedTools[key] : tools[0]]),
  ))
  let loadRevision = $state(0)
  let session = $state.raw<MarketSession>(),
    marketLookup = $derived.by(() => {
      const map = new Map((session?.markets ?? []).map((row) => [row.key, row]))
      for (const definition of synthetics) {
        const row = session?.instrument(definition.key)
        if (row) map.set(row.key, row)
      }
      return map
    }),
    instrument = $derived(marketLookup.get(market)),
    exchange = $derived(
      instrument?.exchange ?? parseMarketKey(market)?.exchange,
    ),
    stats = $derived(instrument ? session?.statsFor(market) : undefined),
    views = $state<Record<string, ChartView>>({}),
    view = $derived(views[pane.id])
  let lists = $state<Watchlist[]>(parseLists(read<unknown>('lists', []))),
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
    quick = $state<Interval[]>(readTimeframes(read('quick', ['15m', '1h', '4h', '1d'])))
  let customTimeframes = $state(readTimeframes(read<unknown>('customTimeframes', []))),
    timeframeAmount = $state<number | undefined>(),
    timeframeUnit = $state<TimeframeUnit>('m'),
    timeframeMessage = $state('')
  let studyId = $state(''),
    appGroup = $state('Appearance'),
    nativeUpdateBusy = $state(false),
    toast = $state(''),
    toastTimer: ReturnType<typeof setTimeout>
  let alerts = $state.raw(alertList(read<unknown>('alerts', []), isPriceAlert)),
    alertHistory = $state.raw(alertList(read<unknown>('alertHistory', []), isAlertEvent)),
    alertSound = $state(read('alertSound', false)),
    alertNotifications = $state(read('alertNotifications', false)),
    notificationPermission = $state<NotificationPermission | 'unsupported'>(
      nativeApp ? 'default' : typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
    ),
    alertLevel = $state<number | undefined>(),
    alertMarket = $state('')
  let alertDialog = $state.raw<Promise<typeof import('./ui/AlertManager.svelte')>>()
  let screenerDialog = $state.raw<Promise<typeof import('./ui/Screener.svelte')>>()
  let syntheticDialog = $state.raw<Promise<typeof import('./ui/SyntheticEditor.svelte')>>()
  let analyticsDialog = $state.raw<Promise<typeof import('./ui/MarketAnalytics.svelte')>>()
  const workspaceMarkets = $derived(new Set([
    ...desk.panes.map((p) => p.market),
    ...named.flatMap((workspace) => workspace.desk.panes.map((p) => p.market)),
  ]))
  let alertAudio: AudioContext | undefined
  const alertMemory = new Map<string, AlertMemory>(Object.entries(read<Record<string, AlertMemory> | null>('alertMemory', {}) ?? {})
    .filter(([, memory]) => memory && Number.isFinite(memory.time) && Number.isFinite(memory.value)))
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
  /** Compact contract-type badge used in the summary strip. */
  const typeBadge = (type: MarketType | undefined) =>
    type === 'spot'
      ? 'SPOT'
      : type === 'perp'
        ? 'PERP'
        : type === 'stock'
          ? 'STOCK'
          : type === 'etf'
            ? 'ETF'
            : type === 'forex'
              ? 'FX'
              : type === 'index'
                ? 'INDEX'
                : type === 'futures'
                  ? 'FUTURES'
                  : type === 'commodity'
                    ? 'COMMODITY'
                    : 'MARKET'
  /** Freshness of the data behind the active chart, shown in the status bar. */
  const dataLatency = $derived(
    instrument ? (session?.hub.latencyFor(instrument) ?? 'unknown') : 'unknown',
  )
  const latencyLabel = $derived(
    dataLatency === 'realtime'
      ? 'Live'
      : dataLatency === 'delayed'
        ? 'Delayed'
        : dataLatency === 'eod'
          ? 'End of day'
          : dataLatency === 'historical'
            ? 'Historical'
            : 'Latency unknown',
  )
  let rangeRequest = $state<{ seq: number; bars: number } | null>(null),
    selectedRange = $state('')
  let replay = $state.raw<ReplayCursor>(),
    replaySource = $state(''),
    replayOpen = $state(false),
    replayPicking = $state(false),
    replayPlaying = $state(false),
    replayBusy = $state(false),
    replaySpeed = $state(1),
    replayMessage = $state('')
  let replayRevision = 0

  // ---- Paper trading -------------------------------------------------------
  // The desk owns every simulated account. This component only feeds it prices,
  // renders its state and routes chart interactions back into it.
  let tradeDock = $state(false),
    tradeHeight = $state(340),
    tradeDrag = $state<{ y: number; height: number } | null>(null),
    tradeLevels = $state.raw<TradeLevel[]>([]),
    tradeMarkers = $state.raw<TradeMarker[]>([]),
    replayAccountId = $state(''),
    liveTradingSelection = $state(''),
    journalFillMark = 0
  let scriptDialog = $state.raw<Promise<typeof import('./ui/ScriptStudio.svelte')>>()
  let scriptId = $state('')
  let strategyScript = $state.raw<ScriptInstance>()
  let strategyDialog = $state.raw<Promise<typeof import('./ui/trading/StrategyTester.svelte')>>()
  let journalDialog = $state.raw<Promise<typeof import('./ui/trading/TradingJournal.svelte')>>()
  const replayFeed = { seq: 0 }

  const tradeAccountState = $derived.by(() => {
    void tradingDesk.revision
    const account = tradingDesk.activeAccount()
    if (!account) return undefined
    // A historical practice session never renders a live account's state.
    if (replay && account.kind !== 'replay') return undefined
    return account.state
  })
  const liveTradeMarkets = $derived.by(() => {
    void tradingDesk.revision
    const keys = new Set<string>()
    for (const account of tradingDesk.liveAccounts)
      for (const key of trackedMarkets(account.state)) keys.add(key)
    return JSON.stringify([...keys].sort())
  })
  const closingFillCount = $derived.by(() => {
    void tradingDesk.revision
    let total = 0
    for (const account of tradingDesk.accounts)
      total += account.state.fills.filter((fill) => fill.kind !== 'entry').length
    return total
  })

  /**
   * Seeds a practice session with the single candle that completed at the replay
   * cursor. Older candles are irrelevant because the account starts flat, and no
   * later candle may be revealed.
   */
  async function seedReplayTrading(through: number) {
    const accountId = replayAccountId
    const account = tradingDesk.accountFor(accountId)
    const source = session
    if (!account?.replay || !source) return
    const frame = account.replay.interval as Interval
    const key = account.replay.marketKey
    const instrument = source.instrument(key)
    const engine = tradingDesk.engineFor(accountId)
    if (!instrument || !engine) return
    const seq = ++replayFeed.seq
    try {
      const page = await source.hub.candles(
        key,
        frame,
        Math.max(0, through - durationMs(frame) * 4),
        through + 1,
        12,
        new AbortController().signal,
      )
      if (seq !== replayFeed.seq || !tradingDesk.accountFor(accountId)) return
      const bars = replaySeedBars(page.candles, frame, through)
      if (bars.length) tradingDesk.advanceReplay(bars, instrument, accountId)
    } catch {
      /* A missing history window simply leaves the cursor without a price. */
    }
    if (seq === replayFeed.seq) tradingDesk.setReplayCursor(through, accountId)
  }

  /**
   * Feeds newly completed replay candles into the practice account.
   *
   * Only candles whose entire interval has elapsed at the cursor are passed, so
   * simulated orders can never use information the replay has not revealed.
   */
  async function advanceReplayTrading(through: number) {
    const accountId = replayAccountId
    const account = tradingDesk.accountFor(accountId)
    const source = session
    if (!account?.replay || !source) return
    const engine = tradingDesk.engineFor(accountId)
    if (!engine) return
    const after = engine.state.clock
    if (!(through > after)) return
    const frame = account.replay.interval as Interval
    const key = account.replay.marketKey
    const instrument = source.instrument(key)
    if (!instrument) return
    const seq = ++replayFeed.seq
    try {
      const page = await source.hub.candles(
        key,
        frame,
        after,
        through + 1,
        400,
        new AbortController().signal,
      )
      if (seq !== replayFeed.seq) return
      const bars = replayPriceBars(page.candles, frame, through, after)
      if (bars.length) tradingDesk.advanceReplay(bars, instrument, accountId)
    } catch {
      /* Keep the cursor usable; the next step retries the window. */
    }
    if (seq === replayFeed.seq) tradingDesk.setReplayCursor(through, accountId)
  }

  /** Starts a dedicated practice account for a replay session. */
  function beginReplayTrading(through: number) {
    if (!session) return
    const active = tradingDesk.activeAccount()
    if (active?.kind === 'live') liveTradingSelection = active.id
    // `startReplaySession` archives and fully resets any previous practice
    // account: no fill, order, funding record, equity sample or cached price from
    // an earlier (possibly later) cursor can survive into the restarted session.
    const account = tradingDesk.startReplaySession({
      marketKey: market,
      interval,
      through,
    })
    replayAccountId = account.id
    void seedReplayTrading(through)
  }

  /** Archives the practice session and returns to the live account. */
  function endReplayTrading() {
    replayFeed.seq += 1
    if (tradingDesk.accountFor(replayAccountId)?.kind === 'replay') {
      tradingDesk.finishReplaySession()
      const live = tradingDesk.accountFor(liveTradingSelection)
      if (live?.kind === 'live') tradingDesk.selectAccount(live.id)
    }
    replayAccountId = ''
  }

  function dragTradeLevel(id: string, price: number) {
    const order = tradingDesk.activeAccount()?.state.orders.find((o) => o.id === id)
    if (!order) return
    if (order.type === 'limit') tradingDesk.modify(id, { limitPrice: price })
    else if (order.type === 'stop-market' || order.type === 'stop-limit')
      tradingDesk.modify(id, { triggerPrice: price })
  }

  function selectTradeLevel(id: string) {
    tradeDock = true
    const order = tradingDesk.activeAccount()?.state.orders.find((o) => o.id === id)
    if (order)
      tell(
        `${order.side === 'buy' ? 'Buy' : 'Sell'} ${order.type.replace('-', ' ')} order · ${order.qty} ${order.instrument.base}`,
      )
  }

  /** Imports completed simulated trades into the journal, idempotently. */
  async function syncTradingJournal() {
    try {
      const [importer, entries] = await Promise.all([
        import('./lib/journal/import'),
        import('./lib/journal/entries'),
      ])
      const existing = entries.loadJournal()
      const result = importer.importFromDesk(tradingDesk.accounts, existing)
      if (result.added > 0) entries.saveJournal(result.entries)
    } catch {
      /* The journal is optional: trading must keep working without it. */
    }
  }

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
  const activeChartType = $derived<ChartType>(
    pane.charting?.type && pane.charting.type !== 'candles'
      ? pane.charting.type
      : appearance.mode === 'line'
        ? 'line'
        : appearance.mode === 'area'
          ? 'area'
          : 'candles',
  )
  function chartTypeAllowed(type: ChartType, duringReplay = !!replay) {
    if (!duringReplay) return true
    if (emptyCapabilities(type).replay) return true
    tell('Replay is unavailable on transformed non-time charts. Exit replay first.')
    return false
  }
  function timeAligned(p: { charting?: ChartingSettings }) {
    return emptyCapabilities(p.charting?.type ?? 'candles').timeAxis
  }
  const lastPrice = $derived(
      stats ? (stats.markPrice ?? stats.midPrice ?? stats.price) : undefined,
    ),
    pct = $derived(
      stats?.changePct !== undefined
        ? stats.changePct
        : lastPrice !== undefined && stats?.prevDayPrice
          ? change(lastPrice, stats.prevDayPrice)
          : Number.NaN,
    )
  const places = $derived(
    appearance.precision >= 0
      ? appearance.precision
      : priceDecimals(instrument, lastPrice ?? bar?.close),
  )
  const size = $derived(instrument?.sizePrecision ?? 5)
  const timeframes = $derived(
    [...new Set<Interval>([...(instrument?.timeframes ?? intervals), ...customTimeframes, interval])]
      .filter((frame) => !instrument || timeframeSource(instrument, frame))
      .sort((a, b) => durationMs(a) - durationMs(b)),
  )
  const quickTimeframes = $derived(quick.filter((i) => timeframes.includes(i)))
  const showFunding = $derived(
    instrument?.type === 'perp' && stats?.fundingRate !== undefined,
  )
  const showInterest = $derived(
    instrument?.type === 'perp' &&
      (stats?.openInterestValue !== undefined ||
        (stats?.openInterest !== undefined && lastPrice !== undefined)),
  )
  const instrumentLive = $derived(
    !!instrument && !!session && session.hub.marketLive(instrument),
  )
  const liveUnsupportedLabel = $derived(
    instrument?.latency === 'delayed'
      ? 'Delayed data'
      : instrument?.latency === 'eod'
        ? 'End-of-day data'
        : instrument?.latency === 'historical'
          ? 'Historical data'
          : 'Snapshot data',
  )
  const connected = $derived(
    session?.state === 'Connected' && instrumentLive,
  )
  const alertSubscriptions = $derived(
    JSON.stringify(
      [...new Set(alerts.filter((rule) => isAlertActive(rule, now))
        .map((rule) => [rule.market, alertMetric(rule.condition) === 'price' ? 'trades' : 'stats'].join('\n')))].sort(),
    ),
  )
  const activeAlertIds = $derived(JSON.stringify(alerts.filter((rule) => isAlertActive(rule, now)).map((rule) => rule.id)))
  const activeAlerts = $derived(new Set(JSON.parse(activeAlertIds) as string[]))
  let online = $state(navigator.onLine !== false)
  const feedLabel = $derived(
    replay
      ? 'Historical replay'
      : !online
      ? 'Offline'
      : connected
        ? 'Live feed'
        : instrument?.synthetic
          ? 'Synthetic data'
        : instrument && !instrumentLive
          ? liveUnsupportedLabel
        : session?.state === 'Idle' || !session
          ? 'Connecting'
          : session.state,
  )
  const emptyStates = Object.fromEntries(
    exchangeIds.map((id) => [id, 'Idle' as FeedState]),
  ) as Record<ExchangeId, FeedState>
  const emptyDiscoveries = Object.fromEntries(
    exchangeIds.map((id) => [
      id,
      { loading: false, loaded: false, error: '', updatedAt: 0 },
    ]),
  ) as Record<ExchangeId, import('./lib/exchanges/hub').DiscoveryState>

  function nearestInterval(current: Interval, supported: Interval[]): Interval {
    if (supported.includes(current)) return current
    const target = durationMs(current)
    return supported.reduce(
      (best, candidate) =>
        Math.abs(durationMs(candidate) - target) <
        Math.abs(durationMs(best) - target)
          ? candidate
          : best,
      supported[0] ?? current,
    )
  }
  function loadCandles(
    key: MarketKey,
    frame: Interval,
    start: number,
    end: number,
    signal: AbortSignal,
  ) {
    return session!.hub
      .candles(key, frame, start, end, 50, signal)
      .then((page) => page.candles)
  }
  function persistAlertMemory() {
    save('alertMemory', Object.fromEntries(alertMemory))
  }
  function configureAlertSound(value: boolean) {
    alertSound = value
    if (value) {
      try {
        alertAudio ??= new AudioContext()
        void alertAudio.resume().catch(() => {})
      } catch {}
    }
  }
  async function configureAlertNotifications(value: boolean) {
    if (!value) {
      alertNotifications = false
      return
    }
    if (!nativeApp && typeof Notification === 'undefined') return
    try {
      notificationPermission = nativeApp
        ? await nativeNotificationPermission(true)
        : await Notification.requestPermission()
      alertNotifications = notificationPermission === 'granted'
    } catch {
      alertNotifications = false
    }
  }
  function deliverAlert(entry: AlertEvent) {
    if (replay) return
    tell(entry.message ? entry.name + ' · ' + entry.message : entry.name)
    const audio = alertAudio
    if (alertSound && audio?.state === 'running') {
      const tone = audio.createOscillator(), gain = audio.createGain()
      tone.frequency.value = 780
      gain.gain.setValueAtTime(0.13, audio.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35)
      tone.connect(gain).connect(audio.destination)
      tone.start()
      tone.stop(audio.currentTime + 0.35)
    }
    if (alertNotifications && nativeApp && notificationPermission === 'granted') {
      void sendNativeNotification(entry.name, entry.message || marketLabel(entry.market)).catch(() => {})
    }
    if (!nativeApp && alertNotifications && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const options = { body: entry.message || marketLabel(entry.market), tag: entry.id }
      void (async () => {
        try {
          const registration = await navigator.serviceWorker?.getRegistration()
          if (registration) await registration.showNotification(entry.name, options)
          else new Notification(entry.name, options)
        } catch {}
      })()
    }
  }
  function scriptAlert(p: Pane, instance: ScriptInstance, ruleId: string, title: string, message: string, bar: number) {
    if (!online || replay) return
    const current = p.scripts?.find((row) => row.id === instance.id)
    const rule = current?.alerts.find((row) => row.id === ruleId)
    if (!current || !rule?.enabled || current.version.id !== instance.version.id) return
    const id = ['script', p.market, p.interval, current.version.id, current.id, ruleId, bar].join('/')
    const previous = alertHistory.find((event) => event.market === p.market && event.script?.instance === current.id &&
      event.script.version === current.version.id && event.script.rule === ruleId)
    if (previous?.id === id || (previous && previous.time >= rule.created && Date.now() - previous.time < rule.cooldown * 1000)) return
    const entry: AlertEvent = { id, name: title, market: p.market, message, condition: 'script', value: 1, time: Date.now(),
      script: { version: current.version.id, instance: current.id, rule: ruleId, bar } }
    alertHistory = [entry, ...alertHistory].slice(0, 500)
    if (!rule.recurring) p.scripts = p.scripts?.map((row) => row.id === instance.id
      ? { ...row, alerts: row.alerts.map((item) => item.id === ruleId ? { ...item, enabled: false } : item) } : row)
    deliverAlert(entry)
  }
  function openScript(id = '') {
    scriptId = id
    void open('scripts')
  }
  function backtestScript(instance: ScriptInstance) {
    if (replay) return
    strategyScript = $state.snapshot(instance)
    void open('strategies')
  }
  function observeAlerts(key: MarketKey, reading: { price: number; time: number } | MarketStats) {
    if (!online) return
    const liveTrade = 'time' in reading
    const time = liveTrade ? reading.time : reading.updatedAt
    const clock = Date.now()
    if (time < clock - 120000 || time > clock + 15000) return
    for (const rule of alerts) {
      if (rule.market !== key) continue
      const metric = alertMetric(rule.condition)
      if (liveTrade !== (metric === 'price')) continue
      const value = liveTrade ? reading.price : alertValue(metric, reading)
      if (value === undefined) continue
      const result = evaluateAlert(rule, alertMemory.get(rule.id), value, time, clock)
      if (result.memory) alertMemory.set(rule.id, result.memory)
      if (!result.triggered) continue
      const entry: AlertEvent = {
        id: crypto.randomUUID(), market: rule.market, condition: rule.condition,
        name: rule.name || marketLabel(rule.market) + ' · ' + alertConditions[rule.condition],
        message: rule.message, value, time,
      }
      alertHistory = [entry, ...alertHistory].slice(0, 500)
      if (!rule.recurring)
        alerts = alerts.map((item) => item.id === rule.id ? { ...item, enabled: false } : item)
      persistAlertMemory()
      deliverAlert(entry)
    }
  }
  function saveAlert(rule: PriceAlert) {
    alertMemory.delete(rule.id)
    const exists = alerts.some((item) => item.id === rule.id)
    alerts = exists ? alerts.map((item) => item.id === rule.id ? rule : item) : [rule, ...alerts]
    persistAlertMemory()
  }
  function removeAlert(id: string) {
    alerts = alerts.filter((item) => item.id !== id)
    alertMemory.delete(id)
    persistAlertMemory()
  }
  function openAlerts(key = market, level?: number) {
    if (replay) return
    alertMarket = key
    alertLevel = level
    void open('alerts')
  }
  $effect(() => {
    const active = JSON.parse(alertSubscriptions) as string[]
    const source = session
    if (!source) return
    void source.markets
    const stops: (() => void)[] = []
    for (const item of active) {
      const [key, channel] = item.split('\n')
      const inst = source.instrument(key)
      if (!inst) {
        const venue = parseMarketKey(key)?.exchange
        if (venue && options.enabled[venue]) untrack(() => void source.hub.ensureMarket(key))
      } else if (channel === 'trades') {
        stops.push(untrack(() => source.hub.subscribeTrades(key, (trades) => {
          for (const trade of [...trades].sort((a, b) => a.time - b.time))
            observeAlerts(key, trade)
        })))
      } else {
        stops.push(untrack(() => source.hub.subscribeStats(key, (stats) => observeAlerts(key, stats))))
      }
    }
    return () => stops.forEach((stop) => stop())
  })
  $effect(() => {
    const stats = session?.stats
    const keys = JSON.parse(alertSubscriptions) as string[]
    if (!stats) return
    for (const item of keys) {
      const [key, channel] = item.split('\n')
      if (channel === 'stats' && stats[key])
        untrack(() => observeAlerts(key, stats[key]))
    }
  })
  $effect(() => {
    save('alerts', alerts)
    save('alertHistory', alertHistory)
    save('alertSound', alertSound)
    save('alertNotifications', alertNotifications)
  })
  const discoveryRequests = new Set<ExchangeId>()
  const discoveryRequestsForSynthetic = new Set<MarketKey>()
  function pickReplay() {
    replayOpen = true
    replayPicking = !replayPicking
    replayPlaying = false
    replayMessage = ''
    mobileWatch = false
  }
  function startReplay(through: number, source = pane.id) {
    const unsupported = desk.panes
      .slice(0, paneCount(desk.layout))
      .find((item) => !emptyCapabilities(item.charting?.type ?? 'candles').replay)
    if (unsupported) {
      replayMessage =
        'Replay is unavailable while a pane uses a non-time transformed chart. Switch that pane back to a time-based type first.'
      tell(replayMessage)
      return
    }
    if (!Number.isFinite(through) || through <= 0 || through > Date.now()) {
      replayMessage = 'Choose a finished candle or a date in the past.'
      return
    }
    replay = { start: through, through, revision: ++replayRevision }
    replaySource = source
    replayPicking = false
    replayPlaying = false
    replayBusy = false
    replayMessage = ''
    mobileWatch = false
    beginReplayTrading(through)
  }
  function exitReplay() {
    endReplayTrading()
    replay = undefined
    replayOpen = false
    replayPicking = false
    replayPlaying = false
    replayBusy = false
    replayMessage = ''
  }
  async function stepReplay(automatic = false) {
    const before = replay
    if (!before || replayBusy || replayPicking) return
    const source = views[replaySource]
    if (!source) {
      replayPlaying = false
      replayMessage = 'Pick a candle in a visible pane to continue.'
      return
    }
    replayBusy = true
    try {
      const through = await source.nextReplayClose()
      if (replay !== before || replayPicking || (automatic && !replayPlaying)) return
      if (through === undefined) {
        replayPlaying = false
        replayMessage = 'No later completed candle in the next history window.'
      } else {
        replayMessage = ''
        replay = { ...before, through }
        void advanceReplayTrading(through)
      }
    } catch (error) {
      if (replay !== before) return
      replayPlaying = false
      replayMessage = error instanceof Error && error.name !== 'AbortError'
        ? error.message
        : 'History changed. Try advancing again.'
    } finally {
      if (replay?.revision === before.revision) replayBusy = false
    }
  }
  $effect(() => {
    if (!replayPlaying || replayBusy || replayPicking || !replay) return
    const timer = setTimeout(() => void stepReplay(true), 1000 / replaySpeed)
    return () => clearTimeout(timer)
  })

  // Project the simulated account onto the active chart pane.
  $effect(() => {
    const state = tradeAccountState
    const key = market
    const decimals = places
    if (!state) {
      tradeLevels = []
      tradeMarkers = []
      return
    }
    untrack(() => {
      tradeLevels = tradeLevelsFor(state, key, decimals)
      tradeMarkers = tradeMarkersFor(state, key)
    })
  })
  // Feed live paper accounts from live trades and statistics only. Replay
  // accounts are fed exclusively by `advanceReplayTrading`. The active chart
  // market is always included so the ticket has a price before any position or
  // order exists.
  $effect(() => {
    const tracked = JSON.parse(liveTradeMarkets) as string[]
    const keys = [...new Set([...tracked, market])]
    const source = session
    if (!source || replay) return
    const live = tradingDesk.liveAccounts
    if (!live.length) return
    const stops: (() => void)[] = []
    for (const key of keys) {
      const instrument = source.instrument(key)
      if (!instrument) continue
      stops.push(
        untrack(() =>
          source.hub.subscribeTrades(key, (trades) => {
            for (const trade of [...trades].sort((a, b) => a.time - b.time))
              for (const account of tradingDesk.liveAccounts)
                tradingDesk.onTick(
                  instrument,
                  { time: trade.time, price: trade.price, source: 'last' },
                  account.id,
                )
          }),
        ),
      )
      stops.push(
        untrack(() =>
          source.hub.subscribeStats(key, (stats) => {
            for (const account of tradingDesk.liveAccounts)
              tradingDesk.observeStats(instrument, stats, account.id)
          }),
        ),
      )
    }
    return () => stops.forEach((stop) => stop())
  })
  // Seed the engine with the chart's current statistics and candle close, so a
  // freshly opened panel can size an order before the first live tick arrives.
  // End-of-day reference markets have no statistics feed; their last completed
  // candle close is the honest price source instead.
  $effect(() => {
    const inst = instrument
    const snapshot = stats
    const current = bar
    const frame = interval
    if (replay || !inst || !tradingDesk.loaded) return
    if (!snapshot && !current) return
    untrack(() => {
      for (const account of tradingDesk.liveAccounts) {
        if (snapshot) tradingDesk.observeStats(inst, snapshot, account.id)
        if (current)
          tradingDesk.onTick(
            inst,
            {
              time: current.timestamp + durationMs(frame),
              price: current.close,
              source: 'last',
            },
            account.id,
          )
      }
    })
  })

  // Import completed simulated trades into the journal whenever one closes.
  $effect(() => {
    const count = closingFillCount
    if (replay || !tradingDesk.loaded) return
    if (count === journalFillMark) return
    journalFillMark = count
    untrack(() => void syncTradingJournal())
  })
  // A fresh terminal creates its paper account before any market is known; line
  // its mode up with the first chart so the ticket is not disabled on arrival.
  $effect(() => {
    const inst = instrument
    if (!inst || !tradingDesk.loaded) return
    untrack(() => tradingDesk.alignDefaultAccount(inst.type))
  })
  let marketDialog =
    $state.raw<Promise<typeof import('./ui/MarketSearch.svelte')>>()
  $effect(() => {
    save('desk', desk)
    save('named', named)
    save('savedId', savedId)
    save('keys', keys)
    save('quick', quick)
    save('customTimeframes', customTimeframes)
    save('syntheticInstruments', synthetics)
    save('magnet', magnet)
    save('lists', lists)
    save('listId', listId)
    save('options', options)
    save('sidebar', sidebar)
    save('width', sideSize)
  })
  $effect(() => {
    const enabled = { ...options.enabled }
    const batch = options.batch
    session?.configure({ market, enabled, batch })
  })
  $effect(() => {
    session?.select(market)
  })
  $effect(() => {
    const alertKeys = (JSON.parse(alertSubscriptions) as string[]).map((item) => item.split('\n')[0])
    session?.track([...watch, ...desk.panes.map((p) => p.market), ...alertKeys])
  })
  $effect(() => {
    document.title =
      (instrument?.display ?? marketLabel(market)) +
      ' · ' +
      interval +
      ' | Heartchart'
  })
  $effect(() => {
    if (!session) return
    void session.markets
    for (const p of desk.panes) {
      const instrument = session.instrument(p.market)
      if (!instrument) {
        if (isSyntheticKey(p.market) && !discoveryRequestsForSynthetic.has(p.market)) {
          discoveryRequestsForSynthetic.add(p.market)
          void session.hub.ensureMarket(p.market)
        }
        const target = parseMarketKey(p.market)?.exchange
        if (
          target &&
          options.enabled[target] !== false &&
          !discoveryRequests.has(target)
        ) {
          discoveryRequests.add(target)
          session.ensureDiscovery(target)
        }
        continue
      }
      if (!timeframeSource(instrument, p.interval)) {
        p.interval = nearestInterval(p.interval, instrument.timeframes)
        selectedRange = ''
        rangeRequest = null
      }
    }
  })
  onMount(() => {
    migrateDrawingStorage()
    tradingDesk.load()
    liveTradingSelection = tradingDesk.activeId
    if (launch) savedId = launch.id
    const s = new MarketSession({
      market: pane.market,
      enabled: options.enabled,
      batch: options.batch,
    })
    s.hub.configureSynthetics(synthetics)
    applyStoredCredentials(s.hub)
    session = s
    const openLinkedTools = () => {
      if (location.hash === '#drawing-tools') void open('drawingLibrary')
    }
    openLinkedTools()
    window.addEventListener('hashchange', openLinkedTools)
    const timer = setInterval(() => (now = Date.now()), 1000)
    window.addEventListener('pagehide', persistAlertMemory)
    const flushTrading = () => tradingDesk.flush()
    window.addEventListener('pagehide', flushTrading)
    const unlockAudio = () => { if (alertSound) configureAlertSound(true) }
    window.addEventListener('pointerdown', unlockAudio, { once: true })
    const network = () => {
      const next = navigator.onLine !== false
      if (next && !online && session) session.reload()
      online = next
    }
    window.addEventListener('online', network)
    window.addEventListener('offline', network)
    let hiddenSince = 0
    const visibility = () => {
      if (document.hidden) {
        hiddenSince = Date.now()
        persistAlertMemory()
        flushTrading()
      } else {
        if (hiddenSince && Date.now() - hiddenSince > 5000) s.reconnectAll()
        hiddenSince = 0
        network()
      }
    }
    if (nativeMobile) document.addEventListener('visibilitychange', visibility)
    const systemBack = (event: Event) => {
      if (modal || pop || replayPicking || immersive || maximized || mobileWatch || full) {
        event.preventDefault()
        key(new KeyboardEvent('keydown', { key: 'Escape' }))
      }
    }
    if (nativeMobile) window.addEventListener('heartchart-system-back', systemBack)
    const externalLink = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
      if (!link || event.defaultPrevented || link.protocol !== 'https:' || link.origin === location.origin) return
      event.preventDefault()
      void openNativeLink(link.href).catch((error) => tell(String(error)))
    }
    if (nativeApp) {
      void nativeUpdates.start()
      document.addEventListener('click', externalLink)
      void nativeNotificationPermission().then((permission) => {
        notificationPermission = permission
      }).catch(() => { notificationPermission = 'unsupported' })
    }
    const menuListener = nativeDesktop ? import('@tauri-apps/api/event').then(({ listen }) =>
      listen<string>('heartchart-menu', ({ payload }) => {
        if (modal || nativeUpdateBusy) return
        if (payload === 'fullscreen') {
          void fullscreen()
          return
        }
        appGroup = payload === 'backup' ? 'Storage & backups' : 'Updates'
        if (payload === 'updates') void nativeUpdates.check()
        void open('application')
      }),
    ).catch(() => undefined) : undefined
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
    if (!nativeApp && import.meta.env.PROD && 'serviceWorker' in navigator) {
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
      window.removeEventListener('hashchange', openLinkedTools)
      window.removeEventListener('pagehide', persistAlertMemory)
      window.removeEventListener('pagehide', flushTrading)
      window.removeEventListener('pointerdown', unlockAudio)
      void alertAudio?.close().catch(() => {})
      s.close()
      clearInterval(timer)
      window.removeEventListener('online', network)
      window.removeEventListener('offline', network)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('heartchart-system-back', systemBack)
      document.removeEventListener('click', externalLink)
      nativeUpdates.stop()
      void menuListener?.then((unlisten) => unlisten?.())
      document.removeEventListener('fullscreenchange', fullscreen)
      reg?.removeEventListener('updatefound', found)
      navigator.serviceWorker?.removeEventListener(
        'controllerchange',
        activated,
      )
    }
  })
  const mobileLinks = [
    { command: 'screener', label: 'Screener', icon: ScanSearch, liveOnly: true },
    { command: 'trading', label: 'Paper Trading', icon: Wallet, testId: 'mobile-paper-trading' },
    { command: 'strategies', label: 'Backtesting', icon: FlaskConical, liveOnly: true, testId: 'mobile-strategy-tester' },
    { command: 'journal', label: 'Journal', icon: NotebookPen, liveOnly: true, testId: 'mobile-trading-journal' },
    { command: 'application', label: 'Settings', icon: Settings2 },
  ]
  const destination = $derived(
    modal === 'markets' ? 'markets' :
    modal === 'tools' || modal === 'drawingLibrary' ? 'draw' :
    modal === 'more' || mobileLinks.some(link => link.command === modal) ? 'more' :
    mobileWatch ? 'watch' : tradeDock ? 'more' : 'chart',
  )
  const sheetDuration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160
  function swipeDown(node: HTMLElement) {
    let start: PointerEvent | undefined
    const controller = new AbortController()
    const options = { signal: controller.signal }
    matchMedia('(max-width: 700px)').addEventListener('change', event => {
      if (!event.matches && modal === 'more') close()
    }, options)
    node.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0 || node.scrollTop > 0) return
      start = event
    }, options)
    node.addEventListener('pointermove', (event) => {
      if (!start || event.pointerId !== start.pointerId) return
      const dy = event.clientY - start.clientY
      if (dy > 8 && dy > Math.abs(event.clientX - start.clientX)) {
        node.setPointerCapture(event.pointerId)
        node.style.translate = '0 ' + dy + 'px'
      }
    }, options)
    function end(event: PointerEvent) {
      if (!start || event.pointerId !== start.pointerId) return
      if (event.type === 'pointerup' && node.hasPointerCapture(event.pointerId) &&
          event.clientY - start.clientY > 60) close()
      else node.style.translate = ''
      start = undefined
    }
    node.addEventListener('pointerup', end, options)
    node.addEventListener('pointercancel', end, options)
    return { destroy: () => controller.abort() }
  }

  async function open(m: Modal) {
    if (nativeUpdateBusy) return
    if (m !== 'indicators') studyId = ''
    previousFocus = document.activeElement as HTMLElement
    pop = null
    if (m === 'application' || m === 'keys')
      appDialog ??= import('./ui/AppSettings.svelte')
    if (m === 'markets') marketDialog ??= import('./ui/MarketSearch.svelte')
    if (m === 'alerts') alertDialog ??= import('./ui/AlertManager.svelte')
    if (m === 'screener') screenerDialog ??= import('./ui/Screener.svelte')
    if (m === 'synthetics') syntheticDialog ??= import('./ui/SyntheticEditor.svelte')
    if (m === 'analytics') analyticsDialog ??= import('./ui/MarketAnalytics.svelte')
    if (m === 'strategies') strategyDialog ??= import('./ui/trading/StrategyTester.svelte')
    if (m === 'scripts') scriptDialog ??= import('./ui/ScriptStudio.svelte')
    if (m === 'journal') journalDialog ??= import('./ui/trading/TradingJournal.svelte')
    if (m === 'markets' || m === 'application' || m === 'alerts' || m === 'screener' || m === 'synthetics') session?.ensureDiscovery()
    modal = m
    await tick()
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus()
  }
  function close() {
    if (nativeUpdateBusy) return
    if (modal === 'drawingLibrary' && location.hash === '#drawing-tools')
      history.replaceState(history.state, '', location.pathname + location.search)
    modal = null
    pop = null
    previousFocus?.focus()
    previousFocus = null
  }
  function select(key: MarketKey) {
    recent = [key, ...recent.filter((k) => k !== key)].slice(0, 20)
    save('recentMarkets', recent)
    const target = session?.instrument(key)
    for (const p of desk.panes)
      if (p.id === pane.id || desk.linkMarket) {
        p.market = key
        if (target && !timeframeSource(target, p.interval))
          p.interval = nearestInterval(p.interval, target.timeframes)
      }
    if (!target) {
      const ex = parseMarketKey(key)?.exchange
      if (ex) session?.ensureDiscovery(ex)
      else if (isSyntheticKey(key)) void session?.hub.ensureMarket(key)
    }
    mobileWatch = false
    close()
  }
  function toggleWatch(key: MarketKey) {
    const l = lists.find((l) => l.id === listId) ?? lists[0]
    l.symbols = l.symbols.includes(key)
      ? l.symbols.filter((x) => x !== key)
      : [...l.symbols, key]
  }
  function addToWatchlist(key: MarketKey, id: string) {
    const list = lists.find((item) => item.id === id)
    if (list && !list.symbols.includes(key)) list.symbols = [...list.symbols, key]
  }
  function createSynthetic(definition: SyntheticDefinition) {
    synthetics = [...synthetics, definition]
    session?.hub.configureSynthetics(synthetics)
    select(definition.key)
  }
  function removeSynthetic(key: MarketKey) {
    if (workspaceMarkets.has(key)) return
    synthetics = synthetics.filter((definition) => definition.key !== key)
    session?.hub.configureSynthetics(synthetics)
  }
  // Keep the menu in the themed Svelte root, outside the toolbar's scrollport.
  function toolbarMenu(menu: HTMLElement) {
    const host = menu.parentElement!
    const viewport = window.visualViewport
    workspace.append(menu)
    function position() {
      const anchor = host.getBoundingClientRect()
      const left = (viewport?.offsetLeft ?? 0) + 10
      const top = (viewport?.offsetTop ?? 0) + 10
      const width = (viewport?.width ?? innerWidth) - 20
      const height = (viewport?.height ?? innerHeight) - 20
      const sheet = innerWidth <= 700 && !menu.classList.contains('interval-pop')
      const bottom = top + height - (sheet && height > 300 ? 55 : 0)
      menu.style.maxWidth = width + 'px'
      menu.style.setProperty('--menu-height', (bottom - top) + 'px')
      const x = menu.classList.contains('more-pop') ? anchor.right - menu.offsetWidth : anchor.left
      const y = sheet ? bottom - menu.offsetHeight : anchor.bottom + 9
      menu.style.left = Math.max(left, Math.min(x, left + width - menu.offsetWidth)) + 'px'
      menu.style.top = Math.max(top, Math.min(y, bottom - menu.offsetHeight)) + 'px'
    }
    const observer = new ResizeObserver(position)
    observer.observe(menu)
    observer.observe(host)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    position()
    return {
      destroy() {
        observer.disconnect()
        window.removeEventListener('scroll', position, true)
        window.removeEventListener('resize', position)
        viewport?.removeEventListener('resize', position)
        viewport?.removeEventListener('scroll', position)
        menu.remove()
      },
    }
  }

  function pickInterval(i: Interval) {
    if (!timeframes.includes(i)) return
    for (const p of desk.panes)
      if (p.id === pane.id || desk.linkTime) p.interval = i
    selectedRange = ''
    rangeRequest = null
    pop = null
  }
  function addTimeframe(event: SubmitEvent) {
    event.preventDefault()
    const frame = String(timeframeAmount) + timeframeUnit
    if (!isInterval(frame)) {
      timeframeMessage = 'Enter a positive whole number.'
      return
    }
    if (instrument && !timeframeSource(instrument, frame)) {
      timeframeMessage = 'This market has no compatible source candles.'
      return
    }
    if (!customTimeframes.includes(frame) && !instrument?.timeframes.includes(frame))
      customTimeframes = [...customTimeframes, frame]
    timeframeAmount = undefined
    timeframeMessage = ''
    pickInterval(frame)
  }
  function range(r: (typeof ranges)[number]) {
    pickInterval(
      timeframes.includes(r[1]) ? r[1] : nearestInterval(r[1], timeframes),
    )
    selectedRange = r[0]
    rangeRequest = { seq: Date.now(), bars: r[2] }
  }
  function setExchange(id: ExchangeId, enabled: boolean) {
    if (!enabled) {
      const remaining = exchangeIds.filter(
        (other) => other !== id && options.enabled[other] !== false,
      )
      if (!remaining.length) {
        tell('Keep at least one exchange enabled')
        return
      }
      if (options.defaultExchange === id) options.defaultExchange = remaining[0]
      if (parseMarketKey(options.market)?.exchange === id) {
        const replacement =
          session?.markets.find((m) => m.exchange === remaining[0])?.key ??
          session?.markets.find((m) => m.exchange !== id)?.key ??
          'hyperliquid:perp:BTC'
        options.market = replacement
      }
    }
    options.enabled = { ...options.enabled, [id]: enabled }
    if (enabled) session?.ensureDiscovery(id)
  }
  function setDefaultExchange(id: ExchangeId) {
    if (options.enabled[id] === false) return
    options.defaultExchange = id
    const candidates = session?.markets ?? []
    const preferred =
      candidates.find(
        (m) => m.exchange === id && m.base === 'BTC' && m.type === 'perp',
      ) ??
      candidates.find((m) => m.exchange === id && m.base === 'BTC') ??
      candidates.find((m) => m.exchange === id)
    if (preferred) {
      options.market = preferred.key
      if (!timeframeSource(preferred, options.interval))
        options.interval = nearestInterval(
          options.interval,
          preferred.timeframes,
        )
    }
  }
  function draw(s: string) {
    const group = drawingLibrary.find(({ tools }) => tools.includes(s))
    if (group && lastTools[group.key] !== s) {
      lastTools[group.key] = s
      save('lastDrawingTools', lastTools)
    }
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
      maximized = false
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
    if (k === 'replay') {
      if (replayOpen) exitReplay()
      else pickReplay()
      return
    }
    if (k === 'alerts') {
      openAlerts()
      return
    }
    if (k === 'screener') {
      if (!replay) void open('screener')
      return
    }
    if (k === 'synthetics') {
      if (!replay) void open('synthetics')
      return
    }
    if (k === 'profile') {
      if (!instrument?.synthetic) void open('profile')
      return
    }
    if (k === 'analytics') {
      if (!replay) void open('analytics')
      return
    }
    if (k === 'trading') {
      tradeDock = !tradeDock
      return
    }
    if (k === 'scripts') { openScript(); return }
    if (k === 'strategies') {
      strategyScript = undefined
      if (!replay) void open('strategies')
      return
    }
    if (k === 'journal') {
      if (!replay) void open('journal')
      return
    }
    if (k === 'immersive') immersive = !immersive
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
    if (k === 'csv') void view?.csv().catch((error) => tell(String(error)))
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
      const list = quickTimeframes.length ? quickTimeframes : timeframes
      pickInterval(list[(list.indexOf(interval) + 1) % list.length])
    }
  }
  async function fullscreen() {
    if (nativeDesktop) {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      const window = getCurrentWindow()
      try {
        await window.setFullscreen(!full)
        full = !full
      } catch (error) {
        tell(String(error))
      }
      return
    }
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
      else if (replayPicking) {
        replayPicking = false
        if (!replay) exitReplay()
      }
      else {
        if (view?.cancelProfile()) return
        view?.cancel()
        mobileWatch = false
        immersive = false
        maximized = false
        if (nativeDesktop && full) void fullscreen()
        else if (!document.fullscreenElement) full = false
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
    const target = e.target
    if (target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('input:not([type=checkbox],[type=radio]),select,textarea')))
      return
    if (e.defaultPrevented || e.isComposing || e.repeat) return
    const chord = keyChord(e)
    const shortcut = Object.entries(keys).find(([, v]) => v === chord)
    if (shortcut) {
      e.preventDefault()
      run(shortcut[0])
    } else if (chord === 'Backspace' && ds.selected && !ds.active) {
      e.preventDefault()
      view?.remove()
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
    if (pop && !(e.target as Element).closest('.pop-host, .pop')) pop = null
  }}
/>
<main
  class="terminal"
  data-density={options.density}
  style:--user-accent={options.accent}
  style:--interface-size={options.uiSize + 'px'}
  bind:this={workspace}
  class:focus-mode={full || immersive}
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
      {#if !replay}<button class="screen-navigation" aria-label="Market screener" title="Market screener"
        onclick={() => open('screener')}><ScanSearch size={15} />Screener</button>{/if}
      {#if !replay}<button class="screen-navigation" aria-label="Market analytics" title="Market analytics"
        onclick={() => open('analytics')}><Activity size={15} />Analytics</button>{/if}
      <button
        class="screen-navigation trade-navigation"
        class:active={tradeDock}
        aria-pressed={tradeDock}
        aria-label="Paper trading panel"
        title={hint('Paper trading', 'trading')}
        data-testid="open-paper-trading"
        onclick={() => run('trading')}><Wallet size={15} /><span>Paper</span></button
      >{#if !replay}<button class="screen-navigation" aria-label="Strategy tester" title={hint('Strategy tester', 'strategies')}
        data-testid="open-strategy-tester"
        onclick={() => run('strategies')}><FlaskConical size={15} /><span>Strategies</span></button>{/if}{#if !replay}<button
        class="screen-navigation"
        aria-label="Trading journal"
        title={hint('Trading journal', 'journal')}
        data-testid="open-trading-journal"
        onclick={() => run('journal')}><NotebookPen size={15} /><span>Journal</span></button>{/if}
    </nav>
    <div class="app-actions">
      {#if appearance.connection}<span class="feed" class:connected={connected && !replay}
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
  {#if !replay}<section
    class="summary"
    class:hide-summary={!appearance.marketInfo}
    aria-label="Market overview"
  >
    <button class="instrument" onclick={() => open('markets')}
      ><Coin symbol={instrument?.base ?? marketSymbol(market).split(/[-/]/)[0]} size={39} /><span
        ><span class="pair"
          ><b class="pair-symbol"
            >{instrument?.display ?? marketLabel(market)}</b
          ><em>{instrument?.synthetic
              ? 'SYNTHETIC'
              : typeBadge(instrument?.type)}</em></span
        ><small
          >{instrument?.name ?? marketLabel(market)} · {exchangeLabel(
            exchange,
          )}</small
        ></span
      ><ChevronDown size={15} /></button
    >
    <div class="main-price" hidden={!appearance.mark || !stats}>
      <span class="meta"
        >{stats?.markPrice !== undefined
          ? 'Mark price'
          : stats?.midPrice !== undefined
            ? 'Mid price'
            : 'Last price'}</span
      ><strong>{price(lastPrice, places)}</strong>
    </div>
    {#if !instrument?.synthetic}<DayTrend
      {market}
      {instrument}
      latest={bar?.close}
      live={connected}
      load={loadCandles}
    />{/if}
    <div class="metric daily" hidden={!appearance.stats || !stats}>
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
    <div class="metric volume-stat" hidden={!appearance.stats || !stats}>
      <span class="meta">24h volume</span><strong
        >{stats?.quoteVolume24h !== undefined
          ? '$' + compact(stats.quoteVolume24h)
          : '—'}</strong
      >
    </div>
    <div class="metric oi-stat" hidden={!appearance.interest || !showInterest}>
      <span class="meta">Open interest</span><strong
        >{stats
          ? '$' +
            compact(
              stats.openInterestValue ??
                (stats.openInterest !== undefined && lastPrice
                  ? stats.openInterest * lastPrice
                  : Number.NaN),
            )
          : '—'}</strong
      >
    </div>
    <div
      class="metric funding-stat"
      hidden={!appearance.funding || !showFunding}
    >
      <span class="meta"
        >Funding{#if stats?.fundingIntervalHours}&nbsp;<i
            >/ {stats.fundingIntervalHours}h</i
          >{/if}</span
      ><strong
        class:up={stats?.fundingRate !== undefined && stats.fundingRate >= 0}
        class:down={stats?.fundingRate !== undefined && stats.fundingRate < 0}
        >{stats?.fundingRate !== undefined
          ? (stats.fundingRate * 100).toFixed(4) + '%'
          : '—'}</strong
      >
    </div>
    <span class="venue"
      title={instrument?.listingExchange
        ? 'Provider ' +
          exchangeLabel(exchange) +
          ' · listing venue ' +
          instrument.listingExchange +
          (instrument.mic ? ' (' + instrument.mic + ')' : '')
        : exchangeLabel(exchange)}
      ><i
        class="venue-dot"
        style:background={exchange ? exchangeMeta[exchange].color : '#8fe2d3'}
      ></i>{exchangeLabel(exchange)}</span
    >
    <MarketStatusBadge {instrument} {now} />
  </section>{/if}
  <div class="workarea" class:watch-open={mobileWatch}>
    <div class="chart-work">
      <div class="controls">
        <div class="control-lead">
          <button
            class="toolbar-symbol"
            onclick={() => open('markets')}
            title={hint('Search markets', 'markets')}
            ><Search size={14} /><b
              >{instrument?.display ?? marketLabel(market)}</b
            ></button
          ><button
            class:starred={lists[0].symbols.includes(market)}
            aria-label="Favorite current market"
            title="Favorite current market"
            onclick={() => {
              const l = lists[0]
              l.symbols = l.symbols.includes(market)
                ? l.symbols.filter((s) => s !== market)
                : [...l.symbols, market]
            }}><Star size={13} /></button
          >
          {#if !replay}<button type="button" aria-label="Synthetic instruments" title="Create a ratio or spread chart"
            onclick={() => open('synthetics')}><Combine size={15} /></button>{/if}
        </div>
        <div class="vr"></div>
        <div class="interval-group pop-host">
          <div class="quick-strip">
            {#each quickTimeframes as i}<button
                class="quick"
                class:chosen={interval === i}
                onclick={() => pickInterval(i)}>{i}</button
              >{/each}
          </div>
          <button
            class="interval-more"
            class:chosen={!quickTimeframes.some((q) => q === interval)}
            aria-label="All timeframes"
            aria-expanded={pop === 'interval'}
            title="All timeframes"
            onclick={() => (pop = pop === 'interval' ? null : 'interval')}
            ><span class="compact-interval">{interval}</span
            >{#if !quickTimeframes.some((q) => q === interval)}<span
                class="wide-interval">{interval}</span
              >{/if}<ChevronDown size={13} /></button
          >
          {#if pop === 'interval'}<div use:toolbarMenu class="pop interval-pop">
              <h3>Timeframe</h3>
              <div>
                {#each timeframes as i}<div class="interval-choice">
                    <button
                      class:chosen={i === interval}
                      onclick={() => pickInterval(i)}>{i}</button
                    ><button
                      aria-label={'Favorite timeframe ' + i}
                      class:starred={quick.includes(i)}
                      onclick={() =>
                        (quick = quick.includes(i)
                          ? quick.filter((q) => q !== i)
                          : [...quick, i].sort((a, b) => durationMs(a) - durationMs(b)))}><Star size={11} /></button
                    >
                  </div>{/each}
              </div>
              <form class="timeframe-editor" onsubmit={addTimeframe}>
                <label for="timeframe-amount">Custom timeframe</label>
                <input id="timeframe-amount" type="number" min="1" step="1" required bind:value={timeframeAmount} />
                <select aria-label="Custom timeframe unit" bind:value={timeframeUnit}>
                  <option value="m">Minutes</option><option value="h">Hours</option>
                  <option value="d">Days</option><option value="w">Weeks</option>
                </select>
                <button type="submit">Add</button>
                {#if timeframeMessage}<small role="status">{timeframeMessage}</small>{/if}
              </form>
              {#if customTimeframes.length}<details class="timeframe-library">
                <summary>Saved custom timeframes</summary>
                {#each customTimeframes as frame}
                  <span>{frame}<button type="button" aria-label={'Remove custom timeframe ' + frame}
                    onclick={() => {
                      customTimeframes = customTimeframes.filter((item) => item !== frame)
                      quick = quick.filter((item) => item !== frame)
                    }}><X size={12} /></button></span>
                {/each}
              </details>{/if}
            </div>{/if}
        </div>
        <div class="vr"></div>
        <div class="pop-host">
          <button
            class="ctrl"
            aria-label="Chart type"
            aria-expanded={pop === 'mode'}
            disabled={!!instrument?.synthetic}
            title={instrument?.synthetic ? 'Synthetic instruments use matched close prices' : undefined}
            onclick={() => (pop = pop === 'mode' ? null : 'mode')}
            ><ChartTypeGlyph type={instrument?.synthetic ? 'line' : activeChartType} size={16} /><span class="type-text"
              >{instrument?.synthetic ? 'Line' : chartTypeLabels[activeChartType]}</span
            ><ChevronDown size={12} /></button
          >
          {#if pop === 'mode'}<div use:toolbarMenu class="pop mode-pop advanced-mode-pop">
              {#each ['Time-based', 'Transformed'] as group}
              <section aria-label={group}>
                <h3>{group}</h3>
                {#each chartTypeOptions.filter((option) => option.group === group) as option}<button
                  aria-pressed={option.value === activeChartType}
                  class:selected={option.value === activeChartType}
                  onclick={() => {
                    if (!chartTypeAllowed(option.value)) return
                    pane.charting = withChartType(pane.charting ?? defaultCharting, option.value)
                    if (option.value === 'candles' || option.value === 'line' || option.value === 'area')
                      pane.appearance = { ...appearance, mode: option.value }
                    pop = null
                  }}><ChartTypeGlyph type={option.value} /><span>{option.label}</span>
                  {#if option.value === activeChartType}<Check class="mode-check" size={13} />{/if}</button
                >{/each}
              </section>
              {/each}
            </div>{/if}
        </div>
        <div class="vr"></div>
        <button class="ctrl browse-drawings" aria-label="Browse drawing tools" onclick={() => open('drawingLibrary')}>
          <PencilRuler size={16} /><span>Drawings</span><small>{drawingToolCount}</small>
        </button>
        <button
          class="ctrl compare-ctrl"
          title="Compare instruments from any enabled exchange"
          aria-label="Compare instruments"
          onclick={() => open('compare')}
          ><GitCompareArrows size={16} /><span>Compare</span></button
        >
        <button
          class="ctrl flow-ctrl"
          title="Order flow, footprint coverage and depth"
          aria-label="Order flow"
          onclick={() => open('flow')}
          ><Activity size={16} /><span>Flow</span></button
        >
        <button
          class="ctrl indicator-ctrl"
          title={hint('Indicators', 'indicators')}
          aria-label="Indicators"
          onclick={() => open('indicators')}
          ><ChartNoAxesCombined size={16} /><span>Indicators</span></button
        >
        <button type="button" class="ctrl script-toggle" aria-label="Heartchart Script" title="Heartchart Script"
          onclick={() => openScript()}><Code size={16} /><span>Script</span></button>
        <button
          class="ctrl layout-ctrl"
          title="Chart layout"
          aria-label="Chart layout"
          onclick={() => open('layouts')}
          ><LayoutGrid size={15} /><span>Layout</span></button
        >
        <button type="button" class="ctrl replay-toggle" class:chosen={replayOpen}
          aria-label="Bar replay" aria-pressed={replayOpen} title="Historical bar replay"
          onclick={() => run('replay')}><Rewind size={16} /><span>Replay</span></button>
        {#if !replay}<button type="button" class="ctrl alert-toggle" aria-label="Alert manager" title="Price alerts"
          onclick={() => openAlerts()}><Bell size={16} /><span>Alerts</span></button>{/if}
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
          {#if immersive}<button
              class="exit-focus"
              onclick={() => (immersive = false)}>Exit focus</button
            >{/if}{#each options.pins as k}<button
              class="pinned-action"
              title={commandLabels[k]}
              onclick={() => run(k)}>{commandLabels[k]}</button
            >{/each}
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
              aria-expanded={pop === 'more'}
              title="More chart actions"
              onclick={() => (pop = pop === 'more' ? null : 'more')}
              ><Ellipsis size={16} /></button
            >{#if pop === 'more'}<div use:toolbarMenu class="pop more-pop">
                {#each options.pins as k}<button
                    class="mobile-pin"
                    onclick={() => run(k)}><Star size={14} />{commandLabels[k]}</button
                  >{/each}
                <section aria-label="Markets">
                  <h3>Markets</h3>
                  <button onclick={() => run('markets')}><Search />Search markets</button>
                  <button onclick={() => open('compare')}><GitCompareArrows />Compare instruments</button>
                  {#if !replay}
                    <button onclick={() => run('screener')}><ListFilter />Market screener</button>
                    <button onclick={() => run('analytics')}><ChartLine />Market analytics</button>
                    <button onclick={() => run('synthetics')}><Combine />Synthetic instruments</button>
                  {/if}
                  <button onclick={() => open('flow')}><Activity />Order flow &amp; footprint</button>
                  {#if !instrument?.synthetic}<button onclick={() => run('profile')}><ChartBar />Volume profile</button>{/if}
                </section>
                {#each [
                  ['Chart view', [
                    ['fit', 'Reset chart view', RotateCcw], ['objects', 'Drawing objects', Layers2],
                    ['context', 'Chart context menu', MousePointer2], ['layouts', 'Chart layouts', LayoutGrid],
                    ['immersive', immersive ? 'Exit immersive mode' : 'Immersive chart mode', Expand],
                    ['fullscreen', 'Full screen', Maximize],
                  ]],
                  ['Workspace', [
                    ['palette', 'Command palette', CommandIcon], ['save', 'Save workspace', Save],
                    ['workspaces', 'Load workspace', FolderOpen], ['application', 'Application settings', Settings2],
                  ]],
                  ['Export', [
                    ['export', 'Export chart PNG', Camera], ['screenshot', 'Export layout PNG', PanelsTopLeft],
                    ['csv', 'Export candle CSV', Table2],
                  ]],
                ] as const as [group, items]}
                  <section aria-label={group}><h3>{group}</h3>
                    {#each items as [k, label, Icon]}
                      <button onclick={() => run(k)}><Icon />{label}</button>
                    {/each}
                  </section>
                {/each}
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
      {#if replayOpen}<ReplayControls cursor={replay} picking={replayPicking}
        playing={replayPlaying} busy={replayBusy} bind:speed={replaySpeed}
        message={replayMessage} pick={pickReplay}
        jump={(time) => startReplay(time)}
        toggle={() => (replayPlaying = !replayPlaying)}
        step={() => void stepReplay()}
        restart={() => { if (replay) startReplay(replay.start, replaySource) }}
        exit={exitReplay}
      />{/if}
      <div class="chart-body">
        <aside class="rail">
          <DrawingTools
            active={activeTool}
            {lastTools}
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
          <div
            class="chart-grid"
            class:maximized={maximized && desk.layout !== 'single'}
            data-layout={desk.layout}
          >
            {#if session}{#each desk.panes.slice(0, paneCount(desk.layout)) as p, index (p.id + ':' + loadRevision)}
                {@const inst = marketLookup.get(p.market)}
                {@const target = parseMarketKey(p.market)?.exchange}
                {@const discovery = target ? session.discoveries[target] : undefined}
                {@const paneStats = replay ? undefined : session.statsFor(p.market)}
                {@const alertLevels = replay ? [] : alerts.filter((rule) =>
                  rule.market === p.market && alertMetric(rule.condition) === 'price' && activeAlerts.has(rule.id))}
                <section
                  class="chart-cell"
                  class:current-cell={index === desk.active}
                  aria-label={'Chart ' +
                    (index + 1) +
                    ' ' +
                    (inst?.display ?? marketLabel(p.market))}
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
                      class="pane-max"
                      title={maximized ? 'Restore grid' : 'Maximize pane'}
                      aria-label={maximized
                        ? 'Restore grid'
                        : 'Maximize chart ' + (index + 1)}
                      onclick={() => {
                        desk.active = index
                        maximized = !maximized
                      }}
                      >{#if maximized}<Minimize size={12} />{:else}<Maximize
                          size={12}
                        />{/if}</button
                    ><button
                      class="pane-index"
                      aria-label={'Activate chart ' + (index + 1)}
                      onclick={() => (desk.active = index)}>{index + 1}</button
                    >{/if}
                  {#if inst}
                    <ChartView
                      bind:this={views[p.id]}
                      paneId={p.id}
                      market={p.market}
                      instrument={inst}
                      exchangeLabel={inst.synthetic ? 'Comparison' : exchangeMeta[inst.exchange].label}
                      interval={p.interval}
                      places={p.appearance.precision >= 0
                        ? p.appearance.precision
                        : replay && inst.pricePrecision < 0
                          ? Math.max(2, 6 - inst.sizePrecision)
                          : priceDecimals(
                            inst,
                            replay ? undefined : (bars[p.id]?.close ?? paneStats?.price),
                          )}
                      size={inst.sizePrecision}
                      stream={session.hub}
                      appearance={inst.synthetic ? { ...p.appearance, mode: 'line', volume: false, countdown: false,
                        scale: p.appearance.scale === 'logarithm' ? 'normal' : p.appearance.scale } : p.appearance}
                      studies={p.studies}
                      viewport={p.viewport}
                      heights={p.heights}
                      onheights={(heights) =>
                        (p.heights = { ...p.heights, ...heights })}
                      refresh={inst.synthetic
                        ? [inst.synthetic.a, inst.synthetic.b].reduce((total, key) => {
                          const venue = parseMarketKey(key)?.exchange
                          return total + (venue ? session?.revisions[venue] ?? 0 : 0)
                        }, 0)
                        : (session.revisions[inst.exchange] ?? 0)}
                      online={inst.synthetic
                        ? [inst.synthetic.a, inst.synthetic.b].every((key) => {
                          const venue = parseMarketKey(key)?.exchange
                          return venue && session?.states[venue] === 'Connected'
                        })
                        : session.states[inst.exchange] === 'Connected' &&
                          session.hub.marketLive(inst)}
                      clock={now}
                      {magnet}
                      previousClose={paneStats?.prevDayPrice}
                      {replay}
                      profile={p.profile}
                      charting={p.charting ?? defaultCharting}
                      comparisons={p.comparisons ?? []}
                      profiles={p.profiles ?? defaultProfileSuite}
                      footprint={p.footprint ?? defaultFootprint}
                      onanchorprofile={(time) => {
                        const suite = p.profiles ?? defaultProfileSuite
                        p.profiles = {
                          ...suite,
                          anchored: [
                            ...suite.anchored,
                            {
                              id: crypto.randomUUID(),
                              anchor: time,
                              bins: suite.session.bins,
                              area: suite.session.area,
                              opacity: 55,
                              color: '#8daacc',
                              areaColor: '#a995f0',
                              pocColor: '#f4bb75',
                              visible: true,
                              developing: true,
                              width: 100,
                              label: '',
                            },
                          ],
                        }
                      }}
                      analytics={p.analytics}
                      scripts={p.scripts}
                      scriptEdit={(id) => { desk.active = index; openScript(id) }}
                      scriptToggle={(id) => (p.scripts = p.scripts?.map((item) => item.id === id
                        ? { ...item, visible: !item.visible } : item))}
                      scriptNotify={(...args) => scriptAlert(p, ...args)}
                      tradeLevels={p.market === market ? tradeLevels : []}
                      tradeMarkers={p.market === market ? tradeMarkers : []}
                      onTradeLevelDrag={dragTradeLevel}
                      onTradeLevelSelect={selectTradeLevel}
                      onTradeMarkerSelect={() => (tradeDock = true)}
                      onprofile={(settings) => (p.profile = settings)}
                      {alertLevels}
                      alertColor={options.accent}
                      onpricealert={replay || inst.synthetic ? undefined : (level) => openAlerts(p.market, level)}
                      onvwapanchor={inst.synthetic ? undefined : (time) => {
                        p.studies = [...p.studies, { id: crypto.randomUUID(), name: 'AVWAP',
                          params: [time], color: '#e7bf78' }]
                      }}
                      selectReplay={replayPicking ? (time) => startReplay(candleEnd(time, p.interval), p.id) : undefined}
                      rangeRequest={index === desk.active ? rangeRequest : null}
                      onbar={(v) => (bars[p.id] = v)}
                      onobjects={(v) => (drawingStates[p.id] = v)}
                      action={(k) => {
                        desk.active = index
                        run(k)
                      }}
                      changeStudy={(id, action) => {
                        p.studies =
                          action === 'remove'
                            ? p.studies.filter((s) => s.id !== id)
                            : p.studies.map((s) =>
                                s.id === id
                                  ? { ...s, visible: s.visible === false }
                                  : s,
                              )
                      }}
                      onstudy={(id) => {
                        desk.active = index
                        studyId = id
                        void open('indicators')
                      }}
                      oncross={(t) => {
                        if (desk.linkCross && index === desk.active && timeAligned(p))
                          for (const other of desk.panes)
                            if (other.id !== p.id && timeAligned(other))
                              views[other.id]?.syncCross(t)
                      }}
                      onwindow={(a, b) => {
                        if (desk.linkRange && index === desk.active && timeAligned(p))
                          for (const other of desk.panes)
                            if (other.id !== p.id && timeAligned(other))
                              views[other.id]?.syncWindow(a, b)
                      }}
                    />
                  {:else}
                    <div class="chart-message">
                      <b
                        >{isSyntheticKey(p.market) ? 'Synthetic series unavailable' : target && options.enabled[target] === false
                          ? exchangeLabel(target) + ' is disabled'
                          : discovery?.error ? exchangeLabel(target) + ' market unavailable' : 'Loading ' +
                            (target ? exchangeLabel(target) : 'market') +
                            ' market'}</b
                      >
                      <span
                        >{isSyntheticKey(p.market) ? 'Both component markets must be available.' : target && options.enabled[target] === false
                          ? 'Enable the exchange in Application settings to load this chart.'
                          : discovery?.error || 'Discovering instrument metadata…'}</span
                      >
                      {#if target && discovery?.error && options.enabled[target] !== false}
                        <button onclick={() => void session?.hub.discover(target, true)}>Retry discovery</button>
                      {/if}
                    </div>
                  {/if}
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
                      value={i}
                      >{i + 1} ·
                      {marketLookup.get(p.market)?.display ??
                        marketLabel(p.market)}</option
                    >{/each}</select
                >{/if}<select
                class="scale-mode"
                aria-label="Active pane scale"
                value={appearance.scale}
                onchange={(e) =>
                  (pane.appearance.scale = e.currentTarget
                    .value as Appearance['scale'])}
                ><option value="normal">Linear</option><option value="logarithm"
                  >Log</option
                ><option value="percentage">Percent</option></select
              ><span>{appearance.zone}</span><i></i><button
                aria-pressed={view?.isAutoFit() ?? false}
                title="Reset price scale and return to latest candle"
                onclick={() => view?.fit()}>Auto fit</button
              >
            </div>
          </div>
          {#if tradeDock}<section
              class="trading-dock"
              style:--dock-height={tradeHeight + 'px'}
              aria-label="Paper trading"
              data-testid="paper-trading-dock"
            >
              <button
                type="button"
                class="dock-resize"
                aria-label="Resize paper trading panel"
                title="Drag to resize, or use the arrow keys"
                onpointerdown={(e) => {
                  tradeDrag = { y: e.clientY, height: tradeHeight }
                  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                }}
                onpointermove={(e) => {
                  if (!tradeDrag) return
                  tradeHeight = Math.min(
                    Math.max(220, window.innerHeight - 240),
                    Math.max(180, tradeDrag.height + tradeDrag.y - e.clientY),
                  )
                }}
                onpointerup={(e) => {
                  tradeDrag = null
                  try {
                    ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
                  } catch {}
                }}
                onkeydown={(e) => {
                  if (e.key === 'ArrowUp') tradeHeight = Math.min(720, tradeHeight + 24)
                  if (e.key === 'ArrowDown') tradeHeight = Math.max(180, tradeHeight - 24)
                }}
              ></button>
              <TradingPanel
                desk={tradingDesk}
                instrument={instrument}
                {stats}
                replay={!!replay}
                onClose={() => (tradeDock = false)}
                onRequestChartLevel={(level) => {
                  tradeLevels = [
                    ...tradeLevels,
                    {
                      id: 'draft:' + level.kind + ':' + level.price,
                      kind: level.kind === 'stop' ? 'stop' : level.kind === 'target' ? 'target' : 'order',
                      price: level.price,
                      label:
                        (level.kind === 'stop' ? 'SL' : level.kind === 'target' ? 'TP' : 'Entry') +
                        ' · ' +
                        price(level.price, places),
                      editable: false,
                      dashed: true,
                    },
                  ]
                }}
                onFocusChart={() => view?.fit()}
              />
            </section>{/if}
        </div>
      </div>
    </div>
    {#if !replay}<aside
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
      {#if session}<Sidebar
          markets={session.markets}
          stats={session.stats}
          {market}
          {watch}
          {lists}
          {listId}
          setLists={(v) => (lists = v)}
          setList={(id) => (listId = id)}
          hub={session.hub}
          activeContext={stats}
          objects={() => open('objects')}
          openAlerts={() => openAlerts()}
          openAnalytics={() => open('analytics')}
          trades={session.trades}
          {select}
          search={() => open('markets')}
          live={connected}
          mobile={mobileWatch}
          enabled={options.enabled}
        />{/if}
    </aside>{/if}
  </div>
  <footer class="statusbar">
    <span class="status-left"
      ><i class:connected={connected && !replay}></i>{connected && !replay
        ? 'Exchange connected'
        : feedLabel}</span
    ><span class="exchange-foot"
      >{instrument?.synthetic
        ? 'Synthetic · close-based comparison'
        : exchangeLabel(exchange) +
          ' ' +
          marketTypeLabel(instrument?.type) +
          (instrument?.listingExchange &&
          instrument.listingExchange !== exchangeLabel(exchange)
            ? ' · ' + instrument.listingExchange
            : '') +
          ' · ' +
          latencyLabel +
          ' data'}</span
    ><MarketStatusBadge {instrument} {now} compact />
    <div class="status-right">
      {#if !replay && appearance.updated && session?.updated}<span
          >Last update {new Date(session.updated).toISOString().slice(11, 19)} UTC</span
        >{/if}
      {#if updateWorker}<button
          onclick={() => {
            updateEnabled = true
            updateWorker?.postMessage('activate')
          }}>Update available · Reload</button
        >{/if}<span>{new Date(replay?.through ?? now).toISOString().slice(11, 19)} UTC</span><i
      ></i><button
        aria-label="Show keyboard shortcuts"
        title="Keyboard shortcuts"
        onclick={() => open('keys')}><Keyboard size={15} /></button
      >
    </div>
  </footer>
  <nav class="mobile-nav" aria-label="Primary">
    <button aria-current={destination === 'chart' ? 'page' : undefined}
      onclick={() => { mobileWatch = tradeDock = false; close() }}><ChartCandlestick />Chart</button>
    <button aria-current={destination === 'watch' ? 'page' : undefined} disabled={!!replay}
      onclick={() => { tradeDock = false; mobileWatch = true; close() }}><Star />Watchlist</button>
    <button aria-current={destination === 'markets' ? 'page' : undefined}
      onclick={() => open('markets')}><Search />Markets</button>
    <button aria-current={destination === 'draw' ? 'page' : undefined}
      onclick={() => { mobileWatch = false; open('tools') }}><PencilRuler />Draw</button>
    <button aria-current={destination === 'more' ? 'page' : undefined}
      aria-haspopup="dialog" aria-expanded={modal === 'more'}
      onclick={() => open('more')}><Ellipsis />More</button>
  </nav>
  {#if modal === 'more'}
    <div class="backdrop more-backdrop" transition:fade={{ duration: sheetDuration }}>
      <button class="dismiss" tabindex="-1" aria-label="Dismiss dialog" onclick={close}></button>
      <div class="dialog more-sheet" role="dialog" aria-modal="true" aria-label="More"
        bind:this={dialog} tabindex="-1" use:swipeDown
        transition:fly={{ y: 48, duration: sheetDuration, opacity: 1 }}>
        <div class="sheet-grip"></div>
        <header><h2>More</h2><button aria-label="Close" onclick={close}><X size={19} /></button></header>
        <div class="sheet-links">
          {#each mobileLinks as link}
            <button disabled={!!replay && link.liveOnly} data-testid={link.testId}
              class:current={link.command === 'trading' && tradeDock}
              onclick={() => {
                if (link.command === 'trading') mobileWatch = false
                if (link.command === 'strategies' || link.command === 'journal') tradeDock = false
                run(link.command)
              }}>
              <span><link.icon size={19} /></span>{link.label}
              {#if link.command === 'trading' && tradeDock}<Check size={17} />{:else}<ChevronRight size={17} />{/if}
            </button>
          {/each}
        </div>
      </div>
    </div>
  {/if}
  {#if nativeApp && nativeUpdates.notice && nativeUpdates.release && !modal && !toast && !replay}
    <div class="toast" role="status">
      <button onclick={() => {
        nativeUpdates.notice = false
        appGroup = 'Updates'
        void open('application')
      }}>Heartchart {nativeUpdates.release.version} · Review update</button>
      <button onclick={() => nativeUpdates.defer()}>Later</button>
    </div>
  {/if}
  {#if toast}<div class="toast" role="status">
      <Check size={14} />{toast}
    </div>{/if}
  {#if modal && modal !== 'more'}
    <div class="backdrop">
      <button
        class="dismiss"
        tabindex="-1"
        aria-label="Dismiss dialog"
        onclick={close}
      ></button>
      <div
        class="dialog"
        class:drawing-library-dialog={modal === 'drawingLibrary'}
        class:market-dialog={modal === 'markets'}
        class:wide-dialog={modal === 'settings' || modal === 'application' || modal === 'alerts' || modal === 'synthetics' || modal === 'analytics' || modal === 'compare' || modal === 'flow'}
        class:screener-dialog={modal === 'screener'}
        class:strategy-dialog={modal === 'strategies'}
        class:script-dialog={modal === 'scripts'}
        class:journal-dialog={modal === 'journal'}
        bind:this={dialog}
        tabindex="-1"
        role="dialog"
        aria-modal="true"
        aria-label={modal === 'drawingLibrary' ? 'All drawing tools' : modal}
      >
        {#if modal === 'markets'}{#await marketDialog then mod}{#if mod}<mod.default
                markets={session?.markets ?? []}
                stats={replay ? {} : (session?.stats ?? {})}
                {watch}
                {select}
                {recent}
                current={market}
                enabled={options.enabled}
                discovery={session?.discoveries ?? emptyDiscoveries}
                discover={() => session?.ensureDiscovery()}
                retry={(id) => session?.retryDiscovery(id)}
                openSettings={() => {
                  appGroup = 'Exchanges'
                  void open('application')
                }}
                loadSecondary={() => void session?.hub.ensureSecondary()}
                hub={session?.hub}
                toggle={toggleWatch}
                {close}
              />{/if}{/await}
        {:else if modal === 'indicators'}<StudyMenu
                {studies}
                scripts={pane.scripts} openScripts={() => openScript()} updateScripts={(rows) => (pane.scripts = rows)}
                synthetic={!!instrument?.synthetic}
                replay={!!replay}
                historyFlow={instrument?.exchange === 'binance'}
                analytics={!replay && instrument?.type === 'perp' && !instrument.synthetic ? () => open('analytics') : undefined}
                initialId={studyId}
                update={(s) => (pane.studies = s)}
                {close}
              />
        {:else}<div class="dialog-head">
            <h2>
              {{
                settings: 'Chart settings',
                keys: 'Keyboard shortcuts',
                clear: 'Clear drawings?',
                tools: 'Drawing tools',
                drawingLibrary: 'All drawing tools',
                layouts: 'Chart layout',
                objects: 'Drawing objects',
                palette: 'Command palette',
                application: 'Application settings',
                workspaces: 'Workspaces',
                alerts: 'Alert manager',
                screener: 'Market screener',
                synthetics: 'Synthetic instruments',
                profile: 'Volume profile',
                compare: 'Compare instruments',
                flow: 'Order flow & footprint',
                analytics: 'Market analytics',
                strategies: 'Strategy tester',
                scripts: 'Heartchart Script',
                journal: 'Trading journal',
              }[modal]}
            </h2>
            <button class="icon-btn" aria-label="Close" onclick={close}
              ><X size={18} /></button
            >
          </div>
          {#if modal === 'drawingLibrary'}<DrawingLibrary select={draw} />
          {:else if modal === 'analytics'}{#await analyticsDialog then module}{#if module}<module.default
            {instrument} {stats} hub={session?.hub} settings={pane.analytics ?? {}}
            update={(settings) => (pane.analytics = settings)}
          />{/if}{/await}
          {:else if modal === 'scripts'}{#await scriptDialog then module}{#if module}<module.default
              instances={pane.scripts ?? []} update={(rows) => (pane.scripts = rows)} initialId={scriptId}
              chartName={(instrument?.display ?? marketLabel(market)) + ' · ' + interval} replay={!!replay}
              previewData={() => view?.scriptData() ?? { bars: [], context: {} }} hub={session?.hub} backtest={backtestScript}
            />{/if}{/await}
          {:else if modal === 'strategies'}{#await strategyDialog then module}{#if module}<module.default
              desk={tradingDesk} {instrument} hub={session?.hub} {close} script={strategyScript}
            />{/if}{/await}
          {:else if modal === 'journal'}{#await journalDialog then module}{#if module}<module.default
              desk={tradingDesk} hub={session?.hub}
            />{/if}{/await}
          {:else if modal === 'profile'}<ProfileSettings value={pane.profile ?? defaultProfile}
            update={(settings) => (pane.profile = settings)}
            suite={pane.profiles ?? defaultProfileSuite}
            updateSuite={(profiles) => (pane.profiles = profiles)}
            footprint={pane.footprint ?? defaultFootprint}
            updateFootprint={(footprint) => (pane.footprint = footprint)}
            lastTimestamp={bars[pane.id]?.timestamp}
            addAnchor={(anchor) => {
              const suite = pane.profiles ?? defaultProfileSuite
              pane.profiles = {
                ...suite,
                anchored: [
                  ...suite.anchored,
                  {
                    id: crypto.randomUUID(), anchor, bins: suite.session.bins,
                    area: suite.session.area, opacity: 55, color: '#8daacc',
                    areaColor: '#a995f0', pocColor: '#f4bb75', visible: true,
                    developing: true, width: 100, label: '',
                  },
                ],
              }
            }}
            pick={() => { close(); view?.pickProfile() }} />
          {:else if modal === 'flow'}{#if replay}<p class="empty-text">Order flow is live-only and is disabled during replay. Live trade and book observations cannot be reconstructed for a past cursor.</p>{:else if instrument && session}<OrderFlowPanel
            hub={session.hub}
            market={market}
            {instrument}
            {interval}
            exchange={instrument.exchange}
          />{:else}<p class="empty-text">Select an instrument to inspect order flow.</p>{/if}
          {:else if modal === 'compare'}{#if instrument}<ComparisonSettings
            specs={pane.comparisons ?? []}
            update={(comparisons: ComparisonSpec[]) => (pane.comparisons = comparisons)}
            markets={session?.markets ?? []}
            primary={instrument}
          />{:else}<p class="empty-text">Select an instrument to compare.</p>{/if}
          {:else if modal === 'synthetics'}{#await syntheticDialog then module}{#if module}<module.default
            markets={session?.markets ?? []} definitions={synthetics} hub={session?.hub} current={market}
            create={createSynthetic} {select} remove={removeSynthetic} inUse={workspaceMarkets}
          />{/if}{/await}
          {:else if modal === 'screener'}{#await screenerDialog then module}{#if module}<module.default
            markets={session?.markets ?? []} stats={session?.stats ?? {}} {lists}
            activeList={listId} hub={session?.hub} {select} addToList={addToWatchlist}
          />{/if}{/await}
          {:else if modal === 'alerts'}{#await alertDialog then module}{#if module}<module.default
            rules={alerts} history={alertHistory} markets={session?.markets ?? []}
            current={alertMarket} level={alertLevel}
            sound={alertSound} notifications={alertNotifications} permission={notificationPermission}
            saveRule={saveAlert} remove={removeAlert} toggle={(rule) => saveAlert({ ...rule, enabled: !rule.enabled, created: Date.now() })}
            setSound={configureAlertSound} requestNotifications={configureAlertNotifications}
          />{/if}{/await}
          {:else if modal === 'settings'}<ChartSettings
              value={appearance}
              charting={pane.charting ?? defaultCharting}
              updateCharting={(value) => {
                if (!chartTypeAllowed(value.type)) return
                if (pane.charting?.type !== value.type) {
                  // Switching to a time-based native type must also reset the
                  // legacy candle/line/area mode so the two stay consistent.
                  if (value.type === 'candles' || value.type === 'line' || value.type === 'area')
                    pane.appearance = { ...appearance, mode: value.type }
                }
                pane.charting = value
              }}
              update={(v) => {
                if (
                  v.volume &&
                  !appearance.volume &&
                  !studies.some((s) => s.name === 'VOL')
                )
                  pane.studies = [...studies, clone(defaults[1])]
                pane.appearance = v
              }}
              fit={() => view?.autoScale()}
            />
          {:else if modal === 'application' || modal === 'keys'}{#await appDialog then module}{#if module}<module.default
                  {options}
                  update={(v) => (options = v)}
                  {keys}
                  updateKeys={(v) => (keys = v)}
                  markets={session?.markets ?? []}
                  {customTimeframes}
                  workspaces={named}
                  openWorkspaces={() => open('workspaces')}
                  status={feedLabel}
                  updated={session?.updated ?? 0}
                  initial={appGroup}
                  states={session?.states ?? emptyStates}
                  discovery={session?.discoveries ?? emptyDiscoveries}
                  onExchange={setExchange}
                  onDefaultExchange={setDefaultExchange}
                  onReconnect={(id) => session?.reconnect(id)}
                  onReconnectAll={() => session?.reconnectAll()}
                  hub={session?.hub}
                  updateBlocked={!!replay || replayPicking}
                  updating={nativeUpdateBusy}
                  updateBusy={(busy) => (nativeUpdateBusy = busy)}
                  worker={updateWorker
                    ? () => {
                        updateEnabled = true
                        updateWorker?.postMessage('activate')
                      }
                    : undefined}
                />
              {/if}{/await}{:else if modal === 'palette'}<CommandPalette
              {run}
              {keys}
            />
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
                      maximized = false
                      for (const p of desk.panes.slice(
                        paneCount(k),
                        paneCount(desk.layout),
                      ))
                        p.viewport = views[p.id]?.captureViewport()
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
                          for (const p of desk.panes) p.market = market
                        if (key === 'linkTime')
                          for (const p of desk.panes) p.interval = interval
                      }
                    }}
                  /></label
                >{/each}
            </div>
          {:else if modal === 'clear'}<div class="confirm">
              <p>
                Remove all drawings from the {instrument?.display ??
                  marketLabel(market)} chart? You can undo this change.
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
              <button class="browse-all-drawings" onclick={() => open('drawingLibrary')}>
                <PencilRuler size={16} />Browse all {drawingToolCount} drawing tools
              </button>
              <DrawingTools
                active={activeTool}
                {lastTools}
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

<style>
  .drawing-library-dialog { width: min(720px, 96vw); }
  .browse-drawings small { color: var(--purple); font-size: 11px; font-variant-numeric: tabular-nums; }
  .browse-all-drawings { display: flex; align-items: center; gap: 8px; width: 100%; padding: 12px;
    margin-bottom: 8px; color: var(--purple); background: var(--purple-bg); border-radius: 6px; }
  @media (max-width: 700px) { .browse-drawings { display: none; } }
  .timeframe-editor { display: grid; grid-template-columns: minmax(45px, 1fr) minmax(65px, 1.2fr) auto; gap: 4px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--edge); }
  .timeframe-editor label, .timeframe-editor small { grid-column: 1 / -1; }
  .timeframe-editor input, .timeframe-editor select { min-width: 0; background: var(--panel); color: inherit; border: 1px solid var(--edge); border-radius: 4px; padding-inline: 4px; }
  .timeframe-library { margin-top: 6px; max-height: 108px; overflow: auto; }
  .timeframe-library summary { cursor: pointer; }
  .timeframe-library span { display: inline-flex; align-items: center; gap: 3px; margin-inline-end: 5px; }
  .timeframe-library button { padding: 2px; }
  .screen-navigation { display: inline-flex; gap: 5px; align-items: center; padding: 5px 8px; }
  .trade-navigation.active { color: var(--purple); background: var(--purple-bg); border-radius: 4px; }
  .trading-dock { position: relative; flex: none; display: flex; flex-direction: column; height: var(--dock-height); min-height: 180px; max-height: 78dvh; border-top: 1px solid var(--edge); background: var(--panel); }
  .dock-resize { position: absolute; inset-inline: 0; top: -3px; height: 6px; z-index: 4; padding: 0; cursor: ns-resize; background: transparent; }
  .dock-resize:hover, .dock-resize:focus-visible { background: color-mix(in srgb, var(--purple) 45%, transparent); }
  .strategy-dialog { width: min(1180px, 96vw); max-height: min(94dvh, 980px); }
  .script-dialog { width: min(1100px, 96vw); max-height: min(94dvh, 980px); display: flex; flex-direction: column; overflow: hidden; }
  @media (max-width: 720px) {
    .script-dialog { width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; }
    .script-toggle span { display: none; }
  }
  .journal-dialog { width: min(1120px, 96vw); max-height: min(94dvh, 960px); }
  @media (max-width: 700px) {
    .trading-dock { position: fixed; inset: 0; z-index: 40; height: 100dvh; max-height: none; border-top: 0; }
    .dock-resize { display: none; }
    .strategy-dialog, .journal-dialog { width: 100%; max-height: 92dvh; }
  }
  .screener-dialog { width: min(1150px, 96vw); max-height: min(92dvh, 960px); }
  @media (max-width: 700px) {
    .screen-navigation, .replay-toggle span, .alert-toggle span { display: none; }
    .screener-dialog { width: 100%; }
  }
</style>
