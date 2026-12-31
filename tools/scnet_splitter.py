"""Makes models/band-splitter.onnx: python scnet_splitter.py SCNET_REPO scnet_checkpoint_musdb18.ckpt models/band-splitter.onnx

SCNet (MIT, https://github.com/starrytong/SCNet) splits a song into drums, bass, other and voice, about twice as fast as
Demucs. SCNET_REPO is a copy of that repository, the weights are in release v.1.0.6 of
https://github.com/ZFTurbo/Music-Source-Separation-Training. This writes out the network between its spectrum and back,
which js/bandsplit.js makes, for pieces of 11 seconds. The transform over time inside it becomes two plain tables.
Big tables are stored in 8 bits and the rest in 16 bits: 13 MB instead of 42.
Needs torch, onnx and onnxruntime.
"""
import math
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnx import helper, numpy_helper

FRAMES = 476


def plain(net):
    half = FRAMES // 2 + 1
    angle = 2 * math.pi * torch.arange(FRAMES).double()[:, None] * torch.arange(half).double() / FRAMES
    twice = torch.full((half,), 2.0).double()
    twice[0] = twice[-1] = 1
    size = FRAMES ** -0.5
    cos, sin = (angle.cos() * size).float(), (-angle.sin() * size).float()
    back_cos, back_sin = ((angle.cos() * twice).T * size).float(), ((-angle.sin() * twice).T * size).float()
    for f in net.separation_net.feature_conversion:
        c = f.channels // 2
        if f.inverse:
            f.forward = lambda x, c=c: x[:, :c] @ back_cos + x[:, c:] @ back_sin
        else:
            f.forward = lambda x: torch.cat([x @ cos, x @ sin], 1)

    def forward(x):
        kept = []
        for layer in net.encoder:
            x, *rest = layer(x)
            kept.append(rest)
        x = net.separation_net(x)
        for fuse, widen in net.decoder:
            skip, lengths, before = kept.pop()
            x = widen(fuse(x, skip), lengths, before)
        return x
    net.forward = forward
    return net


def shrink(target):
    # not tidied up by ONNX Runtime first, as in guitar_splitter.py: with every size known beforehand it plans its memory
    # ahead, and that plan takes 1.2 GB instead of 0.5, too much for a phone
    model = onnx.load(target)
    graph, small, steps = model.graph, [], []
    lstm = {i for n in graph.node if n.op_type == 'LSTM' for i in n.input[1:3]}
    for t in graph.initializer:
        v = numpy_helper.to_array(t)
        if v.dtype != np.float32 or v.size < 512:
            small.append(t)
        elif t.name in lstm or (v.ndim == 2 and v.size > 4096 and FRAMES not in v.shape):
            scale = np.abs(v).max(-1, keepdims=True) / 127 + 1e-12
            small += [numpy_helper.from_array(np.round(v / scale).astype(np.int8), f'{t.name}/8'), numpy_helper.from_array(scale.astype(np.float32), f'{t.name}/scale')]
            steps += [helper.make_node('Cast', [f'{t.name}/8'], [f'{t.name}/32'], to=onnx.TensorProto.FLOAT), helper.make_node('Mul', [f'{t.name}/32', f'{t.name}/scale'], [t.name])]
        else:
            small.append(numpy_helper.from_array(v.astype(np.float16), f'{t.name}/16'))
            steps.append(helper.make_node('Cast', [f'{t.name}/16'], [t.name], to=onnx.TensorProto.FLOAT))
    nodes = [*steps, *graph.node]
    del graph.initializer[:], graph.node[:], graph.value_info[:]
    graph.initializer.extend(small)
    graph.node.extend(nodes)
    onnx.save(model, target)


def main(repo, source, target):
    sys.path.insert(0, str(Path(repo)))
    from scnet.SCNet import SCNet
    torch.set_grad_enabled(False)
    net = SCNet()
    weights = torch.load(source, map_location='cpu', weights_only=True)
    print(net.load_state_dict(weights.get('state_dict', weights.get('state', weights))))
    net = plain(net.eval())
    spec = torch.randn(1, 4, 2049, FRAMES)
    torch.onnx.export(net, (spec,), target, input_names=['spec'], output_names=['stems'], opset_version=17, dynamo=False)
    shrink(target)
    a, (b,) = net(spec).numpy(), ort.InferenceSession(target).run(None, {'spec': spec.numpy()})
    print(b.shape, 'differs by', round(float(10 * np.log10(((a - b) ** 2).sum() / (a ** 2).sum())), 1), 'dB')


if __name__ == '__main__':
    main(*sys.argv[1:4])
