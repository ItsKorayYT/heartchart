<script lang="ts">
  import type { Chart } from 'klinecharts'
  import { profileBar } from '../../lib/volume-profile'
  import type { Appearance } from '../../lib/studies'
  import { durationMs, type Candle, type Interval } from '../../lib/market'
  import {
    anchoredProfile,
    developingLevels,
    groupSessions,
    resolveSessionZone,
    tradeProfile,
    type AnchoredProfileSettings,
    type ProfileBins,
    type ProfileSuite,
    type SessionGroup,
  } from '../../lib/charting/profiles'
  import type { TapeTrade } from '../../lib/charting/trade-tape'

  let {
    chart,
    host,
    suite,
    latest,
    appearance,
    interval,
    replayThrough,
    trades = [],
    tradeRevision = 0,
    instrumentZone = 'UTC',
    places,
  }: {
    chart: Chart
    host: HTMLElement
    suite: ProfileSuite
    latest?: Candle
    appearance: Appearance
    interval: Interval
    replayThrough?: number
    trades?: readonly TapeTrade[]
    tradeRevision?: number
    instrumentZone?: string
    places: number
  } = $props()

  let canvas = $state<HTMLCanvasElement>()
  let frame = $state<{ x: number; y: number; width: number; height: number }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let labels = $state.raw<
    { title: string; detail: string; color: string }[]
  >([])
  let tradeNote = $state('')
  let groupCacheKey = ''
  let groupCache: ReturnType<typeof groupSessions> = []

  const estimated = $derived(suite.method === 'estimated')

  function schedule() {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      draw()
    }, 140)
  }

  function yFor(value: number) {
    const point = chart.convertToPixel([{ value }], { paneId: 'candle_pane' })
    const p = Array.isArray(point) ? point[0] : point
    return typeof p?.y === 'number' && Number.isFinite(p.y) ? p.y : undefined
  }

  function xFor(timestamp: number) {
    const point = chart.convertToPixel([{ timestamp }], { paneId: 'candle_pane' })
    const p = Array.isArray(point) ? point[0] : point
    return typeof p?.x === 'number' && Number.isFinite(p.x) ? p.x : undefined
  }

  function drawProfile(
    ctx: CanvasRenderingContext2D,
    profile: ProfileBins,
    right: number,
    width: number,
    options: { color: string; areaColor: string; pocColor: string; opacity: number; levels: boolean },
  ) {
    if (!profile.bins.length || width <= 0) return
    const peak = profile.bins[profile.point]?.volume || 1
    ctx.globalAlpha = options.opacity / 100
    profile.bins.forEach((bin, index) => {
      const top = yFor(bin.high)
      const bottom = yFor(bin.low)
      if (top === undefined || bottom === undefined || bin.volume <= 0) return
      const bar = profileBar(right, width, bin.volume / peak, top, bottom)
      ctx.fillStyle =
        index === profile.point
          ? options.pocColor
          : index >= profile.from && index <= profile.to
            ? options.areaColor
            : options.color
      ctx.fillRect(bar.x, bar.y, bar.width, bar.height)
    })
    ctx.globalAlpha = 1
    if (options.levels) {
      for (const [value, color, dashed] of [
        [profile.vah, options.areaColor, true],
        [profile.val, options.areaColor, true],
        [profile.poc, options.pocColor, false],
      ] as const) {
        const y = yFor(value)
        if (y === undefined) continue
        ctx.strokeStyle = color
        ctx.globalAlpha = 0.8
        ctx.setLineDash(dashed ? [4, 3] : [])
        ctx.beginPath()
        ctx.moveTo(right - width, y)
        ctx.lineTo(right, y)
        ctx.stroke()
        ctx.setLineDash([])
      }
      ctx.globalAlpha = 1
    }
  }

  function drawExtended(ctx: CanvasRenderingContext2D, level: number, color: string) {
    const y = yFor(level)
    if (y === undefined) return
    ctx.strokeStyle = color
    ctx.globalAlpha = 0.24
    ctx.setLineDash([2, 4])
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(frame?.width ?? 0, y)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  function drawDeveloping(
    ctx: CanvasRenderingContext2D,
    rows: Candle[],
    bins: number,
    area: number,
    color: string,
  ) {
    if (rows.length < 2) return
    const levels = developingLevels(rows, bins, area, 240)
    if (levels.length < 2) return
    const colors: Record<string, string> = { poc: suite.session.pocColor, vah: suite.session.areaColor, val: suite.session.areaColor }
    for (const key of ['vah', 'val', 'poc'] as const) {
      ctx.strokeStyle = colors[key]
      ctx.globalAlpha = key === 'poc' ? 0.9 : 0.6
      ctx.lineWidth = key === 'poc' ? 1.4 : 1
      ctx.beginPath()
      let started = false
      for (const point of levels) {
        const x = xFor(point.timestamp)
        const y = yFor(point.levels[key])
        if (x === undefined || y === undefined) continue
        if (!started) {
          ctx.moveTo(x, y)
          started = true
        } else ctx.lineTo(x, y)
      }
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    void color
  }

  function draw() {
    const element = canvas
    const plot = chart.getDom('candle_pane', 'main')?.getBoundingClientRect()
    if (!element || !plot || !plot.width || !plot.height) return
    const outer = host.getBoundingClientRect()
    const area = {
      x: plot.left - outer.left,
      y: plot.top - outer.top,
      width: plot.width,
      height: plot.height,
    }
    frame = area
    const dpr = window.devicePixelRatio || 1
    element.width = Math.ceil(area.width * dpr)
    element.height = Math.ceil(area.height * dpr)
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, area.width, area.height)
    const data = chart.getDataList() as unknown as Candle[]
    const revision = [
      data.length,
      data.at(-1)?.timestamp,
      data.at(-1)?.close,
      chart.getVisibleRange().from,
      chart.getVisibleRange().to,
      suite.method,
      tradeRevision,
      replayThrough,
    ].join('/')
    void revision
    const titleRows: { title: string; detail: string; color: string }[] = []
    tradeNote = ''
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, area.width, area.height)
    ctx.clip()
    const zone = resolveSessionZone(suite.session.zone, instrumentZone, Intl.DateTimeFormat().resolvedOptions().timeZone)
    const intervalMs = durationMs(interval)
    if (suite.session.enabled) {
      const groupKey = [
        zone,
        suite.session.period,
        suite.session.startMinutes,
        suite.session.bins,
        suite.session.area,
        data.length,
        data.at(-1)?.timestamp,
        data.at(-1)?.close,
        intervalMs,
      ].join('/')
      if (groupKey !== groupCacheKey) {
        groupCacheKey = groupKey
        groupCache = groupSessions(data, { ...suite.session, zone }, intervalMs)
      }
      const groups = groupCache.filter((group) => group.profile)
      const keep = Math.max(1, suite.session.history + 1)
      const visible = groups.slice(-keep)
      for (const [index, group] of visible.entries()) {
        const profile = group.profile!
        const isCurrent = index === visible.length - 1
        const right = isCurrent ? area.width - 2 : xFor(group.end)
        const start = xFor(group.start)
        if (right === undefined || start === undefined) continue
        const width = Math.min(suite.session.width, area.width * 0.25, isCurrent ? Infinity : right - start)
        drawProfile(ctx, profile, right, width, {
          color: suite.session.color,
          areaColor: suite.session.areaColor,
          pocColor: suite.session.pocColor,
          opacity: isCurrent ? suite.session.opacity : suite.session.opacity * 0.55,
          levels: isCurrent || suite.session.extendedLevels,
        })
        if (suite.session.extendedLevels && !isCurrent)
          for (const level of [profile.poc, profile.vah, profile.val])
            drawExtended(ctx, level, level === profile.poc ? suite.session.pocColor : suite.session.areaColor)
        if (isCurrent && suite.session.developing) {
          const start = data.findIndex((bar) => bar.timestamp === group.start)
          const rows = start >= 0 ? data.slice(start) : group.bars
          drawDeveloping(ctx, rows, suite.session.bins, suite.session.area, suite.session.areaColor)
        }
        titleRows.push({
          title: (isCurrent ? 'Session' : 'Prior session') + ' ' + new Date(group.start).toISOString().slice(0, 10),
          detail: `POC ${profile.poc.toFixed(places)} · VAH ${profile.vah.toFixed(places)} · VAL ${profile.val.toFixed(places)}`,
          color: suite.session.areaColor,
        })
      }
    }
    for (const anchored of suite.anchored.filter((item) => item.visible)) {
      const profile = anchoredProfile(data, anchored.anchor, anchored.bins, anchored.area, replayThrough)
      if (!profile) continue
      const width = Math.min(anchored.width, area.width * 0.25)
      drawProfile(ctx, profile, area.width - 2, width, {
        color: anchored.color,
        areaColor: anchored.areaColor,
        pocColor: anchored.pocColor,
        opacity: anchored.opacity,
        levels: true,
      })
      titleRows.push({
        title: anchored.label || 'Anchored ' + new Date(anchored.anchor).toISOString().slice(0, 16).replace('T', ' '),
        detail: `POC ${profile.poc.toFixed(places)} · VAH ${profile.vah.toFixed(places)} · VAL ${profile.val.toFixed(places)}`,
        color: anchored.pocColor,
      })
    }
    if (suite.method === 'trades') {
      const visible = chart.getVisibleRange()
      const first = data[Math.max(0, visible.from)]?.timestamp
      const last = data[Math.min(data.length - 1, visible.to - 1)]?.timestamp
      if (first !== undefined && last !== undefined) {
        const rows = trades.filter((trade) => trade.time >= first && trade.time <= last)
        const profile = tradeProfile(rows, suite.tradeBins, suite.tradeArea, replayThrough)
        if (profile) {
          const width = Math.min(180, area.width * 0.3)
          drawProfile(ctx, profile, area.width - 2, width, {
            color: '#6d7f9b',
            areaColor: '#8daacc',
            pocColor: '#f4bb75',
            opacity: suite.tradeOpacity,
            levels: true,
          })
          titleRows.push({
            title: 'Trade-level profile',
            detail: `POC ${profile.poc.toFixed(places)} · ${profile.coverage.count} trades`,
            color: '#8daacc',
          })
          tradeNote = `Actual trade observations · ${new Date(profile.coverage.from ?? 0).toISOString()} → ${new Date(profile.coverage.to ?? 0).toISOString()} · partial live coverage`
        } else {
          tradeNote = 'No trade observations in the visible range yet. Live accumulation starts when the tape subscribes.'
        }
      }
    }
    ctx.restore()
    labels = titleRows
  }

  $effect(() => {
    const resize = new ResizeObserver(schedule)
    resize.observe(host)
    const actions = ['onVisibleRangeChange', 'onZoom', 'onScroll', 'onPaneDrag'] as const
    for (const action of actions) chart.subscribeAction(action, schedule)
    return () => {
      clearTimeout(timer)
      timer = undefined
      resize.disconnect()
      for (const action of actions) chart.unsubscribeAction(action, schedule)
    }
  })
  $effect(() => {
    void latest
    void appearance
    void suite
    void trades
    void tradeRevision
    void replayThrough
    if (canvas) schedule()
  })
