<script lang="ts">
  import { untrack } from 'svelte'
  import {
    Palette,
    ChartCandlestick,
    Keyboard,
    Radio,
    Gauge,
    PanelsTopLeft,
    Database,
    Info,
    Download,
    Upload,
  } from '@lucide/svelte'
  import { intervals, type Market } from '../lib/market'
  import {
    keyChord,
    commandLabels,
    defaultKeys,
    type Command,
    type GlobalOptions,
    type SavedDesk,
  } from '../lib/desk'
  import { parseBackup } from '../lib/backup'
  import { exportBackup, replaceBackup, type SavedBars } from '../lib/storage'
  let {
    options,
    update,
    keys,
    updateKeys,
    markets,
    workspaces,
    openWorkspaces,
    status,
    updated,
    initial = 'Appearance',
    worker,
  }: {
    options: GlobalOptions
    update: (v: GlobalOptions) => void
    keys: Partial<Record<Command, string>>
    updateKeys: (v: Partial<Record<Command, string>>) => void
    markets: Market[]
    workspaces: SavedDesk[]
    openWorkspaces: () => void
    status: string
    updated: number
    initial?: string
    worker?: () => void
  } = $props()
  const groups = [
    ['Appearance', Palette],
    ['Chart defaults', ChartCandlestick],
    ['Keyboard shortcuts', Keyboard],
    ['Market data', Radio],
    ['Performance', Gauge],
    ['Workspaces', PanelsTopLeft],
    ['Storage & backups', Database],
    ['About', Info],
  ] as const
  let group = $state(untrack(() => initial)),
    capture = $state<Command | null>(null),
    msg = $state(''),
    confirm = $state(''),
    file = $state<HTMLInputElement>(),
    pending:
      | {
          preferences: Record<string, unknown>
          history: Record<string, SavedBars>
        }
      | undefined
  function change<K extends keyof GlobalOptions>(k: K, v: GlobalOptions[K]) {
    update({ ...options, [k]: v })
  }
  async function importFile(f?: File) {
    if (!f) return
    confirm = ''
    pending = undefined
    msg = ''
    try {
      pending = parseBackup(JSON.parse(await f.text()))
      confirm = 'Restore this backup and replace local Heartchart data?'
    } catch (e) {
      msg = String(e)
    }
    if (file) file.value = ''
  }
  async function apply() {
    try {
      await replaceBackup(pending ?? { preferences: {}, history: {} })
      location.reload()
    } catch (e) {
      msg = String(e)
      confirm = ''
    }
  }
</script>

