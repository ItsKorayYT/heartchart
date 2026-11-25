import { hyperliquid, type Context, type Trade, type Market } from './market'
import { ExchangeStream, type FeedState } from './stream'
import { read, save } from './storage'
export class MarketSession {
  markets = $state.raw<Market[]>(read('markets', []))
  mids = $state.raw<Record<string, string>>({})
  context = $state.raw<Context>()
  trades = $state.raw<Trade[]>([])
  state = $state<FeedState>('Connecting')
  stream: ExchangeStream
  updated = $state(0)
  revision = $state(0)
  private controller = new AbortController()
  private stops: (() => void)[] = []
  private stopMids: () => void
  private polling: ReturnType<typeof setInterval>
  private batch?: ReturnType<typeof setInterval>
  private nextMids?: Record<string, string>
  private nextTrades: Trade[] = []
  private nextContext?: Context
  private reading = false
  constructor() {
    this.stream = new ExchangeStream(
      (s) => {
        if (this.state !== s) this.state = s
      },
      () => {
        this.revision++
        void this.discover()
      },
    )
    this.stopMids = this.stream.subscribe<{ mids: Record<string, string> }>(
      { type: 'allMids' },
      (data) => {
        this.nextMids = data.mids
      },
    )
    this.polling = setInterval(() => void this.discover(), 30000)
    this.setBatch(350)
    void this.discover()
  }
  setBatch(delay: number) {
    clearInterval(this.batch)
    this.batch = setInterval(() => {
      if (this.nextContext || this.nextMids || this.nextTrades.length)
        this.updated = Date.now()
      if (this.nextMids) {
        this.mids = this.nextMids
        this.nextMids = undefined
      }
      if (this.nextContext) {
        this.context = this.nextContext
        this.nextContext = undefined
      }
      if (this.nextTrades.length) {
        const rows = new Map(this.trades.map((t) => [t.tid, t]))
        this.nextTrades.forEach((t) => rows.set(t.tid, t))
        this.nextTrades = []
        this.trades = [...rows.values()]
          .sort((a, b) => b.time - a.time || b.tid - a.tid)
          .slice(0, 60)
      }
    }, delay)
  }
  async discover() {
    if (this.reading || !navigator.onLine) return
    this.reading = true
    try {
      const rows = await hyperliquid.markets(this.controller.signal)
      if (this.controller.signal.aborted) return
      this.markets = rows
      save('markets', rows)
    } catch {
      /* Timed refresh retries and preserves the most recent discovery. */
    } finally {
      this.reading = false
    }
  }
  select(coin: string) {
    this.stops.forEach((stop) => stop())
    this.context = undefined
    this.nextContext = undefined
    this.trades = []
    this.nextTrades = []
    this.stops = [
      this.stream.subscribe<{ coin: string; ctx: Context }>(
        { type: 'activeAssetCtx', coin },
        (data) => (this.nextContext = data.ctx),
      ),
      this.stream.subscribe<Trade[]>({ type: 'trades', coin }, (rows) => {
        this.nextTrades.push(...rows.filter((t) => t.coin === coin))
      }),
    ]
  }
  close() {
    this.controller.abort()
    clearInterval(this.batch)
    clearInterval(this.polling)
    this.stops.forEach((s) => s())
    this.stopMids()
    this.stream.close()
  }
}
