import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ExchangeStream } from '../../src/lib/stream'

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  send = vi.fn()
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: string }) => void
  constructor() {
    FakeSocket.instances.push(this)
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
  message(channel: string, data: unknown) {
    this.onmessage?.({ data: JSON.stringify({ channel, data }) })
  }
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
it('shares subscriptions and discards messages for other markets and periods', () => {
  const stream = new ExchangeStream(vi.fn(), vi.fn())
  const socket = FakeSocket.instances[0],
    first = vi.fn(),
    second = vi.fn()
  const sub = { type: 'candle', coin: 'ETH', interval: '4h' }
  const a = stream.subscribe(sub, first),
    b = stream.subscribe(sub, second)
  socket.open()
  expect(socket.send).toHaveBeenCalledTimes(1)
  socket.message('candle', { s: 'BTC', i: '4h' })
  socket.message('candle', { s: 'ETH', i: '1m' })
  expect(first).not.toHaveBeenCalled()
  socket.message('candle', { s: 'ETH', i: '4h' })
  expect(first).toHaveBeenCalledTimes(1)
  expect(second).toHaveBeenCalledTimes(1)
  a()
  expect(socket.send).toHaveBeenCalledTimes(1)
  b()
  expect(socket.send).toHaveBeenLastCalledWith(
    JSON.stringify({ method: 'unsubscribe', subscription: sub }),
  )
  stream.close()
})
it('reconnects a stale socket, restores active subscriptions and stops timers on disposal', () => {
  const recovered = vi.fn(),
    stream = new ExchangeStream(vi.fn(), recovered)
  stream.subscribe({ type: 'allMids' }, vi.fn())
  const old = FakeSocket.instances[0]
  old.open()
  vi.advanceTimersByTime(50000)
  expect(FakeSocket.instances).toHaveLength(2)
  const fresh = FakeSocket.instances[1]
  fresh.open()
  expect(recovered).toHaveBeenCalledOnce()
  expect(fresh.send).toHaveBeenCalledWith(
    JSON.stringify({ method: 'subscribe', subscription: { type: 'allMids' } }),
  )
  stream.close()
  vi.advanceTimersByTime(120000)
  expect(FakeSocket.instances).toHaveLength(2)
  expect(vi.getTimerCount()).toBe(0)
})
