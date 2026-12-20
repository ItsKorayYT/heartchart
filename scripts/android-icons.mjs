// Run with node scripts/android-icons.mjs from the repository root.
import { chromium } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const res = 'src-tauri/gen/android/app/src/main/res'
const svg = readFileSync('public/mark.svg', 'utf8')
const [[, ink, heart], [, lavender, candles]] = [...svg.matchAll(/<path fill="([^"]+)" d="([^"]+)"/g)]

function save(path, data) {
  for (const root of ['src-tauri/icons/android', res]) {
    mkdirSync(root + '/' + path.split('/')[0], { recursive: true })
    writeFileSync(root + '/' + path, data)
  }
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' })
try {
  const page = await browser.newPage()
  for (const [density, scale] of Object.entries({ mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 })) {
    for (const suffix of ['', '_round', '_foreground']) {
      const png = await page.evaluate(({ scale, suffix, ink, heart, lavender, candles }) => {
        const adaptive = suffix === '_foreground'
        const canvas = document.createElement('canvas')
        const size = canvas.width = canvas.height = (adaptive ? 108 : 48) * scale
        const ctx = canvas.getContext('2d')
        ctx.scale(scale, scale)
        if (!adaptive) {
          ctx.fillStyle = lavender
          ctx.roundRect(0, 0, 48, 48, suffix ? 24 : 10)
          ctx.fill()
        }
        // The heart spans y=8.5..39. Center its bounds, leaving room for mask motion.
        ctx.translate(adaptive ? 54 : 24, adaptive ? 54 : 24)
        if (adaptive) ctx.scale(1.65, 1.65)
        ctx.translate(-24, -23.75)
        ctx.fillStyle = ink
        ctx.fill(new Path2D(heart))
        ctx.fillStyle = lavender
        if (adaptive) ctx.globalCompositeOperation = 'destination-out'
        ctx.fill(new Path2D(candles))
        if (adaptive) {
          const pixels = ctx.getImageData(0, 0, size, size).data
          for (let i = 0; i < size * size; i++) {
            const r = Math.hypot(i % size + .5 - size / 2, Math.floor(i / size) + .5 - size / 2)
            if (pixels[4*i+3] && r > 33 * scale) throw Error('Outside 66dp safe circle')
          }
        }
        return canvas.toDataURL().split(',')[1]
      }, { scale, suffix, ink, heart, lavender, candles })
      save('mipmap-' + density + '/ic_launcher' + suffix + '.png', Buffer.from(png, 'base64'))
    }
  }
} finally {
  await browser.close()
}

save('values/ic_launcher_background.xml', `<resources>
    <color name="ic_launcher_background">${lavender}</color>
</resources>
`)
for (const suffix of ['', '_round']) {
  save('mipmap-anydpi-v26/ic_launcher' + suffix + '.xml', `<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
`)
}
save('drawable/ic_stat_heartchart.xml', `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp"
    android:viewportWidth="48" android:viewportHeight="48">
    <path android:fillColor="#FFFFFF" android:fillType="evenOdd"
        android:pathData="${heart} ${candles}" />
</vector>
`)
// Android resolves the small icon by name. Keep it through release resource shrinking.
save('raw/heartchart_keep.xml', `<resources xmlns:tools="http://schemas.android.com/tools"
    tools:keep="@drawable/ic_stat_heartchart" />
`)
