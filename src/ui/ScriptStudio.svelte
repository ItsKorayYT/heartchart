<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import {
    BookOpen,
    Braces,
    Code,
    Copy,
    Download,
    FilePlus2,
    Play,
    Plus,
    Save,
    Star,
    Trash2,
    Upload,
  } from '@lucide/svelte'
  import { read, save } from '../lib/storage'
  import { compile, runtimeVersion } from '../lib/script/compiler'
  import { constants, marketKinds, metadata, reference } from '../lib/script/builtins'
  import { examples } from '../lib/script/examples'
  import {
    createDocument,
    draftsKey,
    instantiateTemplate,
    lastDocumentKey,
    libraryKey,
    newVersion,
    parseDrafts,
    parseLastDocument,
    parseLibrary,
    parseScriptTemplates,
    scriptTemplatesKey,
    type ScriptDocument,
    type ScriptInstance,
    type ScriptVersion,
  } from '../lib/script/library'
  import { ScriptRunner } from '../lib/script/runner'
  import type { ScriptBar, ScriptContext, ScriptInspection } from '../lib/script/runtime'
  import { limits, ScriptError } from '../lib/script/syntax'
  import ScriptCode from './ScriptCode.svelte'
  import ScriptSettings from './ScriptSettings.svelte'

  import { loadRequestedSeries } from '../lib/script/market-requests'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import { isInterval } from '../lib/market'

  let {
    instances,
    update,
    initialId = '',
    chartName,
    replay,
    previewData,
    hub,
    backtest,
  }: {
    instances: ScriptInstance[]
    update: (rows: ScriptInstance[]) => void
    initialId?: string
    chartName: string
    replay: boolean
    hub?: ExchangeHub
    previewData: () => { bars: ScriptBar[]; context: ScriptContext }
    backtest: (instance: ScriptInstance) => void
  } = $props()

  function stored<T>(key: string, parse: (value: unknown) => T, fallback: T) {
    try {
      return parse(read(key, fallback))
    } catch {
      return fallback
    }
  }
  const defaultSource =
    'indicator("My indicator", overlay=true)\n\nplot(close, "Close", color="#a78bfa")\n'
  let library = $state.raw(stored(libraryKey, parseLibrary, []))
  let drafts = $state.raw(stored(draftsKey, parseDrafts, {}))
  let templates = $state.raw(stored(scriptTemplatesKey, parseScriptTemplates, {}))
  let docId = $state(untrack(() => stored(lastDocumentKey, parseLastDocument, 'draft')))
  let selected = $derived(library.find((entry) => entry.id === docId))
  let activeId = $state(untrack(() => initialId))
  let active = $derived(instances.find((entry) => entry.id === activeId))
  let source = $state(
    untrack(
      () =>
        drafts[docId] ??
        library.find((row) => row.id === docId)?.versions[0].source ??
        examples.find((_, i) => 'example-' + i === docId)?.source ??
        defaultSource,
    ),
  )
  let tab = $state<'editor' | 'chart' | 'reference'>(untrack(() => initialId) ? 'chart' : 'editor')
  let editorKey = $state(0)
  let query = $state('')
  let filter = $state('all')
  let libraryOpen = $state(false)
  let status = $state('')
  let error = $state('')
  let errorOffset = $state<number>()
  let inspecting = $state(false)
  let inspectIndex = $state<number>()
  let inspection = $state.raw<ScriptInspection>()
  let sourceEditor = $state.raw<ReturnType<typeof ScriptCode>>()
  let busy = $state(false)
  let metadataOpen = $state(false)
  let templateName = $state('')
  let file: HTMLInputElement
  const runner = new ScriptRunner()
  let revision = 0
  let marketLoad: AbortController | undefined
  const savedSource = $derived(
    selected?.versions[0].source ?? examples.find((_, i) => 'example-' + i === docId)?.source,
  )
  const dirty = $derived(source !== savedSource)
  const results = $derived(
    library
      .filter(
        (row) =>
          (filter !== 'favorites' || row.favorite) &&
          [row.name, row.description, ...row.tags]
            .join(' ')
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt),
  )
  const samples = $derived(
    examples
      .map((row, index) => ({ ...row, index }))
      .filter((row) =>
        [row.name, row.description, ...row.tags]
          .join(' ')
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
      ),
  )

  function setDraft(id: string, value?: string) {
    const next = { ...drafts }
    if (value === undefined) delete next[id]
    else next[id] = value
    drafts = next
    save(draftsKey, next)
  }
  function resetRun() {
    marketLoad?.abort()
    if (busy) runner.close()
    revision++
    busy = false
    status = error = ''
    errorOffset = undefined
    inspection = undefined
  }
  function change(value: string) {
    source = value
    setDraft(docId, value)
    resetRun()
  }
  function open(id: string, fallback: string) {
    docId = id
    source = drafts[id] ?? fallback
    save(lastDocumentKey, id)
    editorKey++
    metadataOpen = false
    libraryOpen = false
    tab = 'editor'
    resetRun()
  }
  function persist(next: ScriptDocument[]) {
    library = next
    save(libraryKey, next)
  }
  function report(errorValue: unknown) {
    if (errorValue instanceof ScriptError) {
      const { line, column, message, offset } = errorValue.diagnostic
      errorOffset = offset
      error = line + ':' + column + '  ' + message
    } else error = errorValue instanceof Error ? errorValue.message : String(errorValue)
  }
  function saveCurrent(copy = false) {
    try {
      const row =
        selected && !copy
          ? {
              ...selected,
              updatedAt: Date.now(),
              versions: dirty ? [newVersion(source), ...selected.versions] : selected.versions,
            }
          : createDocument(
              source,
              copy ? ((selected?.name ?? compile(source).title) + ' copy').slice(0, 120) : undefined,
            )
      if (!copy) setDraft(docId, undefined)
      persist([row, ...library.filter((entry) => entry.id !== row.id)])
      if (row.id !== docId) open(row.id, row.versions[0].source)
      error = ''
      status = copy ? 'Copy saved' : 'Version saved'
    } catch (err) {
      report(err)
    }
  }
  function patchDocument(part: Partial<ScriptDocument>) {
    if (selected)
      persist(
        library.map((row) => (row.id === docId ? { ...row, ...part, updatedAt: Date.now() } : row)),
      )
  }
  function deleteDocument() {
    if (!selected || !confirm('Delete "' + selected.name + '" from the script library?')) return
    persist(library.filter((entry) => entry.id !== docId))
    setDraft(docId, undefined)
    open('draft', defaultSource)
  }
  async function importFile(upload?: File) {
    if (!upload) return
    try {
      if (!/\.hcs$/i.test(upload.name) || upload.size > limits.source * 4)
        throw Error('Choose a Heartchart Script .hcs file within the source limit.')
      const text = (await upload.text()).replace(/^\uFEFF/, '')
      const row = createDocument(text)
      persist([row, ...library])
      open(row.id, text)
      status = 'Imported ' + upload.name
    } catch (err) {
      report(err)
    } finally {
      if (file) file.value = ''
    }
  }
  function exportSource() {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = (selected?.name ?? 'heartchart-script').replace(/[^\w -]/g, '_') + '.hcs'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 3000)
  }
  function restore(version: ScriptVersion) {
    change(version.source)
    editorKey++
    status = 'Version loaded into the editor'
  }
  async function apply(inspect = false) {
    resetRun()
    const request = revision
    try {
      const program = compile(source)
      const version = !dirty && selected ? selected.versions[0] : newVersion(source)
      const instance: ScriptInstance = {
        id: crypto.randomUUID(),
        documentId: selected?.id ?? crypto.randomUUID(),
        version,
        inputs: {},
        visible: true,
        alerts: [],
      }
      busy = true
      const { bars, context } = previewData()
      const controller = new AbortController()
      marketLoad = controller
      if (program.requests.length && context.marketKey && isInterval(context.timeframe)) {
        context.requested = await loadRequestedSeries(
          hub,
          program.requests,
          context.marketKey,
          context.timeframe,
          bars,
          context.asOf ?? Date.now(),
          controller.signal,
        )
      }
      if (request !== revision) return
      if (inspect) context.debug = { index: inspectIndex }
      const inputValues = inspect && active?.version.source === source ? { ...active.inputs } : {}
      const [result] = await runner.run({
        jobs: [{ id: instance.id, source, inputs: inputValues }],
        bars,
        context,
      })
      if (request !== revision) return
      if ('diagnostic' in result) throw new ScriptError(result.diagnostic)
      if (inspect) {
        inspection = result.result.debug
        status = 'Inspection complete'
        return
      }
      update([...instances, instance])
      activeId = instance.id
      status = 'Applied ' + program.title + ' to ' + chartName
    } catch (err) {
      if (request === revision) report(err)
    } finally {
      if (request === revision) {
        marketLoad = undefined
        busy = false
      }
    }
  }
  function saveTemplate() {
    const name = templateName.trim()
    if (!name || !instances.length) return
    if (Object.hasOwn(templates, name) && !confirm('Replace script template "' + name + '"?')) return
    const next = { ...templates, [name]: JSON.parse(JSON.stringify(instances)) as ScriptInstance[] }
    templates = next
    save(scriptTemplatesKey, next)
    templateName = ''
  }
  function applyTemplate(name: string) {
    update([...instances, ...instantiateTemplate(templates[name])])
  }
  function removeTemplate(name: string) {
    const next = { ...templates }
    delete next[name]
    templates = next
    save(scriptTemplatesKey, next)
  }
  onDestroy(() => {
    marketLoad?.abort()
    revision++
    runner.close()
  })
