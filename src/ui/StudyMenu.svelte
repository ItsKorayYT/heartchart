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
  import { catalogue, shortName, type Study } from '../lib/studies'
  import { read, save } from '../lib/storage'
  import { studyCategory } from '../lib/studies'
  let {
    studies,
    initialId = '',
    update,
    close,
  }: {
    initialId?: string
    studies: Study[]
    update: (s: Study[]) => void
    close: () => void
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
  const filtered = $derived(
    catalogue
      .filter(
        (d) =>
          (d.name + ' ' + d.label)
            .toLowerCase()
            .includes(query.toLowerCase()) &&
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
    if (
      nums.length !== s.params.length ||
      nums.some((v) => !Number.isInteger(v) || v <= 0) ||
      (s.name === 'MACD' && nums[0] >= nums[1])
    ) {
      error =
        'Use positive whole periods in the displayed order. MACD fast must be less than slow.'
      return
    }
    error = ''
    update(studies.map((s) => (s.id === id ? { ...s, params: nums } : s)))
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
</div>
{#if tab === 'library'}<div class="library-filter">
    <label
      ><Search size={14} /><input
        aria-label="Search indicators"
        placeholder="Search indicators"
        bind:value={query}
      /></label
    ><select aria-label="Indicator category" bind:value={category}
      >{#each ['All', 'Favorites', 'Recent', 'Trend', 'Momentum', 'Volatility', 'Volume'] as c}<option
          >{c}</option
        >{/each}</select
    >
  </div>{/if}
<div class="menu-scroll">
  {#if tab === 'library'}{#each filtered as d}<div class="library-row">
        <button class="study-item" onclick={() => add(d)}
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
      </div>{:else}<p class="empty-text">No matching indicators.</p>{/each}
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
            name = ''
          }}>Save template</button
        >
      </div>
      {#each Object.entries(templates) as [n, rows]}<div class="setting-row">
          {n}<button
            onclick={() => {
              update(rows.map((r) => ({ ...r, id: crypto.randomUUID() })))
              tab = 'active'
            }}>Apply</button
          ><button
            aria-label={'Delete template ' + n}
            onclick={() => {
              const next = { ...templates }
              delete next[n]
              templates = next
              save('studyTemplates', next)
            }}><Trash2 size={14} /></button
          >
        </div>{/each}
    </div>
  {:else}{#each studies as s (s.id)}<div class="edit-study">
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
        >{#if s.params.length}<input
            class="periods"
            aria-label={shortName(s.name) + ' parameters'}
            value={s.params.join(', ')}
            onchange={(e) => edit(s.id, e.currentTarget.value)}
          />{/if}<button
          class="icon-btn"
          aria-label={'Remove ' + shortName(s.name)}
          onclick={() => update(studies.filter((row) => row.id !== s.id))}
          ><Trash2 size={15} /></button
        >
      </div>
      {#if editing === s.id}<div class="study-options">
          {#if ['MA', 'EMA', 'BOLL', 'MACD', 'RSI'].includes(s.name)}<label
              >Source<select
                value={s.source ?? 'close'}
                onchange={(e) =>
                  patch(s.id, {
                    source: e.currentTarget.value as Study['source'],
                  })}
                >{#each ['open', 'high', 'low', 'close'] as src}<option
                    >{src}</option
                  >{/each}</select
              ></label
            >{/if}
          <label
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
          >{#if s.name !== 'VOL'}<label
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
        </div>{/if}{:else}<div class="empty-text">
        Choose an indicator from the library.
      </div>{/each}{#if error}<p class="form-error">{error}</p>{/if}{/if}
</div>
