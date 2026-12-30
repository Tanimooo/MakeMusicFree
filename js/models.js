// Getting the models. Shared by the workers.
/** Downloads once, then reads from the browser's cache. say(text, share done) shows the progress. */
export async function fetchModel({ url, mb }, say) {
  let cache = null;
  try { cache = await caches.open('models-v1'); } catch { /* private window */ }
  const hit = await cache?.match(url);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download a model (${res.status}). Check your connection and try again.`);
  const size = +res.headers.get('content-length') || mb * 1e6, parts = [];
  let got = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (mb > 5) say(`Downloading a model (${mb} MB, first time only)`, Math.min(1, got / size));
  }
  const data = new Uint8Array(await new Blob(parts).arrayBuffer());
  try { await cache?.put(url, new Response(data)); } catch { /* storage full: just download again next time */ }
  return data;
}
