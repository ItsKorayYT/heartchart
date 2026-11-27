<script lang="ts">
  import { onDestroy } from 'svelte'
  import {
    combinations,
    objectives,
    parametersFor,
    planSearch,
    rangeValues,
    rankTrials,
    score,
    type Axis,
    type Objective,
    type Parameter,
    type ParameterValue,
    type SearchSpec,
    type Trial,
    type WalkSpec,
  } from '../../lib/backtest/optimizer'
  import { ResearchClient, type ResearchProgress } from '../../lib/backtest/research-client'
  import {
    researchKey,
    researchRecord,
    setupKey,
    validResearchRecord,
    validResearchSetup,
    type ResearchRecord,
    type ResearchSetup,
  } from '../../lib/backtest/research-store'
  import type { BacktestOptions } from '../../lib/backtest/types'
  import { download, prefix, read } from '../../lib/storage'
  import ResultChart from './ResultChart.svelte'

  let {
    options,
    prepare,
    apply,
    back,
  }: {
    options?: BacktestOptions
    prepare: (signal: AbortSignal) => Promise<BacktestOptions | undefined>
    apply: (values: Record<string, ParameterValue>) => void
    back: () => void
  } = $props()
  type Selection = { id: string; explicit: string; low: string; high: string; step: string }
  const previous = read<unknown>(setupKey, null)
  let selections = $state<Selection[]>(
    validResearchSetup(previous)
      ? previous.search.axes.map((axis) => ({
          id: axis.id,
          explicit: axis.values.join(', '),
          low: '',
          high: '',
          step: '',
        }))
      : [],
  )
  let method = $state<'grid' | 'random'>(validResearchSetup(previous) ? previous.search.method : 'grid')
  let targets = $state<Objective[]>(
    validResearchSetup(previous) ? previous.search.objectives : ['return'],
  )
  let minimumTrades = $state(validResearchSetup(previous) ? previous.search.minimumTrades : 1)
  let samples = $state(validResearchSetup(previous) ? previous.search.samples : 30)
  let seed = $state(validResearchSetup(previous) ? previous.search.seed : 42)
  let concurrency = $state(validResearchSetup(previous) ? previous.concurrency : 2)
  let walkMode = $state(!!(validResearchSetup(previous) && previous.walk))
  let schedule = $state<WalkSpec>(
    validResearchSetup(previous) && previous.walk
      ? { ...previous.walk }
      : { mode: 'rolling', training: 120, testing: 60 },
  )
  const stored = read<unknown>(researchKey, [])
  let archive = $state.raw<ResearchRecord[]>(
    Array.isArray(stored) ? stored.filter(validResearchRecord) : [],
  )
  let report = $state.raw<ResearchRecord>()
  let status = $state('')
  let error = $state('')
  let selected = $state('')
  let busy = $state(false)
  let progress = $state<ResearchProgress>()
  let sort = $state<Objective | 'ranking'>('ranking')
  let showAll = $state(false)
  let filterTrades = $state(0)
  let controller: AbortController | undefined
  const client = new ResearchClient()
  const parameters = $derived(options ? parametersFor(options) : [])
  const definitions = $derived(new Map(parameters.map((parameter) => [parameter.id, parameter])))
  let next = $state('')
  const proposal = $derived.by(() => {
    try {
      if (!options) return { total: 0, message: 'Load market history in the builder.' }
      const config = makeSetup()
      const total = combinations(config.search)
      const planned = planSearch(
        walkMode ? { ...options, bars: options.bars.slice(0, schedule.training) } : options,
        config.search,
      )
      return { config, total, count: planned.length, message: '' }
    } catch (error) {
      return { total: 0, message: error instanceof Error ? error.message : String(error) }
    }
  })
  const ranked = $derived(report?.trials ? rankTrials(report.trials, report.setup.search) : [])
  const visible = $derived.by(() => {
    const base = showAll
      ? [...ranked, ...(report?.trials?.filter((trial) => !ranked.includes(trial)) ?? [])]
      : ranked.slice()
    const filtered = base.filter((trial) =>
      showAll && !trial.metrics ? filterTrades === 0 : (trial.metrics?.totalTrades ?? 0) >= filterTrades,
    )
    return sort === 'ranking'
      ? filtered
      : filtered.sort((a, b) => {
          const target = sort as Objective
          const left = (a.metrics && score(a.metrics, target)) ?? -Infinity
          const right = (b.metrics && score(b.metrics, target)) ?? -Infinity
          return left === right ? a.id - b.id : right > left ? 1 : -1
        })
  })
  const heatmap = $derived.by(() => {
    const [x, y] = report?.setup.search.axes ?? []
    if (!x || !y || x.values.length > 18 || y.values.length > 18) return
    const cells = new Map<string, Trial>()
    for (const trial of ranked) {
      const key = JSON.stringify([trial.values[x.id], trial.values[y.id]])
      if (!cells.has(key)) cells.set(key, trial)
    }
    const returns = [...cells.values()].map((trial) => trial.metrics!.returnPct)
    return {
      x,
      y,
      cells,
      min: returns.length ? Math.min(...returns) : 0,
      max: returns.length ? Math.max(...returns) : 0,
    }
  })

  const outOfSample = $derived.by(() => {
    if (!report?.walk) return
    const walk = report.walk
    const starting = report.options.startingCapital
    let trades = 0
    let tested = 0
    const frequency = new Map<string, Map<ParameterValue, number>>()
    for (const window of walk.windows) {
      if (!window.testing || !window.selected) continue
      tested++
      trades += window.testing.totalTrades
      for (const [id, value] of Object.entries(window.selected.values)) {
        const counts = frequency.get(id) ?? new Map<ParameterValue, number>()
        counts.set(value, (counts.get(value) ?? 0) + 1)
        frequency.set(id, counts)
      }
    }
    const stability = [...frequency].map(([id, counts]) => ({
      id,
      choices: [...counts].sort((a, b) => b[1] - a[1]),
    }))
    return { returnPct: ((walk.endingCapital - starting) / starting) * 100, trades, tested, stability }
  })

  function axisValues(selection: Selection, parameter: Parameter): Axis {
    const raw = selection.explicit.trim()
    const values = raw
      ? raw.split(',').map((item) => {
          const text = item.trim()
          if (typeof parameter.value === 'number') return text ? Number(text) : NaN
          if (typeof parameter.value === 'boolean') {
            if (text !== 'true' && text !== 'false')
              throw Error('Boolean candidates must be true or false.')
            return text === 'true'
          }
          return text
        })
      : (parameter.choices ??
        rangeValues(Number(selection.low), Number(selection.high), Number(selection.step)))
    return { id: parameter.id, values }
  }
  function makeSetup(): ResearchSetup {
    const axes = selections.flatMap((row) => {
      const target = definitions.get(row.id)
      return target ? [axisValues(row, target)] : []
    })
    const search: SearchSpec = {
      axes,
      method,
      objectives: [...targets],
      samples: Number(samples),
      seed: Number(seed),
      minimumTrades: Number(minimumTrades),
    }
    const config = {
      search,
      walk: walkMode ? { ...schedule } : undefined,
      concurrency: Number(concurrency),
    }
    if (!validResearchSetup(config)) throw Error('Select parameters and check the research settings.')
    return config
  }
  function add() {
    const def = definitions.get(next)
    if (!def || selections.some((row) => row.id === def.id)) return
    selections = [
      ...selections,
      {
        id: def.id,
        explicit: def.choices?.join(', ') ?? String(def.value),
        low: '',
        high: '',
        step: '',
      },
    ]
    next = ''
  }
  function persistSetup() {
    try {
      localStorage.setItem(prefix + setupKey, JSON.stringify(makeSetup()))
      status = 'Research setup saved.'
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason)
    }
  }
  async function run() {
    if (busy || !options) return
    error = status = ''
    progress = undefined
    report = undefined
    const abort = new AbortController()
    controller = abort
    busy = true
    try {
      const config = makeSetup()
      status = 'Preparing market data…'
      const input = await prepare(abort.signal)
      if (!input) throw Error('Load current market history first.')
      abort.signal.throwIfAborted()
      status = ''
      if (config.walk) {
        const data = await client.walk(input, config.search, config.walk, (value) => (progress = value))
        report = researchRecord(input, config, data.identity, { walk: data.result })
      } else {
        const data = await client.optimize(
          input,
          config.search,
          config.concurrency,
          (value) => (progress = value),
        )
        report = researchRecord(input, config, data.identity, { trials: data.trials })
      }
      status = 'Research complete.'
    } catch (reason) {
      if (abort.signal.aborted || (reason instanceof DOMException && reason.name === 'AbortError'))
        status = 'Research cancelled.'
      else error = reason instanceof Error ? reason.message : String(reason)
    } finally {
      controller = undefined
      busy = false
    }
  }
  function cancel() {
    controller?.abort()
    client.cancel()
  }
  function saveResult() {
    if (!report) return
    try {
      const items = [report, ...archive.filter((row) => row.id !== report?.id)]
      if (items.length > 50) throw Error('Research storage limit reached.')
      localStorage.setItem(prefix + researchKey, JSON.stringify(items))
      archive = items
      status = 'Result saved to local storage.'
    } catch {
      error = 'Local storage is full. Export the result or remove saved research.'
    }
  }
  function removeSaved() {
    const items = archive.filter((row) => row.id !== selected)
    try {
      localStorage.setItem(prefix + researchKey, JSON.stringify(items))
      archive = items
      selected = ''
    } catch {
      error = 'Could not update saved research.'
    }
  }
  function choose(trial: Record<string, ParameterValue>) {
    try {
      if (
        !report ||
        !options ||
        report.options.config.id !== options.config.id ||
        report.options.script?.version !== options.script?.version
      )
        throw Error('Open the strategy and source version used for this result.')
      apply(trial)
      status = 'Parameters applied to the current tester.'
    } catch (reason) {
      error = reason instanceof Error ? reason.message : String(reason)
    }
  }
  const label = (id: string) => definitions.get(id)?.name ?? id
  const formatted = (value: number | undefined) =>
    value === undefined ? '—' : value === Infinity ? '∞' : value.toFixed(2)
  const labelValues = (values: Record<string, ParameterValue>) =>
    Object.entries(values)
      .map(([key, value]) => label(key) + ' ' + value)
      .join(' · ')
  const date = (timestamp: number) => new Date(timestamp).toISOString().slice(0, 10)
  onDestroy(cancel)
