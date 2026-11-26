import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScriptRunner } from '../../src/lib/script/runner'
import type { ScriptBar } from '../../src/lib/script/runtime'
import type { WorkerRequest } from '../../src/lib/script/worker'
import { limits } from '../../src/lib/script/syntax'

class FakeWorker {
  static last: FakeWorker
  onmessage?: (event: { data: unknown[] }) => void
  received?: WorkerRequest
  terminated = false

  constructor() {
    FakeWorker.last = this
  }

  postMessage(message: WorkerRequest) {
    this.received = message
  }

  terminate() {
    this.terminated = true
  }
}

const bars: ScriptBar[] = [1, 2, 3].map((n) => ({ timestamp: n, open: n, high: n, low: n, close: n }))
const request = { jobs: [], bars, context: {}, stream: 'chart' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Heartchart Script worker transport', () => {
  it('sends only a verified candle suffix and resets its cache on a stream change', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const runner = new ScriptRunner()
    const first = runner.run(request)
    const worker = FakeWorker.last
    expect(worker.received).toMatchObject({ prefix: 0, bars })
    worker.onmessage?.({ data: [] })
    await first
    const changed = { ...bars[2], close: 4 }
    const second = runner.run({ ...request, bars: [bars[0], bars[1], changed] })
    expect(worker.received).toMatchObject({ prefix: 2, bars: [changed] })
    worker.onmessage?.({ data: [] })
    await second
    const replay = runner.run({ ...request, stream: 'replay' })
    expect(worker.received).toMatchObject({ prefix: 0, bars })
    worker.onmessage?.({ data: [] })
    await replay
    runner.close()
    expect(worker.terminated).toBe(true)
  })

  it('terminates workers on abort and deadline', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    vi.useFakeTimers()
    const runner = new ScriptRunner()
    const controller = new AbortController()
    const current = runner.run(request, controller.signal)
    const cancelled = expect(current).rejects.toHaveProperty('name', 'AbortError')
    const obsolete = FakeWorker.last
    controller.abort()
    await cancelled
    expect(obsolete.terminated).toBe(true)
    const runaway = runner.run(request)
    const expired = expect(runaway).rejects.toThrow('exceeded its time limit')
    await vi.advanceTimersByTimeAsync(limits.milliseconds + 1500)
    await expired
    expect(FakeWorker.last.terminated).toBe(true)
  })
})