</script>

<canvas
  aria-hidden="true"
  bind:this={canvas}
  data-testid="profiles-canvas"
  style:left={(frame?.x ?? 0) + 'px'}
  style:top={(frame?.y ?? 0) + 'px'}
  style:width={(frame?.width ?? 0) + 'px'}
  style:height={(frame?.height ?? 0) + 'px'}
></canvas>

{#if labels.length || tradeNote}
  <div class="profiles-label" role="region" aria-label="Advanced volume profiles" data-testid="profiles-label">
    <b>{estimated ? 'Estimated candle profiles' : 'Trade-level profiles'}</b>
    {#if estimated}<span class="note">OHLCV estimate · not traded volume at price</span>{/if}
    {#each labels.slice(0, 3) as row}<span><i style:background={row.color}></i>{row.title} <strong>{row.detail}</strong></span>{/each}
    {#if tradeNote}<span class="note">{tradeNote}</span>{/if}
  </div>
{/if}

<style>
  canvas {
    position: absolute;
    z-index: 2;
    pointer-events: none;
  }
  .profiles-label {
    position: absolute;
    z-index: 3;
    inset-inline-start: 8px;
    bottom: 34px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px 9px;
    max-width: calc(100% - 22px);
    padding: 3px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--chart-text);
    background: color-mix(in srgb, var(--chart-bg) 88%, transparent);
    font-size: 9px;
    pointer-events: none;
  }
  .profiles-label b {
    color: var(--accent);
    font-size: 10px;
  }
  .profiles-label i {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-inline-end: 4px;
    border-radius: 50%;
  }
  .profiles-label strong {
    color: var(--muted);
    font-family: var(--mono);
    font-weight: 400;
  }
  .profiles-label .note {
    color: #d9b37e;
  }
</style>
