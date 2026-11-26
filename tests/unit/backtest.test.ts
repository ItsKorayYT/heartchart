import { describe, expect, it } from 'vitest'
import { runBacktest, type BacktestControl } from '../../src/lib/backtest/engine'
import {
  computeDrawdown,
  computeMetrics,
  computeMonthlyReturns,
  computeReturnDistribution,
} from '../../src/lib/backtest/metrics'
import {
  describeCondition,
  describeGroup,
  evalCondition,
  evalGroup,
  sessionAllowed,
} from '../../src/lib/backtest/strategy'
import { createSeriesCache } from '../../src/lib/backtest/indicators'
import * as backtestApi from '../../src/lib/backtest'
import {
  createBacktestClient,
  isBacktestSupported,
  isBacktestWorker,
} from '../../src/lib/backtest/worker'
import type {
  BacktestOptions,
  BacktestTrade,
  Condition,
  ConditionGroup,
  StrategyConfig,
} from '../../src/lib/backtest/types'
import type { EquityPoint, InstrumentSnapshot } from '../../src/lib/trading/types'
import type { Candle } from '../../src/lib/market'

const HOUR = 3_600_000
const DAY = 86_400_000
const START = Date.UTC(2024, 0, 1)
const CAPITAL = 10_000

function instrument(overrides: Partial<InstrumentSnapshot> = {}): InstrumentSnapshot {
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
    ...overrides,
  }
}

function bar(
  timestamp: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100,
): Candle {
  return { timestamp, open, high, low, close, volume, trades: 10 }
}

/** Flat-OHLC bars from the supplied closes, one hour apart by default. */
function flatBars(values: number[], start = START, step = HOUR): Candle[] {
  return values.map((value, index) => bar(start + index * step, value, value + 1, value - 1, value))
}

const alwaysTrue: ConditionGroup = {
  logic: 'all',
  conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 0 }],
}

const neverTrue: ConditionGroup = {
  logic: 'all',
  conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 1e12 }],
}

const emptyGroup: ConditionGroup = { logic: 'all', conditions: [] }

