import { test as base, expect, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test'
import { durationMs, intervals, type Candle, type Interval } from '../../src/lib/market'
import type { Instrument, MarketStats } from '../../src/lib/exchanges/types'

export { expect }
const first = 'fixture-a'
const crypto = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI', 'XRP']
const start = (coin: string) => ({ BTC: 64000, ETH: 3400, SOL: 150, HYPE: 40, SUI: 3, XRP: 1.2 }[coin] ?? 200)
export const fixtureOptions = { defaultExchange: first, market: first + ':perp:BTC', interval: '1h' as const }
const native = (id: string, coin: string) => id === first ? coin : coin + 'USDT'

function listing(id: string) {
  const instruments: Instrument[] = []
  const stats: Record<string, MarketStats> = {}
  for (const coin of crypto) {
    for (const type of ['perp', 'spot'] as const) {
      const quote = id === first ? (type === 'spot' ? 'USDC' : 'USD') : 'USDT'
      const symbol = native(id, coin)
      const key = id + ':' + type + ':' + symbol
      instruments.push({
        exchange: id as Instrument['exchange'], type, key, symbol, base: coin, quote,
        display: coin + '/' + quote, pricePrecision: 2, sizePrecision: 4,
        tickSize: .01, stepSize: .0001, contractSize: 1, timeframes: [...intervals],
        fundingIntervalHours: type === 'perp' ? 8 : undefined, latency: 'realtime',
        features: { buyVolumeHistory: id === 'fixture-b' },
      })
      const price = start(coin)
      stats[key] = {
        price, markPrice: price, prevDayPrice: price * .985, quoteVolume24h: price * 500,
        updatedAt: Date.now(), bidPrice: price * .999, askPrice: price * 1.001,
        ...(type === 'perp' ? { fundingRate: .0001, openInterest: 80 } : {}),
      }
    }
  }
  return { instruments, stats }
}

function candle(time: number, frame: Interval, key: string): Candle {
  const index = time / durationMs(frame)
  const base = start(key.split(':').at(-1)!.replace(/USDT$/, ''))
  const close = base * (1 + 0.024 * Math.sin(index * .47) + (index % 120) * .00008)
  const volume = 12 + index % 37
  return {
    timestamp: time, open: close * .999, high: close * 1.003, low: close * .997,
    close, volume, trades: 60, ...(key.startsWith('fixture-b:') ? { buyVolume: volume * .6 } : {}),
  }
}
const coinOf = (key: string) => key.split(':').at(-1)!.replace(/USDT$/, '')
const tradeOf = (key: string) =>
  ({ id: String(Date.now()), time: Date.now(), price: start(coinOf(key)), size: .5, side: 'buy' })
const bookOf = (key: string) => {
  const price = start(coinOf(key))
  return {
    time: Date.now(),
    bids: [{ price: price * .999, size: 2 }, { price: price * .998, size: 3 }],
    asks: [{ price: price * 1.001, size: 2 }, { price: price * 1.002, size: 3 }],
  }
}

export function sendTrade(socket: WebSocketRoute, key: string, trade = tradeOf(key)) {
  socket.send(JSON.stringify({ key: 'trades|' + key, data: [trade] }))
}

async function listen(context: BrowserContext, options: {
  discoveryBlocked?: () => boolean
  onSocket?: (socket: WebSocketRoute, id: string) => void
  onSubscription?: (key: string) => void
  manualTrades?: boolean
} = {}) {
  await context.addInitScript((defaults) => {
    const prefix = 'heartchart.v1.'
    if (!localStorage.getItem(prefix + 'options')) localStorage.setItem(prefix + 'options', JSON.stringify(defaults))
    if (!localStorage.getItem(prefix + 'lists')) localStorage.setItem(prefix + 'lists', JSON.stringify(
      [{ id: 'favorites', name: 'Favorites', symbols: ['BTC', 'ETH', 'SOL', 'HYPE'].map((coin) => 'fixture-a:perp:' + coin) }],
    ))
  }, fixtureOptions)
  await context.route('**/__chart_fixture/**', (route) => {
    const url = new URL(route.request().url())
    const [, , id, action] = url.pathname.split('/')
    const query = url.searchParams
    const key = query.get('key') ?? ''
    if (action === 'discover')
      return options.discoveryBlocked?.() && id === first ? route.fulfill({ status: 503 }) : route.fulfill({ json: listing(id) })
    if (action === 'trades') return route.fulfill({ json: [tradeOf(key)] })
    if (action === 'book') return route.fulfill({ json: bookOf(key) })
    if (action === 'funding' || action === 'interest') {
      const end = Math.floor(Number(query.get('end')) / 3600000) * 3600000
      return route.fulfill({ json: [.9, 1, 1.02].map((value, i) => ({
        timestamp: end - (3 - i) * 3600000,
        value: action === 'funding' ? value * .0001 : value * 100,
      })) })
    }
    const interval = (query.get('interval') || '1h') as Interval
    const step = durationMs(interval)
    const from = Number(query.get('start'))
    const to = Math.min(Date.now(), Number(query.get('end')))
    const last = Math.floor(to / step) * step
    const size = Math.min(1000, Number(query.get('limit')))
    const rows: Candle[] = []
    for (let time = Math.max(Math.ceil(from / step) * step, last - (size - 1) * step); time <= last; time += step)
      rows.push(candle(time, interval, key))
    return route.fulfill({ json: { candles: rows, hasMore: true, pageSize: 1000 } })
  })
  await context.routeWebSocket(/\/__chart_fixture\/socket\/fixture-/, (socket) => {
    const id = socket.url().split('/').at(-1)!
    options.onSocket?.(socket, id)
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw))
      if (message.method !== 'subscribe') return
      options.onSubscription?.(message.key)
      const [channel, key, frame] = (message.key as string).split('|')
      let data: unknown
      // The alert test controls its own trade messages.
      if (channel === 'trades') {
        if (!options.manualTrades) sendTrade(socket, key)
        return
      }
      if (channel === 'candle') {
        const step = durationMs(frame as Interval)
        data = candle(Math.floor(Date.now() / step) * step, frame as Interval, key)
      } else if (channel === 'book') data = bookOf(key)
      else if (channel === 'stats') data = listing(id).stats[key]
      if (data) socket.send(JSON.stringify({ channel, key: message.key, data }))
    })
  })
}

export const test = base.extend<{ chartFixture: (options?: Parameters<typeof listen>[1]) => Promise<void> }>({
  chartFixture: async ({ context }, use) => { await use((options) => listen(context, options)) },
})

export async function installChartFixture(page: Page) {
  await listen(page.context())
}
