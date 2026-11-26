import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
export default defineConfig({
  plugins: [svelte()],
  build: {
    rolldownOptions: {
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
})