function config(overrides: Partial<StrategyConfig> = {}): StrategyConfig {
  return {
    id: 'test-strategy',
    name: 'Test Strategy',
    notes: '',
    direction: 'long',
    entry: alwaysTrue,
    exit: emptyGroup,
    positionSizing: { mode: 'fixedQty', value: 1 },
    leverage: 1,
    maxPositions: 1,
    warmup: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

function options(overrides: Partial<BacktestOptions> = {}): BacktestOptions {
  return {
    instrument: instrument(),
    interval: '1h',
    bars: flatBars([100, 101, 102, 103]),
    config: config(),
    startingCapital: CAPITAL,
    currency: 'USDT',
    fees: { makerFeeBps: 0, takerFeeBps: 0 },
    slippageBps: 0,
    maintenanceMarginRate: 0.005,
    ...overrides,
  }
}

function abortError(callback: () => unknown): Error {
  try {
    callback()
  } catch (error) {
    return error as Error
  }
  throw new Error('Expected the callback to throw')
}

// ---------------------------------------------------------------------------
// Condition evaluation
// ---------------------------------------------------------------------------

describe('condition evaluation', () => {
  const bars = flatBars([1, 2, 3, 4, 5])
  const cache = createSeriesCache(bars)

  it('compares a series against a constant', () => {
    const gt: Condition = { id: 'c', left: { id: 'price' }, operator: 'gt', value: 3 }
    expect(evalCondition(gt, 2, cache)).toBe(false)
    expect(evalCondition(gt, 3, cache)).toBe(true)
    const gte: Condition = { id: 'c', left: { id: 'price' }, operator: 'gte', value: 3 }
    expect(evalCondition(gte, 2, cache)).toBe(true)
    const lt: Condition = { id: 'c', left: { id: 'price' }, operator: 'lt', value: 3 }
    expect(evalCondition(lt, 1, cache)).toBe(true)
    expect(evalCondition(lt, 2, cache)).toBe(false)
    const lte: Condition = { id: 'c', left: { id: 'price' }, operator: 'lte', value: 3 }
    expect(evalCondition(lte, 2, cache)).toBe(true)
  })

  it('compares two series', () => {
    // SMA(2) is behind the rising close, so close > SMA(2) at every defined slot.
    const condition: Condition = {
      id: 'c',
      left: { id: 'price' },
      operator: 'gt',
      right: { id: 'sma', period: 2 },
    }
    expect(evalCondition(condition, 0, cache)).toBe(false)
    expect(evalCondition(condition, 1, cache)).toBe(true)
  })

  it('detects crossings only when both sides are defined on both candles', () => {
    const above: Condition = { id: 'c', left: { id: 'price' }, operator: 'crossAbove', value: 3 }
    // close 3 -> 4 between index 2 and 3.
    expect(evalCondition(above, 2, cache)).toBe(false)
    expect(evalCondition(above, 3, cache)).toBe(true)

    const belowCache = createSeriesCache(flatBars([5, 4, 3, 2]))
    const below: Condition = { id: 'c', left: { id: 'price' }, operator: 'crossBelow', value: 3.5 }
    expect(evalCondition(below, 2, belowCache)).toBe(true)
    expect(evalCondition(below, 3, belowCache)).toBe(false)

    // SMA(5) is only defined on the final candle, so no cross can be evaluated.
    const warmupCross: Condition = {
      id: 'c',
      left: { id: 'sma', period: 5 },
      operator: 'crossAbove',
      value: 0,
    }
    expect(evalCondition(warmupCross, 4, cache)).toBe(false)
  })

  it('evaluates rising and falling against the previous value', () => {
    const rising: Condition = { id: 'c', left: { id: 'price' }, operator: 'rising' }
    const falling: Condition = { id: 'c', left: { id: 'price' }, operator: 'falling' }
    expect(evalCondition(rising, 0, cache)).toBe(false)
    expect(evalCondition(rising, 2, cache)).toBe(true)
    expect(evalCondition(falling, 2, cache)).toBe(false)
    const fallCache = createSeriesCache(flatBars([5, 4, 3]))
    expect(evalCondition(falling, 2, fallCache)).toBe(true)
  })

  it('treats unknown operands as false', () => {
    // A missing constant and a series that is still warming up are both unknown.
    expect(evalCondition({ id: 'c', left: { id: 'price' }, operator: 'gt' }, 3, cache)).toBe(false)
    const warming: Condition = {
      id: 'c',
      left: { id: 'sma', period: 10 },
      operator: 'gt',
      value: 0,
    }
    expect(evalCondition(warming, 4, cache)).toBe(false)
  })

  it('nests groups with AND / OR and treats empty groups as false', () => {
    const priceAboveZero: Condition = { id: 'a', left: { id: 'price' }, operator: 'gt', value: 0 }
    const priceAboveTen: Condition = { id: 'b', left: { id: 'price' }, operator: 'gt', value: 10 }
    const all: ConditionGroup = { logic: 'all', conditions: [priceAboveZero] }
    const any: ConditionGroup = { logic: 'any', conditions: [priceAboveTen, priceAboveZero] }
    expect(evalGroup(all, 3, cache)).toBe(true)
    expect(evalGroup(any, 3, cache)).toBe(true)
    expect(evalGroup(emptyGroup, 3, cache)).toBe(false)
    expect(evalGroup({ logic: 'all', conditions: [], groups: [emptyGroup] }, 3, cache)).toBe(false)

    const nested: ConditionGroup = {
      logic: 'any',
      conditions: [priceAboveTen],
      groups: [{ logic: 'all', conditions: [priceAboveZero] }],
    }
    expect(evalGroup(nested, 3, cache)).toBe(true)
    const nestedAll: ConditionGroup = {
      logic: 'all',
      conditions: [priceAboveZero],
      groups: [{ logic: 'any', conditions: [priceAboveTen] }],
    }
    expect(evalGroup(nestedAll, 3, cache)).toBe(false)
  })

  it('applies a UTC weekday and minute session filter', () => {
    const monday = Date.UTC(2024, 0, 1, 14, 30) // Monday 14:30 UTC
    expect(sessionAllowed(undefined, monday)).toBe(true)
    expect(sessionAllowed({ mode: 'any' }, monday)).toBe(true)
    expect(sessionAllowed({ mode: 'weekdays', weekdays: [1, 2, 3, 4, 5] }, monday)).toBe(true)
    expect(sessionAllowed({ mode: 'weekdays', weekdays: [0, 6] }, monday)).toBe(false)
    // 09:30 = 570, 16:00 = 960.
    expect(
      sessionAllowed({ mode: 'custom', startMinute: 570, endMinute: 960 }, monday),
    ).toBe(true)
    expect(
      sessionAllowed({ mode: 'custom', startMinute: 570, endMinute: 600 }, monday),
    ).toBe(false)
    // A window that crosses midnight: 22:00 - 02:00.
    const late = Date.UTC(2024, 0, 1, 23, 0)
    const early = Date.UTC(2024, 0, 2, 1, 0)
    expect(sessionAllowed({ mode: 'custom', startMinute: 1320, endMinute: 120 }, late)).toBe(true)
    expect(sessionAllowed({ mode: 'custom', startMinute: 1320, endMinute: 120 }, early)).toBe(true)
    expect(
      sessionAllowed({ mode: 'custom', startMinute: 1320, endMinute: 120 }, monday),
    ).toBe(false)
  })

  it('describes conditions and groups as short plain text', () => {
    expect(
      describeCondition({
        id: 'c',
        left: { id: 'ema', period: 9 },
        operator: 'crossAbove',
        right: { id: 'ema', period: 21 },
      }),
    ).toBe('EMA(9) crosses above EMA(21)')
    expect(
      describeCondition({ id: 'c', left: { id: 'rsi', period: 14 }, operator: 'gt', value: 70 }),
    ).toBe('RSI(14) > 70')
    expect(describeGroup(emptyGroup)).toBe('(empty)')
    expect(
      describeGroup({
        logic: 'all',
        conditions: [{ id: 'a', left: { id: 'price' }, operator: 'gt', value: 1 }],
        groups: [
          {
            logic: 'any',
            conditions: [{ id: 'b', left: { id: 'rsi', period: 14 }, operator: 'lt', value: 30 }],
          },
        ],
      }),
    ).toBe('Price(close) > 1 AND (RSI(14) < 30)')
  })
})

// ---------------------------------------------------------------------------
// Engine behaviour
// ---------------------------------------------------------------------------

describe('look-ahead protection', () => {
  it('executes a signal at the next candle open, not the signal close', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 110, 112, 108, 111),
      bar(START + 2 * HOUR, 120, 122, 118, 121),
      bar(START + 3 * HOUR, 130, 132, 128, 131),
    ]
    const result = runBacktest(options({ bars }))
    expect(result.trades).toHaveLength(1)
    const trade = result.trades[0]
    // Signal on candle 0 close, fill on candle 1 open.
    expect(trade.entryTime).toBe(START + HOUR)
    expect(trade.entryPrice).toBe(110)
    // Held to the final close (131) because the exit group is empty.
    expect(trade.exitTime).toBe(START + 3 * HOUR)
    expect(trade.exitPrice).toBe(131)
    expect(trade.pnl).toBeCloseTo(21, 9)
  })

  it('never fills a signal that appears on the final candle', () => {
    const bars = flatBars([100, 101, 200])
    const entry: ConditionGroup = {
      logic: 'all',
      conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 150 }],
    }
    const cache = createSeriesCache(bars)
    // The signal is genuine on the last completed candle …
    expect(evalGroup(entry, 2, cache)).toBe(true)
    const result = runBacktest(options({ bars, config: config({ entry }) }))
    // … but there is no next candle to execute at.
    expect(result.trades).toHaveLength(0)
    expect(result.metrics.netProfit).toBe(0)
  })

  it('suppresses signals until the configured warmup has elapsed', () => {
    const bars = flatBars([100, 101, 102, 103, 104, 105])
    const result = runBacktest(options({ bars, config: config({ warmup: 2 }) }))
    expect(result.trades).toHaveLength(1)
    // First evaluable candle is index 2, so the fill is on index 3.
    expect(result.trades[0].entryTime).toBe(START + 3 * HOUR)
    expect(result.trades[0].entryPrice).toBe(103)
  })

  it('suppresses signals until referenced indicators are defined', () => {
    const bars = flatBars([1, 2, 3, 4])
    const entry: ConditionGroup = {
      logic: 'all',
      conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', right: { id: 'sma', period: 3 } }],
    }
    const result = runBacktest(options({ bars, config: config({ entry }) }))
    expect(result.trades).toHaveLength(1)
    // SMA(3) is first defined on index 2, so the first fill is index 3 open.
    expect(result.trades[0].entryTime).toBe(START + 3 * HOUR)
  })
})

