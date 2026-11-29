<script lang="ts">
  import type { Chart } from 'klinecharts'
  import { calculateVolumeProfile, profileBar, type ProfileSettings } from '../lib/volume-profile'
  import { price, type Candle } from '../lib/market'
  let { chart, host, settings, latest, appearance, places }: {
    chart: Chart
    host: HTMLElement
    settings: ProfileSettings
    latest?: Candle
    appearance: object
    places: number
  } = $props()
  let canvas = $state<HTMLCanvasElement>()
  let frame = $state<{ x: number; y: number; width: number; height: number }>()
  let profile = $state.raw<ReturnType<typeof calculateVolumeProfile>>()
  let key = ''
  let timer: number | undefined

  function schedule() {
    if (timer !== undefined) return
    timer = requestAnimationFrame(() => {
      timer = undefined
      draw()
    })
  }
  function draw() {
    const element = canvas
    const plot = chart.getDom('candle_pane', 'main')?.getBoundingClientRect()
    if (!plot || !element || !plot.width || !plot.height) return
    const outer = host.getBoundingClientRect()
    const area = { x: plot.left - outer.left, y: plot.top - outer.top, width: plot.width, height: plot.height }
    frame = area
    const candles = chart.getDataList()
    const visible = chart.getVisibleRange()
    const rows = settings.mode === 'fixed'
      ? candles.filter((bar) => settings.range && bar.timestamp >= settings.range[0] && bar.timestamp <= settings.range[1])
      : candles.slice(Math.max(0, visible.from), Math.min(candles.length, visible.to))
    const tail = rows.at(-1)
    const nextKey = [settings.mode, settings.bins, settings.area, rows.length, rows[0]?.timestamp,
      tail?.timestamp, tail?.high, tail?.low, tail?.volume].join('/')
    if (nextKey !== key) {
      key = nextKey
      profile = calculateVolumeProfile(rows, settings.bins, settings.area)
    }
    const ctx = element.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    element.width = Math.ceil(area.width * dpr)
    element.height = Math.ceil(area.height * dpr)
    ctx.scale(dpr, dpr)
    if (!profile) return
    const points = profile.bins.flatMap(({ low, high }) => [{ value: low }, { value: high }])
    const mapped = chart.convertToPixel(points, { paneId: 'candle_pane' })
    if (!Array.isArray(mapped)) return
    const maxWidth = Math.min(area.width * 0.25, 180)
    const peak = profile.bins[profile.point].volume
    ctx.globalAlpha = settings.opacity / 100
    profile.bins.forEach((bin, index) => {
      const a = mapped[index * 2]?.y, b = mapped[index * 2 + 1]?.y
      if (a === undefined || b === undefined || bin.volume <= 0) return
      const bar = profileBar(area.width - 2, maxWidth, bin.volume / peak, a, b)
      ctx.fillStyle = index === profile!.point ? settings.pocColor :
        index >= profile!.from && index <= profile!.to ? settings.areaColor : settings.color
      ctx.fillRect(bar.x, bar.y, bar.width, bar.height)
    })
    const marks = chart.convertToPixel([profile.poc, profile.vah, profile.val].map((value) => ({ value })), { paneId: 'candle_pane' })
    if (Array.isArray(marks)) marks.forEach(({ y }, i) => {
      if (y === undefined) return
      ctx.globalAlpha = i === 0 ? 0.86 : 0.65
      ctx.strokeStyle = i === 0 ? settings.pocColor : settings.areaColor
      ctx.setLineDash(i === 0 ? [] : [4, 3])
      ctx.beginPath()
      ctx.moveTo(area.width - maxWidth - 2, y)
      ctx.lineTo(area.width - 2, y)
      ctx.stroke()
    })
  }
  $effect(() => {
    const resize = new ResizeObserver(schedule)
    resize.observe(host)
    const actions = ['onVisibleRangeChange', 'onZoom', 'onScroll', 'onPaneDrag'] as const
    for (const action of actions) chart.subscribeAction(action, schedule)
    return () => {
      cancelAnimationFrame(timer ?? 0)
      timer = undefined
      resize.disconnect()
      for (const action of actions) chart.unsubscribeAction(action, schedule)
    }
  })
  $effect(() => {
    void latest
    void appearance
    void settings
    if (canvas) schedule()
  })
</script>

<canvas aria-hidden="true" bind:this={canvas}
  style:left={(frame?.x ?? 0) + 'px'} style:top={(frame?.y ?? 0) + 'px'}
  style:width={(frame?.width ?? 0) + 'px'} style:height={(frame?.height ?? 0) + 'px'}></canvas>
<div class="profile-label" role="region" aria-label="Volume profile levels">
  <b title="Estimated OHLCV distribution">{settings.mode === 'fixed' ? 'Fixed' : 'Visible'} profile <small>Est.</small></b>
  {#if profile}
    <span>POC <strong>{price(profile.poc, places)}</strong></span>
    <span>VAH <strong>{price(profile.vah, places)}</strong></span>
    <span>VAL <strong>{price(profile.val, places)}</strong></span>
  {:else}<span>{settings.mode === 'fixed' && !settings.range ? 'Select a chart range' : 'No volume for this range'}</span>{/if}
</div>

<style>
  canvas { position: absolute; z-index: 2; pointer-events: none; }
  .profile-label { position: absolute; z-index: 3; inset-inline-start: 8px; bottom: 31px; display: flex; flex-wrap: wrap; gap: 3px 8px; align-items: center; max-width: calc(100% - 22px); padding: 4px 6px; font-size: 10px; color: var(--chart-text); background: var(--chart-bg); border: 1px solid var(--edge); border-radius: 4px; pointer-events: none; }
  .profile-label b { display: inline-flex; align-items: center; gap: 4px; padding-inline-end: 7px; border-inline-end: 1px solid var(--edge); }
  .profile-label small { color: var(--muted); font-weight: 500; }
  .profile-label span { color: var(--muted); white-space: nowrap; }
  .profile-label strong { color: var(--chart-text); font-variant-numeric: tabular-nums; font-weight: 600; }
</style>
