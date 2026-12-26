"""Download selected models only, verify SHA-256, never overwrite a local model."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
models = Path(os.environ.get("MODELS", root.parent.parent / "models")).resolve()
models.mkdir(parents=True, exist_ok=True)
manifest = json.loads((root / "models.json").read_text())
if not sys.argv[1:]:
    for key, entry in manifest.items():
        print(key, entry["bytes"])
    raise SystemExit("Pass one or more keys to download.")


def verify(path, expected):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError(f"{path} failed SHA-256 verification")


for key in sys.argv[1:]:
    entry = manifest[key]
    dest = models / (key + (".bin" if key == "whisper" else ".gguf"))
    if not dest.exists():
        with tempfile.NamedTemporaryFile(dir=models) as tmp:
            subprocess.run(["curl", "-fL", "--retry", "2", "--output", tmp.name, entry["source"]], check=True)
            verify(Path(tmp.name), entry["sha256"])
            os.link(tmp.name, dest)
    else:
        verify(dest, entry["sha256"])
    print("verified", dest)
