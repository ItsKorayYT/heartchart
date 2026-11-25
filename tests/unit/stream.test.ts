import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChannelSocket } from '../../src/lib/stream'

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  send = vi.fn()
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
  onerror?: () => void
  constructor() {
    FakeSocket.instances.push(this)
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }
  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) })
  }
}

function socket(overrides: Partial<ConstructorParameters<typeof ChannelSocket>[0]> = {}) {
  return new ChannelSocket({
    name: 'test',
    url: 'wss://example.test/ws',
    heartbeatMs: 15000,
    staleMs: 60000,
    batchSize: 10,
    subscribePayload: (natives) => [{ op: 'subscribe', args: natives }],
    unsubscribePayload: (natives) => [{ op: 'unsubscribe', args: natives }],
    heartbeat: () => ({ op: 'ping' }),
    decode: (message: unknown) => {
      const msg = message as { key?: string; data?: unknown }
      return msg.key ? { key: msg.key, data: msg.data } : null
    },
    ...overrides,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.instances = []
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('deduplicates subscriptions, reference counts and routes messages', () => {
  const feed = socket()
  const first = vi.fn(),
    second = vi.fn(),
    other = vi.fn()
  feed.subscribe('candle:BTC:1m', 'candle:BTC:1m', first)
  feed.subscribe('candle:BTC:1m', 'candle:BTC:1m', second)
  feed.subscribe('trades:BTC', 'trades:BTC', other)
  const ws = FakeSocket.instances[0]
  ws.open()
  expect(ws.send).toHaveBeenCalledTimes(1)
  expect(JSON.parse(ws.send.mock.calls[0][0])).toEqual({
    op: 'subscribe',
    args: ['candle:BTC:1m', 'trades:BTC'],
  })
  ws.message({ key: 'candle:BTC:1m', data: 1 })
  ws.message({ key: 'trades:BTC', data: 2 })
  expect(first).toHaveBeenCalledWith(1)
  expect(second).toHaveBeenCalledWith(1)
  expect(other).toHaveBeenCalledWith(2)
  feed.subscribe('candle:BTC:1m', 'candle:BTC:1m', first)()
  expect(feed.subscriptionCount).toBe(2)
  feed.subscribe('candle:BTC:1m', 'candle:BTC:1m', second)()
  vi.advanceTimersByTime(70)
  expect(JSON.parse(ws.send.mock.calls.at(-1)![0])).toEqual({
    op: 'unsubscribe',
    args: ['candle:BTC:1m'],
  })
  feed.close()
})

it('coalesces subscription bursts into one protocol message', () => {
  const feed = socket()
  feed.subscribe('a', 'a', vi.fn())
  const ws = FakeSocket.instances[0]
  ws.open()
  feed.subscribe('b', 'b', vi.fn())
  feed.subscribe('c', 'c', vi.fn())
  expect(ws.send).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(70)
  expect(ws.send).toHaveBeenCalledTimes(2)
  expect(JSON.parse(ws.send.mock.calls[1][0]).args).toEqual(['b', 'c'])
  feed.close()
})

it('reconnects stale sockets, restores subscriptions and reports recovery', () => {
  const recovered = vi.fn()
  const feed = socket({ onRecovered: recovered })
  const cb = vi.fn()
  feed.subscribe('stats:BTC', 'stats:BTC', cb)
  const old = FakeSocket.instances[0]
  old.open()
  expect(cb).not.toHaveBeenCalled()
  // Watchdog closes the socket after the stale window.
  vi.advanceTimersByTime(65000)
  expect(FakeSocket.instances).toHaveLength(1)
  expect(old.readyState).toBe(3)
  vi.advanceTimersByTime(2000)
  expect(FakeSocket.instances).toHaveLength(2)
  const fresh = FakeSocket.instances[1]
  fresh.open()
  expect(recovered).toHaveBeenCalledOnce()
  expect(JSON.parse(fresh.send.mock.calls[0][0])).toEqual({
    op: 'subscribe',
    args: ['stats:BTC'],
  })
  feed.close()
  vi.advanceTimersByTime(120000)
  expect(FakeSocket.instances).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('stops reconnecting while offline and resumes when online', () => {
  const state = vi.fn()
  const feed = socket({ onState: state })
  const cb = vi.fn()
  feed.subscribe('trades:BTC', 'trades:BTC', cb)
  const ws = FakeSocket.instances[0]
  ws.open()
  expect(feed.state).toBe('Connected')
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
  window.dispatchEvent(new Event('offline'))
  expect(feed.state).toBe('Offline')
  vi.advanceTimersByTime(60000)
  expect(FakeSocket.instances).toHaveLength(1)
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  window.dispatchEvent(new Event('online'))
  expect(FakeSocket.instances).toHaveLength(2)
  FakeSocket.instances[1].open()
  expect(feed.state).toBe('Connected')
  expect(cb).not.toHaveBeenCalled()
  feed.close()
})

it('ignores malformed frames and unknown channels', () => {
  const feed = socket()
  const cb = vi.fn()
  feed.subscribe('a', 'a', cb)
  const ws = FakeSocket.instances[0]
  ws.open()
  ws.onmessage?.({ data: 'not json' })
  ws.message({ key: 'unknown', data: 1 })
  expect(cb).not.toHaveBeenCalled()
  feed.close()
})
