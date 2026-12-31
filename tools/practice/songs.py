"""Writes made-up songs whose every note, chord, beat and drum hit is known, and plays them with free soundfonts.

  python3 songs.py OUT_FOLDER KIND FIRST_SEED COUNT [unseen]

KIND: notes, chords, beats, drums, piano, full, or all. "unseen" uses other soundfonts, for songs kept aside for the final check.
Each song is a folder with mix.f32 (stereo, 44.1 kHz), the instrument alone where there is one, and truth.json.
Needs numpy, fluidsynth and the packages fluid-soundfont-gm, musescore-general-soundfont-small and timgm6mb-soundfont.
"""
import json, os, struct, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
import numpy as np

RATE = 44100
HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = {
    'seen': ['/usr/share/sounds/sf2/FluidR3_GM.sf2', '/usr/share/sounds/sf3/MuseScore_General_Lite.sf3'],
    'unseen': ['/usr/share/sounds/sf2/TimGM6mb.sf2', os.path.join(HERE, '../../vendor/alphatab/soundfont/default.sf3')],
}
TYPES = {'': [0, 4, 7], 'm': [0, 3, 7], '7': [0, 4, 7, 10], 'm7': [0, 3, 7, 10], 'maj7': [0, 4, 7, 11], 'sus4': [0, 5, 7],
         'sus2': [0, 2, 7], 'add9': [0, 2, 4, 7], '5': [0, 7], 'dim': [0, 3, 6]}
MAJOR, MINOR = [0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10]
# scale steps above the key note, with a chord type
LOOPS = {
    'major': ['0 7 9m 5', '9m 5 0 7', '0 9m 5 7', '0 5 7 5', '0 4m 5 7', '2m 7 0 0', '0 5 9m 7', '0 7 5 5', '0 7/11 9m 5', '5 7 0 9m', '0 4 5 5m', '0 10 5 0', '0 7/11 9m 0/7 5 0/4 2m 7', '0 7/11 9m 5', '0 2/6 5 7', '0 5/0 7/0 0', '9m 5 0/4 7/11'],
    'minor': ['0m 8 3 10', '0m 5m 10 3', '0m 10 8 7', '0m 8 5m 7', '0m 3 10 5', '0m 5m 0m 7'],
    'rich': ['2m7 7:7 0maj7 9m7', '0maj7 5maj7 2m7 7:7', '0add9 5sus2 9m7 7sus4', '0 0sus4 5 7sus4', '9m7 2m7 7:7 0maj7', '0 11dim 9m 5maj7'],
}
SHAPES = {'': ([0, 2, 2, 1, 0, 0], [None, 0, 2, 2, 2, 0]), 'm': ([0, 2, 2, 0, 0, 0], [None, 0, 2, 2, 1, 0]), '7': ([0, 2, 0, 1, 0, 0], [None, 0, 2, 0, 2, 0]),
          'm7': ([0, 2, 0, 0, 0, 0], [None, 0, 2, 0, 1, 0]), 'maj7': ([0, None, 1, 1, 0, None], [None, 0, 2, 1, 2, 0]), 'sus4': ([0, 2, 2, 2, 0, 0], [None, 0, 2, 2, 3, 0]),
          'sus2': (None, [None, 0, 2, 2, 0, 0]), 'add9': ([0, 2, 4, 1, 0, 0], [None, 0, 2, 4, 2, 0]), '5': ([0, 2, 2, None, None, None], [None, 0, 2, 2, None, None]), 'dim': (None, [None, 0, 1, 2, 1, None])}
