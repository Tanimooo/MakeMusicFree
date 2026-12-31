"""Trains the network that tells real guitar notes from false ones: python3 train_guitar.py OUT.js CHECK.bin TRAIN.bin[:weight[:played]] ...

The .bin files come from guitar-features.mjs: the numbers js/guitarnet.js looks at, then 1 or 0 for whether the note was played. Needs numpy.
played: how much more a played note counts than a false one. Few notes can be found in separated tracks (2.5 there, 1.2 for guitar alone).
"""
import sys, base64, numpy as np
rng = np.random.default_rng(1); H = 48
def read(p): a = np.fromfile(p, '<f4').reshape(-1, N); return a[:, :-1], a[:, -1]
N = 2 * (6 + 7 + 32 + 9) + 3 + 8 + 1
def go(p, x): h = np.maximum(0, x @ p['a'] + p['b']); return h, (h @ p['c'] + p['d'])[:, 0]
if __name__ == '__main__':
    out, check, *train = sys.argv[1:]; S = [(read(f), float(k or 1), float(more or 1)) for f, k, more in ((t.split(':') + ['', ''])[:3] for t in train)]
    X = np.concatenate([s[0][0] for s in S]); Y = np.concatenate([s[0][1] for s in S]); w = np.concatenate([k * np.where(y > 0, more, 1) for (_, y), k, more in S]); print(X.shape, Y.mean())
    p = {'a': rng.normal(0, .15, (N - 1, H)), 'b': np.zeros(H), 'c': rng.normal(0, .15, (H, 1)), 'd': np.zeros(1)}; p = {k: v.astype('f4') for k, v in p.items()}
    m = {k: 0 * v for k, v in p.items()}; v2 = {k: 0 * v for k, v in p.items()}; B, E, step = 512, 14, 0; q = w / w.sum(); total = E * (len(X) // B)
    for e in range(E):
        order = rng.choice(len(X), len(X) // B * B, p=q); L = 0
        for i in range(0, len(order), B):
            j = order[i:i + B]; x = X[j] * rng.uniform(.85, 1.15, (B, 1)).astype('f4'); h, s = go(p, x); drop = (rng.random(h.shape) > .15) / .85; h = h * drop; s = (h @ p['c'] + p['d'])[:, 0]; r = 1 / (1 + np.exp(-s)); y = Y[j]; g = ((r - y) / B)[:, None]; L += -np.mean(y * np.log(r + 1e-7) + (1 - y) * np.log(1 - r + 1e-7))
            gh = (g @ p['c'].T) * (h > 0) * drop; G = {'a': x.T @ gh, 'b': gh.sum(0), 'c': h.T @ g, 'd': g.sum(0)}; step += 1; lr = 3e-3 * min(1, step / 200) * (1 - step / (total + 1))
            for k in p:
                if k in 'ac': G[k] = G[k] + 1e-4 * p[k]
                m[k] = .9 * m[k] + .1 * G[k]; v2[k] = .999 * v2[k] + .001 * G[k] ** 2; p[k] = (p[k] - lr * (m[k] / (1 - .9 ** step)) / (np.sqrt(v2[k] / (1 - .999 ** step)) + 1e-8)).astype('f4')
        if e % 5 == 4: x, y = read(check); s = go(p, x)[1] > 0; print(e, round(L / (len(order) // B), 4), 'check: right', round(float((s == y).mean()), 4), 'F1 of candidates', round(float(2 * (s * y).sum() / (s.sum() + y.sum())), 4), flush=True)
    flat = np.concatenate([p['a'].ravel(), p['b'], p['c'].ravel(), p['d']]); size = np.abs(flat).max()
    open(out, 'w').write(f"// Made by tools/practice/train_guitar.py. Do not edit.\nexport const HIDDEN = {H}, SCALE = {size / 32767:.8g};\nexport const WEIGHTS = '{base64.b64encode(np.round(flat / size * 32767).astype('<i2').tobytes()).decode()}';\n")
