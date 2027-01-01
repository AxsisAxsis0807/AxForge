"""Reconstruct existing Web graph recipes without copying model weights.
Usage: python native/tools/reconstruct_partitions.py MODEL_DIR OUTPUT_DIR
Only graph metadata is written; native execution is not implemented here.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REVISION = "bb072268d0912bdc5cf4f41c8c6f53a03fd68624"
SOURCE = "8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb"

def digest(data):
    return hashlib.sha256(data).hexdigest()

def reconstruct(source, stage):
    chunks = []
    for segment in stage["recipe"]:
        if isinstance(segment, str):
            chunks.append(base64.b64decode(segment, validate=True))
        else:
            start, length = segment
            if type(start) is not int or type(length) is not int or start < 0 or length < 0 or start + length > len(source):
                raise ValueError("Invalid graph range")
            chunks.append(source[start:start + length])
    result = b"".join(chunks)
    if len(result) != stage["graph_bytes"] or digest(result) != stage["sha256"]:
        raise ValueError("Partition integrity mismatch")
    return result

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("model_dir", type=Path)
    parser.add_argument("output_dir", type=Path)
    args = parser.parse_args()
    plan = json.loads((ROOT / "src/inference/threeStage/qwenRecipe.json").read_text())
    if plan["revision"] != REVISION or plan["source_sha256"] != SOURCE:
        raise ValueError("Pinned model identity mismatch")
    source = (args.model_dir / plan["source_graph"]).read_bytes()
    if digest(source) != SOURCE:
        raise ValueError("Source graph integrity mismatch")
    if [s["stage"] for s in plan["stages"]] != [1, 2, 3]:
        raise ValueError("Unexpected partition order")
    graphs = [(s, reconstruct(source, s)) for s in plan["stages"]]
    args.output_dir.mkdir(parents=True, exist_ok=True)
    for stage, graph in graphs:
        path = args.output_dir / f"stage-{stage['stage']}.onnx"
        with path.open("xb") as output:
            output.write(graph)
        print(path, len(graph), digest(graph))

if __name__ == "__main__":
    main()
