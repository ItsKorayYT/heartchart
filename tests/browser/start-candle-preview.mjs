import { build, preview } from 'vite'
import { execFileSync } from 'node:child_process'

const configFile = 'tests/browser/vite-candle-fixture.config.ts'
await build({ configFile })
execFileSync(process.execPath, ['scripts/postbuild.mjs', '.qa/candle-fixtures'], { stdio: 'inherit' })
await preview({ configFile, preview: { host: '127.0.0.1', port: Number(process.argv[2]), strictPort: true } })
