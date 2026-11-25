<script lang="ts">
  import { onMount } from 'svelte'
  import { Search, CornerDownLeft } from '@lucide/svelte'
  import { commandLabels, type Command } from '../lib/desk'
  let {
    run,
    keys,
  }: { run: (key: Command) => void; keys: Partial<Record<Command, string>> } =
    $props()
  let q = $state(''),
    idx = $state(0),
    input: HTMLInputElement
  const matches = $derived(
    (Object.entries(commandLabels) as [Command, string][]).filter(
      ([k, v]) => k !== 'palette' && v.toLowerCase().includes(q.toLowerCase()),
    ),
  )
  onMount(() => input.focus())
</script>

<label class="command-input"
  ><Search size={17} /><input
    bind:this={input}
    placeholder="Search commands…"
    aria-label="Search commands"
    bind:value={q}
    oninput={() => (idx = 0)}
    onkeydown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        idx = Math.min(
          matches.length - 1,
          Math.max(0, idx + (e.key === 'ArrowDown' ? 1 : -1)),
        )
        document
          .getElementById('cmd-' + idx)
          ?.scrollIntoView({ block: 'nearest' })
      }
      if (e.key === 'Enter' && matches[idx]) {
        e.preventDefault()
        e.stopPropagation()
        run(matches[idx][0])
      }
    }}
  /></label
>
<div class="command-results">
  {#each matches as [key, label], i}<button
      id={'cmd-' + i}
      class:active={idx === i}
      onclick={() => run(key)}
      >{label}{#if keys[key]}<kbd>{keys[key]}</kbd>{/if}</button
    >{:else}<p class="empty-text">No matching commands.</p>{/each}
</div>
