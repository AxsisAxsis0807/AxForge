"""Regenerate the self-authored small external-weight browser test fixture."""
import argparse
import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from split_decoder import encoded, output_head_cut, split_graph
from test_split_decoder import fixture


def make(destination):
    with TemporaryDirectory() as directory:
        root = Path(directory)
        source = fixture(root)
        full = onnx.load(source, load_external_data=False)
        parts, stages = split_graph(full, (2, 3))
        b64 = lambda data: base64.b64encode(data).decode("ascii")
        result = {"full": b64(source.read_bytes()), "weights": b64((root / "weights.bin").read_bytes()), "stages": stages}
        for metadata, part in zip(stages, parts):
            metadata["graph"] = b64(encoded(part))
        destination.write_text(json.dumps(result, separators=(",", ":")) + "\n", encoding="utf-8")


def make_head(destination):
    """Write Python reference partitions for the browser's split and routing test."""
    def vi(name, size=4):
        return helper.make_tensor_value_info(name, TensorProto.FLOAT, [1, size])

    nodes = [
        helper.make_node("Add", ["x", "kv"], ["s1"]),
        helper.make_node("Add", ["s1", "linear"], ["s2"]),
        helper.make_node("Mul", ["s2", "body_weight"], ["last"], name="/model/layers.31/hidden"),
        helper.make_node("Identity", ["last"], ["present_kv"], name="/model/layers.31/kv"),
        helper.make_node("Identity", ["s2"], ["present_linear"], name="/model/layers.31/linear"),
        helper.make_node("MatMul", ["last", "head_weight"], ["logits"], name="/lm_head/MatMul"),
    ]
    weights = [
        numpy_helper.from_array(np.full((1, 4), 2, np.float32), name="body_weight"),
        numpy_helper.from_array(np.arange(32, dtype=np.float32).reshape(4, 8), name="head_weight"),
    ]
    graph = helper.make_graph(nodes, "head-fixture", list(map(vi, ["x", "kv", "linear"])),
                              [vi("logits", 8), vi("present_kv"), vi("present_linear")], weights,
                              value_info=[vi("s1"), vi("s2"), vi("last")])
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 21)], ir_version=10)
    with TemporaryDirectory() as directory:
        root = Path(directory)
        source = root / "head.onnx"
        onnx.save_model(model, source, save_as_external_data=True, all_tensors_to_one_file=True,
                        location="weights.bin", size_threshold=0)
        model = onnx.load(source, load_external_data=False)
        cut = output_head_cut(model.graph, "/model/layers.31/")
        b64 = lambda data: base64.b64encode(data).decode("ascii")
        result = {"full": b64(source.read_bytes()), "weights": b64((root / "weights.bin").read_bytes()),
                  "originalOutputs": [value.name for value in model.graph.output]}
        for label, cuts in (("before", (1, 2)), ("after", (1, 2, cut))):
            parts, stages = split_graph(model, cuts)
            for metadata, part in zip(stages, parts):
                metadata["graph"] = b64(encoded(part))
            result[label] = stages
        destination.write_text(json.dumps(result, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--output-head", action="store_true")
    args = parser.parse_args()
    (make_head if args.output_head else make)(args.output)
