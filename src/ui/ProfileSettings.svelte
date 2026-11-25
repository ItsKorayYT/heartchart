<script lang="ts">
  import { parseProfile, type ProfileSettings } from '../lib/volume-profile'
  let { value, update, pick }: { value: ProfileSettings; update: (profile: ProfileSettings) => void; pick: () => void } = $props()
  function patch(values: Partial<ProfileSettings>) { update(parseProfile({ ...value, ...values })) }
</script>

<div class="profile-settings">
  <p>Volume is estimated from candle price ranges and base volume.</p>
  <div>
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
</div>

<style>
  .profile-settings { padding: 12px; min-height: 0; overflow: auto; }
  p, output { color: var(--muted); }
  .profile-settings > div { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  label { display: grid; gap: 4px; }
  input, select { min-width: 0; background: var(--panel); color: inherit; border: 1px solid var(--edge); border-radius: 4px; padding: 5px 7px; }
  button { margin-block: 10px 6px; }
  output { display: block; }
</style>
