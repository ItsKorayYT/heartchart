<script lang="ts">
  import { Bell, Copy, Pencil, Trash2 } from '@lucide/svelte'
  import MarketPicker from './MarketPicker.svelte'
  import { alertConditions, alertMetric, isPriceAlert, thresholdUnit, type AlertCondition, type AlertEvent, type PriceAlert } from '../lib/alerts'
  import { marketLabel, parseMarketKey } from '../lib/exchanges/identity'
  import { providerFor } from '../lib/exchanges'
  import type { Instrument } from '../lib/exchanges/types'
  import { untrack } from 'svelte'

  let {
    rules, history, markets, current, level, sound, notifications, permission,
    saveRule, remove, toggle, setSound, requestNotifications,
  }: {
    rules: PriceAlert[]
    history: AlertEvent[]
    markets: Instrument[]
    current: string
    level?: number
    sound: boolean
    notifications: boolean
    permission: NotificationPermission | 'unsupported'
    saveRule: (rule: PriceAlert) => void
    remove: (id: string) => void
    toggle: (rule: PriceAlert) => void
    setSound: (value: boolean) => void
    requestNotifications: (value: boolean) => void
  } = $props()
  let tab = $state<'rules' | 'history'>(untrack(() => 'rules'))
  let editing = $state('')
  let market = $state(untrack(() => current))
  let condition = $state<AlertCondition>('cross-above')
  let threshold = $state<number | undefined>(untrack(() => level))
  let name = $state(''), message = $state(''), expires = $state('')
  let cooldown = $state<number | undefined>(60), recurring = $state(false), enabled = $state(true)
  let error = $state('')
  const instrument = $derived(markets.find((item) => item.key === market))
  const conditions = $derived((Object.keys(alertConditions) as AlertCondition[]).filter((key) =>
    instrument?.type === 'perp' || !['funding', 'interest'].includes(alertMetric(key)),
  ))
  $effect(() => {
    if (!conditions.includes(condition)) condition = 'cross-above'
  })

  function localDate(time: number) {
    const date = new Date(time)
    return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  }
  function fill(rule: PriceAlert, duplicate = false) {
    tab = 'rules'
    editing = duplicate ? '' : rule.id
    market = rule.market
    condition = rule.condition
    threshold = rule.threshold
    name = duplicate && rule.name ? rule.name + ' copy' : rule.name
    message = rule.message
    expires = rule.expires ? localDate(rule.expires) : ''
    cooldown = rule.cooldown
    recurring = rule.recurring
    enabled = rule.enabled
    error = ''
  }
  function reset() {
    editing = ''
    market = current
    condition = 'cross-above'
    threshold = undefined
    name = message = expires = error = ''
    cooldown = 60
    recurring = false
    enabled = true
  }
  function submit(event: SubmitEvent) {
    event.preventDefault()
    const now = Date.now()
    const expiration = expires ? new Date(expires).getTime() : undefined
    if (expiration !== undefined && (!Number.isFinite(expiration) || expiration <= now)) {
      error = 'Choose a future expiration or leave it empty.'
      return
    }
    const rule = {
      id: editing || crypto.randomUUID(), market, condition, threshold,
      name: name.trim(), message: message.trim(), recurring, cooldown: cooldown ?? 0,
      enabled, expires: expiration, created: now,
    }
    if (!instrument || !isPriceAlert(rule)) {
      error = 'Select a discovered market and enter a valid threshold.'
      return
    }
    saveRule(rule)
    reset()
  }
</script>

