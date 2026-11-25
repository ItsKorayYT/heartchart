import { expect, it } from 'vitest'
import { emptyScreen, screenRow, selectScreenRows } from '../../src/lib/screener'
import type { Instrument } from '../../src/lib/exchanges/types'

function market(key: string, quote: string): Instrument {
  return {
    key, exchange: 'binance', type: 'perp', symbol: key, base: 'BTC', quote,
    display: 'BTC/' + quote, pricePrecision: 2, sizePrecision: 3,
    tickSize: 0.01, stepSize: 0.001, contractSize: 1, timeframes: ['1h'],
  }
}
const first = screenRow(market('first', 'USDT'), {
  price: 110, prevDayPrice: 100, bidPrice: 99, askPrice: 101, high24h: 110, low24h: 90,
  fundingRate: .0001, fundingIntervalHours: 1, quoteVolume24h: 21, updatedAt: 1,
})
const second = screenRow(market('second', 'USDT'), {
  changePct: 0, fundingRate: .0002, fundingIntervalHours: 8, quoteVolume24h: 300, updatedAt: 1,
})
const unknown = screenRow(market('unknown', 'USDC'), undefined)

it('uses equivalent funding periods and separates missing values and zero', () => {
  expect(first.venueFunding).toBeCloseTo(.01)
  expect(first.rates.funding).toBeCloseTo(.08)
  expect(first.rates.volatility).toBe(20)
  expect(first.rates.spread).toBe(200)
  const rows = selectScreenRows([first, unknown, second], emptyScreen, 'change', false, new Set(), new Set())
  expect(rows.map((row) => row.market.key)).toEqual(['second', 'first', 'unknown'])
})

it('combines quote, numeric, favorite and watchlist filters', () => {
  const rows = selectScreenRows([first, unknown, second],
    { ...emptyScreen, quote: 'USDT', query: 'btc', volumeMin: 25, favorites: true, list: 'list' },
    'volume', true, new Set(['second']), new Set(['second', 'first']))
  expect(rows).toEqual([second])
})
