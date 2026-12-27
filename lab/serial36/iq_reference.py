"""Generate exact IQ dot-product digests via the independent GGML C decoder.

GGML_BASE=/path/to/libggml-base.so python3 lab/serial36/iq_reference.py
Use @node-llama-cpp/linux-x64@3.22.5 as in lab/quant36/README.md.
"""
import ctypes as ct
from hashlib import sha256
import json
import os
from pathlib import Path
import struct

BLOCKS = {16: ('iq2_xxs', 66), 17: ('iq2_xs', 74), 18: ('iq3_xxs', 98), 23: ('iq4_xs', 136)}
BASE = Path(os.environ['GGML_BASE'])
LIB = ct.CDLL(str(BASE.resolve()))


def generated(seed):
    while True:
        seed = (1664525 * seed + 1013904223) % 2**32
        yield seed >> 24


def reference(kind, cols, rows=128):
    name, width = BLOCKS[kind]
    decode = getattr(LIB, 'dequantize_row_' + name)
    decode.argtypes = [ct.c_void_p, ct.c_void_p, ct.c_int64]
    decode.restype = None
    seed = cols * 32 + kind
    fixture = generated(seed)
    x = [(next(fixture) % 5 - 2) / 128 for _ in range(cols)]
    stride = cols // 256 * width
    data = bytearray(next(fixture) for _ in range(rows * stride))
    for pos in range(0, len(data), width):
        # Dyadic scales. Integer sums stay exact under the SIMD regrouping.
        struct.pack_into('<e', data, pos, 1 / 64 if data[pos] & 1 else -1 / 128)
    weights = (ct.c_float * (rows * cols))()
    decode(bytes(data), weights, rows * cols)
    dots = [sum(a*b for a, b in zip(x, weights[i:i+cols]))
            for i in range(0, len(weights), cols)]
    result = struct.pack(f'<{rows}f', *dots)
    return dict(kind=kind, cols=cols, rows=rows, seed=seed, stride=stride,
                sha256=sha256(result).hexdigest())


if __name__ == '__main__':
    print(json.dumps(dict(libggmlBaseSHA256=sha256(BASE.read_bytes()).hexdigest(),
                          cases=[reference(k, n) for k in BLOCKS for n in (512, 2048)]),
                     indent=2))
