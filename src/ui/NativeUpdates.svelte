<script lang="ts">
  import { Download, RefreshCw, ShieldCheck } from '@lucide/svelte'
  import { updates as u } from '../lib/updates.svelte'
  import packageInfo from '../../package.json' with { type: 'json' }

  let { blocked, onBusy }: { blocked: boolean; onBusy: (busy: boolean) => void } = $props()
  const android = $derived(u.target === 'android-universal')
  const busy = $derived(u.phase !== 'idle')
  const size = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MiB'
  async function install(restart: boolean) {
    if (blocked || busy) return
    onBusy(true)
    try { await u.install(restart) } finally { onBusy(false) }
  }
</script>

<div class="updates">
  <strong>Heartchart {packageInfo.version}</strong>
  {#if u.target}
    <p>Checks GitHub Releases every 24 hours. Updates are installed only when you choose.</p>
    <label class="setting-row">Download updates automatically
      <input type="checkbox" role="switch" checked={u.automatic} disabled={busy}
        onchange={e => u.setAutomatic(e.currentTarget.checked)} />
    </label>
    <div class="actions">
      <button onclick={() => u.check()} disabled={busy}><RefreshCw size={14} />Check for updates</button>
      {#if u.last}<small>Last checked {new Date(u.last).toLocaleString()}</small>{/if}
    </div>
    {#if u.release}
      {@const release = u.release}
      <section>
        <strong>Heartchart {release.version} · {size(release.bytes)}</strong>
        <p class="notes">{release.notes}</p>
        {#if u.phase === 'downloading'}
          <progress aria-label="Update download" max={release.bytes} value={u.received}></progress>
          <small>{size(u.received)} of {size(release.bytes)} · {Math.floor(u.received * 100 / release.bytes)}%</small>
        {:else}
          <div class="actions">
            {#if release.ready}
              <button class="primary" disabled={busy || blocked} onclick={() => install(true)}>
                <ShieldCheck size={15} />{android ? 'Install APK' : 'Install and restart'}</button>
              {#if !android}<button disabled={busy || blocked} onclick={() => install(false)}>Install without restarting</button>{/if}
            {:else}
              <button class="primary" disabled={busy} onclick={() => u.download()}><Download size={15} />Download update</button>
            {/if}
            <button disabled={busy} onclick={() => u.defer()}>Remind tomorrow</button>
            <button disabled={busy} onclick={() => u.defer(true)}>Skip version</button>
          </div>
          {#if blocked}<p>Finish replay before installing.</p>
          {:else if release.ready}<p>{android ? 'Android will ask you to confirm installation.' : 'Save your work first. Installation may close Heartchart.'}</p>{/if}
        {/if}
      </section>
    {/if}
    {#if u.status}<p role="status">{u.status}</p>{/if}
  {:else}
    <p>Native updates are available for Windows x64, Linux AppImage and Android APK installations.</p>
  {/if}
</div>

<style>
  .updates { display: grid; gap: 12px; font-size: 13px; }
  section { border: 1px solid var(--edge); border-radius: 6px; padding: 14px; display: grid; gap: 10px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  button { display: inline-flex; gap: 6px; align-items: center; min-height: 36px; padding: 7px 10px; }
  small, p { color: var(--muted); line-height: 1.5; margin: 0; }
  .notes { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 14rem; overflow: auto; }
  progress { width: 100%; accent-color: var(--purple); }
  @media (pointer: coarse) { button { min-height: 44px; } }
</style>
