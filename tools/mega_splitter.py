"""Makes models/guitar-mega.onnx: python mega_splitter.py mvsep_mega53_guitar.safetensors models/guitar-mega.onnx

The weights are the guitar part of MVSep Mega 53 (MIT), a BS-RoFormer that finds 53 instruments:
https://huggingface.co/lumabeat/mvsep-mega53-guitar. It is the best guitar splitter tried so far, and some 2.5 times the
work of guitar-splitter.onnx, so the app only uses it on graphics cards. As in guitar_splitter.py, the network is written
out plainly, the spectrum is made in js/guitarsplit.js, and the weights are stored in 8 bits. Also:
- it takes any length, so that the app can check a graphics card on a fraction of a second. Pieces of 6 seconds work as
  well as the 20 seconds it was trained on need far more memory
- questions, keys and values are separate steps, because together they are too big for one buffer of a graphics card
Needs torch, safetensors, onnx and onnxruntime.
"""
import sys

import numpy as np
import torch
from safetensors.torch import load_file
from torch import nn

from guitar_splitter import join, shrink

DIM, DEPTH, HEADS, HEAD, LONGEST, SLICES = 256, 12, 8, 64, 1024, 8
BANDS = [2] * 24 + [4] * 12 + [12] * 8 + [24] * 8 + [48] * 8 + [128, 129]


class Norm(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.gamma, self.scale = nn.Parameter(torch.ones(dim)), dim ** 0.5

    def forward(self, x):
        return x / (x * x).sum(-1, keepdim=True).sqrt().clamp(min=1e-12) * (self.scale * self.gamma)


class Attention(nn.Module):
    def __init__(self):
        super().__init__()
        self.norm, self.to_gates = Norm(DIM), nn.Linear(DIM, HEADS)
        self.q, self.k, self.v = [nn.Linear(DIM, HEADS * HEAD, bias=False) for _ in range(3)]
        self.to_out = nn.Sequential(nn.Linear(HEADS * HEAD, DIM, bias=False))

    def forward(self, x, angles, batch, length):  # one of batch and length is -1: whatever it turns out to be
        x = self.norm(x)
        cos, sin = angles

        def heads(table):
            return table(x).reshape(batch, length, HEADS, HEAD).permute(0, 2, 1, 3)

        def turn(x):
            a, b = x.reshape(batch, HEADS, length, HEAD // 2, 2).unbind(-1)
            return torch.stack((a * cos - b * sin, b * cos + a * sin), -1).reshape(batch, HEADS, length, HEAD)
        heard = torch.softmax(turn(heads(self.q)) @ turn(heads(self.k)).transpose(-1, -2) * HEAD ** -0.5, -1) @ heads(self.v)
        heard = heard * self.to_gates(x).sigmoid().permute(0, 2, 1)[..., None]
        return self.to_out(heard.permute(0, 2, 1, 3).reshape(batch, length, HEADS * HEAD))


class Think(nn.Module):
    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(Norm(DIM), nn.Linear(DIM, 4 * DIM), nn.GELU(), nn.Identity(), nn.Linear(4 * DIM, DIM))

    def forward(self, x):
        return self.net(x)


class Block(nn.Module):
    def __init__(self):
        super().__init__()
        self.layers = nn.ModuleList([nn.ModuleList([Attention(), Think()])])

    def forward(self, x, angles, along_time):
        attend, think = self.layers[0]
        if along_time:  # a few bands at a time
            cuts = [round(i * len(BANDS) / SLICES) for i in range(SLICES + 1)]
            x = join([attend(x[a:b], angles, b - a, -1) for a, b in zip(cuts, cuts[1:])], 0) + x
        else:
            x = attend(x, angles, -1, len(BANDS)) + x
        return think(x) + x


class Splitter(nn.Module):
    """spec: [time, 1025 pitches x (left real, left imaginary, right real, right imaginary)]. Gives what to multiply it by for the guitar."""
    def __init__(self):
        super().__init__()
        self.band_split = nn.Module()
        self.band_split.to_features = nn.ModuleList([nn.Sequential(Norm(4 * n), nn.Linear(4 * n, DIM)) for n in BANDS])
        self.final_norm = Norm(DIM)
        self.layers = nn.ModuleList([nn.ModuleList([Block(), Block()]) for _ in range(DEPTH)])
        self.mask_estimators = nn.ModuleList([nn.Module()])
        self.mask_estimators[0].to_freqs = nn.ModuleList([nn.Sequential(nn.Sequential(nn.Linear(DIM, 2 * DIM), nn.Tanh(), nn.Linear(2 * DIM, 8 * n))) for n in BANDS])
        angle = torch.arange(LONGEST)[:, None] / 10000 ** (torch.arange(0, HEAD, 2) / HEAD)
        self.register_buffer('cos', angle.cos(), persistent=False)
        self.register_buffer('sin', angle.sin(), persistent=False)
        self.register_buffer('audible', torch.ones(4100), persistent=False)
        self.audible[:4] = 0  # as in training, nothing at 0 Hz

    def forward(self, spec):
        at, x = 0, []
        for n, f in zip(BANDS, self.band_split.to_features):
            x.append(f(spec[:, at:at + 4 * n])[:, None])
            at += 4 * n
        x, time = join(x, 1), spec.shape[0]
        in_time, in_pitch = (self.cos[:time], self.sin[:time]), (self.cos[:len(BANDS)], self.sin[:len(BANDS)])
        for along_time, along_pitch in self.layers:
            x = along_pitch(along_time(x.permute(1, 0, 2), in_time, True).permute(1, 0, 2), in_pitch, False)
        x, out = self.final_norm(x), []
        for i, (n, f) in enumerate(zip(BANDS, self.mask_estimators[0].to_freqs)):
            y = f(x[:, i])
            out.append(y[:, :4 * n] * y[:, 4 * n:].sigmoid())
        return join(out, 1) * self.audible


def main(source, target):
    torch.set_grad_enabled(False)
    net, weights = Splitter().eval(), {}
    for name, v in load_file(source).items():
        if name.endswith('to_qkv.weight'):
            for part, w in zip('qkv', v.float().chunk(3)):
                weights[name.replace('to_qkv', part)] = w
        else:
            weights[name] = v.float()
    print(net.load_state_dict(weights))
    spec = torch.randn(48, 4100)
    torch.onnx.export(net, (spec,), target, input_names=['spec'], output_names=['guitar'], opset_version=20, dynamo=False, dynamic_axes={'spec': {0: 'time'}, 'guitar': {0: 'time'}})
    shrink(target)

    import onnxruntime as ort
    session = ort.InferenceSession(target)
    for frames in (48, 90):
        spec = torch.randn(frames, 4100)
        a, (b,) = net(spec).numpy(), session.run(None, {'spec': spec.numpy()})
        print(b.shape, 'differs by', round(float(10 * np.log10(((a - b) ** 2).sum() / (a ** 2).sum())), 1), 'dB')


if __name__ == '__main__':
    main(*sys.argv[1:3])
