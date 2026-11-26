<script lang="ts">
  /**
   * Visual strategy builder.
   *
   * Edits one `StrategyConfig` in place through the `onchange` callback: every
   * control emits a fully-typed next value, so the parent owns the draft and the
   * component itself holds no hidden copy. Condition groups nest at three levels
   * (top group → nested group → inner group) which is enough to express
   * `(A AND B) OR (C AND D)` with a shared filter.
   */
  import { describeCondition, describeGroup } from '../../lib/backtest/strategy'
  import {
    anchorLabels,
    bandLabels,
    channelLabels,
    conditionOperators,
    createCondition,
    createGroup,
    defaultIndicatorRef,
    directionLabels,
    indicatorIds,
    indicatorLabels,
    lineLabels,
    maxWarmup,
    operatorLabels,
    priceSources,
    refParams,
    sessionModeLabels,
    sizingLabels,
    sizingModes,
    sourceLabels,
    weekdayLabels,
  } from '../../lib/backtest/strategies'
  import type { StrategyValidation } from '../../lib/backtest/strategies'
  import type {
    Condition,
    ConditionGroup,
    IndicatorRef,
    SessionFilter,
    StrategyConfig,
  } from '../../lib/backtest/types'

  let {
    config,
    validation = { ok: true, errors: [], fields: {} },
    maxLeverage = 100,
    spot = false,
    disabled = false,
    onchange,
  }: {
    config: StrategyConfig
    /** Shared validation result from the tester; rendered inline per field. */
    validation?: StrategyValidation
    maxLeverage?: number
    spot?: boolean
    disabled?: boolean
    onchange: (next: StrategyConfig) => void
  } = $props()

  /** Deepest nesting level the editor allows (0 = top group). */
  type RuleSection = 'entry' | 'exit' | 'shortEntry' | 'shortExit'
  const emptyRules: ConditionGroup = { logic: 'all', conditions: [] }
  const maxDepth = 2
  const leverageCap = $derived(maxLeverage > 0 ? Math.floor(maxLeverage) : 100)

  const entrySummary = $derived(describeGroup(config.entry))
  const exitSummary = $derived(describeGroup(config.exit))
  const hasErrors = $derived(validation.errors.length > 0)
  const dangerStyle = $derived(config.stopLossPct !== undefined && config.stopLossPct > 0)
  const targetStyle = $derived(config.takeProfitPct !== undefined && config.takeProfitPct > 0)

  // -- mutation plumbing ----------------------------------------------------

  function emit(patch: Partial<StrategyConfig>) {
    onchange({ ...config, ...patch, updatedAt: Date.now() })
  }

  function setGroup(section: RuleSection, group: ConditionGroup) {
    emit({ [section]: group })
  }

  /** Replaces the group addressed by `path`, leaving every sibling untouched. */
  function mapGroup(
    root: ConditionGroup,
    path: number[],
    update: (group: ConditionGroup) => ConditionGroup,
  ): ConditionGroup {
    if (path.length === 0) return update(root)
    const [head, ...rest] = path
    const groups = [...(root.groups ?? [])]
    if (!groups[head]) return root
    groups[head] = mapGroup(groups[head], rest, update)
    return { ...root, groups }
  }

  function updateGroup(
    section: RuleSection,
    path: number[],
    update: (group: ConditionGroup) => ConditionGroup,
  ) {
    setGroup(section, mapGroup(config[section] ?? emptyRules, path, update))
  }

  function addCondition(section: RuleSection, path: number[]) {
    updateGroup(section, path, (group) => ({
      ...group,
      conditions: [
        ...(group.conditions ?? []),
        createCondition({
          left: defaultIndicatorRef('price'),
          operator: 'crossAbove',
          right: defaultIndicatorRef('ema'),
        }),
      ],
    }))
  }

  function removeCondition(section: RuleSection, path: number[], index: number) {
    updateGroup(section, path, (group) => ({
      ...group,
      conditions: (group.conditions ?? []).filter((_, position) => position !== index),
    }))
  }

  function updateCondition(
    section: RuleSection,
    path: number[],
    index: number,
    patch: Partial<Condition>,
  ) {
    updateGroup(section, path, (group) => ({
      ...group,
      conditions: (group.conditions ?? []).map((condition, position) =>
        position === index ? { ...condition, ...patch } : condition,
      ),
    }))
  }

  function addGroup(section: RuleSection, path: number[]) {
    updateGroup(section, path, (group) => ({
      ...group,
      groups: [...(group.groups ?? []), createGroup('all')],
    }))
  }

  function removeGroup(section: RuleSection, path: number[], index: number) {
    updateGroup(section, path, (group) => ({
      ...group,
      groups: (group.groups ?? []).filter((_, position) => position !== index),
    }))
  }

  function setLogic(section: RuleSection, path: number[], logic: ConditionGroup['logic']) {
    updateGroup(section, path, (group) => ({ ...group, logic }))
  }

  // -- primitive field parsing ---------------------------------------------

  function intValue(event: Event & { currentTarget: HTMLInputElement }, fallback: number) {
    const value = Number(event.currentTarget.value)
    return Number.isFinite(value) ? Math.round(value) : fallback
  }

  function optionalNumber(event: Event & { currentTarget: HTMLInputElement }) {
    const raw = event.currentTarget.value.trim()
    if (!raw) return undefined
    const value = Number(raw)
    return Number.isFinite(value) ? value : undefined
  }

  function sessionStart(session: SessionFilter | undefined) {
    return session?.startMinute ?? 0
  }

  function sessionEnd(session: SessionFilter | undefined) {
    return session?.endMinute ?? 1439
  }

  function patchSession(patch: Partial<SessionFilter>) {
    emit({ session: { ...(config.session ?? { mode: 'any' }), ...patch } })
  }

  function toggleWeekday(day: number) {
    const current = config.session?.weekdays ?? []
    const next = current.includes(day)
      ? current.filter((entry) => entry !== day)
      : [...current, day].sort((left, right) => left - right)
    patchSession({ weekdays: next })
  }

  function setLeft(section: RuleSection, path: number[], index: number, rawId: string) {
    const id = indicatorIds.find((candidate) => candidate === rawId)
    if (!id) return
    updateCondition(section, path, index, { left: defaultIndicatorRef(id) })
  }

  function setRightIndicator(section: RuleSection, path: number[], index: number, rawId: string) {
    const id = indicatorIds.find((candidate) => candidate === rawId)
    if (!id) return
    updateCondition(section, path, index, { right: defaultIndicatorRef(id) })
  }

  function setRightMode(section: RuleSection, path: number[], index: number, mode: string) {
    if (mode === 'indicator') {
      updateCondition(section, path, index, { right: defaultIndicatorRef('price') })
    } else {
      updateCondition(section, path, index, { right: undefined, value: 0 })
    }
  }

  function patchRef(
    ref: IndicatorRef,
    change: (next: IndicatorRef) => void,
    patch: Partial<IndicatorRef>,
  ) {
    change({ ...ref, ...patch })
  }

  function refOptionsFor(param: string): [string, string][] {
    switch (param) {
      case 'band':
        return Object.entries(bandLabels)
      case 'line':
        return Object.entries(lineLabels)
      case 'channel':
        return Object.entries(channelLabels)
      case 'anchor':
        return Object.entries(anchorLabels)
      case 'source':
        return priceSources.map((source) => [source, sourceLabels[source]])
      default:
        return []
    }
  }
