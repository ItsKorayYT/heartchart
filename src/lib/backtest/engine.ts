/**
 * Deterministic strategy backtest engine.
 *
 * The engine is a thin simulation loop around the shared `PaperEngine`, so a
 * backtest pays exactly the same fees, slippage, margin and funding as paper
 * trading. Every accounting rule lives in `src/lib/trading/engine.ts`; this
 * module only decides *when* to submit orders.
 *
 * Two rules dominate the design and are enforced here, not by convention:
 *
 *  1. **No look-ahead.** Conditions are evaluated on a *completed* candle and
 *     the resulting order is submitted at the next candle's open. A signal on
 *     the final candle can therefore never fill. Nothing reads bars it has not
 *     advanced over.
 *  2. **No invention.** Data gaps are never interpolated, missing bars are
 *     never synthesised, and an out-of-session candle is skipped entirely
 *     (the strategy cannot be stopped out on a market that was closed).
 *
 * The run itself is synchronous. `Date.now()` is only used for the
 * `createdAt` stamp on the result; no metric, trade or equity point depends on
 * it. Optional `AbortSignal` cancellation is checked between candles and inside
 * the per-candle callback.
 */
import { durationMs, type Candle } from '../market'
import { PaperEngine, modeForMarketType, roundPrice } from '../trading/engine'
import { defaultTradingConfig, settlesInto, simulationEngineVersion } from '../trading/types'
import type { EquityPoint, FundingPoint, OrderSide, PriceBar, TradingConfig } from '../trading/types'
import {
  backtestAssumptions,
  type BacktestOptions,
  type BacktestProgress,
  type BacktestResult,
  type BacktestTrade,
  type IndicatorRef,
  type StrategyConfig,
  type TradeExitReason,
} from './types'
import {
  canonicalKey,
  createSeriesCache,
  firstDefinedIndex,
  type SeriesResolver,
} from './indicators'
import { compile, runtimeVersion } from '../script/compiler'
import { scriptConfig, usesShorts } from '../script/backtest'
import { execute } from '../script/runtime'
import { candleEnd } from '../replay'
import { collectRefs, evalGroup, sessionAllowed } from './strategy'
import {
  computeDrawdown,
  computeMetrics,
  computeMonthlyReturns,
  computeReturnDistribution,
} from './metrics'

/** Optional cancellation / progress hooks for a synchronous run. */
export interface BacktestControl {
  signal: AbortSignal
  series?: (bars: Candle[]) => SeriesResolver
  onProgress?: (progress: BacktestProgress) => void
}

/** A gap larger than this multiple of the interval is reported as missing data. */
const GAP_FACTOR = 1.5

/** Cap on individual gap warnings so a broken feed cannot flood the result. */
const MAX_GAP_WARNINGS = 20

/**
 * Instrument contract types the simulator can honestly settle.
 *
 * Cash markets get a long-only spot account; perpetual and dated future
 * contracts get an isolated-margin perpetual account. Anything else (an
 * unknown or unsupported contract type) is refused before a single trade is
 * simulated instead of silently producing zero trades.
 */
const cashMarketTypes = new Set(['spot', 'stock', 'etf', 'index', 'forex', 'commodity'])
const derivativeMarketTypes = new Set(['perp', 'futures'])

/** Indicators that cannot produce a value without candle volume. */
const volumeIndicators = new Set(['volume', 'volumeSma', 'vwap'])

/** Abort error that matches the DOM contract but also works in plain Node. */
export function createAbortError(): Error {
  if (typeof DOMException === 'function') return new DOMException('Backtest cancelled', 'AbortError')
  const error = new Error('Backtest cancelled')
  error.name = 'AbortError'
  return error
}

