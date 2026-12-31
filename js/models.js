// Getting the models. Shared by the workers.
import { drop } from './dsp.js';

// ONNX Runtime asks for room to grow to 4 GB. Some iPhones refuse to set that much aside, so then ask for less.
const { Memory } = WebAssembly;
WebAssembly.Memory = function (want) {
  for (let maximum = want.maximum; ; maximum /= 2) {
    try { return new Memory(maximum ? { ...want, maximum } : want); } catch (e) { if (!want.shared || !(maximum > 16384)) throw e; }
  }
};
WebAssembly.Memory.prototype = Memory.prototype;

/**
 * Reads a response piece by piece into one stretch of memory. Not with a Blob or arrayBuffer(): iPhones run out of
 * memory on a big model that way, and say "The I/O read operation failed".
 */
export async function readAll(res, size, report = () => {}) {
  let data = new Uint8Array(size), got = 0;
  for (const reader = res.body.getReader(); ;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > data.length) { // the size was a guess
      const more = new Uint8Array(Math.max(got + value.length, Math.ceil(data.length * 1.2)));
      more.set(data.subarray(0, got));
      data = more;
    }
    data.set(value, got);
    got += value.length;
    report(Math.min(1, got / size));
  }
  return got === data.length ? data : data.slice(0, got);
}

const savedAs = ({ url, from }) => (from ? `${url}?from=${from}` : url);

/** Puts a model in the browser's cache for later. Downloading takes a few times its size in memory, so phones do it before the heavy work. */
export async function saveModel(m, say) {
  try {
    if (!(await (await caches.open('models-v1')).match(savedAs(m)))) drop(await fetchModel(m, say));
  } catch { /* then it is downloaded when it is needed */ }
}

/**
 * Downloads once, then reads from the browser's cache. say(text, share done) shows the progress.
 * from: leave out everything before this byte.
 */
export async function fetchModel({ url, mb, from = 0 }, say) {
  const saved = savedAs({ url, from });
  let cache = null;
  try {
    cache = await caches.open('models-v1');
    const hit = await cache.match(saved);
    if (hit) return await readAll(hit, +hit.headers.get('content-length') || Math.ceil(mb * 1.02e6));
  } catch (e) { console.warn('No saved copy of the model could be read, so download it', e); } // or a private window
  const res = await fetch(url, from ? { headers: { range: `bytes=${from}-` } } : {});
  if (!res.ok) throw new Error(`Could not download a model (${res.status}). Check your connection and try again.`);
  let data = await readAll(res, +res.headers.get('content-length') || Math.ceil(mb * 1.02e6), (p) => { if (mb > 5) say(`Downloading a model (${mb} MB, first time only)`, p); });
  if (from && res.status === 200) data = data.slice(from); // the whole file came after all
  try {
    if (from) await cache?.delete(url); // the whole file, from an earlier version of this page
    await cache?.put(saved, new Response(data, { headers: { 'content-length': data.length } }));
  } catch { /* storage full: just download again next time */ }
  return data;
}
