"""Print GGUF spans for the lab. Call only with verified, trusted weights."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from layers import number, string, skip

size = json.loads(Path(__file__).with_name("weights.json").read_text())["bytes"]
with open(sys.argv[1], "rb") as stream:
    if stream.read(4) != b"GGUF" or number(stream) != 3:
        raise ValueError("Expected GGUF v3")
    count = number(stream, "Q")
    for _ in range(number(stream, "Q")):
        name, kind = string(stream), number(stream)
        if name == "general.alignment":
            assert number(stream) == 32
        else:
            skip(stream, kind)
    tensors = {}
    for _ in range(count):
        name = string(stream)
        dims = [number(stream, "Q") for _ in range(number(stream))]
        kind = number(stream)
        offset = number(stream, "Q")
        tensors[name.removesuffix(".weight")] = dict(dims=dims, kind=kind, offset=offset)
    base = (stream.tell() + 31) // 32 * 32

ordered = sorted(tensors.values(), key=lambda t: t["offset"])
for i, t in enumerate(ordered):
    end = ordered[i+1]["offset"] if i+1 < count else size-base
    t["bytes"] = end - t["offset"]
    t["offset"] += base
    elements = 1
    for d in t["dims"]:
        elements *= d
    assert t["bytes"] == elements * {0:1024, 8:272, 12:144, 13:176, 14:210}[t["kind"]] // 256
assert len(tensors) == count == 733
print(json.dumps(tensors))
