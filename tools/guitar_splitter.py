"""Makes models/guitar-splitter.onnx: python guitar_splitter.py becruily_piano_guitar.ckpt models/guitar-splitter.onnx

The checkpoint is https://huggingface.co/becruily/bs-roformer-piano-guitar (CC BY-NC 4.0), a BS-RoFormer that finds the
guitar and the piano in a song. This writes the same network out plainly, with a few changes for browsers:
- a fixed length of 6 seconds, and the way to a spectrum and back is left to js/guitarsplit.js
- the weights are stored in 8 bits and turned back into 32 bits when the model loads: 25 MB instead of 127, and the
  difference is some 20 dB below the sound itself
- attention over time goes a few bands at a time, and nothing takes more than eight inputs, because of the limits of
  graphics cards
With a third argument it works in smaller slices, which needs less memory: models/guitar-splitter-lean.onnx, for phones.
Needs torch, onnx and onnxruntime.
"""
import sys

import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnx import helper, numpy_helper
from torch import nn

FRAMES, DIM, DEPTH, HEADS, HEAD = 517, 192, 12, 4, 48
BANDS = [2] * 24 + [4] * 8 + [8] * 2 + [24] * 4 + [48] * 4 + [96] * 4 + [128, 129]
STEMS = ['piano', 'guitar']


class Norm(nn.Module):
    def __init__(self, dim):
        super().__init__()
        self.gamma, self.scale = nn.Parameter(torch.ones(dim)), dim ** 0.5

    def forward(self, x):
        return x / (x * x).sum(-1, keepdim=True).sqrt().clamp(min=1e-12) * (self.scale * self.gamma)


