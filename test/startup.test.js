import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('index.html loads every file js/app.js needs up front', () => {
  const needed = new Set(['home.js', 'app.js']);
  for (const file of needed) for (const [, next] of read(`js/${file}`).matchAll(/^import [^;]*?from '\.\/(.+?)';/gm)) needed.add(next);
  const listed = [...read('index.html').matchAll(/<link rel="modulepreload" href="js\/(.+?)">/g)].map((m) => m[1]);
  assert.deepEqual(listed.toSorted(), [...needed].toSorted());
});

test('js/app.js tells the page it is ready, as the last thing it does', () => {
  assert.match(read('js/app.js').trim().split('\n').at(-1), /^window\.startApp\(\);/);
});
