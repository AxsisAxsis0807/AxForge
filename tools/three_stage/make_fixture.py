"""Regenerate the self-authored small external-weight browser test fixture."""
import argparse
import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import onnx
from split_decoder import encoded, split_graph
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    make(parser.parse_args().output)
