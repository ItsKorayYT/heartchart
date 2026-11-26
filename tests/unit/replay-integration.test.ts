/**
 * Integration coverage for the replay boundary across charting and scripting.
 *
 * The shared rule is that nothing may observe a market observation whose
 * interval has not fully elapsed at the replay cursor. These tests exercise the
 * actual transformation, profile and script entry points on a filtered raw
 * series and compare them with the prefix of the full series, so a look-ahead
 * leak fails numerically rather than by inspection.
 */
import { describe, expect, it } from 'vitest'
import type { Candle } from '../../src/lib/market'
import { candleEnd, replayCandles } from '../../src/lib/replay'
import { heikinAshi, transformCandles } from '../../src/lib/charting/transforms'
import { defaultCharting } from '../../src/lib/charting/types'
import {
  anchoredProfile,
  developingLevels,
  profileForBars,
} from '../../src/lib/charting/profiles'
import { compile } from '../../src/lib/script/compiler'
import { execute } from '../../src/lib/script/runtime'

const hour = 3_600_000
const start = Date.UTC(2025, 0, 6)
const marketKey = 'binance:perp:BTCUSDT'

function fixture(count = 240): Candle[] {
  return Array.from({ length: count }, (_, index) => {
    const base = 100 + Math.sin(index / 7) * 6 + index * 0.05
    const open = base
    const close = base + Math.cos(index / 5) * 1.5
    return {
      timestamp: start + index * hour,
      open,
      high: Math.max(open, close) + 0.8,
      low: Math.min(open, close) - 0.8,
      close,
      volume: 10 + (index % 5),
      trades: 3 + (index % 4),
    }
  })
}

const bars = fixture()
const cursorIndex = 119
const cursor = candleEnd(bars[cursorIndex].timestamp, '1h')
const visible = replayCandles(bars, '1h', cursor)

describe('replay boundary across charting and scripting', () => {
  it('reveals only fully elapsed candles', () => {
    expect(visible).toHaveLength(cursorIndex + 1)
    expect(visible.at(-1)!.timestamp).toBe(bars[cursorIndex].timestamp)
    // The candle that is still forming at the cursor is not revealed.
    expect(visible.some((bar) => bar.timestamp === bars[cursorIndex + 1].timestamp)).toBe(false)
  })

  it('transforms only the revealed source candles for Heikin Ashi', () => {
    const clipped = heikinAshi(visible)
    const prefix = heikinAshi(bars).bars.slice(0, visible.length)
    // `provisional` is a display flag for the newest generated observation;
    // ChartFeed clears it for every replay bar because a revealed candle is
    // complete. The values themselves must match the confirmed prefix exactly.
    const values = (rows: typeof clipped.bars) =>
      rows.map(({ provisional: _provisional, ...rest }) => rest)
    expect(values(clipped.bars)).toEqual(values(prefix))
    expect(clipped.bars.every((bar) => bar.timestamp <= visible.at(-1)!.timestamp)).toBe(true)
    // The transformed close is displayed, but it is not the raw execution price.
    expect(clipped.bars.at(-1)!.close).not.toBe(visible.at(-1)!.close)
    expect(clipped.bars.at(-1)!.close).toBeCloseTo(prefix.at(-1)!.close, 12)
  })

  it('never generates a Renko brick from a future source candle', () => {
    const settings = { ...defaultCharting, type: 'renko' as const }
    const clipped = transformCandles(visible, settings)
    const full = transformCandles(bars, settings)
    expect(clipped.bars.length).toBeGreaterThan(0)
    for (const bar of clipped.bars) {
      expect(bar.sourceIndex).toBeLessThan(visible.length)
      expect(bar.sourceTimestamp).toBeLessThanOrEqual(visible.at(-1)!.timestamp)
    }
    // Confirmed bricks are identical to the full run's confirmed prefix. The
    // final source candle of each run is provisional and excluded, so compare
    // only the part both series treat as confirmed history.
    expect(clipped.bars.filter((bar) => bar.sourceIndex < visible.length - 1)).toEqual(
      full.bars.filter((bar) => bar.sourceIndex < visible.length - 1),
    )
  })

  it('stops anchored volume profiles at the replay cursor', () => {
    const anchor = bars[60].timestamp
    const revealedThrough = visible.at(-1)!.timestamp
    const clipped = anchoredProfile(bars, anchor, 24, 70, revealedThrough)
    const prefixOnly = anchoredProfile(visible, anchor, 24, 70)
    expect(clipped).toEqual(prefixOnly)
    // A bar that starts at the cursor has not elapsed and is never included.
    expect(clipped!.to).toBeLessThanOrEqual(revealedThrough)
    const sourceRows = visible.filter((bar) => bar.timestamp >= anchor)
    const direct = profileForBars(sourceRows, 24, 70)!
    expect(clipped!.poc).toBe(direct.poc)
    expect(clipped!.vah).toBe(direct.vah)
    expect(clipped!.val).toBe(direct.val)
  })

  it('computes a developing POC from available observations only', () => {
    const developing = developingLevels(visible, 24, 70, 400)
    expect(developing.length).toBeGreaterThan(0)
    const final = developing.at(-1)!
    expect(final.timestamp).toBe(visible.at(-1)!.timestamp)
    const direct = profileForBars(visible, 24, 70)!
    expect(final.levels.poc).toBe(direct.poc)
    expect(final.levels.vah).toBe(direct.vah)
    expect(final.levels.val).toBe(direct.val)
    // An earlier sample uses a strict prefix, never the completed session.
    const early = developing[Math.floor(developing.length / 2)]
    const index = visible.findIndex((bar) => bar.timestamp === early.timestamp)
    const earlyDirect = profileForBars(visible.slice(0, index + 1), 24, 70)!
    expect(early.levels.poc).toBe(earlyDirect.poc)
  })

  it('evaluates scripts on raw revealed candles, not on future or transformed data', () => {
    const program = compile('indicator("raw")\nplot(close)')
    const context = { marketKey, timeframe: '1h' as const }
    const replay = execute(program, visible, {}, context)
    const prefix = execute(program, bars.slice(0, visible.length), {}, context)
    expect([...replay.plots[0].values]).toEqual([...prefix.plots[0].values])
    expect(replay.plots[0].values.at(-1)).toBeCloseTo(visible.at(-1)!.close, 9)
    const transformed = heikinAshi(visible).bars.at(-1)!.close
    expect(replay.plots[0].values.at(-1)).not.toBeCloseTo(transformed, 9)
  })

  it('does not leak a higher-timeframe value before its candle closes', () => {
    const daily = Array.from({ length: 12 }, (_, index) => ({
      timestamp: start + index * 24 * hour,
      open: 100 + index * 10,
      high: 100 + index * 10,
      low: 100 + index * 10,
      close: 100 + index * 10,
      volume: 1,
      trades: 1,
    }))
    const program = compile(
      'indicator("daily")\nplot(request.security(symbol.current, "1d", close))',
    )
    const sample = visible.slice(0, 48)
    const through = candleEnd(sample.at(-1)!.timestamp, '1h')
    // Only daily candles that closed by the replay cursor are supplied.
    const supplied = daily.filter((bar) => candleEnd(bar.timestamp, '1d') <= through)
    const out = execute(program, sample, {}, {
      marketKey,
      timeframe: '1h',
      requested: { [marketKey + '/1d']: { market: marketKey, timeframe: '1d', bars: supplied } },
    })
    const values = [...out.plots[0].values]
    expect(values.at(-1)).toBe(supplied.at(-1)!.close)
    expect(values.at(-1)).toBeLessThan(daily.at(-1)!.close)
  })
})