</script>

{#snippet refEditor(ref: IndicatorRef, change: (next: IndicatorRef) => void)}
  <span class="ref-params">
    {#each refParams[ref.id] as param (param)}
      {#if param === 'period' && !(ref.id === 'vwap' && ref.anchor === 'session')}
        <label class="param" title="Lookback period in bars">
          <span>period</span>
          <input
            type="number"
            min="1"
            step="1"
            value={ref.period ?? ''}
            oninput={(event) => patchRef(ref, change, { period: Math.max(1, intValue(event, ref.period ?? 1)) })}
          />
        </label>
      {:else if param === 'period' && ref.id === 'vwap'}
        <!-- Rolling VWAP period is only meaningful with the rolling anchor. -->
      {:else if param === 'source' && ref.id !== 'price'}
        <label class="param">
          <span>source</span>
          <select
            value={ref.source ?? 'close'}
            onchange={(event) => patchRef(ref, change, { source: event.currentTarget.value as IndicatorRef['source'] })}
          >
            {#each priceSources as source (source)}<option value={source}>{sourceLabels[source]}</option>{/each}
          </select>
        </label>
      {:else if param === 'source'}
        <label class="param">
          <span>source</span>
          <select
            value={ref.source ?? 'close'}
            onchange={(event) => patchRef(ref, change, { source: event.currentTarget.value as IndicatorRef['source'] })}
          >
            {#each priceSources as source (source)}<option value={source}>{sourceLabels[source]}</option>{/each}
          </select>
        </label>
      {:else if param === 'fast'}
        <label class="param">
          <span>fast</span>
          <input
            type="number"
            min="1"
            step="1"
            value={ref.fast ?? 12}
            oninput={(event) => patchRef(ref, change, { fast: Math.max(1, intValue(event, ref.fast ?? 12)) })}
          />
        </label>
      {:else if param === 'slow'}
        <label class="param">
          <span>slow</span>
          <input
            type="number"
            min="1"
            step="1"
            value={ref.slow ?? 26}
            oninput={(event) => patchRef(ref, change, { slow: Math.max(1, intValue(event, ref.slow ?? 26)) })}
          />
        </label>
      {:else if param === 'signal'}
        <label class="param">
          <span>signal</span>
          <input
            type="number"
            min="1"
            step="1"
            value={ref.signal ?? 9}
            oninput={(event) => patchRef(ref, change, { signal: Math.max(1, intValue(event, ref.signal ?? 9)) })}
          />
        </label>
      {:else if param === 'multiplier'}
        <label class="param">
          <span>×</span>
          <input
            type="number"
            min="0.1"
            step="0.1"
            value={ref.multiplier ?? 2}
            oninput={(event) => {
              const value = Number(event.currentTarget.value)
              if (Number.isFinite(value) && value > 0) patchRef(ref, change, { multiplier: value })
            }}
          />
        </label>
      {:else if param === 'band' || param === 'line' || param === 'channel' || param === 'anchor'}
        <label class="param">
          <span>{param}</span>
          <select
            value={String(ref[param] ?? refOptionsFor(param)[0]?.[0] ?? '')}
            onchange={(event) =>
              patchRef(ref, change, { [param]: event.currentTarget.value } as Partial<IndicatorRef>)}
          >
            {#each refOptionsFor(param) as [value, label] (value)}<option {value}>{label}</option>{/each}
          </select>
        </label>
      {/if}
    {/each}
    {#if ref.id === 'vwap' && ref.anchor === 'rolling'}
      <label class="param">
        <span>period</span>
        <input
          type="number"
          min="1"
          step="1"
          value={ref.period ?? 20}
          oninput={(event) => patchRef(ref, change, { period: Math.max(1, intValue(event, ref.period ?? 20)) })}
        />
      </label>
    {/if}
  </span>
{/snippet}

{#snippet conditionRow(
  condition: Condition,
  section: RuleSection,
  path: number[],
  index: number,
)}
  <div class="condition" title={describeCondition(condition)}>
    <div class="side left">
      <select
        data-testid="condition-left"
        value={condition.left.id}
        {disabled}
        onchange={(event) => setLeft(section, path, index, event.currentTarget.value)}
      >
        {#each indicatorIds as id (id)}<option value={id}>{indicatorLabels[id]}</option>{/each}
      </select>
      {@render refEditor(condition.left, (ref) => updateCondition(section, path, index, { left: ref }))}
    </div>

    <select
      class="operator"
      data-testid="condition-operator"
      value={condition.operator}
      {disabled}
      onchange={(event) =>
        updateCondition(section, path, index, {
          operator: event.currentTarget.value as Condition['operator'],
        })}
    >
      {#each conditionOperators as operator (operator)}
        <option value={operator}>{operatorLabels[operator]}</option>
      {/each}
    </select>

    {#if condition.operator !== 'rising' && condition.operator !== 'falling'}
      <div class="side right">
        <select
          class="right-mode"
          value={condition.right ? 'indicator' : 'value'}
          {disabled}
          onchange={(event) => setRightMode(section, path, index, event.currentTarget.value)}
        >
          <option value="value">value</option>
          <option value="indicator">indicator</option>
        </select>
        {#if condition.right}
          <select
            value={condition.right.id}
            {disabled}
            onchange={(event) => setRightIndicator(section, path, index, event.currentTarget.value)}
          >
            {#each indicatorIds as id (id)}<option value={id}>{indicatorLabels[id]}</option>{/each}
          </select>
          {@render refEditor(condition.right, (ref) => updateCondition(section, path, index, { right: ref }))}
        {:else}
          <input
            class="constant"
            data-testid="condition-right-value"
            type="number"
            step="any"
            value={condition.value ?? 0}
            {disabled}
            oninput={(event) => {
              const value = Number(event.currentTarget.value)
              if (Number.isFinite(value)) updateCondition(section, path, index, { value })
            }}
          />
        {/if}
      </div>
    {:else}
      <span class="side note">direction of {indicatorLabels[condition.left.id]} at each bar</span>
    {/if}

    <button
      class="remove"
      data-testid="strategy-remove-condition"
      aria-label="Remove condition"
      title="Remove condition"
      {disabled}
      onclick={() => removeCondition(section, path, index)}
    >
      ×
    </button>
  </div>
{/snippet}

{#snippet groupEditor(
  section: RuleSection,
  path: number[],
  group: ConditionGroup,
  depth: number,
)}
  <div class="group" class:top={depth === 0} class:empty={depth > 0 && (group.conditions ?? []).length === 0 && (group.groups ?? []).length === 0}>
    <div class="group-head">
      <span class="group-title">
        {depth === 0 ? (section === 'entry' ? 'Entry' : 'Exit') : 'Nested group'}
      </span>
      <span class="group-count">{(group.conditions ?? []).length} condition{(group.conditions ?? []).length === 1 ? '' : 's'}</span>
      <select
        class="logic"
        data-testid="strategy-logic"
        value={group.logic}
        {disabled}
        onchange={(event) => setLogic(section, path, event.currentTarget.value as ConditionGroup['logic'])}
      >
        <option value="all">ALL (AND)</option>
        <option value="any">ANY (OR)</option>
      </select>
      <span class="spacer"></span>
      <button
        class="ghost"
        data-testid="strategy-add-condition"
        {disabled}
        onclick={() => addCondition(section, path)}
      >
        + condition
      </button>
      {#if depth === 0}
        <button
          class="ghost"
          data-testid="strategy-add-group"
          {disabled}
          onclick={() => addGroup(section, path)}
        >
          + group
        </button>
      {:else if depth < maxDepth}
        <button
          class="ghost"
          data-testid="strategy-add-group-nested"
          {disabled}
          onclick={() => addGroup(section, path)}
        >
          + nested group
        </button>
      {/if}
      {#if depth > 0}
        <button
          class="ghost danger"
          {disabled}
          onclick={() => removeGroup(section, path.slice(0, -1), path[path.length - 1])}
        >
          remove group
        </button>
      {/if}
    </div>

    {#each group.conditions ?? [] as condition, index (condition.id)}
      {@render conditionRow(condition, section, path, index)}
    {/each}

    {#if (group.conditions ?? []).length === 0 && (group.groups ?? []).length === 0}
      {#if (section === 'entry' || section === 'shortEntry') && depth === 0}
        <p class="flag">Empty entry group — add a condition before running.</p>
      {:else if (section === 'exit' || section === 'shortExit') && depth === 0}
        <p class="hint">No signal exit: positions close on the stop, target or the end of the data.</p>
      {:else}
        <p class="flag">Empty group — add a condition or remove it.</p>
      {/if}
    {/if}

    {#each group.groups ?? [] as nested, index (index)}
      <div class="nested-group">
        {@render groupEditor(section, [...path, index], nested, depth + 1)}
      </div>
    {/each}
  </div>
{/snippet}

<div class="builder" data-testid="strategy-builder">
  <div class="row name-row">
    <label class="field grow">
      <span>Strategy name</span>
      <input
        data-testid="strategy-name"
        type="text"
        value={config.name}
        {disabled}
        oninput={(event) => emit({ name: event.currentTarget.value })}
      />
      {#if validation.fields.name}<b class="error">{validation.fields.name}</b>{/if}
    </label>
    <label class="field">
      <span>Direction</span>
      <select
        data-testid="strategy-direction"
        value={config.direction}
        {disabled}
        onchange={(event) => emit({ direction: event.currentTarget.value as StrategyConfig['direction'] })}
      >
        {#each Object.entries(directionLabels) as [value, label] (value)}
          <option {value} disabled={spot && value !== 'long'}>{label}</option>
        {/each}
      </select>
    </label>
  </div>

  {#if config.direction === 'both' && !spot}
    <label class="field">
      <span>Opposite signal</span>
      <select value={config.reversal ?? 'flat'} {disabled}
        onchange={(event) => emit({ reversal: event.currentTarget.value as StrategyConfig['reversal'] })}>
        <option value="flat">Require an exit before entry</option>
        <option value="reverse">Reverse at the next open</option>
      </select>
    </label>
  {/if}
  <label class="field notes">
    <span>Notes</span>
    <textarea
      rows="2"
      value={config.notes}
      {disabled}
      placeholder="Why does this strategy work? What data does it need?"
      oninput={(event) => emit({ notes: event.currentTarget.value })}
    ></textarea>
  </label>

  <div class="row grid-4">
    <label class="field">
      <span>Warmup (bars)</span>
      <input
        data-testid="strategy-warmup"
        type="number"
        min="0"
        max={maxWarmup}
        step="1"
        value={config.warmup}
        {disabled}
        oninput={(event) => emit({ warmup: Math.max(0, Math.min(maxWarmup, intValue(event, config.warmup))) })}
      />
      {#if validation.fields.warmup}<b class="error">{validation.fields.warmup}</b>{/if}
    </label>
    <label class="field">
      <span>Position sizing</span>
      <select
        data-testid="strategy-sizing-mode"
        value={config.positionSizing.mode}
        {disabled}
        onchange={(event) =>
          emit({ positionSizing: { ...config.positionSizing, mode: event.currentTarget.value as StrategyConfig['positionSizing']['mode'] } })}
      >
        {#each sizingModes as mode (mode)}<option value={mode}>{sizingLabels[mode]}</option>{/each}
      </select>
    </label>
    <label class="field">
      <span>{config.positionSizing.mode === 'percentEquity' ? 'Size (% equity)' : config.positionSizing.mode === 'fixedQty' ? 'Size (base qty)' : 'Size (quote notional)'}</span>
      <input
        data-testid="strategy-sizing-value"
        type="number"
        min="0"
        step="any"
        value={config.positionSizing.value}
        {disabled}
        oninput={(event) => {
          const value = Number(event.currentTarget.value)
          if (Number.isFinite(value) && value > 0)
            emit({ positionSizing: { ...config.positionSizing, value } })
        }}
      />
      {#if validation.fields.positionSizing}<b class="error">{validation.fields.positionSizing}</b>{/if}
    </label>
    <label class="field">
      <span>Leverage (×)</span>
      <input
        data-testid="strategy-leverage"
        type="number"
        min="1"
        max={leverageCap}
        step="1"
        value={spot ? 1 : config.leverage}
        {disabled}
        oninput={(event) =>
          emit({ leverage: Math.max(1, Math.min(leverageCap, intValue(event, config.leverage))) })}
      />
      {#if spot}
        <em class="hint">Spot markets always use 1×.</em>
      {/if}
      {#if validation.fields.leverage}<b class="error">{validation.fields.leverage}</b>{/if}
    </label>
  </div>

  <div class="row grid-4">
    <label class="field">
      <span>Stop loss</span>
      <input
        class="risk stop"
        class:active={dangerStyle}
        data-testid="strategy-stop-loss"
        type="number"
        min="0"
        max="100"
        step="0.1"
        placeholder="off"
        value={config.stopLossPct ?? ''}
        {disabled}
        oninput={(event) => emit({ stopLossPct: optionalNumber(event) })}
      />
      <em class="hint">% of entry price · 0 / empty = off</em>
    </label>
    <label class="field">
      <span>Take profit</span>
      <input
        class="risk target"
        class:active={targetStyle}
        data-testid="strategy-take-profit"
        type="number"
        min="0"
        max="1000"
        step="0.1"
        placeholder="off"
        value={config.takeProfitPct ?? ''}
        {disabled}
        oninput={(event) => emit({ takeProfitPct: optionalNumber(event) })}
      />
      <em class="hint">% of entry price · 0 / empty = off</em>
    </label>
    <label class="field">
      <span>Max positions</span>
      <input
        data-testid="strategy-max-positions"
        type="number"
        min="1"
        step="1"
        value={config.maxPositions}
        {disabled}
        oninput={(event) => emit({ maxPositions: Math.max(1, intValue(event, config.maxPositions)) })}
      />
      <em class="hint">One position per instrument is simulated.</em>
    </label>
    <label class="field">
      <span>Session filter</span>
      <select
        data-testid="strategy-session"
        value={config.session?.mode ?? 'any'}
        {disabled}
        onchange={(event) =>
          emit({
            session: {
              ...(config.session ?? {}),
              mode: event.currentTarget.value as SessionFilter['mode'],
            },
          })}
      >
        {#each Object.entries(sessionModeLabels) as [value, label] (value)}
          <option {value}>{label}</option>
        {/each}
      </select>
    </label>
  </div>

  {#if config.session?.mode === 'weekdays'}
    <div class="session">
      <span class="session-label">Trading weekdays (UTC)</span>
      {#each weekdayLabels as label, day (label)}
        <label class="weekday">
          <input
            type="checkbox"
            checked={(config.session?.weekdays ?? []).includes(day)}
            {disabled}
            onchange={() => toggleWeekday(day)}
          />
          <span>{label}</span>
        </label>
      {/each}
      <em class="hint">An empty list means every weekday is allowed.</em>
    </div>
  {:else if config.session?.mode === 'custom'}
    <div class="session">
      <label class="field compact">
        <span>Start (UTC min)</span>
        <input
          type="number"
          min="0"
          max="1439"
          step="1"
          value={sessionStart(config.session)}
          {disabled}
          oninput={(event) =>
            patchSession({ startMinute: Math.max(0, Math.min(1439, intValue(event, sessionStart(config.session)))) })}
        />
      </label>
      <label class="field compact">
        <span>End (UTC min)</span>
        <input
          type="number"
          min="0"
          max="1439"
          step="1"
          value={sessionEnd(config.session)}
          {disabled}
          oninput={(event) =>
            patchSession({ endMinute: Math.max(0, Math.min(1439, intValue(event, sessionEnd(config.session)))) })}
        />
      </label>
      <em class="hint">Inclusive UTC minutes after midnight; a start after the end crosses midnight.</em>
    </div>
  {/if}

  {#if validation.fields.stops}<b class="error block">{validation.fields.stops}</b>{/if}
  {#if validation.fields.session}<b class="error block">{validation.fields.session}</b>{/if}

  <section class="groups">
    <header class="section-head">
      <h3>{config.direction === 'both' ? 'Long entry conditions' : 'Entry conditions'}</h3>
      <p class="summary">{entrySummary}</p>
    </header>
    {@render groupEditor('entry', [], config.entry, 0)}
    {#if validation.fields.entry}<b class="error block">{validation.fields.entry}</b>{/if}
  </section>

  <section class="groups">
    <header class="section-head">
      <h3>{config.direction === 'both' ? 'Long exit conditions' : 'Exit conditions'}</h3>
      <p class="summary">{exitSummary}</p>
    </header>
    {@render groupEditor('exit', [], config.exit, 0)}
    {#if validation.fields.exit}<b class="error block">{validation.fields.exit}</b>{/if}
  </section>

  {#if config.direction === 'both' && !spot}
    {#each (['shortEntry', 'shortExit'] as const) as section}
      <section class="groups">
        <header class="section-head"><h3>{section === 'shortEntry' ? 'Short entry conditions' : 'Short exit conditions'}</h3></header>
        {@render groupEditor(section, [], config[section] ?? emptyRules, 0)}
      </section>
    {/each}
  {/if}
  {#if hasErrors}
    <div class="validation" role="alert">
      <strong>Fix before running</strong>
      <ul>
        {#each validation.errors as error, index (index)}<li>{error}</li>{/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .builder {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
    font-size: 12px;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: flex-start;
    min-width: 0;
    flex-wrap: wrap;
  }
  .row.grid-4 {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    min-width: 0;
    flex: 0 1 150px;
  }
  .field.grow {
    flex: 1 1 220px;
  }
  .field span {
    color: var(--dim);
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }
  input,
  select,
  textarea {
    width: 100%;
    min-width: 0;
    box-sizing: border-box;
    padding: 4px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
    color: inherit;
    font: 12px var(--mono);
    font-variant-numeric: tabular-nums;
  }
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 1px solid var(--purple);
    border-color: var(--purple);
  }
  input:disabled,
  select:disabled,
  textarea:disabled,
  button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  textarea {
    resize: vertical;
    min-height: 34px;
    font-family: inherit;
  }
  .field.notes {
    flex: 1 1 auto;
  }
  .error {
    color: var(--down);
    font: 10px var(--mono);
  }
  .error.block {
    display: block;
    margin-top: 4px;
  }
  .hint {
    color: var(--dim);
    font: 9.5px var(--mono);
    font-style: normal;
  }
  .risk.active {
    border-color: color-mix(in srgb, var(--purple) 55%, var(--edge));
  }
  .risk.stop.active {
    border-color: color-mix(in srgb, var(--down) 55%, var(--edge));
  }
  .risk.target.active {
    border-color: color-mix(in srgb, var(--up) 55%, var(--edge));
  }
  .session {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
    padding: 7px 8px;
    border: 1px dashed var(--edge);
    border-radius: 4px;
  }
  .session-label {
    color: var(--dim);
    font-size: 9.5px;
    text-transform: uppercase;
    letter-spacing: 0.4px;
  }
  .weekday {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--muted);
    font: 11px var(--mono);
  }
  .weekday input {
    width: auto;
    accent-color: var(--purple);
  }
  .field.compact {
    flex: 0 0 110px;
  }
  .groups {
    min-width: 0;
  }
  .section-head {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-bottom: 5px;
  }
  .section-head h3 {
    margin: 0;
    font-size: 12px;
    font-weight: 600;
    letter-spacing: -0.1px;
  }
  .summary {
    margin: 0;
    color: var(--purple);
    font: 10.5px var(--mono);
    overflow-wrap: anywhere;
  }
  .group {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 6px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    background: var(--panel);
  }
  .group.top {
    background: transparent;
  }
  .group.empty {
    border-color: color-mix(in srgb, var(--down) 45%, var(--edge));
  }
  .group-head {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }
  .group-title {
    color: var(--muted);
    font: 10px var(--mono);
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }
  .group-count {
    color: var(--dim);
    font: 9.5px var(--mono);
  }
  .logic {
    width: auto;
    min-width: 90px;
    flex: 0 0 auto;
  }
  .spacer {
    flex: 1 1 auto;
  }
  .ghost {
    padding: 2px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: transparent;
    color: var(--muted);
    font: 10px var(--mono);
  }
  .ghost:hover:not(:disabled) {
    color: var(--purple);
    border-color: var(--purple);
  }
  .ghost.danger:hover:not(:disabled) {
    color: var(--down);
    border-color: var(--down);
  }
  .condition {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    min-width: 0;
    padding: 5px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
  }
  .side {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .side.left {
    flex: 1 1 300px;
  }
  .side.right {
    flex: 1 1 260px;
  }
  .side.note {
    flex: 1 1 200px;
    color: var(--dim);
    font: 10px var(--mono);
  }
  .side > select {
    width: auto;
    flex: 0 0 auto;
    min-width: 88px;
  }
  .side .right-mode {
    min-width: 68px;
    color: var(--dim);
  }
  .constant {
    width: 88px;
    flex: 0 0 auto;
  }
  .operator {
    width: auto;
    flex: 0 0 auto;
    min-width: 108px;
    color: var(--purple);
  }
  .ref-params {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    min-width: 0;
  }
  .param {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .param span {
    color: var(--dim);
    font: 9.5px var(--mono);
  }
  .param input {
    width: 52px;
  }
  .param select {
    width: auto;
    max-width: 96px;
  }
  .remove {
    flex: 0 0 auto;
    width: 22px;
    height: 24px;
    padding: 0;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: transparent;
    color: var(--dim);
    font-size: 14px;
    line-height: 1;
  }
  .remove:hover:not(:disabled) {
    color: var(--down);
    border-color: var(--down);
  }
  .nested-group {
    margin-left: 8px;
    padding-left: 8px;
    border-left: 1px solid var(--edge);
  }
  .flag {
    margin: 0;
    color: var(--down);
    font: 10px var(--mono);
  }
  .validation {
    padding: 7px 9px;
    border: 1px solid color-mix(in srgb, var(--down) 45%, var(--edge));
    border-radius: 4px;
    background: color-mix(in srgb, var(--down) 8%, transparent);
    color: var(--down);
    font-size: 11px;
  }
  .validation strong {
    font-weight: 600;
    font-size: 11px;
  }
  .validation ul {
    margin: 4px 0 0;
    padding-left: 18px;
    line-height: 1.45;
  }
  @media (max-width: 720px) {
    .row.grid-4 {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .builder {
      font-size: 12px;
    }
  }
  @media (max-width: 460px) {
    .row.grid-4 {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
