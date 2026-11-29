<script lang="ts">
  import { onMount } from 'svelte'
  import { Search } from '@lucide/svelte'
  import { drawingLibrary } from './DrawingTools.svelte'
  import DrawingGlyph from './DrawingGlyph.svelte'
  import { toolNames } from '../lib/studies'

  let { select }: { select: (tool: string) => void } = $props()
  let query = $state('')
  let search: HTMLInputElement
  const words = $derived(query.trim().toLowerCase().split(/\s+/).filter(Boolean))
  const groups = $derived(drawingLibrary.map(({ key, label, tools }) => ({
    key, label, tools: tools.filter((tool) => {
      const description = (toolNames[tool] + ' ' + label).toLowerCase()
      return words.every((word) => description.includes(word))
    }),
  })).filter((group) => group.tools.length))
  const count = $derived(groups.reduce((total, group) => total + group.tools.length, 0))
  onMount(() => { if (matchMedia('(pointer: fine)').matches) search.focus() })
</script>

<div class="library-search">
  <Search size={16} />
  <input bind:this={search} bind:value={query} type="search" aria-label="Search drawing tools"
    placeholder="Search drawing tools" onkeydown={(event) => {
      if (event.key === 'Enter' && !event.isComposing && groups.length) {
        event.preventDefault()
        select(groups[0].tools[0])
      }
    }} />
  <span role="status">{count} {count === 1 ? 'tool' : 'tools'}</span>
</div>
<div class="library-list">
  {#each groups as group (group.key)}
    <section aria-label={group.label}>
      <h3>{group.label}</h3>
      <div class="choices">
        {#each group.tools as tool (tool)}
          <button onclick={() => select(tool)}><DrawingGlyph {tool} />{toolNames[tool]}</button>
        {/each}
      </div>
    </section>
  {:else}
    <p>No matching drawing tools.</p>
    <button class="text-action" onclick={() => { query = ''; search.focus() }}>Clear search</button>
  {/each}
</div>

<style>
  .library-search { display: flex; align-items: center; gap: 9px; margin: 0 16px 8px; padding: 8px 10px;
    border: 1px solid var(--edge); border-radius: 6px; background: var(--ui-input); color: var(--muted); }
  .library-search:focus-within { border-color: var(--purple); }
  .library-search input { flex: 1; min-width: 0; border: 0; background: transparent; color: var(--ui-foreground); font: inherit; }
  .library-search input:focus-visible { outline: 0; }
  .library-search span { font-size: 11px; }
  .library-list { overflow: auto; overscroll-behavior: contain; padding: 0 16px 15px; }
  section + section { margin-top: 12px; border-top: 1px solid var(--edge); }
  h3 { margin: 10px 0 6px; font-size: 12px; color: var(--muted); }
  .choices { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; }
  .choices button { display: flex; align-items: center; gap: 8px; padding: 7px; min-height: 35px;
    border-radius: 5px; text-align: start; color: var(--ui-foreground); }
  .choices button:hover, .choices button:focus-visible { background: var(--purple-bg); }
  .choices :global(svg) { flex: none; color: var(--purple); }
  @media (max-width: 600px) {
    .choices { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .choices button { min-height: 44px; }
  }
</style>
