"""Makes models/beats-lean.onnx: python lean_beats.py models/beats.onnx models/beats-lean.onnx

The beat model with the same results in less memory, for phones. The attention tables (every moment against every other,
up to 288 MB each) are worked out in slices, and the weights are read from their places inside beats.onnx.
"""
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

SOURCE, TARGET = sys.argv[1:3]
SLICES, LONGEST = 8, 1500  # CHUNK in js/beats.js
raw = open(SOURCE, 'rb').read()
model = onnx.load(SOURCE)
graph = model.graph

users, made_by = {}, {o: n for n in graph.node for o in n.output}
for n in graph.node:
    for i in n.input:
        users.setdefault(i, []).append(n)
size = -(-LONGEST // SLICES)
edges = [i * size for i in range(SLICES)] + [2 ** 31 - 1]
for k, e in enumerate(edges):
    graph.initializer.append(numpy_helper.from_array(np.array([e], np.int64), f'edge{k}'))
graph.initializer.append(numpy_helper.from_array(np.array([2], np.int64), 'moments'))
replace, gone = {}, set()
for soft in graph.node:
    if soft.op_type != 'Softmax' or '/attnF/' in soft.name:  # attnF looks across pitch, which is small
        continue
    ask, (answer,) = made_by[soft.input[0]], users[soft.output[0]]
    assert ask.op_type == answer.op_type == 'MatMul' and answer.input[0] == soft.output[0]
    (q, k), v, base, new = ask.input, answer.input[1], soft.name, []
    for i in range(SLICES):
        new += [helper.make_node('Slice', [q, f'edge{i}', f'edge{i + 1}', 'moments'], [f'{base}/q{i}'], f'{base}/slice{i}'),
                helper.make_node('MatMul', [f'{base}/q{i}', k], [f'{base}/a{i}'], f'{base}/ask{i}'),
                helper.make_node('Softmax', [f'{base}/a{i}'], [f'{base}/s{i}'], f'{base}/soft{i}', axis=-1),
                helper.make_node('MatMul', [f'{base}/s{i}', v], [f'{base}/o{i}'], f'{base}/answer{i}')]
    new.append(helper.make_node('Concat', [f'{base}/o{i}' for i in range(SLICES)], list(answer.output), f'{base}/Concat', axis=2))
    replace[answer.name] = new
    gone |= {ask.name, soft.name}
nodes = [m for n in graph.node if n.name not in gone for m in replace.get(n.name, [n])]
del graph.node[:]
graph.node.extend(nodes)

for t in graph.initializer:
    if len(t.raw_data) < 1024:
        continue
    at, length = raw.find(t.raw_data), len(t.raw_data)
    assert at >= 0
    t.ClearField('raw_data')
    t.data_location = TensorProto.EXTERNAL
    for key, value in dict(location='weights', offset=at, length=length).items():
        t.external_data.add(key=key, value=str(value))
data = model.SerializeToString()
open(TARGET, 'wb').write(data)
print(len(replace), 'attention tables in slices;', round(len(data) / 1e6, 2), 'MB')
