import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

/**
 * Deterministic direct-import rewriter for `@lucide/svelte`.
 *
 * `@lucide/svelte` re-exports 2,100+ `.svelte` icon components and 11,000+ alias lines
 * from its barrel entrypoint, causing Vite/Rolldown and `vite-plugin-svelte` to load and
 * compile every unused icon on dev startup and every production build.
 *
 * Reading the pinned package's own `dist/icons/index.js` and `dist/aliases/*.js` maps
 * lets us rewrite named icon imports in project `src/` files directly to
 * `@lucide/svelte/icons/<kebab>` without modifying any application source files.
 */
function buildLucideIconMap() {
  const pkgRoot = resolve(process.cwd(), 'node_modules/@lucide/svelte/dist')
  const map = new Map<string, string>()

  const iconsIndex = resolve(pkgRoot, 'icons/index.js')
  if (existsSync(iconsIndex)) {
    const content = readFileSync(iconsIndex, 'utf8')
    const re = /export\s*\{\s*default\s+as\s+([A-Za-z0-9_]+)\s*\}\s*from\s*['"]\.\/([a-z0-9-]+)\.svelte['"]/g
    for (const match of content.matchAll(re)) {
      map.set(match[1], `@lucide/svelte/icons/${match[2]}`)
    }
  }

  for (const aliasFile of ['aliases.js', 'prefixed.js', 'suffixed.js']) {
    const fullPath = resolve(pkgRoot, 'aliases', aliasFile)
    if (!existsSync(fullPath)) continue
    const content = readFileSync(fullPath, 'utf8')
    const re = /default\s+as\s+([A-Za-z0-9_]+)\s*\}\s*from\s*['"]\.\.\/icons\/([a-z0-9-]+)\.js['"]/g
    for (const match of content.matchAll(re)) {
      if (!map.has(match[1])) {
        map.set(match[1], `@lucide/svelte/icons/${match[2]}`)
      }
    }
  }

  return map
}

function lucideDirectImports() {
  const iconMap = buildLucideIconMap()
  const srcRoot = resolve(process.cwd(), 'src').replaceAll('\\', '/')
  const importRe = /import\s*\{([^}]+)\}\s*from\s*['"]@lucide\/svelte['"]\s*;?/g

  return {
    name: 'heartchart-lucide-direct-imports',
    enforce: 'pre' as const,
    transform(code: string, id: string) {
      if (iconMap.size === 0 || !code.includes('@lucide/svelte')) return null
      const normalized = id.split('?')[0].replaceAll('\\', '/')
      if (!normalized.startsWith(srcRoot + '/')) return null
      if (!normalized.endsWith('.svelte') && !normalized.endsWith('.ts') && !normalized.endsWith('.js')) return null

      let changed = false
      const rewritten = code.replace(importRe, (fullMatch, specifiersRaw: string) => {
        const directLines: string[] = []
        const remaining: string[] = []
        const parts = specifiersRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)

        for (const part of parts) {
          if (part.startsWith('type ')) {
            remaining.push(part)
            continue
          }
          const m = part.match(/^([A-Za-z0-9_]+)(?:\s+as\s+([A-Za-z0-9_]+))?$/)
          if (!m) {
            remaining.push(part)
            continue
          }
          const imported = m[1]
          const local = m[2] || imported
          const target = iconMap.get(imported)
          if (target) {
            directLines.push(`import ${local} from '${target}';`)
          } else {
            remaining.push(part)
          }
        }

        if (directLines.length === 0) return fullMatch
        changed = true
        if (remaining.length > 0) {
          directLines.push(`import { ${remaining.join(', ')} } from '@lucide/svelte';`)
        }
        return directLines.join('\n')
      })

      if (!changed) return null
      return { code: rewritten, map: null }
    },
  }
}

export default defineConfig(({ mode }) => ({
  plugins: [lucideDirectImports(), svelte()],
  server: {
    host: '127.0.0.1',
    watch: {
      ignored: [
        '**/src-tauri/**',
        '**/release-artifacts/**',
        '**/.qa/**',
        '**/docs/**',
        '**/dist/**',
        '**/dist-native/**',
        '**/test-results/**',
        '**/playwright-report/**',
        '**/.svelte-check/**',
        '**/hcx/**',
        '**/hcx-inside/**',
      ],
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  optimizeDeps: {
    include: [
      'klinecharts',
      'codemirror',
      '@codemirror/state',
      '@codemirror/view',
      '@codemirror/language',
      '@codemirror/autocomplete',
      '@codemirror/lint',
      '@lezer/highlight',
      '@tauri-apps/api/core',
      '@tauri-apps/api/window',
      '@tauri-apps/plugin-clipboard-manager',
      '@tauri-apps/plugin-notification',
      '@tauri-apps/plugin-updater',
    ],
    exclude: ['@lucide/svelte'],
  },
  build: {
    ...(mode === 'native' ? { target: ['chrome120', 'safari16.4'] } : {}),
    rolldownOptions: {
      input:
        mode === 'pages'
          ? ['downloads/index.html']
          : mode === 'native'
            ? ['index.html']
            : ['index.html', 'downloads/index.html'],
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
