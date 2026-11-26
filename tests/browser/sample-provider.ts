import type { AnalyticsWindow } from '../../src/lib/analytics'
import type { Candle } from '../../src/lib/market'
import type { CandleQuery, Discovery, ExchangeId, ExchangeProvider, FeedHandlers, Instrument, MarketStats, OrderBook, Trade } from '../../src/lib/exchanges/types'
import { ChannelSocket, type DecodedMessage } from '../../src/lib/stream'

export const fixtureNames = {
  'fixture-a': 'Sample A', 'fixture-b': 'Sample B', 'fixture-c': 'Sample C', 'fixture-d': 'Sample D',
}
function fixtureFeed(id: ExchangeId, handlers: FeedHandlers) {
  const url = new URL('/__chart_fixture/socket/' + id, location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const socket = new ChannelSocket({
    name: 'Chart test socket',
    url: url.href,
    heartbeatMs: 12000,
    staleMs: 40000,
    subscribePayload: (keys) => keys.map((key) => ({ method: 'subscribe', key })),
    unsubscribePayload: (keys) => keys.map((key) => ({ method: 'unsubscribe', key })),
    heartbeat: () => ({ method: 'ping' }),
    decode: (message) => typeof message === 'object' && message && 'key' in message
      ? message as DecodedMessage : null,
    onState: handlers.state,
    onRecovered: handlers.recovered,
  })
  function listen<T>(key: string, cb: (data: T) => void) {
    return socket.subscribe(key, key, (data) => cb(data as T))
  }
  return {
    get state() { return socket.state },
    subscribeCandles: (instrument: Instrument, frame: string, cb: (bar: Candle) => void) =>
      listen('candle|' + instrument.key + '|' + frame, cb),
    subscribeTrades: (instrument: Instrument, cb: (trades: Trade[]) => void) =>
      listen('trades|' + instrument.key, cb),
    subscribeBook: (instrument: Instrument, cb: (book: OrderBook) => void) =>
      listen('book|' + instrument.key, cb),
    subscribeStats: (instrument: Instrument, cb: (stats: MarketStats) => void) =>
      listen('stats|' + instrument.key, cb),
    reconnect: () => socket.reconnect(),
    close: () => socket.close(),
  }
}

export function makeFixtureProvider(id: ExchangeId): ExchangeProvider {
  const label = fixtureNames[id as keyof typeof fixtureNames]
  async function request<T>(path: string, signal: AbortSignal) {
    const response = await fetch('/__chart_fixture/' + id + '/' + path, { signal })
    if (!response.ok) throw Error('Sample feed HTTP ' + response.status)
    return await response.json() as T
  }
  return {
    id, label, docs: 'https://example.test/chart-fixture',
    capabilities: {
      discovery: true, candles: true, liveCandles: true, stats: true, liveStats: true,
      trades: true, liveTrades: true, book: true, liveBook: true, funding: true, openInterest: true,
      fundingHistory: true, interestHistory: id !== 'fixture-a', pageSize: 1000,
      history: 'Deterministic synthetic prices for browser regression', orderBook: 'snapshot', latency: 'realtime',
    },
    discover: (signal) => request<Discovery>('discover', signal),
    stats: async (_markets, signal) => (await request<Discovery>('discover', signal)).stats,
    candles: ({ instrument, interval, start, end, limit }: CandleQuery, signal) =>
      request('candles?' + new URLSearchParams({
        key: instrument.key, interval, start: String(start), end: String(end), limit: String(limit),
      }), signal),
    trades: (instrument, _limit, signal) => request('trades?key=' + encodeURIComponent(instrument.key), signal),
    book: (instrument, _limit, signal) => request('book?key=' + encodeURIComponent(instrument.key), signal),
    fundingHistory: (_instrument, range, signal) => request(historyUrl('funding', range), signal),
    interestHistory: id === 'fixture-a' ? undefined :
      (_instrument, range, signal) => request(historyUrl('interest', range), signal),
    createFeed: (handlers) => fixtureFeed(id, handlers),
  }
}

const historyUrl = (metric: string, range: AnalyticsWindow) =>
  metric + '?start=' + range.start + '&end=' + range.end
