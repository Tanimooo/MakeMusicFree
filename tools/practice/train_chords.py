"""Step 2: trains the chord network on what chord-features.mjs wrote, and saves it as js/chordweights.js.

  python3 train_chords.py OUT.js CHECK.bin[,CHECK.bin] TRAIN.bin[:weight] ...

The same small network looks at the beat 12 times, once from each root note, and scores the ten chord types. Needs numpy.
"""
import sys, base64, numpy as np
rng = np.random.default_rng(0); W, TY, HID = 60, 10, 40
def read(path):
    a = np.fromfile(path, '<f4').reshape(-1, W + 4); x, level, song, root, kind = a[:, :W], a[:, W:W + 1], a[:, W + 1], a[:, W + 2].astype(int), a[:, W + 3].astype(int)
    before, after = np.roll(x, 1, 0), np.roll(x, -1, 0)
    before[np.r_[True, song[1:] != song[:-1]]] = 0; after[np.r_[song[1:] != song[:-1], True]] = 0
    keep = root >= 0
    return np.concatenate([before, x, after], 1)[keep], root[keep], kind[keep]
TURN = np.stack([np.concatenate([b * 12 + (np.arange(12) + r) % 12 for b in range(3 * W // 12)]) for r in range(12)])
def forward(p, x):
    z = x[:, TURN]; h = np.maximum(0, z @ p['a'] + p['b']); s = h @ p['c'] + p['d']
    return z, h, s
ROUGH = float(__import__('os').environ.get('ROUGH', 1))
def roughen(x):
    """Real recordings are messier than made-up ones: notes louder or fainter than they should be, stray notes, a bass that is missing or plays something else."""
    n = len(x); y = x.reshape(n, 3, W // 12, 12) * np.exp(rng.normal(0, .5 * ROUGH, (n, 1, W // 12, 12)) + rng.normal(0, .4 * ROUGH, (n, 3, W // 12, 1)))
    stray = (rng.random((n, 1, 1, 12)) < .08 * ROUGH) * rng.uniform(0, .5, (n, 1, 1, 12)); y = y + stray * (rng.random((n, 3, W // 12, 1)) < .5)
    y *= rng.random((n, 1, W // 12, 1)) > .1 * ROUGH
    return y.reshape(n, -1).astype('f4')
def test(p, path):
    x, root, kind = read(path); s = np.concatenate([forward(p, x[i:i + 500])[2] for i in range(0, len(x), 500)]).reshape(len(x), -1); best = s.argmax(1); r, k = best // TY, best % TY
    minor = np.isin(kind, [1, 3, 9]); plain = ~np.isin(kind, [5, 6, 8]); same = np.isin(k, [1, 3, 9]) == minor
    return f"{path} root {(r == root).mean():.3f} triad {((r == root) & same)[plain].mean():.3f} type {((r == root) & (k == kind)).mean():.3f}"
if __name__ == '__main__':
    out, check, *train = sys.argv[1:]
    sets = [(read(t.split(':')[0]), float((t.split(':') + ['1'])[1])) for t in train]
    X, R, K = (np.concatenate([s[0][i] for s in sets]) for i in range(3)); w = np.concatenate([np.full(len(s[0][0]), s[1]) for s in sets])
    print(len(X), 'beats'); p = {'a': rng.normal(0, .12, (3 * W, HID)), 'b': np.zeros(HID), 'c': rng.normal(0, .1, (HID, TY)), 'd': np.zeros(TY)}
    p = {k: v.astype('f4') for k, v in p.items()}; m = {k: 0 * v for k, v in p.items()}; v2 = {k: 0 * v for k, v in p.items()}; ave = {k: v.copy() for k, v in p.items()}
    EPOCHS, B, step = 14, 128, 0; pick = w / w.sum(); total = EPOCHS * (len(X) // B)
    for e in range(EPOCHS):
        loss = 0
        for _ in range(len(X) // B):
            i = rng.choice(len(X), B, p=pick); x = X[i] * rng.uniform(.8, 1.2, (B, 1)).astype('f4'); x[:, :W] *= rng.random((B, 1)) > .1; x[:, 2 * W:] *= rng.random((B, 1)) > .1
            x = roughen(x); z, h, s = forward(p, x); drop = (rng.random(h.shape) > .15) / .85; h = h * drop; s = h @ p['c'] + p['d']; f = s.reshape(B, -1); f = f - f.max(1, keepdims=True); q = np.exp(f); q /= q.sum(1, keepdims=True)
            y = R[i] * TY + K[i]; loss -= np.log(q[np.arange(B), y] + 1e-9).mean(); t = np.full_like(q, .03 / q.shape[1]); t[np.arange(B), y] += .97; g = ((q - t) / B).reshape(B, 12, TY)
            gh = (g @ p['c'].T) * (h > 0) * drop; G = {'c': np.einsum('brh,brt->ht', h, g), 'd': g.sum((0, 1)), 'a': np.einsum('bri,brh->ih', z, gh), 'b': gh.sum((0, 1))}
            step += 1; lr = 2e-3 * min(1, step / 200) * (1 - step / (total + 1))
            for k in p:
                if k in 'ac': G[k] = G[k] + 1e-4 * p[k]
                m[k] = .9 * m[k] + .1 * G[k]; v2[k] = .999 * v2[k] + .001 * G[k] ** 2; p[k] = (p[k] - lr * (m[k] / (1 - .9 ** step)) / (np.sqrt(v2[k] / (1 - .999 ** step)) + 1e-8)).astype('f4')
        if e % 4 == 1 or e == EPOCHS - 1: print(e, round(loss / (len(X) // B), 3), *[test(p, c) for c in check.split(',')], sep='\n  ', flush=True)
    flat = np.concatenate([p['a'].ravel(), p['b'], p['c'].ravel(), p['d']]); size = np.abs(flat).max(); q = np.round(flat / size * 32767).astype('<i2')
    open(out, 'w').write(f"// Made by tools/practice/train_chords.py. Do not edit.\nexport const HIDDEN = {HID}, SCALE = {size / 32767:.8g};\nexport const WEIGHTS = '{base64.b64encode(q.tobytes()).decode()}';\n")
