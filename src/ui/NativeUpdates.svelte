<script lang="ts">
  import { onMount } from 'svelte'
  import { invoke } from '@tauri-apps/api/core'
  import type { Update } from '@tauri-apps/plugin-updater'

  let { blocked, onBusy, checkOnOpen }: {
    blocked: boolean
    onBusy: (busy: boolean) => void
    checkOnOpen: boolean
  } = $props()

  let enabled = $state(false)
  let busy = $state(false)
  let status = $state('')
  let available = $state.raw<Update | null>(null)
  let closed = false

  onMount(() => {
    void (async () => {
      enabled = await invoke<boolean>('updates_enabled').catch(() => false)
      if (!closed && enabled && checkOnOpen) await check()
    })()
    return () => {
      closed = true
      void available?.close().catch(() => {})
    }
  })

  async function check() {
    if (busy) return
    busy = true
    status = 'Checking for updates…'
    try {
      await available?.close()
      available = null
      const { check } = await import('@tauri-apps/plugin-updater')
      const update = await check({ timeout: 15000 })
      if (closed) {
        await update?.close()
        return
      }
      available = update
      status = update ? '' : 'Heartchart is up to date.'
    } catch {
      status = 'The update server is unavailable. Try again later.'
    } finally {
      busy = false
    }
  }

  async function install() {
    if (!available || busy || blocked) return
    if (!window.confirm(`Install Heartchart ${available.version} now? The installer may close Heartchart.`)) return
    busy = true
    onBusy(true)
    status = 'Downloading and verifying update…'
    try {
      await available.downloadAndInstall()
      status = 'Update installed. Reopen Heartchart to use the new version.'
    } catch {
      status = 'The update could not be downloaded, verified or installed.'
    } finally {
      busy = false
      onBusy(false)
    }
  }
</script>

{#if enabled}
  <button disabled={busy} onclick={check}>Check for updates</button>
  {#if available}
    <p>Version {available.version} is available.</p>
    {#if available.body}<p class="notes">{available.body}</p>{/if}
    <button disabled={busy || blocked} onclick={install}>Install update…</button>
    {#if blocked}<p>Finish the current replay before installing.</p>{/if}
  {/if}
{:else}
  <small>Desktop updates are unavailable for this build.</small>
{/if}
{#if status}<p role="status">{status}</p>{/if}

<style>
  .notes { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
