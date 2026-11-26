import { readdir, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
const output = process.argv[2] ?? 'dist'
const notices = []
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
  const files = await readdir(dir).catch(() => [])
  for (const file of files.filter((f) =>
    /^(license|licence|notice|ofl)(\.|$)/i.test(f),
  )) {
    const dest = pkg.replaceAll('/', '-') + '-' + file + '.txt'
    await mkdir(join(output, 'licenses'), { recursive: true })
    await copyFile(join(dir, file), join(output, 'licenses', dest))
    notices.push(pkg + ' — ' + dest)
  }
}
await writeFile(join(output, 'licenses/index.txt'), notices.join('\n'))
await copyFile(
  'node_modules/klinecharts/licenses/LICENSE-lightweight-charts',
  join(output, 'licenses/LICENSE-lightweight-charts.txt'),
)
const files = (await readdir(join(output, 'assets'))).map((f) => '/assets/' + f)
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
  .update(await readFile(join(output, 'index.html')))
  .update(JSON.stringify(files))
  .digest('hex')
  .slice(0, 16)
await writeFile(
  join(output, 'sw.js'),
  `const PREFIX='heartchart-shell-', POLICY=PREFIX+'policy-1-', CACHE=POLICY+'${hash}', SHELL=${JSON.stringify(shell)};
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL)).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const old=(await caches.keys()).filter(key=>key.startsWith(PREFIX)&&key!==CACHE);
  const policyChanged=old.some(key=>!key.startsWith(POLICY));
  await Promise.all(old.map(key=>caches.delete(key)));
  await self.clients.claim();
  if(policyChanged){
    const scope=new URL(self.registration.scope);
    for(const tab of await self.clients.matchAll({type:'window'})){
      const url=new URL(tab.url);
      if(url.origin===scope.origin&&(url.pathname===scope.pathname||url.pathname===scope.pathname+'index.html'))
        void tab.navigate(tab.url).catch(()=>{});
    }
  }
})()));
self.addEventListener('message',event=>{if(event.data==='activate')self.skipWaiting()});
self.addEventListener('fetch',event=>{const req=event.request,url=new URL(req.url);if(req.method!=='GET'||url.origin!==location.origin)return;
if(req.mode==='navigate'){event.respondWith(caches.open(CACHE).then(async c=>(await c.match('/index.html'))||fetch(req)));return}
if(SHELL.includes(url.pathname))event.respondWith(caches.open(CACHE).then(async c=>(await c.match(url.pathname,{ignoreVary:true}))||fetch(req)));
});`,
)
