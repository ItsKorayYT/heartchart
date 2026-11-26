<script lang="ts">
  import type { ExchangeHub } from '../../lib/exchanges/hub'
  import type { ExchangeId, Instrument } from '../../lib/exchanges/types'
  import type { MarketKey } from '../../lib/exchanges/types'
  import type { Interval } from '../../lib/market'
  import { read, save } from '../../lib/storage'
  import { observeTape, type TradeTape } from '../../lib/charting/trade-tape'
  import { buildFootprint, defaultFootprint } from '../../lib/charting/footprint'
  import {
    aggressionBreakdown,
    coverageLabel,
    deltaDivergence,
    deltaSeries,
    largeTrades,
    quantityUnit,
    rollingFlow,
    sizeDistribution,
  } from '../../lib/charting/order-flow-analytics'

  let {
    hub,
    market,
    instrument,
    interval,
    exchange,
  }: {
    hub: ExchangeHub
    market: MarketKey
    instrument: Instrument
    interval: Interval
    exchange?: ExchangeId
  } = $props()

  let tape = $state.raw<TradeTape>()
  let revision = $state(0)
  let threshold = $state(read('flowLargeThreshold', 1))
  let windowMinutes = $state(read('flowWindowMinutes', 5))
  let canvas = $state<HTMLCanvasElement>()

  $effect(() => {
    void hub
    void market
    const connection = observeTape(hub, market, { seed: 500 })
    const active = connection.tape
    tape = active
    revision = active.revision
    const stop = active.subscribe(() => {
      revision = active.revision
    })
    return () => {
      stop()
      tape = undefined
      revision++
      connection.close()
    }
  })

  $effect(() => {
    save('flowLargeThreshold', threshold)
    save('flowWindowMinutes', windowMinutes)
  })

  const rows = $derived(tape?.trades ?? [])
  const unit = $derived(quantityUnit(instrument))
  const breakdown = $derived(aggressionBreakdown(rows))
  const flow = $derived(rollingFlow(rows, windowMinutes * 60000, rows.at(-1)?.time ?? Date.now()))
  const footprint = $derived(
    buildFootprint(rows, interval, instrument.tickSize, defaultFootprint, {
      maxBars: 400,
      anchor: 0,
    }),
  )
  const delta = $derived(deltaSeries(footprint.bars))
  const divergence = $derived(deltaDivergence(delta, 12))
  const big = $derived(largeTrades(rows, threshold).slice(-30).reverse())
  const distribution = $derived(sizeDistribution(rows, 6))
  const unitLabel = $derived(unit.base ? instrument.base || 'base' : unit.unit)

  $effect(() => {
    void revision
    void delta
    void canvas
    draw()
  })

  function draw() {
    const element = canvas
    if (!element) return
    const rect = element.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const dpr = window.devicePixelRatio || 1
    element.width = Math.ceil(rect.width * dpr)
    element.height = Math.ceil(rect.height * dpr)
    const ctx = element.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, rect.width, rect.height)
    if (!delta.length) return
    const pad = 8
    const max = Math.max(...delta.map((point) => Math.abs(point.cumulative)), 1)
    const width = rect.width - pad * 2
    const height = rect.height - pad * 2
    const x = (index: number) => pad + (index / Math.max(1, delta.length - 1)) * width
    const y = (value: number) => pad + height / 2 - (value / max) * (height / 2)
    ctx.strokeStyle = '#35323f'
    ctx.beginPath()
    ctx.moveTo(pad, y(0))
    ctx.lineTo(rect.width - pad, y(0))
    ctx.stroke()
    for (const [index, point] of delta.entries()) {
      const barHeight = (Math.abs(point.delta) / max) * (height / 2)
      ctx.fillStyle = point.delta >= 0 ? 'rgba(66,199,160,.45)' : 'rgba(235,115,131,.45)'
      ctx.fillRect(x(index) - 1, point.delta >= 0 ? y(0) - barHeight : y(0), 2, Math.max(0.5, barHeight))
    }
    ctx.strokeStyle = '#ada0ff'
    ctx.lineWidth = 1.4
    ctx.beginPath()
    for (const [index, point] of delta.entries()) {
      const px = x(index)
      const py = y(point.cumulative)
      if (index === 0) ctx.moveTo(px, py)
      else ctx.lineTo(px, py)
    }
    ctx.stroke()
    ctx.fillStyle = '#9895a3'
    ctx.font = '9px IBM Plex Mono, monospace'
    ctx.fillText('CVD ' + delta.at(-1)!.cumulative.toLocaleString('en-US', { maximumFractionDigits: 2 }), pad, 11)
  }

  function fmt(value: number) {
    if (!Number.isFinite(value)) return '—'
    return Math.abs(value) >= 1000 ? value.toLocaleString('en-US', { maximumFractionDigits: 1 }) : value.toFixed(2)
  }
</script>

