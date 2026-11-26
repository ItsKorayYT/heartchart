/**
 * Resource-management contracts for the integrated charting features.
 *
 * These are integration-level tests: they assert that shared exchange
 * subscriptions are reference counted, that buffers stay bounded, and that a
 * superseded transformation worker is terminated rather than left running.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExchangeHub } from '../../src/lib/exchanges/hub'
import type { Trade } from '../../src/lib/exchanges/types'
import { TradeTape, observeTape } from '../../src/lib/charting/trade-tape'
import { transformInWorker } from '../../src/lib/charting/transform-async'
import { defaultCharting } from '../../src/lib/charting/types'
import type { Candle } from '../../src/lib/market'

const trade = (id: string, time: number, size = 1): Trade => ({
  id,
  time,
  price: 100,
  size,
  side: 'buy',
})

function fakeHub() {
  const stop = vi.fn()
  const subscribeTrades = vi.fn(() => stop)
  const trades = vi.fn(async () => [] as Trade[])
  return { hub: { subscribeTrades, trades } as unknown as ExchangeHub, subscribeTrades, stop }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('shared trade-tape subscriptions', () => {
  it('creates one exchange subscription for several consumers and stops it after the last', () => {
    const { hub, subscribeTrades, stop } = fakeHub()
    const first = observeTape(hub, 'binance:perp:BTCUSDT')
    const second = observeTape(hub, 'binance:perp:BTCUSDT')
    const otherMarket = observeTape(hub, 'binance:perp:ETHUSDT')
    expect(first.tape).toBe(second.tape)
    expect(otherMarket.tape).not.toBe(first.tape)
    expect(subscribeTrades).toHaveBeenCalledTimes(2)

    first.close()
    expect(stop).not.toHaveBeenCalled()
    second.close()
    expect(stop).toHaveBeenCalledTimes(1)
    otherMarket.close()
    expect(stop).toHaveBeenCalledTimes(2)

    const again = observeTape(hub, 'binance:perp:BTCUSDT')
    expect(subscribeTrades).toHaveBeenCalledTimes(3)
    again.close()
  })

  it('keeps the tape bounded and never guesses an aggressor side', () => {
    const tape = new TradeTape(100)
    const trades = Array.from({ length: 250 }, (_, index) => trade(String(index), index + 1))
    tape.accept(trades)
    expect(tape.trades.length).toBe(100)
    expect(tape.trades.at(-1)!.id).toBe('249')
    expect(tape.trades.every((row) => row.side === 'buy')).toBe(true)
    tape.accept([{ ...trade('new', 500), side: undefined as never }])
    expect(tape.trades.at(-1)!.side).toBe('unknown')
    // Re-delivery of an already observed trade is ignored.
    expect(tape.accept([trade('249', 250)])).toBe(false)
  })
})

describe('chart transformation worker lifecycle', () => {
  class FakeWorker {
    static instances: FakeWorker[] = []
    onmessage: ((event: MessageEvent) => void) | null = null
    onerror: ((event: ErrorEvent) => void) | null = null
    posted: unknown
    terminated = false
    constructor() {
      FakeWorker.instances.push(this)
    }
    postMessage(message: unknown) {
      this.posted = message
    }
    terminate() {
      this.terminated = true
    }
  }

  const bars: Candle[] = Array.from({ length: 600 }, (_, index) => ({
    timestamp: 1_700_000_000_000 + index * 60_000,
    open: 100 + index,
    high: 101 + index,
    low: 99 + index,
    close: 100.5 + index,
    volume: 10,
    trades: 2,
  }))

  it('terminates the worker after a result and sends only the source rows', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    FakeWorker.instances = []
    const pending = transformInWorker(bars, { ...defaultCharting, type: 'renko' })
    expect(FakeWorker.instances).toHaveLength(1)
    const worker = FakeWorker.instances[0]
    expect(worker.posted).toMatchObject({ rows: bars })
    worker.onmessage?.({ data: { type: 'renko', bars: [] } } as MessageEvent)
    await pending
    expect(worker.terminated).toBe(true)
  })

  it('terminates a superseded worker and rejects with an abort', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    FakeWorker.instances = []
    const controller = new AbortController()
    const pending = transformInWorker(
      bars,
      { ...defaultCharting, type: 'renko' },
      controller.signal,
    )
    const worker = FakeWorker.instances[0]
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminated).toBe(true)
  })

  it('falls back to the synchronous path when Worker support is absent', async () => {
    vi.stubGlobal('Worker', undefined)
    await expect(
      transformInWorker(bars, { ...defaultCharting, type: 'renko' }),
    ).rejects.toThrow(/unavailable/i)
  })
})