describe('data handling', () => {
  it('warns about missing candles without interpolating or trading', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 100, 101, 99, 100),
      // A four-hour hole: 5h - 1h > 1.5 * 1h.
      bar(START + 5 * HOUR, 100, 101, 99, 100),
    ]
    const result = runBacktest(options({ bars, config: config({ entry: neverTrue }) }))
    expect(result.trades).toHaveLength(0)
    expect(result.warnings.some((warning) => /Data gap/.test(warning))).toBe(true)
    // Every supplied candle was still simulated; no synthetic candle was added.
    expect(result.bars).toBe(3)
  })

  it('skips candles outside the session filter and reports them', () => {
    // 2024-01-06 is a Saturday, 2024-01-07 a Sunday.
    const saturday = Date.UTC(2024, 0, 6)
    const bars = [
      bar(saturday, 100, 101, 99, 100),
      bar(saturday + DAY, 100, 101, 99, 100),
    ]
    const result = runBacktest(
      options({
        bars,
        config: config({ session: { mode: 'weekdays', weekdays: [1, 2, 3, 4, 5] } }),
      }),
    )
    expect(result.trades).toHaveLength(0)
    expect(result.bars).toBe(0)
    expect(result.warnings.some((warning) => /outside the configured session/.test(warning))).toBe(
      true,
    )
  })

  it('executes a pending signal on the next in-session candle', () => {
    const friday = Date.UTC(2024, 0, 5) // Friday
    const monday = Date.UTC(2024, 0, 8)
    const bars = [
      bar(friday, 100, 101, 99, 100),
      bar(monday, 110, 111, 109, 110),
    ]
    const result = runBacktest(
      options({
        bars,
        config: config({ session: { mode: 'weekdays', weekdays: [1, 2, 3, 4, 5] } }),
      }),
    )
    expect(result.trades).toHaveLength(1)
    expect(result.trades[0].entryTime).toBe(monday)
    expect(result.trades[0].entryPrice).toBe(110)
  })

  it('skips structurally invalid candles', () => {
    const bars = [bar(START, 100, 90, 95, 100), bar(START + HOUR, 100, 101, 99, 100)]
    const result = runBacktest(options({ bars, config: config({ entry: neverTrue }) }))
    expect(result.warnings.some((warning) => /invalid candle/.test(warning))).toBe(true)
    expect(result.bars).toBe(1)
  })
})

