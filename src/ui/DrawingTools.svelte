<script module lang="ts">
  import {
    ChevronRight,
    Magnet,
    Layers2,
    Crosshair,
    Eye,
    EyeOff,
    Trash2,
    Undo2,
    Redo2,
  } from '@lucide/svelte'
  import { toolNames } from '../lib/studies'
  import { chartMarkers } from '../lib/chart-markers'
  import DrawingGlyph from './DrawingGlyph.svelte'
  export const drawingGroups = [
    ['lines', 'Lines & channels', [
      'segment', 'rayLine', 'straightLine',
      'horizontalStraightLine', 'horizontalRayLine', 'horizontalSegment',
      'verticalStraightLine', 'verticalRayLine', 'verticalSegment', 'crossLine',
      'parallelStraightLine', 'priceChannelLine', 'regressionChannel', 'andrewsPitchfork',
    ]],
    ['projections', 'Fibonacci & projections', [
      'fibonacciLine', 'fibonacciExtension', 'trendFibExtension', 'fibonacciChannel',
      'fibonacciFan', 'fibonacciTimeZones', 'gannFan', 'timeCycles',
      'priceTimeProjection', 'elliottWave',
    ]],
    ['shapes', 'Shapes & annotations', [
      'rectangle', 'rotatedRectangle', 'circle', 'ellipse', 'triangle',
      'arrow', 'brush', 'note', 'callout', 'supportResistance',
    ]],
    ['measurements', 'Measurements & positions', [
      'priceRange', 'dateRange', 'combinedRange', 'measure', 'longPosition', 'shortPosition',
    ]],
    ['studies', 'VWAP & volume profiles', [
      'anchoredVwap', 'anchoredVolumeProfile', 'fixedRangeVolumeProfile',
    ]],
  ] as const
  export const drawingLibrary = drawingGroups.map(([key, label, tools]) => ({
    key, label, tools: key === 'shapes' ? [...tools, ...Object.keys(chartMarkers)] : [...tools],
  }))
  export const drawingToolCount = drawingLibrary.reduce((count, group) => count + group.tools.length, 0)
</script>
<script lang="ts">
  let {
    active, hidden, canUndo, canRedo, select, action, cross, lastTools,
    magnet = 'normal', setMagnet = () => {},
  }: {
    active: string
    lastTools: Record<string, string>
    hidden: boolean
    canUndo: boolean
    canRedo: boolean
    select: (s: string) => void
    action: (s: string) => void
    magnet?: string
    setMagnet?: (v: 'normal' | 'weak_magnet' | 'strong_magnet') => void
    cross: boolean
  } = $props()
  const id = $props.id()
  let fly = $state('')
  let toolbar: HTMLDivElement | undefined = $state()
  function closeFly(restoreFocus = false) {
    if (restoreFocus) document.getElementById(id + '-' + fly + '-trigger')?.focus()
    fly = ''
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (fly && e.target instanceof Node && !toolbar?.querySelector('.draw-group.open')?.contains(e.target))
      closeFly()
  }}
  onkeydowncapture={(event) => {
    if (fly && event.key === 'Escape' && event.target instanceof Node && toolbar?.contains(event.target)) {
      event.stopPropagation()
      closeFly(true)
    }
  }}
/>

<div class="tools" role="group" aria-label="Drawing toolbar" bind:this={toolbar}>
  <button
    class="tool"
    class:chosen={cross && !active}
    aria-label="Toggle crosshair"
    data-tip="Crosshair"
    onclick={() => action('cross')}><Crosshair /></button
  ><i></i>
  {#each drawingGroups as [key, label, tools] (key)}
    {@const current = lastTools[key]}
    <div class="draw-group" class:open={fly === key}>
      <div class="draw-split">
        <button class="tool category-tool" class:chosen={active === current}
          aria-label={'Use ' + toolNames[current]} data-tip={toolNames[current]}
          onclick={() => { closeFly(); select(current) }}>
          <DrawingGlyph tool={current} /><span class="category-label">{toolNames[current]}</span>
        </button>
      <button
        id={id + '-' + key + '-trigger'}
        class="category-arrow"
        aria-label={label}
        aria-expanded={fly === key}
        aria-controls={fly === key ? id + '-' + key : undefined}
        title={label}
        onclick={() => (fly = fly === key ? '' : key)}
      ><ChevronRight size={12} /></button>
      </div>
      {#if fly === key}
        <div id={id + '-' + key} class="draw-fly pop" role="group" aria-label={label}>
          <h3>{label}</h3>
          {#if key === 'shapes'}
            <div class="symbol-tray" role="group" aria-label="Chart symbols">
              {#each Object.entries(chartMarkers) as [tool, marker] (tool)}
                <button class:chosen={active === tool} title={marker.name} aria-label={marker.name}
                  onclick={() => { closeFly(true); select(tool) }}>
                  <DrawingGlyph {tool} /><span>{marker.name}</span>
                </button>
              {/each}
            </div>
          {/if}
          {#each tools as tool (tool)}
            <button class:chosen={active === tool} onclick={() => {
              closeFly(true)
              select(tool)
            }}><DrawingGlyph {tool} />{toolNames[tool]}</button>
          {/each}
        </div>
      {/if}
    </div>
  {/each}
  <i></i>
  <div class="draw-group" class:open={fly === 'snap'}>
    <button
      id={id + '-snap-trigger'}
      class="tool"
      data-tip="Snapping mode"
      aria-label="Snapping mode"
      aria-expanded={fly === 'snap'}
      aria-controls={fly === 'snap' ? id + '-snap' : undefined}
      class:chosen={magnet !== 'normal'}
      onclick={() => (fly = fly === 'snap' ? '' : 'snap')}><Magnet /></button
    >{#if fly === 'snap'}<div id={id + '-snap'} class="draw-fly pop" role="group" aria-label="Snapping mode">
        {#each ['normal', 'weak_magnet', 'strong_magnet'] as const as m}<button
            class:chosen={m === magnet}
            onclick={() => {
              setMagnet(m)
              closeFly(true)
            }}
            >{m === 'normal'
              ? 'Free placement'
              : m === 'weak_magnet'
                ? 'Weak snapping'
                : 'Strong snapping'}</button
          >{/each}
      </div>{/if}
  </div>
  <button
    class="tool"
    data-tip="Drawing objects"
    aria-label="Drawing objects"
    onclick={() => action('objects')}><Layers2 /></button
  ><i></i><button
    class="tool"
    class:chosen={hidden}
    aria-label="Toggle drawing visibility"
    data-tip={hidden ? 'Show drawings' : 'Hide drawings'}
    onclick={() => action('visibility')}
    >{#if hidden}<EyeOff />{:else}<Eye />{/if}</button
  >
  <button
    class="tool"
    aria-label="Clear drawings"
    data-tip="Clear drawings"
    onclick={() => action('clear')}><Trash2 /></button
  ><i></i>
  <button
    class="tool"
    disabled={!canUndo}
    aria-label="Undo drawing"
    data-tip="Undo"
    onclick={() => action('undo')}><Undo2 /></button
  ><button
    class="tool"
    disabled={!canRedo}
    aria-label="Redo drawing"
    data-tip="Redo"
    onclick={() => action('redo')}><Redo2 /></button
  >
</div>
