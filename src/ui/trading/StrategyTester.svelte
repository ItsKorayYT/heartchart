<script lang="ts">
  /**
   * Strategy tester dialog content: data loading, strategy library, visual
   * builder, backtest run and saved results.
   *
   * Mount contract (from App.svelte):
   *   <StrategyTester desk={tradingDesk} instrument={instrument} hub={session?.hub} close={close} />
   *
   * Candles come only from the passed hub, page by page; nothing is fetched from
   * anywhere else and no bar is ever interpolated. Funding is simulated only when
   * the hub can serve verified historical funding points for a perpetual market.
   */
  import { onDestroy, tick, untrack } from 'svelte'
  import {
    createBacktestClient,
    isBacktestSupported,
    runBacktest,
  } from '../../lib/backtest'
  import type {
    BacktestOptions,
    BacktestProgress,
    BacktestResult,
    StrategyConfig,
  } from '../../lib/backtest'
  import {
    cloneGroup,
    cloneSession,
    createStrategy,
    parseSavedBacktestRuns,
    parseStrategies,
    presetStrategy,
    savedRunToResult,
    strategyPresets,
    tradesToCsv,
    trimBacktestResult,
    validateStrategy,
  } from '../../lib/backtest/strategies'
  import type { SavedBacktestRun } from '../../lib/backtest/strategies'
  import type { ExchangeHub } from '../../lib/exchanges/hub'
  import type { Instrument } from '../../lib/exchanges/types'
  import { durationMs, intervals, mergeCandles } from '../../lib/market'
  import type { Candle, Interval } from '../../lib/market'
  import { download, read, save } from '../../lib/storage'
  import { instrumentSnapshot, maxSavedRuns, storageKeys } from '../../lib/trading/store'
  import { accountCurrencies, simulationEngineVersion } from '../../lib/trading/types'
  import type { AccountCurrency, FundingPoint } from '../../lib/trading/types'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import { dateTimeLabel, money, signedMoney, signedPct } from './format'
  import BacktestReport from './BacktestReport.svelte'
  import StrategyBuilder from './StrategyBuilder.svelte'
  import { withParameters, type ParameterValue } from '../../lib/backtest/optimizer'
  import { loadRequestedSeries } from '../../lib/script/market-requests'
  import { compile, runtimeVersion } from '../../lib/script/compiler'
  import { scriptConfig, usesShorts, type ScriptBacktestSource } from '../../lib/script/backtest'
  import type { ScriptInstance } from '../../lib/script/library'
  import { limits } from '../../lib/script/syntax'
  import { candleEnd } from '../../lib/replay'
  import { supportsVolume } from '../../lib/exchanges/types'

  let {
    desk,
    instrument,
    hub,
    close,
    script,
  }: {
    desk: TradingDesk
    instrument?: Instrument
    hub?: ExchangeHub
    close: () => void
    script?: ScriptInstance
  } = $props()
  const scriptSource = untrack((): ScriptBacktestSource | undefined => script && ({ documentId: script.documentId,
    version: script.version.id, source: script.version.source, inputs: { ...script.inputs } }))
  const scriptProgram = scriptSource ? compile(scriptSource.source) : undefined
  const scriptSettings = scriptProgram?.strategy
  let scriptInputs = $state(scriptSource ? { ...scriptSource.inputs } : {})

  // -- constants ------------------------------------------------------------

  /** Hard cap on loaded bars; the UI states the cap rather than silently cutting. */
  const maxBars = scriptSource ? limits.bars : 60_000
  /** Rows requested per provider page. Smaller providers return their own page size. */
  const pageLimit = 1_000
  const monthMs = 30.4375 * 86_400_000
  const rangePresets = ['3M', '6M', '1Y', '2Y', 'all', 'custom'] as const
  type RangePreset = (typeof rangePresets)[number]
  const rangePresetLabels: Record<RangePreset, string> = {
    '3M': '3 months',
    '6M': '6 months',
    '1Y': '1 year',
    '2Y': '2 years',
    all: 'All history',
    custom: 'Custom dates',
  }
  const phaseLabels: Record<BacktestProgress['phase'], string> = {
    preparing: 'Preparing',
    indicators: 'Indicators',
    simulating: 'Simulating',
    finalising: 'Finalising',
  }

  // -- defaults from the trading desk (read-only) ---------------------------

  const initial = untrack(() => {
    const account = desk.activeAccount()
    const preferences = desk.preferences
    const config = account?.state.config ?? preferences.defaultConfig
    return {
      accountName: account?.name ?? 'Trading preferences',
      currency: (account?.currency ?? preferences.defaultCurrency) as AccountCurrency,
      startingCapital:
        account?.startingBalance && account.startingBalance > 0
          ? account.startingBalance
          : preferences.defaultBalance,
      makerFeeBps: config.makerFeeBps,
      takerFeeBps: config.takerFeeBps,
      slippageBps: config.slippageBps,
      maintenanceMarginRate: config.maintenanceMarginRate,
    }
  })

  const activeAccount = $derived(desk.activeAccount())

  // -- strategy library -----------------------------------------------------

  const storedStrategies = untrack(() => parseStrategies(read<unknown>(storageKeys.strategies, [])))
  let strategies = $state<StrategyConfig[]>(storedStrategies)
  let draft = $state<StrategyConfig>(
    scriptSource ? scriptConfig(scriptSource, scriptProgram) : storedStrategies.length > 0 ? editableCopy(storedStrategies[0]) : createStrategy(),
  )
  let presetId = $state(strategyPresets[0]?.id ?? '')

  function editableCopy(strategy: StrategyConfig): StrategyConfig {
    return {
      ...strategy,
      entry: cloneGroup(strategy.entry),
      exit: cloneGroup(strategy.exit),
      shortEntry: strategy.shortEntry && cloneGroup(strategy.shortEntry),
      shortExit: strategy.shortExit && cloneGroup(strategy.shortExit),
      positionSizing: { ...strategy.positionSizing },
      session: cloneSession(strategy.session),
    }
  }

  function persistStrategies(next: StrategyConfig[]) {
    strategies = next
    save(storageKeys.strategies, next)
  }

  function saveCurrentStrategy() {
    const next = { ...draft, updatedAt: Date.now() }
    const exists = strategies.some((strategy) => strategy.id === next.id)
    persistStrategies(
      exists
        ? strategies.map((strategy) => (strategy.id === next.id ? next : strategy))
        : [next, ...strategies],
    )
    draft = next
    flash('Strategy saved.')
  }

  function newStrategy() {
    const strategy = createStrategy()
    persistStrategies([strategy, ...strategies])
    draft = editableCopy(strategy)
    tab = 'builder'
  }

  function editStrategy(strategy: StrategyConfig) {
    draft = editableCopy(strategy)
    tab = 'builder'
  }

  function duplicateStrategy(strategy: StrategyConfig) {
    const copy = editableCopy(strategy)
    copy.id = crypto.randomUUID()
    copy.name = `${strategy.name} copy`
    copy.createdAt = Date.now()
    copy.updatedAt = copy.createdAt
    persistStrategies([copy, ...strategies])
    draft = editableCopy(copy)
    tab = 'builder'
  }

  function deleteStrategy(strategy: StrategyConfig) {
    if (!confirm(`Delete the saved strategy "${strategy.name}"?`)) return
    const next = strategies.filter((entry) => entry.id !== strategy.id)
    persistStrategies(next)
    if (draft.id === strategy.id) draft = next.length ? editableCopy(next[0]) : createStrategy()
  }

  function loadPreset(id: string) {
    const preset = presetStrategy(id)
    if (!preset) return
    draft = preset
    tab = 'builder'
    flash(`Loaded "${preset.name}" into the builder — Save to keep it.`)
  }

  // -- tabs / transient status ---------------------------------------------

  let tab = $state<'builder' | 'results' | 'saved' | 'research'>('builder')
  let researchDialog = $state.raw<Promise<typeof import('./StrategyResearch.svelte')>>()
  let flashMessage = $state('')
  let flashTimer: ReturnType<typeof setTimeout> | undefined
  function flash(message: string) {
    flashMessage = message
    if (flashTimer) clearTimeout(flashTimer)
    flashTimer = setTimeout(() => (flashMessage = ''), 4000)
  }

  // -- data selection -------------------------------------------------------

  function defaultInterval(market: Instrument | undefined): Interval {
    const frames = market?.timeframes?.length ? market.timeframes : intervals
    const preferred: Interval[] = ['1h', '4h', '1d']
    return preferred.find((frame) => frames.includes(frame)) ?? frames[0] ?? '1h'
  }

  const timeframeOptions = $derived(
    instrument?.timeframes?.length ? instrument.timeframes : intervals,
  )

  let interval = $state<Interval>(untrack(() => defaultInterval(instrument)))
  let rangePreset = $state<RangePreset>('1Y')
  let customFrom = $state('')
  let customTo = $state('')
  let startingCapital = $state(scriptSettings?.capital ?? initial.startingCapital)
  let currency = $state<AccountCurrency>(initial.currency)
  let makerFeeBps = $state(scriptSettings?.feeBps ?? initial.makerFeeBps)
  let takerFeeBps = $state(scriptSettings?.feeBps ?? initial.takerFeeBps)
  let slippageBps = $state(scriptSettings?.slippageBps ?? initial.slippageBps)
  let maintenanceMarginRate = $state(initial.maintenanceMarginRate)
  let fundingEnabled = $state(false)

  const intervalMs = $derived(durationMs(interval))
  const rangeBounds = $derived.by((): { from: number; to: number; error: string } => {
    const now = Date.now()
    if (rangePreset === 'custom') {
      const from = parseDateInput(customFrom, false)
      const to = parseDateInput(customTo, true)
      if (from === undefined || to === undefined)
        return { from: Number.NaN, to: Number.NaN, error: 'Choose both a start and an end date.' }
      if (!(from < to))
        return { from, to, error: 'The start date must be before the end date.' }
      return { from, to, error: '' }
    }
    if (rangePreset === 'all') return { from: 0, to: now, error: '' }
    const months = rangePreset === '3M' ? 3 : rangePreset === '6M' ? 6 : rangePreset === '1Y' ? 12 : 24
    return { from: now - months * monthMs, to: now, error: '' }
  })
  const effectiveBounds = $derived.by((): { from: number; to: number; error: string } => {
    const bounds = rangeBounds
    if (bounds.error) return bounds
    if (!Number.isFinite(bounds.from) || !Number.isFinite(bounds.to))
      return { from: Number.NaN, to: Number.NaN, error: 'The date range is invalid.' }
    // The bar cap defines the oldest useful bar, so a request never exceeds it.
    const oldest = Math.max(bounds.from, bounds.to - intervalMs * maxBars)
    return { from: oldest, to: bounds.to, error: '' }
  })
  const rangeLabel = $derived(
    effectiveBounds.error
      ? effectiveBounds.error
      : `${new Date(effectiveBounds.from).toISOString().slice(0, 10)} → ${new Date(effectiveBounds.to).toISOString().slice(0, 10)} UTC`,
  )
  /** True when the selected range needs more than the bar cap from its oldest end. */
  const rangeCapped = $derived(
    !rangeBounds.error &&
      Number.isFinite(rangeBounds.from) &&
      Number.isFinite(effectiveBounds.from) &&
      rangeBounds.from < effectiveBounds.from,
  )
  const rangeNotice = $derived(
    rangeCapped
      ? `The 60,000-bar cap keeps the most recent bars only; the oldest bars in this range are not loaded.`
      : '',
  )
  const dataKey = $derived(
    `${instrument?.key ?? ''}|${interval}|${effectiveBounds.from}|${effectiveBounds.to}`,
  )

  // -- loaded history -------------------------------------------------------

  let bars = $state<Candle[]>([])
  let barsDataKey = $state('')
  let loadState = $state<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  let loadLoaded = $state(0)
  let loadPages = $state(0)
  let loadError = $state('')
  let loadNotice = $state('')
  let loadController: AbortController | undefined
  let fundingPoints = $state<FundingPoint[]>([])
  let fundingState = $state<'off' | 'loading' | 'loaded' | 'unavailable'>('off')
  let fundingController: AbortController | undefined

  const dataFresh = $derived(loadState === 'loaded' && barsDataKey === dataKey)
  const barSummary = $derived.by(() => {
    if (!bars.length) return ''
    const first = new Date(bars[0].timestamp).toISOString().slice(0, 10)
    const last = new Date(bars[bars.length - 1].timestamp).toISOString().slice(0, 10)
    return `${bars.length.toLocaleString('en-US')} bars · ${first} → ${last} UTC`
  })

  const fundingSupported = $derived(
    !!instrument &&
      instrument.type === 'perp' &&
      !!hub?.supportsAnalytics?.(instrument.key, 'funding'),
  )

  function parseDateInput(value: string, endOfDay: boolean): number | undefined {
    if (!value) return undefined
    const timestamp = Date.parse(`${value}T00:00:00Z`)
    if (!Number.isFinite(timestamp)) return undefined
    return endOfDay ? timestamp + 86_400_000 - 1 : timestamp
  }

  function isAbortError(error: unknown) {
    return !!error && typeof error === 'object' && 'name' in error && (error as Error).name === 'AbortError'
  }

  function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error)
  }

  /** Loads history page by page, oldest request cursor first, never inventing bars. */
  async function loadHistory() {
    if (!instrument || !hub || loadState === 'loading') return
    const bounds = effectiveBounds
    if (bounds.error) {
      loadError = bounds.error
      loadState = 'error'
      return
    }
    loadController?.abort()
    const controller = new AbortController()
    loadController = controller
    loadState = 'loading'
    loadLoaded = 0
    loadPages = 0
    loadError = ''
    loadNotice = ''
    const step = Math.max(1, durationMs(interval))
    const keyAtStart = dataKey
    let collected: Candle[] = []
    let capped = false
    let cursor = bounds.from
    try {
      for (let pageIndex = 0; pageIndex < 400; pageIndex += 1) {
        const page = await hub.candles(
          instrument.key,
          interval,
          cursor,
          bounds.to,
          pageLimit,
          controller.signal,
        )
        if (controller.signal.aborted) return
        if (!page.candles.length) break
        collected = mergeCandles(collected, page.candles)
        loadLoaded = collected.length
        loadPages = pageIndex + 1
        if (collected.length >= maxBars) {
          capped = true
          break
        }
        if (!page.hasMore) break
        const newest = page.candles.reduce(
          (highest, bar) => (bar.timestamp > highest ? bar.timestamp : highest),
          0,
        )
        const nextCursor = newest + step
        // No progress means the provider is ignoring the start cursor; stop rather
        // than loop forever or duplicate a page.
        if (!(nextCursor > cursor)) break
        if (nextCursor > bounds.to) break
        cursor = nextCursor
      }
      if (controller.signal.aborted) return
      let loaded = collected.filter(
        (bar) => bar.timestamp >= bounds.from && bar.timestamp <= bounds.to,
      )
      if (loaded.length > maxBars) {
        loaded = loaded.slice(loaded.length - maxBars)
        capped = true
      }
      bars = loaded
      barsDataKey = keyAtStart
      loadState = 'loaded'
      if (!loaded.length) {
        loadNotice = 'The data provider returned no candles for this market, timeframe and range.'
      } else if (capped) {
        loadNotice = `Capped at ${maxBars.toLocaleString('en-US')} bars; ${loaded.length.toLocaleString('en-US')} most recent bars were kept.`
      } else if (loaded[0].timestamp > bounds.from + step * 2) {
        loadNotice = `The provider only returned history from ${new Date(loaded[0].timestamp).toISOString().slice(0, 10)}; earlier bars are not available.`
      }
      await loadFunding(controller.signal, bounds)
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        loadState = bars.length ? 'loaded' : 'idle'
        loadNotice = 'History loading cancelled.'
      } else {
        loadState = 'error'
        loadError = errorMessage(error)
      }
    } finally {
      if (loadController === controller) loadController = undefined
    }
  }

  function cancelLoad() {
    loadController?.abort()
  }

  /**
   * Optional funding. Only verified historical funding points served by a public
   * hub method are used; if none are available, funding stays off instead of
   * being estimated.
   */
  async function loadFunding(signal: AbortSignal, bounds: { from: number; to: number }) {
    if (!fundingEnabled) {
      fundingPoints = []
      fundingState = 'off'
      return
    }
    if (!fundingSupported || !instrument || !hub) {
      fundingState = 'unavailable'
      return
    }
    fundingState = 'loading'
    try {
      const points = await hub.analyticsHistory(
        instrument.key,
        'funding',
        { start: bounds.from, end: bounds.to },
        signal,
      )
      if (signal.aborted) return
      const verified = points
        .filter((point) => Number.isFinite(point.timestamp) && Number.isFinite(point.value))
        .map((point) => ({ time: point.timestamp, rate: point.value, source: 'historical' as const }))
      fundingPoints = verified
      fundingState = verified.length ? 'loaded' : 'unavailable'
    } catch {
      fundingPoints = []
      fundingState = 'unavailable'
    }
  }

  function toggleFunding(enabled: boolean) {
    fundingEnabled = enabled
    fundingController?.abort()
    if (!enabled) {
      fundingPoints = []
      fundingState = 'off'
      return
    }
    if (!dataFresh) {
      fundingState = fundingSupported ? 'off' : 'unavailable'
      return
    }
    if (!fundingSupported || !hub || !instrument) {
      fundingPoints = []
      fundingState = 'unavailable'
      return
    }
    const controller = new AbortController()
    fundingController = controller
    void loadFunding(controller.signal, effectiveBounds)
  }

  // -- validation / run -----------------------------------------------------

  let running = $state(false)
  let progress = $state<BacktestProgress | undefined>()
  let result = $state<BacktestResult | undefined>()
  let resultBars = $state<Candle[]>([])
  let resultLabel = $state('')
  let runError = $state('')
  let runNotice = $state('')
  let workerFailed = $state(false)
  let mainThreadOnly = $state(false)
  let client: ReturnType<typeof createBacktestClient> | undefined
  let runAbort: AbortController | undefined

  const validation = $derived(
    validateStrategy(draft, {
      maxLeverage: instrument?.maxLeverage ?? 100,
      spot: instrument?.type === 'spot',
    }),
  )

  const canRun = $derived(
    (scriptProgram ? !(instrument?.type === 'spot' && usesShorts(scriptProgram)) : validation.ok) &&
      dataFresh &&
      bars.length >= 2 &&
      !running &&
      !!instrument &&
      !!hub &&
      !effectiveBounds.error,
  )

  const runDisabledReason = $derived.by(() => {
    if (running) return 'A backtest is already running.'
    if (!instrument || !hub) return 'Connect a chart market to load history.'
    if (effectiveBounds.error) return effectiveBounds.error
    if (scriptProgram && instrument.type === 'spot' && usesShorts(scriptProgram)) return 'Short entries require a derivative market.'
    if (!scriptProgram && !validation.ok) return 'Fix the strategy validation errors first.'
    if (loadState === 'loading') return 'History is still loading.'
    if (!dataFresh) return 'Load history for the selected timeframe and range.'
    if (bars.length < 2) return 'At least two candles are required.'
    return ''
  })

  const progressPercent = $derived(
    progress && progress.total > 0
      ? Math.max(0, Math.min(100, (progress.completed / progress.total) * 100))
      : 0,
  )
  const progressLabel = $derived(
    progress
      ? `${phaseLabels[progress.phase]} · ${progressPercent.toFixed(0)}% · ${progress.message}`
      : '',
  )

  function buildOptions(): BacktestOptions | undefined {
    if (!instrument) return undefined
    const cutoff = Date.now()
    return {
      instrument: instrumentSnapshot(instrument),
      interval,
      bars: scriptSource ? bars.filter((bar) => candleEnd(bar.timestamp, interval) <= cutoff) : bars,
      ...(scriptSource ? { script: { ...scriptSource, inputs: scriptInputs }, scriptVolumeAvailable: supportsVolume(instrument) } : {}),
      config: draft,
      startingCapital,
      currency,
      fees: { makerFeeBps, takerFeeBps },
      slippageBps,
      maintenanceMarginRate,
      ...(fundingEnabled && fundingPoints.length > 0 ? { funding: fundingPoints } : {}),
      from: Number.isFinite(effectiveBounds.from) ? effectiveBounds.from : undefined,
      to: Number.isFinite(effectiveBounds.to) ? effectiveBounds.to : undefined,
    }
  }

  async function attachRequested(options: BacktestOptions, signal: AbortSignal) {
    if (scriptProgram?.requests.length) options.scriptRequested = await loadRequestedSeries(hub, scriptProgram.requests,
      options.instrument.key, options.interval, options.bars, Date.now(), signal)
    signal.throwIfAborted()
    return options
  }
  async function prepareResearch(signal: AbortSignal) {
    if (!dataFresh) return undefined
    const options = buildOptions()
    return options ? $state.snapshot(await attachRequested(options, signal)) : undefined
  }
  function applyResearch(values: Record<string, ParameterValue>) {
    const options = buildOptions()
    if (!options) throw Error('Load current market history.')
    const next = withParameters($state.snapshot(options), values)
    if (next.script) scriptInputs = next.script.inputs
    else draft = next.config
  }
  function openResearch() {
    researchDialog ??= import('./StrategyResearch.svelte')
    tab = 'research'
  }

  function finishRun(outcome: BacktestResult) {
    // A refused configuration is not a completed run: it must never be presented
    // or saved as one, and it must never look like "the strategy had no signals".
    if (outcome.status === 'invalid') {
      result = undefined
      resultLabel = ''
      runError = outcome.invalidReason ?? 'This configuration cannot be simulated.'
      tab = 'builder'
      return
    }
    runError = ''
    result = outcome
    resultLabel = ''
    const from = outcome.from
    const to = outcome.to
    resultBars = bars.filter((bar) => bar.timestamp >= from && bar.timestamp <= to)
    tab = 'results'
  }

  /** The report shows entry/exit rules only for the strategy that produced it. */
  const resultStrategy = $derived(
    result && !result.script && result.strategyId === draft.id ? draft : undefined,
  )

  async function runOnMainThread(options: BacktestOptions): Promise<BacktestResult | undefined> {
    const controller = new AbortController()
    runAbort = controller
    progress = {
      phase: 'preparing',
      completed: 0,
      total: 1,
      message: 'Running on the main thread',
    }
    // Let the progress bar paint before the synchronous simulation starts.
    await tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    try {
      return runBacktest(options, {
        signal: controller.signal,
        onProgress: (next) => (progress = next),
      })
    } catch (error) {
      if (isAbortError(error)) {
        runNotice = 'Backtest cancelled.'
        return undefined
      }
      runError = errorMessage(error)
      return undefined
    } finally {
      runAbort = undefined
    }
  }

  async function runInWorker(options: BacktestOptions): Promise<BacktestResult | undefined> {
    if (!isBacktestSupported()) {
      if (scriptSource) { runError = 'Heartchart Script requires a Web Worker.'; return }
      mainThreadOnly = true
      runNotice = 'Web Workers are unavailable here, so the backtest runs on the main thread.'
      return runOnMainThread(options)
    }
    client ??= createBacktestClient()
    try {
      return await client.run($state.snapshot(options), (next) => (progress = next))
    } catch (error) {
      if (isAbortError(error)) {
        runNotice = 'Backtest cancelled.'
        return undefined
      }
      const message = errorMessage(error)
      if (!scriptSource && /worker/i.test(message) && /not available|unsupported|failed/i.test(message)) {
        mainThreadOnly = true
        runNotice = 'The backtest worker could not start; the run continues on the main thread.'
        return runOnMainThread(options)
      }
      runError = message
      workerFailed = true
      return undefined
    }
  }

  async function runStrategy(notice = '') {
    if (!canRun) return
    const options = buildOptions()
    if (!options) return
    running = true
    runError = ''
    runNotice = notice
    progress = { phase: 'preparing', completed: 0, total: 1, message: 'Starting backtest' }
    try {
      if (scriptProgram?.requests.length) {
        const controller = new AbortController()
        runAbort = controller
        progress = { phase: 'preparing', completed: 0, total: 1, message: 'Loading requested market histories' }
        try {
          await attachRequested(options, controller.signal)
        } catch (error) {
          if (!controller.signal.aborted) runError = errorMessage(error)
          return
        } finally { runAbort = undefined }
      }
      const outcome = mainThreadOnly
        ? await runOnMainThread(options)
        : await runInWorker(options)
      if (outcome) finishRun(outcome)
    } finally {
      running = false
      progress = undefined
    }
  }

  async function runOnMainThreadNow() {
    if (!canRun) return
    const options = buildOptions()
    if (!options) return
    mainThreadOnly = true
    running = true
    runError = ''
    progress = { phase: 'preparing', completed: 0, total: 1, message: 'Starting backtest' }
    try {
      const outcome = await runOnMainThread(options)
      if (outcome) finishRun(outcome)
    } finally {
      running = false
      progress = undefined
    }
  }

  function cancelRun() {
    if (scriptSource) client?.terminate()
    else client?.cancel()
    runAbort?.abort()
  }

  // -- saved runs -----------------------------------------------------------

  const storedRuns = untrack(() => parseSavedBacktestRuns(read<unknown>(storageKeys.backtestRuns, [])))
  let savedRuns = $state<SavedBacktestRun[]>(storedRuns)
  let compareIds = $state<string[]>([])

  function persistRuns(next: SavedBacktestRun[]) {
    savedRuns = next
    save(storageKeys.backtestRuns, next)
  }

  function saveResult() {
    if (!result) return
    const trimmed = trimBacktestResult(result)
    persistRuns([trimmed, ...savedRuns.filter((run) => run.id !== trimmed.id)].slice(0, maxSavedRuns))
    flash('Result saved to local storage.')
  }

  function openSavedRun(run: SavedBacktestRun) {
    result = savedRunToResult(run)
    resultBars = []
    resultLabel = `Saved ${dateTimeLabel(run.createdAt)}`
    tab = 'results'
  }

  function strategyForRun(run: SavedBacktestRun) {
    return strategies.find((entry) => entry.id === run.strategyId)
  }

  /** True for runs written by an older simulation engine. */
  function isLegacyRun(run: SavedBacktestRun) {
    return (run.engineVersion ?? 1) < simulationEngineVersion
  }

  /**
   * Reruns a saved strategy with the current engine.
   *
   * The saved run does not store its own candle range or capital, so this runs
   * the strategy on the current chart and says so instead of pretending it is a
   * byte-identical reproduction.
   */
  async function rerunSavedRun(run: SavedBacktestRun) {
    const strategy = strategyForRun(run)
    if (!strategy) return
    draft = editableCopy(strategy)
    tab = 'builder'
    const target = instrument?.display ?? 'the current chart'
    const mismatch =
      run.instrumentDisplay && run.instrumentDisplay !== target
        ? ` The saved run used ${run.instrumentDisplay}.`
        : ''
    await runStrategy(
      `Rerunning "${strategy.name}" with the corrected engine v${simulationEngineVersion} on ${target}.${mismatch}`,
    )
  }

  function deleteSavedRun(run: SavedBacktestRun) {
    if (!confirm(`Delete the saved backtest "${run.strategyName}"?`)) return
    persistRuns(savedRuns.filter((entry) => entry.id !== run.id))
    compareIds = compareIds.filter((id) => id !== run.id)
  }

  function toggleCompare(id: string) {
    const active = compareIds.includes(id)
    compareIds = active
      ? compareIds.filter((entry) => entry !== id)
      : [...compareIds, id].slice(0, 4)
  }

  const comparedRuns = $derived(
    compareIds
      .map((id) => savedRuns.find((run) => run.id === id))
      .filter((run): run is SavedBacktestRun => !!run),
  )

  const compareRows: { label: string; value: (run: SavedBacktestRun) => string }[] = [
    { label: 'Net profit', value: (run) => signedMoney(run.metrics.netProfit, run.currency) },
    { label: 'Return', value: (run) => signedPct(run.metrics.returnPct) },
    { label: 'Trades', value: (run) => String(run.metrics.totalTrades) },
    { label: 'Win rate', value: (run) => `${run.metrics.winRate.toFixed(1)}%` },
    {
      label: 'Profit factor',
      value: (run) =>
        run.metrics.profitFactorNoLoss || run.metrics.profitFactor >= 999
          ? '∞'
          : run.metrics.profitFactor.toFixed(2),
    },
    { label: 'Max drawdown', value: (run) => `${run.metrics.maxDrawdownPct.toFixed(2)}%` },
    {
      label: 'Sharpe',
      value: (run) => (run.metrics.ratiosUnavailable ? 'n/a' : run.metrics.sharpe.toFixed(2)),
    },
    { label: 'Fees', value: (run) => money(run.metrics.totalFees, run.currency) },
  ]

  // -- exports --------------------------------------------------------------

  function fileStem() {
    const name = (result?.strategyName ?? 'backtest')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
    const stamp = (result ? new Date(result.to) : new Date()).toISOString().slice(0, 10)
    return `${name || 'backtest'}-${stamp}`
  }

  function exportJson() {
    if (!result) return
    download(`${fileStem()}.json`, result)
  }

  /**
   * CSV export. `download()` in lib/storage serialises JSON only, so the CSV
   * export uses the same Blob/anchor pattern ChartView already uses.
   */
  function exportCsv() {
    if (!result) return
    const url = URL.createObjectURL(
      new Blob([tradesToCsv(result.trades)], { type: 'text/csv' }),
    )
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${fileStem()}-trades.csv`
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 3000)
  }

  // -- lifecycle / side effects --------------------------------------------

  $effect(() => {
    if (!instrument) return
    const options = timeframeOptions
    if (options.length && !options.includes(interval)) interval = options[0]
  })

  $effect(() => {
    if (instrument?.type === 'spot' && draft.leverage !== 1)
      draft = { ...draft, leverage: 1 }
  })

  let lastInstrumentKey = ''
  $effect(() => {
    const key = instrument?.key ?? ''
    if (key === lastInstrumentKey) return
    lastInstrumentKey = key
    fundingPoints = []
    fundingState = 'off'
    fundingEnabled = false
  })

  onDestroy(() => {
    loadController?.abort()
    fundingController?.abort()
    runAbort?.abort()
    client?.terminate()
    if (flashTimer) clearTimeout(flashTimer)
  })

  function numberFrom(event: Event & { currentTarget: HTMLInputElement }, fallback: number) {
    const value = Number(event.currentTarget.value)
    return Number.isFinite(value) ? value : fallback
  }
</script>

<div class="tester">
  <div class="tabs" role="tablist" aria-label="Strategy tester views">
    <button
      role="tab"
      aria-selected={tab === 'builder'}
      class:active={tab === 'builder'}
      data-testid="strategy-tab-builder"
      onclick={() => (tab = 'builder')}>Builder</button
    >
    <button
      role="tab"
      aria-selected={tab === 'results'}
      class:active={tab === 'results'}
      data-testid="strategy-tab-results"
      onclick={() => (tab = 'results')}>Results</button
    >
    <button
      role="tab"
      aria-selected={tab === 'saved'}
      class:active={tab === 'saved'}
      data-testid="strategy-tab-saved"
      onclick={() => (tab = 'saved')}>Saved runs <span class="badge">{savedRuns.length}</span></button
    >
    <button role="tab" aria-selected={tab === 'research'} class:active={tab === 'research'}
      data-testid="strategy-tab-research" onclick={openResearch}>Research</button>
    {#if flashMessage}<span class="flash" role="status">{flashMessage}</span>{/if}
  </div>

  <div class="body">
    {#if tab === 'builder'}
      <div class="builder-layout">
        <aside class="side-panel">
          <section class="panel">
            <h3>Market data</h3>
            {#if !instrument || !hub}
              <p class="empty-note">Connect a chart market to load history.</p>
            {:else}
              <div class="field readonly">
                <span>Instrument</span>
                <strong data-testid="strategy-instrument">
                  {instrument.display}
                  <em>{instrument.type} · {instrument.exchange}</em>
                </strong>
              </div>
              <label class="field">
                <span>Timeframe</span>
                <select
                  data-testid="strategy-interval"
                  value={interval}
                  onchange={(event) => {
                    interval = event.currentTarget.value as Interval
                  }}
                >
                  {#each timeframeOptions as frame (frame)}<option value={frame}>{frame}</option>{/each}
                </select>
              </label>
              <label class="field">
                <span>Date range</span>
                <select
                  data-testid="strategy-range"
                  value={rangePreset}
                  onchange={(event) => (rangePreset = event.currentTarget.value as RangePreset)}
                >
                  {#each rangePresets as preset (preset)}
                    <option value={preset}>{rangePresetLabels[preset]}</option>
                  {/each}
                </select>
              </label>
              {#if rangePreset === 'custom'}
                <div class="dual">
                  <label class="field">
                    <span>From</span>
                    <input
                      type="date"
                      data-testid="strategy-custom-from"
                      value={customFrom}
                      onchange={(event) => (customFrom = event.currentTarget.value)}
                    />
                  </label>
                  <label class="field">
                    <span>To</span>
                    <input
                      type="date"
                      data-testid="strategy-custom-to"
                      value={customTo}
                      onchange={(event) => (customTo = event.currentTarget.value)}
                    />
                  </label>
                </div>
              {/if}
              <p class="range-label" class:error={!!effectiveBounds.error}>{rangeLabel}</p>
              {#if rangeCapped}<p class="hint">{rangeNotice}</p>{/if}
              <div class="field readonly">
                <span>Account currency</span>
                <select
                  data-testid="strategy-currency"
                  value={currency}
                  onchange={(event) => (currency = event.currentTarget.value as AccountCurrency)}
                >
                  {#each accountCurrencies as code (code)}<option value={code}>{code}</option>{/each}
                </select>
              </div>
              <div class="dual">
                <label class="field">
                  <span>Starting capital</span>
                  <input
                    data-testid="strategy-starting-capital"
                    type="number"
                    min="1"
                    step="any"
                    value={startingCapital}
                    oninput={(event) =>
                      (startingCapital = Math.max(1, numberFrom(event, startingCapital)))}
                  />
                </label>
                <label class="field">
                  <span>Maker fee (bps)</span>
                  <input
                    data-testid="strategy-maker-fee"
                    type="number"
                    min="0"
                    step="0.1"
                    value={makerFeeBps}
                    oninput={(event) => (makerFeeBps = Math.max(0, numberFrom(event, makerFeeBps)))}
                  />
                </label>
                <label class="field">
                  <span>Taker fee (bps)</span>
                  <input
                    data-testid="strategy-taker-fee"
                    type="number"
                    min="0"
                    step="0.1"
                    value={takerFeeBps}
                    oninput={(event) => (takerFeeBps = Math.max(0, numberFrom(event, takerFeeBps)))}
                  />
                </label>
                <label class="field">
                  <span>Slippage (bps)</span>
                  <input
                    data-testid="strategy-slippage"
                    type="number"
                    min="0"
                    step="0.1"
                    value={slippageBps}
                    oninput={(event) => (slippageBps = Math.max(0, numberFrom(event, slippageBps)))}
                  />
                </label>
                <label class="field">
                  <span>Maintenance margin</span>
                  <input
                    data-testid="strategy-maintenance-margin"
                    type="number"
                    min="0"
                    max="0.9"
                    step="0.001"
                    value={maintenanceMarginRate}
                    oninput={(event) => {
                      const value = numberFrom(event, maintenanceMarginRate)
                      maintenanceMarginRate = Math.max(0, Math.min(0.9, value))
                    }}
                  />
                </label>
              </div>
              <label class="check" title={fundingSupported ? 'Apply verified historical funding points' : 'Funding is only simulated when the market hub can serve verified historical funding for a perpetual market.'}>
                <input
                  type="checkbox"
                  data-testid="strategy-funding"
                  checked={fundingEnabled}
                  disabled={!fundingSupported}
                  onchange={(event) => toggleFunding(event.currentTarget.checked)}
                />
                <span>Simulate historical funding</span>
              </label>
              {#if !fundingSupported}
                <p class="hint">Funding not available for this market.</p>
              {:else if fundingState === 'loading'}
                <p class="hint">Loading verified funding history…</p>
              {:else if fundingState === 'loaded'}
                <p class="hint">{fundingPoints.length.toLocaleString('en-US')} verified funding points loaded.</p>
              {:else if fundingState === 'unavailable' && fundingEnabled}
                <p class="hint">No verified funding history was returned, so funding stays off.</p>
              {/if}

              <div class="load-row">
                <button
                  class="primary"
                  data-testid="strategy-load"
                  disabled={loadState === 'loading' || !!effectiveBounds.error}
                  onclick={() => void loadHistory()}
                >
                  {loadState === 'loading' ? 'Loading…' : 'Load history'}
                </button>
                {#if loadState === 'loading'}
                  <button class="ghost" data-testid="strategy-load-cancel" onclick={cancelLoad}>Cancel</button>
                {/if}
              </div>
              {#if loadState === 'loading'}
                <p class="hint" data-testid="strategy-bars-progress">
                  Loaded {loadLoaded.toLocaleString('en-US')} bars… (page {loadPages})
                </p>
              {:else if loadState === 'error'}
                <p class="error">{loadError}</p>
              {/if}
              {#if dataFresh}
                <p class="hint" data-testid="strategy-bars">{barSummary}</p>
              {:else if loadState === 'loaded' && bars.length}
                <p class="hint">History is stale for this timeframe/range — load it again before running.</p>
              {/if}
              {#if loadNotice && loadState !== 'loading' && loadState !== 'error'}
                <p class="hint">{loadNotice}</p>
              {/if}
            {/if}
          </section>

          {#if !scriptSource}<section class="panel">
            <h3>Strategy library</h3>
            <div class="library-actions">
              <button data-testid="strategy-new" onclick={newStrategy}>New</button>
              <button data-testid="strategy-save" onclick={saveCurrentStrategy}>Save current</button>
            </div>
            <label class="field">
              <span>Load preset</span>
              <select
                data-testid="strategy-preset"
                value={presetId}
                onchange={(event) => {
                  presetId = event.currentTarget.value
                  loadPreset(presetId)
                }}
              >
                {#each strategyPresets as preset (preset.id)}
                  <option value={preset.id}>{preset.name}</option>
                {/each}
              </select>
            </label>
            <p class="hint">{strategyPresets.find((preset) => preset.id === presetId)?.summary ?? ''}</p>
            {#if strategies.length}
              <ul class="strategy-list">
                {#each strategies as strategy (strategy.id)}
                  <li class:current={draft.id === strategy.id} data-testid="strategy-item">
                    <span class="strategy-name" title={strategy.notes}>{strategy.name || 'Untitled'}</span>
                    <span class="strategy-actions">
                      <button data-testid="strategy-edit" onclick={() => editStrategy(strategy)}>Edit</button>
                      <button data-testid="strategy-duplicate" onclick={() => duplicateStrategy(strategy)}>Duplicate</button>
                      <button class="danger" data-testid="strategy-delete" onclick={() => deleteStrategy(strategy)}>Delete</button>
                    </span>
                  </li>
                {/each}
              </ul>
            {:else}
              <p class="hint">No saved strategies yet — press New or load a preset.</p>
            {/if}
          </section>{/if}

          <section class="panel run-panel">
            <h3>Run</h3>
            <p class="hint">
              Defaults from {activeAccount?.name ?? initial.accountName} (read-only source; accounts are never modified).
            </p>
            <div class="run-row">
              <button
                class="primary run"
                data-testid="strategy-run"
                disabled={!canRun}
                title={runDisabledReason || 'Run the backtest'}
                onclick={() => void runStrategy()}
              >
                Run backtest
              </button>
              {#if running}
                <button class="ghost danger" data-testid="strategy-cancel" onclick={cancelRun}>Cancel</button>
              {/if}
            </div>
            {#if !canRun && runDisabledReason}
              <p class="hint">{runDisabledReason}</p>
            {/if}
            {#if running}
              <div class="progress" data-testid="strategy-run-progress" role="status" aria-live="polite">
                <div class="progress-track">
                  <div class="progress-fill" style:width={`${progressPercent}%`}></div>
                </div>
                <span class="progress-label">{progressLabel}</span>
              </div>
            {/if}
            {#if runNotice}<p class="hint">{runNotice}</p>{/if}
            {#if runError}<p class="error">{runError}</p>{/if}
            {#if workerFailed && !running && !scriptSource}
              <button class="ghost" data-testid="strategy-run-main" onclick={() => void runOnMainThreadNow()}>
                Run on main thread
              </button>
            {/if}
            {#if mainThreadOnly}
              <p class="hint">This environment runs the deterministic engine on the main thread.</p>
            {/if}
            <button class="ghost close" onclick={close}>Close tester</button>
          </section>
        </aside>

        <main class="builder-main">
          {#if scriptSource && scriptSettings}
            <section class="panel">
              <h3>{draft.name}</h3>
              <p class="hint">Heartchart Script {runtimeVersion} · Version {scriptSource.version.slice(0, 8)}</p>
              <p>Position size {scriptSettings.size} ({scriptSettings.sizeMode}) · Leverage {scriptSettings.leverage}×</p>
              <p>Stop loss {scriptSettings.stopLoss}% · Take profit {scriptSettings.takeProfit}%</p>
              <p class="hint">Signals use completed candles. Eligible orders fill at the next open.</p>
              {#each Object.entries(scriptInputs) as [name, value]}<p class="hint">{name} = {value}</p>{/each}
              <pre style="white-space: pre-wrap; overflow-wrap: anywhere">{scriptSource.source}</pre>
            </section>
          {:else}<StrategyBuilder
            config={draft}
            {validation}
            maxLeverage={instrument?.maxLeverage ?? 100}
            spot={instrument?.type === 'spot'}
            disabled={running}
            onchange={(next) => (draft = next)}
          />{/if}
        </main>
      </div>
    {:else if tab === 'results'}
      <div class="results" data-testid="strategy-results">
        {#if result}
          <div class="result-toolbar">
            <div class="result-title">
              <strong>{resultLabel || 'Latest run'}</strong>
              <span class="hint">{result.strategyName} · {result.instrumentDisplay} · {result.interval}</span>
              {#if result.script}<span class="hint">Heartchart Script {result.script.runtime} · Version {result.script.version.slice(0, 8)}</span>{/if}
            </div>
            <div class="result-actions">
              <button data-testid="strategy-save-result" onclick={saveResult}>Save result</button>
              <button data-testid="strategy-export-json" onclick={exportJson}>Download JSON</button>
              <button data-testid="strategy-export-csv" onclick={exportCsv}>Download CSV</button>
            </div>
          </div>
          <BacktestReport {result} bars={resultBars} strategy={resultStrategy} />
        {:else}
          <div class="empty-state">
            <p>No backtest result yet.</p>
            <p class="hint">
              Load history for a chart market, fix any builder validation errors, then press Run backtest.
            </p>
            <button class="primary" onclick={() => (tab = 'builder')}>Go to builder</button>
          </div>
        {/if}
      </div>
    {:else if tab === 'research'}
      {#await researchDialog then module}
        {#if module}<module.default options={dataFresh ? buildOptions() : undefined} prepare={prepareResearch}
          apply={applyResearch} back={() => (tab = 'builder')} />{/if}
      {/await}
    {:else}
      <div class="saved" data-testid="strategy-saved-runs">
        {#if savedRuns.length}
          <div class="saved-head">
            <h3>Saved runs <span class="badge">{savedRuns.length}</span></h3>
            <p class="hint">Up to {maxSavedRuns} runs are kept in local storage and included in Heartchart backups.</p>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Compare</th>
                  <th>Strategy</th>
                  <th>Market</th>
                  <th>TF</th>
                  <th>Range</th>
                  <th class="num">Return</th>
                  <th class="num">Net PnL</th>
                  <th class="num">Trades</th>
                  <th class="num">Win rate</th>
                  <th class="num">Max DD</th>
                  <th class="num">Profit factor</th>
                  <th>Saved</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {#each savedRuns as run (run.id)}
                  <tr>
                    <td>
                      <input
                        type="checkbox"
                        aria-label="Compare run"
                        checked={compareIds.includes(run.id)}
                        onchange={() => toggleCompare(run.id)}
                      />
                    </td>
                    <td>
                      {run.strategyName}
                      {#if isLegacyRun(run)}
                        <span
                          class="legacy-badge"
                          title="Produced by an older simulation engine before the correctness fixes; its numbers may be unreliable."
                          >legacy engine</span
                        >
                      {/if}
                    </td>
                    <td>{run.instrumentDisplay || run.instrumentKey}</td>
                    <td>{run.interval}</td>
                    <td class="mono">
                      {new Date(run.from).toISOString().slice(0, 10)} → {new Date(run.to)
                        .toISOString()
                        .slice(0, 10)}
                    </td>
                    <td class="num mono" class:up={run.metrics.returnPct > 0} class:down={run.metrics.returnPct < 0}>
                      {signedPct(run.metrics.returnPct)}
                    </td>
                    <td class="num mono" class:up={run.metrics.netProfit > 0} class:down={run.metrics.netProfit < 0}>
                      {signedMoney(run.metrics.netProfit, run.currency)}
                    </td>
                    <td class="num mono">{run.metrics.totalTrades}</td>
                    <td class="num mono">{run.metrics.winRate.toFixed(1)}%</td>
                    <td class="num mono">{run.metrics.maxDrawdownPct.toFixed(2)}%</td>
                    <td class="num mono">{run.metrics.profitFactorNoLoss || run.metrics.profitFactor >= 999 ? '∞' : run.metrics.profitFactor.toFixed(2)}</td>
                    <td class="mono dim">{dateTimeLabel(run.createdAt)}</td>
                    <td class="row-actions">
                      <button data-testid="strategy-open-run" onclick={() => openSavedRun(run)}>Open</button>
                      <button
                        data-testid="strategy-rerun-run"
                        disabled={!strategyForRun(run)}
                        title={strategyForRun(run)
                          ? `Rerun with the corrected engine v${simulationEngineVersion} on the current chart.`
                          : 'The strategy for this run is no longer saved, so it cannot be rerun.'}
                        onclick={() => void rerunSavedRun(run)}>Rerun</button
                      >
                      <button class="danger" data-testid="strategy-delete-run" onclick={() => deleteSavedRun(run)}>Delete</button>
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          {#if comparedRuns.length >= 2}
            <section class="compare">
              <h4>Headline comparison</h4>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Metric</th>
                      {#each comparedRuns as run (run.id)}
                        <th>{run.strategyName} · {run.interval}</th>
                      {/each}
                    </tr>
                  </thead>
                  <tbody>
                    {#each compareRows as row (row.label)}
                      <tr>
                        <td>{row.label}</td>
                        {#each comparedRuns as run (run.id)}<td class="num mono">{row.value(run)}</td>{/each}
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            </section>
          {:else}
            <p class="hint">Tick two or more runs to compare their headline metrics.</p>
          {/if}
        {:else}
          <div class="empty-state">
            <p>No saved runs yet.</p>
            <p class="hint">Run a backtest and press Save result to keep a compact copy here.</p>
            <button class="primary" onclick={() => (tab = 'builder')}>Go to builder</button>
          </div>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .tester {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    min-width: 0;
    font-size: 12px;
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 0 12px 8px;
    border-bottom: 1px solid var(--edge);
    flex: none;
    overflow-x: auto;
  }
  .tabs button {
    padding: 6px 10px;
    border-radius: 4px;
    color: var(--muted);
    font-size: 12px;
    white-space: nowrap;
  }
  .tabs button.active {
    color: var(--purple);
    background: var(--purple-bg);
  }
  .badge {
    display: inline-block;
    margin-left: 4px;
    padding: 0 4px;
    border-radius: 7px;
    background: var(--layer);
    color: var(--dim);
    font: 9.5px var(--mono);
  }
  .flash {
    margin-left: auto;
    color: var(--purple);
    font: 10.5px var(--mono);
    padding-left: 10px;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 12px;
  }
  .builder-layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 320px;
    gap: 12px;
    align-items: start;
  }
  .builder-main {
    grid-column: 1;
    grid-row: 1;
    min-width: 0;
  }
  .side-panel {
    grid-column: 2;
    grid-row: 1;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .panel {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    background: var(--panel);
    min-width: 0;
  }
  .panel h3 {
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: var(--muted);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
  }
  .field > span {
    color: var(--dim);
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }
  .field.readonly strong {
    display: flex;
    flex-direction: column;
    gap: 1px;
    font: 12px var(--mono);
    color: inherit;
  }
  .field.readonly em {
    color: var(--dim);
    font: 9.5px var(--mono);
    font-style: normal;
  }
  .dual {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  input,
  select {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: 4px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
    color: inherit;
    font: 12px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  input:focus-visible,
  select:focus-visible {
    outline: 1px solid var(--purple);
    border-color: var(--purple);
  }
  button {
    padding: 5px 9px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
    color: var(--muted);
    font: 11px var(--mono);
    white-space: nowrap;
  }
  button:hover:not(:disabled) {
    color: var(--purple);
    border-color: var(--purple);
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  button.primary {
    color: var(--purple);
    border-color: color-mix(in srgb, var(--purple) 55%, var(--edge));
    background: var(--purple-bg);
  }
  button.primary:hover:not(:disabled) {
    border-color: var(--purple);
  }
  button.ghost {
    background: transparent;
  }
  button.danger:hover:not(:disabled) {
    color: var(--down);
    border-color: var(--down);
  }
  button.close {
    align-self: flex-start;
    margin-top: 2px;
  }
  .range-label {
    margin: 0;
    color: var(--dim);
    font: 10px var(--mono);
  }
  .range-label.error,
  .error {
    color: var(--down);
    font: 10.5px var(--mono);
  }
  .hint {
    margin: 0;
    color: var(--dim);
    font: 10px var(--mono);
    line-height: 1.4;
  }
  .empty-note {
    margin: 0;
    padding: 12px 8px;
    border: 1px dashed var(--edge);
    border-radius: 4px;
    color: var(--dim);
    text-align: center;
    font-size: 11px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font: 11px var(--mono);
  }
  .check input {
    width: auto;
    accent-color: var(--purple);
  }
  .load-row,
  .run-row,
  .library-actions,
  .result-actions {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .library-actions button {
    flex: 1 1 auto;
  }
  .run {
    flex: 1 1 auto;
  }
  .strategy-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .strategy-list li {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 5px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
    min-width: 0;
  }
  .strategy-list li.current {
    border-color: color-mix(in srgb, var(--purple) 55%, var(--edge));
  }
  .strategy-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font: 11px var(--mono);
  }
  .strategy-actions {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .strategy-actions button {
    padding: 2px 6px;
    font-size: 10px;
  }
  .progress {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .progress-track {
    height: 6px;
    border-radius: 3px;
    background: var(--layer);
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    background: var(--purple);
    transition: width 120ms linear;
  }
  .progress-label {
    color: var(--muted);
    font: 10px var(--mono);
    overflow-wrap: anywhere;
  }
  .results,
  .saved {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .result-toolbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .result-title {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .result-title strong {
    font-size: 12px;
    font-weight: 600;
  }
  .empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 40px 18px;
    border: 1px dashed var(--edge);
    border-radius: 6px;
    color: var(--muted);
    text-align: center;
  }
  .empty-state p {
    margin: 0;
  }
  .saved-head h3 {
    margin: 0 0 3px;
    font-size: 12px;
    font-weight: 600;
  }
  .table-wrap {
    overflow: auto;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  th,
  td {
    padding: 4px 7px;
    text-align: left;
    border-bottom: 1px solid var(--edge);
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--layer);
    color: var(--dim);
    font-size: 9.5px;
    font-weight: 550;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  .num {
    text-align: right;
  }
  .mono {
    font-family: var(--mono);
  }
  .dim {
    color: var(--dim);
  }
  .up {
    color: var(--up);
  }
  .down {
    color: var(--down);
  }
  .legacy-badge {
    display: inline-block;
    margin-left: 5px;
    padding: 0 5px;
    border-radius: 7px;
    font-size: 9px;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: #d7c48a;
    background: #2b2517;
    border: 1px solid #4a3f22;
    vertical-align: middle;
  }
  .row-actions {
    display: flex;
    gap: 4px;
  }
  .row-actions button {
    padding: 2px 6px;
    font-size: 10px;
  }
  .compare h4 {
    margin: 0 0 5px;
    font-size: 11px;
    font-weight: 550;
    color: var(--muted);
  }
  @media (max-width: 900px) {
    .builder-layout {
      grid-template-columns: minmax(0, 1fr);
    }
    .builder-main {
      grid-column: 1;
      grid-row: 2;
    }
    .side-panel {
      grid-column: 1;
      grid-row: 1;
    }
  }
  @media (max-width: 460px) {
    .body {
      padding: 8px;
    }
    .dual {
      grid-template-columns: minmax(0, 1fr);
    }
    .tabs {
      padding-inline: 6px;
    }
  }
</style>
