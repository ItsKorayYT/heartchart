import type { Coordinate } from 'klinecharts'

// Work in screen pixels so slow drags and high-frequency pens get the same
// smoothing as a mouse. Keep the original time/price samples for zoom and edits.
export function smoothBrush(points: Coordinate[]): Coordinate[] {
  if (points.length < 3) return points
  const samples = [points[0]]
  const lengths = [0]
  for (let i = 1; i < points.length; i++) {
    const last = samples[samples.length - 1]
    const p = points[i]
    const distance = Math.hypot(p.x - last.x, p.y - last.y)
    if (distance < 2 && i !== points.length - 1) continue
    samples.push(p)
    lengths.push(lengths[lengths.length - 1] + distance)
  }

  // Limit the averaging window on short marks so small bends survive.
  const radius = Math.min(18, lengths[lengths.length - 1] / 5)
  const path = [samples[0]]
  let start = 0
  for (let i = 1; i < samples.length - 1; i++) {
    while (lengths[start] < lengths[i] - radius) start++
    let x = 0, y = 0, weight = 0
    for (let j = start; j < samples.length && lengths[j] < lengths[i] + radius; j++) {
      const w = radius - Math.abs(lengths[j] - lengths[i])
      x += samples[j].x * w
      y += samples[j].y * w
      weight += w
    }
    x /= weight
    y /= weight
    const last = path[path.length - 1]
    if (Math.hypot(x - last.x, y - last.y) >= 4) path.push({ x, y })
  }
  const end = points[points.length - 1]
  const last = path[path.length - 1]
  if (last.x !== end.x || last.y !== end.y) path.push(end)
  return path
}
