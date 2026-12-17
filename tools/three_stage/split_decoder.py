"""Graph-only splitter for the pinned AxForge Qwen decoder. Never reads weights."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import tempfile
from pathlib import Path

import onnx
from onnx import AttributeProto, ModelProto, TensorProto

REVISION = "bb072268d0912bdc5cf4f41c8c6f53a03fd68624"
MODEL_ID = "onnx-community/Qwen3.5-4B-ONNX-OPT"
GRAPH_SHA256 = "8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb"
SOURCE_GRAPH = "onnx/decoder_model_merged_q4f16.onnx"
CUTS = (999, 1878)
LAYERS = ((0, 11), (12, 23), (24, 31))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(message):
    return message.SerializeToString(deterministic=True)


def describe(info):
    require(info.type.HasField("tensor_type"), f"Not a tensor: {info.name}")
    tensor = info.type.tensor_type
    require(tensor.elem_type and tensor.HasField("shape"), f"Unknown tensor type/shape: {info.name}")
    shape = [
        dim.dim_value if dim.HasField("dim_value") else
        dim.dim_param if dim.HasField("dim_param") else None
        for dim in tensor.shape.dim
    ]
    return {"name": info.name, "elem_type": tensor.elem_type, "shape": shape}


def external_range(tensor):
    if tensor.data_location != TensorProto.EXTERNAL:
        return None
    data = {entry.key: entry.value for entry in tensor.external_data}
    name = data.get("location", "")
    require(bool(re.fullmatch(r"[A-Za-z0-9_.-]+", name)) and name not in (".", ".."),
            f"Unsafe external location for {tensor.name}: {name}")
    require("offset" in data and "length" in data, f"Missing external range: {tensor.name}")
    offset, length = int(data["offset"]), int(data["length"])
    require(offset >= 0 and length > 0, f"Invalid external range: {tensor.name}")
    return {"name": tensor.name, "location": name, "offset": offset, "length": length}


def split_graph(original: ModelProto, cuts: tuple[int, int]):
    """Partition a flat, topologically sorted ONNX graph into three exact node slices."""
    graph = original.graph
    require(not graph.sparse_initializer and not graph.quantization_annotation
            and not original.training_info, "Unsupported graph annotations, sparse weights or training graph")
    require(not any(a.type in (AttributeProto.GRAPH, AttributeProto.GRAPHS)
                    for n in graph.node for a in n.attribute), "Nested graphs are not supported")
    require(0 < cuts[0] < cuts[1] < len(graph.node), "Invalid cut positions")
    initializers = {t.name: t for t in graph.initializer}
    inputs = {i.name: i for i in graph.input}
    outputs = {o.name: o for o in graph.output}
    require(len(initializers) == len(graph.initializer) and len(inputs) == len(graph.input)
            and len(outputs) == len(graph.output), "Duplicate names")
    require(not (inputs.keys() & initializers.keys()), "Overridable initializers are not supported")
    ranges = tuple(zip((0, *cuts), (*cuts, len(graph.node))))
    producer = {}
    consumers = {}
    for stage, (start, end) in enumerate(ranges, 1):
        for node in graph.node[start:end]:
            for name in filter(None, node.input):
                require(name in inputs or name in initializers or name in producer,
                        f"Missing or out-of-order input {name} at {node.name}")
                consumers.setdefault(name, set()).add(stage)
            for name in filter(None, node.output):
                require(name not in producer and name not in inputs and name not in initializers,
                        f"Duplicate producer: {name}")
                producer[name] = stage
    require(all(name in producer for name in outputs), "Graph output is not produced by a node")

    # Shape inference works from metadata; external tensor payloads remain unloaded.
    inferred = onnx.shape_inference.infer_shapes(original, strict_mode=False, data_prop=False)
    infos = {v.name: v for v in (*inferred.graph.value_info, *graph.input, *graph.output)}
    parts = []
    manifests = []
    for stage, (start, end) in enumerate(ranges, 1):
        nodes = graph.node[start:end]
        used = list(dict.fromkeys(name for node in nodes for name in node.input if name))
        produced = list(dict.fromkeys(name for node in nodes for name in node.output if name))
        required_weights = [initializers[name] for name in used if name in initializers]
        required_inputs = [name for name in used
                           if name in inputs or (name in producer and producer[name] < stage)]
        required_outputs = [name for name in produced
                            if name in outputs or any(s > stage for s in consumers.get(name, ()))]
        for name in (*required_inputs, *required_outputs):
            require(name in infos, f"No type information for boundary tensor {name}")
            describe(infos[name])
        part = ModelProto()
        part.CopyFrom(original)
        p = part.graph
        for field in ("node", "initializer", "input", "output", "value_info"):
            p.ClearField(field)
        p.name = f"{graph.name}_stage_{stage}"
        p.node.extend(nodes)
        p.initializer.extend(required_weights)
        p.input.extend(infos[name] for name in required_inputs)
        p.output.extend(infos[name] for name in required_outputs)
        boundaries = set(required_inputs) | set(required_outputs)
        p.value_info.extend(infos[name] for name in produced if name in infos and name not in boundaries)
        require([encoded(n) for n in p.node] == [encoded(n) for n in nodes], "Node data changed")
        require(all(encoded(t) == encoded(initializers[t.name]) for t in p.initializer), "Weight data changed")
        refs = [ref for t in required_weights if (ref := external_range(t))]
        # The same range may be referenced more than once: this is reference bytes,
        # not physical memory, network traffic or a promise about allocation.
        manifests.append({
            "stage": stage, "node_start": start, "node_end_exclusive": end, "node_count": len(nodes),
            "inputs": [{**describe(infos[name]), "source": "original" if name in inputs else producer[name]}
                       for name in required_inputs],
            "outputs": [{**describe(infos[name]), "needed_by": sorted(s for s in consumers.get(name, ()) if s > stage),
                         "original_output": name in outputs} for name in required_outputs],
            "external_reference_bytes": sum(ref["length"] for ref in refs),
            "external_locations": sorted({ref["location"] for ref in refs}),
            "external_tensor_count": len(refs),
            "max_external_tensor_bytes": max((ref["length"] for ref in refs), default=0),
        })
        parts.append(part)

    # Replay names in part order and ensure every original output remains accessible.
    available = set(inputs)
    collected = set()
    for part in parts:
        require(all(v.name in available for v in part.graph.input), "Partition input unavailable")
        available.update(v.name for v in part.graph.output)
        collected.update(v.name for v in part.graph.output if v.name in outputs)
    require(collected == set(outputs), "Original output set changed")
    require(sum(len(p.graph.node) for p in parts) == len(graph.node), "Node count changed")
    return parts, manifests


def build(source: Path, destination: Path):
    data = source.read_bytes()
    require(digest(data) == GRAPH_SHA256, "Source graph SHA-256 mismatch; refusing to split")
    require(not destination.exists(), "Output directory already exists; refusing to overwrite")
    original = onnx.load_model_from_string(data)
    require(len(original.graph.node) == 2472, "Unexpected pinned graph node count")
    for cut, layer in zip(CUTS, (12, 24)):
        require(original.graph.node[cut].name.startswith(f"/model/layers.{layer}/"), "Unexpected layer boundary")
    parts, stages = split_graph(original, CUTS)
    manifest = {"schema": 1, "model": MODEL_ID, "revision": REVISION,
                "source_graph": SOURCE_GRAPH, "source_sha256": GRAPH_SHA256,
                "original_outputs": [o.name for o in original.graph.output], "stages": stages}
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".split-", dir=destination.parent) as scratch:
        out = Path(scratch) / "graphs"
        out.mkdir()
        for part, stage, layers in zip(parts, stages, LAYERS):
            filename = f"decoder-stage-{stage['stage']}.onnx"
            blob = encoded(part)
            (out / filename).write_bytes(blob)
            stage.update({"file": filename, "sha256": digest(blob), "graph_bytes": len(blob), "layers": list(layers)})
        (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        require(not destination.exists(), "Output directory appeared during build; refusing to overwrite")
        out.rename(destination)
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoder", type=Path, help="Pinned .onnx graph only (no weight files needed)")
    parser.add_argument("output", type=Path, help="New output directory")
    args = parser.parse_args()
    result = build(args.decoder, args.output)
    for stage in result["stages"]:
        print(f"Stage {stage['stage']}: {stage['node_count']} nodes, {stage['external_reference_bytes']} external reference bytes")
