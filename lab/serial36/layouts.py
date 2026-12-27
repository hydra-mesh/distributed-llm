"""Audit the seven worker layouts from pinned GGUF headers.

python3 lab/serial36/layouts.py                        # bounded Hugging Face ranges
python3 lab/serial36/layouts.py --headers DIRECTORY    # DIRECTORY/<quant>.head
python3 lab/serial36/layouts.py --file MODEL.gguf      # autodetect from header hash
"""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'lab'))
from catalog.verify import prefix, require
from layers import number, skip, string

PROFILES = [m for m in json.loads((ROOT / 'lab/catalog/models.json').read_text())
            if m['id'].startswith('Qwen3.6-35B-A3B-')]
TOKENIZER = '12ff1b21a954737edb7647d28971b3b267c42366187716315b4fc7ab6b5f225b'


def directory(raw, model):
    require(len(raw) == model['headerBytes'] and sha256(raw).hexdigest() == model['headerSHA256'],
            'Unpinned header')
    f = BytesIO(raw)
    require(f.read(4) == b'GGUF' and number(f) == 3, 'Expected GGUF v3')
    n = number(f, 'Q')
    require(n == 733, 'Unexpected tensor count')
    tokenizer = sha256()
    for _ in range(number(f, 'Q')):
        start = f.tell()
        key, kind = string(f), number(f)
        if key in ('tokenizer.ggml.tokens', 'tokenizer.ggml.merges'):
            expected = 2072 if key.endswith('tokens') else 5848804
            require(kind == 9 and f.tell() + 12 == expected, 'Unexpected tokenizer array')
        skip(f, kind)
        if key.startswith('tokenizer.'):
            tokenizer.update(raw[start:f.tell()])
    require(tokenizer.hexdigest() == TOKENIZER, 'Tokenizer metadata changed')

    tensors = []
    for _ in range(n):
        name = string(f).removesuffix('.weight')
        dims = [number(f, 'Q') for _ in range(number(f))]
        kind, offset = number(f), number(f, 'Q') + len(raw)
        tensors.append((offset, name, dims, kind))
    require((f.tell()+31)//32*32 == len(raw), 'Wrong aligned tensor base')
    tensors.sort()
    ends = [t[0] for t in tensors[1:]] + [model['bytes']]
    result = {name: dict(dims=dims, kind=kind, offset=offset, bytes=end-offset)
              for (offset, name, dims, kind), end in zip(tensors, ends)}
    require(len(result) == n, 'Repeated tensor name')
    return result


def verify(raw, model):
    expected = directory(raw, model)
    actual = json.loads(subprocess.check_output([
        'node', '--input-type=module', '-e',
        "import {variantLayout} from './src/runtime/qwen/variants.mjs';"
        "console.log(JSON.stringify(variantLayout(process.argv[1])))",
        model['quant'],
    ], cwd=ROOT))
    require(list(actual.items()) == list(expected.items()), 'Worker tensor directory mismatch')
    canonical = json.dumps(expected, separators=(',', ':')).encode()
    return sha256(canonical).hexdigest()


def main():
    parser = ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--headers', type=Path)
    source.add_argument('--file', type=Path)
    args = parser.parse_args()
    require(len(PROFILES) == 7, 'Expected seven profiles')
    if args.file:
        profiles = [m for m in PROFILES if m['bytes'] == args.file.stat().st_size]
        require(len(profiles) == 1, 'Unknown or ambiguous size')
    else:
        profiles = PROFILES
    digests = {}
    for model in profiles:
        quant, size = model['quant'], model['headerBytes']
        if args.file or args.headers:
            path = args.file or args.headers / (quant + '.head')
            with path.open('rb') as stream:
                raw = stream.read(size)
        else:
            raw = prefix(model['files'][0]['source'], model['bytes'])[:size]
        digests[quant] = verify(raw, model)
    print(json.dumps(digests, indent=2))


if __name__ == '__main__':
    main()
