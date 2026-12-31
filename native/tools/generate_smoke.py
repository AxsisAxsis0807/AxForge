"""Generate a tiny synthetic CPU test; no model weights or network."""
import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper, TensorProto

out = Path(__file__).resolve().parents[1] / "App" / "Fixtures"
out.mkdir(parents=True, exist_ok=True)
x = helper.make_tensor_value_info("x", TensorProto.FLOAT, [4])
y = helper.make_tensor_value_info("y", TensorProto.FLOAT, [4])
bias = helper.make_tensor("bias", TensorProto.FLOAT, [4], [1, 2, 3, 4])
graph = helper.make_graph([helper.make_node("Add", ["x", "bias"], ["y"])],
                          "cpu_smoke", [x], [y], [bias])
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 21)], ir_version=10)
onnx.checker.check_model(model)
onnx.save(model, out / "cpu_add.onnx")

# Reference arithmetic uses float64, with FP16 rounding at graph boundaries.
# Four FP16 epsilons bound the short, well-scaled fixtures (including state
# round trips). This bound is shared by the host and device checks.
FP16_TOL = 4 * 2**-10
FP16 = TensorProto.FLOAT16

def tensor(name, shape, dtype=FP16):
    return helper.make_tensor_value_info(name, dtype, shape)

def compile_fixture(name, op, inputs, outputs, **attributes):
    node = helper.make_node(op, [v.name for v in inputs],
                            [v.name for v in outputs], domain="com.microsoft", **attributes)
    graph = helper.make_graph([node], name, inputs, outputs)
    model = helper.make_model(graph,
                              opset_imports=[helper.make_opsetid("", 21),
                                             helper.make_opsetid("com.microsoft", 1)],
                              ir_version=10)
    onnx.checker.check_model(model, full_check=True)
    onnx.save(model, out / f"{name}.onnx")

def verify(name, steps, state=None):
    session = ort.InferenceSession(str(out / f"{name}.onnx"),
                                   providers=["CPUExecutionProvider"])
    tolerance = 0 if state is None else FP16_TOL
    spec = {"tolerance": tolerance, "steps": []}

    def save(label, array):
        array = np.asarray(array, dtype=array.dtype.newbyteorder("<"))
        file = f"{name}_{label}.bin"
        (out / file).write_bytes(array.tobytes())
        return {"file": file, "shape": list(array.shape), "bits": array.itemsize * 8}

    if state is not None:
        spec["state"] = save("initial", state)
    for index, (inputs, outputs) in enumerate(steps):
        feed = dict(inputs)
        if state is not None:
            feed["state"] = state
        actual = session.run(list(outputs), feed)
        for (key, expected), value in zip(outputs.items(), actual):
            assert value.shape == expected.shape and value.dtype == expected.dtype, (name, key)
            assert np.isfinite(value).all(), (name, index, key)
            np.testing.assert_allclose(value.astype(float), expected.astype(float),
                                       atol=tolerance, rtol=tolerance,
                                       err_msg=f"{name} step {index}: {key}")
        if state is not None:
            state = actual[-1]
        spec["steps"].append({
            "inputs": {key: save(f"{index}_in_{key}", value) for key, value in inputs.items()},
            "outputs": {key: save(f"{index}_out_{key}", value) for key, value in outputs.items()},
        })
    (out / f"{name}.json").write_text(json.dumps(spec), encoding="utf-8")
    print(f"{name}: structure and CPU reference comparison passed ({len(steps)} runs)")

