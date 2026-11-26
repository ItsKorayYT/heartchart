import { describe, expect, it } from 'vitest'
import { runBacktest } from '../../src/lib/backtest/engine'
import { collectRefs } from '../../src/lib/backtest/strategy'
import {
  cloneStrategy,
  createGroup,
  createStrategy,
  groupHasCondition,
  indicatorIds,
  parseSavedBacktestRuns,
  parseStrategies,
  parseStrategyConfig,
  presetStrategy,
  savedEquityCap,
  savedRunToResult,
  savedTradesCap,
  strategyPresets,
  tradesToCsv,
  trimBacktestResult,
  validateStrategy,
} from '../../src/lib/backtest/strategies'
import type { BacktestOptions, BacktestResult } from '../../src/lib/backtest/types'
import type { Candle } from '../../src/lib/market'
import type { InstrumentSnapshot } from '../../src/lib/trading/types'

const HOUR = 3_600_000
const START = Date.UTC(2024, 0, 1)

function instrument(): InstrumentSnapshot {
  return {
    key: 'binance:perp:BTCUSDT',
    exchange: 'binance',
    type: 'perp',
    symbol: 'BTCUSDT',
    base: 'BTC',
    quote: 'USDT',
    display: 'BTC/USDT',
    tickSize: 0.01,
    stepSize: 0.001,
    pricePrecision: 2,
    sizePrecision: 3,
    contractSize: 1,
    maxLeverage: 20,
    fundingIntervalHours: 8,
  }
}

/**
 * Synthetic, deterministic candles: an uptrend with two sine components so EMAs
 * cross repeatedly, plus real volume so volume/VWAP presets stay well-defined.
 * OHLC invariants hold exactly (high >= max(open, close), low <= min(open, close)).
 */
function syntheticCandles(count = 400): Candle[] {
  const bars: Candle[] = []
  let previous = 100
  for (let index = 0; index < count; index += 1) {
    const close =
      100 + index * 0.35 + 6 * Math.sin(index / 9) + 2 * Math.sin(index / 3.1)
    const open = previous
    const high = Math.max(open, close) + 1 + (index % 3) * 0.2
    const low = Math.min(open, close) - 1 - (index % 2) * 0.2
    bars.push({
      timestamp: START + index * HOUR,
      open,
      high,
      low,
      close,
      volume: 1000 + (index % 7) * 50,
      trades: 10,
    })
    previous = close
  }
  return bars
}

function options(config: BacktestOptions['config']): BacktestOptions {
  return {
    instrument: instrument(),
    interval: '1h',
    bars: syntheticCandles(),
    config,
    startingCapital: 10_000,
    currency: 'USDT',
    fees: { makerFeeBps: 2, takerFeeBps: 5 },
    slippageBps: 5,
    maintenanceMarginRate: 0.005,
  }
}

function numericMetrics(result: BacktestResult) {
  return Object.entries(result.metrics).filter(([, value]) => typeof value === 'number')
}

describe('preset strategy library', () => {
  const expectedPresets = [
    'ema-crossover',
    'rsi-levels',
    'macd-crossover',
    'bollinger-breakout',
    'supertrend-reversal',
    'donchian-breakout',
    'vwap-crossover',
    'volume-threshold',
    'combined-confluence',
  ]

  it('offers every documented preset with unique ids', () => {
    const ids = strategyPresets.map((preset) => preset.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of expectedPresets) expect(ids).toContain(id)
    expect(strategyPresets.length).toBeGreaterThanOrEqual(expectedPresets.length)
  })

  it('materialises each preset into a valid, runnable strategy', () => {
    for (const preset of strategyPresets) {
      const config = presetStrategy(preset.id, 1_000)
      expect(config, preset.id).toBeDefined()
      if (!config) continue

      expect(config.id).not.toBe(preset.id)
      expect(config.name.trim().length).toBeGreaterThan(0)
      expect(config.createdAt).toBe(1_000)

      // Every preset must have at least one real entry condition.
      expect(groupHasCondition(config.entry), preset.id).toBe(true)

      // Warmup is a sane bar count for the configured lookbacks.
      expect(config.warmup).toBeGreaterThanOrEqual(0)
      expect(config.warmup).toBeLessThanOrEqual(200)

      // Only supported indicator ids may appear anywhere in the tree.
      for (const ref of [...collectRefs(config.entry), ...collectRefs(config.exit)])
        expect(indicatorIds, `${preset.id} uses ${String(ref.id)}`).toContain(ref.id)

      // The shared validator (used by the builder/Run button) accepts every preset.
      const validation = validateStrategy(config)
      expect(validation.ok, `${preset.id}: ${validation.errors.join(' | ')}`).toBe(true)

      // Position sizing and risk are explicitly configured rather than implied.
      expect(config.positionSizing.value).toBeGreaterThan(0)
      expect(config.leverage).toBeGreaterThanOrEqual(1)
      expect(config.maxPositions).toBeGreaterThanOrEqual(1)
    }
  })

  it('demonstrates nested AND/OR groups in the combined preset', () => {
    const combined = presetStrategy('combined-confluence', 1_000)
    expect(combined?.entry.groups?.length).toBeGreaterThanOrEqual(2)
    const nestedLogic = combined?.entry.groups?.map((group) => group.logic) ?? []
    expect(nestedLogic).toContain('all')
    expect(combined?.entry.logic).toBe('any')
  })

  it('gives each materialised preset fresh condition ids and deep copies', () => {
    const first = presetStrategy('ema-crossover', 1_000)
    const second = presetStrategy('ema-crossover', 1_000)
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (!first || !second) return
    expect(first.entry.conditions[0].id).not.toBe(second.entry.conditions[0].id)
    expect(first.entry).not.toBe(second.entry)

    // Mutating one copy must never leak into the preset library.
    first.entry.conditions[0].operator = 'lt'
    const preset = presetStrategy('ema-crossover', 1_000)
    expect(preset?.entry.conditions[0].operator).toBe('crossAbove')
  })

  it('rejects an empty entry group and out-of-range leverage', () => {
    const empty = createStrategy({ entry: createGroup('all') })
    const validation = validateStrategy(empty)
    expect(validation.ok).toBe(false)
    expect(validation.fields.entry).toContain('entry condition')

    const aggressive = createStrategy({ leverage: 6 })
    const limited = validateStrategy(aggressive, { maxLeverage: 5 })
    expect(limited.ok).toBe(false)
    expect(limited.fields.leverage).toContain('5x')

    const spot = validateStrategy(createStrategy({ leverage: 3 }), { spot: true })
    expect(spot.fields.leverage).toContain('1x')
  })
})

