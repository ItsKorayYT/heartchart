<script lang="ts">
  import { Trash2, Eye, EyeOff, Plus } from '@lucide/svelte'
  import { parseProfile, type ProfileSettings } from '../lib/volume-profile'
  import {
    defaultProfileSuite,
    parseProfileSuite,
    type AnchoredProfileSettings,
    type ProfileSuite,
    type SessionPeriod,
  } from '../lib/charting/profiles'
  import { defaultFootprint, parseFootprint, type FootprintSettings } from '../lib/charting/footprint'

  let {
    value,
    update,
    pick,
    suite = defaultProfileSuite,
    updateSuite,
    footprint = defaultFootprint,
    updateFootprint,
    addAnchor,
    lastTimestamp,
  }: {
    value: ProfileSettings
    update: (profile: ProfileSettings) => void
    pick: () => void
    suite?: ProfileSuite
    updateSuite?: (suite: ProfileSuite) => void
    footprint?: FootprintSettings
    updateFootprint?: (settings: FootprintSettings) => void
    addAnchor?: (anchor: number) => void
    lastTimestamp?: number
  } = $props()

  function patch(values: Partial<ProfileSettings>) {
    update(parseProfile({ ...value, ...values }))
  }
  function patchSuite(values: Partial<ProfileSuite>) {
    updateSuite?.(parseProfileSuite({ ...suite, ...values }))
  }
  function patchSession(values: Partial<ProfileSuite['session']>) {
    patchSuite({ session: { ...suite.session, ...values } })
  }
  function patchAnchor(id: string, values: Partial<AnchoredProfileSettings>) {
    patchSuite({
      anchored: suite.anchored.map((item) => (item.id === id ? { ...item, ...values } : item)),
    })
  }
  function removeAnchor(id: string) {
    patchSuite({ anchored: suite.anchored.filter((item) => item.id !== id) })
  }
  function addAnchored() {
    const anchor = lastTimestamp ?? Date.now()
    addAnchor?.(anchor)
  }
  function localTime(value?: number) {
    if (!value) return ''
    return new Date(value - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  }
</script>

<div class="profile-settings">
  <section>
    <h3>Visible / fixed profile</h3>
    <p>Estimated from candle ranges and base volume.</p>
    <div class="grid">
      <label>Range mode<select value={value.mode} onchange={(event) => patch({ mode: event.currentTarget.value as ProfileSettings['mode'] })}>
        <option value="off">Off</option><option value="visible">Visible range</option><option value="fixed">Fixed range</option>
      </select></label>
      <label>Price bins<input type="number" min="8" max="200" value={value.bins} onchange={(event) => patch({ bins: event.currentTarget.valueAsNumber })} /></label>
      <label>Value area (%)<input type="number" min="1" max="100" value={value.area} onchange={(event) => patch({ area: event.currentTarget.valueAsNumber })} /></label>
      <label>Opacity (%)<input type="number" min="1" max="100" value={value.opacity} onchange={(event) => patch({ opacity: event.currentTarget.valueAsNumber })} /></label>
      {#each [['color', 'Volume color'], ['areaColor', 'Value area color'], ['pocColor', 'Point of control color']] as [key, label]}
        <label>{label}<input type="color" value={value[key as 'color']} onchange={(event) => patch({ [key]: event.currentTarget.value })} /></label>
      {/each}
    </div>
    <button type="button" class="primary" onclick={pick}>Select fixed range on chart</button>
    {#if value.range}<output>{value.range.map((date) => new Date(date).toISOString()).join(' to ')}</output>{/if}
  </section>

  {#if updateSuite}
    <section>
      <h3><input type="checkbox" role="switch" checked={suite.session.enabled}
        data-testid="session-profile-enabled"
        onchange={(event) => patchSession({ enabled: event.currentTarget.checked })} /> Session volume profile</h3>
      <p>Estimated candle distribution per session. Sessions use the selected exchange/IANA time zone and optional starting minute.</p>
      <div class="grid">
        <label>Session<select value={suite.session.period} onchange={(event) => patchSession({ period: event.currentTarget.value as SessionPeriod })}>
          <option value="day">Daily</option><option value="week">Weekly</option><option value="month">Monthly</option>
        </select></label>
        <label>Time zone<select value={suite.session.zone} onchange={(event) => patchSession({ zone: event.currentTarget.value })}>
          <option value="exchange">Exchange local</option><option value="UTC">UTC</option><option value="local">Browser local</option>
          <option value="America/New_York">New York</option><option value="Europe/London">London</option>
          <option value="Europe/Berlin">Berlin</option><option value="Asia/Tokyo">Tokyo</option>
          <option value="Asia/Kolkata">Kolkata</option><option value="Australia/Sydney">Sydney</option>
        </select></label>
        <label>Start (minutes after midnight)<input type="number" min="0" max="1439" value={suite.session.startMinutes}
          onchange={(event) => patchSession({ startMinutes: event.currentTarget.valueAsNumber })} /></label>
        <label>Session bins<input type="number" min="4" max="200" value={suite.session.bins}
          onchange={(event) => patchSession({ bins: event.currentTarget.valueAsNumber })} /></label>
        <label>Session value area %<input type="number" min="1" max="100" value={suite.session.area}
          onchange={(event) => patchSession({ area: event.currentTarget.valueAsNumber })} /></label>
        <label>Session width px<input type="number" min="20" max="320" value={suite.session.width}
          onchange={(event) => patchSession({ width: event.currentTarget.valueAsNumber })} /></label>
        <label>Session opacity %<input type="number" min="1" max="100" value={suite.session.opacity}
          onchange={(event) => patchSession({ opacity: event.currentTarget.valueAsNumber })} /></label>
        <label>Historical session count<input type="number" min="0" max="20" value={suite.session.history}
          onchange={(event) => patchSession({ history: event.currentTarget.valueAsNumber })} /></label>
        <label class="check"><input type="checkbox" checked={suite.session.developing}
          onchange={(event) => patchSession({ developing: event.currentTarget.checked })} /> Developing POC/VA</label>
        <label class="check"><input type="checkbox" checked={suite.session.extendedLevels}
          onchange={(event) => patchSession({ extendedLevels: event.currentTarget.checked })} /> Extended session levels</label>
        {#each [['color', 'Histogram'], ['areaColor', 'Value area'], ['pocColor', 'POC']] as [key, label]}
          <label>{label}<input type="color" value={suite.session[key as 'color']}
            onchange={(event) => patchSession({ [key]: event.currentTarget.value })} /></label>
        {/each}
      </div>
    </section>

    <section>
      <h3>Anchored volume profiles</h3>
      <p>Anchor from the chart context menu (“Anchor volume profile here”) or add at the latest bar.</p>
      <div class="anchored-toolbar">
        <button type="button" data-testid="add-anchored-profile" onclick={addAnchored}><Plus size={13} />Add at latest bar</button>
      </div>
      {#each suite.anchored as anchored (anchored.id)}
        <div class="anchored-row" data-testid="anchored-profile-row">
          <header><b>{anchored.label || new Date(anchored.anchor).toISOString().slice(0, 16).replace('T', ' ')}</b>
            <button type="button" title={anchored.visible ? 'Hide' : 'Show'} aria-label="Toggle anchored profile"
              onclick={() => patchAnchor(anchored.id, { visible: !anchored.visible })}>{#if anchored.visible}<Eye size={12} />{:else}<EyeOff size={12} />{/if}</button>
            <button type="button" title="Delete" aria-label="Delete anchored profile" onclick={() => removeAnchor(anchored.id)}><Trash2 size={12} /></button>
          </header>
          <div class="grid">
            <label>Anchor<input type="datetime-local" value={localTime(anchored.anchor)}
              onchange={(event) => patchAnchor(anchored.id, { anchor: event.currentTarget.value ? new Date(event.currentTarget.value).getTime() : anchored.anchor })} /></label>
            <label>Label<input type="text" value={anchored.label} maxlength="40"
              onchange={(event) => patchAnchor(anchored.id, { label: event.currentTarget.value })} /></label>
            <label>Anchored bins<input type="number" min="4" max="200" value={anchored.bins}
              onchange={(event) => patchAnchor(anchored.id, { bins: event.currentTarget.valueAsNumber })} /></label>
            <label>Anchored value area %<input type="number" min="1" max="100" value={anchored.area}
              onchange={(event) => patchAnchor(anchored.id, { area: event.currentTarget.valueAsNumber })} /></label>
            <label>Anchored width px<input type="number" min="20" max="320" value={anchored.width}
              onchange={(event) => patchAnchor(anchored.id, { width: event.currentTarget.valueAsNumber })} /></label>
            <label>Anchored opacity %<input type="number" min="1" max="100" value={anchored.opacity}
              onchange={(event) => patchAnchor(anchored.id, { opacity: event.currentTarget.valueAsNumber })} /></label>
          </div>
        </div>
      {/each}
    </section>

    <section>
      <h3>Calculation mode</h3>
      <label>Profile data<select value={suite.method} onchange={(event) => patchSuite({ method: event.currentTarget.value as 'estimated' | 'trades' })}>
        <option value="estimated">Estimated candle OHLCV</option>
        <option value="trades">Actual trade observations</option>
      </select></label>
      {#if suite.method === 'trades'}
        <p class="warn">Trade profiles use only actual trades accumulated after the tape subscribed. Historical trade coverage is often unavailable and is labelled as incomplete.</p>
        <div class="grid">
          <label>Trade bins<input type="number" min="4" max="200" value={suite.tradeBins}
            onchange={(event) => patchSuite({ tradeBins: event.currentTarget.valueAsNumber })} /></label>
          <label>Trade value area %<input type="number" min="1" max="100" value={suite.tradeArea}
            onchange={(event) => patchSuite({ tradeArea: event.currentTarget.valueAsNumber })} /></label>
          <label>Trade opacity %<input type="number" min="1" max="100" value={suite.tradeOpacity}
            onchange={(event) => patchSuite({ tradeOpacity: event.currentTarget.valueAsNumber })} /></label>
        </div>
      {/if}
    </section>

    <section>
      <h3>Footprint</h3>
      <p>Built only from real bid/ask trade observations; unknown aggressor sides stay unknown. Live-accumulated coverage is shown on the chart.</p>
      <label class="check"><input type="checkbox" checked={footprint.enabled}
        data-testid="footprint-enabled"
        onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, enabled: event.currentTarget.checked }))} /> Show footprint</label>
      <div class="grid">
        <label>Price grouping (ticks)<input type="number" min="1" max="500" value={footprint.priceGrouping}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, priceGrouping: event.currentTarget.valueAsNumber }))} /></label>
        <label>Imbalance ratio<input type="number" min="1" max="100" step="0.5" value={footprint.imbalanceRatio}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, imbalanceRatio: event.currentTarget.valueAsNumber }))} /></label>
        <label>Stacked imbalance<input type="number" min="1" max="20" value={footprint.stacked}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, stacked: event.currentTarget.valueAsNumber }))} /></label>
        <label>Text min spacing (px)<input type="number" min="0" max="200" value={footprint.minTextSpacing}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, minTextSpacing: event.currentTarget.valueAsNumber }))} /></label>
        <label>Coloring<select value={footprint.colorMode}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, colorMode: event.currentTarget.value }))}>
          <option value="delta">Delta</option><option value="volume">Volume</option>
        </select></label>
        <label class="check"><input type="checkbox" checked={footprint.showVolume}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, showVolume: event.currentTarget.checked }))} /> Show volume</label>
        <label class="check"><input type="checkbox" checked={footprint.showDelta}
          onchange={(event) => updateFootprint?.(parseFootprint({ ...footprint, showDelta: event.currentTarget.checked }))} /> Show delta</label>
      </div>
    </section>
  {/if}
