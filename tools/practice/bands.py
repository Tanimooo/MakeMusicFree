"""Puts a made-up band behind a real guitarist: python3 bands.py REAL_FOLDER OUT_FOLDER [TAKE] [unseen]

REAL_FOLDER holds GuitarSet songs written by real.py. Bass, drums, voice and often keys follow the recording's own chords and
beats, so the mix sounds like a song while every guitar note is known. Each song is cut to 24 seconds.
Another TAKE (a number) puts a different band behind the same guitarists.
"""
import glob, json, os, sys
from concurrent.futures import ThreadPoolExecutor
import numpy as np
from songs import FONTS, RATE, STYLES, TYPES, Song, effects, render

STYLE = {'Funk': 'funk', 'Rock': 'rock', 'Jazz': 'jazz', 'BN': 'bossa', 'SS': 'pop'}
LONG = 24

def build(src, out, unseen, take):
    truth = json.load(open(f'{src}/truth.json')); number = int(src.rsplit('-', 1)[1])
    if not truth['chords']: truth['chords'] = json.load(open(f"{os.path.dirname(src)}/strummed-{number - 1}/truth.json"))['chords']  # a solo goes over the strummed take before it
    s = Song(number + 1000 * take, 'full'); r = s.rng; beats = np.array(truth['beats'])
    n = int((beats < LONG).sum()) // 4 * 4
    if n >= len(beats): n -= 4
    s.per_bar, s.bars, s.quiet, s.half, s.power, s.swing = 4, n // 4, 0, n // 4, False, False
    s.beats, s.lead, s.bpm = beats[:n + 1], beats[0], truth['bpm']
    name = truth['style'].split('_')[1]; s.style = next(v for k, v in STYLE.items() if name.startswith(k))
    s.st = {'bar': 4, 'swing': 0, 'loops': ['major'], 'strums': None, 'power': 0, 'short': 1, **STYLES[s.style]}
    key = name.split('-')[2]; s.key, s.mode = ({'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}[key[0]] + key.count('#') - key[1:].count('b')) % 12, 'major'
    at = lambda t: int(round(np.interp(t, beats, np.arange(len(beats)))))
    s.chords = [{'beat': at(c['start']), 'len': min(n, at(c['end'])) - at(c['start']), 'root': c['root'], 'type': c['type'], 'bass': None} for c in truth['chords'] if at(c['start']) < n]
    s.chords = [c for c in s.chords if c['len'] > 0]
    s.drums(); s.bass()
    if r.random() < 0.7: s.tune('voice', int(r.choice([52, 53, 54, 73, 65])), 0.6)
    keys = r.random() < 0.5
    if keys: s.comp('piano', int(r.choice([0, 0, 1, 4, 5])))
    if r.random() < 0.3: s.parts['pad'] = {'program': int(r.choice([48, 89, 16])), 'notes': [[s.at(c['beat']), s.at(c['beat'] + c['len']), 60 + (c['root'] + k) % 12, 60] for c in s.chords for k in TYPES[c['type']]]}
    size = int(beats[n] * RATE); font = str(r.choice(FONTS['unseen' if unseen else 'seen'])); level = {'drums': 1, 'bass': 0.9, 'voice': 1, 'piano': 0.8, 'pad': 0.35}
    real = np.fromfile(f'{src}/mix.f32', '<f4').reshape(2, -1)[:, :size]
    loud = lambda x, v: x / np.sqrt((x ** 2).mean() + 1e-12) * 0.08 * v * r.uniform(0.7, 1.3)
    mix = loud(real, 0.8)
    for k, p in s.parts.items():
        x = effects(render(p, font), r)[:, :size]; mix[:, :x.shape[1]] += loud(x, level[k])
    os.makedirs(out, exist_ok=True); (mix / np.abs(mix).max() * 0.9).astype('<f4').tofile(f'{out}/mix.f32')
    end = beats[n]
    json.dump({**truth, 'keys': bool(keys), 'beats': [float(b) for b in s.beats], 'downbeats': list(range(0, n + 1, 4)), 'chords': [c for c in truth['chords'] if c['start'] < end], 'notes': [q for q in truth['notes'] if q[0] < end]}, open(f'{out}/truth.json', 'w'))

if __name__ == '__main__':
    folder, out = sys.argv[1:3]; take = next((int(a) for a in sys.argv[3:] if a.isdigit()), 0)
    songs = [d for d in glob.glob(f'{folder}/*') if os.path.basename(d).startswith(('strummed-', 'solo-'))]
    with ThreadPoolExecutor(os.cpu_count()) as pool: list(pool.map(lambda d: build(d, f"{out}/{os.path.basename(d)}", 'unseen' in sys.argv, take), songs))
