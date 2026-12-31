// PDF and photo export: draws the score onto A4 pages, then packs the pages into one file.
const PAGE_W = 2480, PAGE_H = 3508, MARGIN = 140; // A4 at 300 dots per inch
const EDGE = 30; // room inside that for what alphaTab draws left of the lines: the instrument name and bar numbers
const LAYOUT_W = 1000; // how wide the music is laid out, in alphaTab's own pixels: sets how big the notes print

/** The settings the score is shown with, changed to draw black on white pictures. */
function paperSettings(shown, scale) {
  const { LayoutMode, NotationElement, model: { JsonConverter, Color } } = window.alphaTab;
  // a copy, so the score on screen stays as it is; it also carries over the name of the music font
  const settings = JsonConverter.jsObjectToSettings(JsonConverter.settingsToJsObject(shown));
  settings.core.engine = 'html5';
  settings.core.enableLazyLoading = false;
  settings.display.layoutMode = LayoutMode.Page;
  settings.display.scale = scale;
  settings.display.padding = [EDGE / (window.devicePixelRatio || 1), 0];
  settings.notation.elements.set(NotationElement.ScoreTitle, true); // phones leave it off the screen
  const colors = { mainGlyphColor: [0, 0, 0], scoreInfoColor: [0, 0, 0], barSeparatorColor: [0, 0, 0], secondaryGlyphColor: [90, 90, 90], barNumberColor: [90, 90, 90], staffLineColor: [120, 120, 120] };
  for (const [name, rgb] of Object.entries(colors)) settings.display.resources[name] = new Color(...rgb, 255);
  return settings;
}

/** Draws a score (alphaTab's Score object) and returns one canvas per page. */
export async function drawPages(score, shown) {
  // alphaTab's pictures come out devicePixelRatio times larger than asked for
  const ratio = window.devicePixelRatio || 1, width = PAGE_W - 2 * MARGIN;
  const { NotationElement } = window.alphaTab;
  const settings = paperSettings(shown, width / LAYOUT_W / ratio);
  const title = settings.display.resources.elementFonts.get(NotationElement.ScoreTitle), pen = document.createElement('canvas').getContext('2d');
  pen.font = title.toCssString();
  title.size *= Math.min(1, LAYOUT_W * 0.94 / pen.measureText(score.title).width); // a long title gets smaller letters
  await document.fonts.load(`34px ${settings.display.resources.smuflFontFamilyName}`);
  const parts = await new Promise((resolve, reject) => {
    const r = new window.alphaTab.rendering.ScoreRenderer(settings), list = [];
    r.width = width / ratio;
    r.partialRenderFinished.on((p) => { if (p.renderResult && p.height > 0) list.push(p); });
    r.error.on(reject);
    r.postRenderFinished.on(() => resolve(list));
    r.renderScore(score, [0]);
  });
  if (!parts.length) throw new Error('Nothing was drawn');
  parts.sort((a, b) => a.y - b.y || a.x - b.x);
  const pages = [];
  let ctx = null, pageStart = 0;
  for (const p of parts) {
    const y = p.y * ratio, h = p.height * ratio;
    if (!ctx || (y + h - pageStart > PAGE_H - 2 * MARGIN && y > pageStart)) {
      const c = document.createElement('canvas');
      c.width = PAGE_W; c.height = PAGE_H;
      ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, PAGE_W, PAGE_H);
      pages.push(c);
      pageStart = y;
    }
    ctx.drawImage(p.renderResult, MARGIN + p.x * ratio, MARGIN + y - pageStart, p.width * ratio, h);
  }
  return pages;
}

const blob = (canvas, type, quality) => new Promise((r) => { canvas.toBlob(r, type, quality); });
const bytes = async (b) => new Uint8Array(await b.arrayBuffer());

