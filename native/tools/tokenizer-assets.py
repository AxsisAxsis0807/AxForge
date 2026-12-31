"""Verify tokenizer files against the immutable Hugging Face revision and emit SHA-256 metadata."""
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

MODEL = "onnx-community/Qwen3.5-4B-ONNX-OPT"
REVISION = "bb072268d0912bdc5cf4f41c8c6f53a03fd68624"
ORIGIN = "https://huggingface.co"
REQUIRED = ("tokenizer.json", "tokenizer_config.json", "config.json", "generation_config.json", "chat_template.jinja")
MAX_BYTES = 32 * 1024 * 1024


def retrieve(url, limit):
    with urllib.request.urlopen(url, timeout=90) as response:
        if not response.geturl().startswith("https://"):
            raise ValueError(f"Non-HTTPS response for {url}")
        data = response.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"Response exceeds limit for {url}")
    return data


def main():
    output, manifest_path = map(Path, sys.argv[1:])
    metadata = json.loads(retrieve(f"{ORIGIN}/api/models/{MODEL}/revision/{REVISION}", MAX_BYTES))
    if metadata["sha"] != REVISION:
        raise ValueError("Hub resolved a different model revision")
    tree = json.loads(retrieve(f"{ORIGIN}/api/models/{MODEL}/tree/{REVISION}", MAX_BYTES))
    entries = {entry["path"]: entry for entry in tree if entry["type"] == "file"}
    missing = set(REQUIRED) - entries.keys()
    if missing:
        raise ValueError(f"Missing pinned tokenizer files: {sorted(missing)}")
    output.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    assets = []
    for path in REQUIRED:
        entry = entries[path]
        size = entry["size"]
        if not isinstance(size, int) or not 0 < size <= MAX_BYTES:
            raise ValueError(f"Cannot verify size for {path}: {size!r}")
        payload = retrieve(f"{ORIGIN}/{MODEL}/resolve/{REVISION}/{path}", size)
        if len(payload) != size:
            raise ValueError(f"Incorrect size for {path}")
        sha256 = hashlib.sha256(payload).hexdigest()
        if "lfs" in entry:
            if entry["lfs"]["oid"] != sha256 or entry["lfs"]["size"] != size:
                raise ValueError(f"LFS digest or size mismatch for {path}")
        else:
            blob = hashlib.sha1(f"blob {size}\0".encode() + payload).hexdigest()
            if blob != entry["oid"]:
                raise ValueError(f"Git blob digest mismatch for {path}")
        (output / path).write_bytes(payload)
        assets.append({"path": path, "bytes": size, "sha256": sha256})

    config = json.loads((output / "tokenizer_config.json").read_bytes())
    if not config.get("chat_template") and "chat_template.jinja" not in entries:
        raise ValueError("The pinned revision has no chat template")
    observed = {"revision": REVISION, "assets": assets}
    pinned = Path(__file__).with_name("tokenizer-pins.json").read_text()
    if observed != json.loads(pinned):
        raise ValueError("Tokenizer files do not match the recorded SHA-256 and size pins")
    manifest_path.write_text(pinned)
    print(manifest_path.read_text())


if __name__ == "__main__":
    main()
