"""Generate logical part extents for a pinned, single-file Qwen3.6 GGUF.

python3 lab/moe/parts.py --hash ../models/moe.gguf > lab/moe/parts-q4.json
By default only the header is read and authenticated. The file digest comes from
the catalogue. --hash streams all weights, verifying that digest and including
digests per logical part in ascending file offset order.
"""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
from catalog.verify import layout, require
from layers import number, skip, string

MODELS = {
    m["quant"]: m for m in json.loads((ROOT.parent / "catalog/models.json").read_text())
    if m["model"] == "Qwen/Qwen3.6-35B-A3B"
}


def partition(header, profile):
    """Combine adjacent tensors in the same part, including alignment padding."""
    require(sha256(header).hexdigest() == profile["headerSHA256"], "Unexpected header")
    info = layout(header, profile["bytes"])
    require(all(profile[k] == v for k, v in info.items()), "Catalogue mismatch")

    # The catalogue parser validates tensor spans but returns aggregate sizes only.
    stream = BytesIO(header)
    stream.seek(8)
    tensors = number(stream, "Q")
    for _ in range(number(stream, "Q")):
        string(stream)
        skip(stream, number(stream))
    starts = [(0, 0)]
    for _ in range(tensors):
        name = string(stream)
        stream.seek(8 * number(stream) + 4, 1)
        offset = len(header) + number(stream, "Q")
        part = int(name.split(".")[1]) + 1 if name.startswith("blk.") else 0
        starts.append((offset, part))
    starts.sort()
    starts.append((profile["bytes"], None))
    parts = []
    sizes = [0] * (profile["layers"] + 1)
    for (offset, part), (end, _) in zip(starts, starts[1:]):
        sizes[part] += end - offset
        if parts and parts[-1]["part"] == part:
            parts[-1]["length"] += end - offset
        else:
            parts.append(dict(part=part, offset=offset, length=end - offset))
    require(sizes == [profile["sharedBytes"], *profile["blockBytes"]], "Part size mismatch")
    return dict(sha256=profile["files"][0]["sha256"], parts=parts)


def add_hashes(stream, result, count):
    digest = sha256()
    by_part = [sha256() for _ in range(count)]
    for span in result["parts"]:
        require(stream.tell() == span["offset"], "Non-contiguous file")
        remaining = span["length"]
        while remaining:
            chunk = stream.read(min(remaining, 4 * 1024**2))
            require(chunk, "Truncated model")
            digest.update(chunk)
            by_part[span["part"]].update(chunk)
            remaining -= len(chunk)
    require(not stream.read(1) and digest.hexdigest() == result["sha256"], "Model mismatch")
    result["sha256ByPart"] = [part.hexdigest() for part in by_part]


def manifest(path, quant="UD-Q4_K_M", hashes=False):
    profile = MODELS[quant]
    require(path.stat().st_size == profile["bytes"], "Unexpected file size")
    with path.open("rb") as stream:
        result = partition(stream.read(profile["headerBytes"]), profile)
        if hashes:
            stream.seek(0)
            add_hashes(stream, result, profile["layers"] + 1)
        return result


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    parser.add_argument("--quant", choices=MODELS, default="UD-Q4_K_M")
    parser.add_argument("--hash", action="store_true")
    args = parser.parse_args()
    print(json.dumps(manifest(args.path, args.quant, args.hash), separators=(",", ":")))
