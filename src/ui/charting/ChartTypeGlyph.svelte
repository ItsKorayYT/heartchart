<script module lang="ts">
  import type { ChartType } from '../../lib/charting/types'
  // Each silhouette depicts the same small upswing using that chart's geometry.
  const paths: Record<ChartType, string> = {
    candles: 'M5 13v8 M12 7v11 M19 2v11 M3 15h4v4H3z M10 9h4v6h-4z M17 4h4v6h-4z',
    hollow: 'M5 13v3m0 3v2 M12 7v2m0 6v3 M19 2v2m0 6v3 M3 16h4v3H3z M10 9h4v6h-4z M17 4h4v6h-4z',
    ohlc: 'M5 12v9m-3-5h3m0-2h3 M12 7v11m-3-4h3m0-4h3 M19 2v11m-3-5h3m0-3h3',
    heikinAshi: 'M5 12v9m-2-6h4v4H3z M12 8v10m-2-7h4v4h-4z M19 3v10m-2-7h4v5h-4z',
    line: 'm2 18 5-7 4 3 5-9 6 2', area: 'm2 18 5-7 4 3 5-9 6 2v14H2z',
    baseline: 'M2 13h3m3 0h3m3 0h3m3 0h2 M2 17l5-8 5 8 5-12 5 4',
    stepLine: 'M2 19h5v-7h5v3h5V6h5',
    highLow: 'M4 11v10 M9 9v8 M14 5v10 M19 2v9',
    renko: 'M2 16h6v6H2z M8 10h6v6H8z M14 4h6v6h-6z',
    rangeBars: 'M4 14v7m-2-6h4v5H2z M11 9v7m-2-6h4v5H9z M18 4v7m-2-6h4v5h-4z',
    kagi: 'M3 21V11h5v5h5V5h5v5h4',
    pointFigure: 'M3 15l4 4m-4 0 4-4 M3 9l4 4m-4 0 4-4 M10 13a2 2 0 1 0 4 0 2 2 0 1 0-4 0 M17 9l4 4m-4 0 4-4 M17 3l4 4m-4 0 4-4',
  }
</script>
<script lang="ts">
  let { type, size = 18 }: { type: ChartType; size?: number } = $props()
</script>
<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
  fill={['candles', 'heikinAshi', 'renko', 'area', 'rangeBars'].includes(type) ? 'currentColor' : 'none'}
  fill-opacity=".3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d={paths[type]} />
</svg>
