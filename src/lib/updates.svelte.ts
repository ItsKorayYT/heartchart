import { Channel, invoke } from '@tauri-apps/api/core'

export const day = 86_400_000
type Release = { version: string; notes: string; bytes: number; ready: boolean }
const prefix = 'heartchart.updater.'
function read(name: string) {
  try { return localStorage.getItem(prefix + name) ?? '' } catch { return '' }
}
function save(name: string, value: string | number | boolean) {
  try { localStorage.setItem(prefix + name, String(value)) } catch { /* private storage */ }
}

// One session per app, independent of the settings dialog's lifetime.
export class UpdateSession {
  target = $state('')
  release = $state.raw<Release | null>(null)
  status = $state('')
  phase = $state<'idle' | 'checking' | 'downloading' | 'installing'>('idle')
  received = $state(0)
  automatic = $state(read('download') === 'true')
  notice = $state(false)
  last = $state(Number(read('last')) || 0)
  private retry = Number(read('retry')) || 0
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false

  private eligible() {
    return !!this.release && read('skip') !== this.release.version &&
      (read('defer') !== this.release.version || Number(read('until')) <= Date.now())
  }

  private schedule = () => {
    clearTimeout(this.timer)
    if (this.stopped || !this.target || this.phase !== 'idle') return
    const now = Date.now()
    if (this.last > now) this.last = now
    const due = Math.max(this.retry, this.last + day)
    if (navigator.onLine && due <= now) {
      void this.check(false)
      return
    }
    const until = Number(read('until'))
    if (until && until <= now && this.eligible()) {
      save('until', 0)
      this.notice = true
    }
    const wake = Math.min(due > now ? due : now + day, until > now ? until : now + day)
    this.timer = setTimeout(this.schedule, wake - now)
  }

  async start() {
    this.stopped = false
    this.target = await invoke<string>('updates_enabled').catch(() => '')
    if (!this.target || this.stopped) return
    this.release = await invoke<Release | null>('check_update', { cached: true }).catch(() => null)
    if (this.stopped) return
    this.notice = this.eligible()
    window.addEventListener('online', this.schedule)
    document.addEventListener('visibilitychange', this.schedule)
    this.schedule()
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    window.removeEventListener('online', this.schedule)
    document.removeEventListener('visibilitychange', this.schedule)
  }

  private canRequest(manual: boolean) {
    if (!navigator.onLine) { this.status = 'Offline. Saved updates are still available.'; return false }
    if (this.retry > Date.now() && (!manual || read('limited') === 'true')) {
      this.status = 'GitHub is limiting requests. Retry after ' + new Date(this.retry).toLocaleString()
      return false
    }
    return true
  }

  private failed(error: unknown, checking: boolean) {
    const rate = /^rate:(\d+)$/.exec(String(error))
    if (rate || checking) {
      this.retry = Date.now() + (rate ? Number(rate[1]) * 1000 : 3600_000)
      save('retry', this.retry)
      save('limited', !!rate)
    }
    this.status = rate ? 'GitHub is limiting requests. Retry after ' + new Date(this.retry).toLocaleString() : String(error)
  }

  async check(manual = true) {
    if (!this.target || this.phase !== 'idle' || !this.canRequest(manual)) return
    this.phase = 'checking'
    this.status = 'Checking GitHub Releases…'
    try {
      this.release = await invoke<Release | null>('check_update', { cached: false })
      this.last = Date.now()
      save('last', this.last)
      this.retry = 0
      save('retry', 0)
      save('limited', false)
      this.status = this.release ? '' : 'Heartchart is up to date.'
      this.notice = !manual && this.eligible()
      if (this.automatic && this.eligible() && !this.release?.ready) {
        this.phase = 'idle'
        await this.download()
      }
    } catch (error) {
      this.failed(error, true)
    } finally {
      this.phase = 'idle'
      this.schedule()
    }
  }

  setAutomatic(value: boolean) {
    this.automatic = value
    save('download', value)
    if (value && this.eligible()) void this.download()
  }

  defer(skip = false) {
    const version = this.release?.version
    if (!version) return
    save('skip', skip ? version : '')
    save('defer', skip ? '' : version)
    save('until', skip ? 0 : Date.now() + day)
    this.notice = false
    this.status = skip ? 'Automatic updates will skip this version.' : 'Reminder set for tomorrow.'
    this.schedule()
  }

  async download() {
    if (!this.release || this.release.ready || this.phase !== 'idle' || !this.canRequest(true)) return
    this.phase = 'downloading'
    this.received = 0
    this.status = ''
    const progress = new Channel<number>()
    progress.onmessage = bytes => { this.received = bytes }
    try {
      await invoke('download_update', { version: this.release.version, progress })
      this.release = { ...this.release, ready: true }
      this.status = 'Signature verified. Ready to install.'
    } catch (error) {
      this.failed(error, false)
    } finally {
      this.phase = 'idle'
      this.schedule()
    }
  }

  async install(restart: boolean) {
    if (!this.release?.ready || this.phase !== 'idle') return
    this.phase = 'installing'
    this.status = 'Verifying package…'
    try {
      const result = await invoke<string>('install_update', { version: this.release.version, restart })
      this.status = result === 'permission' ? 'Allow installs from Heartchart in Android settings, then tap Install again.'
        : result === 'prompt' ? 'Confirm installation in Android. Reopen Heartchart after updating.'
        : 'Installed. Reopen Heartchart to finish updating.'
      this.notice = false
    } catch (error) {
      this.status = String(error)
      if (this.status.includes('validation failed')) this.release = { ...this.release, ready: false }
    } finally {
      this.phase = 'idle'
      this.schedule()
    }
  }
}

export const updates = new UpdateSession()
