<script lang="ts">
  import {
    Eye,
    EyeOff,
    Lock,
    Unlock,
    Copy,
    Trash2,
    Layers2,
  } from '@lucide/svelte'
  import type { DrawingState, Ink } from '../lib/drawings'
  import { defaultFibLevels, type FibLevel } from '../lib/drawings'
  import { toolNames } from '../lib/studies'
  import { chartMarkers } from '../lib/chart-markers'
  let {
    state,
    select,
    patch,
    duplicate,
    remove,
  }: {
    state: DrawingState
    select: (id: string) => void
    patch: (id: string, p: Partial<Ink>) => void
    duplicate: (id: string) => void
    remove: (id: string) => void
  } = $props()
  const item = $derived(state.items.find((d) => d.id === state.selected))
  const levels = $derived(item?.fibLevels ?? defaultFibLevels)
  function editLevel(index: number, change: Partial<FibLevel>) {
    if (item) patch(item.id, { fibLevels: levels.map((level, i) => i === index ? { ...level, ...change } : level) })
  }
  function addLevel() {
    if (!item) return
    let ratio = 1.618
    while (levels.some(level => level.ratio === ratio)) ratio = Number((ratio + 1).toFixed(3))
    patch(item.id, { fibLevels: [...levels, { ratio, visible: true }] })
  }
</script>

<div class="object-list">
  {#each state.items as d (d.id)}<div
      class="object-row"
      class:active={d.id === state.selected}
    >
      <button class="obj-name" onclick={() => select(d.id)}
        ><i style:background={d.color}></i>{d.label ||
          toolNames[d.name] ||
          d.name}</button
      ><button
        title="Toggle object visibility"
        onclick={() => patch(d.id, { visible: !d.visible })}
        >{#if d.visible}<Eye size={14} />{:else}<EyeOff
            size={14}
          />{/if}</button
      ><button
        title="Toggle object lock"
        onclick={() => patch(d.id, { lock: !d.lock })}
        >{#if d.lock}<Lock size={14} />{:else}<Unlock size={14} />{/if}</button
      ><button title="Remove drawing" onclick={() => remove(d.id)}
        ><Trash2 size={14} /></button
      >
    </div>{:else}<div class="empty-text">
      <Layers2 size={17} />Draw on this chart to manage its objects.
    </div>{/each}
</div>
{#if item}<div class="object-props">
    <h3>{toolNames[item.name]}</h3>
    {#if item.name === 'fibonacciLine'}
      <fieldset class="fib-editor">
        <legend>Retracement levels</legend>
        {#each levels as level, i}
          <div class="fib-row">
            <input type="checkbox" aria-label={'Show level ' + (i + 1)} checked={level.visible}
              onchange={(e) => editLevel(i, { visible: e.currentTarget.checked })} />
            <input type="number" step="any" aria-label={'Ratio for level ' + (i + 1)} value={level.ratio}
              onchange={(e) => {
                const input = e.currentTarget
                const ratio = input.valueAsNumber
                if (Number.isFinite(ratio) && !levels.some((other, j) => j !== i && other.ratio === ratio)) editLevel(i, { ratio })
                else input.value = String(level.ratio)
              }} />
            <input type="color" aria-label={'Color for level ' + (i + 1)} value={level.color ?? item.color}
              onchange={(e) => editLevel(i, { color: e.currentTarget.value })} />
            <button aria-label={'Remove level ' + (i + 1)} onclick={() => patch(item.id, { fibLevels: levels.filter((_, j) => j !== i) })}><Trash2 size={13} /></button>
          </div>
        {/each}
        <button class="text-action" onclick={addLevel}>Add level</button>
        <button class="text-action" onclick={() => patch(item.id, { fibLevels: defaultFibLevels })}>Reset levels</button>
      </fieldset>
      <label class="setting-row">Reverse levels<input type="checkbox" checked={!!item.fibReverse} onchange={(e) => patch(item.id, { fibReverse: e.currentTarget.checked })} /></label>
      <label class="setting-row">Extend left<input type="checkbox" checked={!!item.fibLeft} onchange={(e) => patch(item.id, { fibLeft: e.currentTarget.checked })} /></label>
      <label class="setting-row">Extend right<input type="checkbox" checked={!!item.fibRight} onchange={(e) => patch(item.id, { fibRight: e.currentTarget.checked })} /></label>
      <label class="setting-row">Shade retracement bands<input type="checkbox"
        checked={item.retracementFill !== false} onchange={(e) => patch(item.id, { retracementFill: e.currentTarget.checked })} /></label>
      <label class="setting-row">Show level prices<input type="checkbox"
        checked={item.retracementPrices !== false} onchange={(e) => patch(item.id, { retracementPrices: e.currentTarget.checked })} /></label>
    {/if}
    {#if chartMarkers[item.name]}
      <label class="setting-row">Symbol size<select
        value={item.markerSize ?? 24}
        onchange={(e) => patch(item.id, { markerSize: Number(e.currentTarget.value) })}>
        <option value={16}>Small</option><option value={24}>Medium</option><option value={36}>Large</option>
      </select></label>
    {/if}
    <label class="setting-row"
      >Label<input
        aria-label="Object label"
        value={item.label}
        onchange={(e) => patch(item.id, { label: e.currentTarget.value })}
      /></label
    ><label class="setting-row"
      >Color<input
        type="color"
        value={item.color}
        onchange={(e) => patch(item.id, { color: e.currentTarget.value })}
      /></label
    ><label class="setting-row"
      >Thickness<select
        value={item.width}
        onchange={(e) => patch(item.id, { width: +e.currentTarget.value })}
        >{#each [1, 2, 3, 4, 5] as w}<option value={w}>{w}px</option
          >{/each}</select
      ></label
    ><label class="setting-row"
      >Line style<select
        value={item.style}
        onchange={(e) =>
          patch(item.id, { style: e.currentTarget.value as Ink['style'] })}
        ><option>solid</option><option>dashed</option></select
      ></label
    ><label class="setting-row"
      >Opacity {item.opacity}%<input
        type="range"
        min="5"
        max="100"
        value={item.opacity}
        onchange={(e) => patch(item.id, { opacity: +e.currentTarget.value })}
      /></label
    ><button class="text-action" onclick={() => duplicate(item.id)}
      ><Copy size={14} />Duplicate drawing</button
    >
  </div>{/if}

<style>
  .fib-editor { margin: 0; padding: 8px; border: 1px solid var(--edge); border-radius: 5px; }
  .fib-row { display: grid; grid-template-columns: 20px minmax(55px, 1fr) 34px 26px; align-items: center; gap: 6px; margin-bottom: 4px; }
  .fib-row input[type='number'], .fib-row input[type='color'] { width: 100%; min-width: 0; }
</style>
