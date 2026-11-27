import type { FeedState } from './exchanges/types'

export type { FeedState }

export interface DecodedMessage {
  key: string
  data: unknown
}

export interface SocketConfig {
  name: string
  url: string
  heartbeatMs: number
  staleMs: number
  /** Build protocol messages that add the given native subscriptions. */
  subscribePayload: (natives: string[]) => unknown[]
  unsubscribePayload: (natives: string[]) => unknown[]
  heartbeat: () => unknown | undefined
  decode: (message: unknown) => DecodedMessage | DecodedMessage[] | null
  batchSize?: number
  onState?: (state: FeedState) => void
  onRecovered?: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false

export function combineStates(states: FeedState[]): FeedState {
  if (!states.length) return 'Idle'
  if (states.every((s) => s === 'Disabled')) return 'Disabled'
  if (states.some((s) => s === 'Connecting')) return 'Connecting'
  if (states.some((s) => s === 'Reconnecting')) return 'Reconnecting'
  if (states.some((s) => s === 'Offline')) return 'Offline'
  if (states.some((s) => s === 'Connected')) return 'Connected'
  return 'Idle'
}

interface Entry {
  native: string
  listeners: Set<(data: unknown) => void>
}

/**
 * A single reconnecting WebSocket shared by every pane and panel.
 * Subscriptions are deduplicated by key and reference counted.
 */
export class ChannelSocket {
  state: FeedState = 'Idle'
  private socket?: WebSocket
  private entries = new Map<string, Entry>()
  private retry?: ReturnType<typeof setTimeout>
  private beat?: ReturnType<typeof setInterval>
  private watchdog?: ReturnType<typeof setInterval>
  private connectTimer?: ReturnType<typeof setTimeout>
  private idleTimer?: ReturnType<typeof setTimeout>
  private flushTimer?: ReturnType<typeof setTimeout>
  private pendingAdd = new Set<string>()
  private pendingRemove = new Set<string>()
  private attempt = 0
  private last = 0
  private stopped = false
  private connectedOnce = false

  constructor(private config: SocketConfig) {
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('online', this.onOnline)
      window.addEventListener('offline', this.onOffline)
    }
  }

  get subscriptionCount() {
    return this.entries.size
  }

  subscribe(key: string, native: string, cb: (data: unknown) => void) {
    if (this.stopped) return () => {}
    clearTimeout(this.idleTimer)
    let entry = this.entries.get(key)
    if (!entry) {
      entry = { native, listeners: new Set() }
      this.entries.set(key, entry)
      if (this.socket?.readyState === 1) this.queueAdd(native)
      else this.connect()
    }
    entry.listeners.add(cb)
    return () => {
      const current = this.entries.get(key)
      if (!current) return
      current.listeners.delete(cb)
      if (current.listeners.size) return
      this.entries.delete(key)
      if (this.socket?.readyState === 1) this.queueRemove(current.native)
      if (!this.entries.size) this.scheduleIdle()
    }
  }

  reconnect() {
    this.retry && clearTimeout(this.retry)
    this.attempt = 0
    const old = this.socket
    this.socket = undefined
    try {
      old?.close()
    } catch {
      /* already closed */
    }
    if (this.entries.size) this.connect()
  }

