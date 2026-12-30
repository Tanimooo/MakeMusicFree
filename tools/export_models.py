"""Rebuild the piano and drum models in models/ from the original open-source projects.

You only need this to regenerate the models; the web page does not use it.
Needs torch 2.8 (newer versions dropped the exporter used here).
Usage: python tools/export_models.py <transkun dir> <ADTOF-pytorch/src dir> <out dir>
Weight files are loaded with weights_only=True, so they cannot run code.
"""
import json
import sys
from pathlib import Path

import numpy as np
import onnx
import torch
from onnx import TensorProto, helper, numpy_helper

tk_dir, adtof_dir, out = map(Path, sys.argv[1:4])
sys.path += [str(tk_dir), str(adtof_dir)]


def half(src, dst):
    """Store big float32 weights as float16 (cast back at load): half the download."""
    m = onnx.load(src)
    casts = []
    for t in m.graph.initializer:
        if t.data_type == TensorProto.FLOAT and np.prod(t.dims) > 256:
            name = t.name
            a = numpy_helper.to_array(t).astype(np.float16)
            t.CopyFrom(numpy_helper.from_array(a, name + "_f16"))
            casts.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT))
    for n in reversed(casts):
        m.graph.node.insert(0, n)
    onnx.save(m, dst)
    print(dst, Path(dst).stat().st_size // 1024, "KB")


def export(mod, arg, name, ins, outs, dyn=None):
    tmp = out / (name + ".tmp")
    torch.onnx.export(mod, (arg,), str(tmp), input_names=ins, output_names=outs,
                      dynamic_axes=dyn, opset_version=17, dynamo=False)
    half(str(tmp), str(out / (name + ".onnx")))
    tmp.unlink()


# ---- piano: Transkun (MIT) -------------------------------------------------
from transkun.ModelTransformer import Config, TransKun

conf = Config()
conf.__dict__.update(json.load(open(tk_dir / "transkun/pretrained/2.0.conf"))["Model"]["config"])
ck = torch.load(tk_dir / "transkun/pretrained/2.0.pt", map_location="cpu", weights_only=True)
print("checkpoint keys", list(ck))
tk = TransKun(conf).eval()
print(tk.load_state_dict(ck.get("best_state_dict", ck.get("state_dict")), strict=False))
tk.backbone.useGradientCheckpoint = False


class PianoNet(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.m = tk

    def forward(self, feat):
        ctx = self.m.backbone(feat, outputIndices=torch.tensor(self.m.targetMIDIPitch))[0]
        d = self.m.scorer.size
        q, k, diag = self.m.scorer.map(ctx).split([d, d, 1], -1)
        s = (q / d ** 0.5) @ k.transpose(-1, -2)  # [pitch, end, begin]
        t = torch.arange(feat.shape[1])
        return s * (t[:, None] - t[None]).abs(), diag[..., 0], ctx


class PianoHeads(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.v, self.o = tk.velocityPredictor, tk.refinedOFPredictor

    def forward(self, x):
        return self.v(x).argmax(-1).float(), self.o(x)


with torch.no_grad():
    export(PianoNet(), torch.randn(1, 691, 229, 6), "piano", ["feat"], ["score", "diag", "ctx"])
    export(PianoHeads(), torch.randn(5, 3 * tk.scorer.size), "piano-heads", ["x"], ["velocity", "offsets"],
           {"x": {0: "n"}, "velocity": {0: "n"}, "offsets": {0: "n"}})
    s = tk.framewiseFeatureExtractor.spectrogramExtractor
    torch.cat([s.win[None], s.winGen.get().t()]).numpy().astype(np.float32).tofile(out / "piano-windows.f32")

# ---- drums: ADTOF (CC BY-NC-SA) --------------------------------------------
import adtof_pytorch as A

bins = A.calculate_n_bins()
net = A.load_pytorch_weights(
    A.create_frame_rnn_model(bins).eval(),
    str(adtof_dir / "adtof_pytorch/data/adtof_frame_rnn_pytorch_weights.pth"), strict=True)
print("drum bins", bins)
with torch.no_grad():
    export(net, torch.randn(1, 500, bins, 1), "drums", ["x"], ["y"], {"x": {1: "t"}, "y": {1: "t"}})
