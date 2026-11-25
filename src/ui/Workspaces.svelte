<script lang="ts">
  import {
    Save,
    Copy,
    Pencil,
    Trash2,
    PanelsTopLeft,
    FolderOpen,
    Plus,
  } from '@lucide/svelte'
  import { layouts, type SavedDesk } from '../lib/desk'
  import { parseMarketKey } from '../lib/exchanges/identity'
  let {
    items,
    current,
    act,
  }: {
    items: SavedDesk[]
    current: string
    act: (key: string, id: string, name?: string) => void
  } = $props()
  let name = $state(''),
    edit = $state(''),
    draft = $state(''),
    confirm = $state('')
</script>

<div class="settings-body">
  <div class="inline-form">
    <input
      bind:value={name}
      aria-label="Workspace name"
      placeholder="Name this workspace"
    /><button
      class="primary"
      disabled={!name.trim()}
      onclick={() => {
        act('new', '', name.trim())
        name = ''
      }}><Plus size={14} />Save as new</button
    >
  </div>
  {#each items as w (w.id)}<div
      class="saved-row"
      class:active={w.id === current}
    >
      <PanelsTopLeft size={17} />{#if edit === w.id}<form
          onsubmit={(e) => {
            e.preventDefault()
            if (draft.trim()) {
              act('rename', w.id, draft.trim())
              edit = ''
            }
          }}
        >
          <input aria-label="New workspace name" bind:value={draft} /><button
            >Rename</button
          >
        </form>{:else}<button
          class="saved-name"
          title="Load workspace"
          onclick={() => act('load', w.id)}
          ><b>{w.name}</b><small
            >{layouts[w.desk.layout]} ·
            {parseMarketKey(w.desk.panes[0].market)?.symbol ??
              w.desk.panes[0].market}</small
          ></button
        ><button
          class="icon-btn"
          title="Rename workspace"
          onclick={() => {
            edit = w.id
            draft = w.name
          }}><Pencil size={14} /></button
        ><button
          class="icon-btn"
          title="Duplicate workspace"
          onclick={() => act('duplicate', w.id)}><Copy size={14} /></button
        ><button
          class="icon-btn"
          title="Delete workspace"
          onclick={() => (confirm = w.id)}><Trash2 size={14} /></button
        >{/if}
    </div>
    {#if confirm === w.id}<div class="confirm-row">
        Delete “{w.name}”?
        <button
          onclick={() => {
            act('delete', w.id)
            confirm = ''
          }}>Delete</button
        ><button onclick={() => (confirm = '')}>Cancel</button>
      </div>{/if}{:else}<p class="empty-text">
      Save the current charts and drawings as a named workspace.
    </p>{/each}
  {#if current}<button class="text-action" onclick={() => act('save', current)}
      ><Save size={15} />Save changes to current workspace</button
    >{/if}
</div>
