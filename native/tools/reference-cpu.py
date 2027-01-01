"""Run the unchanged fixed CPU graphs on a reference host with sufficient memory.

Use the same pretokenized chat input and token limit as the device. Optional
device JSON comes from Copy token comparison data. Numeric differences are
reported separately from exact greedy-token agreement.
"""
import argparse
import hashlib
import json
import resource
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort

REVISION = "bb072268d0912bdc5cf4f41c8c6f53a03fd68624"
EMBED = "onnx/embed_tokens_q4f16.onnx"
DECODER = "onnx/decoder_model_merged_q4f16.onnx"
FILES = {
    EMBED: (1064, "0e5fe965e5575b6428b7dea82661ed09bf7abadf29450c279e46e8113745110e"),
    EMBED + "_data": (367513600, "fc1bb145d8839272a87c71e0cb4d34832a0d7bb4de06ab4fb74fea1aa6ddf7e5"),
    DECODER: (933554, "8f159924389ced435ff445b9aaf1604d7de7756961299568f106990415bedcbb"),
    DECODER + "_data": (2065635328, "83a2b12931978d2a3577f1f1a19e7ec42b87a760e87567dd26313fd933dcddd3"),
    DECODER + "_data_1": (367513600, "fc1bb145d8839272a87c71e0cb4d34832a0d7bb4de06ab4fb74fea1aa6ddf7e5"),
}


def run(directory, ids, limit, capture=None):
    if ort.__version__ != "1.30.0":
        raise ValueError("Expected ONNX Runtime 1.30.0")
    if not ids or any(type(token) is not int or not 0 <= token < 248320 for token in ids):
        raise ValueError("Expected nonempty Qwen input token IDs")
    if not 0 < limit or len(ids) + limit - 1 > 262144:
        raise ValueError("Input and generation exceed fixed context capacity")

    for name, (size, sha256) in FILES.items():
        path = directory / name
        if path.stat().st_size != size:
            raise ValueError(f"Unexpected size for {name}")
        with path.open("rb") as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != sha256:
                raise ValueError(f"Unexpected SHA-256 for {name}")

    provider = ["CPUExecutionProvider"]
    embedding = ort.InferenceSession(str(directory / EMBED), providers=provider)
    decoder = ort.InferenceSession(str(directory / DECODER), providers=provider)
    state = {}
    mapping = {}
    for item in decoder.get_inputs():
        name = item.name
        if name.startswith("past_key_values."):
            output = "present." + name.removeprefix("past_key_values.")
            shape = (1, 4, 0, 256)
        elif name.startswith("past_conv."):
            output = name.replace("past_", "present_", 1)
            shape = (1, 8192, 3)
        elif name.startswith("past_recurrent."):
            output = name.replace("past_", "present_", 1)
            shape = (1, 32, 128, 128)
        else:
            continue
        if item.type != "tensor(float16)":
            raise ValueError(f"Unexpected state type for {name}")
        state[name] = np.zeros(shape, dtype=np.float16)
        mapping[name] = output
    if len(state) != 64:
        raise ValueError(f"Expected all 64 states, found {len(state)}")

    past = 0
    steps = []
    for _ in range(limit):
        total = past + len(ids)
        embeds, = embedding.run(["inputs_embeds"], {"input_ids": np.asarray([ids], dtype=np.int64)})
        positions = np.arange(past, total, dtype=np.int64)
        inputs = dict(state, inputs_embeds=embeds,
                      attention_mask=np.ones((1, total), dtype=np.int64),
                      position_ids=np.tile(positions, (3, 1, 1)),
                      num_logits_to_keep=np.asarray(1, dtype=np.int64))
        logits, *next_state = decoder.run(["logits", *mapping.values()], inputs)
        if logits.shape != (1, 1, 248320) or logits.dtype != np.float16 or not np.isfinite(logits).all():
            raise ValueError("Unexpected decoder logits")
        for (name, previous), value in zip(state.items(), next_state, strict=True):
            shape = (1, 4, total, 256) if name.startswith("past_key_values.") else previous.shape
            if value.dtype != np.float16 or value.shape != shape or not np.isfinite(value).all():
                raise ValueError(f"Unexpected decoder state: {name}")
        flat = logits[0, 0]
        token = int(np.argmax(flat))
        second = np.partition(flat, -2)[-2]
        steps.append(dict(token=token, logit=float(flat[token]), margin=float(flat[token]) - float(second)))
        if capture is not None:
            capture(len(steps), logits, dict(zip(mapping, next_state, strict=True)))
        if token in (248046, 248044):
            break
        state = dict(zip(mapping, next_state, strict=True))
        past = total
        ids = [token]
    return steps


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("input_ids", type=Path, nargs="?")
    parser.add_argument("--limit", type=int, default=16)
    parser.add_argument("--device", type=Path)
    parser.add_argument("--snapshot-directory", type=Path)
    args = parser.parse_args()
    device = json.loads(args.device.read_text()) if args.device else None
    if device:
        ids, limit = device["inputIDs"], device["limit"]
    elif args.input_ids:
        ids, limit = json.loads(args.input_ids.read_text()), args.limit
    else:
        parser.error("Provide input_ids or --device.")
    capture = None
    if args.snapshot_directory is not None:
        args.snapshot_directory.mkdir()
        def capture(step, logits, states):
            np.savez(args.snapshot_directory / f"{step:04d}.npz", logits=logits, **states)
    started = time.monotonic()
    steps = run(args.directory, ids, limit, capture=capture)
    print(json.dumps(dict(revision=REVISION, ort=ort.__version__, steps=steps,
                          elapsed_seconds=time.monotonic()-started,
                          peak_rss=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                          rss_units="KiB" if sys.platform.startswith("linux") else "platform-native"), indent=2))
    if device:
        candidate = device["steps"]
        matched = len(steps) == len(candidate)
        for index, (ref, got) in enumerate(zip(steps, candidate), 1):
            equal = ref["token"] == got["token"]
            matched &= equal
            print(f"{index}: token agreement={equal} logit delta={got['logit'] - ref['logit']:.8g} "
                  f"top-2 margin delta={got['margin'] - ref['margin']:.8g}")
            if not equal:
                print("Comparison stopped at the first divergent context.")
                break
        if not matched:
            raise SystemExit("Greedy sequence differs from the CPU reference.")


if __name__ == "__main__":
    main()