describe('execution and protective orders', () => {
  it('closes on an exit signal at the next candle open', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 101, 102, 100, 101),
      bar(START + 2 * HOUR, 102, 108, 101, 107),
      bar(START + 3 * HOUR, 106, 107, 105, 106),
    ]
    const exit: ConditionGroup = {
      logic: 'all',
      conditions: [{ id: 'c', left: { id: 'price' }, operator: 'gt', value: 105 }],
    }
    const result = runBacktest(options({ bars, config: config({ exit }) }))
    expect(result.trades).toHaveLength(1)
    const trade = result.trades[0]
    // Entry at candle 1 open (101); exit signal on candle 2 close, filled at
    // candle 3 open (106).
    expect(trade.entryPrice).toBe(101)
    expect(trade.exitReason).toBe('signal')
    expect(trade.exitPrice).toBe(106)
    expect(trade.exitTime).toBe(START + 3 * HOUR)
    expect(trade.pnl).toBeCloseTo(5, 9)
  })

  it('stops out on the stop-loss trigger and reports the exit reason', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      // Entry at 100, stop at 95, low 90: fills at min(trigger, open) = 95.
      bar(START + HOUR, 100, 102, 90, 96),
      bar(START + 2 * HOUR, 96, 97, 95, 96),
    ]
    const result = runBacktest(options({ bars, config: config({ stopLossPct: 5 }) }))
    const trade = result.trades[0]
    expect(trade.exitReason).toBe('stop-loss')
    expect(trade.exitPrice).toBe(95)
    expect(trade.pnl).toBeCloseTo(-5, 9)
    expect(trade.exitTime).toBe(START + HOUR)
  })

  it('takes profit on the take-profit trigger and reports the exit reason', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 100, 110, 99, 105),
      bar(START + 2 * HOUR, 105, 106, 104, 105),
    ]
    const result = runBacktest(options({ bars, config: config({ takeProfitPct: 5 }) }))
    const trade = result.trades[0]
    expect(trade.exitReason).toBe('take-profit')
    expect(trade.exitPrice).toBe(105)
    expect(trade.pnl).toBeCloseTo(5, 9)
  })

  it('assumes the stop-loss fills first when one candle touches both levels', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 100, 110, 90, 101),
      bar(START + 2 * HOUR, 101, 102, 100, 101),
    ]
    const result = runBacktest(
      options({ bars, config: config({ stopLossPct: 5, takeProfitPct: 5 }) }),
    )
    expect(result.trades[0].exitReason).toBe('stop-loss')
    expect(result.trades[0].exitPrice).toBe(95)
  })

  it('records MAE and MFE as signed percentages of the entry price', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 100, 108, 94, 100),
      bar(START + 2 * HOUR, 100, 103, 97, 100),
    ]
    const result = runBacktest(options({ bars }))
    const trade = result.trades[0]
    // Lowest low 94 is -6% of the 100 entry; highest high 108 is +8%.
    expect(trade.maePct).toBeCloseTo(-6, 9)
    expect(trade.mfePct).toBeCloseTo(8, 9)
    expect(trade.maePct).toBeLessThanOrEqual(0)
    expect(trade.mfePct).toBeGreaterThanOrEqual(0)
  })

  it('keeps at most one position per instrument even with a larger maxPositions', () => {
    const bars = flatBars([100, 101, 102, 103, 104, 105])
    const result = runBacktest(options({ bars, config: config({ maxPositions: 4 }) }))
    expect(result.trades).toHaveLength(1)
    expect(
      result.warnings.some((warning) => /one position per instrument/i.test(warning)),
    ).toBe(true)
  })

  it('closes an open position at the final close with exitReason end-of-data', () => {
    const bars = flatBars([100, 101, 102, 103])
    const result = runBacktest(options({ bars }))
    const trade = result.trades[0]
    expect(trade.exitReason).toBe('end-of-data')
    expect(trade.exitPrice).toBe(103)
    // The final equity point matches the metric ending equity.
    expect(result.equity.at(-1)?.equity).toBeCloseTo(result.metrics.endingEquity, 9)
    expect(result.assumptions.some((line) => /end-of-data/.test(line))).toBe(true)
  })
})

