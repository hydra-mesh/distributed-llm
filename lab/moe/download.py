"""Fetch the pinned GGUF to a disk file without holding the model in memory."""
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

catalog = json.loads((Path(__file__).resolve().parents[1] / 'catalog/models.json').read_text())
quant = os.environ.get('QUANT', 'UD-Q4_K_M')
spec, = next(m['files'] for m in catalog if m['id'] == 'Qwen3.6-35B-A3B-' + quant)
dest = Path(sys.argv[1])
part = dest.with_name(dest.name + ".partial")
chunk = 32 * 1024**2
size = spec["bytes"]
start = time.monotonic()


def fetch(offset):
    end = min(offset + chunk, size) - 1
    n = end - offset + 1
    for attempt in range(5):
        result = subprocess.run([
            "curl", "--max-time", "180", "--max-filesize", str(n), "-fsSL",
            "-r", f"{offset}-{end}", "-w", "%{http_code}", spec["source"]
        ], stdout=subprocess.PIPE)
        if not result.returncode and len(result.stdout) == n + 3 and result.stdout.endswith(b"206"):
            if os.pwrite(fd, result.stdout[:-3], offset) != n:
                raise IOError("short write")
            return n
        time.sleep(2**attempt)
    raise IOError(f"failed range {offset}-{end}")


if not dest.exists():
    with part.open("xb") as stream:
        fd = stream.fileno()
        done = 0
        with concurrent.futures.ThreadPoolExecutor(int(os.environ.get("JOBS", "4"))) as pool:
            for n in pool.map(fetch, range(0, size, chunk)):
                done += n
                print(done, round(done / 1e6 / (time.monotonic()-start), 2), "MB/s", flush=True)
with (dest if dest.exists() else part).open("rb") as stream:
    if hashlib.file_digest(stream, "sha256").hexdigest() != spec["sha256"]:
        raise ValueError("GGUF integrity failure")
if not dest.exists():
    os.link(part, dest)
    part.unlink()
print("verified", dest)
