<script lang="ts">
  import { hyperliquid, type Candle } from '../lib/market'
  let {
    symbol,
    latest,
    live,
  }: { symbol: string; latest?: number; live: boolean } = $props()
  let bars = $state.raw<Candle[]>([])
  $effect(() => {
    const coin = symbol,
      connected = live
    const controller = new AbortController()
    bars = []
    if (!connected) return
    async function load() {
      const end = Date.now()
      try {
        const data = await hyperliquid.candles(
          coin,
          '1h',
          end - 25 * 3600000,
          end,
          controller.signal,
        )
        if (!controller.signal.aborted) bars = data.slice(-25)
      } catch {
        /* An unavailable series leaves the trend hidden. */
      }
    }
    void load()
    const timer = setInterval(load, 600000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  })
  const path = $derived.by(() => {
    if (
      bars.length < 24 ||
      bars.some(
        (b, i) => i > 0 && b.timestamp - bars[i - 1].timestamp !== 3600000,
      )
    )
      return ''
    const values = bars.map((b) => b.close)
    if (latest) values[values.length - 1] = latest
    const low = Math.min(...values),
      high = Math.max(...values)
    return values
      .map(
        (v, i) =>
          (i ? 'L' : 'M') +
          (2 + (i * 98) / (values.length - 1)).toFixed(1) +
          ' ' +
          (29 - (26 * (v - low)) / (high - low || 1)).toFixed(1),
      )
      .join(' ')
  })
</script>

<div class="day-trend">
  {#if path}<svg
      viewBox="0 0 102 34"
      role="img"
      aria-label={symbol + ' price trend over the last 24 hours'}
      class:up={(latest ?? bars.at(-1)!.close) >= bars[0].close}
      class:down={(latest ?? bars.at(-1)!.close) < bars[0].close}
      ><title>24-hour price trend · hourly closes</title><path
        d={path + ' L100 34 L2 34 Z'}
        fill="currentColor"
        opacity=".07"
      /><path
        d={path}
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linejoin="round"
        stroke-linecap="round"
      /></svg
    >{/if}
</div>

<style>
  .day-trend {
    width: 100px;
    height: 34px;
    flex: none;
    align-self: center;
    margin: 0 -10px;
  }
  .day-trend svg {
    width: 100%;
    height: 100%;
  }
  @media (max-width: 1190px) {
    .day-trend {
      display: none;
    }
  }
</style>