describe('fees, slippage and funding', () => {
  it('reduces net profit when taker fees are applied', () => {
    const bars = flatBars([100, 101, 102, 103, 104, 105, 106, 107, 108, 109])
    const free = runBacktest(options({ bars }))
    const charged = runBacktest(
      options({ bars, fees: { makerFeeBps: 0, takerFeeBps: 50 } }),
    )
    expect(free.metrics.netProfit).toBeGreaterThan(charged.metrics.netProfit)
    expect(charged.metrics.totalFees).toBeGreaterThan(0)
    expect(charged.metrics.netProfit).toBeCloseTo(
      free.metrics.netProfit - charged.metrics.totalFees,
      6,
    )
  })

  it('applies supplied funding points only', () => {
    const bars = [
      bar(START, 100, 101, 99, 100),
      bar(START + HOUR, 100, 101, 99, 100),
      bar(START + 2 * HOUR, 100, 101, 99, 100),
      bar(START + 3 * HOUR, 110, 111, 109, 110),
    ]
    const funded = runBacktest(
      options({
        bars,
        funding: [{ time: START + 2 * HOUR, rate: 0.001 }],
      }),
    )
    // qty 1 at the 100 mark pays 1 * 100 * 0.001 = 0.1.
    expect(funded.trades[0].funding).toBeCloseTo(0.1, 9)
    expect(funded.metrics.totalFunding).toBeCloseTo(0.1, 9)
    expect(funded.trades[0].pnl).toBeCloseTo(9.9, 9)

    const unfunded = runBacktest(options({ bars }))
    expect(unfunded.metrics.totalFunding).toBe(0)
    expect(unfunded.trades[0].pnl).toBeCloseTo(10, 9)
  })
})

