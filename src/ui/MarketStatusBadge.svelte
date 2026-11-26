<script lang="ts">
  import { instrumentStatus, hasSessions } from '../lib/sessions'
  import type { Instrument } from '../lib/exchanges/types'
  let {
    instrument,
    now = Date.now(),
    compact = false,
  }: { instrument?: Instrument; now?: number; compact?: boolean } = $props()
  const status = $derived(
    instrument ? instrumentStatus(instrument, now) : undefined,
  )
  const visible = $derived(
    !!instrument && !instrument.reference && !!status && hasSessions(instrument),
  )
  const title = $derived(
    status
      ? status.detail +
        ' · ' +
        (status.localTime ?? '') +
        (status.holidayCoverage ? '' : ' · holiday calendar not bundled')
      : '',
  )
</script>

{#if visible && status}
  <span
    class="market-status phase-{status.phase}"
    class:compact
    title={title}
    aria-label={'Market status: ' + status.label + '. ' + title}
  >
    <i aria-hidden="true"></i>{status.label}{#if !status.holidayCoverage}<em
        title="No holiday calendar is bundled for this exchange; session hours only."
        >*</em
      >{/if}
  </span>
{/if}

<style>
  .market-status {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border: 1px solid var(--edge);
    border-radius: 999px;
    font-size: 10px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
    white-space: nowrap;
  }
  .market-status.compact {
    padding: 1px 5px;
    font-size: 9px;
  }
  .market-status i {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--muted);
  }
  .market-status em {
    font-style: normal;
    opacity: 0.7;
  }
  .phase-open {
    color: var(--up, #4ecb8d);
  }
  .phase-open i {
    background: var(--up, #4ecb8d);
    box-shadow: 0 0 6px var(--up, #4ecb8d);
  }
  .phase-premarket i,
  .phase-afterhours i {
    background: #f7b955;
  }
  .phase-premarket,
  .phase-afterhours {
    color: #f7b955;
  }
  .phase-break i {
    background: #7aa2f7;
  }
  .phase-break {
    color: #7aa2f7;
  }
</style>
