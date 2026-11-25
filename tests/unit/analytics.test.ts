import { afterEach, expect, it, vi } from 'vitest'
import {
  alignAnalytics, analyticsHour, AnalyticsHistory, analyticsPoint, fundingChange8h, openInterestPoint,
} from '../../src/lib/analytics'
import { BinanceProvider } from '../../src/lib/exchanges/binance'
import { BybitProvider } from '../../src/lib/exchanges/bybit'
import { HyperliquidProvider } from '../../src/lib/exchanges/hyperliquid'
import { OkxProvider } from '../../src/lib/exchanges/okx'
import type { Instrument } from '../../src/lib/exchanges/types'

const hour = analyticsHour
const timestamp = Math.floor(Date.now() / hour) * hour - hour
const range = { start: timestamp - 3 * hour, end: timestamp + hour / 2 }
const market: Instrument = {
  exchange: 'binance', key: 'binance:perp:BTCUSDT', symbol: 'BTCUSDT',
  display: 'BTC/USDT', type: 'perp', base: 'BTC', quote: 'USDT',
  pricePrecision: 2, sizePrecision: 3, tickSize: .1, stepSize: .001, contractSize: 1,
  timeframes: ['1h'],
}
const signal = () => new AbortController().signal
afterEach(() => vi.unstubAllGlobals())

it('normalizes provider history while preserving base, contract, quote, and USD units', async () => {
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(input)
    if (url.pathname.includes('openInterestHist'))
      return Response.json([{ symbol: 'BTCUSDT', timestamp, sumOpenInterest: '3.5', sumOpenInterestValue: '120000' }])
    if (url.hostname === 'api.bybit.com')
      return Response.json({ retCode: 0, result: { list: [{ timestamp, openInterest: '4.5' }] } })
    return Response.json({ code: '0', data: [[String(timestamp), '210', '2.1', '110000']] })
  })
  vi.stubGlobal('fetch', fetcher)
  const [binance] = await new BinanceProvider().interestHistory(market, range, signal())
  expect(binance).toMatchObject({ value: 3.5, quoteValue: 120000 })
  expect(binance.usdValue).toBeUndefined()
  const [bybit] = await new BybitProvider().interestHistory(market, range, signal())
  expect(bybit.value).toBe(4.5)
  expect(bybit.contracts).toBeUndefined()
  const [okx] = await new OkxProvider().interestHistory({ ...market, symbol: 'BTC-USDT-SWAP' }, range, signal())
  expect(okx).toMatchObject({ value: 2.1, contracts: 210, usdValue: 110000 })
  expect(okx.quoteValue).toBeUndefined()
  expect(openInterestPoint(timestamp, '', { contracts: '12' })).toBeUndefined()
  expect(analyticsPoint(timestamp, '0')?.value).toBe(0)
})

it('uses actual settled funding values and excludes unexpected or missing rows', async () => {
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input)
    if (url.hostname.includes('hyperliquid'))
      return Response.json([{ coin: 'BTC', time: timestamp, fundingRate: '.0001' }])
    return Response.json({ code: '0', data: [
      { instId: 'BTC-USDT-SWAP', fundingTime: timestamp, fundingRate: '.1', realizedRate: '-.0002' },
      { instId: 'BTC-USDT-SWAP', fundingTime: timestamp + 1, fundingRate: '.01', realizedRate: '' },
    ] })
  })
  const hl = await new HyperliquidProvider().fundingHistory({ ...market, symbol: 'BTC' }, range, signal())
  expect(hl).toEqual([{ timestamp, value: .0001 }])
  const okx = await new OkxProvider().fundingHistory({ ...market, symbol: 'BTC-USDT-SWAP' }, range, signal())
  expect(okx).toEqual([{ timestamp, value: -.0002 }])
})

it('aligns only as-of observations and compares funding rates over matching durations', () => {
  const points = [
    { timestamp: hour, value: .0001 },
    { timestamp: 2 * hour, value: .0001 },
    { timestamp: 10 * hour, value: .0008 },
  ]
  expect(fundingChange8h(points)).toBeCloseTo(0)
  expect(alignAnalytics([{ timestamp: 0 }, { timestamp: hour }, { timestamp: 2 * hour }], '1h',
    [{ timestamp: 2 * hour, value: .0001 }], 'funding', 2 * hour)).toEqual([{}, { value: .01 }, { value: .01 }])
  expect(alignAnalytics([{ timestamp: hour }], '1h', [{ timestamp: 2 * hour, value: 50 }], 'interest', 2 * hour - 1)).toEqual([{}])
})

it('shares and caches historical requests while aborting abandoned consumers', async () => {
  const history = new AnalyticsHistory()
  let finish: (rows: { timestamp: number; value: number }[]) => void = () => {}
  const load = vi.fn(() => new Promise<{ timestamp: number; value: number }[]>((resolve) => { finish = resolve }))
  const cancel = new AbortController()
  const canceled = history.get('one', load, cancel.signal)
  const pending = history.get('one', load, signal())
  cancel.abort()
  const rows = [{ timestamp: hour, value: 1 }]
  finish(rows)
  await expect(canceled).rejects.toThrow()
  expect(await pending).toEqual(rows)
  expect(await history.get('one', load, signal())).toEqual(rows)
  expect(load).toHaveBeenCalledTimes(1)
  history.close()
})
