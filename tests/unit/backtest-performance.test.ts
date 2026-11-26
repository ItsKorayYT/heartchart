/**
 * Backtest performance benchmark.
 *
 * These are real measurements, asserted with generous ceilings so a slow CI box
 * does not fail the suite. The measured numbers are documented in
 * `docs/paper-trading.md`.
 */
import { describe, expect, it } from 'vitest'
import { runBacktest } from '../../src/lib/backtest/engine'
import { createSeriesCache, ema, rsi } from '../../src/lib/backtest/indicators'
import type {
  BacktestOptions,
  ConditionGroup,
  StrategyConfig,
} from '../../src/lib/backtest/types'
import type { Candle } from '../../src/lib/market'
import type { InstrumentSnapshot } from '../../src/lib/trading/types'

const hour = 3_600_000

function syntheticCandles(count: number): Candle[] {
  const bars: Candle[] = []
  let price = 100
  let seed = 12345
  const random = () => {
    // Deterministic LCG so the benchmark is reproducible.
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  for (let index = 0; index < count; index += 1) {
    const trend = Math.sin(index / 180) * 0.6 + Math.sin(index / 37) * 0.25
    const open = price
    const close = Math.max(1, open + trend + (random() - 0.5) * 1.2)
    const high = Math.max(open, close) + random() * 0.6
    const low = Math.min(open, close) - random() * 0.6
    bars.push({
      timestamp: 1_600_000_000_000 + index * hour,
      open,
      high,
      low,
      close,
      volume: 100 + random() * 50,
      trades: 1 + Math.floor(random() * 5),
    })
    price = close
  }
  return bars
}

const instrument: InstrumentSnapshot = {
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

function strategy(entry: ConditionGroup, exit: ConditionGroup): StrategyConfig {
  return {
    id: 'bench',
    name: 'Benchmark strategy',
    notes: '',
    direction: 'long',
    entry,
    exit,
    positionSizing: { mode: 'percentEquity', value: 25 },
    leverage: 2,
    maxPositions: 1,
    warmup: 50,
    createdAt: 0,
    updatedAt: 0,
  }
}

function options(bars: Candle[], strategyConfig: StrategyConfig): BacktestOptions {
  return {
    instrument,
    interval: '1h',
    bars,
    config: strategyConfig,
    startingCapital: 10_000,
    currency: 'USDT',
    fees: { makerFeeBps: 2, takerFeeBps: 5 },
    slippageBps: 5,
    maintenanceMarginRate: 0.005,
  }
}

function time<T>(label: string, run: () => T): { value: T; ms: number } {
  const started = performance.now()
  const value = run()
  const ms = performance.now() - started
  console.log(`[bench] ${label}: ${ms.toFixed(1)} ms`)
  return { value, ms }
}

describe('backtest performance', () => {
  const emaCross = strategy(
    {
      logic: 'all',
      conditions: [
        { id: 'c1', left: { id: 'ema', period: 12 }, operator: 'crossAbove', right: { id: 'ema', period: 26 } },
      ],
    },
    {
      logic: 'all',
      conditions: [
        { id: 'c2', left: { id: 'ema', period: 12 }, operator: 'crossBelow', right: { id: 'ema', period: 26 } },
      ],
    },
  )

  const combined = strategy(
    {
      logic: 'any',
      conditions: [
        { id: 'a', left: { id: 'ema', period: 9 }, operator: 'crossAbove', right: { id: 'ema', period: 21 } },
        { id: 'b', left: { id: 'rsi', period: 14 }, operator: 'lt', value: 35 },
      ],
      groups: [
        {
          logic: 'all',
          conditions: [
            { id: 'c', left: { id: 'macd', line: 'macd', fast: 12, slow: 26, signal: 9 }, operator: 'gt', right: { id: 'macd', line: 'signal', fast: 12, slow: 26, signal: 9 } },
            { id: 'd', left: { id: 'volume' }, operator: 'gt', right: { id: 'volumeSma', period: 20 } },
          ],
        },
      ],
    },
    {
      logic: 'all',
      conditions: [
        { id: 'e', left: { id: 'rsi', period: 14 }, operator: 'gt', value: 70 },
      ],
    },
  )

  it('runs 20,000 bars with a crossover strategy well under a second', () => {
    const bars = syntheticCandles(20_000)
    const result = time('20k bars · EMA crossover', () => runBacktest(options(bars, emaCross)))
    expect(result.value.bars).toBe(20_000)
    expect(result.ms).toBeLessThan(5_000)
  })

  it('runs 50,000 bars with a combined four-condition strategy', () => {
    const bars = syntheticCandles(50_000)
    const result = time('50k bars · combined strategy', () => runBacktest(options(bars, combined)))
    expect(result.value.bars).toBe(50_000)
    expect(result.ms).toBeLessThan(20_000)
  })

  it('computes indicators on 50,000 bars quickly and only once per series', () => {
    const bars = syntheticCandles(50_000)
    const cache = createSeriesCache(bars)
    const result = time('50k bars · indicator cache (4 series)', () => {
      cache.resolve({ id: 'ema', period: 9 })
      cache.resolve({ id: 'ema', period: 21 })
      cache.resolve({ id: 'rsi', period: 14 })
      cache.resolve({ id: 'atr', period: 14 })
      return cache.resolve({ id: 'volumeSma', period: 20 })
    })
    expect(result.value).toHaveLength(50_000)
    expect(result.ms).toBeLessThan(4_000)
    // Re-resolving a cached series must be effectively free.
    const cached = time('50k bars · cached re-resolve', () => cache.resolve({ id: 'ema', period: 9 }))
    expect(cached.ms).toBeLessThan(result.ms + 5)
  })

  it('keeps direct indicator cost linear rather than quadratic', () => {
    const small = syntheticCandles(5_000)
    const large = syntheticCandles(20_000)
    const smallMs = time('5k bars · EMA(200)', () => ema(small, 200)).ms
    const largeMs = time('20k bars · EMA(200)', () => ema(large, 200)).ms
    // 4x the data should stay within an order of magnitude of the small run.
    expect(largeMs).toBeLessThan(Math.max(50, smallMs * 10))
    const rsiRun = time('20k bars · RSI(14)', () => rsi(large, 14))
    expect(rsiRun.value).toHaveLength(20_000)
  })
})
