<script lang="ts">
  import {
    ChartCandlestick,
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
  import { read, save, download } from '../lib/storage'
  let {
    value,
    update,
    fit,
  }: { value: Appearance; update: (a: Appearance) => void; fit: () => void } =
    $props()
  const groups = [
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
    {#if group === 'Presets' && !query.trim()}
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
        onclick={() =>
          download('Heartchart-settings.json', {
            format: 'heartchart/chart-settings',
            settings: value,
          })}><Download size={15} />Export settings</button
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