/** A minimal PDF with one full-page picture per page. */
export async function toPdf(pages, title) {
  const enc = new TextEncoder(), chunks = [], offsets = [];
  let size = 0;
  const add = (d) => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); size += b.length; };
  const obj = (n, ...body) => { offsets[n] = size; add(`${n} 0 obj\n`); body.forEach(add); add('\nendobj\n'); };
  const hex = `FEFF${[...title].flatMap((c) => c.split('')).map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}`;
  add('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Title <${hex}> /Producer (TrainTanmay Music) >>`);
  for (const [i, page] of pages.entries()) {
    const n = 4 + i * 3, jpg = await bytes(await blob(page, 'image/jpeg', 0.92)), draw = 'q 595 0 0 842 0 0 cm /P Do Q';
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /P ${n + 1} 0 R >> >> /Contents ${n + 2} 0 R >>`);
    obj(n + 1, `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, '\nendstream');
    obj(n + 2, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
  }
  const at = size, count = offsets.length;
  add(`xref\n0 ${count}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${at}\n%%EOF`);
  return new Blob(chunks, { type: 'application/pdf' });
}

/** One picture when the song fits on a page, otherwise a zip with a picture per page. */
export async function toPhotos(pages, name) {
  if (pages.length === 1) return { file: await blob(trim(pages[0]), 'image/png'), ext: 'png' };
  const files = [];
  for (const [i, p] of pages.entries()) files.push([fileName(`${name} - page ${i + 1}.png`), await bytes(await blob(p, 'image/png'))]);
  return { file: zip(files), ext: 'zip' };
}

/** Opens the browser's print window with these pages. */
export function printPages(pages) {
  document.getElementById('print-pages')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'print-pages';
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const doc = frame.contentDocument, style = doc.createElement('style');
  style.textContent = '@page { size: A4; margin: 0 } body { margin: 0 } img { display: block; width: 100%; break-after: page } img:last-child { break-after: auto }';
  doc.head.append(style);
  const imgs = pages.map((p) => { const img = doc.createElement('img'); img.src = p.toDataURL('image/png'); doc.body.append(img); return img; });
  Promise.all(imgs.map((i) => i.decode())).then(() => frame.contentWindow.print());
}

function trim(page) { // cut the empty bottom off a single short page
  const { data } = page.getContext('2d').getImageData(0, 0, page.width, page.height);
  let last = data.length - 4;
  while (last > 0 && data[last] > 250) last -= 4;
  const h = Math.min(page.height, Math.ceil(last / 4 / page.width) + MARGIN);
  const c = document.createElement('canvas');
  c.width = page.width; c.height = h;
  c.getContext('2d').drawImage(page, 0, 0);
  return c;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function zip(files) {
  const enc = new TextEncoder(), out = [], index = [];
  let at = 0;
  for (const [name, data] of files) {
    const n = enc.encode(name);
    let crc = -1;
    for (const b of data) crc = CRC[(crc ^ b) & 255] ^ (crc >>> 8);
    const mid = [20, 0x800, 0, 0, 0x21]; // version, names are UTF-8, not compressed, time, date
    const head = (sig, extra, tail) => {
      const v = new DataView(new ArrayBuffer((extra ? 6 : 4) + 26 + tail.length * 2 + (extra ? 4 : 0)));
      let o = 0;
      const u16 = (x) => { v.setUint16(o, x, true); o += 2; }, u32 = (x) => { v.setUint32(o, x, true); o += 4; };
      u32(sig); if (extra) u16(20);
      mid.forEach(u16); u32((crc ^ -1) >>> 0); u32(data.length); u32(data.length); u16(n.length);
      tail.forEach(u16); if (extra) u32(at);
      return new Uint8Array(v.buffer, 0, o);
    };
    index.push(head(0x02014b50, true, [0, 0, 0, 0, 0, 0]), n);
    const local = head(0x04034b50, false, [0]);
    out.push(local, n, data);
    at += local.length + n.length + data.length;
  }
  const dir = index.reduce((s, b) => s + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, dir, true); end.setUint32(16, at, true);
  return new Blob([...out, ...index, end.buffer], { type: 'application/zip' });
}

/** Without the characters Windows does not allow in a file name. */
const fileName = (name) => name.replace(/[\\/:*?"<>|]/g, '_');

export async function save(file, name) {
  // Opened from an iPhone home screen, a download can fill the screen with no way back (WebKit bug 236943),
  // so use the share sheet there, which has "Save to Files".
  if (navigator.standalone) {
    const files = [new File([file], fileName(name), { type: file.type || 'application/octet-stream' })];
    if (navigator.canShare?.({ files })) {
      try { await navigator.share({ files }); return; }
      catch (e) { if (e.name === 'AbortError') return; } // closed on purpose; anything else: download after all
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = fileName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
