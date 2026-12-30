// The opening screen: menu, ticker, headline that drifts as you scroll, and strings you can brush with the pointer.
const $ = (s) => document.querySelector(s);
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

for (const p of document.querySelectorAll('.ticker p')) p.textContent = 'Guitar tab  ———  Piano sheet music  ———  Drum charts  ———  Edit every note  ———  No account, no price  ———  '.repeat(6);

const menu = $('#menu'), button = $('#menu-button');
function toggle(open) {
  document.body.classList.toggle('menu-open', open);
  menu.inert = !open;
  button.setAttribute('aria-expanded', open);
  button.setAttribute('aria-label', open ? 'Close the menu' : 'Open the menu');
}
button.addEventListener('click', () => toggle(menu.inert));
menu.addEventListener('click', (e) => { if (e.target.closest('a')) toggle(false); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.inert) { toggle(false); button.focus(); } });
$('#content').addEventListener('click', () => { if (!menu.inert) toggle(false); });

const words = [...document.querySelectorAll('h1 b')];
words.forEach((w, i) => { w.style.animationDelay = `${i * 70}ms`; });

const top = $('#top'), svg = $('#strings');
const strings = Array.from({ length: 6 }, (_, i) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  el.setAttribute('stroke-width', 1 + i * 0.45);
  svg.append(el);
  return { el, y: 0, x: 0, amp: 0, phase: 0 };
});
let W = 0, H = 0, frame = 0, before = null;
const draw = (s) => s.el.setAttribute('d', `M0 ${s.y} Q${s.x} ${s.y + 2 * s.amp * Math.cos(s.phase)} ${W} ${s.y}`);
function measure() {
  W = top.clientWidth; H = top.clientHeight;
  strings.forEach((s, i) => { s.y = H * (0.17 + i * 0.132); s.x = W / 2; draw(s); });
}
new ResizeObserver(measure).observe(top);
function tick() {
  frame = 0;
  let moving = false;
  strings.forEach((s, i) => {
    if (s.amp < 0.3) { if (s.amp) { s.amp = 0; draw(s); } return; }
    s.amp *= 0.965; s.phase += 0.95 - i * 0.08; draw(s); moving = true;
  });
  if (moving) frame = requestAnimationFrame(tick);
}
function pluck(s, x, force) {
  s.x = x; s.amp = Math.min(26, force); s.phase = 0;
  frame ||= requestAnimationFrame(tick);
}
if (!still) {
  top.addEventListener('pointermove', (e) => {
    const box = top.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top;
    if (before !== null) for (const s of strings) if ((before - s.y) * (y - s.y) < 0) pluck(s, x, 7 + Math.abs(y - before));
    before = y;
  });
  top.addEventListener('pointerleave', () => { before = null; });
  setTimeout(() => strings.forEach((s, i) => setTimeout(() => pluck(s, W * 0.3, 16), i * 80)), 350);
  // each word lags a little differently behind the scroll, then settles
  let last = scrollY, lag = 0, running = false;
  const settle = () => {
    lag += (scrollY - last) * 0.25; last = scrollY; lag *= 0.86;
    words.forEach((w, i) => w.style.setProperty('--lag', `${(lag * [0.15, 0.7, 0.4][i % 3] * (i < 3 ? 1 : -1)).toFixed(1)}px`));
    if (Math.abs(lag) > 0.2) requestAnimationFrame(settle); else { running = false; words.forEach((w) => w.style.removeProperty('--lag')); }
  };
  addEventListener('scroll', () => { if (!running && scrollY < H) { running = true; requestAnimationFrame(settle); } }, { passive: true });
}
