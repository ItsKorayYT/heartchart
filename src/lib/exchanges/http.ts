import { canNativeFetch, nativePublicMarketFetch } from '../platform'

export type ExchangeErrorKind =
  | 'cors'
  | 'rate-limit'
  | 'timeout'
  | 'outage'
  | 'credentials'
  | 'http'
  | 'network'
  | 'offline'
  | 'parse'

export class ExchangeError extends Error {
  status: number
  retryAt: number
  kind: ExchangeErrorKind
  detail: string
  constructor(
    message: string,
    status = 0,
    retryAt = 0,
    kind: ExchangeErrorKind = 'network',
    detail = '',
  ) {
    super(message)
    this.name = 'ExchangeError'
    this.status = status
    this.retryAt = retryAt
    this.kind = kind
    this.detail = detail || message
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
 * Removes the query string from a URL for diagnostics. Provider URLs can carry
 * API keys in the query (for example EODHD's `api_token`), so user-visible error
 * text and stored diagnostics must never include it.
 */
export function redactUrl(url: string): string {
  const cut = url.search(/[?#]/)
  return cut < 0 ? url : `${url.slice(0, cut)}?<redacted>`
}

/** Masks API-key-looking query parameters that a provider echoed in an error body. */
export function redactSecrets(text: string): string {
  return text.replace(
    /\b(api_?token|api_?key|apikey|token|secret|access_?key)=([^&\s"'<]+)/gi,
    (_match, key: string) => `${key}=<redacted>`,
  )
}

export function parseRetryAfter(value: string | null | undefined): number {
  if (!value) return 0
  const numeric = Number(value.trim())
  if (Number.isFinite(numeric) && numeric > 0) return Math.ceil(numeric)
  const timestamp = Date.parse(value)
  if (Number.isFinite(timestamp)) {
    const seconds = Math.ceil((timestamp - Date.now()) / 1000)
    return seconds > 0 ? seconds : 0
  }
  return 0
}

/** Extracts a concise human-readable reason from an exchange JSON/text error body. */
export function extractErrorReason(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('<')) return ''
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (Array.isArray(parsed)) {
      if (parsed[0] === 'error' && typeof parsed[2] === 'string')
        return parsed[2].trim()
      const first = parsed.find((item) => typeof item === 'string' && item.trim())
      if (typeof first === 'string') return first.trim()
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if (obj.error && typeof obj.error === 'object' && !Array.isArray(obj.error)) {
        const nested = obj.error as Record<string, unknown>
        if (typeof nested.message === 'string' && nested.message.trim())
          return nested.message.trim()
      }
      if (Array.isArray(obj.error)) {
        const first = obj.error.find((item) => typeof item === 'string' && item.trim())
        if (typeof first === 'string') return first.trim()
      }
      for (const field of ['message', 'msg', 'retMsg', 'detail', 'error', 'reason']) {
        const val = obj[field]
        if (typeof val === 'string' && val.trim()) return val.trim()
      }
    }
  } catch {
    // Plain text fallback — keep short and avoid raw markup/JSON blobs.
    if (!trimmed.startsWith('{') && !trimmed.startsWith('['))
      return trimmed.replace(/\s+/g, ' ').slice(0, 140)
  }
  return ''
}

export function formatHttpFailure(
  label: string,
  status: number,
  rawBody: string,
): { message: string; detail: string; kind: ExchangeErrorKind } {
  const reason = redactSecrets(extractErrorReason(rawBody))
  const rawSnippet = redactSecrets(rawBody.trim().replace(/\s+/g, ' ').slice(0, 260))
  const detail = `HTTP ${status}${rawSnippet ? ': ' + rawSnippet : ''}`
  if (status === 401)
    return {
      kind: 'credentials',
      message: `${label} requires a valid API key${reason ? ` (${reason})` : ''}.`,
      detail,
    }
  if (status === 403)
    return {
      kind: 'http',
      message: `${label} declined the request (access restricted or forbidden)${reason ? `: ${reason}` : '.'}`,
      detail,
    }
  if (status === 404)
    return {
      kind: 'http',
      message: `${label} endpoint or market was not found.`,
      detail,
    }
  if (status === 429 || status === 418)
    return {
      kind: 'rate-limit',
      message: `${label} is rate limited. Please wait before retrying.`,
      detail,
    }
  if (status >= 500)
    return {
      kind: 'outage',
      message: `${label} is temporarily unavailable (service error ${status}).`,
      detail,
    }
  return {
    kind: 'http',
    message: reason
      ? `${label} rejected the request: ${reason}`
      : `${label} returned an unexpected error (HTTP ${status}).`,
    detail,
  }
}

export function computeBackoffMs(attempt: number, baseMs = 450, maxMs = 8000): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt))
  const jitter = Math.random() * Math.min(350, exp * 0.35)
  return Math.round(exp + jitter)
}

interface InFlight {
  controller: AbortController
  consumers: number
  promise: Promise<unknown>
}

/**
 * Small REST client shared by a provider. It spaces outbound requests,
 * deduplicates identical in-flight GETs, honours Retry-After, retries transient
 * outages with exponential backoff + jitter, uses strictly scoped native HTTP
 * when available, and turns failures into readable errors.
 */
export class ExchangeHttp {
  private nextAt = 0
  private coolUntil = 0
  private inflight = new Map<string, InFlight>()
  constructor(
    private label: string,
    private gapMs = 60,
    private timeoutMs = 15000,
    private maxRetries = 1,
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
        'rate-limit',
      )
    const wait = this.nextAt - now
    if (wait > 0) await sleep(wait, signal)
    this.nextAt = Math.max(this.nextAt, Date.now()) + this.gapMs
  }

  private isDeduplicatable(init?: RequestInit): boolean {
    if (!init) return true
    const method = (init.method ?? 'GET').toUpperCase()
    return method === 'GET' && !init.body && !init.headers
  }

  async json<T>(
    url: string,
    signal: AbortSignal,
    init?: RequestInit,
  ): Promise<T> {
    if (signal.aborted) throw signal.reason
    if (typeof navigator !== 'undefined' && navigator.onLine === false)
      throw new ExchangeError(
        this.label + ' is offline. Waiting for network reconnection.',
        0,
        0,
        'offline',
      )

    if (!this.isDeduplicatable(init)) {
      return this.executeWithRetry<T>(url, signal, init)
    }

    let entry = this.inflight.get(url)
    if (!entry) {
      const controller = new AbortController()
      const promise = this.executeWithRetry<T>(url, controller.signal, init).finally(() => {
        if (this.inflight.get(url) === entry) this.inflight.delete(url)
      })
      entry = { controller, consumers: 0, promise }
      this.inflight.set(url, entry)
    }
    const shared = entry
    shared.consumers++
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--shared.consumers <= 0) {
        if (this.inflight.get(url) === shared) this.inflight.delete(url)
        shared.controller.abort()
      }
    }
    const onAbort = () => release()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await new Promise<T>((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason)
        const abortReject = () => reject(signal.reason)
        signal.addEventListener('abort', abortReject, { once: true })
        shared.promise.then(
          (val) => {
            signal.removeEventListener('abort', abortReject)
            resolve(val as T)
          },
          (err) => {
            signal.removeEventListener('abort', abortReject)
            reject(err)
          },
        )
      })
      return result
    } finally {
      signal.removeEventListener('abort', onAbort)
      release()
    }
  }

  private async executeWithRetry<T>(
    url: string,
    signal: AbortSignal,
    init?: RequestInit,
  ): Promise<T> {
    const canRetry = !init?.method || init.method.toUpperCase() === 'GET'
    const attempts = canRetry ? Math.max(0, this.maxRetries) : 0
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.requestOnce<T>(url, signal, init)
      } catch (error) {
        if (signal.aborted) throw error
        const transient =
          error instanceof ExchangeError &&
          (error.kind === 'outage' || error.kind === 'timeout')
        if (!transient || attempt >= attempts) throw error
        await sleep(computeBackoffMs(attempt), signal)
      }
    }
  }

  private async requestOnce<T>(
    url: string,
    signal: AbortSignal,
    init?: RequestInit,
  ): Promise<T> {
    await this.slot(signal)
    const isPlainGet = (!init?.method || init.method.toUpperCase() === 'GET') && !init?.body && !init?.headers
    if (isPlainGet && canNativeFetch(url)) {
      return this.nativeJson<T>(url, signal)
    }

    let response: Response
    try {
      response = await fetch(url, {
        ...init,
        signal: AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)]),
      })
    } catch (error) {
      if (signal.aborted) throw error
      if (error instanceof DOMException && error.name === 'TimeoutError')
        throw new ExchangeError(
          this.label + ' did not respond in time.',
          0,
          0,
          'timeout',
          `Request timed out after ${Math.round(this.timeoutMs / 1000)}s: ${redactUrl(url)}`,
        )
      if (typeof navigator !== 'undefined' && navigator.onLine === false)
        throw new ExchangeError(
          this.label + ' is offline. Waiting for network reconnection.',
          0,
          0,
          'offline',
        )
      throw new ExchangeError(
        this.label +
          ' is unreachable from this browser. The exchange may block browser CORS requests or restrict access in your region.',
        0,
        0,
        'cors',
        `Browser fetch failed (${error instanceof Error ? error.message : String(error)}): ${redactUrl(url)}`,
      )
    }

    if (!response.ok) {
      const retryAfter = parseRetryAfter(response.headers.get('Retry-After'))
      if (response.status === 429 || response.status === 418) {
        const seconds = Math.min(120, Math.max(5, retryAfter || 15))
        this.coolUntil = Date.now() + seconds * 1000
        throw new ExchangeError(
          this.label + ' is rate limited. Retrying in ' + seconds + 's.',
          response.status,
          this.coolUntil,
          'rate-limit',
          `HTTP ${response.status} (Retry-After: ${retryAfter || 'none'}) on ${redactUrl(url)}`,
        )
      }
      let rawBody = ''
      try {
        rawBody = (await response.text()).slice(0, 600)
      } catch {
        /* ignore */
      }
      const formatted = formatHttpFailure(this.label, response.status, rawBody)
      throw new ExchangeError(
        formatted.message,
        response.status,
        0,
        formatted.kind,
        formatted.detail,
      )
    }
    try {
      return (await response.json()) as T
    } catch {
      throw new ExchangeError(
        this.label + ' returned an invalid response.',
        0,
        0,
        'parse',
        `Invalid JSON payload from ${redactUrl(url)}`,
      )
    }
  }

  private async nativeJson<T>(url: string, signal: AbortSignal): Promise<T> {
    let response: { status: number; retryAfter: string | null; body: string }
    try {
      response = await new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason)
        const onAbort = () => reject(signal.reason)
        signal.addEventListener('abort', onAbort, { once: true })
        nativePublicMarketFetch(url, this.timeoutMs).then(
          (val) => {
            signal.removeEventListener('abort', onAbort)
            resolve(val)
          },
          (err) => {
            signal.removeEventListener('abort', onAbort)
            reject(err)
          },
        )
      })
    } catch (error) {
      if (signal.aborted) throw error
      const text = error instanceof Error ? error.message : String(error)
      if (text.startsWith('timeout:'))
        throw new ExchangeError(
          this.label + ' did not respond in time.',
          0,
          0,
          'timeout',
          `${text} (${redactUrl(url)})`,
        )
      throw new ExchangeError(
        this.label + ' could not be reached. The service may be temporarily unavailable.',
        0,
        0,
        'network',
        `Native HTTP failed (${text}): ${redactUrl(url)}`,
      )
    }
    if (response.status < 200 || response.status >= 300) {
      const retryAfter = parseRetryAfter(response.retryAfter)
      if (response.status === 429 || response.status === 418) {
        const seconds = Math.min(120, Math.max(5, retryAfter || 15))
        this.coolUntil = Date.now() + seconds * 1000
        throw new ExchangeError(
          this.label + ' is rate limited. Retrying in ' + seconds + 's.',
          response.status,
          this.coolUntil,
          'rate-limit',
          `Native HTTP ${response.status} (Retry-After: ${retryAfter || 'none'}) on ${redactUrl(url)}`,
        )
      }
      const formatted = formatHttpFailure(this.label, response.status, response.body)
      throw new ExchangeError(
        formatted.message,
        response.status,
        0,
        formatted.kind,
        formatted.detail,
      )
    }
    try {
      return JSON.parse(response.body) as T
    } catch {
      throw new ExchangeError(
        this.label + ' returned an invalid response.',
        0,
        0,
        'parse',
        `Invalid JSON payload from native HTTP on ${redactUrl(url)}`,
      )
    }
  }

  cooldownUntil() {
    return this.coolUntil
  }

  resetCooldown() {
    this.coolUntil = 0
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
