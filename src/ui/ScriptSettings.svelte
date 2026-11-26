<script lang="ts">
  import { compile } from '../lib/script/compiler'
  import { sources, validInput, type Input } from '../lib/script/builtins'
  import type { ScriptAlertRule, ScriptInstance } from '../lib/script/library'

  let {
    instance,
    update,
    remove,
    replay,
    backtest,
  }: {
    instance: ScriptInstance
    update: (item: ScriptInstance) => void
    remove: () => void
    replay: boolean
    backtest: (item: ScriptInstance) => void
  } = $props()

  const script = $derived(compile(instance.version.source))
  let error = $state('')
  function changeInput(input: Input, value: unknown) {
    if (!validInput(input, value)) {
      error = 'Check the allowed value for ' + input.title + '.'
      return
    }
    error = ''
    update({ ...instance, inputs: { ...instance.inputs, [input.id]: value } })
  }
  function addAlert(title: string) {
    const rule: ScriptAlertRule = {
      id: crypto.randomUUID(),
      title,
      enabled: true,
      recurring: false,
      provisional: false,
      cooldown: 60,
      message: '',
      created: Date.now(),
    }
    update({ ...instance, alerts: [...instance.alerts, rule] })
  }
  function changeRule(rule: ScriptAlertRule, part: Partial<ScriptAlertRule>) {
    update({
      ...instance,
      alerts: instance.alerts.map((row) =>
        row.id === rule.id ? { ...row, ...part, created: Date.now() } : row,
      ),
    })
  }
</script>

<div class="instance-settings">
  <h3>{script.title}</h3>
  <small>Version {instance.version.id.slice(0, 8)}</small>
  <section class="fields" aria-label="Script inputs">
    {#each script.inputs as input (input.id)}
      {@const value = Object.hasOwn(instance.inputs, input.id)
        ? instance.inputs[input.id]
        : input.default}
      <label>
        <span
          >{input.title}{#if input.description}<small>{input.description}</small>{/if}</span
        >
        {#if input.kind === 'bool'}
          <input
            type="checkbox"
            checked={value === true}
            onchange={(e) => changeInput(input, e.currentTarget.checked)}
          />
        {:else if input.kind === 'source' || input.kind === 'select'}
          <select value={String(value)} onchange={(e) => changeInput(input, e.currentTarget.value)}>
            {#each input.options ?? sources as source}<option value={source}>{source}</option>{/each}
          </select>
        {:else if input.kind === 'color'}
          <input
            type="color"
            value={String(value).slice(0, 7)}
            onchange={(e) => changeInput(input, e.currentTarget.value)}
          />
        {:else}
          <input
            type="number"
            required
            value={Number(value)}
            min={input.min}
            max={input.max}
            step={input.kind === 'int' ? 1 : 'any'}
            onchange={(e) => changeInput(input, e.currentTarget.valueAsNumber)}
          />
        {/if}
      </label>
    {/each}
    <label
      ><span>Placement</span><select
        value={instance.pane ?? ''}
        onchange={(e) =>
          update({ ...instance, pane: (e.currentTarget.value || undefined) as ScriptInstance['pane'] })}
      >
        <option value="">Script default</option><option value="price">Price chart</option><option
          value="panel">Separate panel</option
        >
      </select></label
    >
    <label
      ><span>Override plot color</span>
      <div class="actions">
        <input
          type="color"
          aria-label="Plot color"
          value={instance.plotColor ?? '#a78bfa'}
          onchange={(e) => update({ ...instance, plotColor: e.currentTarget.value })}
        />
        {#if instance.plotColor}<button
            type="button"
            onclick={() => update({ ...instance, plotColor: undefined })}>Reset</button
          >{/if}
      </div></label
    >
  </section>
  {#if script.alertNames.length}
    <section class="alert-settings">
      <h4>Script alerts</h4>
      <p>Alerts use this chart’s market, timeframe, and inputs. Keep Heartchart open and connected.</p>
      {#each instance.alerts as rule (rule.id)}
        <fieldset>
          <legend>{rule.title}</legend>
          <label
            ><span>Enabled</span><input
              type="checkbox"
              checked={rule.enabled}
              onchange={(e) => changeRule(rule, { enabled: e.currentTarget.checked })}
            /></label
          >
          <label
            ><span>Recurring</span><input
              type="checkbox"
              checked={rule.recurring}
              onchange={(e) => changeRule(rule, { recurring: e.currentTarget.checked })}
            /></label
          >
          <label
            ><span>Timing</span><select
              value={rule.provisional ? 'intrabar' : 'close'}
              onchange={(e) => changeRule(rule, { provisional: e.currentTarget.value === 'intrabar' })}
            >
              <option value="close">Confirmed bar</option><option value="intrabar">Intrabar</option>
            </select></label
          >
          <label
            ><span>Cooldown (seconds)</span><input
              type="number"
              min="0"
              max="604800"
              value={rule.cooldown}
              onchange={(e) => {
                const cooldown = e.currentTarget.valueAsNumber
                if (Number.isSafeInteger(cooldown) && cooldown >= 0 && cooldown <= 604800)
                  changeRule(rule, { cooldown })
              }}
            /></label
          >
          <label
            ><span>Message</span><input
              value={rule.message}
              maxlength="512"
              onchange={(e) => changeRule(rule, { message: e.currentTarget.value })}
            /></label
          >
          <button
            type="button"
            onclick={() =>
              update({ ...instance, alerts: instance.alerts.filter((row) => row.id !== rule.id) })}
            >Remove alert</button
          >
        </fieldset>
      {/each}
      <div class="actions">
        {#each script.alertNames.filter((title) => !instance.alerts.some((rule) => rule.title === title)) as title}
          <button type="button" onclick={() => addAlert(title)}>Add {title}</button>
        {/each}
      </div>
    </section>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="actions">
    <button type="button" onclick={() => update({ ...instance, visible: !instance.visible })}
      >{instance.visible ? 'Hide' : 'Show'} plots</button
    >
    {#if script.kind === 'strategy' && !replay}<button type="button" onclick={() => backtest(instance)}
        >Open strategy tester</button
      >{/if}
    <button type="button" class="error" onclick={remove}>Remove from chart</button>
  </div>
</div>

<style>
  .instance-settings {
    padding: 20px;
    overflow: auto;
  }
  h3,
  h4 {
    margin: 0 0 5px;
    font-weight: 650;
  }
  small,
  p {
    color: var(--muted);
  }
  small {
    display: block;
  }
  .fields {
    margin: 16px 0;
    max-width: 560px;
  }
  label {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 38px;
    border-bottom: 1px solid var(--edge);
  }
  input[type='number'] {
    width: 86px;
  }
  input:not([type]),
  select,
  input[type='number'] {
    min-height: 29px;
    padding: 3px 6px;
    max-width: 50%;
  }
  section + .actions,
  fieldset {
    margin-top: 15px;
  }
  fieldset {
    border: 1px solid var(--edge);
    border-radius: 6px;
    margin-inline: 0;
    max-width: 560px;
  }
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
  }
  button {
    padding: 5px 8px;
    min-height: 29px;
  }
  .error {
    color: var(--down, #e27788);
  }
</style>
