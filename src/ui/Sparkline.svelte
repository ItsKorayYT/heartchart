<script lang="ts">
  let { values, label, width = 94, height = 24 }: {
    values: number[]; label: string; width?: number; height?: number
  } = $props()
  let canvas = $state<HTMLCanvasElement>()
  $effect(() => {
    const ctx = canvas?.getContext('2d')
    if (!ctx || !canvas) return
    ctx.clearRect(0, 0, width * 2, height * 2)
    if (values.length < 2) return
    const low = Math.min(...values), high = Math.max(...values), span = high - low
    ctx.strokeStyle = getComputedStyle(canvas).color
    ctx.lineWidth = 2
    ctx.beginPath()
    values.forEach((value, index) => {
      const x = 2 + index / (values.length - 1) * (width * 2 - 4)
      const y = span ? 2 + (high - value) / span * (height * 2 - 4) : height
      if (index === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  })
</script>

<span role="img" aria-label={label}>
  <canvas bind:this={canvas} width={width * 2} height={height * 2} style:width={width + 'px'} style:height={height + 'px'}
    aria-hidden="true"></canvas>
</span>

<style>canvas { color: var(--accent); display: block; }</style>