OPEN = {(0, ''): [None, 3, 2, 0, 1, 0], (2, ''): [None, None, 0, 2, 3, 2], (7, ''): [3, 2, 0, 0, 0, 3], (2, 'm'): [None, None, 0, 2, 3, 1]}
STRINGS = [40, 45, 50, 55, 59, 64]
STRUMS = {4: ['D...D...D...D...', 'D...D.U...U.D.U.', 'D.......D.......', 'D..U..D.D..U..D.', 'D.DUD.DUD.DUD.DU'], 3: ['D...D...D...', 'D...D.U.D.U.', 'D...........']}
# kick, snare, hi-hat, cymbal per sixteenth; x hard, o soft
KITS = {4: [('x.......x.......', '....x.......x...', 'x.x.x.x.x.x.x.x.'), ('x.......x.x.....', '....x.......x...', 'x...x...x...x...'), ('x..x..x...x.....', '....x..o.o..x..o', 'xoxoxoxoxoxoxoxo'),
            ('x...x...x...x...', '....x.......x...', '..x...x...x...x.'), ('x.x.......x..x..', '....x.......x...', 'x.x.x.x.x.x.x.x.'), ('x.......x.......', '........x.......', 'x.x.x.x.x.x.x.x.'), ('x..x......x..x..', '....x.......x...', 'xoxoxoxxxoxoxoxo'), ('xxxxxxxxxxxxxxxx', '....x.......x...', 'x...x...x...x...'),
            ('x..x......x.x...', '....x..o.o..x...', 'xoxoxoxoxoxoxoxo'), ('........x.......', '........x.......', '..x...x...x...x.'), ('o...o...o...o...', '......o.......o.', 'x...x.x.x...x.x.'), ('x..xx..xx..xx..x', 'o..o..o...o..o..', 'x.x.x.x.x.x.x.x.'),
            ('x...........x...', '....x.......x...', 'x...x...x...x...')],
        3: [('x...........', '....x...x...', 'x...x...x...'), ('x.....x.....', '........x...', 'x.x.x.x.x.x.')]}


# speed, beats in a bar, chance of swing or triplets, chord loops, drum rows, strums, piano styles, sounds and drum kit (General MIDI numbers)
STYLES = {
    'pop': dict(bpm=(85, 130), drums=[0, 1, 4], piano=['block', 'broken', 'pulse'], guitar=[25, 27], kit=0),
    'ballad': dict(bpm=(58, 84), swing=0.3, drums=[0, 5], strums=['D.......D.......', 'D...D...D...D...'], piano=['block', 'broken', 'pulse'], guitar=[24, 25], kit=40),
    'rock': dict(bpm=(110, 165), drums=[0, 1, 4], strums=['D.D.D.D.D.D.D.D.', 'D...D.D.D...D.D.'], piano=['pulse'], guitar=[29, 30, 27], power=0.5, kit=16),
    'metal': dict(bpm=(140, 200), loops=['minor'], drums=[7], strums=['D.D.D.D.D.D.D.D.', 'DDDDDDDDDDDDDDDD'], piano=['pulse'], guitar=[30], power=1, kit=16),
    'funk': dict(bpm=(92, 118), loops=['rich'], drums=[2, 8], strums=['D..DU..UD..UD.U.', '..DU..DU..DU..DU'], piano=['stab'], guitar=[27, 26], short=0.45, kit=0),
    'reggae': dict(bpm=(66, 92), drums=[9], strums=['....D.......D...', '..D...D...D...D.'], piano=['skank'], guitar=[27], short=0.4, kit=8),
    'jazz': dict(bpm=(100, 190), swing=0.9, loops=['rich'], drums=[10], strums=['D...D...D...D...'], piano=['stab', 'block'], guitar=[26], short=0.8, kit=32),
    'bossa': dict(bpm=(110, 145), loops=['rich'], drums=[11], strums=['D..D..D...D..D..'], piano=['stab'], guitar=[24], kit=0),
    'country': dict(bpm=(90, 160), loops=['major'], drums=[5, 0], strums=['D...D.U.D...D.U.'], piano=['boom'], guitar=[25], kit=0),
    'hiphop': dict(bpm=(72, 100), loops=['minor', 'rich'], drums=[6], piano=['block', 'broken'], guitar=[26, 24], kit=25),
    'dance': dict(bpm=(118, 134), loops=['minor', 'major'], drums=[3], piano=['stab', 'pulse'], guitar=[27], kit=24),
    'waltz': dict(bpm=(90, 170), bar=3, swing=0.1, drums=[0, 1], piano=['boom', 'broken'], guitar=[24, 25], kit=0),
    'triplets': dict(bpm=(56, 80), swing=1, drums=[12], strums=['D...D...D...D...'], piano=['roll'], guitar=[25, 27], kit=0),
}


