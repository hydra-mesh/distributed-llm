"""One real routed bank on four pinned GGUFs, checked against GGML + NumPy."""
import ctypes as ct
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from layers import number, skip, string

TYPES = {8: ('q8_0', 272), 12: ('q4_K', 144), 13: ('q5_K', 176), 14: ('q6_K', 210)}
QUANTS = ['UD-Q4_K_M', 'UD-Q5_K_M', 'UD-Q6_K', 'Q8_0']
ROOT = 'blk.20.ffn_'
PARTS = ['gate_exps', 'up_exps', 'down_exps']
ROUTER = 'gate_inp'
LIB = ct.CDLL(os.environ['GGML_BASE'])


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fetch(model, offset, length):
    require(0 < length <= 12 * 2**20 and 0 <= offset <= model['bytes'] - length,
            'Invalid range')
    end = offset + length - 1
    with TemporaryDirectory() as tmp:
        headers = Path(tmp) / 'headers'
        payload = Path(tmp) / 'payload'
        status = subprocess.check_output([
            'curl', '--fail', '--silent', '--show-error', '--location', '--retry', '2',
            '--max-time', '90', '--max-filesize', str(length), '--proto', '=https',
            '--range', f'{offset}-{end}', '--dump-header', str(headers),
            '--output', str(payload), '--write-out', '%{http_code}', model['files'][0]['source']
        ])
        lines = headers.read_text().lower().splitlines()
        spans = [line for line in lines if line.startswith('content-range:')]
        require(status == b'206' and spans and spans[-1] == f"content-range: bytes {offset}-{end}/{model['bytes']}"
                and payload.stat().st_size == length, 'Unexpected HTTP range')
        return payload.read_bytes()


def layout(model):
    raw = fetch(model, 0, model['headerBytes'])
    require(sha256(raw).hexdigest() == model['headerSHA256'], 'Header digest mismatch')
    f = BytesIO(raw)
    require(f.read(4) == b'GGUF' and number(f) == 3, 'Expected GGUF v3')
    count = number(f, 'Q')
    for _ in range(number(f, 'Q')):
        string(f)
        skip(f, number(f))
    tensors = {}
    for _ in range(count):
        name = string(f).removesuffix('.weight')
        dims = [number(f, 'Q') for _ in range(number(f))]
        kind, offset = number(f), number(f, 'Q') + len(raw)
        if name == ROOT + ROUTER:
            require(dims == [2048, 256] and kind == 0, 'Unsupported router')
            size = 2048 * 256 * 4
        elif name in [ROOT + suffix for suffix in PARTS]:
            shape = [512, 2048] if name.endswith('down_exps') else [2048, 512]
            require(dims == shape + [256] and kind in TYPES, 'Unsupported expert')
            size = 2048 * 512 * TYPES[kind][1]
        else:
            continue
        tensors[name] = dict(dims=dims, offset=offset, kind=kind, bytes=size)
    require((f.tell()+31)//32*32 == len(raw) and len(tensors) == 4, 'Incomplete header')
    return tensors


def dequant(tensor, raw):
    cols, rows, _ = tensor['dims']
    name, per_block = TYPES[tensor['kind']]
    require(len(raw) * 256 == cols * rows * per_block, 'Incorrect matrix size')
    dest = np.empty((rows, cols), dtype=np.float32)
    unpack = getattr(LIB, 'dequantize_row_' + name)
    unpack.argtypes = [ct.c_void_p, ct.c_void_p, ct.c_int64]
    unpack.restype = None
    unpack(raw, dest.ctypes.data, dest.size)
    return dest.astype(np.float64)


def run(model, tmp, pin):
    print('Reading', model['quant'], file=sys.stderr, flush=True)
    table = layout(model)
    rt = table[ROOT + ROUTER]
    router = fetch(model, rt['offset'], rt['bytes'])
    # Deterministic RMS ~1 activation, without any text or recorded user data.
    x = ((np.arange(2048)*73 % 257 - 128)/74).astype('<f4')
    scores = (np.frombuffer(router, '<f4').reshape(256, 2048).astype(np.float64) @ x).astype('<f4')
    require(np.isfinite(scores).all(), 'Nonfinite router output')
    ids = np.argsort(-scores, kind='stable')[:8].tolist()
    coeff = scores[ids].astype(np.float64)
    coeff = np.exp(coeff - coeff.max())
    coeff /= coeff.sum()
    spans = {rt['offset']: router}
    jobs = []
    for i in ids:
        for part in PARTS:
            t = table[ROOT + part]
            size = t['bytes'] // 256
            jobs.append((t['offset'] + size*i, size))
    with ThreadPoolExecutor(5) as pool:
        for (off, size), data in zip(jobs, pool.map(lambda job: fetch(model, *job), jobs)):
            spans[off] = data
    digest = sha256()
    for off, data in sorted(spans.items()):
        digest.update(off.to_bytes(8, 'little'))
        digest.update(data)
        (tmp / str(off)).write_bytes(data)
    require(ids == pin['ids'] and digest.hexdigest() == pin['sampleSHA256'],
            'Unexpected expert selection or range digest mismatch')
    vectors = []
    for i in ids:
        def mat(name):
            t = table[ROOT + name]
            return dequant(t, spans[t['offset'] + i * (t['bytes']//256)])
        gate = mat('gate_exps') @ x
        up = mat('up_exps') @ x
        y = mat('down_exps') @ ((gate / (1 + np.exp(-gate))) * up)
        vectors.append(y)
    (tmp / 'inputs.json').write_text(json.dumps(dict(table=table, x=x.tolist())))
    out = json.loads(subprocess.check_output(['node', HERE / 'project.mjs', tmp]))
    require(out['ids'] == ids, 'Wrong routed expert IDs')
    require(out['bytes'] == sum(len(v) for v in spans.values()), 'Wrong byte count')
    ref = np.stack(vectors)
    actual = np.asarray(out['experts'])
    require(actual.shape == ref.shape == (8, 2048), 'Wrong output shape')
    errors = np.linalg.norm(actual-ref, axis=1) / np.linalg.norm(ref, axis=1)
    mix = coeff @ ref
    mixed_error = np.linalg.norm(out['mixed'] - mix) / np.linalg.norm(mix)
    require(np.max(errors) < 1e-5 and mixed_error < 1e-5, 'Projection error above threshold')
    print(json.dumps(dict(quant=model['quant'], headerSHA256=model['headerSHA256'],
                          sampleSHA256=digest.hexdigest(), layer=20, ids=ids,
                          kinds=[table[ROOT+p]['kind'] for p in PARTS], sampleBytes=out['bytes'],
                          maxExpertRelativeL2=float(np.max(errors)), mixedRelativeL2=float(mixed_error))),
          flush=True)


if __name__ == '__main__':
    models = json.loads((HERE.parent / 'catalog' / 'models.json').read_text())
    pins = {r['quant']: r for r in map(json.loads, (HERE / 'results.jsonl').read_text().splitlines())}
    for quant in QUANTS:
        item = next(m for m in models if m['id'] == 'Qwen3.6-35B-A3B-' + quant)
        with TemporaryDirectory() as tmp:
            run(item, Path(tmp), pins[quant])
