// GitHub Pages cannot send the two headers browsers want before they allow multi-core processing, so add them here.
// It also lets browsers keep each file for 10 minutes, so after an update they can mix old and new files that don't fit
// together, and then nothing on the page works. 'no-cache' asks every time whether the kept copy is still the right one.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request, { cache: e.request.cache === 'default' ? 'no-cache' : e.request.cache }).then((r) => {
    if (!r.status) return r;
    const headers = new Headers(r.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
  }));
});
