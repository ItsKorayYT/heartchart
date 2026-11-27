import { describe, expect, it, vi } from 'vitest'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'
import { runBacktest, type BacktestOptions } from '../../src/lib/backtest'
import { scriptConfig } from '../../src/lib/script/backtest'
import { loadRequestedSeries } from '../../src/lib/script/market-requests'
import type { ExchangeHub } from '../../src/lib/exchanges/hub'
import type { Instrument } from '../../src/lib/exchanges/types'

const hour = 3600000,
  day = hour * 24,
  epoch = Date.UTC(2025, 4, 1)
const btc = 'hyperliquid:perp:BTC',
  eth = 'binance:spot:ETHUSDT'
const candle = (offset: number, price: number) => ({
  timestamp: epoch + offset,
  open: price,
  high: price,
  low: price,
  close: price,
  volume: 1,
  trades: 1,
})

describe('script market request type safety', () => {
  it('rejects a record-valued request instead of silently returning missing fields', () => {
    // A request projects one value per requested bar, so a record result cannot
    // be aligned. The compiler must reject it rather than emit all-missing data.
    expect(() =>
      compile(
        'indicator("macd")\nm = request.security(symbol.current, "1d", ta.macd(close))\nplot(m.line)',
      ),
    ).toThrow(/record/)
    // Selecting the field inside the request remains supported.
    const program = compile(
      'indicator("macd")\nm = request.security(symbol.current, "1d", ta.macd(close).line)\nplot(m)',
    )
    expect(program.instructions.some((instruction) => instruction.operation.op === 'request')).toBe(true)
  })
})
describe('script market requests', () => {
  it('publishes EMA results only at requested candle close and retains a warmup gap', () => {
    const program = compile(
      'indicator("trend")\na = request.security(symbol.current, "1D", ta.ema(close, 2))\nplot(a)',
    )
    const sample = [0, 23, 24, 46, 47, 48, 69, 72].map((i) => candle(i * hour, 1))
    const rows = [candle(0, 10), candle(day, 30), candle(day * 2, 2000)]
    const out = execute(
      program,
      sample,
      {},
      {
        marketKey: btc,
        timeframe: '1h',
        requested: {
          [btc + '/1d']: { market: btc, timeframe: '1d', bars: rows },
        },
      },
    )
    expect([...out.plots[0].values]).toEqual([NaN, NaN, NaN, NaN, 20, 20, 20, 1340])
    const replay = execute(
      program,
      sample.slice(0, 6),
      {},
      {
        marketKey: btc,
        timeframe: '1h',
        requested: {
          [btc + '/1d']: { market: btc, timeframe: '1d', bars: rows.slice(0, 2) },
        },
      },
    )
    expect(out.plots[0].values.slice(0, 6)).toEqual(replay.plots[0].values)
  })

  it('cannot buy a profitable jump before the daily candle that reveals it closes', () => {
    const script = {
      documentId: 'causal',
      version: 'v1',
      inputs: {},
      source:
        'strategy("causal", size=1, size_mode="fixedQty")\ndaily = request.security(symbol.current, "1d", close)\nif daily > 200\n    strategy.entry("one", direction.long)',
    }
    const raw = Array.from({ length: 26 }, (_, i) =>
      candle(i * hour, i < 24 ? 100 : 350 + (i - 24) * 10),
    )
    const options: BacktestOptions = {
      script,
      config: scriptConfig(script),
      bars: raw,
      interval: '1h',
      startingCapital: 1000,
      currency: 'USD',
      fees: { makerFeeBps: 0, takerFeeBps: 0 },
      slippageBps: 0,
      maintenanceMarginRate: 0.005,
      instrument: {
        key: btc,
        symbol: 'BTC',
        exchange: 'hyperliquid',
        type: 'perp',
        base: 'BTC',
        quote: 'USD',
        display: 'BTC/USD',
        tickSize: 0.01,
        stepSize: 0.001,
        pricePrecision: 2,
        sizePrecision: 3,
        contractSize: 1,
      },
      scriptRequested: { [btc + '/1d']: { market: btc, timeframe: '1d', bars: [candle(0, 300)] } },
    }
    const result = runBacktest(options)
    expect(result.trades).toHaveLength(1)
    expect(result.trades[0]).toMatchObject({ entryTime: epoch + day, entryPrice: 350, pnl: 10 })
    expect(runBacktest({ ...options, to: epoch + 22 * hour }).trades).toHaveLength(0)
  })

  it('joins latest lower-frame observation inside each parent bar and excludes unavailable data', () => {
    const program = compile(
      'indicator("lower")\nplot(request.security("binance:spot:ETHUSDT", "15m", close))',
    )
    const bars = [0, hour, 2 * hour].map((offset) => candle(offset, 1))
    const rows = [candle(0, 10), candle(hour / 2, 20), candle((3 * hour) / 4, 30), candle(2 * hour, 100)]
    const context = {
      timeframe: '1h',
      confirmedCount: 2,
      asOf: epoch + 2 * hour + 10 * 60000,
      requested: { [eth + '/15m']: { market: eth, timeframe: '15m' as const, bars: rows } },
    }
    expect([...execute(program, bars, {}, context).plots[0].values]).toEqual([30, NaN, NaN])
    context.asOf += 5 * 60000
    expect([...execute(program, bars, {}, context).plots[0].values]).toEqual([30, NaN, 100])
  })

  it('keeps gaps missing, and rejects nested, dynamic or unqualified requests', () => {
    const run = (expr: string) => compile('indicator("test")\nplot(' + expr + ')')
    expect(() => run('request.security("BTC", "1d", close)')).toThrow('exchange-qualified')
    expect(() => run('request.security(symbol.current, close, close)')).toThrow('expects string')
    expect(() =>
      run('request.security(symbol.current, "1d", request.security(symbol.current, "1h", close))'),
    ).toThrow('cannot use another')
    const program = run('request.security(symbol.current, "1d", close)')
    const bars = [23, 47, 71].map((i) => candle(i * hour, 1))
    const result = execute(
      program,
      bars,
      {},
      {
        timeframe: '1h',
        marketKey: btc,
        requested: {
          [btc + '/1d']: { market: btc, timeframe: '1d', bars: [candle(0, 9), candle(day * 2, 12)] },
        },
      },
    )
    expect([...result.plots[0].values]).toEqual([9, NaN, 12])
    expect([...execute(program, bars, {}, { timeframe: '1h', marketKey: btc }).plots[0].values]).toEqual(
      [NaN, NaN, NaN],
    )
  })

  it('shares in-flight market acquisition and aborts only the departed consumer', async () => {
    const instrument = {
      key: btc,
      symbol: 'BTC',
      exchange: 'hyperliquid',
      type: 'perp',
      timeframes: ['1h'],
      quote: 'USD',
    } as Instrument
    let finish!: () => void
    let underlying!: AbortSignal
    const provider = vi.fn(async (_market, _frame, _from, _to, _limit, signal: AbortSignal) => {
      underlying = signal
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { candles: [candle(0, 5), candle(hour, 999)], hasMore: false, pageSize: 1000 }
    })
    const hub = { instrument: () => instrument, candles: provider } as unknown as ExchangeHub
    const a = new AbortController(),
      b = new AbortController()
    const args: [ExchangeHub, { timeframe: '1h' }[], string, '1h', ReturnType<typeof candle>[], number] =
      [hub, [{ timeframe: '1h' }], btc, '1h', [candle(0, 5)], epoch + hour]
    const left = loadRequestedSeries(...args, a.signal)
    const right = loadRequestedSeries(...args, b.signal)
    const cancelled = expect(left).rejects.toHaveProperty('name', 'AbortError')
    a.abort()
    await cancelled
    expect(underlying.aborted).toBe(false)
    expect(provider).toHaveBeenCalledTimes(1)
    finish()
    const data = await right
    expect(data[btc + '/1h'].bars.map((row) => row.close)).toEqual([5])
  })
})