<div class="settings-layout">
  <nav class="category-nav">
    {#each groups as [g, Icon]}<button
        class:active={group === g}
        onclick={() => {
          group = g
          capture = null
          msg = ''
          confirm = ''
        }}><Icon size={15} />{g}</button
      >{/each}
  </nav>
  <section class="settings-page">
    <h3>{group}</h3>
    {#if group === 'Appearance'}<label class="setting-row"
        >Terminal theme<select
          value={options.theme}
          onchange={(e) =>
            change('theme', e.currentTarget.value as GlobalOptions['theme'])}
          ><option value="dark">Dark</option><option value="light">Light</option
          ></select
        ></label
      >
    {:else if group === 'Chart defaults'}<label class="setting-row"
        >New chart market<select
          value={options.symbol}
          onchange={(e) => change('symbol', e.currentTarget.value)}
          >{#each [...new Set( [options.symbol, ...markets.map((m) => m.symbol)] )] as s}<option
              >{s}</option
            >{/each}</select
        ></label
      ><label class="setting-row"
        >New chart timeframe<select
          value={options.interval}
          onchange={(e) =>
            change(
              'interval',
              e.currentTarget.value as GlobalOptions['interval'],
            )}
          >{#each intervals as i}<option>{i}</option>{/each}</select
        ></label
      ><label class="setting-row"
        >New chart type<select
          value={options.mode}
          onchange={(e) =>
            change('mode', e.currentTarget.value as GlobalOptions['mode'])}
          >{#each ['candles', 'line', 'area'] as m}<option>{m}</option
            >{/each}</select
        ></label
      >
    {:else if group === 'Keyboard shortcuts'}{#each Object.entries(commandLabels) as [id, label]}{@const key =
          id as Command}
        <div class="setting-row">
          {label}<button
            class="key-bind"
            onclick={() => (capture = key)}
            onkeydown={(e) => {
              if (capture !== key) return
              e.preventDefault()
              e.stopPropagation()
              if (e.key === 'Escape') {
                capture = null
                return
              }
              if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
              const chord = keyChord(e)
              if (
                Object.entries(keys).some(
                  ([id, v]) => id !== key && v === chord,
                )
              ) {
                msg = 'Shortcut already assigned.'
                return
              }
              updateKeys({ ...keys, [key]: chord })
              capture = null
              msg = ''
            }}
            >{capture === key
              ? 'Press shortcut…'
              : keys[key] || 'Assign'}</button
          >
        </div>{/each}<button
        class="text-action"
        onclick={() => updateKeys({ ...defaultKeys })}
        >Restore shortcut defaults</button
      >
    {:else if group === 'Market data'}{#each [['Exchange', 'Hyperliquid mainnet'], ['Connection', status], ['Last market update', updated ? new Date(updated).toLocaleTimeString() : '—'], ['Available perpetuals', markets.length]] as [k, v]}<div
          class="setting-row"
        >
          {k}<b>{v}</b>
        </div>{/each}
    {:else if group === 'Performance'}<label class="setting-row"
        >Sidebar refresh<select
          value={options.batch}
          onchange={(e) => change('batch', +e.currentTarget.value)}
          ><option value="150">Fast · 150 ms</option><option value="350"
            >Balanced · 350 ms</option
          ><option value="1000">Low power · 1 s</option></select
        ></label
      >
    {:else if group === 'Workspaces'}<label class="setting-row"
        >At startup<select
          value={options.startup}
          onchange={(e) => change('startup', e.currentTarget.value)}
          ><option value="">Resume last session</option
          >{#each workspaces as w}<option value={w.id}>{w.name}</option
            >{/each}</select
        ></label
      ><button class="text-action" onclick={openWorkspaces}
        >Manage named workspaces</button
      >
    {:else if group === 'Storage & backups'}<p class="subtext">
        Backups include preferences, workspaces, drawings, watchlists and
        locally cached candles.
      </p>
      <button
        class="text-action"
        onclick={async () => {
          try {
            await exportBackup()
            msg = 'Backup exported.'
          } catch (e) {
            msg = String(e)
          }
        }}><Download size={14} />Export backup</button
      ><button class="text-action" onclick={() => file?.click()}
        ><Upload size={14} />Import backup</button
      ><input
        type="file"
        hidden
        accept=".json"
        bind:this={file}
        onchange={(e) => importFile(e.currentTarget.files?.[0])}
      /><button
        class="text-action danger"
        onclick={() => {
          pending = undefined
          confirm =
            'Reset all local Heartchart data, including saved workspaces and candle history?'
        }}>Reset local data</button
      >{#if confirm}<div class="confirm">
          <p>{confirm}</p>
          <button class="primary" onclick={apply}>Confirm and reload</button
          ><button onclick={() => (confirm = '')}>Cancel</button>
        </div>{/if}
    {:else}<div class="about">
        <img src="/mark.svg" width="42" height="42" alt="" />
        <h2>Heartchart</h2>
        <p>Independent charting for Hyperliquid perpetual markets.</p>
        <small>Version 2.0 · KLineChart 10</small><a
          href="/licenses/index.txt"
          target="_blank"
          rel="noreferrer">Open-source licenses</a
        >{#if worker}<button onclick={worker}>Install available update</button
          >{/if}
      </div>{/if}{#if msg}<p role="status" class="form-message">{msg}</p>{/if}
  </section>
</div>