</script>

<div class="studio">
  <div class="studio-toolbar">
    <button
      type="button"
      class="library-toggle"
      aria-expanded={libraryOpen}
      onclick={() => (libraryOpen = !libraryOpen)}><BookOpen size={15} /> Library</button
    >
    <nav aria-label="Heartchart Script views">
      <button type="button" class:chosen={tab === 'editor'} onclick={() => (tab = 'editor')}
        ><Code size={15} /> Editor</button
      >
      <button type="button" class:chosen={tab === 'chart'} onclick={() => (tab = 'chart')}
        >On chart ({instances.length})</button
      >
      <button type="button" class:chosen={tab === 'reference'} onclick={() => (tab = 'reference')}
        ><Braces size={14} /> Reference</button
      >
    </nav>
    <span class="runtime">Runtime {runtimeVersion}</span>
  </div>
  <div class="studio-body">
    <aside class:expanded={libraryOpen} aria-label="Script library">
      <div class="aside-head">
        <strong>Script library</strong>
        <button
          type="button"
          aria-label="New script"
          title="New script"
          onclick={() => {
            const id = crypto.randomUUID()
            open(id, defaultSource)
            setDraft(id, source)
          }}><FilePlus2 size={16} /></button
        >
        <button type="button" aria-label="Import .hcs" title="Import .hcs" onclick={() => file.click()}
          ><Upload size={15} /></button
        >
        <input
          type="file"
          accept=".hcs"
          hidden
          bind:this={file}
          onchange={(e) => void importFile(e.currentTarget.files?.[0])}
        />
      </div>
      <input
        class="search"
        aria-label="Search scripts"
        placeholder="Search name or tag"
        bind:value={query}
      />
      <div class="library-filters">
        <button type="button" class:chosen={filter === 'all'} onclick={() => (filter = 'all')}
          >Recent</button
        >
        <button
          type="button"
          class:chosen={filter === 'favorites'}
          onclick={() => (filter = 'favorites')}>Favorites</button
        >
      </div>
      {#each results as row (row.id)}
        <button
          type="button"
          class="entry"
          class:current={docId === row.id}
          onclick={() => open(row.id, row.versions[0].source)}
        >
          <span
            >{row.name}{#if row.favorite}<Star size={11} fill="currentColor" />{/if}</span
          >
          {#if row.tags.length}<small>{row.tags.join(' · ')}</small>{/if}
        </button>
      {:else}
        <p class="empty">
          {query
            ? 'No matching saved scripts'
            : filter === 'favorites'
              ? 'No favorites yet'
              : 'No saved scripts yet'}
        </p>
      {/each}
      {#each Object.keys(drafts).filter((id) => !library.some((row) => row.id === id) && !id.startsWith('example-') && id !== docId) as id (id)}
        <button type="button" class="entry" onclick={() => open(id, drafts[id])}
          >Unsaved draft <small>{id.slice(0, 8)}</small></button
        >
      {/each}
      {#if filter === 'all'}
        <h3>Examples</h3>
        {#each samples as example (example.name)}
          <button
            type="button"
            class="entry"
            class:current={docId === 'example-' + example.index}
            title={example.description}
            onclick={() => open('example-' + example.index, example.source)}
          >
            {example.name}<small>{example.tags.join(' · ')}</small>
          </button>
        {/each}
      {/if}
    </aside>
    <main class="studio-main">
      {#if tab === 'editor'}
        <div class="filebar">
          <div class="filename">
            <Code size={15} /><strong
              >{selected?.name ??
                examples.find((_, i) => 'example-' + i === docId)?.name ??
                'Untitled'}.hcs</strong
            >
            {#if dirty}<span title="Unsaved version" aria-label="Unsaved version"></span>{/if}
          </div>
          <div class="file-actions">
            <button
              type="button"
              aria-pressed={inspecting}
              class:chosen={inspecting}
              onclick={() => (inspecting = !inspecting)}>Inspect</button
            >
            {#if selected}
              <button
                type="button"
                aria-label={selected.favorite ? 'Remove favorite' : 'Favorite script'}
                title={selected.favorite ? 'Remove favorite' : 'Favorite script'}
                onclick={() => patchDocument({ favorite: !selected?.favorite })}
              >
                <Star size={15} fill={selected.favorite ? 'currentColor' : 'none'} /></button
              >
              <button
                type="button"
                class:chosen={metadataOpen}
                onclick={() => (metadataOpen = !metadataOpen)}>Details</button
              >
            {/if}
            <button
              type="button"
              aria-label="Duplicate script"
              title="Duplicate script"
              onclick={() => saveCurrent(true)}><Copy size={15} /></button
            >
            <button type="button" aria-label="Export .hcs" title="Export .hcs" onclick={exportSource}
              ><Download size={15} /></button
            >
            <button type="button" onclick={() => saveCurrent()}
              ><Save size={15} /><span>Save</span></button
            >
            <button type="button" class="primary" disabled={busy} onclick={() => void apply()}
              ><Play size={14} />{busy ? 'Running…' : 'Apply to chart'}</button
            >
          </div>
        </div>
        {#if metadataOpen && selected}
          <div class="metadata">
            <label
              >Name<input
                maxlength="120"
                value={selected.name}
                onchange={(e) => {
                  const name = e.currentTarget.value.trim()
                  if (name) patchDocument({ name })
                }}
              /></label
            >
            <label
              >Tags<input
                value={selected.tags.join(', ')}
                onchange={(e) =>
                  patchDocument({
                    tags: [
                      ...new Set(
                        e.currentTarget.value
                          .split(',')
                          .map((tag) => tag.trim().slice(0, 40))
                          .filter(Boolean),
                      ),
                    ].slice(0, 20),
                  })}
              /></label
            >
            <label class="description"
              >Description<input
                maxlength="1000"
                value={selected.description}
                onchange={(e) => patchDocument({ description: e.currentTarget.value })}
              /></label
            >
            <label
              >Saved versions<select
                aria-label="Restore saved version"
                value=""
                onchange={(e) => {
                  const version = selected?.versions.find((row) => row.id === e.currentTarget.value)
                  if (version) restore(version)
                  e.currentTarget.value = ''
                }}
              >
                <option value="">Load a saved version</option>
                {#each selected.versions as version (version.id)}
                  <option value={version.id}
                    >{new Date(version.savedAt).toLocaleString()} · {version.id.slice(0, 6)}</option
                  >
                {/each}
              </select></label
            >
            <button
              type="button"
              aria-label="Delete script"
              title="Delete script"
              onclick={deleteDocument}><Trash2 size={15} /></button
            >
          </div>
        {/if}
        {#key editorKey}<ScriptCode
            bind:this={sourceEditor}
            value={source}
            changed={change}
            run={() => void apply()}
          />{/key}
        {#if inspecting}
          <section class="inspection" aria-label="Script inspector">
            <header>
              <label
                >Bar index<input
                  type="number"
                  min="0"
                  step="1"
                  placeholder="Latest"
                  bind:value={inspectIndex}
                /></label
              >
              <button type="button" disabled={busy} onclick={() => void apply(true)}
                >Run inspector</button
              >
            </header>
            {#if inspection}
              <p>
                {inspection.index < 0
                  ? 'No supplied bars'
                  : (inspection.confirmed ? 'Confirmed' : 'Provisional') + ' bar ' + inspection.index}
                · {inspection.executionMs.toFixed(2)} ms execution · {inspection.compilationMs?.toFixed(
                  2,
                ) ?? '—'} ms compilation · {inspection.work.toLocaleString()} work · {inspection.samples.toLocaleString()}
                samples
              </p>
              <div class="inspector-grid">
                <div>
                  <strong>Variables</strong>{#each inspection.values as variable}<code
                      >{variable.name} = {variable.value ?? 'na'}</code
                    >{/each}
                </div>
                <div>
                  <strong>Inputs and requests</strong
                  >{#each Object.entries(inspection.inputs) as [name, value]}<code>{name} = {value}</code
                    >{/each}
                  {#each inspection.requests as request}<small
                      >{request.market} · {request.timeframe} · {request.available} available candles</small
                    >{/each}
                </div>
                <div>
                  <strong>Runtime console</strong>{#each inspection.logs as entry}<code
                      >{entry.index} · {entry.message}{entry.value === undefined
                        ? ''
                        : '  ' + entry.value}</code
                    >{:else}<small>No log entries at or before this bar.</small>{/each}
                </div>
              </div>
            {/if}
          </section>
        {/if}
      {:else if tab === 'chart'}
        <div class="chart-settings">
          <div class="chart-heading">
            <h3>{chartName}</h3>
            <button type="button" onclick={() => (tab = 'editor')}><Plus size={15} /> Add script</button>
          </div>
          <div class="instance-list">
            {#each instances as item (item.id)}
              <button
                type="button"
                class:chosen={activeId === item.id}
                onclick={() => (activeId = item.id)}
              >
                {compile(item.version.source).title} · {item.id.slice(0, 4)}
              </button>
            {:else}<p>No scripts on this chart.</p>{/each}
          </div>
          {#if active}
            {#key active.id}
              <ScriptSettings
                instance={active}
                {replay}
                {backtest}
                update={(item) => update(instances.map((row) => (row.id === item.id ? item : row)))}
                remove={() => {
                  update(instances.filter((item) => item.id !== activeId))
                  activeId = ''
                }}
              />
            {/key}
          {/if}
          <div class="template-list">
            <h4>Script templates</h4>
            {#if instances.length}
              <input
                aria-label="Script template name"
                placeholder="Template name"
                bind:value={templateName}
                maxlength="80"
              />
              <button type="button" disabled={!templateName.trim()} onclick={saveTemplate}
                >Save chart scripts</button
              >
            {/if}
            {#each Object.keys(templates) as name}
              <div>
                <strong>{name}</strong><button type="button" onclick={() => applyTemplate(name)}
                  >Add to chart</button
                >
                <button
                  type="button"
                  aria-label={'Delete template ' + name}
                  onclick={() => removeTemplate(name)}><Trash2 size={14} /></button
                >
              </div>
            {/each}
          </div>
        </div>
      {:else}
        <div class="reference">
          <h3>Quick reference</h3>
          <p>
            Begin with <code>indicator("Name", overlay=true)</code> or <code>strategy("Name")</code>. Use
            <code>name = expression</code>
            for immutable bindings and spaces to indent an <code>if</code> or <code>else</code> block.
            Define expression helpers with <code>fn double(value) = value * 2</code>.
          </p>
          <p>
            <code>close[1]</code> reads the previous bar. Missing samples are <code>na</code>. Use
            <code>isna</code>
            or <code>nz</code> to test or replace them. Use <code>result.field</code> for multi-output
            functions and <code>test ? a : b</code> for conditional values.
          </p>
          <p>
            Use <code>var</code> to keep a value across candles and <code>:=</code> to update it.
            <code>request.security</code> joins confirmed data from another timeframe or market.
            Use <code>draw.*</code> with a stable ID to update a drawing and <code>debug.log</code>
            to log values in Inspect.
          </p>
          <h4>Market series and constants</h4>
          <p class="symbols">{[...marketKinds.keys(), ...metadata, ...constants.keys()].join(' · ')}</p>
          <h4>Function signatures</h4>
          {#each reference as item (item.name)}<code class="signature">{item.usage}</code>{/each}
        </div>
      {/if}
      <div class="status" role="status" class:invalid={!!error}>
        {#if error && errorOffset !== undefined && tab === 'editor'}<button
            type="button"
            aria-label="Go to source diagnostic"
            onclick={() => sourceEditor?.focusAt(errorOffset!)}>Go to</button
          >{/if}
        {error ||
          status ||
          (tab === 'editor'
            ? 'Ctrl+Enter to apply · Ctrl+F to find and replace · Ctrl+Space for completions'
            : '')}
      </div>
    </main>
  </div>
</div>

<style>
  .studio {
    --script-editor: color-mix(in srgb, var(--panel) 92%, var(--bg));
    --script-purple: #ab91ee;
    --script-green: #79b09d;
    --script-gold: #cfa774;
    --script-blue: #84a8da;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    height: min(72vh, 730px);
  }
  .studio-toolbar,
  .filebar,
  .aside-head,
  .file-actions,
  .filename,
  nav {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .studio-toolbar {
    border-bottom: 1px solid var(--edge);
    padding: 6px 12px;
    background: var(--panel);
    min-height: 42px;
  }
  button {
    display: inline-flex;
    justify-content: center;
    align-items: center;
    gap: 6px;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: var(--muted);
    min-height: 29px;
    padding: 4px 8px;
  }
  button:hover {
    background: color-mix(in srgb, var(--user-accent, var(--purple)) 10%, transparent);
    color: var(--ui-foreground);
  }
  button:disabled {
    opacity: 0.5;
  }
  .chosen,
  .current {
    color: var(--ui-foreground);
    background: color-mix(in srgb, var(--user-accent, var(--purple)) 12%, transparent);
  }
  .runtime {
    margin-left: auto;
    color: var(--muted);
    font-size: 10px;
  }
  .library-toggle {
    display: none;
  }
  .studio-body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: 230px minmax(0, 1fr);
  }
  aside {
    overflow: auto;
    padding: 12px;
    border-right: 1px solid var(--edge);
    background: var(--panel);
  }
  .aside-head strong {
    flex: 1;
  }
  .aside-head button {
    padding-inline: 4px;
  }
  input:not([type]),
  select {
    min-height: 30px;
    padding: 4px 7px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    background: var(--bg);
  }
  .search {
    width: 100%;
    margin: 10px 0 5px;
  }
  .library-filters {
    display: flex;
    gap: 4px;
    margin-bottom: 9px;
  }
  aside h3 {
    font-size: 11px;
    font-weight: 650;
    color: var(--muted);
    margin: 15px 0 5px;
    padding-left: 7px;
  }
  .entry {
    display: flex;
    flex-direction: column;
    align-items: start;
    width: 100%;
    gap: 2px;
    padding: 6px 7px;
    text-align: left;
  }
  .entry span {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  small,
  .empty,
  .status {
    color: var(--muted);
  }
  .empty {
    padding-inline: 7px;
  }
  .studio-main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .filebar {
    justify-content: space-between;
    border-bottom: 1px solid var(--edge);
    padding: 6px 9px;
  }
  .filename {
    color: var(--ui-foreground);
    padding-inline: 4px;
    min-width: 0;
    white-space: nowrap;
  }
  .filename strong {
    text-overflow: ellipsis;
    overflow: hidden;
  }
  .filename span {
    height: 6px;
    width: 6px;
    border-radius: 50%;
    flex: none;
    background: var(--user-accent, var(--purple));
  }
  .file-actions {
    gap: 3px;
    flex: none;
  }
  .file-actions .primary {
    color: #161023;
    background: var(--user-accent, var(--purple));
    font-weight: 650;
    padding-inline: 9px;
  }
  .status {
    padding: 7px 11px;
    min-height: 30px;
    font-size: 11px;
    border-top: 1px solid var(--edge);
  }
  .inspection {
    flex: 0 0 auto;
    max-height: 42%;
    overflow: auto;
    padding: 8px 10px;
    border-top: 1px solid var(--edge);
  }
  .inspection header,
  .inspection label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .inspection input {
    width: 85px;
    padding: 4px;
  }
  .inspection p {
    color: var(--muted);
    margin: 5px 0;
  }
  .inspector-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 8px;
  }
  .inspector-grid :is(code, small) {
    display: block;
    overflow-wrap: anywhere;
  }
  .status button {
    min-height: 20px;
    margin-right: 5px;
    color: inherit;
  }
  .invalid {
    color: #e27788;
  }
  .metadata {
    padding: 8px 12px;
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 8px;
    border-bottom: 1px solid var(--edge);
  }
  .metadata label {
    display: grid;
    gap: 4px;
    min-width: 120px;
  }
  .description {
    flex: 1;
  }
  .reference,
  .chart-settings {
    flex: 1;
    overflow: auto;
    padding: 17px 20px;
  }
  .chart-heading,
  .instance-list,
  .template-list div {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .chart-heading {
    justify-content: space-between;
    margin-bottom: 7px;
  }
  .chart-heading h3 {
    margin: 0;
  }
  .template-list {
    margin-top: 15px;
    border-top: 1px solid var(--edge);
  }
  .template-list div strong {
    min-width: 120px;
  }
  .reference p {
    max-width: 65ch;
    line-height: 1.6;
  }
  .symbols {
    color: var(--muted);
    font-family: 'IBM Plex Mono', monospace;
  }
  .signature {
    display: block;
    overflow-wrap: anywhere;
    padding: 4px 0;
    color: var(--script-blue);
  }
  @media (max-width: 720px) {
    .studio {
      height: auto;
    }
    .studio-body {
      display: flex;
      position: relative;
    }
    .studio-main {
      width: 100%;
    }
    .library-toggle {
      display: inline-flex;
    }
    .studio-toolbar nav button {
      white-space: nowrap;
    }
    .studio-toolbar {
      padding-inline: 4px;
      gap: 2px;
    }
    .studio-toolbar button {
      padding-inline: 5px;
      font-size: 12px;
    }
    .runtime {
      display: none;
    }
    aside {
      display: none;
    }
    aside.expanded {
      display: block;
      position: absolute;
      left: 0;
      top: 0;
      bottom: 0;
      width: min(280px, 88%);
      z-index: 3;
      box-shadow: 8px 0 24px #0005;
    }
    .filebar {
      flex-wrap: wrap;
      padding: 4px;
    }
    .filename {
      max-width: 100%;
      min-height: 24px;
    }
    .file-actions {
      flex-wrap: wrap;
    }
    .status {
      font-size: 10px;
    }
  }
</style>
