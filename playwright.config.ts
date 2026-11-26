import { defineConfig } from '@playwright/test'

const port = Number(process.env.PW_PORT || 4173)
const host = process.env.PW_HOST || '127.0.0.1'
const baseURL = process.env.PW_BASE_URL || `http://${host}:${port}`
const fixturePort = Number(process.env.PW_FIXTURE_PORT || 45173)
const fixtureURL = `http://127.0.0.1:${fixturePort}`
const production = /free-market-policy\.spec\.ts/

export default defineConfig({
  testDir: 'tests/browser',
  workers: 1,
  timeout: 90000,
  expect: { timeout: 15000 },
  use: {
    baseURL,
    channel: process.env.PW_CHANNEL || 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
    actionTimeout: 16000,
  },
  projects: [
    { name: 'production', testMatch: production },
    { name: 'candle-fixtures', testIgnore: production, use: { baseURL: fixtureURL } },
  ],
  webServer: [
    {
      command: `npm run preview -- --host ${host} --port ${port} --strictPort`,
      url: baseURL,
      reuseExistingServer: true,
      timeout: 30000,
    },
    {
      command: `node tests/browser/start-candle-preview.mjs ${fixturePort}`,
      url: fixtureURL,
      timeout: 90000,
    },
  ],
})
