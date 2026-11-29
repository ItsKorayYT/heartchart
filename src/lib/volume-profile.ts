export interface ProfileSettings {
  mode: 'off' | 'visible' | 'fixed'
  bins: number
  area: number
  opacity: number
  color: string
  areaColor: string
  pocColor: string
  range?: [number, number]
}

export const defaultProfile: ProfileSettings = {
  mode: 'off', bins: 36, area: 70, opacity: 42,
  color: '#77729a', areaColor: '#a995f0', pocColor: '#f4bb75',
}
export interface VolumeBin { low: number; high: number; volume: number }

/** All rows end at the same price-side edge, with a small gap between tall rows. */
export function profileBar(right: number, width: number, fraction: number, top: number, bottom: number) {
  const barWidth = width * fraction
  const height = Math.abs(bottom - top)
  return { x: right - barWidth, y: Math.min(top, bottom), width: barWidth,
    height: Math.max(1, height - (height >= 4 ? 1 : 0)) }
}
type VolumeBar = { low: number; high: number; volume?: number }

export function parseProfile(input: unknown): ProfileSettings {
  if (!input || typeof input !== 'object') return { ...defaultProfile }
  const value = input as Partial<ProfileSettings>
  const result = { ...defaultProfile }
  if (value.mode === 'visible' || value.mode === 'fixed') result.mode = value.mode
  for (const [key, min, max] of [['bins', 8, 200], ['area', 1, 100], ['opacity', 1, 100]] as const) {
    const number = value[key]
    if (number !== undefined && Number.isInteger(number) && number >= min && number <= max) result[key] = number
  }
  for (const key of ['color', 'areaColor', 'pocColor'] as const)
    if (typeof value[key] === 'string' && /^#[0-9a-f]{6}$/i.test(value[key])) result[key] = value[key]
  const range = value.range
  if (Array.isArray(range) && range.length === 2 && range.every((item) => Number.isFinite(item) && item > 0))
    result.range = [Math.min(...range), Math.max(...range)]
  return result
}

/** Spreads each candle's volume uniformly across its low-high range. */
export function calculateVolumeProfile(input: VolumeBar[], count: number, percent: number) {
  const rows = input.filter((bar) => Number.isFinite(bar.low) && Number.isFinite(bar.high) &&
    bar.high >= bar.low && Number.isFinite(bar.volume) && bar.volume! > 0)
  if (!rows.length || !Number.isInteger(count) || count < 1) return
  let minimum = Infinity, maximum = -Infinity
  for (const row of rows) {
    minimum = Math.min(minimum, row.low)
    maximum = Math.max(maximum, row.high)
  }
  if (maximum === minimum) {
    const value = minimum
    const volume = rows.reduce((total, row) => total + row.volume!, 0)
    return { bins: [{ low: value, high: value, volume }], total: volume,
      point: 0, from: 0, to: 0, poc: value, val: value, vah: value }
  }
  const width = (maximum - minimum) / count
  const totals = new Float64Array(count), interior = new Float64Array(count + 1)
  const binIndex = (price: number) => Math.max(0, Math.min(count - 1, Math.floor((price - minimum) / width)))
  for (const bar of rows) {
    const from = binIndex(bar.low), to = binIndex(bar.high)
    const volume = bar.volume!
    if (from === to) {
      totals[from] += volume
      continue
    }
    const density = volume / (bar.high - bar.low)
    totals[from] += (minimum + (from + 1) * width - bar.low) * density
    totals[to] += Math.max(0, bar.high - (minimum + to * width)) * density
    interior[from + 1] += width * density
    interior[to] -= width * density
  }
  let total = 0, active = 0, point = 0
  const bins: VolumeBin[] = []
  for (let index = 0; index < count; index++) {
    active += interior[index]
    const volume = Math.max(0, totals[index] + active)
    const low = minimum + index * width
    bins.push({ low, high: low + width, volume })
    total += volume
    if (volume > bins[point].volume) point = index
  }
  let from = point, to = point, included = bins[point].volume
  const target = total * Math.max(0, Math.min(100, percent)) / 100
  while (included < target && (from > 0 || to < count - 1)) {
    const below = bins[from - 1]?.volume ?? -1, above = bins[to + 1]?.volume ?? -1
    if (below >= above) included += bins[--from].volume
    else included += bins[++to].volume
  }
  return { bins, total, point, from, to, poc: (bins[point].low + bins[point].high) / 2,
    vah: bins[to].high, val: bins[from].low }
}