function finiteNumber(value: number | undefined, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function nonNegative(value: number | undefined) {
  return Math.max(0, finiteNumber(value, 0))
}

/** Structural candle validation; a bad candle is skipped, never repaired. */
function validCandle(bar: Candle) {
  if (!Number.isFinite(bar.timestamp) || bar.timestamp <= 0) return false
  if (![bar.open, bar.high, bar.low, bar.close, bar.volume].every((value) => Number.isFinite(value)))
    return false
  if (!(bar.open > 0) || !(bar.high > 0) || !(bar.low > 0) || !(bar.close > 0)) return false
  if (bar.high < Math.max(bar.open, bar.close)) return false
  if (bar.low > Math.min(bar.open, bar.close)) return false
  return bar.volume >= 0
}

function priceBar(bar: Candle): PriceBar {
  return {
    timestamp: bar.timestamp,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
  }
}

type PendingIntent = (
  | { kind: 'entry' | 'reverse'; side: 'long' | 'short' }
  | { kind: 'exit'; reason: TradeExitReason }
) & { availableAt?: number }

function ruleGroups(config: StrategyConfig, marketMode: 'spot' | 'perp') {
  const long = config.direction !== 'short' ? { entry: config.entry, exit: config.exit } : undefined
  const short = marketMode !== 'perp' || config.direction === 'long' ? undefined
    : config.direction === 'short' ? { entry: config.shortEntry ?? config.entry, exit: config.shortExit ?? config.exit }
    : config.shortEntry ? { entry: config.shortEntry, exit: config.shortExit ?? { logic: 'all' as const, conditions: [] } }
    : undefined
  return { long, short }
}
const strategyRefs = (groups: ReturnType<typeof ruleGroups>) => [groups.long, groups.short].flatMap((side) =>
  side ? [...collectRefs(side.entry), ...collectRefs(side.exit)] : [])

interface EntryRecord {
  /** Fill time (bar open time). */
  fillTime: number
  /** Number of fills booked at entry; closing fills start at this index. */
  fillIndex: number
  qty: number
  entryPrice: number
  fees: number
  positionId: string
}

interface OpenTradeState {
  side: 'long' | 'short'
  entryTime: number
  entryPrice: number
  qty: number
  notional: number
  leverage: number
  entryFees: number
  fillIndex: number
  positionId: string
  maePct: number
  mfePct: number
}

function emptyMetricsInput(startingEquity: number) {
  return { startingEquity, bars: [] as Candle[], exposureBars: 0, totalBars: 0 }
}

/** Builds the result for a run that has no simulated candles. */
function emptyResult(
  options: BacktestOptions,
  warnings: string[],
  assumptions: string[],
  status: 'ok' | 'invalid' = 'ok',
  invalidReason?: string,
): BacktestResult {
  const startingEquity = finiteNumber(options.startingCapital, 0)
  const metrics = computeMetrics([], [], emptyMetricsInput(startingEquity))
  return {
    id: `backtest-${options.config.id}-empty`,
    strategyId: options.config.id,
    strategyName: options.config.name,
    instrumentKey: options.instrument.key,
    instrumentDisplay: options.instrument.display,
    interval: options.interval,
    currency: options.currency,
    from: options.from ?? 0,
    to: options.to ?? 0,
    bars: 0,
    metrics,
    equity: [],
    drawdown: [],
    trades: [],
    monthlyReturns: [],
    returnDistribution: computeReturnDistribution([]),
    exposure: [],
    warnings,
    assumptions,
    status,
    invalidReason,
    engineVersion: simulationEngineVersion,
    createdAt: Date.now(),
  }
}

/**
 * Refuses configurations the simulator cannot execute honestly.
 *
 * A refusal is deliberately different from a strategy that simply produced no
 * signals: the caller gets `status: 'invalid'` and a readable reason instead of
 * an empty result that looks like a completed run.
 */
function validateSetup(options: BacktestOptions, bars: Candle[]): string | undefined {
  const { instrument, config, currency } = options
  if (!cashMarketTypes.has(instrument.type) && !derivativeMarketTypes.has(instrument.type))
    return `${instrument.display} is a ${instrument.type} instrument, which this simulator cannot settle. Cash markets use a spot account; perpetual and futures contracts use a perpetual account.`
  if (!instrument.key || !(instrument.tickSize > 0) || !(instrument.stepSize > 0))
    return `${instrument.display} has no valid tick or step size, so simulated fills cannot be rounded honestly.`
  if (!settlesInto(instrument.quote, currency))
    return `Cannot settle ${instrument.quote} into ${currency} without an invented exchange rate. Choose an account currency in the ${instrument.quote} family.`
  const startingCapital = finiteNumber(options.startingCapital, 0)
  if (!(startingCapital > 0)) return 'Starting capital must be greater than zero.'
  const mode = modeForMarketType(instrument.type)
  if (mode === 'perp' && (!Number.isFinite(config.leverage) || config.leverage < 1))
    return 'Leverage must be a finite number of at least 1× for a perpetual backtest.'
  const sizing = config.positionSizing
  if (!sizing || !Number.isFinite(sizing.value) || !(sizing.value > 0))
    return 'Position sizing must be a positive number.'
  if (sizing.mode !== 'fixedNotional' && sizing.mode !== 'percentEquity' && sizing.mode !== 'fixedQty')
    return 'Position sizing mode is not supported.'
  const refs = strategyRefs(ruleGroups(config, mode))
  const needsVolume = refs.some((ref) => volumeIndicators.has(ref.id))
  if (needsVolume && !bars.some((bar) => Number.isFinite(bar.volume) && bar.volume > 0))
    return 'This strategy uses volume-based indicators, but the supplied candles carry no volume. Choose a market that reports volume or remove those conditions.'
  return undefined
}

/**
 * Runs one deterministic backtest.
 *
 * @param options Instrument snapshot, candles, strategy configuration and
 *   simulation assumptions. Candles are never fetched here.
 * @param control Optional abort signal and progress callback. Cancelling throws
 *   an `AbortError`; progress is reported between candles.
 */
export function runBacktest(
  options: BacktestOptions,
  control?: BacktestControl,
): BacktestResult {
  const program = options.script ? compile(options.script.source) : undefined
  if (options.script) options = { ...options, config: scriptConfig(options.script, program) }
  const { instrument, interval, config, currency } = options
  const signal = control?.signal
  const report = (
    phase: BacktestProgress['phase'],
    completed: number,
    total: number,
    message: string,
  ) => control?.onProgress?.({ phase, completed, total, message })
  const checkAbort = () => {
    if (signal?.aborted) throw createAbortError()
  }

  checkAbort()
  report('preparing', 0, 1, 'Preparing candles')

  const warnings: string[] = []
  const assumptions: string[] = [...backtestAssumptions]

  // -- candles in range -----------------------------------------------------
  const supplied = options.bars
    .filter((bar) => Number.isFinite(bar.timestamp) && bar.timestamp > 0)
    .filter(
      (bar) =>
        (options.from === undefined || bar.timestamp >= options.from) &&
        (options.to === undefined || bar.timestamp <= options.to),
    )
    .sort((a, b) => a.timestamp - b.timestamp)

  if (supplied.length === 0) {
    warnings.push('No candles were supplied for the selected range; nothing was simulated.')
    assumptions.push('An empty candle set produces an unrounded starting equity and no trades.')
    report('finalising', 1, 1, 'Nothing to simulate')
    return emptyResult(options, warnings, assumptions)
  }

  // -- capability validation ------------------------------------------------
  const refused = validateSetup(options, supplied) ??
    (program && modeForMarketType(instrument.type) === 'spot' && usesShorts(program)
      ? 'Short entries require a market that supports simulated derivatives.' : undefined)
  if (refused) {
    warnings.push(refused)
    assumptions.push(
      'An invalid configuration is refused: no trades are simulated and no metric is presented as if the strategy had run. A valid strategy with no signals reports zero trades instead.',
    )
    report('finalising', 1, 1, 'Configuration refused')
    return emptyResult(options, warnings, assumptions, 'invalid', refused)
  }

  // -- account / instrument setup ------------------------------------------
  const mode = modeForMarketType(instrument.type)
  const maxLeverage = instrument.maxLeverage && instrument.maxLeverage > 0 ? instrument.maxLeverage : 100
  const leverage =
    mode === 'spot' ? 1 : Math.max(1, Math.min(maxLeverage, finiteNumber(config.leverage, 1)))
  const startingCapital = Math.max(0, finiteNumber(options.startingCapital, 0))
  if (mode === 'perp' && instrument.symbol.includes(':'))
    assumptions.push(
      'Hyperliquid HIP-3 builder-deployed perpetuals are simulated as derivatives of the referenced asset; the underlying equity, index or commodity is never bought.',
    )

  const tradingConfig: TradingConfig = {
    ...defaultTradingConfig,
    makerFeeBps: nonNegative(options.fees?.makerFeeBps),
    takerFeeBps: nonNegative(options.fees?.takerFeeBps),
    slippageBps: nonNegative(options.slippageBps),
    maintenanceMarginRate: Math.min(0.9, nonNegative(options.maintenanceMarginRate)),
    defaultLeverage: leverage,
    priceSource: 'last',
    slippageEnabled: true,
  }
  const engine = PaperEngine.create(
    `backtest-${config.id || 'strategy'}`,
    mode,
    currency,
    startingCapital,
    tradingConfig,
  )
  const marketKey = instrument.key

  // -- direction ------------------------------------------------------------
  const groups = ruleGroups(config, mode)
  if (config.direction === 'both' && !groups.short) warnings.push(mode === 'spot'
    ? 'A spot account can only execute the long rules.'
    : "Direction 'both' is simulated as long-only: this saved strategy has no short entry rules.")
  if (config.direction === 'short' && mode === 'spot')
    warnings.push('A spot account cannot open short positions; no entries were simulated.')

  const maxPositions = finiteNumber(config.maxPositions, 1)
  if (maxPositions > 1)
    warnings.push('Only one position per instrument is supported; maxPositions > 1 has no additional effect.')

  // -- indicator warmup -----------------------------------------------------
  const cache: SeriesResolver = control?.series?.(supplied) ?? createSeriesCache(supplied)
  const uniqueRefs = new Map<string, IndicatorRef>()
  for (const ref of strategyRefs(groups)) {
    const key = canonicalKey(ref)
    if (!uniqueRefs.has(key)) uniqueRefs.set(key, ref)
  }
  let indicatorWarmup = 0
  let resolved = 0
  for (const ref of uniqueRefs.values()) {
    checkAbort()
    const first = firstDefinedIndex(cache.resolve(ref))
    if (first > indicatorWarmup) indicatorWarmup = first
    resolved += 1
    report('indicators', resolved, uniqueRefs.size, `Resolved ${resolved} of ${uniqueRefs.size} indicator series`)
  }
  const configuredWarmup = Math.max(0, Math.floor(finiteNumber(config.warmup, 0)))
  // Signals may only be evaluated once the configured warmup has elapsed *and*
  // every referenced series has a defined value at that candle.
  const warmupIndex = Math.max(configuredWarmup, indicatorWarmup)

  // -- funding --------------------------------------------------------------
  const fundingPoints: FundingPoint[] = [...(options.funding ?? [])]
    .filter((point) => Number.isFinite(point.time) && Number.isFinite(point.rate))
    .sort((a, b) => a.time - b.time)
  if (mode === 'spot' && fundingPoints.length > 0)
    warnings.push('Funding points were ignored because a spot account cannot hold a perpetual position.')
  if (mode === 'perp' && fundingPoints.length > 0)
    assumptions.push(
      'Historical funding points are applied at the first simulated candle at or after the funding time, using that candle open as the mark price.',
    )

  let scriptIntents: Uint8Array | undefined
  const scriptIndices = new Map<number, number>()
  if (program && options.script) {
    report('indicators', 0, 1, 'Evaluating Heartchart Script')
    let last = -Infinity
    const bars = supplied.filter((bar) => {
      if (bar.timestamp <= last) return false
      last = bar.timestamp
      return !!validCandle(bar)
    })
    bars.forEach((bar, i) => scriptIndices.set(bar.timestamp, i))
    scriptIntents = execute(program, bars, options.script.inputs, {
      symbol: instrument.symbol, exchange: instrument.exchange, market_type: instrument.type, timeframe: interval,
      volumeAvailable: options.scriptVolumeAvailable, marketKey: instrument.key, quote: instrument.quote,
      requested: options.scriptRequested, tick_size: instrument.tickSize, quantity_precision: instrument.sizePrecision,
      funding: fundingPoints.map(({ time, rate }) => ({ timestamp: time, value: rate })),
      evaluatedAt: bars.map((bar) => candleEnd(bar.timestamp, interval)),
    }, { aborted: () => signal?.aborted === true }).intents
    assumptions.push('Heartchart Script evaluates each completed candle with no fill feedback. A simultaneous long and short signal waits for a later unambiguous entry.')
  }

  // -- run state ------------------------------------------------------------
  const trades: BacktestTrade[] = []
  const exposure: { time: number; inMarket: boolean }[] = []
  const processedBars: Candle[] = []
  const intervalDuration = durationMs(interval)
  let openTrade: OpenTradeState | undefined
  let entryRecord: EntryRecord | undefined
  let lastCloseIntent: TradeExitReason | undefined
  let pendingIntent: PendingIntent | undefined
  let exposureBars = 0
  let skippedSessionBars = 0
  let invalidBarCount = 0
  let duplicateBarCount = 0
  let gapWarningCount = 0
  let sizeWarningIssued = false
  let fundingIndex = 0
  let previousBarTime: number | undefined

  const positionFor = () => engine.positionFor(marketKey)

  // Per-event warnings are capped so a pathological data/order situation cannot
  // bloat a saved run. Aggregated counters (gaps, session skips) stay separate.
  const warningCounts = new Map<string, number>()
  const warn = (message: string, limit = 5) => {
    const count = warningCounts.get(message) ?? 0
    if (count < limit) warnings.push(message)
    else if (count === limit)
      warnings.push(`${message} (further identical warnings suppressed)`)
    warningCounts.set(message, count + 1)
  }

  const updateExcursions = (bar: Candle) => {
    if (!openTrade) return
    const entryPrice = openTrade.entryPrice
    if (!(entryPrice > 0)) return
    const high = Math.max(bar.high, bar.open, bar.close)
    const low = Math.min(bar.low, bar.open, bar.close)
    const adverse =
      openTrade.side === 'long'
        ? ((low - entryPrice) / entryPrice) * 100
        : ((entryPrice - high) / entryPrice) * 100
    const favourable =
      openTrade.side === 'long'
        ? ((high - entryPrice) / entryPrice) * 100
        : ((entryPrice - low) / entryPrice) * 100
    if (Number.isFinite(adverse)) openTrade.maePct = Math.min(openTrade.maePct, adverse)
    if (Number.isFinite(favourable)) openTrade.mfePct = Math.max(openTrade.mfePct, favourable)
  }

  const buildTrade = (
    state: OpenTradeState,
    fallbackReason: TradeExitReason,
    fallbackExit?: { price: number; time: number },
  ): BacktestTrade => {
    const closingFills = engine.state.fills
      .slice(state.fillIndex)
      .filter((fill) => fill.marketKey === marketKey && fill.kind !== 'entry')
    const sign = state.side === 'long' ? 1 : -1
    let gross = 0
    let exitFees = 0
    let exitNotional = 0
    let exitQty = 0
    let exitTime = state.entryTime
    let exitPrice = state.entryPrice
    let liquidated = false
    for (const fill of closingFills) {
      // Realised PnL is recorded before the fill's own fee and before any loss
      // the isolated margin could not cover. A trade is charged what the wallet
      // actually paid, and every fee counts — including a liquidation fee.
      const absorbed = finiteNumber(fill.insuranceAbsorbed, 0)
      gross += finiteNumber(fill.realizedPnl, 0) + absorbed
      if (fill.kind === 'liquidation') liquidated = true
      exitFees += finiteNumber(fill.fee, 0)
      exitNotional += fill.price * fill.qty
      exitQty += fill.qty
      exitTime = Math.max(exitTime, fill.time)
    }
    if (exitQty > 0) exitPrice = exitNotional / exitQty
    else if (fallbackExit) {
      gross = (fallbackExit.price - state.entryPrice) * state.qty * sign
      exitPrice = fallbackExit.price
      exitTime = fallbackExit.time
    }
    const funding = engine.state.funding
      .filter((entry) => entry.positionId === state.positionId)
      .reduce((total, entry) => total + finiteNumber(entry.amount, 0), 0)
    const pnl = gross - state.entryFees - exitFees - funding
    let reason: TradeExitReason = fallbackReason
    if (liquidated) reason = 'liquidation'
    else {
      const lastFill = closingFills.at(-1)
      const order = lastFill
        ? engine.state.orders.find((candidate) => candidate.id === lastFill.orderId)
        : undefined
      if (order?.role === 'stop-loss') reason = 'stop-loss'
      else if (order?.role === 'take-profit') reason = 'take-profit'
    }
    return {
      id: `trade-${String(trades.length + 1).padStart(4, '0')}`,
      marketKey,
      instrumentDisplay: instrument.display,
      side: state.side,
      entryTime: state.entryTime,
      exitTime,
      entryPrice: state.entryPrice,
      exitPrice,
      qty: state.qty,
      notional: state.notional,
      leverage: state.leverage,
      pnl,
      pnlPct: state.notional > 0 ? (pnl / state.notional) * 100 : 0,
      fees: state.entryFees + exitFees,
      funding,
      durationMs: Math.max(0, exitTime - state.entryTime),
      exitReason: reason,
      maePct: state.maePct,
      mfePct: state.mfePct,
    }
  }

  /** Reconciles the tracked trade with the engine's position book. */
  const syncTrade = (fallback: TradeExitReason) => {
    const current = positionFor()
    if (!openTrade && current && entryRecord) {
      openTrade = {
        side: current.side,
        entryTime: entryRecord.fillTime,
        entryPrice: entryRecord.entryPrice,
        qty: entryRecord.qty,
        notional: entryRecord.qty * entryRecord.entryPrice,
        leverage: current.leverage,
        entryFees: entryRecord.fees,
        fillIndex: entryRecord.fillIndex,
        positionId: entryRecord.positionId,
        maePct: 0,
        mfePct: 0,
      }
      entryRecord = undefined
      return
    }
    if (openTrade && !current) {
      trades.push(buildTrade(openTrade, lastCloseIntent ?? fallback))
      openTrade = undefined
      lastCloseIntent = undefined
    }
  }

  /**
   * Position size in base units, evaluated against the execution price.
   *
   * Sizing modes:
   *  - `fixedNotional`: position notional in quote currency (leverage only
   *    affects required margin and liquidation distance).
   *  - `percentEquity`: `value` percent of current equity, multiplied by
   *    leverage to express it as notional.
   *  - `fixedQty`: base units, unchanged.
   *
   * The notional is capped so a full-equity request still fits after the taker
   * fee and adverse slippage, instead of being rejected by the engine.
   */
  const entryQuantity = (referencePrice: number) => {
    if (!(referencePrice > 0)) return 0
    const sizing = config.positionSizing
    const value = finiteNumber(sizing.value, 0)
    if (!(value > 0)) return 0
    if (sizing.mode === 'fixedQty') return value
    const feeRate = tradingConfig.takerFeeBps / 10000
    const slipRate = tradingConfig.slippageBps / 10000
    const scale = mode === 'spot' ? 1 + feeRate : 1 / leverage + feeRate
    const available = engine.availableBalance()
    const maxNotional = available > 0 && scale > 0 ? available / (scale * (1 + slipRate)) : 0
    const desired =
      sizing.mode === 'percentEquity' ? engine.equityAt() * (value / 100) * leverage : value
    const notional = Math.min(desired, maxNotional)
    if (!(notional > 0)) return 0
    return notional / referencePrice
  }

  const placeProtective = (opened: { id: string; side: 'long' | 'short'; qty: number; entryPrice: number; leverage: number }, time: number) => {
    const stopPct = finiteNumber(config.stopLossPct, 0)
    const takePct = finiteNumber(config.takeProfitPct, 0)
    if (!(stopPct > 0) && !(takePct > 0)) return
    const long = opened.side === 'long'
    const side: OrderSide = long ? 'sell' : 'buy'
    const entry = opened.entryPrice
    if (stopPct > 0) {
      const trigger = roundPrice(
        instrument,
        long ? entry * (1 - stopPct / 100) : entry * (1 + stopPct / 100),
      )
      const result = engine.place({
        instrument,
        side,
        type: 'stop-market',
        role: 'stop-loss',
        qty: opened.qty,
        triggerPrice: trigger,
        reduceOnly: true,
        leverage: opened.leverage,
        parentPositionId: opened.id,
        now: time,
      })
      if (!result.ok)
        warn(`Stop-loss order could not be placed: ${result.error ?? 'unknown reason'}`)
    }
    if (takePct > 0) {
      const trigger = roundPrice(
        instrument,
        long ? entry * (1 + takePct / 100) : entry * (1 - takePct / 100),
      )
      const result = engine.place({
        instrument,
        side,
        type: 'stop-market',
        role: 'take-profit',
        qty: opened.qty,
        triggerPrice: trigger,
        reduceOnly: true,
        leverage: opened.leverage,
        parentPositionId: opened.id,
        now: time,
      })
      if (!result.ok)
        warn(`Take-profit order could not be placed: ${result.error ?? 'unknown reason'}`)
    }
  }

  const applyCrossedFunding = (bar: Candle) => {
    if (mode !== 'perp') return
    while (fundingIndex < fundingPoints.length && fundingPoints[fundingIndex].time <= bar.timestamp) {
      const point = fundingPoints[fundingIndex]
      fundingIndex += 1
      engine.applyFunding({ time: point.time, rate: point.rate })
    }
  }

  /**
   * Executes an intent decided on the previous candle at *this* candle's open.
   * Observing the open as the last price is what makes the fill happen at the
   * next open rather than at the signal candle close.
   */
  const executeIntent = (intent: PendingIntent, bar: Candle) => {
    if (!(bar.open > 0)) return
    engine.observePrice(instrument, { time: bar.timestamp, price: bar.open, source: 'last' })
    if (intent.kind === 'reverse') {
      executeIntent({ kind: 'exit', reason: 'signal' }, bar)
      if (!positionFor()) executeIntent({ kind: 'entry', side: intent.side }, bar)
      return
    }
    if (intent.kind === 'entry') {
      if (positionFor()) return
      const referencePrice = engine.executionQuote(marketKey)?.price ?? bar.open
      const qty = entryQuantity(referencePrice)
      if (!(qty > 0)) {
        if (!sizeWarningIssued) {
          warnings.push('At least one entry was skipped: position sizing produced no quantity.')
          sizeWarningIssued = true
        }
        return
      }
      const side: OrderSide = intent.side === 'long' ? 'buy' : 'sell'
      const result = engine.place({
        instrument,
        side,
        type: 'market',
        role: 'entry',
        qty,
        leverage,
        now: bar.timestamp,
      })
      if (!result.ok) {
        warn(`Entry order rejected: ${result.error ?? 'unknown reason'}`)
        return
      }
      const opened = positionFor()
      const fill = engine.state.fills.at(-1)
      if (!opened || !fill) return
      entryRecord = {
        fillTime: fill.time,
        fillIndex: engine.state.fills.length,
        qty: opened.qty,
        entryPrice: opened.entryPrice,
        fees: result.order.fees,
        positionId: opened.id,
      }
      placeProtective(opened, bar.timestamp)
      syncTrade('signal')
      return
    }
    const current = positionFor()
    if (!current) return
    const side: OrderSide = current.side === 'long' ? 'sell' : 'buy'
    const result = engine.place({
      instrument,
      side,
      type: 'market',
      qty: current.qty,
      reduceOnly: true,
      leverage: current.leverage,
      parentPositionId: current.id,
      now: bar.timestamp,
    })
    if (!result.ok) {
      warn(`Exit order rejected: ${result.error ?? 'unknown reason'}`)
      return
    }
    const reason = intent.kind === 'exit' ? intent.reason : 'signal'
    lastCloseIntent = reason
    syncTrade(reason)
  }

  // -- simulation -----------------------------------------------------------
  const progressEvery = Math.max(1, Math.floor(supplied.length / 200))
  for (let index = 0; index < supplied.length; index += 1) {
    checkAbort()
    const bar = supplied[index]
    if (index % progressEvery === 0)
      report('simulating', index, supplied.length, `Simulating candle ${index + 1} of ${supplied.length}`)

    // Data gaps are measured on the supplied sequence and never interpolated.
    if (index > 0) {
      const gap = bar.timestamp - supplied[index - 1].timestamp
      if (gap > intervalDuration * GAP_FACTOR) {
        gapWarningCount += 1
        if (gapWarningCount <= MAX_GAP_WARNINGS)
          warnings.push(
            `Data gap of ${gap} ms between ${new Date(supplied[index - 1].timestamp).toISOString()} and ${new Date(bar.timestamp).toISOString()}; candles were not interpolated.`,
          )
        else if (gapWarningCount === MAX_GAP_WARNINGS + 1)
          warnings.push('Additional data gaps were detected and are not listed individually.')
      }
    }
    if (previousBarTime !== undefined && bar.timestamp <= previousBarTime) {
      duplicateBarCount += 1
      continue
    }
    previousBarTime = bar.timestamp
    if (!validCandle(bar)) {
      invalidBarCount += 1
      continue
    }
    if (options.tradeFrom !== undefined && bar.timestamp < options.tradeFrom) continue
    // Out-of-session candles are not simulated at all: no fill, no stop, no
    // equity sample. The strategy simply waits for the next session candle.
    if (config.session && !sessionAllowed(config.session, bar.timestamp)) {
      skippedSessionBars += 1
      continue
    }
    processedBars.push(bar)

    // At this instant the candle open is the only price that exists. Observing it
    // before funding and execution keeps both anchored to data the strategy can
    // already see; the close is only observed by `advance` afterwards.
    engine.observePrice(instrument, { time: bar.timestamp, price: bar.open, source: 'last' })

    if (pendingIntent && bar.timestamp >= (pendingIntent.availableAt ?? -Infinity)) {
      const intent = pendingIntent
      pendingIntent = undefined
      executeIntent(intent, bar)
    }
    applyCrossedFunding(bar)

    const exposed = !!positionFor()
    if (exposed) exposureBars += 1
    exposure.push({ time: bar.timestamp, inMarket: exposed })
    if (openTrade) updateExcursions(bar)

    if (!engine.advance(instrument, priceBar(bar))) {
      warn(
        `Candle at ${new Date(bar.timestamp).toISOString()} was rejected by the simulation engine; it was skipped.`,
      )
      continue
    }
    syncTrade('signal')

    // Decide for the *next* candle only after this candle is complete.
    if (index < warmupIndex || pendingIntent) continue
    const current = positionFor()?.side
    const bits = scriptIntents?.[scriptIndices.get(bar.timestamp) ?? -1] ?? 0
    const checkEntries = !current || config.reversal === 'reverse'
    const wantLong = checkEntries && (scriptIntents ? !!(bits & 1) : !!groups.long && evalGroup(groups.long.entry, index, cache))
    const wantShort = checkEntries && (scriptIntents ? !!(bits & 2) : !!groups.short && evalGroup(groups.short.entry, index, cache))
    const side = wantLong === wantShort ? undefined : wantLong ? 'long' : 'short'
    const availableAt = program?.requests.length ? candleEnd(bar.timestamp, interval) : undefined
    if (current) {
      const rules = groups[current]
      const exit = scriptIntents ? !!(bits & (4 | (current === 'long' ? 8 : 16))) : !!rules && evalGroup(rules.exit, index, cache)
      if (config.reversal === 'reverse' && side && side !== current && mode === 'perp')
        pendingIntent = { kind: 'reverse', side, availableAt }
      else if (exit) pendingIntent = { kind: 'exit', reason: 'signal', availableAt }
    } else if (side) pendingIntent = { kind: 'entry', side, availableAt }
  }

  checkAbort()
  report('finalising', 0, 1, 'Finalising metrics')

  // -- end of data ----------------------------------------------------------
  // An open position is flattened at the final close so end-of-data PnL, fees
  // and funding are all part of the same result as realised trades.
  const lastBar = processedBars.at(-1)
  if (lastBar && positionFor()) {
    const current = positionFor()!
    const side: OrderSide = current.side === 'long' ? 'sell' : 'buy'
    const result = engine.place({
      instrument,
      side,
      type: 'market',
      qty: current.qty,
      reduceOnly: true,
      leverage: current.leverage,
      parentPositionId: current.id,
      now: lastBar.timestamp,
    })
    if (result.ok) lastCloseIntent = 'end-of-data'
    else
      warnings.push(
        `End-of-data close rejected (${result.error ?? 'unknown reason'}); the position is marked to the final close.`,
      )
    engine.cancelAll(marketKey, 'Backtest finished.', lastBar.timestamp)
    syncTrade('end-of-data')
    if (openTrade) {
      // The engine refused the close; still record the trade at the final close
      // rather than dropping it from the metrics.
      trades.push(buildTrade(openTrade, 'end-of-data', { price: lastBar.close, time: lastBar.timestamp }))
      openTrade = undefined
    }
  }

  const equityPoints: EquityPoint[] = engine.state.equity.map((point) => ({
    time: point.time,
    equity: point.equity,
    balance: point.balance,
  }))
  const finalEquity = processedBars.length > 0 ? engine.equityAt() : startingCapital
  const finalTime = lastBar?.timestamp ?? 0
  if (processedBars.length > 0) {
    const lastPoint = equityPoints.at(-1)
    if (lastPoint && lastPoint.time === finalTime) {
      lastPoint.equity = finalEquity
      lastPoint.balance = engine.state.balance
    } else equityPoints.push({ time: finalTime, equity: finalEquity, balance: engine.state.balance })
  }

  if (skippedSessionBars > 0)
    warnings.push(
      `${skippedSessionBars} candle(s) fell outside the configured session and were skipped.`,
    )
  if (invalidBarCount > 0) warnings.push(`${invalidBarCount} invalid candle(s) were skipped.`)
  if (duplicateBarCount > 0)
    warnings.push(`${duplicateBarCount} duplicate or out-of-order candle(s) were skipped.`)
  if (processedBars.length === 0)
    warnings.push('No candles were simulated; all supplied candles were filtered out or invalid.')

  assumptions.push(
    'An open position is closed at the final candle close with a reduce-only market order (exitReason end-of-data) so end-of-data PnL and fees are included.',
    'Protective stop-loss and take-profit orders are reduce-only stop-market orders placed right after the entry fill. A take-profit triggers only when price reaches its target on the favourable side; a stop-loss only when price reaches its stop on the adverse side.',
    'When one candle reaches several levels the intrabar order is unknowable, so the conservative precedence is used: liquidation, then stop-loss, then take-profit. A liquidation never lets a take-profit close the position first.',
    'Market-type fills (entries, discretionary exits, stop-loss fills and end-of-data closes) pay the adverse slippage assumption. Limit and take-profit fills never execute worse than their own price.',
    'A position can lose at most its isolated margin. Any loss beyond it (a gap through the liquidation price) is absorbed by a simulated insurance fund and reported separately instead of overdrawing the account.',
    'Trade PnL is net of entry/exit fees (including liquidation fees) and funding, and reflects what the wallet actually paid. MAE/MFE use the high/low of every candle held and are signed relative to the position (MAE <= 0 <= MFE, percent of entry price).',
    config.reversal === 'reverse' && mode === 'perp'
      ? 'An unambiguous opposite entry closes the current position and requests a new entry at the next open. Both fills use existing fees and slippage.'
      : 'An exit signal flattens the position before any new entry can execute.',
    'Position sizing is capped so a full-equity request still fits after fees and adverse slippage.',
  )
  if (config.session)
    assumptions.push(
      'Candles outside the session filter are skipped entirely; no entry, exit or protective fill can happen on a closed market.',
    )
  if (config.direction === 'both' && !groups.short && mode === 'perp')
    assumptions.push(
      "This saved 'both' strategy uses its legacy long-only rules until a short entry group is configured.",
    )

  const metrics = computeMetrics(trades, equityPoints, {
    startingEquity: startingCapital,
    bars: processedBars,
    exposureBars,
    totalBars: processedBars.length,
  })

  report('finalising', 1, 1, 'Backtest complete')
  return {
    id: `backtest-${config.id}-${supplied[0].timestamp}-${supplied[supplied.length - 1].timestamp}`,
    strategyId: config.id,
    strategyName: config.name,
    instrumentKey: marketKey,
    instrumentDisplay: instrument.display,
    interval,
    currency,
    from: processedBars[0]?.timestamp ?? options.from ?? supplied[0].timestamp,
    to: processedBars.at(-1)?.timestamp ?? options.to ?? supplied[supplied.length - 1].timestamp,
    bars: processedBars.length,
    metrics,
    equity: equityPoints,
    drawdown: computeDrawdown(equityPoints),
    trades,
    monthlyReturns: computeMonthlyReturns(trades, equityPoints, startingCapital),
    returnDistribution: computeReturnDistribution(trades),
    exposure,
    warnings,
    assumptions,
    status: 'ok',
    engineVersion: simulationEngineVersion,
    fundingSimulated: mode === 'perp' && fundingPoints.length > 0,
    ...(options.script ? { script: { ...options.script, runtime: runtimeVersion, startingCapital,
      makerFeeBps: tradingConfig.makerFeeBps, takerFeeBps: tradingConfig.takerFeeBps,
      slippageBps: tradingConfig.slippageBps, currency } } : {}),
    createdAt: Date.now(),
  }
}
