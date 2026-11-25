import type { Page } from '@playwright/test'
import { initialDesk, changeLayout, globalDefaults } from '../../src/lib/desk'
import { advancedCatalogue } from '../../src/lib/advanced-studies'

export function advanceDefinitions() {
  const desk = changeLayout(initialDesk(globalDefaults), 'grid', globalDefaults)
  const names = ['RIBBON', 'LINREG', 'CPR', 'VWAP', 'SWING', 'FVG', 'AROONOSC', 'ZSCORE']
  for (const pane of desk.panes)
    pane.studies = advancedCatalogue.filter((study) => names.includes(study.name)).map(({ name, params, color }) => ({
      name, color, id: crypto.randomUUID(), params,
    }))
  return desk
}

export async function fixtureHistory(page: Page) {
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    if (body.type === 'metaAndAssetCtxs') {
      return route.fulfill({ headers, json: [
        { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 20 }] },
        [{ markPx: '64000', midPx: '64000', prevDayPx: '63800', dayNtlVlm: '100000' },
          { markPx: '3400', midPx: '3400', prevDayPx: '3350', dayNtlVlm: '80000' }],
      ] })
    }
    if (body.type === 'spotMetaAndAssetCtxs')
      return route.fulfill({ headers, json: [{ tokens: [], universe: [] }, []] })
    if (body.type === 'candleSnapshot') {
      const { startTime, endTime, interval, coin } = body.req
      const step = interval === '15m' ? 900000 : 3600000
      const rows = []
      for (let time = Math.ceil(startTime / step) * step; time <= endTime && rows.length < 1200; time += step) {
        const index = time / step
        const price = Math.round(64000 + 1700 * Math.sin(index * .47) + (index % 120) * 5) / (coin === 'ETH' ? 19 : 1)
        rows.push({ t: time, s: coin, i: interval, o: String(price - 70), h: String(price + 260),
          l: String(price - 180), c: String(price), v: String(12 + index % 37), n: 60 })
      }
      return route.fulfill({ headers, json: rows })
    }
    return route.fulfill({ headers, json: [] })
  })
}
