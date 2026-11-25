export type FeedState = 'Connecting' | 'Connected' | 'Reconnecting' | 'Offline'
type Subscription = { type: string; coin?: string; interval?: string }
type Listener = (data: unknown) => void
export class ExchangeStream {
  private socket?: WebSocket
  private listeners = new Map<
    string,
    { sub: Subscription; listeners: Set<Listener> }
  >()
  private retry?: ReturnType<typeof setTimeout>
  private beat?: ReturnType<typeof setInterval>
  private attempt = 0
  private last = 0
  private deadline = 0
  private stopped = false
  constructor(
    private state: (s: FeedState) => void,
    private recovered: () => void,
  ) {
    window.addEventListener('online', this.connect)
    window.addEventListener('offline', this.offline)
    this.connect()
  }
  private offline = () => {
    this.attempt = Math.max(1, this.attempt)
    this.state('Offline')
    this.socket?.close()
    clearTimeout(this.retry)
  }
  private connect = () => {
    clearTimeout(this.retry)
    if (this.stopped) return
    if (!navigator.onLine) {
      this.offline()
      return
    }
    if (this.socket && this.socket.readyState < 2) return
    this.state(this.attempt ? 'Reconnecting' : 'Connecting')
    const ws = (this.socket = new WebSocket('wss://api.hyperliquid.xyz/ws'))
    this.deadline = Date.now() + 15000
    clearInterval(this.beat)
    const heartbeat = (this.beat = setInterval(() => {
      if (
        (ws.readyState === 0 && Date.now() > this.deadline) ||
        (ws.readyState === 1 && Date.now() - this.last > 45000)
      )
        ws.close()
      else if (ws.readyState === 1) ws.send(JSON.stringify({ method: 'ping' }))
    }, 12000))
    ws.onopen = () => {
      if (this.stopped || ws !== this.socket) return
      this.last = Date.now()
      for (const { sub } of this.listeners.values()) this.send('subscribe', sub)
      if (this.attempt) this.recovered()
    }
    ws.onmessage = (e) => {
      if (this.stopped || ws !== this.socket || !navigator.onLine) return
      let msg
      try {
        msg = JSON.parse(e.data)
      } catch {
        return
      }
      if (
        !['candle', 'trades', 'activeAssetCtx', 'allMids', 'l2Book'].includes(
          msg.channel,
        )
      )
        return
      this.last = Date.now()
      this.attempt = 0
      this.state('Connected')
      for (const { sub, listeners } of this.listeners.values()) {
        if (sub.type !== msg.channel) continue
        const item = Array.isArray(msg.data) ? msg.data[0] : msg.data
        if (
          (sub.coin && (item?.coin ?? item?.s) !== sub.coin) ||
          (sub.interval && item?.i !== sub.interval)
        )
          continue
        listeners.forEach((fn) => fn(msg.data))
      }
    }
    ws.onerror = () => ws.close()
    ws.onclose = () => {
      clearInterval(heartbeat)
      if (this.stopped || ws !== this.socket) return
      this.state(navigator.onLine ? 'Reconnecting' : 'Offline')
      this.attempt++
      if (navigator.onLine)
        this.retry = setTimeout(
          this.connect,
          Math.min(30000, 650 * 2 ** Math.min(6, this.attempt)) +
            Math.random() * 350,
        )
    }
  }
  private send(method: string, subscription: Subscription) {
    if (this.socket?.readyState === 1)
      this.socket.send(JSON.stringify({ method, subscription }))
  }
  subscribe<T>(sub: Subscription, cb: (data: T) => void) {
    const key = JSON.stringify(sub),
      handler = cb as Listener
    let entry = this.listeners.get(key)
    if (!entry) {
      entry = { sub, listeners: new Set() }
      this.listeners.set(key, entry)
      this.send('subscribe', sub)
    }
    entry.listeners.add(handler)
    return () => {
      const current = this.listeners.get(key)
      current?.listeners.delete(handler)
      if (current?.listeners.size === 0) {
        this.listeners.delete(key)
        this.send('unsubscribe', sub)
      }
    }
  }
  close() {
    this.stopped = true
    clearTimeout(this.retry)
    clearInterval(this.beat)
    window.removeEventListener('online', this.connect)
    window.removeEventListener('offline', this.offline)
    this.socket?.close()
    this.listeners.clear()
  }
}
