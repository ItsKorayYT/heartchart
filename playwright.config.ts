import { defineConfig } from '@playwright/test'

// The isolated global-markets worktree runs on 4174 so it never touches the
// canonical preview that Sol keeps on 4173. Defaults stay backward compatible.
const port = Number(process.env.PW_PORT || 4173)
const host = process.env.PW_HOST || '127.0.0.1'
const baseURL = process.env.PW_BASE_URL || `http://${host}:${port}`
const envWorkers = Number(process.env.HEARTCHART_PW_WORKERS)
const workers = Number.isInteger(envWorkers) && envWorkers >= 1 ? envWorkers : 1

export default defineConfig({
  testDir: 'tests/browser',
  workers,
  timeout: 90000,
  expect: { timeout: 15000 },
  use: {
    baseURL,
    channel: process.env.PW_CHANNEL || 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npm run preview -- --host ${host} --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: true,
    timeout: 30000,
  },
})
