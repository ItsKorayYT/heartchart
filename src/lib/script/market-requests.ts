import type { ExchangeHub } from '../exchanges/hub'
import { supportsVolume } from '../exchanges/types'
import { durationMs, mergeCandles, type Candle, type Interval } from '../market'
import { candleEnd } from '../replay'
import { calendarFor } from '../sessions'
import { cached, remember } from '../storage'
import { timeframeSource } from '../timeframes'
import type { MarketRequest } from './compiler'
import { resolveMarketRequest, type RequestedSeries } from './market-series'
import type { ScriptBar } from './runtime'

export const maxRequestedBars = 6_000
const maxDatasets = 16
const minute = 60_000
const day = 86_400_000

interface Shared {
  controller: AbortController
  result: Promise<RequestedSeries | undefined>
  consumers: number
  done: boolean
}
const perHub = new WeakMap<ExchangeHub, Map<string, Shared>>()

function acquire(
  hub: ExchangeHub,
  id: string,
  signal: AbortSignal,
  work: (signal: AbortSignal) => Promise<RequestedSeries | undefined>,
) {
  signal.throwIfAborted()
  let cache = perHub.get(hub)
  if (!cache) perHub.set(hub, (cache = new Map()))
  let entry = cache.get(id)
  if (!entry) {
    const controller = new AbortController()
    const fresh: Shared = { controller, consumers: 0, done: false, result: work(controller.signal) }
    fresh.result = fresh.result.then(
      (data) => {
        fresh.done = true
        if (!data?.bars.length && cache.get(id) === fresh) cache.delete(id)
        return data
      },
      (error: unknown) => {
        if (cache.get(id) === fresh) cache.delete(id)
        throw error
      },
    )
    cache.set(id, fresh)
    for (const [key, value] of cache) {
      if (cache.size <= 24) break
      if (value.done && value.consumers === 0) cache.delete(key)
    }
    entry = fresh
  }
  const shared = entry
  shared.consumers++
  return new Promise<RequestedSeries | undefined>((resolve, reject) => {
    const release = () => {
      signal.removeEventListener('abort', cancel)
      if (--shared.consumers === 0 && !shared.done) {
        if (cache.get(id) === shared) cache.delete(id)
        shared.controller.abort()
      }
    }
    const cancel = () => {
      release()
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    shared.result.then(
      (data) => {
        if (!signal.aborted) {
          release()
          resolve(data)
        }
      },
      (error) => {
        if (!signal.aborted) {
          release()
          reject(error)
        }
      },
    )
  })
}

/** Uses the hub's provider limits, request coalescing and existing candle cache. */
export async function loadRequestedSeries(
  hub: ExchangeHub | undefined,
  requests: MarketRequest[],
  market: string,
  frame: Interval,
  bars: ScriptBar[],
  asOf: number,
  signal: AbortSignal,
): Promise<Record<string, RequestedSeries>> {
  if (!hub || !requests.length || !bars.length || !Number.isFinite(asOf)) return {}
  const boundedEnd = Math.min(asOf, candleEnd(bars.at(-1)!.timestamp, frame))
  const end = Math.floor(boundedEnd / minute) * minute
  const descriptors = new Map<string, { market: string; timeframe: Interval; key: string }>()
  for (const request of requests) {
    const target = resolveMarketRequest(request, market, frame)
    if (target && (descriptors.size < maxDatasets || descriptors.has(target.key)))
      descriptors.set(target.key, target)
  }
  const oldest = bars[0].timestamp
  const results = await Promise.all(
    [...descriptors.values()].map(async (target) => {
      const step = durationMs(target.timeframe)
      const start = Math.max(
        0,
        end - step * maxRequestedBars,
        Math.floor(oldest / (step * 32)) * step * 32 - step * 600,
      )
      const id = JSON.stringify([target.key, start, end])
      try {
        return await acquire(hub, id, signal, async (sharedSignal) => {
          const instrument = hub.instrument(target.market) ?? (await hub.ensureMarket(target.market))
          sharedSignal.throwIfAborted()
          if (!instrument || !timeframeSource(instrument, target.timeframe)) return
          const delay = !calendarFor(instrument).continuous && step >= day ? day : 0
          const completed = (bar: Candle) =>
            bar.timestamp >= start && candleEnd(bar.timestamp, target.timeframe) + delay <= end
          let rows: Candle[] = []
          let cursor = end
          try {
            for (let page = 0; page < 16 && cursor >= start; page++) {
              const pageStart = Math.max(start, cursor - step * 480 + 1)
              const result = await hub.candles(
                target.market,
                target.timeframe,
                pageStart,
                cursor,
                480,
                sharedSignal,
              )
              sharedSignal.throwIfAborted()
              const available = result.candles.filter(completed)
              rows = mergeCandles(available, rows).slice(-maxRequestedBars)
              if (rows.length >= maxRequestedBars || !result.hasMore) break
              const first = result.candles.reduce(
                (minimum, bar) => Math.min(minimum, bar.timestamp),
                cursor,
              )
              cursor =
                result.candles.length >= Math.min(480, result.pageSize || 480)
                  ? Math.max(pageStart, first) - 1
                  : pageStart - 1
            }
          } catch (error) {
            if (sharedSignal.aborted) throw error
          }
          if (!rows.length)
            rows =
              (await cached(target.key))?.bars.slice(0, -1).filter(completed).slice(-maxRequestedBars) ??
              []
          else void remember(target.key, rows)
          sharedSignal.throwIfAborted()
          return {
            market: target.market,
            timeframe: target.timeframe,
            bars: rows,
            symbol: instrument.symbol,
            exchange: instrument.exchange,
            market_type: instrument.type,
            quote: instrument.quote,
            tick_size: instrument.tickSize > 0 ? instrument.tickSize : undefined,
            quantity_precision: instrument.sizePrecision >= 0 ? instrument.sizePrecision : undefined,
            volumeAvailable: !instrument.synthetic && supportsVolume(instrument),
            delay,
          } satisfies RequestedSeries
        })
      } catch (error) {
        if (signal.aborted) throw error
        return
      }
    }),
  )
  signal.throwIfAborted()
  return Object.fromEntries(
    results.flatMap((series) => (series ? [[series.market + '/' + series.timeframe, series]] : [])),
  )
}
