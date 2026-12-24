import hashlib
import json
import tarfile
from pathlib import Path

def sha(data):
    return hashlib.sha256(data).hexdigest()

root = Path(__file__).parent
expected = json.loads((root / 'parent-sha256.json').read_text())
with tarfile.open('archive/artifact.tar') as archive:
    files = {entry.name.removeprefix('./'): entry for entry in archive if entry.isfile()}
    assert set(files) == set(expected), sorted(set(files) ^ set(expected))
    for name, digest in expected.items():
        data = archive.extractfile(files[name]).read()
        assert sha(data) == digest, name
        target = Path('restored') / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
print(f'Rollback archive byte-verified: {len(expected)} files')

candidate = json.loads((root / 'candidate-sha256.json').read_text())
for kind, manifest in candidate.items():
    directory = Path(kind)
    files = {str(file.relative_to(directory)): file for file in directory.rglob('*') if file.is_file()}
    assert set(files) == set(manifest), (kind, sorted(set(files) ^ set(manifest)))
    for name, digest in manifest.items():
        assert sha(files[name].read_bytes()) == digest, (kind, name)
print('Parent and child transfer candidates match the main CI artifacts byte-for-byte')