</div>

<style>
  .profile-settings { padding: 12px; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 14px; }
  section { border-top: 1px solid var(--edge); padding-top: 9px; }
  section:first-child { border-top: 0; padding-top: 0; }
  h3 { margin: 0 0 5px; font-size: 12px; display: flex; align-items: center; gap: 6px; }
  p, output { color: var(--muted); font-size: 10px; line-height: 1.45; margin: 0 0 7px; }
  p.warn { color: #d9b37e; }
  .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  label { display: grid; gap: 4px; color: var(--muted); font-size: 10px; }
  label.check { display: flex; align-items: center; gap: 5px; }
  input, select { min-width: 0; background: var(--panel); color: inherit; border: 1px solid var(--edge); border-radius: 4px; padding: 5px 7px; }
  input[type='color'] { padding: 2px; height: 28px; }
  button { margin-block: 8px 6px; }
  output { display: block; }
  .anchored-toolbar { margin-bottom: 5px; }
  .anchored-row { border: 1px solid var(--edge); border-radius: 4px; padding: 6px; margin-bottom: 6px; }
  .anchored-row header { display: flex; align-items: center; gap: 5px; margin-bottom: 5px; }
  .anchored-row header b { flex: 1; font-size: 10px; font-weight: 500; }
  .anchored-row header button { margin: 0; padding: 2px 4px; }
  @media (max-width: 640px) {
    .grid { grid-template-columns: 1fr; }
  }
</style>

