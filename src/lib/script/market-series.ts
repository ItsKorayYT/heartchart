import { durationMs, type Interval } from '../market'
import { candleEnd } from '../replay'
import type { ScriptBar } from './runtime'
import type { MarketRequest } from './compiler'
import type { Literal } from './syntax'

export interface RequestedSeries {
  market: string
  timeframe: Interval
  bars: ScriptBar[]
  symbol?: string
  exchange?: string
  market_type?: string
  quote?: string
  tick_size?: number
  quantity_precision?: number
  volumeAvailable?: boolean
  /** Conservative publication delay for session-based date bars. */
  delay?: number
}

export const marketSeriesKey = (market: string, timeframe: Interval) => market + '/' + timeframe
export function resolveMarketRequest(request: MarketRequest, market?: string, frame?: Interval) {
  const key = request.market ?? market
  const timeframe = request.timeframe ?? frame
  return key && timeframe ? { market: key, timeframe, key: marketSeriesKey(key, timeframe) } : undefined
}

/** Join by source publication time. Histories and availability times are ascending. */
export function alignRequest(
  base: ScriptBar[],
  frame: Interval,
  source: RequestedSeries,
  sourceValues: Literal[],
  confirmedCount: number,
  asOf?: number,
  evaluatedAt?: number[],
) {
  const lower = durationMs(source.timeframe) < durationMs(frame)
  const publish = (row: ScriptBar) => candleEnd(row.timestamp, source.timeframe) + (source.delay ?? 0)
  let index = -1
  return base.map((bar, i) => {
    const end = candleEnd(bar.timestamp, frame)
    const available = Math.min(
      end,
      asOf ?? Infinity,
      evaluatedAt?.[i] ?? (i < confirmedCount ? end : (asOf ?? bar.timestamp)),
    )
    while (index + 1 < source.bars.length && publish(source.bars[index + 1]) <= available) index++
    if (index < 0) return
    const row = source.bars[index]
    const published = publish(row)
    if (published > available) return
    if (lower) {
      if (published <= bar.timestamp) return
    } else if (
      available >=
      candleEnd(candleEnd(row.timestamp, source.timeframe), source.timeframe) + (source.delay ?? 0)
    ) {
      // A missing expected next observation turns the aligned series into a gap.
      return
    }
    return sourceValues[index]
  })
}
