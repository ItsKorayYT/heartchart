<script lang="ts">
  import { untrack } from 'svelte'
  import {
    Plus,
    X,
    Trash2,
    Star,
    Search,
    Eye,
    EyeOff,
    Settings2,
    Bookmark,
  } from '@lucide/svelte'
  import { catalogue, shortName, studyUnavailable, type Study } from '../lib/studies'
  import { read, save } from '../lib/storage'
  import { studyCategory } from '../lib/studies'
  import { technicalStudy, validTechnicalParams } from '../lib/technical-studies'
  import { advancedParams, advancedStudies, validAdvancedParams } from '../lib/advanced-studies'
  import { sources, type AdvancedOptions, type StudySource } from '../lib/advanced-study-types'
  import { indicatorTemplateScriptsKey, instantiateTemplate, parseScriptTemplates, type ScriptInstance } from '../lib/script/library'
  import { sessionZone } from '../lib/session-studies'
  let {
    studies,
    initialId = '',
    update,
    close,
    synthetic = false,
    replay = false,
    historyFlow = false,
    analytics,
    scripts = [],
    openScripts,
    updateScripts,
  }: {
    initialId?: string
    studies: Study[]
    update: (s: Study[]) => void
    close: () => void
    synthetic?: boolean
    replay?: boolean
    historyFlow?: boolean
    analytics?: () => void
    scripts?: ScriptInstance[]
    openScripts?: () => void
    updateScripts?: (rows: ScriptInstance[]) => void
  } = $props()
  let tab = $state<'library' | 'active' | 'templates'>(
      untrack(() => initialId) ? 'active' : 'library',
    ),
    error = $state('')
  let query = $state(''),
    category = $state('All'),
    favorites = $state(read<string[]>('studyFavorites', [])),
    recent = $state(read<string[]>('studyRecent', [])),
    editing = $state(untrack(() => initialId)),
    name = $state(''),
    templates = $state(read<Record<string, Study[]>>('studyTemplates', {}))
  let scriptTemplates = $state.raw(readScriptTemplates())
  function readScriptTemplates() {
    try { return parseScriptTemplates(read(indicatorTemplateScriptsKey, {})) } catch { return {} }
  }
  const categories = ['All', 'Favorites', 'Recent', 'Trend', 'Momentum', 'Volume', 'Volatility',
    'Statistics', 'Order flow', 'Support and resistance', 'Market structure', 'Crypto analytics']
  const descriptions: Record<string, string> = {
    EMA: 'Smooths price, weighting recent candles more heavily.',
    MA: 'Averages the selected price over the last N candles.',
    BOLL: 'Price average surrounded by standard-deviation bands.',
    RSI: 'Compares smoothed upward and downward price changes.',
    MACD: 'Shows the difference between fast and slow moving averages and its signal line.',
    VOL: 'Reported base volume for each candle.',
    ATR: 'Wilder-smoothed true range, including gaps from the previous close.',
    AVWAP: 'Volume-weighted typical price from a selected historical candle.',
    SUPERTREND: 'Shows the active ATR band and switches sides after a close through it.',
    ICHIMOKU: 'Shows range midpoints, displaced spans and a lagging close within loaded history.',
    STOCHRSI: 'Normalizes RSI within its recent range and smooths the result.',
    ADX: 'Measures trend strength from Wilder-smoothed directional movement.',
    CCI: 'Measures typical price relative to average absolute deviation.',
    MFI: 'Weights positive and negative typical-price movement by traded volume.',
    OBV: 'Adds or subtracts traded volume based on close direction.',
    DONCHIAN: 'Plots rolling high, low and midpoint.',
    KELTNER: 'Plots an EMA surrounded by ATR bands.',
    HMA: 'Smooths weighted moving averages using the Hull formula.',
    WMA: 'Averages price with linearly increasing recency weights.',
    DEMA: 'Combines an EMA with a second EMA to reduce lag.',
    TEMA: 'Combines three nested EMAs to reduce lag.',
    SAR: 'Tracks trend extremes with a configurable acceleration factor.',
    WR: 'Shows the close’s position in the high–low range on a −100 to 0 scale.',
    ROC: 'Reports percentage price change over the lookback.',
    CMF: 'Volume-weighted close location within each candle’s range.',
  }
  function description(name: string) {
    return advancedStudies[name]?.description ?? descriptions[name]
  }
  function unavailable(name: string) {
    return studyUnavailable(name, synthetic, replay, historyFlow)
  }
  function matches(value: string) {
    const text = value.toLowerCase().replace(/[–—-]/g, ' ')
    return query.trim().toLowerCase().replace(/[–—-]/g, ' ').split(/\s+/).every((word) => text.includes(word))
  }
  const analyticsRows = ['Funding rate history', 'Open interest history']
  const visibleAnalytics = $derived(['All', 'Crypto analytics'].includes(category)
    ? analyticsRows.filter((label) => matches(label + ' perpetual funding oi')) : [])
  const filtered = $derived(
    catalogue
      .filter(
        (d) =>
          matches([d.name, shortName(d.name), d.label, advancedStudies[d.name]?.keywords, description(d.name)].join(' ')) &&
          (category === 'All' ||
            category === studyCategory(d.name) ||
            (category === 'Favorites' && favorites.includes(d.name)) ||
            (category === 'Recent' && recent.includes(d.name))),
      )
      .sort((a, b) =>
        category === 'Recent'
          ? recent.indexOf(a.name) - recent.indexOf(b.name)
          : 0,
      ),
  )
  function patch(id: string, p: Partial<Study>) {
    update(studies.map((s) => (s.id === id ? { ...s, ...p } : s)))
  }
  function add(d: (typeof catalogue)[number]) {
    if (unavailable(d.name)) return
    recent = [d.name, ...recent.filter((n) => n !== d.name)].slice(0, 12)
    save('studyRecent', recent)
    update([
      ...studies,
      {
        id: crypto.randomUUID(),
        name: d.name,
        color: d.color,
        params: [...d.params],
      },
    ])
  }
  function edit(id: string, value: string) {
    const nums = value
        .trim()
        .split(/[,\s]+/)
        .map(Number),
      s = studies.find((s) => s.id === id)!
    const valid = advancedStudies[s.name] ? validAdvancedParams(s.name, nums) : technicalStudy.has(s.name) ? validTechnicalParams(s.name, nums) : !(
      nums.length !== s.params.length ||
      nums.some((v, index) => !Number.isFinite(v) || v <= 0 || (!Number.isInteger(v) && !(s.name === 'BOLL' && index === 1))) ||
      (s.name === 'MACD' && nums[0] >= nums[1])
    )
    if (!valid) {
      error = 'Check the number, order and allowed range of the parameters.'
      return
    }
    error = ''
    update(studies.map((s) => (s.id === id ? { ...s, params: nums } : s)))
  }
  function option(study: Study, values: Partial<AdvancedOptions>) {
    patch(study.id, { advanced: { ...study.advanced, ...values } })
  }
  function defaults(id: string) {
    const current = studies.find((study) => study.id === id)
    const def = catalogue.find((study) => study.name === current?.name)
    if (def) update(studies.map((study) => study.id === id ?
      { id, name: def.name, color: def.color, params: [...def.params] } : study))
    error = ''
  }
  function thresholds(study: Study, raw: string) {
    const levels = raw.trim() ? raw.trim().split(/[,\s]+/).map(Number) : []
    if (levels.some((level) => !Number.isFinite(level))) {
      error = 'Enter numeric threshold levels.'
      return
    }
    error = ''
    patch(study.id, { thresholds: levels })
  }
  const timeText = (minutes = 0) => [Math.floor(minutes / 60), minutes % 60].map((v) => String(v).padStart(2, '0')).join(':')
  function localDate(time: number) {
    if (!time || !Number.isFinite(time) || Math.abs(time) > 8.64e15) return ''
    const date = new Date(time)
    return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  }
