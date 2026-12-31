// GitHub Pages cannot send the two headers browsers want before they allow multi-core processing, so add them here.
// It also lets browsers keep each file for 10 minutes, so after an update they can mix old and new files that don't fit
// together, and then nothing on the page works. 'no-cache' asks every time whether the kept copy is still the right one.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const { url, method, cache, destination, mode } = e.request;
  if (method !== 'GET' || new URL(url).origin !== location.origin) return;
  // without a connection the kept copy will do
  const answer = fetch(e.request, { cache: cache === 'default' ? 'no-cache' : cache }).catch(() => fetch(e.request));
  // Only pages and workers need the headers. Everything else goes through untouched, so there is less to go wrong.
  if (mode !== 'navigate' && !/worker/.test(destination)) { e.respondWith(answer); return; }
  e.respondWith(answer.then((r) => {
    if (!r.status) return r;
    const headers = new Headers(r.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
  }));
});