def chord(text, key):
    bass = None
    if '/' in text: text, b = text.split('/'); bass = (int(b) + key) % 12
    i = 0
    while i < len(text) and text[i].isdigit(): i += 1
    return {'root': (int(text[:i]) + key) % 12, 'type': text[i:].lstrip(':'), 'bass': bass}


def frets(c, rng):
    if (c['root'], c['type']) in OPEN and rng.random() < 0.7: return OPEN[c['root'], c['type']]
    e, a = SHAPES[c['type']]
    opts = []
    for shape, string in ((e, 0), (a, 1)):
        if shape: up = (c['root'] - STRINGS[string]) % 12; opts.append((up, [None if f is None else f + up for f in shape]))
    return min(opts, key=lambda o: o[0])[1]


class Song:
    """Beats have uneven lengths like a real player's, and every part is written in beats."""
    def __init__(self, seed, kind):
        self.seed, self.kind = seed, kind
        r = self.rng = np.random.default_rng([seed, sum(map(ord, kind))])
        self.style = list(STYLES)[seed % len(STYLES)]
        st = self.st = {'bar': 4, 'swing': 0.05, 'loops': ['major', 'major', 'minor', 'rich'], 'strums': None, 'power': 0, 'short': 1, **STYLES[self.style]}
        self.per_bar, self.bpm = st['bar'], float(r.uniform(*st['bpm']))
        self.swing = bool(r.random() < st['swing'])
        self.bars = int(np.clip(round(26 * self.bpm / 60 / self.per_bar), 8, 20))
        self.key, self.mode = int(r.integers(12)), str(r.choice(st['loops']))
        steps = r.normal(0, 0.006, self.bars * self.per_bar + 1).cumsum() * r.choice([0, 0.5, 1])
        gaps = 60 / self.bpm * (1 + steps)
        self.lead = float(r.uniform(0.2, 1.5))
        self.beats = self.lead + np.r_[0, gaps.cumsum()]
        self.loose = float(r.choice([0, 0.006, 0.012]))
        self.parts, self.info = {}, {}
        # a quiet part without drums and a half-time part, as real songs have
        self.quiet = int(r.choice([0, 0, 4])) if kind in ('full', 'beats') else 0
        self.half = self.bars - 4 if kind in ('full', 'beats', 'drums') and r.random() < 0.25 else self.bars
        self.turned = float(r.choice([0, 0, 0.3, 0.5]))  # how often another note than the root is lowest
        self.thin = float(r.choice([0, 0, 0.25, 0.5]))  # how often the player leaves notes of the chord out
        self.extra = float(r.choice([0, 0, 0.3, 0.6]))  # how often notes outside the chord pass through
        self.make_chords()

    def at(self, beat):
        whole = np.floor(beat); f = beat - whole
        if self.swing: f = np.interp(f, [0, 0.5, 1], [0, 2 / 3, 1]) if abs(f * 3 - round(f * 3)) > 0.01 else f
        return float(np.interp(whole + f, np.arange(len(self.beats)), self.beats) + max(0, beat - len(self.beats) + 1) * 60 / self.bpm)

    def play(self, part, program, beat, length, pitch, loud, late=0.0):
        t = max(0, self.at(beat) + late + self.rng.normal(0, self.loose))
        self.parts.setdefault(part, {'program': int(program), 'notes': []})['notes'].append([t, max(t + 0.05, self.at(beat + length)), int(pitch), int(np.clip(loud + self.rng.normal(0, 6), 25, 125))])

    def passing(self, part, program, c, low, high, loud=74):
        """Notes of the key that are not in the chord, as players add between the chords."""
        r = self.rng
        if r.random() >= self.extra: return
        scale = [(self.key + s) % 12 for s in (MINOR if self.mode == 'minor' else MAJOR)]
        for _ in range(int(r.integers(1, 4))): self.play(part, program, c['beat'] + int(r.integers(1, c['len'] * 2)) / 2, 0.5, int(r.choice([p for p in range(low, high) if p % 12 in scale])), loud)

    def make_chords(self):
        r = self.rng
        self.chords = []
        self.power = r.random() < self.st['power']
        loops = [str(r.choice(LOOPS[self.mode])).split() for _ in range(2)]
        pace = self.per_bar * (1 if r.random() < 0.7 else 2) if self.per_bar == 3 or r.random() < 0.75 else 2
        beat, i, total = 0, 0, self.bars * self.per_bar
        while beat < total:
            loop = loops[(beat * 2 // total) % 2]
            c = chord(loop[i % len(loop)], self.key)
            if self.power and c['type'] in ('', 'm'): c['type'] = '5'
            elif c['bass'] is None and c['type'] in ('', 'm', '7', 'm7') and r.random() < self.turned: c['bass'] = (c['root'] + TYPES[c['type']][int(r.choice([1, 1, 2]))]) % 12
            n = min(pace, total - beat)
            if n == 4 and i % 4 == 3 and r.random() < 0.3: n = 2  # a quick change at the end of the line
            self.chords.append({'beat': beat, 'len': n, **c})
            if n != min(pace, total - beat): beat += n; i += 1; self.chords.append({'beat': beat, 'len': n, **chord(loop[(i - 2) % len(loop)], self.key)})
            beat += n; i += 1

    def strum(self, part='guitar', program=25):
        r, bar = self.rng, 4 * self.per_bar
        pattern, picked = str(r.choice(self.st['strums'] or STRUMS[self.per_bar])), r.random() < (0.35 if self.st['short'] == 1 and not self.power else 0)
        for c in self.chords:
            f = c.setdefault('frets', frets(c, r))
            on = [(s, STRINGS[s] + v) for s, v in enumerate(f) if v is not None]
            if c['bass'] is not None:
                low = 40 + (c['bass'] - 4) % 12
                on = [(0, low)] + [(s, p) for s, p in on if p > low and s > 0]
            if r.random() < self.thin and len(on) > 3: on = on[:1] + [q for q in on[1:] if r.random() < 0.6]
            self.passing(part, program, c, 52, 72)
            if picked:
                order = [0, 2, 3, 4, 3, 2] if self.per_bar == 3 else [0, 2, 3, 4, 3, 4, 3, 2]
                for k in range(c['len'] * 2):
                    s, p = on[min(order[k % len(order)], len(on) - 1)]
                    self.play(part, program, c['beat'] + k / 2, min(2, c['len'] - k / 2), p, 88 if k == 0 else 74)
                continue
            hits = [(k / 4, pattern[(c['beat'] * 4 + k) % bar]) for k in range(c['len'] * 4)]
            hits = [h for h in hits if h[1] != '.']
            if not hits or hits[0][0] > 0: hits.insert(0, (0, 'D'))
            for j, (b, way) in enumerate(hits):
                end = hits[j + 1][0] if j + 1 < len(hits) else c['len']
                strings = on if way == 'D' else on[::-1][:4]
                for k, (s, p) in enumerate(strings): self.play(part, program, c['beat'] + b, (end - b) * self.st['short'], p, 92 if way == 'D' else 74, k * 0.007)

    def comp(self, part='piano', program=0):
        r = self.rng
        style = str(r.choice(self.st['piano']))
        for c in self.chords:
            steps = TYPES[c['type']]
            hand = sorted(55 + (c['root'] + s - 7) % 12 for s in steps)
            low = 36 + (c['root'] if c['bass'] is None else c['bass'])
            if r.random() < self.thin: hand = [p for p in hand if r.random() < 0.6] or hand[:1]
            self.passing(part, program, c, 57, 77)
            if style != 'boom': self.play(part, program, c['beat'], c['len'] if style != 'skank' else 0.9, low, 80)
            if style == 'block': [self.play(part, program, c['beat'], c['len'], p, 74) for p in hand]
            elif style == 'pulse': [self.play(part, program, c['beat'] + b, 0.9, p, 76 if b % 2 == 0 else 66) for b in range(c['len']) for p in hand]
            elif style == 'stab': [self.play(part, program, c['beat'] + b, 0.4, p, 78) for b in ([0, 1.5] if c['len'] < 4 else [0, 1.5, 2.5]) for p in hand if b < c['len']]
            elif style == 'skank': [self.play(part, program, c['beat'] + b + 0.5, 0.25, p, 76) for b in range(c['len']) for p in hand]
            elif style == 'boom':
                for b in range(c['len']):
                    if b == 0 or (self.per_bar == 4 and b == 2): self.play(part, program, c['beat'] + b, 0.9, low, 84)
                    else: [self.play(part, program, c['beat'] + b, 0.7, p, 70) for p in hand]
            elif style == 'roll':
                for k in range(c['len'] * 3): self.play(part, program, c['beat'] + k / 3, 1 / 3, ([*hand, *hand, *hand][:3] + [hand[0] + 12])[[0, 1, 2, -1, 2, 1][k % 6]], 72)
            else:
                for k in range(c['len'] * 2): self.play(part, program, c['beat'] + k / 2, 0.5, ([*hand, *hand, *hand][:3] + [hand[0] + 12])[[0, 1, 2, -1, 2, 1][k % 6]], 72)

    def bass(self):
        r = self.rng
        style, prog = int(r.integers(5)), int(r.choice([32, 33, 34, 38]))
        pedal = 28 + (self.key - 4) % 12
        for i, c in enumerate(self.chords):
            low = 28 + ((c['root'] if c['bass'] is None else c['bass']) - 4) % 12
            for b in range(c['len']):
                if style == 0 and b: continue
                p = low + (7 if style == 2 and b == 2 and c['type'] != 'dim' else 0)
                if style == 3 and b: p = low + int(r.choice(TYPES[c['type']]))  # walking, stepping into the next chord
                if style == 3 and b == c['len'] - 1 and b: p = 28 + (self.chords[(i + 1) % len(self.chords)]['root'] - 4) % 12 + int(r.choice([-1, 1, -2, 2]))
                if style == 4 and self.extra and i % 4 == 1: p = pedal  # stays on the key note under one chord
                self.play('bass', prog, c['beat'] + b, c['len'] if style == 0 else 0.95, p, 90)

    def tune(self, part='voice', program=53, rate=0.7, low=60):
        r = self.rng
        scale = [self.key + s for s in (MINOR if self.mode == 'minor' else MAJOR)]
        pool = [p for p in range(low, low + 20) if (p - self.key) % 12 in [(s - self.key) % 12 for s in scale]]
        i, beat, total = len(pool) // 2, 0.0, self.bars * self.per_bar
        while beat < total - 0.5:
            d = float(r.choice([0.5, 0.5, 1, 1, 1.5, 2]))
            if r.random() < rate:
                c = next(c for c in reversed(self.chords) if c['beat'] <= beat)
                i = int(np.clip(i + r.integers(-2, 3), 0, len(pool) - 1))
                if beat == int(beat) and r.random() < 0.7:
                    good = [k for k, p in enumerate(pool) if (p - c['root']) % 12 in TYPES[c['type']]]
                    i = min(good, key=lambda k: abs(k - i)) if good else i
                self.play(part, program, beat, d * 0.95, pool[i], 92)
            beat += d

    def riff(self, part='riff', program=81):
        """One short figure that repeats whatever the chord is, as in a lot of pop: its notes fit the key, not each chord."""
        r = self.rng
        home = self.key if self.mode != 'minor' else (self.key + 3) % 12
        pool = [60 + (home + s) % 12 + 12 * int(r.integers(0, 2)) for s in r.choice([0, 2, 4, 7, 9], int(r.integers(1, 4)), replace=False)]
        beats = sorted(r.choice(8, int(r.integers(2, 6)), replace=False) / 2)
        for bar in range(self.bars):
            for k, b in enumerate(beats):
                if b < self.per_bar: self.play(part, program, bar * self.per_bar + b, 0.6, pool[k % len(pool)], 88)

    def drums(self):
        r = self.rng
        kits, prog = KITS[self.per_bar], -1 - self.st['kit']
        main = kits[int(r.choice(self.st['drums']))]
        ride = 51 if self.style == 'jazz' or r.random() < 0.2 else 42
        for bar in range(self.quiet, self.bars):
            kick, snare, hat = main
            if bar >= self.half and self.per_bar == 4: kick, snare, hat = KITS[4][5]
            fill = bar % 4 == 3 and r.random() < 0.6
            n = 4 * self.per_bar
            if bar % 4 == 0 and r.random() < 0.8: self.play('drums', prog, bar * self.per_bar, 0.5, 49, 100)
            for k in range(n):
                b = bar * self.per_bar + k / 4
                if self.swing and k % 2: continue
                if fill and k >= n - 4:
                    self.play('drums', prog, b, 0.2, [48, 47, 45, 41][k - n + 4], 95)
                    continue
                for row, p in ((kick, 36), (snare, 38), (hat, ride)):
                    if row[k] != '.':
                        if p == 42 and k == 14 and r.random() < 0.15: p = 46
                        self.play('drums', prog, b, 0.2, p, 100 if row[k] == 'x' else 55)


def midi(notes, program):
    ch, ev = (9 if program < 0 else 0), []
    for on, off, p, v in notes: ev += [(on, 1, bytes([0x90 | ch, p, v])), (off, 0, bytes([0x80 | ch, p, 0]))]
    data, last = bytes([0, 0xC0 | ch, -1 - program if program < 0 else program]), 0
    for t, _, msg in sorted(ev, key=lambda e: e[:2]):
        tick = round(t * 960); d, last = tick - last, tick
        size = [d & 127]
        while d > 127: d >>= 7; size.insert(0, d & 127 | 128)
        data += bytes(size) + msg
    data += b'\0\xff\x2f\0'
    return b'MThd' + struct.pack('>IHHH', 6, 0, 1, 480) + b'MTrk' + struct.pack('>I', len(data)) + data  # 120 bpm: 960 ticks a second


def render(part, font):
    with tempfile.TemporaryDirectory() as d:
        with open(f'{d}/a.mid', 'wb') as f: f.write(midi(part['notes'], part['program']))
        subprocess.run(['fluidsynth', '-ni', '-q', '-g', '0.5', '-r', str(RATE), '-O', 'float', '-T', 'raw', '-F', f'{d}/a.raw', font, f'{d}/a.mid'], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return np.fromfile(f'{d}/a.raw', '<f4').reshape(-1, 2).T.copy()


def effects(x, rng, drive=False):
    if drive: x = np.tanh(x / (np.abs(x).max() + 1e-9) * rng.uniform(1.5, 5))
    if rng.random() < 0.5:  # a room
        n = int(RATE * rng.uniform(0.2, 0.9)); tail = np.exp(-np.arange(n) / (n / 5)) * rng.normal(0, 1, (2, n)); tail /= np.sqrt((tail ** 2).sum(1, keepdims=True))
        size = 1 << int(np.ceil(np.log2(x.shape[1] + n)))
        x = x + rng.uniform(0.1, 0.4) * np.fft.irfft(np.fft.rfft(x, size) * np.fft.rfft(tail, size), size)[:, :x.shape[1]]
    if rng.random() < 0.4:  # tone knobs
        f = np.fft.rfftfreq(x.shape[1], 1 / RATE); tilt = (np.maximum(f, 40) / 800) ** rng.uniform(-0.35, 0.25)
        x = np.fft.irfft(np.fft.rfft(x) * tilt, x.shape[1])
    return x


def build(folder, kind, seed, unseen):
    s = Song(seed, kind); r = s.rng
    guitar, piano = int(r.choice(s.st['guitar'])), int(r.choice([0, 0, 0, 1, 2, 4, 5]))
    if kind == 'notes': target = 'guitar'; s.tune('guitar', guitar, 0.9, int(r.choice([45, 52, 60])))
    elif kind == 'chords': target = str(r.choice(['guitar', 'guitar', 'piano'])); s.strum('guitar', guitar) if target == 'guitar' else s.comp('piano', piano)
    elif kind == 'piano': target = 'piano'; s.comp('piano', piano); s.tune('piano', piano, 0.7, 65)
    elif kind == 'drums': target = 'drums'; s.drums()
    elif kind == 'beats': target = 'guitar'; s.strum('guitar', guitar); (s.drums(), s.bass()) if r.random() < 0.7 else None
    else:
        target = str(r.choice(['guitar', 'piano', 'drums'])); s.strum('guitar', guitar); s.drums(); s.bass(); s.tune('voice', int(r.choice([52, 53, 54, 73, 65])), 0.6)
        if target == 'piano' or r.random() < 0.5: s.comp('piano', piano)
        if r.random() < 0.4: s.parts['pad'] = {'program': int(r.choice([48, 89, 16])), 'notes': [[s.at(c['beat']), s.at(c['beat'] + c['len']), 60 + (c['root'] + k) % 12, 60] for c in s.chords for k in TYPES[c['type']]]}
    if kind in ('full', 'chords', 'piano') and r.random() < 0.4: s.riff(program=int(r.choice([81, 80, 11, 4, 27, 88])))
    if kind == 'full' and r.random() < 0.4:  # a bare verse: only the bass and one other part play
        stop = s.at((s.bars // 2) * s.per_bar)
        keep = str(r.choice([n for n in s.parts if n not in ('bass', 'drums')]))
        for n, p in s.parts.items():
            if n not in ('bass', keep): p['notes'] = [q for q in p['notes'] if q[0] >= stop] or p['notes'][-1:]
    font = str(r.choice(FONTS['unseen' if unseen else 'seen']))
    sounds = {n: effects(render(p, font), r, p['program'] in (29, 30)) for n, p in s.parts.items()}
    size = max(x.shape[1] for x in sounds.values())
    level = {'guitar': 0.8, 'piano': 0.8, 'drums': 1, 'bass': 0.9, 'voice': 1, 'pad': 0.35, 'riff': 0.7}
    for n, x in sounds.items():
        x = x / np.sqrt((x ** 2).mean() + 1e-12) * 0.08 * level[n] * r.uniform(0.7, 1.3)
        sounds[n] = np.pad(x, ((0, 0), (0, size - x.shape[1])))
    mix = sum(sounds.values()); peak = np.abs(mix).max() / 0.9
    detune = 2 ** (float(r.choice([0, 0, 0, r.uniform(-35, 35)])) / 1200)  # plenty of records are not at A = 440
    def finish(x):
        x = x / peak
        if detune != 1: at = np.arange(0, x.shape[1] - 1, detune); x = np.stack([np.interp(at, np.arange(x.shape[1]), c) for c in x])
        return x + r.normal(0, 2e-4, x.shape)
    out = f'{folder}/{kind}-{seed}'; os.makedirs(out, exist_ok=True)
    save = lambda name, x: finish(x).astype('<f4').tofile(f'{out}/{name}.f32')
    save('mix', mix)
    if len(sounds) > 1 and kind not in ('chords', 'piano'):  # stand-ins for the splitter's output, with some of the rest leaking in
        leak = r.uniform(0.02, 0.1)
        save('stem', sounds[target] * (1 - leak) + leak * mix)
        save('harmony', sum((sounds[n] for n in sounds if n not in ('drums', 'voice')), 0 * mix) * (1 - leak) + leak * mix)
    time = lambda t: round(float(t) / detune, 4)
    truth = {'kind': kind, 'seed': seed, 'target': target, 'bpm': s.bpm * detune, 'perBar': s.per_bar, 'swing': s.swing, 'key': s.key, 'mode': s.mode, 'style': s.style, 'cents': round(1200 * np.log2(detune)), 'font': os.path.basename(font), 'program': s.parts[target]['program'],
             'beats': [time(b) for b in s.beats], 'downbeats': list(range(0, len(s.beats), s.per_bar)),
             'chords': [{'start': time(s.at(c['beat'])), 'end': time(s.at(c['beat'] + c['len'])), 'root': c['root'], 'type': c['type'], 'bass': c['bass']} for c in s.chords] if kind not in ('notes', 'drums') else [],
             'notes': [[time(a), time(b), p, v] for a, b, p, v in sorted(s.parts[target]['notes'])]}
    with open(f'{out}/truth.json', 'w') as f: json.dump(truth, f)


if __name__ == '__main__':
    folder, kind, first, count = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
    kinds = ['notes', 'chords', 'beats', 'drums', 'piano', 'full'] if kind == 'all' else [kind]
    with ThreadPoolExecutor(os.cpu_count()) as pool:
        list(pool.map(lambda a: build(folder, *a, 'unseen' in sys.argv), [(k, first + i) for k in kinds for i in range(count)]))
