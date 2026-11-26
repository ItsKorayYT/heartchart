<script lang="ts">
  /**
   * Top-level trading journal dialog content.
   *
   * Owns the journal list: loads it once, imports completed paper/replay trades
   * idempotently whenever the desk revision changes, and re-saves every mutation.
   * Screenshots live in IndexedDB; entries, filters and deleted-import markers are
   * local-only storage so nothing leaves the browser.
   */
  import { onMount, untrack } from 'svelte'
  import { Download, FileDown, NotebookPen, Plus, Upload } from '@lucide/svelte'
  import { exchangeLabel } from '../../lib/exchanges/identity'
  import type { ExchangeHub } from '../../lib/exchanges/hub'
  import {
    capJournal,
    computeJournalAnalytics,
    deleteScreenshot,
    exportScreenshots,
    filterJournal,
    importFromDesk,
    journalMarkets,
    loadJournal,
    mergeJournalEntries,
    parseJournalCsv,
    parseJournalJson,
    putScreenshot,
    replaceScreenshots,
    saveJournal,
    toJournalBackup,
    toJournalCsv,
    toJournalJson,
  } from '../../lib/journal'
  import type { JournalFilter, JournalTrade } from '../../lib/journal/types'
  import { read, save } from '../../lib/storage'
  import { storageKeys } from '../../lib/trading/store'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import JournalAnalytics from './JournalAnalytics.svelte'
  import JournalEntryForm from './JournalEntryForm.svelte'
  import JournalFilters from './JournalFilters.svelte'
  import JournalTradeList from './JournalTradeList.svelte'
  import { signedMoney } from './format'

  let {
    desk,
    hub,
  }: {
    desk: TradingDesk
    hub?: ExchangeHub
  } = $props()

  type JournalTab = 'trades' | 'analytics' | 'transfer'
  interface PendingImport {
    name: string
    entries: JournalTrade[]
    skipped: number
    screenshots?: Record<string, string>
  }
  interface MarketChoice {
    key: string
    display: string
    exchange?: string
  }

  /** Ids of auto-imported trades the user deleted; they must not resurrect. */
  const suppressedKey = 'journalSuppressedImports'

  function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  }

  function parseStoredFilter(value: unknown): JournalFilter {
    if (!isRecord(value)) return {}
    const filter: JournalFilter = {}
    const text = (input: unknown) => (typeof input === 'string' ? input.trim() : '')
    const search = text(value.search)
    if (search) filter.search = search
    const source = value.source
    if (source === 'manual' || source === 'paper' || source === 'replay') filter.source = source
    const marketKey = text(value.marketKey)
    if (marketKey) filter.marketKey = marketKey
    const strategy = text(value.strategy)
    if (strategy) filter.strategy = strategy
    const tag = text(value.tag)
    if (tag) filter.tag = tag
    const direction = value.direction
    if (direction === 'long' || direction === 'short') filter.direction = direction
    const outcome = value.outcome
    if (outcome === 'win' || outcome === 'loss') filter.outcome = outcome
    if (typeof value.minRating === 'number' && Number.isFinite(value.minRating))
      filter.minRating = Math.min(5, Math.max(1, Math.round(value.minRating)))
    if (typeof value.from === 'number' && Number.isFinite(value.from)) filter.from = value.from
    if (typeof value.to === 'number' && Number.isFinite(value.to)) filter.to = value.to
    return filter
  }

  let entries = $state<JournalTrade[]>([])
  let loaded = $state(false)
  let tab = $state<JournalTab>('trades')
  let status = $state('')
  let error = $state('')

  let formOpen = $state(false)
  let editing = $state<JournalTrade | undefined>(undefined)

  let filter = $state<JournalFilter>(parseStoredFilter(read<unknown>(storageKeys.journalFilters, {})))
  let suppressed = $state<string[]>([])

  let hubMarkets = $state.raw<MarketChoice[]>([])

  let pending = $state<PendingImport | undefined>(undefined)
  let importStrategy = $state<'merge' | 'replace'>('merge')
  let replaceArmed = $state(false)
  let includeScreenshots = $state(false)

  let revisionSeen = -1
  let importTimer: ReturnType<typeof setTimeout> | undefined
  let lastSyncAt = 0

  const filtered = $derived.by(() => filterJournal(entries, filter))
  const analytics = $derived.by(() => computeJournalAnalytics(filtered))
  const totals = $derived(analytics.totals)

  const sourceCounts = $derived.by(() => {
    const counts = { manual: 0, paper: 0, replay: 0 }
    for (const entry of entries) counts[entry.source] += 1
    return counts
  })

  const formMarkets = $derived.by(() => {
    const choices = new Map<string, MarketChoice>()
    for (const market of journalMarkets(entries))
      choices.set(market.key, { key: market.key, display: market.display })
    for (const market of hubMarkets) if (!choices.has(market.key)) choices.set(market.key, market)
    return [...choices.values()]
  })

  const pendingStats = $derived.by(() => {
    const current = pending
    if (!current) return undefined
    const existingIds = new Set(entries.map((entry) => entry.id))
    let added = 0
    let updated = 0
    for (const entry of current.entries) {
      if (existingIds.has(entry.id)) updated += 1
      else added += 1
    }
    return { added, updated }
  })

  const exportDate = () => new Date().toISOString().slice(0, 10)
  const exportName = (extension: 'json' | 'csv') => `heartchart-journal-${exportDate()}.${extension}`

  const pendingRowLabel = $derived.by(() => {
    const current = pending
    if (!current) return ''
    const rows = `${current.entries.length} valid row${current.entries.length === 1 ? '' : 's'}`
    const skipped = current.skipped
      ? `, ${current.skipped} invalid row${current.skipped === 1 ? '' : 's'} skipped`
      : ''
    return `${current.name} · ${rows}${skipped}`
  })

  const pendingMergeLabel = $derived.by(() => {
    const current = pending
    const stats = pendingStats
    if (!current || !stats) return ''
    const shots = Object.keys(current.screenshots ?? {}).length
    return `${stats.added} new · ${stats.updated} update${stats.updated === 1 ? '' : 's'} · ${shots} screenshot${shots === 1 ? '' : 's'}`
  })

  $effect(() => {
    save(storageKeys.journalFilters, { ...filter })
  })

  $effect(() => {
    const revision = desk.revision
    if (!loaded) return
    if (revision === revisionSeen) return
    revisionSeen = revision
    untrack(() => scheduleImport())
  })

  onMount(() => {
    const storedSuppressed = read<unknown>(suppressedKey, [])
    suppressed = Array.isArray(storedSuppressed)
      ? storedSuppressed.filter((id): id is string => typeof id === 'string').slice(-500)
      : []
    // The app also auto-imports on startup; keep entries the user deleted from
    // coming back by filtering them out of the loaded journal as well.
    const hidden = new Set(suppressed)
    const loadedEntries = loadJournal()
    entries = loadedEntries.filter(
      (entry) => entry.source === 'manual' || !hidden.has(entry.id),
    )
    if (entries.length !== loadedEntries.length) saveJournal(entries)
    revisionSeen = desk.revision
    syncImported()
    loaded = true
    hubMarkets = (hub?.instrumentList ?? [])
      .slice(0, 400)
      .map((instrument) => ({
        key: instrument.key,
        display: instrument.display,
        exchange: exchangeLabel(instrument.exchange),
      }))
    return () => {
      if (importTimer) clearTimeout(importTimer)
    }
  })

  /**
   * Throttled import: a live account bumps `desk.revision` on every tick, so the
   * importer runs at most once per second instead of once per price update.
   */
  function scheduleImport() {
    if (importTimer) return
    const wait = Math.max(0, 1000 - (Date.now() - lastSyncAt))
    if (wait === 0) {
      lastSyncAt = Date.now()
      syncImported()
      return
    }
    importTimer = setTimeout(() => {
      importTimer = undefined
      lastSyncAt = Date.now()
      syncImported()
    }, wait)
  }

  function syncImported() {
    const current = untrack(() => entries)
    try {
      const result = importFromDesk(untrack(() => desk.accounts), current)
      const hidden = new Set(untrack(() => suppressed))
      const currentById = new Map(current.map((entry) => [entry.id, entry]))
      const currentIds = new Set(currentById.keys())
      const next = result.entries
        .map((entry) => {
          const existing = currentById.get(entry.id)
          // A user edit outranks a re-import of the same fill; otherwise editing
          // notes, tags or the rating of an imported trade would be lost on the
          // next revision bump.
          return existing && existing.updatedAt > existing.createdAt ? existing : entry
        })
        .filter((entry) => !(hidden.has(entry.id) && !currentIds.has(entry.id)))
      let added = 0
      for (const entry of next) if (!currentIds.has(entry.id)) added += 1
      if (added > 0) {
        entries = next
        saveJournal(next)
        status = `${added} imported`
      }
    } catch {
      /* The journal is optional: trading must keep working without it. */
    }
  }

  function openNew() {
    editing = undefined
    formOpen = true
    error = ''
  }

  function startEdit(entry: JournalTrade) {
    editing = entry
    formOpen = true
    error = ''
  }

  function closeForm() {
    formOpen = false
    editing = undefined
  }

  function saveTrade(trade: JournalTrade) {
    const current = entries
    const exists = current.some((entry) => entry.id === trade.id)
    const next = exists
      ? current.map((entry) => (entry.id === trade.id ? trade : entry))
      : [...current, trade]
    entries = next
    saveJournal(next)
    status = exists ? 'Trade updated.' : 'Trade added.'
    closeForm()
  }

  function removeTrade(trade: JournalTrade) {
    if (trade.screenshotKey) void deleteScreenshot(trade.screenshotKey)
    if (trade.source !== 'manual') {
      suppressed = [...suppressed.filter((id) => id !== trade.id), trade.id].slice(-500)
      save(suppressedKey, suppressed)
    }
    const next = entries.filter((entry) => entry.id !== trade.id)
    entries = next
    saveJournal(next)
    status = 'Trade deleted.'
  }

  function applyFilter(next: JournalFilter) {
    filter = next
  }

  function clearFilters() {
    filter = {}
  }

  function downloadText(name: string, text: string, type: string) {
    const url = URL.createObjectURL(new Blob([text], { type }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 3000)
  }

  async function exportJson() {
    error = ''
    try {
      let screenshots: Record<string, string> | undefined
      let note = ''
      if (includeScreenshots) {
        const stored = await exportScreenshots()
        if (Object.keys(stored).length) screenshots = stored
        else note = ' No screenshots were stored in this browser.'
      }
      const text = screenshots
        ? JSON.stringify(toJournalBackup(entries, screenshots), null, 2)
        : toJournalJson(entries)
      downloadText(exportName('json'), text, 'application/json')
      status = `Exported ${entries.length} trade${entries.length === 1 ? '' : 's'} as JSON.${note}`
    } catch (caught) {
      error = caught instanceof Error ? caught.message : 'The journal could not be exported.'
    }
  }

  function exportCsv() {
    error = ''
    try {
      downloadText(exportName('csv'), toJournalCsv(entries), 'text/csv;charset=utf-8')
      status = `Exported ${entries.length} trade${entries.length === 1 ? '' : 's'} as CSV.`
    } catch (caught) {
      error = caught instanceof Error ? caught.message : 'The journal could not be exported.'
    }
  }

  async function prepareImport(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    pending = undefined
    replaceArmed = false
    error = ''
    status = ''
    tab = 'transfer'
    try {
      const text = await file.text()
      const name = file.name.toLowerCase()
      const looksJson = name.endsWith('.json') || text.trimStart().startsWith('{')
      let imported: JournalTrade[] = []
      let skipped = 0
      let screenshots: Record<string, string> | undefined
      if (looksJson) {
        imported = parseJournalJson(text)
        let raw: unknown
        try {
          raw = JSON.parse(text.replace(/^\uFEFF/, ''))
        } catch {
          raw = undefined
        }
        if (isRecord(raw)) {
          const rows = Array.isArray(raw.entries) ? raw.entries.length : 0
          skipped = Math.max(0, rows - imported.length)
          if (isRecord(raw.screenshots)) {
            const found: Record<string, string> = {}
            for (const [key, value] of Object.entries(raw.screenshots)) {
              if (key && typeof value === 'string' && value.startsWith('data:image/'))
                found[key] = value
            }
            if (Object.keys(found).length) screenshots = found
          }
        }
      } else {
        imported = parseJournalCsv(text)
        const dataRows =
          text
            .replace(/\r\n?/g, '\n')
            .split('\n')
            .filter((line) => line.trim() !== '').length - 1
        skipped = Math.max(0, dataRows - imported.length)
      }
      if (!imported.length) {
        error = 'No valid journal rows were found in that file.'
        return
      }
      pending = { name: file.name, entries: imported, skipped, screenshots }
      importStrategy = 'merge'
    } catch (caught) {
      error = caught instanceof Error ? caught.message : 'That file could not be read.'
    }
  }

  function cancelImport() {
    pending = undefined
    replaceArmed = false
  }

  async function applyImport() {
    const current = pending
    if (!current) return
    if (importStrategy === 'replace' && !replaceArmed) {
      replaceArmed = true
      return
    }
    const existingIds = new Set(entries.map((entry) => entry.id))
    let added = 0
    let updated = 0
    for (const entry of current.entries) {
      if (existingIds.has(entry.id)) updated += 1
      else added += 1
    }
    const merged =
      importStrategy === 'replace'
        ? current.entries.slice()
        : mergeJournalEntries(entries, current.entries)
    const capped = capJournal(merged)
    entries = capped
    saveJournal(capped)
    // An explicit import restores any previously deleted imports it contains.
    const restoredIds = new Set(current.entries.map((entry) => entry.id))
    if (suppressed.some((id) => restoredIds.has(id))) {
      suppressed = suppressed.filter((id) => !restoredIds.has(id))
      save(suppressedKey, suppressed)
    }

    const screenshots = current.screenshots ?? {}
    const keys = Object.keys(screenshots)
    let restored = 0
    let failed = 0
    if (keys.length) {
      if (importStrategy === 'replace') {
        try {
          if (await replaceScreenshots(screenshots)) restored = keys.length
          else failed = keys.length
        } catch {
          failed = keys.length
        }
      } else {
        for (const key of keys) {
          try {
            if (await putScreenshot(key, screenshots[key])) restored += 1
            else failed += 1
          } catch {
            failed += 1
          }
        }
      }
    }

    const parts: string[] = []
    if (importStrategy === 'replace')
      parts.push(`${current.entries.length} entries replaced`)
    else parts.push(`${added} added`, `${updated} updated`)
    if (current.skipped)
      parts.push(`${current.skipped} invalid row${current.skipped === 1 ? '' : 's'} skipped`)
    if (keys.length) {
      parts.push(`${restored} of ${keys.length} screenshot${keys.length === 1 ? '' : 's'} restored`)
      if (failed) parts.push(`${failed} screenshot${failed === 1 ? '' : 's'} failed`)
    }
    status = `Imported ${current.name}: ${parts.join(', ')}.`
    pending = undefined
    replaceArmed = false
  }
</script>

<div class="journal">
  <header class="head">
    <div class="totals" aria-label="Filtered journal totals">
      <span class="stat"><b>{totals.trades}</b><small>trades</small></span>
      <span class="stat"><b>{totals.winRate.toFixed(1)}%</b><small>win rate</small></span>
      <span class="stat" class:up={totals.netPnl > 0} class:down={totals.netPnl < 0}>
        <b>{signedMoney(totals.netPnl, '')}</b><small>net PnL</small>
      </span>
    </div>

    <div class="source-legend" aria-label="Journal source legend">
      <span class="badge manual" title="Records you entered by hand">
        Manual <em>{sourceCounts.manual}</em>
      </span>
      <span class="badge paper" title="Completed trades from paper/live simulation accounts">
        Simulated (paper) <em>{sourceCounts.paper}</em>
      </span>
      <span class="badge replay" title="Trades closed during historical replay practice">
        Historical replay <em>{sourceCounts.replay}</em>
      </span>
    </div>

    <div class="actions">
      <button type="button" data-testid="journal-new" onclick={openNew}>
        <Plus size={13} /> New trade
      </button>
      <button type="button" data-testid="journal-export-json" onclick={() => void exportJson()}>
        <Download size={13} /> Export JSON
      </button>
      <button type="button" data-testid="journal-export-csv" onclick={exportCsv}>
        <FileDown size={13} /> Export CSV
      </button>
      <label class="file-button">
        <Upload size={13} /> Import file
        <input
          type="file"
          accept=".json,.csv,application/json,text/csv"
          data-testid="journal-import"
          onchange={(event) => void prepareImport(event)}
        />
      </label>
    </div>
  </header>

  <p class="local-note">
    Journal is stored locally in this browser. Simulated and replay trades are distinguished from
    manually entered records.
  </p>
  {#if status}<p class="status" role="status">{status}</p>{/if}

  <nav class="tabs" aria-label="Journal sections">
    <button
      type="button"
      class:active={tab === 'trades'}
      aria-pressed={tab === 'trades'}
      onclick={() => (tab = 'trades')}>Trades</button
    >
    <button
      type="button"
      class:active={tab === 'analytics'}
      aria-pressed={tab === 'analytics'}
      onclick={() => (tab = 'analytics')}>Analytics</button
    >
    <button
      type="button"
      class:active={tab === 'transfer'}
      aria-pressed={tab === 'transfer'}
      onclick={() => (tab = 'transfer')}>Import / Export</button
    >
  </nav>

  {#if formOpen}
    {#key editing?.id ?? 'new'}
      <JournalEntryForm entry={editing} markets={formMarkets} onsave={saveTrade} oncancel={closeForm} />
    {/key}
  {:else}
    {#if tab !== 'transfer'}
      <JournalFilters
        filter={filter}
        entries={entries}
        shown={filtered.length}
        total={entries.length}
        update={applyFilter}
      />
    {/if}

    <div class="body">
      {#if tab === 'trades'}
        {#if entries.length === 0}
          <div class="empty" data-testid="journal-empty" role="status">
            <NotebookPen size={26} aria-hidden="true" />
            <h3>No journal trades yet</h3>
            <p>
              Completed paper trades and historical replay sessions are imported automatically when
              they close. Manual records stay in this browser and are never sent to an exchange.
            </p>
            <button type="button" class="journal-primary" data-testid="journal-add-first" onclick={openNew}>
              <Plus size={13} /> Add your first trade
            </button>
          </div>
        {:else if filtered.length === 0}
          <p class="no-match" role="status">
            No trades match these filters.
            <button type="button" onclick={clearFilters}>Clear filters</button>
          </p>
        {:else}
          <JournalTradeList entries={filtered} onedit={startEdit} ondelete={removeTrade} />
        {/if}
      {:else if tab === 'analytics'}
        <JournalAnalytics
          analytics={analytics}
          empty={filtered.length === 0}
          onclear={entries.length ? clearFilters : undefined}
        />
      {:else}
        <section class="transfer" aria-label="Import and export journal">
          <div class="transfer-grid">
            <section class="card">
              <h3>Export</h3>
              <p>
                JSON is lossless and can be imported again. CSV is for spreadsheets and loses the
                market key, leverage, funding and provenance columns.
              </p>
              <label class="check">
                <input type="checkbox" bind:checked={includeScreenshots} />
                Include screenshots in the JSON export (larger file)
              </label>
              <div class="row">
                <button type="button" onclick={() => void exportJson()}>
                  <Download size={13} /> Export JSON
                </button>
                <button type="button" onclick={exportCsv}>
                  <FileDown size={13} /> Export CSV
                </button>
              </div>
              <small class="hint">File name: {exportName('json')} · {exportName('csv')}</small>
            </section>

            <section class="card">
              <h3>Import</h3>
              <p>
                Import a Heartchart journal JSON export or a CSV export. Rows that cannot be
                validated are counted and reported, never silently dropped.
              </p>
              <label class="file-button">
                <Upload size={13} /> Choose .json or .csv
                <input
                  type="file"
                  accept=".json,.csv,application/json,text/csv"
                  data-testid="journal-import-file"
                  onchange={(event) => void prepareImport(event)}
                />
              </label>

              {#if pending}
                <div class="preview" role="group" aria-label="Import preview">
                  <p>{pendingRowLabel}</p>
                  {#if pendingMergeLabel}<p class="hint">{pendingMergeLabel}</p>{/if}
                  <label class="field">
                    <span>Merge strategy</span>
                    <select
                      aria-label="Import merge strategy"
                      value={importStrategy}
                      onchange={(event) => {
                        importStrategy =
                          event.currentTarget.value === 'replace' ? 'replace' : 'merge'
                        replaceArmed = false
                      }}
                    >
                      <option value="merge">Merge by id (keep existing entries)</option>
                      <option value="replace">Replace the whole journal</option>
                    </select>
                  </label>
                  {#if importStrategy === 'replace'}
                    <p class="warning" role="alert">
                      Replace deletes all {entries.length} existing entries in this browser —
                      including manual trades — before writing the file's {pending.entries.length}
                      entries. Screenshots are replaced by the file's screenshots.
                      {#if !replaceArmed}Click the confirm button twice to proceed.{/if}
                    </p>
                  {/if}
                  <div class="row">
                    <button
                      type="button"
                      class="journal-primary"
                      data-testid="journal-import-confirm"
                      onclick={() => void applyImport()}
                    >
                      {importStrategy === 'replace'
                        ? replaceArmed
                          ? `Replace all ${entries.length} with ${pending.entries.length}`
                          : 'Replace journal…'
                        : `Merge ${pending.entries.length} trade${pending.entries.length === 1 ? '' : 's'}`}
                    </button>
                    <button type="button" onclick={cancelImport}>Cancel</button>
                  </div>
                </div>
              {/if}
              {#if error}<p class="error" role="alert">{error}</p>{/if}
            </section>
          </div>
          <p class="hint">
            Journal entries are stored locally in this browser. Simulated (paper) and historical
            replay trades are colour-coded differently from manual records.
          </p>
        </section>
      {/if}
    </div>
  {/if}
</div>

<style>
  .journal {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    background: var(--bg);
    font-size: 12px;
    color: inherit;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-block-end: 1px solid var(--edge);
    background: var(--panel);
    flex: none;
  }
  .totals {
    display: flex;
    gap: 10px;
    flex-wrap: wrap;
  }
  .stat {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  .stat b {
    font-size: 14px;
    color: var(--fg, inherit);
  }
  .stat small {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .stat.up b {
    color: var(--up);
  }
  .stat.down b {
    color: var(--down);
  }
  .source-legend {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    align-items: center;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 5px;
    border: 1px solid var(--edge);
    border-radius: 3px;
    font-size: 9px;
    white-space: nowrap;
    color: var(--muted);
  }
  .badge em {
    font-style: normal;
    font-variant-numeric: tabular-nums;
    opacity: 0.8;
  }
  .badge.manual {
    color: var(--purple);
    border-color: rgba(182, 167, 255, 0.45);
    background: rgba(182, 167, 255, 0.08);
  }
  .badge.paper {
    color: var(--up);
    border-color: color-mix(in srgb, var(--up) 42%, transparent);
    background: color-mix(in srgb, var(--up) 8%, transparent);
  }
  .badge.replay {
    color: #8fb8ff;
    border-color: rgba(143, 184, 255, 0.45);
    background: rgba(143, 184, 255, 0.08);
  }
  .actions {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    margin-inline-start: auto;
  }
  button,
  .file-button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 27px;
    padding: 3px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font-size: 11px;
    white-space: nowrap;
    cursor: pointer;
  }
  button:hover:not(:disabled),
  .file-button:hover {
    color: var(--purple);
    border-color: var(--purple);
  }
  button.journal-primary {
    border-color: rgba(182, 167, 255, 0.5);
    background: var(--purple-bg);
    color: var(--purple);
    font-weight: 600;
  }
  .file-button {
    position: relative;
  }
  .file-button input {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    opacity: 0;
    pointer-events: none;
  }
  .local-note {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.45;
    padding: 5px 12px;
    border-block-end: 1px solid var(--edge);
    flex: none;
  }
  .status {
    color: var(--purple);
    font-size: 10px;
    padding: 3px 12px;
    border-block-end: 1px solid var(--edge);
    background: color-mix(in srgb, var(--purple) 6%, transparent);
    flex: none;
  }
  .tabs {
    display: flex;
    gap: 2px;
    padding: 5px 12px 0;
    border-block-end: 1px solid var(--edge);
    background: var(--panel);
    flex: none;
  }
  .tabs button {
    min-height: 27px;
    padding: 4px 10px;
    border: 1px solid transparent;
    border-block-end: 0;
    border-radius: 4px 4px 0 0;
    color: var(--dim);
    font-size: 11px;
  }
  .tabs button.active {
    color: var(--purple);
    border-color: var(--edge);
    background: var(--bg);
    margin-block-end: -1px;
  }
  .tabs button:hover:not(.active) {
    color: var(--muted);
    border-color: transparent;
  }
  .body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    flex-direction: column;
  }
  .empty {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    padding: 30px 26px;
    color: var(--muted);
    max-width: 560px;
  }
  .empty h3 {
    font-size: 15px;
    color: var(--fg, inherit);
  }
  .empty p {
    color: var(--dim);
    font-size: 11px;
    line-height: 1.6;
  }
  .no-match {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding: 14px 16px;
    color: var(--dim);
    font-size: 11px;
  }
  .no-match button {
    min-height: 24px;
  }
  .transfer {
    display: flex;
    flex-direction: column;
    gap: 9px;
    padding: 12px;
  }
  .transfer-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px;
  }
  .card {
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 9px;
    background: var(--panel);
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .card h3 {
    font-size: 10px;
    font-weight: 600;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .card p {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.55;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--muted);
    font-size: 11px;
  }
  .row {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
  }
  .preview {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 7px;
    background: var(--bg);
  }
  .preview p {
    color: var(--muted);
    font-size: 11px;
  }
  .preview p.hint {
    color: var(--dim);
    font-size: 10px;
  }
  .field {
    display: grid;
    gap: 2px;
  }
  .field span {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .field select {
    min-height: 26px;
    padding: 2px 5px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    color: inherit;
    font-size: 11px;
  }
  .warning {
    color: var(--down);
    font-size: 10px;
    line-height: 1.5;
    border: 1px solid color-mix(in srgb, var(--down) 45%, transparent);
    border-radius: 4px;
    padding: 5px 7px;
    background: color-mix(in srgb, var(--down) 7%, transparent);
  }
  .hint {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.5;
  }
  .error {
    color: var(--down);
    font-size: 11px;
  }
  @media (max-width: 760px) {
    .transfer-grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .actions {
      margin-inline-start: 0;
      flex-basis: 100%;
    }
  }
  @media (max-width: 420px) {
    .head {
      padding: 7px 9px;
    }
    .tabs {
      padding-inline: 9px;
    }
    .local-note,
    .status {
      padding-inline: 9px;
    }
    .transfer {
      padding: 9px;
    }
    .empty {
      padding: 20px 12px;
    }
    .tabs button {
      flex: 1;
      justify-content: center;
      padding-inline: 4px;
    }
  }
</style>
