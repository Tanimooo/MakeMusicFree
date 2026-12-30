// The 4-stage progress display: 1 splitting, 2 notes, 3 beat and key, 4 writing.
const items = [...document.querySelectorAll('#steps li')];
let split = true;

/** Moves the display to step `n`. Pass the options once, when a song starts. */
export function showStep(n, options) {
  if (options) {
    split = options.split;
    items[0].querySelector('span').textContent = split ? 'Demucs' : 'not needed';
    items[1].querySelector('span').textContent = { guitar: 'Guitar', piano: 'Piano', drums: 'Drums' }[options.instrument];
  }
  items.forEach((li, i) => {
    li.className = i === 0 && !split ? 'skipped' : i + 1 < n ? 'done' : i + 1 === n ? 'now' : '';
    if (i + 1 === n) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });
}
