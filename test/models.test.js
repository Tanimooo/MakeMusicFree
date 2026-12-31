import test from 'node:test';
import assert from 'node:assert/strict';

// a browser that sets at most 1.25 GB aside
const { Memory } = WebAssembly, asked = [];
WebAssembly.Memory = function (want) { asked.push(want.maximum); if (want.maximum > 20000) throw new RangeError('Out of memory'); return new Memory(want); };
WebAssembly.Memory.prototype = Memory.prototype;
const { readAll } = await import('../js/models.js');

const pieces = [[1, 2, 3], [4], [5, 6, 7, 8]];
const response = () => new Response(new ReadableStream({ start(c) { for (const p of pieces) c.enqueue(Uint8Array.from(p)); c.close(); } }));

test('a model comes out whole, whether its size was known, guessed too small or guessed too big', async () => {
  for (const size of [8, 2, 100]) assert.deepEqual([...await readAll(response(), size)], [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('a browser that will not set 4 GB aside gets asked for less', () => {
  const memory = new WebAssembly.Memory({ initial: 1, maximum: 65536, shared: true });
  assert.ok(memory instanceof Memory && memory.buffer instanceof SharedArrayBuffer);
  assert.deepEqual(asked, [65536, 32768, 16384]);
});
