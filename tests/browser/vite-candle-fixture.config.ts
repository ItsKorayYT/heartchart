import { defineConfig, type Plugin } from 'vite'
import { fileURLToPath } from 'node:url'
import base from '../../vite.config.ts'

const ids = ['fixture-a', 'fixture-b', 'fixture-c', 'fixture-d']
const providers = fileURLToPath(new URL('./sample-provider.ts', import.meta.url)).replaceAll('\\', '/')
const fixtureModule: Plugin = {
  name: 'sample-chart-data-for-playwright',
  enforce: 'pre',
  transform(source, path) {
    const file = path.replaceAll('\\', '/')
    if (file.endsWith('/src/lib/exchanges/index.ts'))
      return 'import { makeFixtureProvider } from ' + JSON.stringify(providers) + '\n' +
        source.replace(/\{ ecb: new EcbProvider\(\) \}/, '{ ' +
          ids.map((id) => JSON.stringify(id) + ': makeFixtureProvider(' + JSON.stringify(id) + ')').join(', ') + ' }')
    if (file.endsWith('/src/lib/exchanges/types.ts'))
      return source + '\nexchangeIds.push(...' + JSON.stringify(ids) + ' as ExchangeId[])\n'
    if (file.endsWith('/src/lib/exchanges/identity.ts'))
      return source.replace('const validExchange', ids.map((id, index) =>
        'Object.assign(exchangeMeta, { ' + JSON.stringify(id) + ': ' +
        JSON.stringify({ label: 'Sample ' + 'ABCD'[index], short: 'S' + 'ABCD'[index], docs: '', color: '#bbb', kind: 'exchange', latency: 'realtime', assetClasses: ['crypto'] }) +
        ' })').join('\n') + '\nconst validExchange')
    return null
  },
}

export default defineConfig({
  ...base,
  plugins: [fixtureModule, ...(base.plugins ?? [])],
  build: { ...base.build, outDir: '.qa/candle-fixtures', emptyOutDir: true },
})
