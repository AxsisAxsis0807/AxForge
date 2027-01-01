"""Compare sequential CPU partitions with the unchanged full CPU reference."""
import argparse
import os
import json
import runpy
import tempfile
import time
import resource
from pathlib import Path
import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parents[2]
oracle = runpy.run_path(str(ROOT / "native/tools/reference-cpu.py"))
recipe = runpy.run_path(str(ROOT / "native/tools/reconstruct_partitions.py"))

def run(directory, ids, limit, sequential=False, capture=None):
    plan = json.loads((ROOT / "src/inference/threeStage/qwenRecipe.json").read_text())
    source = (directory / plan["source_graph"]).read_bytes()
    if recipe["digest"](source) != oracle["FILES"][oracle["DECODER"]][1]:
        raise ValueError("Source mismatch")
    provider = ["CPUExecutionProvider"]
    with tempfile.TemporaryDirectory(dir=directory / "onnx") as tmp:
        root = Path(tmp)
        for stage in plan["stages"]:
            (root / f"stage-{stage['stage']}.onnx").write_bytes(recipe["reconstruct"](source, stage))
            for location in stage["external_locations"]:
                if Path(location).name != location:
                    raise ValueError("Unexpected external path")
                link = root / location
                if not link.exists():
                    source_weight = (directory / "onnx" / location).resolve(strict=True)
                    os.link(source_weight, link)
                    if not os.path.samefile(source_weight, link) or link.is_symlink():
                        raise ValueError("External weight hardlink verification failed")
        embedding = ort.InferenceSession(str(directory / oracle["EMBED"]), providers=provider)
        paths = [root / f"stage-{s['stage']}.onnx" for s in plan["stages"]]
        sessions = [] if sequential else [ort.InferenceSession(str(p), providers=provider) for p in paths]
        state, mapping = {}, {}
        for index, path in enumerate(paths):
            session = ort.InferenceSession(str(path), providers=provider) if sequential else sessions[index]
            for item in session.get_inputs():
                name = item.name
                if name.startswith("past_key_values."):
                    output, shape = "present." + name.removeprefix("past_key_values."), (1,4,0,256)
                elif name.startswith("past_conv."):
                    output, shape = name.replace("past_", "present_", 1), (1,8192,3)
                elif name.startswith("past_recurrent."):
                    output, shape = name.replace("past_", "present_", 1), (1,32,128,128)
                else:
                    continue
                if name in state or item.type != "tensor(float16)":
                    raise ValueError("Invalid state: " + name)
                state[name], mapping[name] = np.zeros(shape, np.float16), output
            del session
        assert len(state) == 64
        past, steps = 0, []
        for _ in range(limit):
            total = past + len(ids)
            embeds, = embedding.run(["inputs_embeds"], {"input_ids": np.asarray([ids], np.int64)})
            values = dict(state, inputs_embeds=embeds, attention_mask=np.ones((1,total), np.int64),
                          position_ids=np.tile(np.arange(past,total,dtype=np.int64),(3,1,1)),
                          num_logits_to_keep=np.asarray(1,np.int64))
            for index, path in enumerate(paths):
                session = ort.InferenceSession(str(path), providers=provider) if sequential else sessions[index]
                names = [v.name for v in session.get_outputs()]
                feeds = {v.name: values[v.name] for v in session.get_inputs()}
                values.update(zip(names, session.run(names, feeds), strict=True))
                del session
            next_state = {}
            for name, output in mapping.items():
                value = values[output]
                shape = (1,4,total,256) if name.startswith("past_key_values.") else state[name].shape
                assert value.shape == shape and value.dtype == np.float16 and np.isfinite(value).all(), name
                next_state[name] = value
            logits = values["logits"]
            assert logits.shape == (1,1,248320) and logits.dtype == np.float16 and np.isfinite(logits).all()
            flat = logits[0,0]
            token = int(np.argmax(flat))
            steps.append(dict(token=token, logit=float(flat[token]), margin=float(flat[token])-float(np.partition(flat,-2)[-2])))
            if capture is not None:
                capture(len(steps), logits, next_state, token)
            if token in (248046,248044):
                break
            state, past, ids = next_state, total, [token]
        return steps

def compare_snapshot(path, logits, state):
    tensors = dict(state, logits=logits)
    comparison = {}
    with np.load(path, allow_pickle=False) as reference:
        if set(reference.files) != set(tensors):
            raise ValueError(f"Tensor names differ at {path.name}")
        for name, actual in sorted(tensors.items()):
            expected = reference[name]
            if expected.shape != actual.shape or expected.dtype != actual.dtype:
                raise ValueError(f"Tensor schema differs for {name} at {path.name}")
            if not np.isfinite(expected).all() or not np.isfinite(actual).all():
                raise ValueError(f"Nonfinite tensor {name} at {path.name}")
            diff = actual.astype(np.float32) - expected.astype(np.float32)
            comparison[name] = {
                "max_abs": float(np.max(np.abs(diff), initial=0)),
                "rmse": float(np.sqrt(np.mean(np.square(diff), dtype=np.float64))) if diff.size else 0.0,
                "different_elements": int(np.count_nonzero(diff)),
                "elements": int(diff.size),
            }
    return comparison


def main():
    p = argparse.ArgumentParser()
    p.add_argument("directory", type=Path)
    p.add_argument("input_ids", type=Path)
    p.add_argument("--limit", type=int, default=16)
    p.add_argument("--sequential", action="store_true")
    p.add_argument("--baseline", type=Path, help="Previously verified full CPU JSON; avoids contaminating candidate peak RSS")
    p.add_argument("--snapshot-directory", type=Path)
    p.add_argument("--numeric-report", type=Path)
    a = p.parse_args()
    if a.snapshot_directory and (not a.baseline or not a.numeric_report):
        p.error("--snapshot-directory requires --baseline and --numeric-report")
    ids = json.loads(a.input_ids.read_text())
    baseline = json.loads(a.baseline.read_text())["steps"] if a.baseline else oracle["run"](a.directory, ids, a.limit)
    started = time.monotonic()
    numeric = []
    capture = None
    if a.snapshot_directory:
        def capture(step, logits, state, token):
            # Compare the divergence step itself, then stop comparing different token contexts.
            if numeric and not numeric[-1]["token_matches"]:
                return
            matches = step <= len(baseline) and baseline[step - 1]["token"] == token
            if step <= len(baseline):
                tensors = compare_snapshot(a.snapshot_directory / f"{step:04d}.npz", logits, state)
                numeric.append({"step": step, "token_matches": matches, "tensors": tensors})
    candidate = run(a.directory, ids, a.limit, a.sequential, capture=capture)
    if a.numeric_report:
        a.numeric_report.write_text(json.dumps(numeric, indent=2) + "\n")
    print(json.dumps({"candidate_seconds": time.monotonic()-started, "process_peak_rss_linux_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss, "sequential": a.sequential}))
    print(json.dumps({"baseline":baseline,"partition":candidate,"logit_deltas":[b["logit"]-a["logit"] for a,b in zip(baseline,candidate)],"margin_deltas":[b["margin"]-a["margin"] for a,b in zip(baseline,candidate)]}, indent=2))
    if [s["token"] for s in baseline] != [s["token"] for s in candidate]:
        raise SystemExit("Partition greedy token mismatch")
    print("Greedy parity passed; numeric deltas require separate review")

if __name__ == "__main__":
    main()
