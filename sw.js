/* Guarda o app no aparelho para abrir sem internet. Mudou a versão -> troca o cache.
   config.js (ID do Google) e index.html: busca primeiro na internet e, sem internet, usa a cópia guardada.
   Assim, mudar o config.js no GitHub vale na próxima abertura com internet, sem precisar de versão nova. */
const CACHE = 'pdblbw-v1.0.0';
const ARQUIVOS = ['./', 'index.html', 'estilo.css', 'config.js', 'nuvem.js', 'app.js', 'impressao.js', 'rdo.js', 'qrcode.js', 'manifest.json', 'icone.svg', 'icone-192.png', 'icone-512.png'];
const REDE_PRIMEIRO = /\/(config\.js|index\.html)?$/;
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARQUIVOS.map(a => new Request(a, { cache: 'reload' })))));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  // apaga só os caches ANTIGOS DESTE app: o app do consórcio e o da BLBW ficam no mesmo endereço (github.io)
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('pdblbw-') && k !== CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;   // login Google e nuvem: sempre da rede, nunca do cache
  if (REDE_PRIMEIRO.test(url.pathname)) {
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
      if (r.ok) { const c = r.clone(); caches.open(CACHE).then(k => k.put(e.request, c)); }
      return r;
    }).catch(() => caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true }))));
    return;
  }
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(r => r || fetch(e.request)));
});
