"""Makes samples/indie-riff.wav: an original riff written for this app, played on plucked-string synthesis. Needs numpy."""
import sys, wave
import numpy as np

RATE, BPM = 44100, 96
rng = np.random.default_rng(4)
# open strings, low to high; each bar is 8 eighth notes of (string, fret), bass note first
TUNE = [40, 45, 50, 55, 59, 64]
BARS = [
    [(2, 3), (3, 2), (4, 1), (5, 0), (4, 1), (3, 2), (5, 0), (4, 1)],
    [(1, 0), (3, 2), (4, 1), (5, 0), (4, 1), (3, 2), (5, 3), (5, 0)],
    [(1, 3), (3, 0), (4, 1), (5, 0), (4, 3), (4, 1), (3, 0), (4, 1)],
    [(0, 3), (3, 0), (4, 0), (5, 3), (4, 0), (3, 0), (4, 3), (4, 0)],
]
ORDER = [0, 1, 2, 3, 0, 1, 2, 3]
HELD = 4  # eighths a note rings for unless its string is played again

def pluck(midi, seconds, loud):
    freq = 440 * 2 ** ((midi - 69) / 12)
    n, period = int(seconds * RATE), RATE / freq
    size = int(period - 0.5)
    burst = rng.uniform(-1, 1, size)
    burst = np.convolve(np.r_[burst, burst, burst], np.ones(4) / 4, 'same')[size:2 * size]
    burst -= np.roll(burst, size // 7) * 0.6
    frac = period - 0.5 - size
    out = np.zeros(n + size + 2)
    out[1:size + 1] = burst
    for i in range(size + 1, n):
        a, b = out[i - size], out[i - size - 1]
        x = (1 - frac) * a + frac * b
        y = (1 - frac) * b + frac * out[i - size - 2]
        out[i] = 0.4985 * (x + y)
    out = out[:n]
    out[-400:] *= np.linspace(1, 0, 400)
    return out * loud

step = 60 / BPM / 2
notes = [(b * 8 + i, s, f) for b, bar in enumerate(ORDER) for i, (s, f) in enumerate(BARS[bar])]
notes += [(64, 1, 3), (64, 2, 2), (64, 3, 0), (64, 4, 1), (64, 5, 0)]
total = int((len(ORDER) * 8 * step + 4) * RATE)
dry = np.zeros(total)
for t, s, f in notes:
    again = [u for u, r, _ in notes if r == s and u > t]
    ring = min([HELD if t < 64 else 6] + [u - t for u in again]) * step
    start = int((0.3 + t * step + (s * 0.012 if t == 64 else rng.uniform(0, 0.006))) * RATE)
    sound = pluck(TUNE[s] + f, ring, 0.9 if t % 8 == 0 else 0.62 if t % 2 else 0.7)
    dry[start:start + len(sound)] += sound
wobble = np.arange(total) - (0.012 + 0.002 * np.sin(2 * np.pi * 0.8 * np.arange(total) / RATE)) * RATE
wet = np.interp(wobble, np.arange(total), dry, left=0)
room = np.exp(-np.arange(int(0.9 * RATE)) / (0.18 * RATE)) * rng.normal(0, 1, (2, int(0.9 * RATE)))
size = 2 ** int(np.ceil(np.log2(total + room.shape[1])))
echo = np.fft.irfft(np.fft.rfft(dry, size) * np.fft.rfft(room, size), size)[:, :total]
mix = np.stack([dry + 0.35 * wet, dry - 0.15 * wet]) + 0.12 * echo / np.abs(echo).max() * np.abs(dry).max()
mix = mix / np.abs(mix).max() * 0.85
with wave.open(sys.argv[1], 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
    w.writeframes((mix.T * 32767).astype('<i2').tobytes())
