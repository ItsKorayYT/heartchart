<script lang="ts">
  /** Newest-first journal table with expandable rows and inline delete confirm. */
  import { ChevronDown, Pencil, Trash } from '@lucide/svelte'
  import { getScreenshot, journalHoldMs } from '../../lib/journal'
  import type { JournalSource, JournalTrade } from '../../lib/journal/types'
  import { dateTimeLabel, duration, money, signedMoney, signedPct } from './format'

  let {
    entries,
    onedit,
    ondelete,
  }: {
    entries: JournalTrade[]
    onedit: (entry: JournalTrade) => void
    ondelete: (entry: JournalTrade) => void
  } = $props()

  const sourceLabels: Record<JournalSource, string> = {
    manual: 'Manual',
    paper: 'Simulated (paper)',
    replay: 'Historical replay',
  }
  const sourceShort: Record<JournalSource, string> = {
    manual: 'Manual',
    paper: 'Simulated',
    replay: 'Replay',
  }

  let expanded = $state('')
  let deleting = $state('')
  let shots = $state<Record<string, string | null>>({})
  let loading = $state<Record<string, boolean>>({})
  let broken = $state<Record<string, boolean>>({})

  async function toggle(entry: JournalTrade) {
    deleting = ''
    if (expanded === entry.id) {
      expanded = ''
      return
    }
    expanded = entry.id
    const key = entry.screenshotKey
    if (!key || shots[key] !== undefined) return
    loading = { ...loading, [key]: true }
    const value = await getScreenshot(key)
    loading = { ...loading, [key]: false }
    shots = { ...shots, [key]: value ?? null }
  }

  function confirmDelete(entry: JournalTrade) {
    ondelete(entry)
    deleting = ''
    if (expanded === entry.id) expanded = ''
  }

  function price(value: number) {
    if (!Number.isFinite(value)) return '—'
    const digits = Math.abs(value) >= 1000 ? 2 : Math.abs(value) >= 1 ? 4 : 6
    return value.toLocaleString('en-US', { maximumFractionDigits: digits })
  }

  function quantity(value: number) {
    if (!Number.isFinite(value)) return '—'
    return value.toLocaleString('en-US', { maximumFractionDigits: 8 })
  }

  function ratingLabel(rating: number | undefined) {
    if (rating === undefined) return 'Unrated'
    return `Rated ${rating} of 5`
  }
</script>

