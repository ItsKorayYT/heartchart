<script module lang="ts">
  import { chartMarkers } from '../lib/chart-markers'
  const paths: Record<string, string> = {
    segment: 'M5 18 19 6 M3 17v3h3 M18 4h3v3',
    rayLine: 'M4 19 21 4 M3 17v3h3',
    straightLine: 'M2 21 22 3',
    horizontalStraightLine: 'M2 12h20', horizontalRayLine: 'M4 12h18 M4 10v4',
    horizontalSegment: 'M4 12h16 M4 10v4 M20 10v4',
    verticalStraightLine: 'M12 2v20', verticalRayLine: 'M12 20V2 M10 20h4',
    verticalSegment: 'M12 4v16 M10 4h4 M10 20h4',
    crossLine: 'M12 2v20 M2 12h20', parallelStraightLine: 'M3 16 16 3 M8 21 21 8',
    priceChannelLine: 'M2 17 16 3 M5 20 19 6 M8 23 22 9',
    regressionChannel: 'M2 15 17 3 M6 21 21 9 M4 15l5-4 2 2 5-6 2 1',
    andrewsPitchfork: 'M3 21 18 6 M6 10l8 8 M6 10l7-7 M14 18l7-7',
    fibonacciLine: 'M3 4h18 M3 10h18 M3 14h18 M3 17h18 M3 20h18',
    fibonacciExtension: 'M2 19 9 10l4 3 8-10 M14 6h7 M16 10h5',
    trendFibExtension: 'M2 20 8 12l4 4 9-13 M13 6h9 M13 10h9 M13 14h9',
    fibonacciChannel: 'M2 14 14 2 M3 18 18 3 M5 21 21 5 M8 22 22 8',
    fibonacciFan: 'M3 20 15 3 M3 20 21 7 M3 20 22 13 M3 20h19',
    fibonacciTimeZones: 'M3 3v18 M6 3v18 M10 3v18 M16 3v18 M22 3v18',
    gannFan: 'M3 21V3 M3 21 10 3 M3 21 20 3 M3 21 22 12 M3 21h19',
    timeCycles: 'M2 17q3-18 6 0 3-18 6 0 3-18 7 0',
    priceTimeProjection: 'M2 20 8 11l5 5 8-12 M14 4h7v7',
    elliottWave: 'M2 18 6 11l3 4 5-12 3 9 4-5', rectangle: 'M3 6h18v12H3z',
    rotatedRectangle: 'm2 14 14-11 6 8L8 22z', circle: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z',
    ellipse: 'M22 12a10 6 0 1 1-20 0 10 6 0 1 1 20 0z', triangle: 'm12 3 10 17H2z',
    arrow: 'M3 20 20 4 M12 4h8v8', brush: 'M2 16q8-16 8-7t6 4q4-6 6-3',
    note: 'M4 6V4h16v2 M12 4v16 M8 20h8', callout: 'M3 4h18v12h-9l-6 5v-5H3z',
    supportResistance: 'M2 6h20v12H2z M4 15l4-5 4 3 6-5',
    priceRange: 'M12 3v18 M8 7l4-4 4 4 M8 17l4 4 4-4',
    dateRange: 'M3 12h18 M7 8l-4 4 4 4 M17 8l4 4-4 4',
    combinedRange: 'M3 4h18v16H3z M7 16 17 8 M12 8h5v4',
    measure: 'm2 15 14-12 6 7L8 22z M13 6l2 3 M8 10l2 3',
    longPosition: 'M3 3h18v18H3z M3 15h18 M9 11l3-4 3 4',
    shortPosition: 'M3 3h18v18H3z M3 9h18 M9 13l3 4 3-4',
    anchoredVwap: 'M3 19q4-13 8-8t10-7 M3 16v4h4',
    anchoredVolumeProfile: 'M3 3v18 M4 5h7 M4 9h13 M4 13h16 M4 17h10 M4 21h5',
    fixedRangeVolumeProfile: 'M3 3v18 M21 3v18 M4 5h7 M4 9h13 M4 13h15 M4 17h9',
  }
</script>
<script lang="ts">
  let { tool }: { tool: string } = $props()
  const marker = $derived(chartMarkers[tool])
</script>
<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none"
  style:color={marker?.color} stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">
  {#if marker}
    <polygon points={marker.points.join(' ')} fill="currentColor" fill-opacity=".28" />
  {:else}
    <path d={paths[tool]} />
  {/if}
</svg>
