"""Run one explicitly selected Swift compiler reproduction in the existing CI sandbox."""
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

SOURCE = re.compile(r"native/App/[A-Za-z][A-Za-z0-9_]*\.swift")
DIGEST = re.compile(r"[0-9a-f]{64}")
REQUIRED = {"revision", "paths", "path", "line", "signature"}


def checked_request(raw, revision, source):
    if not 0 < len(raw.encode("utf-8")) <= 8192:
        raise ValueError("Invalid reproduction request size")
    request = json.loads(raw)
    if not isinstance(request, dict) or set(request) != REQUIRED or request["revision"] != revision:
        raise ValueError("Invalid reproduction request or checkout SHA")
    paths = request["paths"]
    if (not isinstance(paths, list) or not 1 <= len(paths) <= 32
            or any(not isinstance(path, str) or not SOURCE.fullmatch(path) for path in paths)
            or len(set(paths)) != len(paths) or request["path"] not in paths):
        raise ValueError("Invalid reproduction source paths")
    if (type(request["line"]) is not int or not 1 <= request["line"] <= 1_000_000
            or not isinstance(request["signature"], str) or not DIGEST.fullmatch(request["signature"])):
        raise ValueError("Invalid expected diagnostic")
    for path in paths:
        selected = source / path
        if not selected.is_file() or selected.resolve() != selected:
            raise ValueError("Source unavailable inside pinned checkout")
    return request


def reproduced(log, request):
    expected = request["path"]
    for line in log.splitlines():
        match = re.fullmatch(r"(.*):([0-9]+):[0-9]+: error: (.+)", line)
        if not match:
            continue
        path, number, message = match.groups()
        if ((path == expected or path.endswith("/" + expected))
                and int(number) == request["line"]
                and hashlib.sha256(message.encode()).hexdigest() == request["signature"]):
            return True
    return False


def main():
    scratch = Path(sys.argv[1]).resolve()
    output = Path(sys.argv[2])
    source = scratch / "source"
    revision = os.environ["GITHUB_SHA"]
    request = checked_request(os.environ["AXFORGE_REPRODUCTION_REQUEST"], revision, source)
    swift = subprocess.check_output(["/usr/bin/xcrun", "--find", "swiftc"], text=True).strip()
    env = {"HOME": str(scratch / "home"), "TMPDIR": str(scratch / "tmp") + "/", "PATH": "/usr/bin:/bin"}
    with (scratch / "compiler.log").open("wb") as log:
        result = subprocess.run(
            ["/usr/bin/sandbox-exec", "-D", f"SCRATCH={scratch}", "-f", str(scratch / "runtime.sb"),
             swift, "-typecheck", "-parse-as-library", "-module-cache-path", str(scratch / "tmp"),
             *request["paths"]], cwd=source, env=env, stdout=log, stderr=subprocess.STDOUT,
            timeout=90, check=False,
        )
    if result.returncode not in (0, 1):
        raise RuntimeError("Isolated compiler did not complete")
    with (scratch / "compiler.log").open("rb") as log:
        diagnostics = log.read(1_048_577)
    if len(diagnostics) > 1_048_576:
        raise ValueError("Compiler diagnostics exceed the evidence limit")
    matched = result.returncode == 1 and reproduced(diagnostics.decode("utf-8"), request)
    evidence = {
        "schema": 1, "kind": "isolated-swift-typecheck", "repository": os.environ["GITHUB_REPOSITORY"],
        "revision": revision, "run_id": int(os.environ["GITHUB_RUN_ID"]),
        "run_attempt": int(os.environ["GITHUB_RUN_ATTEMPT"]),
        "case": "swift-compiler-diagnostic", "result": "reproduced" if matched else "not-reproduced",
        "remote": "none", "request": request,
    }
    output.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
