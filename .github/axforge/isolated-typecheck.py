"""Run a pinned compiler or maintainer-authored runtime reproduction in CI."""
import hashlib
import json
import os
import re
import resource
import signal
import subprocess
import sys
import uuid
from pathlib import Path

SOURCE = re.compile(r"native/App/[A-Za-z][A-Za-z0-9_]*\.swift")
DIGEST = re.compile(r"[0-9a-f]{64}")
REQUIRED = {"revision", "paths", "path", "line", "signature"}
RUNTIME = {"revision", "paths", "harness", "exit_code", "output_sha256"}
BOUND_RUNTIME = RUNTIME | {"binding"}
BINDING_IDS = {"requestID", "taskID", "investigationID", "findingID"}
HARNESS = re.compile(r"[A-Za-z][A-Za-z0-9_]*[.]swift")

def require_registered_case(request, source):
    catalog = source / ".github/axforge/reproduction-host/catalog.json"
    if not catalog.is_file() or catalog.resolve() != catalog or catalog.stat().st_size > 32_768:
        raise ValueError("Runtime reproduction catalog unavailable")
    cases = json.loads(catalog.read_text(encoding="utf-8"))
    if not isinstance(cases, list) or not 1 <= len(cases) <= 64:
        raise ValueError("Invalid runtime reproduction catalog")
    contract = {key: request[key] for key in RUNTIME - {"revision"}}
    matching = [case for case in cases if isinstance(case, dict)
                and isinstance(case.get("paths"), list) and case["paths"][:1] == request["paths"][:1]]
    if len(matching) != 1 or matching[0] != contract or type(matching[0]["exit_code"]) is not int:
        raise ValueError("Unregistered runtime case")


def checked_request(raw, revision, source, repository=None):
    if not 0 < len(raw.encode("utf-8")) <= 8192:
        raise ValueError("Invalid reproduction request size")
    request = json.loads(raw)
    if not isinstance(request, dict) or set(request) not in (REQUIRED, RUNTIME, BOUND_RUNTIME) or request["revision"] != revision:
        raise ValueError("Invalid reproduction request or checkout SHA")
    paths = request["paths"]
    if (not isinstance(paths, list) or not 1 <= len(paths) <= 32
            or any(not isinstance(path, str) or not SOURCE.fullmatch(path) for path in paths)
            or len(set(paths)) != len(paths)):
        raise ValueError("Invalid reproduction source paths")
    if "harness" in request:
        if (not isinstance(request["harness"], str) or not HARNESS.fullmatch(request["harness"])
                or type(request["exit_code"]) is not int or not 0 <= request["exit_code"] <= 125
                or not isinstance(request["output_sha256"], str) or not DIGEST.fullmatch(request["output_sha256"])):
            raise ValueError("Invalid runtime expectation")
        if "binding" in request:
            binding = request["binding"]
            if (not isinstance(binding, dict)
                    or set(binding) != BINDING_IDS | {"repository", "failureRunID", "failureRunAttempt"}
                    or not isinstance(repository, str) or not repository
                    or not isinstance(binding["repository"], str)
                    or binding["repository"].casefold() != repository.casefold()
                    or any(type(binding[key]) is not int or binding[key] <= 0
                           for key in ("failureRunID", "failureRunAttempt"))
                    or any(not isinstance(binding[key], str)
                           or str(uuid.UUID(binding[key])) != binding[key].lower() for key in BINDING_IDS)):
                raise ValueError("Invalid runtime request binding")
        require_registered_case(request, source)
    elif (request["path"] not in paths or type(request["line"]) is not int
          or not 1 <= request["line"] <= 1_000_000 or not isinstance(request["signature"], str)
          or not DIGEST.fullmatch(request["signature"])):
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
    request = checked_request(os.environ["AXFORGE_REPRODUCTION_REQUEST"], revision, source,
                              os.environ["GITHUB_REPOSITORY"])
    swift = subprocess.check_output(["/usr/bin/xcrun", "--find", "swiftc"], text=True).strip()
    env = {"HOME": str(scratch / "home"), "TMPDIR": str(scratch / "tmp") + "/", "PATH": "/usr/bin:/bin"}
    commands = ["/usr/bin/sandbox-exec", "-D", f"SCRATCH={scratch}"]
    compiler = commands + ["-f", str(scratch / "runtime.sb"), swift, "-parse-as-library",
                           "-module-cache-path", str(scratch / "tmp")]

    def limit_output():
        resource.setrlimit(resource.RLIMIT_FSIZE, (1_048_576, 1_048_576))

    def capture(command, name, seconds, limit_writes=False):
        destination = scratch / name
        with destination.open("wb") as log:
            with subprocess.Popen(command, cwd=source, env=env, stdout=log, stderr=subprocess.STDOUT,
                                  start_new_session=True, preexec_fn=limit_output if limit_writes else None) as process:
                try:
                    status = process.wait(timeout=seconds)
                except subprocess.TimeoutExpired:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    raise
        if destination.stat().st_size > 1_048_576:
            raise ValueError("Isolated output exceeded the evidence limit")
        return status, destination.read_bytes()

    evidence = {
        "schema": 1, "repository": os.environ["GITHUB_REPOSITORY"],
        "revision": revision, "run_id": int(os.environ["GITHUB_RUN_ID"]),
        "run_attempt": int(os.environ["GITHUB_RUN_ATTEMPT"]), "remote": "none",
    }
    if "harness" in request:
        harness = source / ".github/axforge/reproduction-host" / request["harness"]
        if not harness.is_file() or harness.resolve() != harness:
            raise ValueError("Maintainer-authored reproduction harness unavailable")
        executable = scratch / "runtime-check"
        status, _ = capture(compiler + ["-o", str(executable), *request["paths"], str(harness)],
                            "compiler.log", 90)
        if status != 0:
            raise RuntimeError("Runtime reproduction harness did not compile")
        status, observed = capture(commands + ["-D", f"EXECUTABLE={executable}", "-f",
                                               str(scratch / "product-runtime.sb"), str(executable)],
                                   "runtime.log", 30, limit_writes=True)
        if not 0 <= status <= 125:
            raise RuntimeError("Isolated runtime did not complete normally")
        observed_hash = hashlib.sha256(observed).hexdigest()
        matched = status == request["exit_code"] and observed_hash == request["output_sha256"]
        evidence.update(kind="isolated-swift-runtime", case="swift-runtime-observation",
                        result="reproduced" if matched else "not-reproduced", runtime_request=request,
                        observed_exit=status, observed_sha256=observed_hash)
    else:
        status, diagnostics = capture(compiler + ["-typecheck", *request["paths"]], "compiler.log", 90)
        if status not in (0, 1):
            raise RuntimeError("Isolated compiler did not complete")
        matched = status == 1 and reproduced(diagnostics.decode("utf-8"), request)
        evidence.update(kind="isolated-swift-typecheck", case="swift-compiler-diagnostic",
                        result="reproduced" if matched else "not-reproduced", request=request)
    output.write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
