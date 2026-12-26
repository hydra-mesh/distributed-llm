"""Extract aligned file spans for scheduler exploration, only on pinned GGUFs."""
import hashlib
import json
import os
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parent
MODELS = Path(os.environ.get("MODELS", ROOT.parent.parent / "models"))
MANIFEST = json.loads((ROOT / "models.json").read_text())
WIDTH = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}


def number(stream, fmt="I"):
    return struct.unpack("<" + fmt, stream.read(struct.calcsize("<" + fmt)))[0]


def string(stream):
    return stream.read(number(stream, "Q")).decode()


def skip(stream, kind, n=1):
    if kind in WIDTH:
        stream.seek(WIDTH[kind] * n, 1)
        return
    for _ in range(n):
        if kind == 8:
            stream.seek(number(stream, "Q"), 1)
        elif kind == 9:
            skip(stream, number(stream), number(stream, "Q"))
        else:
            raise ValueError(f"Unknown GGUF type {kind}")


def inspect(key):
    with (MODELS / f"{key}.gguf").open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
        if digest.hexdigest() != MANIFEST[key]["sha256"]:
            raise ValueError("Unpinned input")
        stream.seek(0)
        if stream.read(4) != b"GGUF" or number(stream) != 3:
            raise ValueError("Expected GGUF v3")
        count = number(stream, "Q")
        alignment = 32
        info = {}
        for _ in range(number(stream, "Q")):
            name, kind = string(stream), number(stream)
            if name == "general.alignment":
                alignment = number(stream)
            elif name == "general.architecture":
                info["architecture"] = string(stream)
            elif name == "tokenizer.chat_template":
                info["chatTemplateSHA256"] = hashlib.sha256(string(stream).encode()).hexdigest()
            else:
                skip(stream, kind)
        tensors = []
        for _ in range(count):
            name = string(stream)
            stream.seek(8 * number(stream) + 4, 1)
            tensors.append((number(stream, "Q"), name))
        base = (stream.tell() + alignment - 1) // alignment * alignment
    tensors.sort()
    tensors.append((MANIFEST[key]["bytes"] - base, "end"))
    layers, shared = {}, {}
    for (offset, name), (end, _) in zip(tensors, tensors[1:]):
        if name.startswith("blk."):
            i = int(name.split(".")[1])
            layers[i] = layers.get(i, 0) + end - offset
        else:
            shared[name] = end - offset
    spans = [layers[i] for i in range(len(layers))]
    if sum(spans) + sum(shared.values()) + base != MANIFEST[key]["bytes"]:
        raise ValueError("Tensor offsets do not cover the expected artifact")
    return dict(info, headerBytes=base, nonBlockBytes=shared, blockBytes=spans)


if __name__ == "__main__":
    print(json.dumps({key: inspect(key) for key in sys.argv[1:]}, indent=2))
