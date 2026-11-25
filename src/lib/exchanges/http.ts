export class ExchangeError extends Error {
  status: number
  retryAt: number
  constructor(message: string, status = 0, retryAt = 0) {
    super(message)
    this.name = 'ExchangeError'
    this.status = status
    this.retryAt = retryAt
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason)
      },
      { once: true },
    )
  })

export function query(params: Record<string, string | number | boolean | undefined>) {
  const q = new URLSearchParams()
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== '') q.set(key, String(value))
  return q.toString()
}

/**
 * Small REST client shared by a provider. It spaces outbound requests,
 * honours Retry-After and turns network failures into readable errors.
 */
export class ExchangeHttp {
  private nextAt = 0
  private coolUntil = 0
  constructor(
    private label: string,
    private gapMs = 60,
    private timeoutMs = 15000,
  ) {}

  private async slot(signal: AbortSignal) {
    const now = Date.now()
    if (now < this.coolUntil)
      throw new ExchangeError(
        this.label +
          ' is rate limited. Retrying in ' +
          Math.ceil((this.coolUntil - now) / 1000) +
          's.',
        429,
        this.coolUntil,
      )
    const wait = this.nextAt - now
    if (wait > 0) await sleep(wait, signal)
    this.nextAt = Math.max(this.nextAt, Date.now()) + this.gapMs
  }

  async json<T>(
    url: string,
    signal: AbortSignal,
    init?: RequestInit,
  ): Promise<T> {
    await this.slot(signal)
    let response: Response
    try {
      response = await fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
      })
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof DOMException && error.name === 'TimeoutError')
        throw new ExchangeError(this.label + ' did not respond in time.', 0)
      throw new ExchangeError(
        this.label +
          ' is unreachable from this browser. The exchange may be blocked by CORS or by your region.',
        0,
      )
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('Retry-After')) || 0
      if (response.status === 429 || response.status === 418) {
        const seconds = Math.min(120, Math.max(5, retryAfter || 15))
        this.coolUntil = Date.now() + seconds * 1000
        throw new ExchangeError(
          this.label + ' is rate limited. Retrying in ' + seconds + 's.',
          response.status,
          this.coolUntil,
        )
      }
      let detail = ''
      try {
        detail = (await response.text()).slice(0, 180)
      } catch {
        /* ignore */
      }
      throw new ExchangeError(
        this.label +
          ' returned HTTP ' +
          response.status +
          (detail ? ': ' + detail : ''),
        response.status,
      )
    }
    try {
      return (await response.json()) as T
    } catch {
      throw new ExchangeError(this.label + ' returned an invalid response.', 0)
    }
  }

  cooldownUntil() {
    return this.coolUntil
  }
}

export const number = (value: unknown): number | undefined => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(n) ? n : undefined
}

export const fixed = (value: unknown, fallback = 0) => number(value) ?? fallback

export function bestNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    const n = number(value)
    if (n !== undefined) return n
  }
  return undefined
}
