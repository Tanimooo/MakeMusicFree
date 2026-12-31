"""Makes models/splitter-lean.onnx: python lean_splitter.py models/splitter.onnx models/splitter-lean.onnx

The same splitter with the same results, in a quarter of the memory, for phones, which run it on the processor.
They close a page that uses 1.5 to 2 GB, and splitter.onnx needs 2.3 GB:
- ONNX Runtime hands the memory of a finished value on to later values of the same size, and only lets go of it after the
  last of them. In a network shaped like a U that keeps nearly everything until the end. So each block goes into a loop
  that runs once: whatever is made inside a loop is let go when the loop ends.
- The attention tables (every moment against every other, 231 MB each) are worked out in slices.
It is about 15% slower, so computers keep using splitter.onnx.
"""
import re
import sys
from collections import Counter

import onnx
from onnx import TensorProto, helper, numpy_helper, shape_inference
import numpy as np

SOURCE, TARGET = sys.argv[1:3]
SLICES = 8
model = onnx.load(SOURCE, load_external_data=False)
graph = model.graph
inferred = shape_inference.infer_shapes(model).graph
info = {v.name: v.type.tensor_type for v in [*inferred.value_info, *inferred.output, *inferred.input]}
length = lambda name, axis: info[name].shape.dim[axis].dim_value

# attention in slices: a few of the moments that ask, against all the moments that answer
users = {}
for n in graph.node:
    for i in n.input:
        users.setdefault(i, []).append(n)
made_by = {o: n for n in graph.node for o in n.output}
replace, drop = {}, set()
for soft in graph.node:
    if soft.op_type != 'Softmax':
        continue
    ask, (answer,) = made_by[soft.input[0]], users[soft.output[0]]
    assert ask.op_type == answer.op_type == 'MatMul' and len(users[soft.input[0]]) == 1
    (q, k), v, base = ask.input, answer.input[1], soft.name
    total = length(q, 1)
    assert total % SLICES == 0
    sizes = f'{base}/sizes'
    graph.initializer.append(numpy_helper.from_array(np.full(SLICES, total // SLICES, np.int64), sizes))
    new = [helper.make_node('Split', [q, sizes], [f'{base}/q{i}' for i in range(SLICES)], f'{base}/Split', axis=1)]
    for i in range(SLICES):
        new += [helper.make_node('MatMul', [f'{base}/q{i}', k], [f'{base}/a{i}'], f'{base}/ask{i}'),
                helper.make_node('Softmax', [f'{base}/a{i}'], [f'{base}/s{i}'], f'{base}/soft{i}', axis=-1),
                helper.make_node('MatMul', [f'{base}/s{i}', v], [f'{base}/o{i}'], f'{base}/answer{i}')]
    new.append(helper.make_node('Concat', [f'{base}/o{i}' for i in range(SLICES)], list(answer.output), f'{base}/Concat', axis=1))
    replace[answer.name] = new
    drop |= {ask.name, soft.name}
nodes = [m for n in graph.node if n.name not in drop for m in replace.get(n.name, [n])]


def block(n):
    found = re.match(r'/(t?(?:en|de)coder\.\d(?:/dconv/layers\.\d)?|crosstransformer/layers(?:_t)?\.\d)/', n.name)
    return found and found[1]


blocks, inside, last = {}, {}, None  # each run of neighbouring steps with the same name is a block, so blocks never wait for each other in a circle
for k, n in enumerate(nodes):
    if block(n):
        if block(n) != last:
            at = f'{block(n)}#{k}'
        blocks.setdefault(at, []).append(n)
        inside[n.name] = at
    last = block(n)
needed = Counter(i for n in nodes for i in n.input)
outputs = {o.name for o in graph.output}
graph.initializer.extend([numpy_helper.from_array(np.array(1, np.int64), 'once'), numpy_helper.from_array(np.array(True), 'yes'),
                          numpy_helper.from_array(np.array(0, np.float32), 'nothing')])


def loop(name, steps):
    here = Counter(i for n in steps for i in n.input)
    out = [o for n in steps for o in n.output if o and (needed[o] > here[o] or o in outputs)]
    value = lambda n, kind=TensorProto.FLOAT, shape=None: helper.make_tensor_value_info(n, kind, shape)
    for o in out:
        assert info[o].elem_type == TensorProto.FLOAT, o
    body = helper.make_graph(
        [*steps, helper.make_node('Identity', [f'{name}/go'], [f'{name}/on'], f'{name}/on')], name,
        [value(f'{name}/turn', TensorProto.INT64, []), value(f'{name}/go', TensorProto.BOOL, []), *(value(f'{o}/before') for o in out)],
        [value(f'{name}/on', TensorProto.BOOL, []), *(value(f'{o}/in') for o in out)])
    for n in body.node:  # names inside and outside must differ
        for names in (n.input, n.output):
            for k, i in enumerate(names):
                if i in out:
                    names[k] = f'{i}/in'
    return helper.make_node('Loop', ['once', 'yes', *['nothing'] * len(out)], out, name, body=body)


# blocks take the place of their last step; put everything in an order that works
todo = [n for n in nodes if n.name not in inside] + [loop(k, v) for k, v in blocks.items()]


def takes(n):
    if n.op_type != 'Loop':
        return set(n.input)
    own = {o for m in n.attribute[0].g.node for o in m.output} | {i.name for i in n.attribute[0].g.input}
    return (set(n.input) | {i for m in n.attribute[0].g.node for i in m.input}) - own


have, order = {i.name for i in [*graph.initializer, *graph.input]} | {''}, []
place = {n.name: k for k, n in enumerate(nodes)}
todo.sort(key=lambda n: place.get(n.name, place[blocks[n.name][-1].name] if n.op_type == 'Loop' else 0))
while todo:
    n = next(n for n in todo if takes(n) <= have)
    todo.remove(n)
    order.append(n)
    have.update(n.output)
del graph.node[:]
graph.node.extend(order)
del graph.value_info[:]
open(TARGET, 'wb').write(model.SerializeToString())
print(len(order), 'steps,', len(blocks), 'blocks')
