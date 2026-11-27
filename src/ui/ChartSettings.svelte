<script lang="ts">
  import {
    ChartCandlestick,
    ChartNoAxesCombined,
    Palette,
    Ruler,
    Radio,
    Bookmark,
    Check,
    Download,
    Upload,
    Save,
    RotateCcw,
  } from '@lucide/svelte'
  import {
    defaultAppearance,
    themeColors,
    parseAppearance,
    type Appearance,
  } from '../lib/studies'
  import {
    chartTypeLabels,
    defaultCharting,
    emptyCapabilities,
    capabilityNote,
    sourcePriceLabels,
    type ChartingSettings,
    type ChartType,
    type SourcePrice,
  } from '../lib/charting/types'
  import { chartTypeOptions, parseCharting } from '../lib/charting/settings'
  import { read, save, download } from '../lib/storage'
  let {
    value,
    update,
    fit,
    charting = defaultCharting,
    updateCharting,
  }: {
    value: Appearance
    update: (a: Appearance) => void
    fit: () => void
    charting?: ChartingSettings
    updateCharting?: (value: ChartingSettings) => void
  } = $props()
  const groups = [
    ['Chart type', ChartNoAxesCombined],
    ['Symbol', ChartCandlestick],
    ['Appearance', Palette],
    ['Scales & time', Ruler],
    ['Market data', Radio],
    ['Presets', Bookmark],
  ] as const
  const fields: Record<
    string,
    [keyof Appearance, string, (string | number)[]?][]
  > = {
    Symbol: [
      ['up', 'Bullish candle'],
      ['down', 'Bearish candle'],
      ['upBorder', 'Bullish border'],
      ['downBorder', 'Bearish border'],
      ['upWick', 'Bullish wick'],
      ['downWick', 'Bearish wick'],
      ['priceLine', 'Last traded price line'],
      ['previousClose', 'Previous-day reference price'],
      ['ohlc', 'OHLC values'],
      ['countdown', 'Candle countdown'],
      ['volume', 'Volume pane'],
      ['marketInfo', 'Market overview'],
    ],
    Appearance: [
      ['theme', 'Chart theme', ['dark', 'light']],
      ['background', 'Chart background'],
      ['grid', 'Grid lines'],
      ['horizontalGrid', 'Horizontal grid'],
      ['verticalGrid', 'Vertical grid'],
      ['gridColor', 'Grid color'],
      ['crosshair', 'Crosshair'],
      ['crossColor', 'Crosshair color'],
      ['crossStyle', 'Crosshair style', ['solid', 'dashed']],
      ['axisColor', 'Axis text'],
      ['fontSize', 'Axis font size', [9, 10, 11, 12, 13, 14, 15, 16, 17, 18]],
      ['priceLabel', 'Traded price label'],
      ['labelColor', 'Price label text'],
      ['watermark', 'Market watermark'],
      ['indicatorLabels', 'Indicator labels'],
      ['topMargin', 'Top margin (%)'],
      ['bottomMargin', 'Bottom margin (%)'],
    ],
    'Scales & time': [
      ['candleSpacing', 'Candle spacing (px)', [4, 6, 8, 9, 12, 16, 24]],
      ['rightSpacing', 'Right margin (px)', [0, 20, 38, 60, 100, 160, 200]],
      ['panelHeight', 'Default study height (px)', [48, 64, 80, 108, 144, 180]],
      ['scale', 'Price scale', ['normal', 'logarithm', 'percentage']],
      ['inverted', 'Invert price scale'],
      ['precision', 'Price decimals', [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8]],
      ['axisSide', 'Price axis position', ['left', 'right']],
      ['timeAxis', 'Show time axis'],
      [
        'zone',
        'Time zone',
        [
          'UTC',
          'local',
          'America/New_York',
          'America/Chicago',
          'Europe/London',
          'Europe/Berlin',
          'Asia/Kolkata',
          'Asia/Tokyo',
          'Australia/Sydney',
        ],
      ],
      ['hour12', '12-hour clock'],
    ],
    'Market data': [
      ['mark', 'Mark price'],
      ['stats', '24-hour statistics'],
      ['funding', 'Funding rate'],
      ['interest', 'Open interest'],
      ['connection', 'Feed status'],
      ['updated', 'Last feed update'],
    ],
  }
  let query = $state('')
  let group = $state('Symbol'),
    name = $state(''),
    message = $state(''),
    presets = $state(read<Record<string, Appearance>>('presets', {})),
    file = $state<HTMLInputElement>()
  function set(k: keyof Appearance, v: unknown) {
    update(
      k === 'theme'
        ? { ...value, ...themeColors(v as Appearance['theme']) }
        : { ...value, [k]: v },
    )
  }
  function setChart(patch: Partial<ChartingSettings>) {
    updateCharting?.(parseCharting({ ...charting, ...patch }))
  }
  function setRenko(patch: Partial<ChartingSettings['renko']>) {
    setChart({ renko: { ...charting.renko, ...patch } })
  }
  function setKagi(patch: Partial<ChartingSettings['kagi']>) {
    setChart({ kagi: { ...charting.kagi, ...patch } })
  }
  function setPointFigure(patch: Partial<ChartingSettings['pointFigure']>) {
    setChart({ pointFigure: { ...charting.pointFigure, ...patch } })
  }
  function setBaseline(patch: Partial<ChartingSettings['baseline']>) {
    setChart({ baseline: { ...charting.baseline, ...patch } })
  }
  const chartNotes = $derived(capabilityNote(emptyCapabilities(charting.type)))
  const sources = Object.keys(sourcePriceLabels) as SourcePrice[]
  async function upload(f?: File) {
    if (!f) return
    try {
      const json = JSON.parse(await f.text())
      if (json.format !== 'heartchart/chart-settings')
        throw Error('Choose a Heartchart chart settings file.')
      update(parseAppearance(json.settings))
      message = 'Settings imported.'
    } catch (e) {
      message = String(e)
    }
    if (file) file.value = ''
  }