describe('preset backtest run', () => {
  const config = presetStrategy('ema-crossover', 1_000)

  it('produces trades on synthetic trending candles', () => {
    expect(config).toBeDefined()
    if (!config) return
    const result = runBacktest(options(config))
    expect(result.bars).toBe(400)
    expect(result.trades.length).toBeGreaterThan(0)
    expect(result.metrics.totalTrades).toBe(result.trades.length)
    for (const trade of result.trades) {
      expect(Number.isFinite(trade.pnl)).toBe(true)
      expect(Number.isFinite(trade.entryPrice)).toBe(true)
      expect(trade.exitTime).toBeGreaterThanOrEqual(trade.entryTime)
      expect(trade.qty).toBeGreaterThan(0)
    }
  })

  it('is deterministic across repeated runs', () => {
    if (!config) return
    const first = runBacktest(options(config))
    const second = runBacktest(options(config))
    expect(JSON.stringify(second.trades)).toBe(JSON.stringify(first.trades))
    expect(JSON.stringify(second.metrics)).toBe(JSON.stringify(first.metrics))
    expect(JSON.stringify(second.equity)).toBe(JSON.stringify(first.equity))
    expect(second.bars).toBe(first.bars)
  })

  it('keeps every numeric metric finite', () => {
    if (!config) return
    const result = runBacktest(options(config))
    const metrics = numericMetrics(result)
    expect(metrics.length).toBeGreaterThan(10)
    for (const [key, value] of metrics)
      expect(Number.isFinite(value as number), `${key} was ${String(value)}`).toBe(true)
    for (const point of result.equity) expect(Number.isFinite(point.equity)).toBe(true)
    for (const bucket of result.returnDistribution) expect(Number.isFinite(bucket.count)).toBe(true)
  })

  it('round-trips through the saved-run copy with capped series', () => {
    if (!config) return
    const result = runBacktest(options(config))
    const saved = trimBacktestResult(result)
    expect(saved.equity.length).toBeLessThanOrEqual(savedEquityCap)
    expect(saved.trades.length).toBeLessThanOrEqual(savedTradesCap)
    expect(saved.metrics).toEqual(result.metrics)
    expect(saved.equity[0]).toEqual(result.equity[0])
    expect(saved.equity.at(-1)).toEqual(result.equity.at(-1))

    // A saved run survives JSON transport and is restored by the storage parser.
    const parsed = parseSavedBacktestRuns(JSON.parse(JSON.stringify([saved])))
    expect(parsed).toHaveLength(1)
    const restored = savedRunToResult(parsed[0])
    expect(restored.drawdown.length).toBe(parsed[0].equity.length)
    expect(restored.trades.length).toBe(saved.trades.length)
    expect(restored.metrics.totalTrades).toBe(result.metrics.totalTrades)
  })

  it('exports the trade history as CSV with one row per trade', () => {
    if (!config) return
    const result = runBacktest(options(config))
    const csv = tradesToCsv(result.trades)
    const lines = csv.split('\n')
    expect(lines).toHaveLength(result.trades.length + 1)
    expect(lines[0].startsWith('id,instrument,side,entry_time')).toBe(true)
    expect(lines[1]).toContain('BTC/USDT')
    expect(lines[1]).toContain('long')
  })
})

describe('strategy storage parsing', () => {
  it('restores valid strategies and drops unusable records', () => {
    const strategy = createStrategy({ name: 'Parsed strategy' })
    const restored = parseStrategyConfig(JSON.parse(JSON.stringify(strategy)))
    expect(restored?.id).toBe(strategy.id)
    expect(restored?.name).toBe('Parsed strategy')
    expect(restored?.entry.conditions).toHaveLength(strategy.entry.conditions.length)

    expect(parseStrategyConfig({ id: '' })).toBeUndefined()
    expect(parseStrategyConfig(null)).toBeUndefined()
    expect(parseStrategies([null, {}, { id: 'a', name: 'A' }, { id: 'a', name: 'A2' }])).toHaveLength(1)
  })

  it('clones strategies with a new identity and independent condition ids', () => {
    const strategy = createStrategy({ name: 'Original' })
    const copy = cloneStrategy(strategy, 2_000)
    expect(copy.id).not.toBe(strategy.id)
    expect(copy.name).toBe('Original copy')
    expect(copy.entry.conditions[0].id).not.toBe(strategy.entry.conditions[0].id)
    copy.entry.conditions[0].operator = 'lt'
    expect(strategy.entry.conditions[0].operator).not.toBe('lt')
  })
})