describe('determinism and cancellation', () => {
  function trendingBars(count = 40): Candle[] {
    return Array.from({ length: count }, (_, index) => {
      const open = 100 + index * 0.5 + Math.sin(index / 4) * 3
      const close = open + Math.sin(index / 2) * 2
      return bar(
        START + index * HOUR,
        open,
        Math.max(open, close) + 1,
        Math.min(open, close) - 1,
        close,
        100 + index,
      )
    })
  }

  const strategy = config({
    entry: {
      logic: 'all',
      conditions: [
        {
          id: 'cross',
          left: { id: 'ema', period: 3 },
          operator: 'crossAbove',
          right: { id: 'ema', period: 8 },
        },
      ],
    },
    exit: {
      logic: 'any',
      conditions: [{ id: 'rsi', left: { id: 'rsi', period: 3 }, operator: 'lt', value: 40 }],
    },
    stopLossPct: 2,
    takeProfitPct: 4,
    positionSizing: { mode: 'percentEquity', value: 25 },
    leverage: 3,
    warmup: 12,
  })

  const deterministicOptions = options({
    bars: trendingBars(),
    config: strategy,
    fees: { makerFeeBps: 2, takerFeeBps: 5 },
    slippageBps: 4,
    funding: [
      { time: START + 14 * HOUR, rate: 0.0001 },
      { time: START + 26 * HOUR, rate: -0.0002 },
    ],
  })

  it('produces identical results on repeated runs', () => {
    const first = runBacktest(deterministicOptions)
    const second = runBacktest(deterministicOptions)
    expect(second.metrics).toEqual(first.metrics)
    expect(second.trades).toEqual(first.trades)
    expect(second.equity).toEqual(first.equity)
    expect(second.drawdown).toEqual(first.drawdown)
    expect(second.exposure).toEqual(first.exposure)
    expect(second.monthlyReturns).toEqual(first.monthlyReturns)
    expect(second.returnDistribution).toEqual(first.returnDistribution)
    expect(second.warnings).toEqual(first.warnings)
    expect(second.assumptions).toEqual(first.assumptions)
    expect(second.id).toBe(first.id)
  })

  it('throws an AbortError for a pre-aborted run', () => {
    const controller = new AbortController()
    controller.abort()
    const error = abortError(() => runBacktest(options(), { signal: controller.signal }))
    expect(error.name).toBe('AbortError')
    expect(error.message).toMatch(/cancelled/i)
  })

  it('checks the abort signal between candles', () => {
    const bars = flatBars(Array.from({ length: 60 }, (_, index) => 100 + index))
    const controller = new AbortController()
    const control: BacktestControl = {
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.phase === 'simulating' && progress.completed >= 10) controller.abort()
      },
    }
    const error = abortError(() => runBacktest(options({ bars }), control))
    expect(error.name).toBe('AbortError')
  })
})

describe('direction handling', () => {
  it('simulates both as long-only and says so', () => {
    const bars = flatBars([100, 101, 102, 103])
    const result = runBacktest(options({ bars, config: config({ direction: 'both' }) }))
    expect(result.trades[0].side).toBe('long')
    expect(result.warnings.some((warning) => /long-only/.test(warning))).toBe(true)
    expect(result.assumptions.some((line) => /long-only/.test(line))).toBe(true)
  })

  it('opens short positions for a short strategy', () => {
    const bars = flatBars([100, 101, 102, 103])
    const result = runBacktest(options({ bars, config: config({ direction: 'short' }) }))
    expect(result.trades[0].side).toBe('short')
    // Entered at 101, closed at 103: a short loses 2.
    expect(result.trades[0].pnl).toBeCloseTo(-2, 9)
  })

  it('refuses to short a spot account', () => {
    const spot = instrument({ key: 'binance:spot:BTCUSDT', type: 'spot', symbol: 'BTCUSDT' })
    const bars = flatBars([100, 101, 102, 103])
    const result = runBacktest(
      options({ instrument: spot, bars, config: config({ direction: 'short' }) }),
    )
    expect(result.trades).toHaveLength(0)
    expect(result.warnings.some((warning) => /cannot open short positions/.test(warning))).toBe(
      true,
    )
  })
})

