import { readdir, readFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { copyFileIfChanged, writeFileIfChanged } from './lib/build-cache.mjs'

const notices = []
const output = process.argv[2] ?? 'dist'
await mkdir(join(output, 'licenses'), { recursive: true })

for (const pkg of [
  'svelte',
  'klinecharts',
  '@lucide/svelte',
  '@fontsource-variable/inter',
  '@fontsource/ibm-plex-mono',
  'esm-env',
  'clsx',
  'devalue',
]) {
  const dir = join('node_modules', pkg)
  const files = (await readdir(dir).catch(() => [])).sort()
  for (const file of files.filter((f) => /^(license|licence|notice|ofl)(\.|$)/i.test(f))) {
    const dest = pkg.replaceAll('/', '-') + '-' + file + '.txt'
    copyFileIfChanged(join(dir, file), join(output, 'licenses', dest))
    notices.push(pkg + ' — ' + dest)
  }
}

writeFileIfChanged(join(output, 'licenses/index.txt'), notices.join('\n'))
copyFileIfChanged(
  'node_modules/klinecharts/licenses/LICENSE-lightweight-charts',
  join(output, 'licenses/LICENSE-lightweight-charts.txt'),
)
if (output === 'dist') await buildServiceWorker()

async function buildServiceWorker() {
  const files = (await readdir('dist/assets')).sort().map((f) => '/assets/' + f)
  const shell = [
    '/',
    '/index.html',
    '/manifest.webmanifest',
    '/mark.svg',
    '/icon-192.png',
    '/icon-512.png',
    '/icon-maskable.png',
    ...files,
  ]
  const hash = createHash('sha256')
    .update(await readFile('dist/index.html'))
    .update(JSON.stringify(files))
    .digest('hex')
    .slice(0, 16)
  writeFileIfChanged(
    'dist/sw.js',
    `const CACHE='heartchart-shell-${hash}', SHELL=${JSON.stringify(shell)};
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL))));
self.addEventListener('activate',event=>event.waitUntil(Promise.all([self.clients.claim(),caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('heartchart-shell-')&&k!==CACHE).map(k=>caches.delete(k))))])));
self.addEventListener('message',event=>{if(event.data==='activate')self.skipWaiting()});
self.addEventListener('fetch',event=>{const req=event.request,url=new URL(req.url);if(req.method!=='GET'||url.origin!==location.origin)return;
if(req.mode==='navigate'){if(url.pathname==='/'||url.pathname==='/index.html')event.respondWith(caches.open(CACHE).then(c=>c.match('/index.html')));return}
if(SHELL.includes(url.pathname))event.respondWith(caches.open(CACHE).then(async c=>(await c.match(url.pathname,{ignoreVary:true}))||fetch(req)));
});`,
  )
}
