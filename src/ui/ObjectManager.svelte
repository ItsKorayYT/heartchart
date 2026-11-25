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
  import { toolNames } from '../lib/studies'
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