describe('worker module', () => {
  it('imports safely outside a worker and reports support honestly', () => {
    // Importing the worker module on the main thread must not attach listeners.
    expect(isBacktestWorker).toBe(false)
    expect(isBacktestSupported()).toBe(false)
  })

  it('rejects cleanly when no Worker implementation exists', async () => {
    const client = createBacktestClient()
    await expect(client.run(options())).rejects.toThrow(/Web Workers are not available/)
    client.terminate()
  })

  it('exposes the public API through the barrel', () => {
    expect(typeof backtestApi.runBacktest).toBe('function')
    expect(typeof backtestApi.createSeriesCache).toBe('function')
    expect(typeof backtestApi.evalGroup).toBe('function')
    expect(typeof backtestApi.describeCondition).toBe('function')
    expect(typeof backtestApi.computeMetrics).toBe('function')
    expect(typeof backtestApi.createBacktestClient).toBe('function')
    expect(backtestApi.backtestAssumptions.length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

function trade(overrides: Partial<BacktestTrade> = {}): BacktestTrade {
  return {
    id: 'trade',
    marketKey: 'binance:perp:BTCUSDT',
    instrumentDisplay: 'BTC/USDT',
    side: 'long',
    entryTime: -1,
    exitTime: 0,
    entryPrice: 100,
    exitPrice: 100,
    qty: 1,
    notional: 100,
    leverage: 1,
    pnl: 0,
    pnlPct: 0,
    fees: 0,
    funding: 0,
    durationMs: 1_000,
    exitReason: 'signal',
    maePct: 0,
    mfePct: 0,
    ...overrides,
  }
}

const sampleEquity: EquityPoint[] = [
  { time: 0, equity: 1_000, balance: 1_000 },
  { time: 1, equity: 1_100, balance: 1_100 },
  { time: 2, equity: 1_150, balance: 1_150 },
  { time: 3, equity: 1_120, balance: 1_120 },
  { time: 4, equity: 1_120, balance: 1_120 },
]

const MS_PER_YEAR = 365.25 * 24 * 60 * 60 * 1000

describe('metrics', () => {
  const trades: BacktestTrade[] = [
    trade({ id: '1', pnl: 100, fees: 1, funding: 0 }),
    trade({ id: '2', pnl: 50, fees: 2 }),
    trade({ id: '3', pnl: -30, fees: 3, side: 'short' }),
    trade({ id: '4', pnl: 0, side: 'short' }),
  ]

  it('computes win rate, profit factor and averages', () => {
    const metrics = computeMetrics(trades, sampleEquity, {
      startingEquity: 1_000,
      bars: [],
      exposureBars: 2,
      totalBars: 4,
    })
    expect(metrics.startingEquity).toBe(1_000)
    expect(metrics.endingEquity).toBe(1_120)
    expect(metrics.netProfit).toBe(120)
    expect(metrics.returnPct).toBe(12)
    expect(metrics.totalTrades).toBe(4)
    expect(metrics.wins).toBe(2)
    expect(metrics.losses).toBe(1)
    expect(metrics.breakEven).toBe(1)
    expect(metrics.winRate).toBe(50)
    // (100 + 50) / 30
    expect(metrics.profitFactor).toBe(5)
    expect(metrics.averageWin).toBe(75)
    expect(metrics.averageLoss).toBe(-30)
    expect(metrics.totalFees).toBe(6)
    expect(metrics.longTrades).toBe(2)
    expect(metrics.shortTrades).toBe(2)
    expect(metrics.longPnl).toBe(150)
    expect(metrics.shortPnl).toBe(-30)
    expect(metrics.averageTradeDurationMs).toBe(1_000)
    expect(metrics.exposurePct).toBe(50)
  })

  it('computes max drawdown from the equity curve', () => {
    const metrics = computeMetrics(trades, sampleEquity, {
      startingEquity: 1_000,
      bars: [],
      exposureBars: 0,
      totalBars: 0,
    })
    expect(metrics.maxDrawdown).toBeCloseTo(30, 9)
    expect(metrics.maxDrawdownPct).toBeCloseTo((30 / 1_150) * 100, 9)
    expect(computeDrawdown(sampleEquity)).toEqual([
      { time: 0, pct: 0 },
      { time: 1, pct: 0 },
      { time: 2, pct: 0 },
      { time: 3, pct: (30 / 1_150) * 100 },
      { time: 4, pct: (30 / 1_150) * 100 },
    ])
  })

  it('annualises Sharpe and Sortino from per-trade returns', () => {
    const metrics = computeMetrics(trades, sampleEquity, {
      startingEquity: 1_000,
      bars: [],
      exposureBars: 0,
      totalBars: 0,
    })
    // Trades enter before the first equity sample, so all use 1_000 equity.
    const returns = [0.1, 0.05, -0.03, 0]
    const mean = 0.03
    const deviation = Math.sqrt(0.0098 / 3)
    const downside = Math.sqrt(0.0009 / 4)
    const annualisation = Math.sqrt(MS_PER_YEAR / 1_000)
    expect(metrics.ratiosUnavailable).toBe(false)
    expect(metrics.sharpe).toBeCloseTo((mean / deviation) * annualisation, 6)
    expect(metrics.sortino).toBeCloseTo((mean / downside) * annualisation, 6)
    expect(metrics.sharpe).toBeGreaterThan(0)
    expect(metrics.sortino).toBeGreaterThan(metrics.sharpe)
    expect(returns).toHaveLength(4)
  })

  it('never invents a ratio that cannot be computed honestly', () => {
    const single = computeMetrics([trade({ pnl: 10 })], sampleEquity, {
      startingEquity: 1_000,
      bars: [],
      exposureBars: 0,
      totalBars: 0,
    })
    expect(single.sharpe).toBe(0)
    expect(single.sortino).toBe(0)
    expect(single.ratiosUnavailable).toBe(true)

    const identical = computeMetrics(
      [trade({ pnl: 10 }), trade({ pnl: 10 })],
      sampleEquity,
      { startingEquity: 1_000, bars: [], exposureBars: 0, totalBars: 0 },
    )
    // Identical returns have zero deviation -> nothing to annualise.
    expect(identical.sharpe).toBe(0)
    expect(identical.ratiosUnavailable).toBe(true)

    const allWins = computeMetrics(
      [trade({ pnl: 10 }), trade({ pnl: 20 }), trade({ pnl: 5 })],
      sampleEquity,
      { startingEquity: 1_000, bars: [], exposureBars: 0, totalBars: 0 },
    )
    // No downside sample: Sortino is undefined, so both ratios are withheld.
    expect(allWins.ratiosUnavailable).toBe(true)
    expect(allWins.sortino).toBe(0)
  })

  it('caps the profit factor at a finite sentinel', () => {
    const noLosses = computeMetrics([trade({ pnl: 10 })], sampleEquity, {
      startingEquity: 1_000,
      bars: [],
      exposureBars: 0,
      totalBars: 0,
    })
    expect(noLosses.profitFactor).toBe(999)
    const noTrades = computeMetrics([], sampleEquity, {
      startingEquity: 1_000,
      bars: [],
      exposureBars: 0,
      totalBars: 0,
    })
    expect(noTrades.profitFactor).toBe(0)
    expect(noTrades.winRate).toBe(0)
  })

  it('buckets monthly returns by the UTC exit month', () => {
    const monthlyTrades = [
      trade({ exitTime: Date.UTC(2024, 0, 15), pnl: 100 }),
      trade({ exitTime: Date.UTC(2024, 1, 10), pnl: -50 }),
    ]
    const equity: EquityPoint[] = [
      { time: Date.UTC(2023, 11, 31), equity: 1_000, balance: 1_000 },
      { time: Date.UTC(2024, 0, 31), equity: 1_100, balance: 1_100 },
      { time: Date.UTC(2024, 1, 29), equity: 1_050, balance: 1_050 },
    ]
    const monthly = computeMonthlyReturns(monthlyTrades, equity, 1_000)
    expect(monthly.map((entry) => entry.month)).toEqual(['2024-01', '2024-02'])
    expect(monthly[0].trades).toBe(1)
    expect(monthly[0].returnPct).toBeCloseTo(10, 9)
    expect(monthly[1].returnPct).toBeCloseTo((-50 / 1_100) * 100, 9)
  })

  it('builds a return distribution over the documented buckets', () => {
    const distribution = computeReturnDistribution([
      trade({ pnlPct: -6 }),
      trade({ pnlPct: -3 }),
      trade({ pnlPct: -0.5 }),
      trade({ pnlPct: 0.5 }),
      trade({ pnlPct: 1.5 }),
      trade({ pnlPct: 3 }),
      trade({ pnlPct: 10 }),
    ])
    expect(distribution.map((entry) => entry.bucket)).toEqual([
      '< -5%',
      '-5%..-2%',
      '-2%..-1%',
      '-1%..0%',
      '0%..1%',
      '1%..2%',
      '2%..5%',
      '>= 5%',
    ])
    expect(distribution.map((entry) => entry.count)).toEqual([1, 1, 0, 1, 1, 1, 1, 1])
  })
})