class Turn(nn.Module):  # rotary position: each pair of numbers is turned by an angle that grows with the place
    def __init__(self):
        super().__init__()
        self.freqs = nn.Parameter(torch.ones(HEAD // 2))

    def forward(self, x):
        n = x.shape[2]
        angle = torch.arange(n)[:, None] * self.freqs
        a, b = x.reshape(-1, HEADS, n, HEAD // 2, 2).unbind(-1)
        return torch.stack((a * angle.cos() - b * angle.sin(), b * angle.cos() + a * angle.sin()), -1).reshape(-1, HEADS, n, HEAD)


class Attention(nn.Module):
    def __init__(self):
        super().__init__()
        self.rotary_embed, self.norm = Turn(), Norm(DIM)
        self.to_qkv, self.to_gates = nn.Linear(DIM, 3 * HEADS * HEAD, bias=False), nn.Linear(DIM, HEADS)
        self.to_out = nn.Sequential(nn.Linear(HEADS * HEAD, DIM, bias=False))

    def forward(self, x):
        n = x.shape[1]
        x = self.norm(x)
        q, k, v = self.to_qkv(x).reshape(-1, n, 3, HEADS, HEAD).permute(2, 0, 3, 1, 4).unbind(0)
        heard = torch.softmax(self.rotary_embed(q) @ self.rotary_embed(k).transpose(-1, -2) * HEAD ** -0.5, -1) @ v
        heard = heard * self.to_gates(x).sigmoid().permute(0, 2, 1)[..., None]
        return self.to_out(heard.permute(0, 2, 1, 3).reshape(-1, n, HEADS * HEAD))


class Think(nn.Module):
    def __init__(self):
        super().__init__()
        self.net = nn.Sequential(Norm(DIM), nn.Linear(DIM, 4 * DIM), nn.GELU(), nn.Identity(), nn.Linear(4 * DIM, DIM))

    def forward(self, x):
        return self.net(x)


class Block(nn.Module):
    def __init__(self, slices, thoughts=1):
        super().__init__()
        self.layers, self.slices, self.thoughts = nn.ModuleList([nn.ModuleList([Attention(), Think()])]), slices, thoughts

    def forward(self, x):
        attend, think = self.layers[0]
        x = sliced(attend, x, self.slices) + x
        return sliced(think, x, self.thoughts) + x


def sliced(work, x, slices):
    cuts = [round(i * int(x.shape[0]) / slices) for i in range(slices + 1)]
    return join([work(x[a:b]) for a, b in zip(cuts, cuts[1:])], 0)


def join(parts, dim):
    while len(parts) > 1:
        parts = [torch.cat(parts[i:i + 6], dim) if len(parts[i:i + 6]) > 1 else parts[i] for i in range(0, len(parts), 6)]
    return parts[0]


class Bands(nn.Module):
    def __init__(self):
        super().__init__()
        self.to_features = nn.ModuleList([nn.Sequential(Norm(4 * n), nn.Linear(4 * n, DIM)) for n in BANDS])

    def forward(self, x):
        at, out = 0, []
        for n, f in zip(BANDS, self.to_features):
            out.append(f(x[:, at:at + 4 * n])[:, None])
            at += 4 * n
        return join(out, 1)


class Mask(nn.Module):
    def __init__(self):
        super().__init__()
        self.to_freqs = nn.ModuleList([nn.Sequential(nn.Sequential(nn.Linear(DIM, 2 * DIM), nn.Tanh(), nn.Linear(2 * DIM, 8 * n))) for n in BANDS])

    def forward(self, x):
        out = []
        for i, (n, f) in enumerate(zip(BANDS, self.to_freqs)):
            y = f(x[:, i])
            out.append(y[:, :4 * n] * y[:, 4 * n:].sigmoid())
        return join(out, 1)


class Splitter(nn.Module):
    """spec: [time, 1025 pitches x (left real, left imaginary, right real, right imaginary)]. Gives what to multiply it by for each stem."""
    def __init__(self, lean=False):
        super().__init__()
        self.band_split, self.final_norm = Bands(), Norm(DIM)
        self.layers = nn.ModuleList([nn.ModuleList([Block(24, 6), Block(8, 6)] if lean else [Block(6), Block(1)]) for _ in range(DEPTH)])
        self.mask_estimators = nn.ModuleList([Mask() for _ in STEMS])

    def forward(self, spec):
        x = self.band_split(spec)
        for along_time, along_pitch in self.layers:
            x = along_pitch(along_time(x.permute(1, 0, 2)).permute(1, 0, 2))
        x = self.final_norm(x)
        return tuple(m(x) for m in self.mask_estimators)


def shrink(target):
    """Works out everything that never changes, then stores the big tables in 8 bits."""
    options = ort.SessionOptions()
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    options.optimized_model_filepath = target
    ort.InferenceSession(open(target, 'rb').read(), options)
    model = onnx.load(target)
    graph, small, steps = model.graph, [], []
    for t in graph.initializer:
        v = numpy_helper.to_array(t)
        if v.ndim != 2 or v.size < 4096 or v.dtype != np.float32:
            small.append(t)
            continue
        scale = np.abs(v).max(1, keepdims=True) / 127 + 1e-12
        small += [numpy_helper.from_array(np.round(v / scale).astype(np.int8), f'{t.name}/8'), numpy_helper.from_array(scale.astype(np.float32), f'{t.name}/scale')]
        steps += [helper.make_node('Cast', [f'{t.name}/8'], [f'{t.name}/32'], to=onnx.TensorProto.FLOAT), helper.make_node('Mul', [f'{t.name}/32', f'{t.name}/scale'], [t.name])]
    nodes = [*steps, *graph.node]
    del graph.initializer[:], graph.node[:], graph.value_info[:]
    graph.initializer.extend(small)
    graph.node.extend(nodes)
    onnx.save(model, target)


def main(source, target, lean=False):
    torch.set_grad_enabled(False)
    net = Splitter(lean).eval()
    weights = {k: v.float() for k, v in torch.load(source, map_location='cpu', weights_only=True).items() if not k.startswith('mask_estimators.2.')}  # "other" is not used
    print(net.load_state_dict(weights))
    spec = torch.randn(FRAMES, 4100)
    torch.onnx.export(net, (spec,), target, input_names=['spec'], output_names=STEMS, opset_version=20, dynamo=False)

    shrink(target)
    if lean:  # ONNX Runtime plans less far ahead, and needs less memory, when it is not told the length beforehand
        model = onnx.load(target)
        for v in [*model.graph.input, *model.graph.output]:
            v.type.tensor_type.shape.dim[0].dim_param = 'time'
        onnx.save(model, target)

    out = ort.InferenceSession(target).run(None, {'spec': spec.numpy()})
    for name, a, b in zip(STEMS, net(spec), out):
        print(name, 'differs by', round(float(10 * np.log10(((a.numpy() - b) ** 2).sum() / (b ** 2).sum())), 1), 'dB')


if __name__ == '__main__':
    main(*sys.argv[1:4])