def convolution():
    name = "causal_conv"
    channels = 8192
    shape, state_shape = [1, channels, 1], [1, channels, 3]
    inputs = [tensor("x", shape), tensor("w", [channels, 1, 4]), tensor("state", state_shape)]
    outputs = [tensor("y", shape), tensor("present", state_shape)]
    graph = helper.make_graph(
        [helper.make_node("CausalConvWithState", ["x", "w", "", "state"], ["y", "present"],
                          domain="com.microsoft", ndim=1, activation="silu")],
        name, inputs, outputs)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 21),
                                                    helper.make_opsetid("com.microsoft", 1)],
                              ir_version=10)
    onnx.checker.check_model(model, full_check=True)
    onnx.save(model, out / f"{name}.onnx")
    initial = history = np.zeros(state_shape, dtype=np.float16)
    weights = np.array([[[0.25, -0.5, 0.75, 0.5]], [[-0.5, 0.25, 0.5, -0.25]]],
                       dtype=np.float16)
    channel = np.arange(channels)
    weights = weights[channel % 2]
    steps = []
    for token in range(4):
        x = ((channel % 11 - 5) / 8 + (token + 1) / 16).astype(np.float16).reshape(shape)
        window = np.concatenate((history, x), axis=-1)
        total = (window.astype(float) * weights[:, 0, :]).sum(axis=-1, keepdims=True)
        history = window[:, :, 1:]
        y = (total / (1 + np.exp(-total))).astype(np.float16)
        steps.append(({"x": x, "w": weights}, {"y": y, "present": history}))
    verify(name, steps, initial)

def attention():
    name = "linear_attention"
    heads, width = 32, 128
    hidden, gate = [1, 1, heads * width], [1, 1, heads]
    state_shape = [1, heads, width, width]
    compile_fixture(name, "LinearAttention",
                    [tensor("q", hidden), tensor("k", hidden), tensor("v", hidden),
                     tensor("state", state_shape), tensor("decay", gate), tensor("beta", gate)],
                    [tensor("y", hidden), tensor("present", state_shape)],
                    q_num_heads=heads, kv_num_heads=heads, update_rule="gated_delta",
                    chunk_size=64)
    initial = state = np.zeros(state_shape, dtype=np.float16)
    steps = []
    head = np.arange(heads)[:, None]
    channel = np.arange(width)[None, :]

    def vector(offset, period, divisor):
        pitch = ((head + channel + offset) % period - period // 2) / divisor
        return pitch.astype(np.float16).reshape(hidden)

    for token in range(4):
        q = vector(token, 7, 8)
        k = vector(2 * token, 5, 16)
        v = vector(token + 1, 9, 8)
        decay = np.broadcast_to((-0.125 - (head % 4) / 16).reshape(gate), gate).astype(np.float16)
        beta = np.full(gate, 0.5 + token / 16, dtype=np.float16)
        q64, k64, v64 = (a.astype(float).reshape(heads, width) for a in (q, k, v))
        decayed = state[0].astype(float) * np.exp(decay.astype(float).reshape(heads, 1, 1))
        retrieved = np.einsum("hi,hij->hj", k64, decayed)
        delta = (v64 - retrieved) * beta.reshape(heads, 1)
        updated = decayed + np.einsum("hi,hj->hij", k64, delta)
        y = (np.einsum("hi,hij->hj", q64, updated) / np.sqrt(width)).reshape(hidden)
        state = updated.astype(np.float16)[None, ...]
        steps.append(({"q": q, "k": k, "v": v, "decay": decay, "beta": beta},
                      {"y": y.astype(np.float16), "present": state}))
    verify(name, steps, initial)

assert ort.__version__ == "1.30.0", ort.__version__
verify("cpu_add", [
    ({"x": np.array([2, -3, 0, 10], dtype=np.float32)},
     {"y": np.array([3, -1, 3, 14], dtype=np.float32)}),
    ({"x": np.array([-1, 0, 4, -8], dtype=np.float32)},
     {"y": np.array([0, 2, 7, -4], dtype=np.float32)}),
    ({"x": np.array([0.5, -0.5, 2.5, -2.5], dtype=np.float32)},
     {"y": np.array([1.5, 1.5, 5.5, 1.5], dtype=np.float32)}),
])
convolution()
attention()