<div class="list-wrap">
  <table aria-label="Journal trades, newest first">
    <thead>
      <tr>
        <th scope="col">Date (exit)</th>
        <th scope="col">Instrument</th>
        <th scope="col">Source</th>
        <th scope="col">Direction</th>
        <th scope="col">Entry → exit</th>
        <th scope="col">Qty</th>
        <th scope="col">PnL</th>
        <th scope="col">Strategy</th>
        <th scope="col">Tags</th>
        <th scope="col">Rating</th>
        <th scope="col"><span class="sr-only">Actions</span></th>
      </tr>
    </thead>
    <tbody>
      {#each entries as entry (entry.id)}
        <tr data-testid="journal-trade-row" class:expanded={expanded === entry.id}>
          <td data-label="Date">
            <span class="mono">{dateTimeLabel(entry.exitTime)}</span>
          </td>
          <td data-label="Instrument">
            <span class="journal-instrument">{entry.instrumentDisplay}</span>
            {#if entry.exchangeLabel}<small>{entry.exchangeLabel}</small>{/if}
          </td>
          <td data-label="Source">
            <span class={`badge ${entry.source}`}>{sourceShort[entry.source]}</span>
            {#if entry.accountName}<small class="account">{entry.accountName}</small>{/if}
          </td>
          <td data-label="Direction">
            <span class={`direction ${entry.direction}`}>
              {entry.direction === 'long' ? 'Long' : 'Short'}
            </span>
          </td>
          <td data-label="Entry → exit" class="mono">
            {price(entry.entryPrice)} <span class="arrow">→</span> {price(entry.exitPrice)}
          </td>
          <td data-label="Qty" class="mono">{quantity(entry.qty)}</td>
          <td data-label="PnL" class="mono">
            <span class:pending={entry.pnl === 0} class:up={entry.pnl > 0} class:down={entry.pnl < 0}>
              {signedMoney(entry.pnl, '')}
            </span>
            <small class:up={entry.pnl > 0} class:down={entry.pnl < 0}>
              {signedPct(entry.pnlPct)}
            </small>
          </td>
          <td data-label="Strategy">{entry.strategy.trim() || '—'}</td>
          <td data-label="Tags">
            {#if entry.tags.length}
              <div class="tags">
                {#each entry.tags as tag (tag)}<span class="tag">{tag}</span>{/each}
              </div>
            {:else}
              <span class="dim">—</span>
            {/if}
          </td>
          <td data-label="Rating">
            <span
              class="rating"
              class:unrated={entry.rating === undefined}
              role="img"
              aria-label={ratingLabel(entry.rating)}
              title={ratingLabel(entry.rating)}
            >
              {#if entry.rating === undefined}
                —
              {:else}
                {#each [1, 2, 3, 4, 5] as star (star)}
                  <span class:filled={(entry.rating ?? 0) >= star}>★</span>
                {/each}
              {/if}
            </span>
          </td>
          <td data-label="Actions" class="actions">
            <button
              type="button"
              aria-label={`View details for ${entry.instrumentDisplay}`}
              aria-expanded={expanded === entry.id}
              aria-controls={`journal-detail-${entry.id}`}
              title={expanded === entry.id ? 'Hide details' : 'Show details'}
              onclick={() => void toggle(entry)}
            >
              <span class:rotated={expanded === entry.id} class="chevron">
                <ChevronDown size={13} />
              </span>
            </button>
            <button
              type="button"
              data-testid="journal-edit"
              aria-label={`Edit ${entry.instrumentDisplay} trade`}
              title="Edit trade"
              onclick={() => onedit(entry)}
            >
              <Pencil size={13} />
            </button>
            <button
              type="button"
              class="danger"
              data-testid="journal-delete"
              aria-label={`Delete ${entry.instrumentDisplay} trade`}
              title="Delete trade"
              onclick={() => {
                deleting = entry.id
                expanded = ''
              }}
            >
              <Trash size={13} />
            </button>
          </td>
        </tr>

        {#if deleting === entry.id}
          <tr class="confirm-row">
            <td colspan="11">
              <div class="journal-confirm" role="alertdialog" aria-label="Confirm journal deletion">
                <p>
                  Delete this {entry.instrumentDisplay} {sourceLabels[entry.source].toLowerCase()}
                  trade? This removes it from the local journal and cannot be undone.
                </p>
                <div class="confirm-actions">
                  <button
                    type="button"
                    class="danger-solid"
                    data-testid="journal-delete-confirm"
                    aria-label={`Confirm delete ${entry.instrumentDisplay} trade`}
                    onclick={() => confirmDelete(entry)}
                  >
                    Confirm delete
                  </button>
                  <button type="button" aria-label="Cancel delete" onclick={() => (deleting = '')}>
                    Cancel
                  </button>
                </div>
              </div>
            </td>
          </tr>
        {/if}

        {#if expanded === entry.id}
          <tr class="journal-detail-row">
            <td colspan="11" id={`journal-detail-${entry.id}`}>
              <div class="detail">
                <dl>
                  <div><dt>Duration</dt><dd>{duration(journalHoldMs(entry))}</dd></div>
                  <div><dt>Fees</dt><dd>{money(entry.fees, '')}</dd></div>
                  <div><dt>Funding</dt><dd>{money(entry.funding, '')}</dd></div>
                  <div><dt>Notional</dt><dd>{money(entry.notional, '')}</dd></div>
                  <div><dt>Leverage</dt><dd>{entry.leverage}×</dd></div>
                  <div><dt>Entry time</dt><dd>{dateTimeLabel(entry.entryTime)}</dd></div>
                  <div><dt>Source</dt><dd>{sourceLabels[entry.source]}</dd></div>
                  <div><dt>Account</dt><dd>{entry.accountName ?? '—'}</dd></div>
                  <div><dt>Created</dt><dd>{dateTimeLabel(entry.createdAt)}</dd></div>
                </dl>
                {#if entry.notes}
                  <p class="notes">{entry.notes}</p>
                {:else}
                  <p class="notes dim">No notes on this trade.</p>
                {/if}
                {#if entry.screenshotKey}
                  {@const key = entry.screenshotKey}
                  <figure class="screenshot">
                    {#if loading[key]}
                      <p class="dim" role="status">Loading screenshot…</p>
                    {:else if shots[key] === null || broken[key]}
                      <p class="dim">Screenshot unavailable in this browser.</p>
                    {:else if shots[key]}
                      <img
                        src={shots[key] ?? ''}
                        alt={`Screenshot for ${entry.instrumentDisplay} trade`}
                        onerror={() => (broken = { ...broken, [key]: true })}
                      />
                    {:else}
                      <p class="dim" role="status">Loading screenshot…</p>
                    {/if}
                  </figure>
                {/if}
              </div>
            </td>
          </tr>
        {/if}
      {/each}
    </tbody>
  </table>
</div>

<style>
  .list-wrap {
    container-type: inline-size;
    overflow: auto;
    max-height: min(62vh, 620px);
    flex: 1;
    min-height: 0;
  }
  table {
    width: 100%;
    min-width: 900px;
    border-collapse: collapse;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 1;
    background: var(--layer);
    color: var(--dim);
    font-size: 9px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    text-align: left;
    padding: 5px 6px;
    border-block-end: 1px solid var(--edge);
    white-space: nowrap;
  }
  tbody td {
    padding: 5px 6px;
    border-block-end: 1px solid var(--edge);
    vertical-align: top;
    text-align: left;
  }
  tbody tr:not(.journal-detail-row):not(.confirm-row):not(.expanded) {
    cursor: default;
  }
  tbody tr.expanded td {
    background: color-mix(in srgb, var(--purple) 6%, transparent);
  }
  .mono {
    font-family: var(--mono);
    font-size: 10px;
    white-space: nowrap;
  }
  .journal-instrument {
    display: block;
    max-width: 150px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  td small {
    display: block;
    color: var(--dim);
    font-size: 9px;
    line-height: 1.4;
  }
  .badge {
    display: inline-block;
    padding: 1px 4px;
    border-radius: 3px;
    border: 1px solid var(--edge);
    font-size: 9px;
    line-height: 1.5;
    white-space: nowrap;
  }
  .badge.manual {
    color: var(--purple);
    border-color: rgba(182, 167, 255, 0.45);
    background: rgba(182, 167, 255, 0.08);
  }
  .badge.paper {
    color: var(--up);
    border-color: color-mix(in srgb, var(--up) 42%, transparent);
    background: color-mix(in srgb, var(--up) 8%, transparent);
  }
  .badge.replay {
    color: #8fb8ff;
    border-color: rgba(143, 184, 255, 0.45);
    background: rgba(143, 184, 255, 0.08);
  }
  .direction {
    font-size: 10px;
    font-weight: 600;
  }
  .direction.long {
    color: var(--up);
  }
  .direction.short {
    color: var(--down);
  }
  .arrow,
  .dim {
    color: var(--dim);
  }
  .up {
    color: var(--up);
  }
  .down {
    color: var(--down);
  }
  .pending {
    color: var(--muted);
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
    max-width: 140px;
  }
  .tag {
    padding: 0 4px;
    border: 1px solid var(--edge);
    border-radius: 3px;
    background: var(--layer);
    color: var(--muted);
    font-size: 9px;
    white-space: nowrap;
  }
  .rating {
    color: var(--dim);
    font-size: 11px;
    letter-spacing: 0.5px;
    white-space: nowrap;
  }
  .rating .filled {
    color: var(--purple);
  }
  .rating.unrated {
    letter-spacing: 0;
  }
  .actions {
    white-space: nowrap;
  }
  .actions button {
    display: inline-flex;
    align-items: center;
    padding: 4px;
    margin-inline-end: 2px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
  }
  .actions button:hover {
    color: var(--purple);
    border-color: var(--purple);
  }
  .actions button.danger:hover {
    color: var(--down);
    border-color: var(--down);
  }
  .chevron {
    display: inline-flex;
    transition: transform 0.12s;
  }
  .chevron.rotated {
    transform: rotate(180deg);
  }
  .confirm-row td,
  .journal-detail-row td {
    background: var(--bg);
    padding: 0;
  }
  .journal-confirm {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 6px;
    padding: 7px;
    border: 1px solid color-mix(in srgb, var(--down) 50%, transparent);
    border-radius: 4px;
    background: color-mix(in srgb, var(--down) 7%, transparent);
  }
  .journal-confirm p {
    font-size: 11px;
    line-height: 1.5;
    color: var(--muted);
  }
  .confirm-actions {
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
  }
  .confirm-actions button {
    min-height: 26px;
    padding: 3px 9px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  .confirm-actions button.danger-solid {
    border-color: var(--down);
    background: color-mix(in srgb, var(--down) 18%, transparent);
    color: var(--down);
  }
  .detail {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 9px 10px;
  }
  .detail dl {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    gap: 5px 14px;
    margin: 0;
  }
  .detail dl div {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    border-block-end: 1px dotted var(--edge);
    padding-block-end: 2px;
  }
  .detail dt {
    color: var(--dim);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    white-space: nowrap;
  }
  .detail dd {
    margin: 0;
    color: var(--muted);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .notes {
    margin: 0;
    color: var(--muted);
    font-size: 11px;
    line-height: 1.55;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .screenshot {
    margin: 0;
  }
  .screenshot img {
    max-width: min(100%, 520px);
    max-height: 320px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    object-fit: contain;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  @container (max-width: 619px) {
    .list-wrap {
      max-height: none;
      overflow: visible;
    }
    table {
      min-width: 0;
      display: block;
    }
    thead {
      display: none;
    }
    tbody {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 7px 9px 12px;
    }
    tbody tr {
      display: block;
      border: 1px solid var(--edge);
      border-radius: 5px;
      padding: 5px 7px;
      background: var(--panel);
    }
    tbody tr.expanded {
      border-color: rgba(182, 167, 255, 0.5);
    }
    tbody td {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      padding: 2px 0;
      border: 0;
    }
    tbody td::before {
      content: attr(data-label);
      color: var(--dim);
      font-size: 9px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      flex: none;
    }
    tbody td.mono:not([data-label='Qty']) {
      white-space: normal;
    }
    td.actions {
      justify-content: flex-end;
      gap: 5px;
      padding-block-start: 5px;
    }
    td.actions::before {
      margin-inline-end: auto;
    }
    .confirm-row,
    .journal-detail-row {
      border: 0;
      padding: 0;
      background: transparent;
    }
    .confirm-row td,
    .journal-detail-row td {
      display: block;
      background: transparent;
    }
    .confirm-row td::before,
    .journal-detail-row td::before {
      content: none;
    }
    .detail {
      padding: 4px 2px 2px;
    }
    .detail dl {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
