"""Reproduce the candidate catalogue from pinned HF metadata and bounded GGUF ranges."""
from functools import cache
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
from layers import number, skip, string

LIMIT = 16 * 1024**2
HF = "https://huggingface.co"


def require(condition, message):
    if not condition:
        raise ValueError(message)


@cache
def metadata(path):
    raw = subprocess.check_output([
        "curl", "-fsSL", "--retry", "2", "--max-time", "90",
        "--max-filesize", str(LIMIT), f"{HF}/{path}",
    ])
    return json.loads(raw)


def prefix(url, size):
    with tempfile.TemporaryDirectory() as tmp:
        headers = Path(tmp) / "headers"
        raw = subprocess.check_output([
            "curl", "-fsSL", "--retry", "2", "--max-time", "120",
            "--max-filesize", str(LIMIT), "--range", f"0-{LIMIT-1}",
            "-D", str(headers), url,
        ])
        ranges = [s.lower() for s in headers.read_text().splitlines()
                  if s.lower().startswith("content-range:")]
        require(len(raw) == LIMIT and ranges[-1:] == [f"content-range: bytes 0-{LIMIT-1}/{size}"],
                "Unexpected range")
        return raw


def layout(raw, size):
    """Count aligned file spans. Only for the selected, trusted single-file GGUFs."""
    f = BytesIO(raw)
    require(f.read(4) == b"GGUF" and number(f) == 3, "Expected GGUF v3")
    count = number(f, "Q")
    fields = {}
    for _ in range(number(f, "Q")):
        key, kind = string(f), number(f)
        if kind == 4:
            fields[key] = number(f)
        elif kind == 8 and key in ("general.architecture", "tokenizer.chat_template"):
            fields[key] = string(f)
        else:
            skip(f, kind)
    tensors = []
    for _ in range(count):
        name = string(f)
        dims = [number(f, "Q") for _ in range(number(f))]
        kind, offset = number(f), number(f, "Q")
        tensors.append((offset, name, dims, kind))
    alignment = fields.get("general.alignment", 32)
    base = (f.tell() + alignment - 1) // alignment * alignment
    arch = fields["general.architecture"]
    blocks = [0] * fields[arch + ".block_count"]
    routed = [0] * len(blocks)
    types = set()
    tensors.sort()
    require(tensors[0][0] == 0 and base <= len(raw), "Missing GGUF table")
    tensors.append((size - base, "", [], 0))
    for (offset, name, dims, kind), (end, *_) in zip(tensors, tensors[1:]):
        require(end > offset and offset % alignment == 0, "Invalid tensor offsets")
        if name.startswith("blk."):
            i = int(name.split(".")[1])
            blocks[i] += end - offset
            if name.endswith("_exps.weight"):
                require(dims[-1] == fields[arch + ".expert_count"], "Unexpected expert shape")
                routed[i] += end - offset
                types.add(kind)
    require(min(blocks) > 0 and sum(blocks) + base <= size, "Incomplete layout")
    template = fields.get("tokenizer.chat_template")
    return dict(
        architecture=arch, headerBytes=base, headerSHA256=sha256(raw[:base]).hexdigest(),
        chatTemplateSHA256=sha256(template.encode()).hexdigest() if template else None,
        sharedBytes=size - sum(blocks), blockBytes=blocks, routedExpertBytes=routed,
        expertTypes=sorted(types), experts=fields.get(arch + ".expert_count", 0),
        activeExperts=fields.get(arch + ".expert_used_count", 0),
        ggufContextTokens=fields[arch + ".context_length"],
    )


def state(cfg, info):
    """One sequence. Unmodelled variants must stay out of automatic planning."""
    layers = cfg["num_hidden_layers"]
    arch = info["architecture"]
    if arch in ("gemma4", "nemotron_h_moe") or layers != len(info["blockBytes"]):
        return {}
    require(info["ggufContextTokens"] == cfg["max_position_embeddings"], "Context mismatch")
    interval, recurrent = 1, 0
    if arch in ("qwen35moe", "qwen35"):
        interval = cfg["full_attention_interval"]
        pattern = ["linear_attention"] * (interval - 1) + ["full_attention"]
        require(cfg["layer_types"] == pattern * (layers // interval), "Attention layout")
        key = cfg["linear_key_head_dim"]
        value = cfg["linear_value_head_dim"] * cfg["linear_num_value_heads"]
        inputs = 2 * key * cfg["linear_num_key_heads"] + value
        recurrent = 4 * (key * value + (cfg["linear_conv_kernel_dim"] - 1) * inputs)
    head = cfg.get("head_dim", cfg["hidden_size"] // cfg["num_attention_heads"])
    full = layers // interval
    return dict(layers=layers, fullAttentionLayers=full, fullAttentionInterval=interval,
                kvBytesPerToken=4 * full * cfg["num_key_value_heads"] * head,
                recurrentBytesPerLayer=recurrent)


def inspect(model, modelRevision, gguf, revision, quant, name):
    manifest = metadata(f"api/models/{gguf}/revision/{revision}?blobs=true")
    card = manifest["cardData"]
    require(manifest["sha"] == revision and card["base_model"] in ([model], model),
            "Unexpected revision or model")
    config = metadata(f"{model}/raw/{modelRevision}/config.json")
    text = config.get("text_config", config)
    artifact = next(x for x in manifest["siblings"] if x["rfilename"] == name)
    size, digest = artifact["size"], artifact["lfs"]["sha256"]
    require(size == artifact["lfs"]["size"] and re.fullmatch("[0-9a-f]{64}", digest),
            "Missing artifact identity")
    url = f"{HF}/{gguf}/resolve/{revision}/{name}"
    info = layout(prefix(url, size), size)
    return dict(id=name.removesuffix(".gguf"), model=model, modelRevision=modelRevision,
                revision=revision, license=card["license"], quant=quant, bytes=size,
                files=[dict(source=url, bytes=size, sha256=digest)],
                contextTokens=text["max_position_embeddings"], **info, **state(text, info))


def main(ids):
    entries = [item for name in ["models", "research"]
               for item in json.loads((ROOT / f"{name}.json").read_text())]
    keys = {item["id"] for item in entries}
    require(len(keys) == len(entries), "Duplicate candidate")
    require(ids and (ids == ["--all"] or set(ids) <= keys),
            "Pass exact candidate IDs or --all (16 MiB per file)")
    for item in entries:
        if ids != ["--all"] and item["id"] not in ids:
            continue
        file = item["files"][0]
        gguf, tail = file["source"].removeprefix(HF + "/").split("/resolve/")
        revision, name = tail.split("/", 1)
        result = inspect(item["model"], item["modelRevision"], gguf, revision, item["quant"], name)
        require(item == result, f"Mismatch: {name}")
        print("Verified metadata and GGUF header", item["id"], flush=True)


if __name__ == "__main__":
    main(sys.argv[1:])