<div class="alert-manager">
  <p>Alerts evaluate public market updates while Heartchart is open and connected.</p>
  {#if !markets.length}<p>Price alerts require a market with traded prices. Saved alerts and history are available below.</p>{/if}
  <div class="alert-settings">
    <label><input type="checkbox" checked={sound} onchange={(event) => setSound(event.currentTarget.checked)} /> Sound</label>
    <label><input type="checkbox" checked={notifications} disabled={permission === 'unsupported' || permission === 'denied'}
      onchange={(event) => requestNotifications(event.currentTarget.checked)} /> Browser notifications</label>
    {#if permission === 'denied'}<small>Browser permission denied</small>{/if}
  </div>
  <nav aria-label="Alert manager views">
    <button type="button" aria-pressed={tab === 'rules'} onclick={() => (tab = 'rules')}>Alerts ({rules.length})</button>
    <button type="button" aria-pressed={tab === 'history'} onclick={() => (tab = 'history')}>Triggered history ({history.length})</button>
  </nav>
  {#if tab === 'rules'}
    <form aria-label="Alert editor" onsubmit={submit}>
      <h3>{editing ? 'Edit alert' : 'New alert'}</h3>
      <div class="alert-fields">
        <MarketPicker label="Alert market" {markets} bind:value={market} />
        <label>Condition<select bind:value={condition}>{#each conditions as key}<option value={key}>{alertConditions[key]}</option>{/each}</select></label>
        <label>Threshold ({thresholdUnit(alertMetric(condition), instrument?.base, instrument?.quote)})
          <input type="number" required step="any" min={alertMetric(condition) === 'funding' ? undefined : 0} bind:value={threshold} />
        </label>
        <label>Alert name<input bind:value={name} maxlength="80" placeholder="Optional" /></label>
        <label>Message<input bind:value={message} maxlength="300" placeholder="Optional" /></label>
        <label>Expires (local)<input type="datetime-local" bind:value={expires} /></label>
        <label class="check"><input type="checkbox" bind:checked={recurring} /> Recurring</label>
        <label class="check"><input type="checkbox" bind:checked={enabled} /> Enabled</label>
        {#if recurring}<label>Cooldown (seconds)<input type="number" min="0" step="1" required bind:value={cooldown} /></label>{/if}
      </div>
      {#if error}<p role="alert">{error}</p>{/if}
      <div class="form-actions">
        {#if editing}<button type="button" onclick={reset}>Cancel edit</button>{/if}
        <button type="submit" class="primary" disabled={!instrument}>{editing ? 'Save changes' : 'Create alert'}</button>
      </div>
    </form>
    <ul>
      {#each rules as rule (rule.id)}
        {@const available = !!providerFor(parseMarketKey(rule.market)?.exchange) && markets.some((item) => item.key === rule.market)}
        <li>
          <div><b>{rule.name || alertConditions[rule.condition]}</b><small>{marketLabel(rule.market)} · {alertConditions[rule.condition]} {rule.threshold}</small>
            {#if !available}<small>Market unavailable</small>{/if}
            {#if rule.expires && rule.expires <= Date.now()}<small>Expired</small>{/if}</div>
          <div class="rule-actions">
            <button type="button" role="switch" aria-label={'Enable ' + (rule.name || 'alert')} aria-checked={rule.enabled} disabled={!available && !rule.enabled} title={rule.enabled ? 'Disable alert' : 'Enable alert'} onclick={() => toggle(rule)}><Bell size={15} /></button>
            <button type="button" aria-label={'Edit ' + (rule.name || 'alert')} onclick={() => fill(rule)}><Pencil size={15} /></button>
            <button type="button" aria-label={'Duplicate ' + (rule.name || 'alert')} onclick={() => fill(rule, true)}><Copy size={15} /></button>
            <button type="button" aria-label={'Delete ' + (rule.name || 'alert')} onclick={() => remove(rule.id)}><Trash2 size={15} /></button>
          </div>
        </li>
      {:else}<li class="empty-text">Your alerts will appear here.</li>{/each}
    </ul>
  {:else}
    <ul aria-label="Triggered alerts">
      {#each history as entry (entry.id)}
        <li><div><b>{entry.name}</b><small>{marketLabel(entry.market)} · {alertConditions[entry.condition]} · {entry.value}</small>
          {#if entry.message}<small>{entry.message}</small>{/if}</div><time datetime={new Date(entry.time).toISOString()}>{new Date(entry.time).toLocaleString()}</time></li>
      {:else}<li class="empty-text">No alerts have fired.</li>{/each}
    </ul>
  {/if}
</div>

<style>
  .alert-manager { padding: 12px; min-width: 0; min-height: 0; overflow: auto; }
  .alert-manager p { margin: 0 0 8px; color: var(--muted); }
  .alert-settings, nav, .form-actions, .rule-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
  nav { margin-block: 10px; }
  nav button[aria-pressed='true'], [role='switch'][aria-checked='true'] { color: var(--accent); border-color: var(--accent); }
  button { padding: 5px 8px; border: 1px solid var(--edge); border-radius: 4px; }
  form { padding: 9px; background: var(--panel); border: 1px solid var(--edge); border-radius: 6px; }
  h3 { margin: 0 0 8px; }
  .alert-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: end; gap: 8px; }
  .alert-fields label { display: grid; gap: 4px; color: var(--muted); }
  .alert-fields label.check { display: flex; align-items: center; }
  input:not([type='checkbox']), select { width: 100%; min-width: 0; color: var(--ui-foreground); background: var(--panel); border: 1px solid var(--edge); border-radius: 4px; padding: 6px 8px; }
  .form-actions { justify-content: flex-end; margin-top: 9px; }
  ul { list-style: none; padding: 0; margin: 8px 0 0; }
  li { display: flex; gap: 6px; justify-content: space-between; align-items: center; padding: 7px 3px; border-bottom: 1px solid var(--edge); }
  li small { display: block; color: var(--muted); overflow-wrap: anywhere; }
  li time { white-space: nowrap; color: var(--muted); }
  .rule-actions { flex: none; justify-content: end; }
  .rule-actions button { display: inline-flex; padding: 5px; }
  @media (max-width: 620px) {
    .alert-fields { grid-template-columns: minmax(0, 1fr); }
    li { flex-wrap: wrap; }
  }
</style>