  close() {
    this.stopped = true
    this.entries.clear()
    this.clear()
    this.socket?.close()
    this.socket = undefined
    this.setState('Idle')
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('online', this.onOnline)
      window.removeEventListener('offline', this.onOffline)
    }
  }

  private scheduleIdle() {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (this.entries.size || this.stopped) return
      const old = this.socket
      this.socket = undefined
      try {
        old?.close()
      } catch {}
      this.setState('Idle')
    }, 30000)
  }

  private onOnline = () => {
    if (this.stopped || !this.entries.size) return
    this.setState('Reconnecting')
    this.connect()
  }

  private onOffline = () => {
    if (this.stopped) return
    clearTimeout(this.retry)
    this.retry = undefined
    this.clearTimers()
    const old = this.socket
    this.socket = undefined
    try {
      old?.close()
    } catch {}
    this.setState('Offline')
  }

  private clearTimers() {
    clearInterval(this.beat)
    clearInterval(this.watchdog)
    clearTimeout(this.connectTimer)
  }

  private clear() {
    clearInterval(this.beat)
    clearInterval(this.watchdog)
    clearTimeout(this.connectTimer)
    clearTimeout(this.retry)
    clearTimeout(this.idleTimer)
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    this.pendingAdd.clear()
    this.pendingRemove.clear()
    this.retry = undefined
  }

  private setState(state: FeedState) {
    if (this.state === state) return
    this.state = state
    this.config.onState?.(state)
  }

  private connect() {
    if (this.stopped || !this.entries.size) return
    this.retry && clearTimeout(this.retry)
    if (this.socket && this.socket.readyState < 2) return
    if (!online()) {
      this.setState('Offline')
      return
    }
    this.setState(this.attempt ? 'Reconnecting' : 'Connecting')
    const ws = (this.socket = new WebSocket(this.config.url))
    ws.binaryType = 'arraybuffer'
    this.last = Date.now()
    this.connectTimer = setTimeout(() => {
      if (ws.readyState === 0) ws.close()
    }, 12000)
    this.beat = setInterval(() => {
      if (ws !== this.socket || ws.readyState !== 1) return
      try {
        const message = this.config.heartbeat()
        if (message !== undefined) this.send(message)
      } catch {
        ws.close()
      }
    }, this.config.heartbeatMs)
    this.watchdog = setInterval(() => {
      if (ws !== this.socket || ws.readyState !== 1) return
      if (Date.now() - this.last > this.config.staleMs) ws.close()
    }, 5000)
    ws.onopen = () => {
      if (this.stopped || ws !== this.socket) return
      this.attempt = 0
      this.last = Date.now()
      this.setState('Connected')
      this.pendingAdd.clear()
      this.pendingRemove.clear()
      const natives = [...this.entries.values()].map((entry) => entry.native)
      const size = Math.max(1, this.config.batchSize ?? natives.length)
      for (let i = 0; i < natives.length; i += size)
        this.sendAll(this.config.subscribePayload(natives.slice(i, i + size)))
      if (this.connectedOnce) this.config.onRecovered?.()
      this.connectedOnce = true
    }
    ws.onmessage = (event) => {
      if (this.stopped || ws !== this.socket) return
      this.last = Date.now()
      let message: unknown
      try {
        if (typeof event.data === 'string') {
          message = JSON.parse(event.data)
        } else if (event.data instanceof ArrayBuffer) {
          message = JSON.parse(new TextDecoder().decode(event.data))
        } else {
          message = event.data
        }
      } catch {
        return
      }
      const decoded = this.config.decode(message)
      if (!decoded) return
      for (const item of Array.isArray(decoded) ? decoded : [decoded]) {
        const entry = this.entries.get(item.key)
        if (!entry) continue
        entry.listeners.forEach((cb) => {
          try {
            cb(item.data)
          } catch (error) {
            console.error(this.config.name + ' listener failed', error)
          }
        })
      }
    }
    ws.onerror = () => {
      try {
        ws.close()
      } catch {}
    }
    ws.onclose = () => {
      if (this.stopped || ws !== this.socket) return
      this.clearTimers()
      this.socket = undefined
      this.attempt++
      if (!online()) {
        this.setState('Offline')
        return
      }
      this.setState(this.connectedOnce || this.attempt > 1 ? 'Reconnecting' : 'Connecting')
      const delay =
        Math.min(30000, 700 * 2 ** Math.min(6, this.attempt)) +
        Math.random() * 400
      this.retry = setTimeout(() => this.connect(), delay)
    }
  }

  private sendAll(messages: unknown[]) {
    for (const message of messages) this.send(message)
  }

  private send(message: unknown) {
    if (this.socket?.readyState !== 1) return
    try {
      this.socket.send(
        typeof message === 'string' ? message : JSON.stringify(message),
      )
    } catch {
      /* socket closed between the readyState check and send */
    }
  }

  private queueAdd(native: string) {
    this.pendingRemove.delete(native)
    this.pendingAdd.add(native)
    this.scheduleFlush()
  }

  private queueRemove(native: string) {
    this.pendingAdd.delete(native)
    this.pendingRemove.add(native)
    this.scheduleFlush()
  }

  /** Coalesces bursts so a market switch cannot exceed message-rate limits. */
  private scheduleFlush() {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined
      this.flushSubscriptions()
    }, 60)
  }

  private flushSubscriptions() {
    if (this.socket?.readyState !== 1) return
    const batch = Math.max(1, this.config.batchSize ?? 100)
    const removals = [...this.pendingRemove]
    this.pendingRemove.clear()
    for (let i = 0; i < removals.length; i += batch)
      this.sendAll(this.config.unsubscribePayload(removals.slice(i, i + batch)))
    const additions = [...this.pendingAdd]
    this.pendingAdd.clear()
    for (let i = 0; i < additions.length; i += batch)
      this.sendAll(this.config.subscribePayload(additions.slice(i, i + batch)))
  }
}