<div class="flow-panel" data-testid="order-flow-panel">
  <p class="coverage" data-testid="flow-coverage">{coverageLabel(tape?.coverage ?? { count: 0 })}</p>
  {#if exchange}<p class="source">Provider: {exchange} · {instrument.display}</p>{/if}
  <div class="flow-controls">
    <label>Large trade ≥<input type="number" min="0" step="any" bind:value={threshold} /></label>
    <label>Rolling window min<input type="number" min="1" max="240" bind:value={windowMinutes} /></label>
    <span>Units: <b>{unitLabel}</b>{#if !unit.base} <em>native exchange quantity</em>{/if}</span>
  </div>
  <div class="flow-metrics">
    <span>Δ rolling <b class:up={flow.delta >= 0} class:down={flow.delta < 0}>{fmt(flow.delta)}</b></span>
    <span>Imbalance <b>{(flow.imbalance * 100).toFixed(1)}%</b></span>
    <span>Buy <b class="up">{fmt(breakdown.buy)}</b></span>
    <span>Sell <b class="down">{fmt(breakdown.sell)}</b></span>
    <span>Unknown <b>{fmt(breakdown.unknown)}</b></span>
  </div>
  <canvas bind:this={canvas} aria-label="Cumulative volume delta"></canvas>
  <div class="flow-grid">
    <section>
      <h4>Aggressor distribution</h4>
      <div class="dist">
        {#each distribution as row}
          <span><i class="buy" style:width={(row.buy / Math.max(1, row.buy + row.sell + row.unknown)) * 100 + '%'}></i><i class="sell" style:width={(row.sell / Math.max(1, row.buy + row.sell + row.unknown)) * 100 + '%'}></i></span>
        {/each}
      </div>
      <small>Buy {fmt(breakdown.buy)} · Sell {fmt(breakdown.sell)} · Unknown {fmt(breakdown.unknown)} {unitLabel}</small>
    </section>
    <section>
      <h4>Delta divergence</h4>
      {#if divergence.length}<ul>{#each divergence.slice(-4) as item}<li class={item.kind}>{item.kind} at {new Date(item.timestamp).toISOString().slice(11, 16)} UTC</li>{/each}</ul>{:else}<small>No deterministic divergence in the accumulated window.</small>{/if}
    </section>
  </div>
  <section>
    <h4>Large trades (≥ {threshold} {unitLabel})</h4>
    {#if big.length}<div class="big-trades">
      {#each big as trade (trade.id)}<div><span class:up={trade.side === 'buy'} class:down={trade.side === 'sell'}>{trade.side}</span><b>{fmt(trade.size)}</b><span>{fmt(trade.price)}</span><time>{new Date(trade.time).toISOString().slice(11, 19)}</time></div>{/each}
    </div>{:else}<small>No trades above the current filter.</small>{/if}
  </section>
  <p class="note">Order-flow values use actual trade observations and provider aggressor sides only. Unknown sides are never inferred from price movement, and resting order-book liquidity is excluded.</p>
</div>

<style>
  .flow-panel { padding: 12px; display: flex; flex-direction: column; gap: 8px; overflow: auto; max-height: 72vh; }
  .coverage { margin: 0; color: #d9b37e; font-size: 10px; line-height: 1.4; }
  .source { margin: 0; color: var(--muted); font-size: 9px; }
  .flow-controls { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; color: var(--muted); font-size: 10px; }
  .flow-controls label { display: flex; align-items: center; gap: 4px; }
  .flow-controls input { width: 88px; }
  .flow-controls em { color: #d9b37e; font-style: normal; }
  .flow-metrics { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 10px; color: var(--muted); }
  .flow-metrics b { color: var(--text); font-family: var(--mono); }
  .up { color: var(--up) !important; }
  .down { color: var(--down) !important; }
  canvas { width: 100%; height: 110px; border: 1px solid var(--edge); border-radius: 4px; }
  .flow-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  h4 { margin: 0 0 4px; font-size: 10px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
  .dist { display: flex; flex-direction: column; gap: 2px; }
  .dist span { display: flex; height: 6px; background: var(--edge); border-radius: 2px; overflow: hidden; }
  .dist i.buy { background: var(--up); }
  .dist i.sell { background: var(--down); }
  small { color: var(--muted); font-size: 9px; }
  ul { margin: 0; padding-inline-start: 14px; font-size: 10px; }
  li.bearish { color: var(--down); }
  li.bullish { color: var(--up); }
  .big-trades { display: flex; flex-direction: column; gap: 2px; max-height: 160px; overflow: auto; font-size: 10px; }
  .big-trades > div { display: grid; grid-template-columns: 40px 1fr 1fr 70px; gap: 6px; font-family: var(--mono); }
  .big-trades time { color: var(--muted); }
  .note { margin: 0; color: var(--muted); font-size: 9px; line-height: 1.4; }
  @media (max-width: 640px) {
    .flow-grid { grid-template-columns: 1fr; }
  }
</style>
