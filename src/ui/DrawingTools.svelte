<script lang="ts">
  import {
    ChevronRight,
    Magnet,
    Layers2,
    Crosshair,
    Spline,
    MoveVertical,
    MoveUpRight,
    AlignJustify,
    VectorSquare,
    Ruler,
    Eye,
    EyeOff,
    Trash2,
    Undo2,
    Redo2,
    GitCommitHorizontal,
    ChartNoAxesGantt,
  } from '@lucide/svelte'
  import { toolNames } from '../lib/studies'
  let {
    active,
    hidden,
    canUndo,
    canRedo,
    select,
    action,
    cross,
    magnet = 'normal',
    setMagnet = () => {},
  }: {
    active: string
    hidden: boolean
    canUndo: boolean
    canRedo: boolean
    select: (s: string) => void
    action: (s: string) => void
    magnet?: string
    setMagnet?: (v: 'normal' | 'weak_magnet' | 'strong_magnet') => void
    cross: boolean
  } = $props()
  const items = [
    ['segment', Spline],
    ['horizontalStraightLine', GitCommitHorizontal],
    ['verticalStraightLine', MoveVertical],
    ['rayLine', MoveUpRight],
    ['priceChannelLine', AlignJustify],
    ['fibonacciLine', ChartNoAxesGantt],
    ['rectangle', VectorSquare],
    ['priceRange', Ruler],
  ] as const
  let fly = $state('')
  const families: Record<string, string[]> = {
    segment: ['straightLine', 'arrow', 'brush', 'callout'],
    rayLine: [
      'longPosition',
      'shortPosition',
      'andrewsPitchfork',
      'gannFan',
      'regressionChannel',
      'priceTimeProjection',
      'anchoredVwap',
      'anchoredVolumeProfile',
    ],
    fibonacciLine: ['fibonacciExtension', 'fibonacciTimeZones', 'fibonacciFan', 'trendFibExtension'],
    rectangle: ['circle', 'ellipse', 'triangle', 'note', 'supportResistance', 'elliottWave'],
    priceRange: ['dateRange', 'combinedRange', 'measure'],
  }
</script>

<svelte:window
  onpointerdown={(e) => {
    if (!(e.target as Element).closest('.draw-group')) fly = ''
  }}
  onkeydown={(e) => {
    if (e.key === 'Escape') fly = ''
  }}
/>

<div class="tools">
  <button
    class="tool"
    class:chosen={cross && !active}
    aria-label="Toggle crosshair"
    data-tip="Crosshair"
    onclick={() => action('cross')}><Crosshair /></button
  ><i></i>
  {#each items as [name, Icon]}<div class="draw-group">
      <button
        class="tool"
        class:chosen={active === name}
        aria-label={toolNames[name]}
        data-tip={toolNames[name]}
        onclick={() => select(name)}><Icon /></button
      >{#if families[name]}<button
          class="fly-trigger"
          aria-label={'More ' + toolNames[name] + ' tools'}
          aria-expanded={fly === name}
          title={'More ' + toolNames[name] + ' tools'}
          onclick={() => (fly = fly === name ? '' : name)}
          ><ChevronRight size={9} /></button
        >{#if fly === name}<div class="draw-fly pop">
            {#each [name, ...families[name]] as key}<button
                onclick={() => {
                  fly = ''
                  select(key)
                }}>{toolNames[key]}</button
              >{/each}
          </div>{/if}{/if}
    </div>{/each}
  <div class="draw-group">
    <button
      class="tool"
      data-tip="Snapping mode"
      aria-label="Snapping mode"
      class:chosen={magnet !== 'normal'}
      onclick={() => (fly = fly === 'snap' ? '' : 'snap')}><Magnet /></button
    >{#if fly === 'snap'}<div class="draw-fly pop">
        {#each ['normal', 'weak_magnet', 'strong_magnet'] as const as m}<button
            class:chosen={m === magnet}
            onclick={() => {
              setMagnet(m)
              fly = ''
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
