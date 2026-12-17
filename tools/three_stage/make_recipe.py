"""Create copy-only graph reconstruction recipes for browser OPFS use.

The recipe contains offsets into the verified source graph plus small protobuf
headers and new shape metadata, not redistributed ONNX graphs or model weights.
"""
from __future__ import annotations

import argparse
import base64
import json
from pathlib import Path

from split_decoder import digest, GRAPH_SHA256


def read_varint(blob, offset):
    number = 0
    for shift in range(0, 70, 7):
        if offset >= len(blob):
            raise ValueError("Truncated varint")
        byte = blob[offset]
        offset += 1
        number |= (byte & 127) << shift
        if byte < 128:
            return number, offset
    raise ValueError("Invalid varint")


def fields(blob, offset=0, end=None):
    end = len(blob) if end is None else end
    while offset < end:
        start = offset
        key, offset = read_varint(blob, offset)
        number, kind = key >> 3, key & 7
        if kind == 2:
            length, offset = read_varint(blob, offset)
            payload = offset
            offset += length
        elif kind == 0:
            payload = offset
            _, offset = read_varint(blob, offset)
        elif kind in (1, 5):
            payload = offset
            offset += 8 if kind == 1 else 4
        else:
            raise ValueError("Unsupported protobuf wire type")
        if offset > end or number == 0:
            raise ValueError("Invalid protobuf field")
        yield number, kind, start, payload, offset


def make_recipe(source, result):
    # Keys are full field payloads, so changing graph field tags (e.g. value_info
    # to graph input/output) still references the original payload bytes.
    source_fields = {}
    def index(start, end, graph=False):
        for number, kind, first, payload, last in fields(source, start, end):
            source_fields.setdefault(source[first:last], first)
            if kind == 2:
                source_fields.setdefault(source[payload:last], payload)
                if not graph and number == 7:
                    index(payload, last, True)
    index(0, len(source))
    segments = []
    literals = bytearray()
    def literal(blob):
        literals.extend(blob)
    def flush():
        if literals:
            segments.append(base64.b64encode(literals).decode("ascii"))
            literals.clear()
    def copy(start, size):
        if size == 0:
            return
        flush()
        if segments and isinstance(segments[-1], list) and sum(segments[-1]) == start:
            segments[-1][1] += size
        else:
            segments.append([start, size])
    def emit(start, end, graph=False):
        for number, kind, first, payload, last in fields(result, start, end):
            full = result[first:last]
            if full in source_fields:
                copy(source_fields[full], len(full))
            elif kind == 2 and not graph and number == 7:
                literal(result[first:payload])
                emit(payload, last, True)
            elif kind == 2 and result[payload:last] in source_fields:
                literal(result[first:payload])
                copy(source_fields[result[payload:last]], last - payload)
            else:
                # Only headers, graph names, and inferred tensor metadata may be
                # literal. Original node and initializer payloads must be copied.
                if graph and number in (1, 5):
                    raise ValueError("Node/initializer could not be matched to source bytes")
                if len(full) > 2048:
                    raise ValueError("Unexpected large literal")
                literal(full)
    emit(0, len(result))
    flush()
    rebuilt = b"".join(source[s[0]:s[0]+s[1]] if isinstance(s,list) else base64.b64decode(s) for s in segments)
    if rebuilt != result:
        raise ValueError("Recipe round trip differs from generated graph")
    return segments


def build(source, generated, destination):
    source = source.read_bytes()
    if digest(source) != GRAPH_SHA256:
        raise ValueError("Source graph SHA-256 mismatch")
    manifest = json.loads((generated / "manifest.json").read_text())
    if manifest["source_sha256"] != GRAPH_SHA256:
        raise ValueError("Manifest mismatch")
    for stage in manifest["stages"]:
        blob = (generated / stage["file"]).read_bytes()
        if digest(blob) != stage["sha256"]:
            raise ValueError("Stage graph hash mismatch")
        stage["recipe"] = make_recipe(source, blob)
    destination.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":"))+"\n", encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("source", "generated", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    build(args.source, args.generated, args.output)
