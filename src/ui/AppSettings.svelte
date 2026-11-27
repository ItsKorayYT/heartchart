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
    Network,
    RefreshCw,
    ExternalLink,
  } from '@lucide/svelte'
  import { intervals, durationMs, type Interval } from '../lib/market'
  import { timeframeSource } from '../lib/timeframes'
  import {
    keyChord,
    commandLabels,
    pinnable,
    defaultKeys,
    type Command,
    type GlobalOptions,
    type SavedDesk,
  } from '../lib/desk'
  import type {
    Capabilities,
    ExchangeId,
    FeedState,
    Instrument,
  } from '../lib/exchanges/types'
  import { exchangeIds } from '../lib/exchanges/types'
  import { providerGroups, providers } from '../lib/exchanges'
  import { exchangeMeta } from '../lib/exchanges/identity'
  import type { DiscoveryState } from '../lib/exchanges/hub'
  import type { ExchangeHub } from '../lib/exchanges/hub'
  import {
    applyStoredCredentials,
    readCredentials,
    saveCredentials,
  } from '../lib/provider-settings'
  import type { ProviderCredentials } from '../lib/exchanges/types'
  import { assetClassLabel } from '../lib/exchanges/identity'
  import { parseBackup } from '../lib/backup'
  import { exportBackup, replaceBackup, type SavedBars } from '../lib/storage'
  import { nativeApp, nativeDesktop, isNativeHttpAvailable, showNativeAbout } from '../lib/platform'
  import packageInfo from '../../package.json' with { type: 'json' }
  import NativeUpdates from './NativeUpdates.svelte'
  let {
    options,
    update,
    keys,
    updateKeys,
    markets,
    customTimeframes,
    workspaces,
    openWorkspaces,
    status,
    updated,
    initial = 'Appearance',
    worker,
    states,
    discovery,
    onExchange,
    onDefaultExchange,
    onReconnect,
    onReconnectAll,
    hub,
    updateBlocked = false,
    updating = false,
    updateBusy = () => {},
  }: {
    options: GlobalOptions
    update: (v: GlobalOptions) => void
    keys: Partial<Record<Command, string>>
    updateKeys: (v: Partial<Record<Command, string>>) => void
    markets: Instrument[]
    customTimeframes: Interval[]
    workspaces: SavedDesk[]
    openWorkspaces: () => void
    status: string
    updated: number
    initial?: string
    worker?: () => void
    states: Record<ExchangeId, FeedState>
    discovery: Record<ExchangeId, DiscoveryState>
    onExchange: (id: ExchangeId, enabled: boolean) => void
    onDefaultExchange: (id: ExchangeId) => void
    onReconnect: (id: ExchangeId) => void
    onReconnectAll: () => void
    hub?: ExchangeHub
    updateBlocked?: boolean
    updating?: boolean
    updateBusy?: (busy: boolean) => void
  } = $props()
  const groups = [
    ['Appearance', Palette],
    ['Chart defaults', ChartCandlestick],
    ['Keyboard shortcuts', Keyboard],
    ['Exchanges', Network],    ['Data quality', Radio],
    ['Performance', Gauge],
    ['Workspaces', PanelsTopLeft],
    ['Storage & backups', Database],
    ['About', Info],
  ] as const
  let group = $state(untrack(() => initial === 'Updates' ? 'About' : initial)),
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
  function pickMarket(key: string) {
    const instrument = markets.find((market) => market.key === key)
    if (instrument && !timeframeSource(instrument, options.interval)) {
      const target = durationMs(options.interval)
      const nearest = instrument.timeframes.reduce(
        (best, candidate) =>
          Math.abs(durationMs(candidate) - target) <
          Math.abs(durationMs(best) - target)
            ? candidate
            : best,
        instrument.timeframes[0] ?? options.interval,
      )
      update({ ...options, market: key, interval: nearest })
      return
    }
    change('market', key)
  }
  const stateLabel = (state: FeedState) =>
    state === 'Connected' ? 'Live' : state === 'Idle' ? 'Idle' : state
  const enabledExchanges = $derived(
    exchangeIds.filter((id) => options.enabled[id] !== false),
  )
  const marketGroups = $derived.by(() => {
    const groups = new Map<ExchangeId, Instrument[]>()
    for (const id of exchangeIds)
      groups.set(
        id,
        markets
          .filter((market) => market.exchange === id)
          .sort((a, b) => a.display.localeCompare(b.display)),
      )
    return groups
  })
  const totalMarkets = $derived(markets.length)
  let credentials = $state<Record<string, ProviderCredentials>>(
    untrack(() => readCredentials()),
  )
  let providerMessage = $state('')
  const hip3Namespaces = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const market of markets) {
      if (market.exchange !== 'hyperliquid' || market.type !== 'perp') continue
      const colon = market.symbol.indexOf(':')
      if (colon <= 0) continue
      const dex = market.symbol.slice(0, colon)
      counts.set(dex, (counts.get(dex) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  })
  const latencyCounts = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const market of markets) {
      const latency =
        market.latency ??
        providers[market.exchange]?.capabilities.latency ??
        'unknown'
      const label =
        latency === 'realtime'
          ? 'Real time'
          : latency === 'delayed'
            ? 'Delayed'
            : latency === 'eod'
              ? 'End of day'
              : latency === 'historical'
                ? 'Historical'
                : 'Unknown'
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
    return [...counts.entries()]
  })
  function saveProviderCredentials(id: ExchangeId) {
    saveCredentials(credentials)
    if (hub) applyStoredCredentials(hub)
    providerMessage = exchangeMeta[id].label + ' credentials saved in this browser.'
    onReconnect(id)
  }
  function clearProviderCredentials(id: ExchangeId) {
    const next = { ...credentials }
    delete next[id]
    credentials = next
    saveCredentials(next)
    if (hub) applyStoredCredentials(hub)
    providerMessage = exchangeMeta[id].label + ' credentials removed.'
    onReconnect(id)
  }
  async function testProvider(id: ExchangeId) {
    if (!hub) {
      providerMessage =
        'Open settings from the running terminal to test a provider.'
      return
    }
    saveProviderCredentials(id)
    providerMessage = 'Testing ' + exchangeMeta[id].label + '…'
    await hub.discover(id, true)
    const state = hub.discoveryState(id)
    providerMessage = state.error
      ? exchangeMeta[id].label + ': ' + state.error
      : exchangeMeta[id].label +
        ': discovered ' +
        hub.instrumentsFor(id).length +
        ' instruments.'
  }
  const capabilitiesText = (capabilities: Capabilities) =>
    [
      capabilities.funding ? 'funding' : '',
      capabilities.openInterest ? 'open interest' : '',
      capabilities.book ? 'order book' : '',
      capabilities.trades ? 'REST trades' : 'live trades',
    ]
      .filter(Boolean)
      .join(' · ')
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
        disabled={updating}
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
      <label class="setting-row"
        >Accent color<input
          type="color"
          value={options.accent}
          oninput={(e) => change('accent', e.currentTarget.value)}
        /></label
      ><label class="setting-row"
        >Interface density<select
          value={options.density}
          onchange={(e) =>
            change(
              'density',
              e.currentTarget.value as GlobalOptions['density'],
            )}
          ><option value="comfortable">Comfortable</option><option
            value="compact">Compact</option
          ></select
        ></label
      ><label class="setting-row"
        >Interface font size<select
          value={options.uiSize}
          onchange={(e) => change('uiSize', +e.currentTarget.value)}
          >{#each [11, 12, 14] as n}<option value={n}>{n}px</option
            >{/each}</select
        ></label
      >
      <h3>Pinned toolbar actions</h3>
      {#each pinnable as k}<label class="setting-row"
          >{commandLabels[k]}<input
            type="checkbox"
            checked={options.pins.includes(k)}
            disabled={!options.pins.includes(k) && options.pins.length >= 3}
            onchange={() =>
              change(
                'pins',
                options.pins.includes(k)
                  ? options.pins.filter((v) => v !== k)
                  : [...options.pins, k],
              )}
          /></label
        >{/each}
    {:else if group === 'Chart defaults'}<label class="setting-row"
        >Default exchange<select
          value={options.defaultExchange}
          onchange={(e) =>
            onDefaultExchange(e.currentTarget.value as ExchangeId)}
          >{#each enabledExchanges as id}<option value={id}
              >{exchangeMeta[id].label}</option
            >{/each}</select
        ></label
      ><label class="setting-row"
        >New chart market<select
          value={options.market}
          onchange={(e) => pickMarket(e.currentTarget.value)}
          >{#each exchangeIds as id}{#if marketGroups.get(id)?.length}<optgroup
                label={exchangeMeta[id].label}
                >{#each marketGroups.get(id) as market}<option
                    value={market.key}
                    >{market.display} · {market.type === 'perp'
                      ? 'PERP'
                      : 'SPOT'}</option
                  >{/each}</optgroup
              >{/if}{/each}</select
        ></label
      ><label class="setting-row"
        >New chart timeframe<select
          value={options.interval}
          onchange={(e) =>
            change(
              'interval',
              e.currentTarget.value as GlobalOptions['interval'],
            )}
          >{#each [...new Set<Interval>([...(markets.find((m) => m.key === options.market)?.timeframes ?? intervals), ...customTimeframes, options.interval])] as i}<option>{i}</option>{/each}</select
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
    {:else if group === 'Exchanges'}<p class="subtext">
        Market data providers: enable public feeds and configure optional
        browser credentials. Crypto exchanges use keyless public APIs;
        traditional-market aggregators need a free API key and stay disabled
        until you configure them.
      </p>
      <label class="setting-row"
        >Default exchange<select
          value={options.defaultExchange}
          onchange={(e) =>
            onDefaultExchange(e.currentTarget.value as ExchangeId)}
          >{#each enabledExchanges as id}<option value={id}
              >{exchangeMeta[id].label}</option
            >{/each}</select
        ></label
      >
      {#each providerGroups as groupInfo (groupInfo.id)}
        <h4 class="provider-group-title">{groupInfo.label}</h4>
        <p class="subtext">{groupInfo.description}</p>
        <div class="exchange-list">
          {#each groupInfo.providers as id}{@const provider = providers[id]}{@const info =
              discovery[id]}{@const enabled = options.enabled[id] !== false}
          <article class="exchange-card" class:off={!enabled}>
            <header>
              <span class="exchange-name"
                ><i style:background={exchangeMeta[id].color}></i>{exchangeMeta[
                  id
                ].label}</span
              >
              <span
                class="exchange-state"
                class:live={states[id] === 'Connected'}
                >{stateLabel(states[id])}</span
              >
              <label class="exchange-toggle"
                ><input
                  type="checkbox"
                  role="switch"
                  aria-label={exchangeMeta[id].label + ' enabled'}
                  checked={enabled}
                  onchange={(e) => onExchange(id, e.currentTarget.checked)}
                />{enabled ? 'Enabled' : 'Disabled'}</label
              >
            </header>
            <p class="exchange-meta">
              {discovery[id]?.loading
                ? 'Discovering markets…'
                : markets.filter((market) => market.exchange === id).length +
                  ' markets · ' +
                  provider.capabilities.pageSize +
                  ' candles/request' +
                  (info?.stale
                    ? ' · cached (stale)'
                    : info?.updatedAt
                      ? ' · updated ' + new Date(info.updatedAt).toLocaleTimeString()
                      : '')}
            </p>
            <p class="exchange-caps">
              {capabilitiesText(provider.capabilities)}
            </p>
            <p class="exchange-meta">
              <span
                class="latency-tag"
                class:delayed={provider.capabilities.latency === 'delayed' ||
                  provider.capabilities.latency === 'eod'}
                >{provider.capabilities.latency === 'realtime'
                  ? 'REAL TIME'
                  : (provider.capabilities.latency ?? 'unknown').toUpperCase()}</span
              >
              {(provider.capabilities.assetClasses ?? ['crypto'])
                .map(assetClassLabel)
                .join(', ')}
              {#if provider.capabilities.exchangeCoverage?.length}
                · {provider.capabilities.exchangeCoverage.length} venues
              {/if}
              {#if provider.capabilities.credentials === 'required-key'}
                · API key required
              {:else if provider.capabilities.credentials === 'optional-key'}
                · optional API key
              {:else if provider.capabilities.browserAccess === 'restricted'}
                · {isNativeHttpAvailable()
                  ? 'native scoped HTTPS'
                  : 'browser CORS restricted'}
              {/if}
            </p>
            {#if info?.error}<p class="exchange-error">{info.error}</p>{/if}
            {#if info?.detail || provider.capabilities.notes || info?.failures}
              <details class="provider-diagnostics">
                <summary>Technical diagnostics</summary>
                <dl class="diag-grid">
                  <dt>Transport</dt>
                  <dd>
                    {provider.capabilities.browserAccess === 'restricted'
                      ? isNativeHttpAvailable()
                        ? 'Scoped native HTTPS + WebSocket'
                        : 'Browser CORS blocked (REST requires native app)'
                      : 'Direct browser HTTPS + WebSocket'}
                  </dd>
                  <dt>Status</dt>
                  <dd>
                    {info?.loading
                      ? 'Discovering'
                      : info?.errorKind
                        ? info.errorKind
                        : info?.stale
                          ? 'Cached (stale)'
                          : info?.loaded
                            ? 'Connected'
                            : enabled
                              ? 'Idle'
                              : 'Disabled'}
                    {#if info?.failures} ({info.failures} consecutive failure{info.failures === 1 ? '' : 's'}){/if}
                  </dd>
                  {#if info?.cachedAt}
                    <dt>Last live catalog</dt>
                    <dd>{new Date(info.cachedAt).toLocaleString()}</dd>
                  {/if}
                  {#if info?.nextRetryAt && info.nextRetryAt > Date.now()}
                    <dt>Cooldown until</dt>
                    <dd>{new Date(info.nextRetryAt).toLocaleTimeString()}</dd>
                  {/if}
                  {#if info?.detail}
                    <dt>Last error detail</dt>
                    <dd class="diag-mono">{info.detail}</dd>
                  {/if}
                  {#if provider.capabilities.notes}
                    <dt>Adapter notes</dt>
                    <dd>{provider.capabilities.notes}</dd>
                  {/if}
                </dl>
              </details>
            {/if}
            {#if (provider.capabilities.credentialFields ?? []).length}
              <div class="credential-form">
                {#each provider.capabilities.credentialFields ?? [] as field (field.key)}
                  <label
                    >{field.label}
                    <input
                      type={field.secret ? 'password' : 'text'}
                      placeholder={field.placeholder ?? ''}
                      autocomplete="off"
                      spellcheck="false"
                      value={credentials[id]?.[field.key] ?? ''}
                      oninput={(e) => {
                        credentials = {
                          ...credentials,
                          [id]: {
                            ...(credentials[id] ?? {}),
                            [field.key]: e.currentTarget.value,
                          },
                        }
                      }}
                    />
                    {#if field.help}<small>{field.help}</small>{/if}
                    {#if field.docs}<a
                        class="text-action"
                        href={field.docs}
                        target="_blank"
                        rel="noreferrer">Get a key</a
                      >{/if}
                  </label>
                {/each}
                <div class="credential-actions">
                  <button
                    class="text-action"
                    onclick={() => saveProviderCredentials(id)}
                    >Save key</button
                  ><button
                    class="text-action"
                    disabled={!credentials[id]}
                    onclick={() => clearProviderCredentials(id)}
                    >Remove key</button
                  ><button
                    class="text-action"
                    onclick={() => void testProvider(id)}
                    >Test connection</button
                  >
                </div>
                <p class="subtext small-note">
                  Keys are stored in this browser's localStorage. That is not
                  secure secret storage: use free-tier keys you can revoke, and
                  never enter confidential server credentials.
                </p>
              </div>
            {/if}
            <div class="exchange-actions">
              <button
                class="text-action"
                disabled={!enabled || states[id] === 'Connecting'}
                onclick={() => onReconnect(id)}
                ><RefreshCw size={13} />Reconnect</button
              ><a
                class="text-action"
                href={provider.docs}
                target="_blank"
                rel="noreferrer">API docs <ExternalLink size={12} /></a
              >
              {#if (provider.capabilities.credentials ?? 'none') !== 'none'}
                <button
                  class="text-action"
                  onclick={() => void testProvider(id)}
                  >Test key</button
                >
              {/if}
            </div>
          </article>
          {/each}
        </div>
      {/each}
      {#if hip3Namespaces.length}
        <h4 class="provider-group-title">Hyperliquid HIP-3 namespaces</h4>
        <p class="subtext">
          Builder-deployed perpetual DEXs discovered dynamically. HIP-3 markets
          are derivatives linked to the named underlying; they are not the
          listed share, futures contract or spot commodity.
        </p>
        <ul class="hip3-list">
          {#each hip3Namespaces as [dex, count] (dex)}<li>
              <b>{dex}</b><span>{count} markets</span>
            </li>{/each}
        </ul>
      {/if}
      <button class="text-action" onclick={onReconnectAll}
        ><RefreshCw size={13} />Reconnect all providers</button
      >
    {:else if group === 'Data quality'}<p class="subtext">
        Public market data only. No wallet or trading connection. Data is
        labelled by freshness and provider attribution everywhere it is shown.
      </p>
      {#each exchangeIds as id}{#if options.enabled[id] !== false}<div
            class="setting-row"
          >
            {exchangeMeta[id].label}<b>{stateLabel(states[id])}</b>
          </div>{/if}{/each}
      <div class="setting-row">
        Overall<b>{status}</b>
      </div>
      <div class="setting-row">
        Last market update<b
          >{updated ? new Date(updated).toLocaleTimeString() : '—'}</b
        >
      </div>
      <div class="setting-row">
        Available markets<b>{totalMarkets}</b>
      </div>
      <div class="latency-legend">
        {#each latencyCounts as [label, count] (label)}<div>
            <b>{count}</b><span>{label}</span>
          </div>{/each}
      </div>
      <table class="quality-table">
        <thead>
          <tr><th>Provider</th><th>State</th><th>Markets</th><th>Latency</th></tr>
        </thead>
        <tbody>
          {#each exchangeIds as id}{#if options.enabled[id] !== false}<tr>
                <td>{exchangeMeta[id].label}</td>
                <td>{stateLabel(states[id])}</td>
                <td
                  >{markets.filter((market) => market.exchange === id).length}</td
                >
                <td
                  >{(
                    providers[id].capabilities.latency ?? 'unknown'
                  ).toUpperCase()}</td
                >
              </tr>{/if}{/each}
        </tbody>
      </table>
      <p class="subtext">
        Session-aware calendars are bundled for US, German, UK and Japanese
        venues. Where a holiday table is not bundled the interface marks the day
        with an asterisk instead of assuming the exchange is open.
      </p>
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
            msg = await exportBackup() ? 'Backup exported.' : ''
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
        <p>Multi-exchange charting for spot and perpetual markets.</p>
        <small>Version {packageInfo.version} · KLineChart 10</small>
        {#if nativeApp}
          <button onclick={showNativeAbout}>About Heartchart</button>
          <details>
            <summary>Open-source licenses</summary>
            {#await fetch('/licenses/index.txt').then((response) => response.text()) then notices}
              <pre>{notices}</pre>
            {:catch}
              <p>License index is unavailable.</p>
            {/await}
          </details>
          {#if nativeDesktop}
            <NativeUpdates blocked={updateBlocked} onBusy={updateBusy} checkOnOpen={initial === 'Updates'} />
          {/if}
        {:else}<a href="/downloads/" target="_blank" rel="noreferrer">Download Heartchart</a><a
          href="/licenses/index.txt"
          target="_blank"
          rel="noreferrer">Open-source licenses</a
        >{/if}{#if worker}<button onclick={worker}>Install available update</button
          >{/if}
      </div>{/if}{#if msg}<p role="status" class="form-message">{msg}</p>{/if}{#if providerMessage}<p
        role="status"
        class="form-message">{providerMessage}</p
      >{/if}
  </section>
</div>

<style>
  .exchange-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 12px 0;
  }
  .exchange-card {
    border: 1px solid var(--line, #2b2833);
    border-radius: 10px;
    padding: 10px 12px;
    background: color-mix(in srgb, currentColor 3%, transparent);
  }
  .exchange-card.off {
    opacity: 0.62;
  }
  .exchange-card header {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .exchange-name {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-weight: 600;
  }
  .exchange-name i {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }
  .exchange-state {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0.65;
    border: 1px solid currentColor;
    border-radius: 999px;
    padding: 1px 7px;
  }
  .exchange-state.live {
    color: #4ec9a5;
    opacity: 1;
  }
  .exchange-toggle {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    opacity: 0.85;
  }
  .exchange-meta,
  .exchange-caps {
    margin: 6px 0 0;
    font-size: 12px;
    opacity: 0.7;
  }
  .exchange-error {
    margin: 6px 0 0;
    font-size: 12px;
    color: #e67484;
  }
  .provider-diagnostics {
    margin-top: 8px;
    font-size: 11px;
    color: var(--muted);
  }
  .provider-diagnostics summary {
    cursor: pointer;
    user-select: none;
    color: var(--muted);
    font-weight: 500;
  }
  .diag-grid {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 4px 10px;
    margin: 6px 0 0;
    padding: 8px;
    border: 1px solid var(--edge);
    border-radius: 6px;
    background: color-mix(in srgb, currentColor 2.5%, transparent);
  }
  .diag-grid dt {
    color: var(--muted);
    font-weight: 500;
    white-space: nowrap;
  }
  .diag-grid dd {
    margin: 0;
    min-width: 0;
    word-break: break-word;
  }
  .diag-mono {
    font-family: var(--mono);
    font-size: 10px;
  }
  .exchange-actions {
    display: flex;
    gap: 14px;
    margin-top: 8px;
  }
  .exchange-actions .text-action {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    text-decoration: none;
  }
  .provider-group-title {
    margin: 18px 0 4px;
    font-size: 13px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    opacity: 0.75;
  }
  .latency-tag {
    display: inline-block;
    font-size: 9px;
    letter-spacing: 0.05em;
    border: 1px solid currentColor;
    border-radius: 3px;
    padding: 0 4px;
    margin-right: 6px;
    color: #4ec9a5;
  }
  .latency-tag.delayed {
    color: #f7b955;
  }
  .credential-form {
    margin-top: 8px;
    display: grid;
    gap: 7px;
    padding: 8px;
    border: 1px dashed var(--line, #2b2833);
    border-radius: 7px;
  }
  .credential-form label {
    display: grid;
    gap: 3px;
    font-size: 11px;
  }
  .credential-form input {
    background: var(--panel);
    color: inherit;
    border: 1px solid var(--line, #2b2833);
    border-radius: 4px;
    padding: 5px 7px;
    font-size: 12px;
  }
  .credential-form small {
    opacity: 0.6;
  }
  .credential-actions {
    display: flex;
    gap: 14px;
  }
  .small-note {
    font-size: 10px;
    opacity: 0.6;
    margin: 0;
  }
  .hip3-list {
    list-style: none;
    padding: 0;
    margin: 6px 0;
    display: grid;
    gap: 4px;
  }
  .hip3-list li {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    font-size: 12px;
    padding: 4px 8px;
    border: 1px solid var(--line, #2b2833);
    border-radius: 5px;
  }
  .hip3-list span {
    opacity: 0.65;
  }
  .latency-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    margin: 12px 0;
  }
  .latency-legend div {
    display: grid;
    gap: 2px;
    font-size: 11px;
    opacity: 0.85;
  }
  .latency-legend b {
    font-size: 16px;
  }
  .quality-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    margin: 8px 0 14px;
  }
  .quality-table th,
  .quality-table td {
    text-align: left;
    padding: 5px 8px;
    border-bottom: 1px solid var(--line, #2b2833);
  }
  .quality-table th {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    opacity: 0.6;
  }
</style>
