"""Makes models/chords.onnx: the ChordMini chord network, with its weights stored in half the space.

You only need this to rebuild the model; the web page does not use it. Needs onnx and numpy.
Usage: python tools/chord_net.py chordnet.onnx models/chords.onnx
chordnet.onnx is from https://huggingface.co/musetric/chordmini-onnx (MIT). js/chordnet.js works out what goes in.
"""
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

m = onnx.load(sys.argv[1])
casts = []
for t in m.graph.initializer:
    if t.data_type == TensorProto.FLOAT and np.prod(t.dims) > 256:
        name = t.name
        t.CopyFrom(numpy_helper.from_array(numpy_helper.to_array(t).astype(np.float16), name + "_f16"))
        casts.append(helper.make_node("Cast", [name + "_f16"], [name], to=TensorProto.FLOAT))
for n in reversed(casts):
    m.graph.node.insert(0, n)
onnx.checker.check_model(m)
onnx.save(m, sys.argv[2])
