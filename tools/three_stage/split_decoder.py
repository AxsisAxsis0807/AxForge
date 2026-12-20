"""Graph-only splitter for the pinned AxForge Qwen decoder. Never reads weights."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import tempfile
from collections import Counter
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


def split_graph(original: ModelProto, cuts: tuple[int, ...]):
    """Partition a flat, topologically sorted ONNX graph into exact node slices."""
    graph = original.graph
    require(not graph.sparse_initializer and not graph.quantization_annotation
            and not original.training_info, "Unsupported graph annotations, sparse weights or training graph")
    require(not any(a.type in (AttributeProto.GRAPH, AttributeProto.GRAPHS)
                    for n in graph.node for a in n.attribute), "Nested graphs are not supported")
    bounds = (0, *cuts, len(graph.node))
    require(all(start < end for start, end in zip(bounds, bounds[1:])), "Invalid cut positions")
    initializers = {t.name: t for t in graph.initializer}
    inputs = {i.name: i for i in graph.input}
    outputs = {o.name: o for o in graph.output}
    require(len(initializers) == len(graph.initializer) and len(inputs) == len(graph.input)
            and len(outputs) == len(graph.output), "Duplicate names")
    require(not (inputs.keys() & initializers.keys()), "Overridable initializers are not supported")
    ranges = tuple(zip(bounds, bounds[1:]))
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


def output_head_cut(graph, last_layer_prefix, logits="logits"):
    """Locate a logits-only suffix after the final transformer layer."""
    layer_indices = [i for i, node in enumerate(graph.node) if node.name.startswith(last_layer_prefix)]
    require(bool(layer_indices), "Final transformer layer not found")
    cut = layer_indices[-1] + 1
    head = graph.node[cut:]
    require(bool(head), "Output Head is empty")
    produced = {name for node in head for name in node.output if name}
    require(({value.name for value in graph.output} & produced) == {logits},
            "Output Head must produce logits and no state outputs")
    needed = {logits}
    for node in reversed(head):
        require(bool(needed.intersection(node.output)), f"Non-logits node in Output Head: {node.name}")
        needed.update(name for name in node.input if name)
    return cut


def unique_external_bytes(refs):
    total = 0
    ends = {}
    for ref in sorted(refs, key=lambda ref: (ref["location"], ref["offset"])):
        location, start = ref["location"], ref["offset"]
        end = start + ref["length"]
        previous_end = ends.get(location, 0)
        total += max(0, end - max(start, previous_end))
        ends[location] = max(previous_end, end)
    return total


def weight_summary(part, stage):
    refs = [ref for tensor in part.graph.initializer if (ref := external_range(tensor))]
    # Mirrors stageMemory's weight, initializer scratch, and provider scratch terms.
    # Keep reference bytes in the estimate even when file ranges overlap.
    subtotal = stage["external_reference_bytes"] + 2 * stage["max_external_tensor_bytes"]
    return {
        "unique_external_bytes": unique_external_bytes(refs),
        "largest_external_tensors": sorted(refs, key=lambda ref: ref["length"], reverse=True)[:3],
        "weight_and_scratch_bytes": {"Asyncify": subtotal, "JSPI": subtotal + 1024 * 1024},
    }


def decoder_preflight(stages, sequence, total):
    """Decoder-only estimate using the conservative partitionLoad.ts terms."""
    dimensions = {
        "batch_size": 1, "sequence_length": sequence, "total_token_count": sequence,
        "total_sequence_length": total, "past_sequence_length": total - sequence,
        "num_logits_to_keep": 1,
    }
    widths = {1: 4, 6: 4, 7: 8, 9: 1, 10: 2}
    def tensor_bytes(spec):
        size = widths[spec["elem_type"]]
        for axis in spec["shape"]:
            dimension = axis if isinstance(axis, int) else dimensions.get(axis)
            require(dimension is not None and dimension >= 0, f"Unknown budget dimension: {spec['name']}")
            size *= dimension
        return size

    inputs = {spec["name"]: spec for stage in stages for spec in stage["inputs"]}
    retained = sum(map(tensor_bytes, inputs.values()))
    estimates = []
    for stage in stages:
        feeds = sum(tensor_bytes(spec) for spec in stage["inputs"] if not spec["name"].startswith("past_"))
        outputs = sum(map(tensor_bytes, stage["outputs"]))
        fixed = retained + 2 * feeds + 2 * outputs + 2 * (2 * 1024**2) + 16 * 1024**2
        managed = {backend: fixed + size for backend, size in stage["weight_and_scratch_bytes"].items()}
        estimates.append({"stage": stage["stage"], "managed_bytes": managed,
                          "within_budget": {backend: size <= (1536 - 256) * 1024**2
                                            for backend, size in managed.items()}})
        retained += sum(tensor_bytes(spec) for spec in stage["outputs"] if spec["name"].startswith("present"))
    return estimates


def compare_structure(original, parts):
    require([encoded(node) for p in parts for node in p.graph.node]
            == [encoded(node) for node in original.graph.node], "Ordered node payloads changed")
    original_outputs = {value.name: encoded(value) for value in original.graph.output}
    outputs = {value.name: encoded(value) for p in parts for value in p.graph.output
               if value.name in original_outputs}
    require(outputs == original_outputs, "Original output descriptors changed")
    require(all([encoded(opset) for opset in p.opset_import] ==
                [encoded(opset) for opset in original.opset_import] for p in parts),
            "Opset imports changed")


def build(source: Path, destination: Path, *, separate_output_head=False):
    data = source.read_bytes()
    require(digest(data) == GRAPH_SHA256, "Source graph SHA-256 mismatch; refusing to split")
    require(not destination.exists(), "Output directory already exists; refusing to overwrite")
    original = onnx.load_model_from_string(data)
    require(len(original.graph.node) == 2472, "Unexpected pinned graph node count")
    for cut, layer in zip(CUTS, (12, 24)):
        require(original.graph.node[cut].name.startswith(f"/model/layers.{layer}/"), "Unexpected layer boundary")
    cuts, layers = CUTS, LAYERS
    if separate_output_head:
        cut = output_head_cut(original.graph, "/model/layers.31/")
        require(cut > CUTS[-1], "Output Head cut overlaps earlier stages")
        cuts = (*CUTS, cut)
        layers = (*LAYERS, ())
    parts, stages = split_graph(original, cuts)
    compare_structure(original, parts)
    manifest = {"schema": 1, "model": MODEL_ID, "revision": REVISION,
                "source_graph": SOURCE_GRAPH, "source_sha256": GRAPH_SHA256,
                "original_outputs": [o.name for o in original.graph.output], "stages": stages}
    if separate_output_head:
        previous, previous_stages = split_graph(original, CUTS)
        for graphs, specs in ((previous, previous_stages), (parts, stages)):
            for part, stage in zip(graphs, specs):
                stage.update(weight_summary(part, stage))
        largest = previous_stages[-1]["largest_external_tensors"][0]
        require(any(ref == largest for tensor in parts[-1].graph.initializer
                    if (ref := external_range(tensor)))
                and all(tensor.name != largest["name"] for tensor in parts[-2].graph.initializer),
                "Stage 3 still retains its largest external initializer or the head does not consume it")
        manifest["output_head_analysis"] = {
            "cut": cut,
            "boundary": stages[-1]["inputs"],
            "head_operators": dict(sorted(Counter(
                f"{node.domain or 'ai.onnx'}::{node.op_type}" for node in parts[-1].graph.node
            ).items())),
            "before_stage_3": previous_stages[-1],
            "decoder_preflight": [
                {"sequence": sequence, "total": total,
                 "before": decoder_preflight(previous_stages, sequence, total),
                 "after": decoder_preflight(stages, sequence, total)}
                for sequence, total in ((128, 128), (64, 128), (1, 143))
            ],
        }
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".split-", dir=destination.parent) as scratch:
        out = Path(scratch) / "graphs"
        out.mkdir()
        for part, stage, layer_range in zip(parts, stages, layers):
            filename = (f"decoder-stage-{stage['stage']}.onnx" if layer_range else "output-head.onnx")
            blob = encoded(part)
            (out / filename).write_bytes(blob)
            stage.update({"file": filename, "sha256": digest(blob), "graph_bytes": len(blob), "layers": list(layer_range)})
        (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        require(not destination.exists(), "Output directory appeared during build; refusing to overwrite")
        out.rename(destination)
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoder", type=Path, help="Pinned .onnx graph only (no weight files needed)")
    parser.add_argument("output", type=Path, help="New output directory")
    parser.add_argument("--separate-output-head", action="store_true", help="Also split the logits-only suffix")
    args = parser.parse_args()
    result = build(args.decoder, args.output, separate_output_head=args.separate_output_head)
    for stage in result["stages"]:
        print(f"Stage {stage['stage']}: {stage['node_count']} nodes, {stage['external_reference_bytes']} external reference bytes")