</script>

<section class="research" aria-label="Strategy research">
  <header>
    <div>
      <h3>Strategy research</h3>
      <small
        >{options
          ? options.instrument.display + ' · ' + options.bars.length.toLocaleString() + ' candles'
          : 'Load history to begin.'}</small
      >
    </div>
    <button type="button" onclick={back}>Back to builder</button>
  </header>
  <fieldset disabled={busy || !options}>
    <legend>Candidate search</legend>
    <div class="fields">
      <label
        >Method<select bind:value={method}
          ><option value="grid">Grid search</option><option value="random">Seeded random search</option
          ></select
        ></label
      >
      <label>Minimum trades<input type="number" min="1" bind:value={minimumTrades} /></label>
      {#if method === 'random'}
        <label>Sample size<input type="number" min="1" max="800" bind:value={samples} /></label>
        <label>Random seed<input type="number" step="1" bind:value={seed} /></label>
      {/if}
      {#if !walkMode}<label
          >Worker concurrency<input
            type="number"
            min="1"
            max="4"
            step="1"
            bind:value={concurrency}
          /></label
        >{/if}
    </div>
    <div class="objectives" aria-label="Ranking objectives">
      {#each Object.entries(objectives) as [id, title]}
        <label
          ><input
            type="checkbox"
            checked={targets.includes(id as Objective)}
            onchange={(event) => {
              targets = event.currentTarget.checked
                ? [...targets, id as Objective]
                : targets.filter((item) => item !== id)
            }}
          />{title}</label
        >
      {/each}
    </div>
    {#each selections as selection, index (selection.id)}
      {#if definitions.has(selection.id)}
        <div class="axis">
          <strong>{label(selection.id)}</strong>
          <label
            >Candidate values<input
              aria-label={'Candidates for ' + label(selection.id)}
              bind:value={selection.explicit}
              placeholder="Comma-separated values"
            /></label
          >
          {#if !selection.explicit.trim() && typeof definitions.get(selection.id)?.value === 'number'}
            <label>Minimum<input type="number" bind:value={selection.low} /></label>
            <label>Maximum<input type="number" bind:value={selection.high} /></label>
            <label>Step<input type="number" bind:value={selection.step} /></label>
          {/if}
          <button type="button" onclick={() => (selections = selections.filter((_, i) => i !== index))}
            >Remove</button
          >
        </div>
      {/if}
    {/each}
    <div class="inline">
      <label
        >Parameter<select bind:value={next}
          ><option value="">Choose parameter</option>
          {#each parameters.filter((parameter) => !selections.some((entry) => entry.id === parameter.id)) as parameter (parameter.id)}
            <option value={parameter.id}>{parameter.name}</option>
          {/each}
        </select></label
      >
      <button type="button" onclick={add} disabled={!next || selections.length >= 8}
        >Add parameter</button
      >
    </div>
    <label class="check"><input type="checkbox" bind:checked={walkMode} /> Walk-forward testing</label>
    {#if walkMode}
      <div class="fields">
        <label
          >Window mode<select bind:value={schedule.mode}
            ><option value="rolling">Rolling</option><option value="expanding">Expanding</option></select
          ></label
        >
        <label>Training candles<input type="number" min="2" bind:value={schedule.training} /></label>
        <label>Testing candles<input type="number" min="2" bind:value={schedule.testing} /></label>
      </div>
      <p>
        Each test window starts flat and uses the prior training candles for warmup. Searching many rules
        can overfit the training data.
      </p>
    {/if}
  </fieldset>
  <div class="inline run-actions">
    <button type="button" class="primary" disabled={busy || !proposal.config} onclick={() => void run()}
      >{walkMode ? 'Run walk-forward' : 'Run optimization'}</button
    >
    <button type="button" disabled={busy || !proposal.config} onclick={persistSetup}>Save setup</button>
    {#if busy}<button type="button" onclick={cancel}>Cancel research</button>{/if}
    <small
      >{proposal.config
        ? proposal.total.toLocaleString() + ' combinations · ' + proposal.count + ' candidates'
        : proposal.message}</small
    >
  </div>
  {#if busy && progress}<div class="progress" role="status">
      <progress value={progress.completed} max={progress.total || 1}></progress>
      <span>{progress.completed} / {progress.total}</span>
      {#if progress.estimateMs !== undefined}<small
          >Estimated remaining {(progress.estimateMs / 1000).toFixed(1)} s</small
        >{/if}
    </div>{/if}
  {#if status}<p role="status">{status}</p>{/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if archive.length}
    <div class="inline saved">
      <label
        >Saved research<select
          bind:value={selected}
          disabled={busy}
          onchange={() => {
            report = archive.find((record) => record.id === selected)
          }}
        >
          <option value="">Select saved result</option>
          {#each archive as row (row.id)}<option value={row.id}
              >{row.name} · {row.walk ? 'Walk-forward' : 'Optimization'} · {new Date(
                row.created,
              ).toLocaleString()}</option
            >{/each}
        </select></label
      >
      {#if selected}<button type="button" onclick={removeSaved} disabled={busy}
          >Delete saved result</button
        >{/if}
    </div>
  {/if}
  {#if report}
    <header>
      <div>
        <h3>{report.walk ? 'Out-of-sample results' : 'Optimization results'}</h3>
        <small
          >{report.identity.market} · {report.identity.interval} · Simulation v{report.identity.engine} · Data
          {report.identity.digest.slice(0, 12)}</small
        >
      </div>
      <div class="inline">
        <button type="button" onclick={saveResult}>Save research result</button>
        <button type="button" onclick={() => download('heartchart-research.json', report).catch((failure) => {
          error = String(failure)
        })}
          >Export JSON</button
        >
      </div>
    </header>
    {#if report.trials}
      <div class="inline">
        <label
          >Sort by<select bind:value={sort}
            ><option value="ranking">Combined ranking</option>
            {#each Object.entries(objectives) as [id, title]}<option value={id}>{title}</option>{/each}
          </select></label
        >
        <label>Trade filter<input type="number" min="0" bind:value={filterTrades} /></label>
        <label class="check"
          ><input type="checkbox" bind:checked={showAll} /> Include unranked trials</label
        >
        <small>{ranked.length} ranked of {report.trials.length}</small>
      </div>
      {#if !ranked.length}<p>No candidates met the ranking criteria.</p>{/if}
      <div class="table-wrap">
        <table aria-label="Optimization trials">
          <thead
            ><tr
              ><th>Parameters</th><th>Return %</th><th>Drawdown %</th><th>Trades</th><th
                >Profit factor</th
              ><th></th></tr
            ></thead
          >
          <tbody
            >{#each visible as trial (trial.id)}
              <tr
                ><td
                  >{labelValues(trial.values)}{#if trial.error}<small>{trial.error}</small>{/if}</td
                >
                <td>{formatted(trial.metrics?.returnPct)}</td><td
                  >{formatted(trial.metrics?.maxDrawdownPct)}</td
                >
                <td>{trial.metrics?.totalTrades ?? '—'}</td><td
                  >{formatted(trial.metrics && score(trial.metrics, 'profitFactor'))}</td
                >
                <td
                  ><button type="button" disabled={!trial.metrics} onclick={() => choose(trial.values)}
                    >Apply parameters</button
                  ></td
                ></tr
              >
            {/each}</tbody
          >
        </table>
      </div>
      {#if heatmap?.cells.size}
        <h4>Parameter sensitivity</h4>
        <p>
          {label(heatmap.y.id)} by {label(heatmap.x.id)}. Cells show net return for the highest-ranked
          candidate at each pair.
        </p>
        <div class="table-wrap">
          <table class="heat" aria-label="Two-parameter sensitivity heatmap">
            <thead
              ><tr
                ><th>{label(heatmap.y.id)}</th>{#each heatmap.x.values as x}<th>{String(x)}</th
                  >{/each}</tr
              ></thead
            >
            <tbody
              >{#each heatmap.y.values as y}
                <tr
                  ><th>{String(y)}</th>{#each heatmap.x.values as x}
                    {@const trial = heatmap.cells.get(JSON.stringify([x, y]))}
                    {@const result = trial?.metrics?.returnPct}
                    <td
                      style:--weight={result === undefined
                        ? '0%'
                        : 12 + (60 * (result - heatmap.min)) / (heatmap.max - heatmap.min || 1) + '%'}
                    >
                      {#if trial}<button
                          type="button"
                          title={labelValues(trial.values)}
                          onclick={() => choose(trial.values)}>{formatted(result)}%</button
                        >{:else}—{/if}
                    </td>
                  {/each}</tr
                >
              {/each}</tbody
            >
          </table>
        </div>
      {/if}
    {:else if report.walk && outOfSample}
      <div class="walk-summary">
        <strong>{formatted(report.walk.endingCapital)} {report.options.currency}</strong><small
          >Ending out-of-sample capital</small
        >
        {#if outOfSample.tested}
          <small>{formatted(outOfSample.returnPct)}% net return</small>
          {#if report.walk.maxDrawdownPct !== undefined}
            <small>{formatted(report.walk.maxDrawdownPct)}% max drawdown</small>
          {/if}
          <small>{outOfSample.trades} trades across {outOfSample.tested} tested windows</small>
        {/if}
        {#if report.walk.efficiency !== undefined}<small
            >Walk-forward efficiency {(report.walk.efficiency * 100).toFixed(2)}%</small
          >{/if}
      </div>
      {#if report.walk.equity.length}<ResultChart
          points={report.walk.equity.map((point) => ({ time: point.time, value: point.equity }))}
          ariaLabel="Combined out-of-sample equity"
          tone="equity"
        />{/if}
      <div class="table-wrap">
        <table aria-label="Walk-forward windows">
          <thead
            ><tr>
              <th>Training range</th><th>Unseen test range</th><th>Selected parameters</th><th
                >Training %</th
              ><th>Test %</th><th>Test trades</th>
            </tr></thead
          ><tbody
            >{#each report.walk.windows as window}
              <tr
                ><td>{date(window.from)} – {date(window.trainingTo)}</td><td
                  >{date(window.testFrom)} – {date(window.to)}</td
                >
                <td
                  >{window.selected ? labelValues(window.selected.values) : 'No qualified candidate'}</td
                >
                <td>{formatted(window.training?.returnPct)}</td><td
                  >{formatted(window.testing?.returnPct)}</td
                >
                <td>{window.testing?.totalTrades ?? '—'}</td></tr
              >
            {/each}</tbody
          >
        </table>
      </div>
      {#if outOfSample.stability.length}
        <details>
          <summary>Parameter stability</summary>
          <div class="table-wrap">
            <table aria-label="Walk-forward parameter selections">
              <thead><tr><th>Parameter</th><th>Selected value</th><th>Windows</th></tr></thead>
              <tbody>
                {#each outOfSample.stability as parameter (parameter.id)}
                  {#each parameter.choices as [value, count] (value)}
                    <tr><td>{label(parameter.id)}</td><td>{String(value)}</td><td>{count} of {outOfSample.tested}</td></tr>
                  {/each}
                {/each}
              </tbody>
            </table>
          </div>
        </details>
      {/if}
    {/if}
  {/if}
</section>

<style>
  .research {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-content: start;
    gap: 12px;
    max-height: 73dvh;
    overflow: auto;
    padding: 16px;
  }
  header,
  .inline,
  .fields,
  .objectives,
  .axis,
  .progress,
  .walk-summary {
    display: flex;
    gap: 8px;
    align-items: center;
    flex-wrap: wrap;
  }
  header {
    justify-content: space-between;
  }
  header h3,
  h4,
  p {
    margin: 0;
  }
  small,
  p {
    color: var(--muted);
  }
  header small,
  td small {
    display: block;
    margin-top: 3px;
  }
  fieldset {
    min-width: 0;
    border: 1px solid var(--edge);
    border-radius: 7px;
    padding: 10px;
    display: grid;
    gap: 9px;
  }
  legend {
    font-weight: 650;
    padding: 0 5px;
  }
  label {
    display: grid;
    gap: 3px;
    color: var(--muted);
  }
  label.check,
  .objectives label {
    display: flex;
    gap: 4px;
    align-items: center;
  }
  input:not([type='checkbox']),
  select,
  button {
    padding: 5px 8px;
    min-height: 30px;
    border-radius: 5px;
    border: 1px solid var(--edge);
  }
  input[type='number'] {
    width: 95px;
  }
  select {
    max-width: min(300px, 75vw);
  }
  .axis {
    padding: 7px;
    background: var(--layer);
    border-radius: 5px;
    align-items: end;
  }
  .axis strong {
    min-width: 100px;
    align-self: center;
  }
  .run-actions .primary {
    color: #181122;
    background: var(--user-accent, var(--purple));
    font-weight: 650;
  }
  button:disabled {
    opacity: 0.5;
  }
  .error {
    color: var(--down);
  }
  progress {
    width: min(260px, 65vw);
    accent-color: var(--purple);
  }
  .table-wrap {
    overflow: auto;
    border: 1px solid var(--edge);
    border-radius: 6px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    text-align: left;
    min-width: 485px;
  }
  td,
  th {
    padding: 6px 8px;
    border-bottom: 1px solid var(--edge);
  }
  th {
    background: var(--layer);
    white-space: nowrap;
  }
  .heat td {
    background: color-mix(in srgb, var(--purple) var(--weight), transparent);
    text-align: center;
  }
  .heat button {
    background: transparent;
    padding-inline: 4px;
  }
  @media (max-width: 700px) {
    .research {
      padding: 10px;
    }
    .axis strong {
      width: 100%;
    }
  }
</style>
