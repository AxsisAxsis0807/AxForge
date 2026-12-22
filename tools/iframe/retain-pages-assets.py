"""Keep immutable files from the currently published parent Pages artifact."""
import json
import re
import shutil
import sys
import tarfile
import urllib.request
from pathlib import Path

archive, destination = map(Path, sys.argv[1:])
live = "https://axsisaxsis0807.github.io/AxForge/axforge-build.json"
with urllib.request.urlopen(live, timeout=20) as response:
    published = json.load(response)

kept = 0
with tarfile.open(archive) as pages:
    entries = {member.name.removeprefix("./"): member for member in pages.getmembers() if member.isfile()}
    identity = entries.get("axforge-build.json")
    if identity is None or json.load(pages.extractfile(identity)) != published:
        raise SystemExit("Previous artifact identity differs from live parent Pages")
    for name, member in entries.items():
        if not re.fullmatch(r"assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+", name):
            continue
        output = destination / name
        if not output.exists():
            with pages.extractfile(member) as source, output.open("xb") as target:
                shutil.copyfileobj(source, target)
        kept += 1
if not kept:
    raise SystemExit("Previous artifact did not contain any hashed assets")
print(f"Preserved {kept} published hashed asset paths")