</script>

<div class="dialog-head">
  <h2>Indicators</h2>
  <button class="icon-btn" aria-label="Close" onclick={close}
    ><X size={18} /></button
  >
</div>
<div class="filter-tabs">
  <button class:active={tab === 'library'} onclick={() => (tab = 'library')}
    >Library</button
  ><button class:active={tab === 'active'} onclick={() => (tab = 'active')}
    >On chart <small>{studies.length}</small></button
  >
  <button class:active={tab === 'templates'} onclick={() => (tab = 'templates')}
    ><Bookmark size={13} />Templates</button
  >
  {#if openScripts}<button type="button" onclick={openScripts}>Heartchart Script {#if scripts.length}<small>{scripts.length}</small>{/if}</button>{/if}
</div>
{#if tab === 'library'}<div class="library-filter">
    <label
      ><Search size={14} /><input
        aria-label="Search indicators"
        placeholder="Search indicators"
        bind:value={query}
      /></label
    ><select aria-label="Indicator category" bind:value={category}
      >{#each categories as c}<option
          >{c}</option
        >{/each}</select
    >
  </div>{/if}
<div class="menu-scroll">
  {#if tab === 'library'}{#each filtered as d (d.name)}<div class="discovery-entry"><div class="library-row">
        <button class="study-item" aria-describedby={'study-info-' + d.name} disabled={!!unavailable(d.name)} onclick={() => add(d)}
          ><span class="study-code">{shortName(d.name)}</span><span
            >{d.label}</span
          ><Plus size={15} /></button
        ><button
          class="icon-btn"
          class:starred={favorites.includes(d.name)}
          aria-label={'Favorite ' + d.name}
          onclick={() => {
            favorites = favorites.includes(d.name)
              ? favorites.filter((n) => n !== d.name)
              : [...favorites, d.name]
            save('studyFavorites', favorites)
          }}><Star size={14} /></button
        >
      </div><small id={'study-info-' + d.name}>{description(d.name)} {unavailable(d.name) ?? ''}</small></div>{/each}
      {#each visibleAnalytics as label}
        <div class="discovery-entry">
          <button class="study-item analytics-link" disabled={!analytics} onclick={() => analytics?.()}>{label}</button>
          <small>{label.startsWith('Funding') ? 'Shows settled perpetual funding in a separately scaled pane.' :
            'Shows venue-published open-interest samples in base units where available.'}
            {analytics ? '' : 'Available for live perpetual markets.'}</small>
        </div>
      {/each}
      {#if !filtered.length && !visibleAnalytics.length}<p class="empty-text">No matching indicators.</p>{/if}
  {:else if tab === 'templates'}<div class="settings-body">
      <div class="inline-form">
        <input
          aria-label="Indicator template name"
          placeholder="Template name"
          bind:value={name}
        /><button
          disabled={!name.trim()}
          onclick={() => {
            templates = {
              ...templates,
              [name.trim()]: JSON.parse(JSON.stringify(studies)),
            }
            save('studyTemplates', templates)
            scriptTemplates = { ...scriptTemplates, [name.trim()]: $state.snapshot(scripts) }
            save(indicatorTemplateScriptsKey, scriptTemplates)
            name = ''
          }}>Save template</button
        >
      </div>
      {#each Object.entries(templates) as [n, rows]}<div class="setting-row">
          {n}<button
            onclick={() => {
              update(rows.map((r) => ({ ...r, id: crypto.randomUUID() })))
              if (Object.hasOwn(scriptTemplates, n)) updateScripts?.(instantiateTemplate(scriptTemplates[n]))
              tab = 'active'
            }}>Apply</button
          ><button
            aria-label={'Delete template ' + n}
            onclick={() => {
              const next = { ...templates }
              delete next[n]
              templates = next
              save('studyTemplates', next)
              const nextScripts = { ...scriptTemplates }
              delete nextScripts[n]
              scriptTemplates = nextScripts
              save(indicatorTemplateScriptsKey, nextScripts)
            }}><Trash2 size={14} /></button
          >
        </div>{/each}
    </div>
  {:else}{#each studies as s (s.id)}{@const advanced = advancedStudies[s.name]}<div class="edit-study">
        <label class="swatch"
          ><input
            aria-label={shortName(s.name) + ' color'}
            type="color"
            value={s.color}
            onchange={(e) =>
              update(
                studies.map((row) =>
                  row.id === s.id
                    ? { ...row, color: e.currentTarget.value }
                    : row,
                ),
              )}
          /></label
        ><b>{shortName(s.name)}</b><button
          class="icon-btn"
          aria-label={'Configure ' + s.name}
          onclick={() => (editing = editing === s.id ? '' : s.id)}
          ><Settings2 size={14} /></button
        ><button
          class="icon-btn"
          aria-label={'Toggle ' + s.name + ' visibility'}
          onclick={() => patch(s.id, { visible: s.visible === false })}
          >{#if s.visible === false}<EyeOff size={14} />{:else}<Eye
              size={14}
            />{/if}</button
        >{#if (s.params.length || advanced?.fields.length) && s.name !== 'AVWAP'}<input
            class="periods"
            aria-label={shortName(s.name) + ' parameters'}
            title={advanced?.fields.map((f) => f.name).join(', ') ?? technicalStudy.get(s.name)?.parameterNames.join(', ')}
            value={(advanced ? advancedParams(s.name, s.params) : s.params).join(', ')}
            onchange={(e) => edit(s.id, e.currentTarget.value)}
          />{/if}<button
          class="icon-btn"
          aria-label={'Remove ' + shortName(s.name)}
          onclick={() => update(studies.filter((row) => row.id !== s.id))}
          ><Trash2 size={15} /></button
        >
      </div>
      {#if unavailable(s.name)}<small class="study-unavailable">{unavailable(s.name)}</small>{/if}
      {#if editing === s.id}<div class="study-options">
          {#if s.name === 'AVWAP'}<label>Anchor date and time (local)
            <input type="datetime-local" value={localDate(s.params[0])} onchange={(event) => {
              const time = event.currentTarget.value ? new Date(event.currentTarget.value).getTime() : 0
              if (validTechnicalParams(s.name, [time])) patch(s.id, { params: [time] })
            }} />
          </label>{:else if advanced?.fields.length}
            <small>{advanced.fields.map((field) => field.name).join(' · ')}</small>
          {:else if technicalStudy.get(s.name)?.parameterNames.length}
            <small>{technicalStudy.get(s.name)?.parameterNames.join(' · ')}</small>
          {/if}
          {#if advanced?.source || ['MA', 'EMA', 'BOLL', 'MACD', 'RSI'].includes(s.name)}<label
              >Source<select
                value={s.advanced?.source ?? s.source ?? (s.name === 'VWAP' ? 'hlc3' : s.name === 'FISHER' ? 'hl2' : 'close')}
                onchange={(e) =>
                  patch(s.id, {
                    source: e.currentTarget.value as StudySource,
                    advanced: { ...s.advanced, source: e.currentTarget.value as StudySource },
                  })}
                >{#each sources as src}<option
                    >{src}</option
                  >{/each}</select
              ></label
            >{/if}
          {#if !(advanced?.pattern && !advanced.figures.length)}<label
            >Placement<select
              value={s.pane ??
                (catalogue.find((d) => d.name === s.name)?.overlay
                  ? 'price'
                  : 'separate')}
              onchange={(e) =>
                patch(s.id, { pane: e.currentTarget.value as Study['pane'] })}
              ><option value="price">Price pane</option><option value="separate"
                >Separate pane</option
              ></select
            ></label
          >{/if}{#if s.name !== 'VOL'}<label
              >Stroke<select
                value={s.stroke ?? 'solid'}
                onchange={(e) =>
                  patch(s.id, {
                    stroke: e.currentTarget.value as Study['stroke'],
                  })}><option>solid</option><option>dashed</option></select
              ></label
            ><label
              >Width<select
                value={s.width ?? 1}
                onchange={(e) => patch(s.id, { width: +e.currentTarget.value })}
                >{#each [1, 2, 3, 4] as w}<option value={w}>{w}px</option
                  >{/each}</select
              ></label
            >{/if}
          <label><input type="checkbox" checked={s.labels !== false} onchange={(event) => patch(s.id, { labels: event.currentTarget.checked })} /> Labels</label>
          {#if advanced}
            {#if advanced.average}<label>Average type<select value={s.advanced?.average ?? 'ema'}
              onchange={(event) => option(s, { average: event.currentTarget.value as AdvancedOptions['average'] })}>
              {#each ['ema', 'sma', 'wma', 'rma'] as kind}<option value={kind}>{kind.toUpperCase()}</option>{/each}
            </select></label>{/if}
            {#if advanced.session}
              <label>Session timezone<input value={s.advanced?.zone ?? 'UTC'} aria-label="Session timezone" spellcheck="false"
                onchange={(event) => {
                  const zone = sessionZone(event.currentTarget.value.trim())
                  if (zone) { option(s, { zone }); error = '' }
                  else error = 'Enter an IANA timezone such as UTC or America/New_York.'
                }} /></label>
              <label>Session start<input type="time" value={timeText(s.advanced?.sessionStart)} onchange={(event) => {
                const [hours, minutes] = event.currentTarget.value.split(':').map(Number)
                if (Number.isFinite(hours + minutes)) option(s, { sessionStart: hours * 60 + minutes })
              }} /></label>
            {/if}
            {#if advanced.period}<label>Pivot period<select value={s.advanced?.pivotPeriod ?? 'day'}
              onchange={(event) => option(s, { pivotPeriod: event.currentTarget.value as AdvancedOptions['pivotPeriod'] })}>
              <option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option>
            </select></label>{/if}
            {#if advanced.mitigation}<label>Mitigation<select value={s.advanced?.mitigation ?? 'fill'}
              onchange={(event) => option(s, { mitigation: event.currentTarget.value as AdvancedOptions['mitigation'] })}>
              <option value="fill">Full wick fill</option><option value="touch">First wick touch</option><option value="close">Close into gap</option>
            </select></label>{/if}
            {#if advanced.pattern}<label>Historical bars shown (0 = all)<input type="number" min="0" step="1" value={s.advanced?.history ?? 0}
              onchange={(event) => {
                const count = event.currentTarget.valueAsNumber
                if (Number.isSafeInteger(count) && count >= 0) option(s, { history: count })
              }} /></label>{/if}
            {#if advanced.fill?.length}
              <label>Fill color<input type="color" value={s.fillColor ?? s.color} onchange={(event) => patch(s.id, { fillColor: event.currentTarget.value })} /></label>
              <label>Fill opacity %<input type="number" min="0" max="100" value={s.fillOpacity ?? 14} onchange={(event) => {
                const value = event.currentTarget.valueAsNumber
                if (Number.isFinite(value)) patch(s.id, { fillOpacity: Math.max(0, Math.min(100, value)) })
              }} /></label>
            {/if}
            <label>Threshold levels<input value={s.thresholds?.join(', ') ?? ''} onchange={(event) => thresholds(s, event.currentTarget.value)} /></label>
            {#each advanced.figures.filter((figure) => !figure.type || figure.type === 'line') as figure, i}
              {#if i > 0}<label>{figure.label} color<input type="color" value={s.colors?.[i] || ['#8daacc', '#b77d9d', '#82b4a2', '#d9b37e', '#aca1d3'][(i - 1) % 5]}
                onchange={(event) => {
                  const colors = Array.from({ length: advanced.figures.length }, (_, index) => s.colors?.[index] ?? '')
                  colors[i] = event.currentTarget.value
                  patch(s.id, { colors })
                }} /></label>{/if}
            {/each}
          {/if}
          <button type="button" onclick={() => defaults(s.id)}>Restore defaults</button>
        </div>{/if}{:else}<div class="empty-text">
        Choose an indicator from the library.
      </div>{/each}{#if error}<p class="form-error">{error}</p>{/if}{/if}
</div>

<style>
  .discovery-entry { padding-bottom: 5px; border-bottom: 1px solid var(--edge); }
  .discovery-entry small, .study-unavailable { display: block; padding: 0 12px 5px; color: var(--muted); line-height: 1.35; }
  .library-row { border-bottom: 0; }
  .analytics-link { width: 100%; text-align: left; padding: 9px 12px 4px; }
  .study-options input:not([type='checkbox']) { min-width: 0; max-width: 170px; }
  .study-options > button { padding: 5px; border: 1px solid var(--edge); border-radius: 4px; }
</style>