</script>

<div class="settings-layout">
  <nav class="category-nav">
    {#each groups as [label, Icon]}<button
        class:active={group === label}
        onclick={() => {
          query = ''
          group = label
          message = ''
        }}><Icon size={15} />{label}</button
      >{/each}
  </nav>
  <section class="settings-page">
    <input
      class="settings-filter"
      type="search"
      aria-label="Find chart setting"
      placeholder="Find a chart setting…"
      bind:value={query}
    />
    <h3>{query.trim() ? 'Matching settings' : group}</h3>
    {#if group === 'Chart type'}
      <p class="setting-hint">
        Transformed representations (Heikin Ashi, Renko, range, Kagi, Point &amp;
        Figure) never replace the raw market series used for execution and
        fills.
      </p>
      <div class="chart-kind-grid">
        {#each chartTypeOptions as option}<button
            type="button"
            class:active={charting.type === option.value}
            data-testid={'chart-type-' + option.value}
            onclick={() => setChart({ type: option.value })}
            ><span>{option.label}</span><small>{option.group}</small></button
          >{/each}
      </div>
      {#if charting.type === 'heikinAshi'}
        <label class="setting-row"
          ><span>Show provisional candle</span><input
            type="checkbox"
            role="switch"
            checked={charting.heikinAshi.provisional}
            onchange={(e) =>
              setChart({ heikinAshi: { provisional: e.currentTarget.checked } })}
          /></label
        >
      {:else if charting.type === 'renko'}
        <label class="setting-row"><span>Brick sizing</span><select
            value={charting.renko.sizing}
            onchange={(e) =>
              setRenko({ sizing: e.currentTarget.value as 'fixed' | 'atr' | 'percent' })}
          ><option value="fixed">Fixed price</option><option value="atr">ATR (frozen)</option
            ><option value="percent">Percent of first price</option></select
          ></label
        >
        {#if charting.renko.sizing === 'fixed'}<label class="setting-row"
            ><span>Brick size</span><input
              type="number"
              min="0"
              step="any"
              value={charting.renko.brickSize}
              onchange={(e) => setRenko({ brickSize: Math.max(0, +e.currentTarget.value) })}
            /></label
          >{:else if charting.renko.sizing === 'atr'}<label class="setting-row"
            ><span>ATR period</span><input
              type="number"
              min="2"
              max="200"
              value={charting.renko.atrPeriod}
              onchange={(e) => setRenko({ atrPeriod: Math.round(+e.currentTarget.value) })}
            /></label
          ><label class="setting-row"><span>ATR multiplier</span><input
              type="number"
              min="0.1"
              step="0.1"
              value={charting.renko.atrMultiplier}
              onchange={(e) => setRenko({ atrMultiplier: +e.currentTarget.value })}
            /></label
          >{:else}<label class="setting-row"><span>Brick percent</span><input
              type="number"
              min="0.01"
              step="0.01"
              value={charting.renko.percent}
              onchange={(e) => setRenko({ percent: +e.currentTarget.value })}
            /></label
          >{/if}
        <label class="setting-row"><span>Reversal</span><select
            value={charting.renko.reversalBricks}
            onchange={(e) =>
              setRenko({ reversalBricks: +e.currentTarget.value === 1 ? 1 : 2 })}
          ><option value="1">One brick</option><option value="2">Two bricks</option></select
          ></label
        >
        <label class="setting-row"><span>Calculation source</span><select
            value={charting.renko.source}
            onchange={(e) => setRenko({ source: e.currentTarget.value as SourcePrice })}
            >{#each sources as source}<option value={source}>{sourcePriceLabels[source]}</option
              >{/each}</select
          ></label
        >
      {:else if charting.type === 'rangeBars'}
        <label class="setting-row"><span>Range</span><input
            type="number"
            min="0"
            step="any"
            value={charting.rangeBars.range}
            onchange={(e) =>
              setChart({ rangeBars: { ...charting.rangeBars, range: Math.max(0, +e.currentTarget.value) } })}
          /></label
        >
        <label class="setting-row"><span>Calculation source</span><select
            value={charting.rangeBars.source}
            onchange={(e) =>
              setChart({ rangeBars: { ...charting.rangeBars, source: e.currentTarget.value as SourcePrice } })}
            >{#each sources as source}<option value={source}>{sourcePriceLabels[source]}</option
              >{/each}</select
          ></label
        >
      {:else if charting.type === 'kagi'}
        <label class="setting-row"><span>Reversal mode</span><select
            value={charting.kagi.reversalMode}
            onchange={(e) =>
              setKagi({ reversalMode: e.currentTarget.value as 'fixed' | 'percent' })}
          ><option value="fixed">Fixed price</option><option value="percent">Percent</option></select
          ></label
        >
        <label class="setting-row"><span>Reversal</span><input
            type="number"
            min="0.0001"
            step="any"
            value={charting.kagi.reversal}
            onchange={(e) => setKagi({ reversal: +e.currentTarget.value })}
          /></label
        >
        <label class="setting-row"><span>Calculation source</span><select
            value={charting.kagi.source}
            onchange={(e) => setKagi({ source: e.currentTarget.value as SourcePrice })}
            >{#each sources as source}<option value={source}>{sourcePriceLabels[source]}</option
              >{/each}</select
          ></label
        >
      {:else if charting.type === 'pointFigure'}
        <label class="setting-row"><span>Box mode</span><select
            value={charting.pointFigure.boxMode}
            onchange={(e) =>
              setPointFigure({ boxMode: e.currentTarget.value as 'fixed' | 'percent' })}
          ><option value="fixed">Fixed price</option><option value="percent">Percent</option></select
          ></label
        >
        {#if charting.pointFigure.boxMode === 'fixed'}<label class="setting-row"
            ><span>Box size</span><input
              type="number"
              min="0"
              step="any"
              value={charting.pointFigure.boxSize}
              onchange={(e) => setPointFigure({ boxSize: Math.max(0, +e.currentTarget.value) })}
            /></label
          >{:else}<label class="setting-row"><span>Box percent</span><input
              type="number"
              min="0.001"
              step="0.001"
              value={charting.pointFigure.boxPercent}
              onchange={(e) => setPointFigure({ boxPercent: +e.currentTarget.value })}
            /></label
          >{/if}
        <label class="setting-row"><span>Reversal boxes</span><input
            type="number"
            min="1"
            max="50"
            value={charting.pointFigure.reversal}
            onchange={(e) => setPointFigure({ reversal: Math.round(+e.currentTarget.value) })}
          /></label
        >
        <label class="setting-row"><span>Calculation source</span><select
            value={charting.pointFigure.source}
            onchange={(e) =>
              setPointFigure({ source: e.currentTarget.value as SourcePrice })}
            >{#each sources as source}<option value={source}>{sourcePriceLabels[source]}</option
              >{/each}</select
          ></label
        >
      {:else if charting.type === 'baseline'}
        <label class="setting-row"><span>Baseline price (blank = first visible)</span><input
            type="number"
            min="0"
            step="any"
            value={charting.baseline.price ?? ''}
            onchange={(e) =>
              setBaseline({ price: e.currentTarget.value ? +e.currentTarget.value : null })}
          /></label
        >
        <label class="setting-row"><span>Line color</span><input
            type="color"
            value={charting.baseline.lineColor}
            oninput={(e) => setBaseline({ lineColor: e.currentTarget.value })}
          /></label
        >
        <label class="setting-row"><span>Above color</span><input
            type="color"
            value={charting.baseline.aboveColor}
            oninput={(e) => setBaseline({ aboveColor: e.currentTarget.value })}
          /></label
        >
        <label class="setting-row"><span>Below color</span><input
            type="color"
            value={charting.baseline.belowColor}
            oninput={(e) => setBaseline({ belowColor: e.currentTarget.value })}
          /></label
        >
      {:else if charting.type === 'stepLine'}
        <label class="setting-row"><span>Line width</span><input
            type="number"
            min="0.5"
            max="8"
            step="0.5"
            value={charting.stepWidth}
            onchange={(e) => setChart({ stepWidth: +e.currentTarget.value })}
          /></label
        >
      {/if}
      {#if ['heikinAshi', 'renko', 'rangeBars', 'kagi', 'pointFigure', 'hollow'].includes(charting.type)}
        <h4>Chart colors</h4>
        {#each [
          ['up', 'Up'],
          ['down', 'Down'],
          ['hollowUp', 'Hollow up'],
          ['hollowDown', 'Hollow down'],
          ['upBorder', 'Up border'],
          ['downBorder', 'Down border'],
        ] as [key, label]}<label class="setting-row"
            ><span>{label}</span><input
              type="color"
              value={charting.colors[key as keyof ChartingSettings['colors']]}
              oninput={(e) =>
                setChart({ colors: { ...charting.colors, [key]: e.currentTarget.value } })}
            /></label
          >{/each}
      {/if}
      <h4>Indicator source policy</h4>
      <p class="setting-hint" data-testid="indicator-source-policy">
        {charting.type === 'candles' || charting.type === 'line' || charting.type === 'area'
          ? 'Indicators read the raw market series.'
          : charting.type === 'heikinAshi' || charting.type === 'renko' || charting.type === 'rangeBars'
            ? 'Indicators read the displayed transformed series. Raw execution prices are kept separately for paper trading and backtests.'
            : 'Indicators are disabled on this representation.'}
      </p>
      {#each chartNotes as note}<p class="setting-hint">{note}</p>{/each}
    {:else if group === 'Presets' && !query.trim()}
      <div class="inline-form">
        <input
          placeholder="Preset name"
          aria-label="Preset name"
          bind:value={name}
        /><button
          disabled={!name.trim()}
          onclick={() => {
            presets = { ...presets, [name.trim()]: { ...value } }
            save('presets', presets)
            message = 'Preset saved.'
            name = ''
          }}><Save size={14} />Save</button
        >
      </div>
      {#each Object.entries(presets) as [n, a]}<div class="setting-row">
          {n}<button
            onclick={() => {
              update(parseAppearance(a))
              message = 'Preset applied.'
            }}>Apply</button
          >
        </div>{/each}
      <button
        class="text-action"
        onclick={async () => {
          try {
            await download('Heartchart-settings.json', {
              format: 'heartchart/chart-settings',
              settings: value,
            })
          } catch (error) {
            message = String(error)
          }
        }}><Download size={15} />Export settings</button
      ><button class="text-action" onclick={() => file?.click()}
        ><Upload size={15} />Import settings</button
      ><input
        hidden
        bind:this={file}
        type="file"
        accept=".json"
        onchange={(e) => upload(e.currentTarget.files?.[0])}
      />
      <button
        class="text-action"
        onclick={() => {
          update({ ...defaultAppearance })
          message = 'Defaults restored.'
        }}><RotateCcw size={14} />Restore defaults</button
      >
    {:else}{#each query.trim() ? Object.values(fields)
            .flat()
            .filter(([, label]) => label
                .toLowerCase()
                .includes(query
                    .trim()
                    .toLowerCase())) : fields[group] as [k, label, choices]}
        <label class="setting-row"
          ><span>{label}</span>{#if choices}<select
              aria-label={label}
              value={value[k]}
              onchange={(e) =>
                set(
                  k,
                  typeof value[k] === 'number'
                    ? +e.currentTarget.value
                    : e.currentTarget.value,
                )}
              >{#each choices as v}<option value={v}
                  >{v === -1
                    ? 'Market precision'
                    : v === 'normal'
                      ? 'Linear'
                      : v === 'logarithm'
                        ? 'Logarithmic'
                        : String(v).replace(/^./, (a) =>
                            a.toUpperCase(),
                          )}</option
                >{/each}</select
            >
          {:else if typeof value[k] === 'boolean'}<input
              type="checkbox"
              role="switch"
              checked={!!value[k]}
              onchange={(e) => set(k, e.currentTarget.checked)}
            />
          {:else if typeof value[k] === 'number'}<input
              type="number"
              min="0"
              max="40"
              value={Number(value[k])}
              onchange={(e) =>
                set(
                  k,
                  Math.max(0, Math.min(40, Math.round(+e.currentTarget.value))),
                )}
            />
          {:else}<input
              type="color"
              aria-label={label}
              value={String(value[k])}
              oninput={(e) => set(k, e.currentTarget.value)}
            />{/if}</label
        >{:else}<p class="empty-text">No settings match this search.</p>{/each}
      {#if group === 'Scales & time'}<button class="text-action" onclick={fit}
          ><RotateCcw size={14} />Restore automatic scale</button
        >{/if}{/if}{#if message}<p class="form-message" role="status">
        {message}
      </p>{/if}
  </section>
</div>

<style>
  .chart-kind-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 5px;
    margin-bottom: 10px;
  }
  .chart-kind-grid button {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 1px;
    padding: 6px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--panel);
    color: var(--text);
    text-align: start;
  }
  .chart-kind-grid button.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, var(--panel));
  }
  .chart-kind-grid small {
    color: var(--muted);
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .setting-hint {
    margin: 4px 0 9px;
    color: var(--muted);
    font-size: 10px;
    line-height: 1.45;
  }
  h4 {
    margin: 12px 0 5px;
    color: var(--muted);
    font-size: 10px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
</style>
