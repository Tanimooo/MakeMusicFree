// The opening screen: menu, ticker, drifting headline, stickers, and the deck's waveform and recording player.
const $ = (s) => document.querySelector(s);
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

$('.ticker p').textContent = 'guitar tab  /  piano sheet music  /  drum charts  /  tweak the tempo  /  fix any note  /  or write your own  /  grab the MIDI or PDF  /  '.repeat(6);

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

if (!still) {
  const words = document.querySelectorAll('h1 b');
  const drift = () => words.forEach((w, i) => w.style.setProperty('--lag', `${(Math.min(scrollY, innerHeight) * [-0.12, -0.08, -0.04, 0][i]).toFixed(1)}px`));
  addEventListener('scroll', drift, { passive: true });
  drift();
}

// stickers can be peeled off and moved with a mouse
for (const s of document.querySelectorAll('.stickers .sticker')) {
  let x = 0, y = 0;
  s.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') s.setPointerCapture(e.pointerId); });
  s.addEventListener('pointermove', (e) => {
    if (!s.hasPointerCapture(e.pointerId)) return;
    s.style.translate = `${x += e.movementX}px ${y += e.movementY}px`;
  });
}

// ------------------------------------------------------------------ the deck

const file = $('#file'), deck = $('#deck'), busy = $('#busy'), listen = $('#listen'), seek = $('#seek'), canvas = $('#wave');
const audio = new Audio();
let peaks = [];
const time = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function drawWave() {
  const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio || 1, g = canvas.getContext('2d');
  if (!w) return;
  canvas.width = w * dpr; canvas.height = h * dpr;
  g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement), count = Math.floor(w / 5), at = audio.duration ? audio.currentTime / audio.duration : 0;
  for (let i = 0; i < count; i++) {
    const from = Math.floor(i * peaks.length / count), to = Math.max(from + 1, Math.floor((i + 1) * peaks.length / count));
    const tall = Math.max(3, Math.max(...peaks.slice(from, to)) * h);
    g.fillStyle = css.getPropertyValue(i / count < at ? '--cobalt' : '--ink');
    g.fillRect(i * 5, (h - tall) / 2, 3, tall);
  }
}
new ResizeObserver(drawWave).observe(canvas);

function showTime() {
  const total = audio.duration || 0;
  $('#clock').textContent = `${time(audio.currentTime)} / ${time(total)}`;
  seek.value = total ? audio.currentTime / total : 0;
  seek.setAttribute('aria-valuetext', `${time(audio.currentTime)} of ${time(total)}`);
  drawWave();
}
const spin = () => deck.classList.toggle('spinning', !busy.hidden || !audio.paused);

document.addEventListener('song', ({ detail }) => {
  audio.pause();
  if (audio.src) URL.revokeObjectURL(audio.src);
  $('#tape').hidden = !detail;
  if (!detail) { audio.removeAttribute('src'); return; }
  const { samples } = detail, size = Math.ceil(samples.length / 400);
  peaks = Array.from({ length: Math.ceil(samples.length / size) }, (_, i) => {
    let top = 0;
    for (let j = i * size; j < Math.min(samples.length, (i + 1) * size); j += 8) top = Math.max(top, Math.abs(samples[j]));
    return top;
  });
  const loudest = Math.max(...peaks) || 1;
  peaks = peaks.map((p) => p / loudest);
  audio.src = URL.createObjectURL(detail.file);
  showTime();
});
listen.addEventListener('click', () => { if (audio.paused) { window.api?.pause(); audio.play().catch(() => {}); } else audio.pause(); });
for (const type of ['play', 'pause']) audio.addEventListener(type, () => { listen.textContent = audio.paused ? 'Listen' : 'Pause'; spin(); });
for (const type of ['timeupdate', 'loadedmetadata', 'seeked']) audio.addEventListener(type, showTime);
seek.addEventListener('input', () => { if (audio.duration) audio.currentTime = seek.value * audio.duration; });
$('#play').addEventListener('click', () => audio.pause());

// no swapping songs while one is being written out
new MutationObserver(() => { file.disabled = !busy.hidden; deck.classList.toggle('running', !busy.hidden); spin(); }).observe(busy, { attributes: true, attributeFilter: ['hidden'] });

// a song can be dropped anywhere; js/app.js handles drops on the cassette itself
for (const type of ['dragover', 'dragleave', 'drop']) document.addEventListener(type, (e) => {
  if (!e.dataTransfer.types.includes('Files')) return;
  e.preventDefault();
  $('#top').classList.toggle('over', type === 'dragover' && !file.disabled);
  if (type !== 'drop' || file.disabled || e.target.closest?.('#drop') || !e.dataTransfer.files.length) return;
  file.files = e.dataTransfer.files;
  file.dispatchEvent(new Event('change'));
  $('#make').scrollIntoView({ block: 'nearest' });
});
$('#drop').addEventListener('drop', (e) => { if (file.disabled) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

// ------------------------------------------------------------------ when js/app.js didn't start

// Right after an update a browser can hold old and new files that don't fit together. Every button is dead then, so get
// all files again and reload, once.
async function checkApp() {
  if (window.appReady) return;
  let last = 0;
  try { last = +sessionStorage.getItem('refreshed'); sessionStorage.setItem('refreshed', Date.now()); } catch { last = Date.now(); }
  if (Date.now() - last > 60000) {
    const files = performance.getEntriesByType('resource').map((r) => r.name).filter((url) => url.startsWith(location.origin) && /\.(m?js|css)$/.test(url));
    await Promise.allSettled([location.href, ...files].map((url) => fetch(url, { cache: 'reload' }).then((r) => r.arrayBuffer())));
    location.reload();
    return;
  }
  $('#error').textContent = "The page didn't load properly, so the buttons won't work. Check your connection, then refresh.";
  $('#error').hidden = false;
}
if (document.readyState === 'complete') checkApp(); else addEventListener('load', checkApp);

// A stray pinch leaves an iPhone zoomed in by a hair, with the page hanging off one side. So only the music zooms in, and zooming back out works anywhere.
// Only Safari sends this event.
document.addEventListener('gesturestart', (e) => {
  if ((window.visualViewport?.scale ?? 1) < 1.005 && !e.target.closest?.('#paper')) e.preventDefault();
}, { passive: false });
