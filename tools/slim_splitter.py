"""Makes models/splitter.onnx: python slim_splitter.py htdemucs_6s_fp16weights.onnx models/splitter.onnx

The published Demucs file has 25,000 steps, because everything that depends only on the length of the input is worked
out again on every run. The browser then needs over 6 GB to load it, or runs it slowly on the processor only.
The input length never changes here, so this works those values out once. The result holds the steps but no weights:
it points at the weights' places inside the published file. They are all in the last 55 MB of it, so the page downloads
only that end (`from` in js/worker.js), and the places are counted from there.
The step from sound to spectrum and back is left to js/separate.js, where a fast Fourier transform does it far quicker
than the convolutions used here.
"""
import sys

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

SOURCE, TARGET = sys.argv[1:3]
SMALL = 64 * 1024  # values up to this many numbers are stored, larger ones are still computed when loading
raw = open(SOURCE, 'rb').read()
model = onnx.load(SOURCE)
graph = model.graph
weights = {i.name: i for i in graph.initializer}
made_by = {o: n for n in graph.node for o in n.output}

# which values depend on the sound itself, not just on its length?
live = {graph.input[0].name}
for n in graph.node:
    if n.op_type != 'Shape' and any(i in live for i in n.input):
        live.update(n.output)
fixed = [i for n in graph.node if n.output[0] in live for i in n.input if i and i not in live and i not in weights]
fixed = list(dict.fromkeys(fixed))


def is_weight(t):
    n = made_by.get(t)
    return t in weights or (n is not None and n.op_type == 'Cast' and n.input[0] in weights)


def values(names, feed):
    probe = onnx.ModelProto()
    probe.CopyFrom(model)
    del probe.graph.output[:]
    probe.graph.output.extend(helper.make_empty_tensor_value_info(n) for n in names)
    o = ort.SessionOptions()
    o.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL
    s = ort.InferenceSession(probe.SerializeToString(), o)
    return dict(zip(names, s.run(None, {graph.input[0].name: feed})))


wanted = [t for t in fixed if not is_weight(t)]
silence = np.zeros((1, 2, 343980), np.float32)
known = values(wanted, silence)
# the large ones stay computed, so the values they are made from are needed too
extra, todo = {}, [t for t, v in known.items() if v.size > SMALL and v.ndim > 1]
while todo:
    for i in made_by[todo.pop()].input:
        if i and i not in live and i not in weights and not is_weight(i) and i not in known and i not in extra:
            extra[i] = 1
            todo.append(i)
if extra:
    known.update(values(list(extra), silence))
print(len(graph.node), 'steps;', len(wanted), 'fixed values;', 'large:', {k: (v.shape, v.dtype) for k, v in known.items() if v.size > SMALL})

keep, stored = set(), {}


def need(t):
    if not t or t in weights or t in stored or t in live:
        return
    n = made_by[t]
    if not is_weight(t):
        v = known[t]
        # the summed windows come from a chain of thousands of steps, so those are always stored
        if v.size <= SMALL or v.ndim == 1 and v.size < 400_000:
            stored[t] = v
            return
    if n.output[0] not in keep:
        keep.add(n.output[0])
        for i in n.input:
            need(i)


for t in fixed:
    need(t)
nodes = [n for n in graph.node if n.output[0] in keep or n.output[0] in live]
# cut out the spectrum steps, and drop everything nothing uses any more
SPEC, SPEC_OUT, WAVE_OUT = '/Reshape_2_output_0', '/Reshape_4_output_0', '/Add_4_output_0'
used, out = {SPEC_OUT, WAVE_OUT}, []
for n in reversed(nodes):
    if SPEC not in n.output and any(o in used for o in n.output):
        out.append(n)
        used.update(n.input)
nodes = out[::-1]

# weights stay where they are in the published file
held = [(i.name, i) for i in graph.initializer] + [(n.output[0], n.attribute[0].t) for n in nodes if n.op_type == 'Constant']
nodes = [n for n in nodes if n.op_type != 'Constant']
init = []
for name, i in held:
    if name not in used:
        continue
    size = len(i.raw_data)
    if size < 1024:
        small = TensorProto()
        small.CopyFrom(i)
        small.name = name
        init.append(small)
        continue
    at = raw.find(i.raw_data)
    assert at >= 0
    ref = TensorProto(name=name, data_type=i.data_type, dims=i.dims, data_location=TensorProto.EXTERNAL)
    for k, v in dict(location='weights', offset=at, length=size).items():
        ref.external_data.add(key=k, value=str(v))
    init.append(ref)
places = [e for i in init for e in i.external_data if e.key == 'offset']
start = min(int(e.value) for e in places)
print('the weights start at', start)
for e in places:
    e.value = str(int(e.value) - start)
for name, v in stored.items():
    if name in used:
        init.append(numpy_helper.from_array(v, name))
F = TensorProto.FLOAT
inputs = [graph.input[0], helper.make_tensor_value_info(SPEC, F, [1, 4, 2048, 336])]
outputs = [helper.make_tensor_value_info(SPEC_OUT, F, [1, 6, 2, 2, 2048, 336]), helper.make_tensor_value_info(WAVE_OUT, F, [1, 6, 2, 343980])]
for n in nodes:  # friendlier names for the page
    for names in (n.input, n.output):
        for k, name in enumerate(names):
            names[k] = {SPEC: 'spec', SPEC_OUT: 'spectra', WAVE_OUT: 'waves'}.get(name, name)
inputs[1].name, outputs[0].name, outputs[1].name = 'spec', 'spectra', 'waves'
slim = helper.make_model(helper.make_graph(nodes, 'splitter', inputs, outputs, init), opset_imports=model.opset_import, ir_version=model.ir_version)
data = slim.SerializeToString()
open(TARGET, 'wb').write(data)
from collections import Counter
print(len(nodes), 'steps left;', round(len(data) / 1e6, 2), 'MB;', Counter(n.op_type for n in nodes).most_common(40))
