import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
export default defineConfig(({ mode }) => ({
  plugins: [svelte()],
  build: {
    ...(mode === 'native' ? { target: ['chrome120', 'safari16.4'] } : {}),
    rolldownOptions: {
      input: mode === 'pages' ? ['downloads/index.html'] : mode === 'native' ? ['index.html'] : ['index.html', 'downloads/index.html'],
      output: {
        codeSplitting: {
          groups: [
            { name: 'chart-engine', test: /node_modules[\\/]klinecharts/ },
            { name: 'market-adapters', test: /src[\\/]lib[\\/]exchanges[\\/](?!hub\.ts)/ },
          ],
        },
      },
    },
  },
}))
