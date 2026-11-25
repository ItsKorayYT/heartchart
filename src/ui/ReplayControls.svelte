<script lang="ts">
  import { Crosshair, Pause, Play, RotateCcw, SkipForward, X } from '@lucide/svelte'
  import type { ReplayCursor } from '../lib/replay'

  let {
    cursor,
    picking,
    playing,
    busy,
    speed = $bindable(),
    message,
    pick,
    jump,
    toggle,
    step,
    restart,
    exit,
  }: {
    cursor?: ReplayCursor
    picking: boolean
    playing: boolean
    busy: boolean
    speed: number
    message: string
    pick: () => void
    jump: (time: number) => void
    toggle: () => void
    step: () => void
    restart: () => void
    exit: () => void
  } = $props()
  let date = $state('')
  const cursorLabel = $derived(cursor ? new Date(cursor.through).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '')
</script>

<section class="replay-controls" aria-label="Historical bar replay">
  <strong>Replay</strong>
  <button type="button" aria-label="Pick replay candle on chart" title="Pick replay candle on chart"
    aria-pressed={picking} onclick={pick}><Crosshair size={16} /></button>
  <button type="button" aria-label={playing ? 'Pause replay' : 'Play replay'}
    title={playing ? 'Pause replay' : 'Play replay'} disabled={!cursor || picking}
    onclick={toggle}>{#if playing}<Pause size={16} />{:else}<Play size={16} />{/if}</button>
  <button type="button" aria-label="Advance one candle" title="Advance one candle"
    disabled={!cursor || busy || picking} onclick={step}><SkipForward size={16} /></button>
  <label class="replay-speed">
    <span class="replay-sr">Playback speed</span>
    <select bind:value={speed}>
      {#each [0.25, 0.5, 1, 2, 4, 8] as rate}
        <option value={rate}>{rate}×</option>
      {/each}
    </select>
  </label>
  <button type="button" aria-label="Restart replay" title="Restart replay"
    disabled={!cursor} onclick={restart}><RotateCcw size={15} /></button>
  <output aria-label="Replay cursor">{picking ? 'Select a finished candle' : cursorLabel}</output>
  <form onsubmit={(event) => { event.preventDefault(); jump(new Date(date).getTime()) }}>
    <input type="datetime-local" bind:value={date} aria-label="Replay start date and time (local)" required />
    <button type="submit" title="Start replay as of this local date and time">Go</button>
  </form>
  <button type="button" class="replay-exit" aria-label="Exit replay" title="Exit replay"
    onclick={exit}><X size={16} /><span>Exit</span></button>
  {#if message}<small role="status">{message}</small>{/if}
</section>

<style>
  .replay-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 5px 8px; background: var(--panel); border-block-end: 1px solid var(--edge); }
  strong { color: var(--accent); padding-inline: 3px; }
  button, select, input { min-height: 29px; padding: 2px 6px; border: 1px solid var(--edge); border-radius: 4px; background: var(--panel); color: inherit; }
  button, form { display: inline-flex; align-items: center; gap: 4px; }
  button[aria-pressed='true'] { color: var(--accent); border-color: var(--accent); }
  button:disabled { opacity: .42; }
  output { font-variant-numeric: tabular-nums; padding-inline: 4px; }
  small { color: var(--muted); }
  .replay-exit { margin-inline-start: auto; }
  .replay-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  @media (max-width: 650px) {
    button, select, input { min-height: 34px; }
    form { order: 2; }
    output { order: 1; flex-basis: 100%; }
    small { order: 3; flex-basis: 100%; }
  }
</style>
