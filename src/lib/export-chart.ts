export interface Capture {
  url: string
  title: string
  rect: DOMRect
}
export async function exportCharts(panels: Capture[], name: string) {
  if (!panels.length) throw Error('No visible chart to export.')
  const left = Math.min(...panels.map((p) => p.rect.left)),
    top = Math.min(...panels.map((p) => p.rect.top)),
    width = Math.max(...panels.map((p) => p.rect.right)) - left,
    height = Math.max(...panels.map((p) => p.rect.bottom)) - top
  const canvas = document.createElement('canvas'),
    scale = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.ceil(width * scale)
  canvas.height = Math.ceil((height + 40) * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Image export unavailable.')
  ctx.scale(scale, scale)
  ctx.fillStyle = '#121117'
  ctx.fillRect(0, 0, width, height + 40)
  ctx.font = '600 14px sans-serif'
  ctx.fillStyle = '#d8cfff'
  ctx.fillText('Heartchart', 12, 24)
  ctx.font = '11px monospace'
  ctx.textAlign = 'right'
  ctx.fillStyle = '#a9a3b3'
  ctx.fillText(
    new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
    width - 12,
    24,
  )
  ctx.textAlign = 'left'
  for (const p of panels) {
    const image = new Image()
    image.src = p.url
    await image.decode()
    const x = p.rect.left - left,
      y = p.rect.top - top + 40
    ctx.drawImage(image, x, y, p.rect.width, p.rect.height)
    ctx.font = '600 12px sans-serif'
    ctx.fillStyle = '#1c1922'
    ctx.fillRect(x + 7, y + 6, ctx.measureText(p.title).width + 14, 21)
    ctx.fillStyle = '#e8e3ef'
    ctx.fillText(p.title, x + 14, y + 21)
  }
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve),
  )
  if (!blob) throw Error('PNG export failed.')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
