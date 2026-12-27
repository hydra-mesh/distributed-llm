"""One disposable directory per pinned quantization. No access to existing downloads."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
LAB = ROOT / 'lab'
PROFILES = {m['quant']: m['files'][0] for m in
            json.loads((LAB / 'catalog/models.json').read_text())
            if m['id'].startswith('Qwen3.6-35B-A3B-') and len(m['files']) == 1}


def run(quant, browser=False):
    spec = PROFILES[quant]
    with tempfile.TemporaryDirectory(prefix='hydra-quant-') as temp:
        free = shutil.disk_usage(temp).free
        print(quant, 'available', free, 'required', spec['bytes'], file=sys.stderr)
        if free < spec['bytes'] + 512 * 1024**2:
            raise OSError('Insufficient space for this variant and a 512 MiB reserve')
        file = Path(temp) / 'weights.gguf'
        env = dict(os.environ, QUANT=quant, MODEL=str(file), CTX='512', SUITE='default')
        subprocess.run([sys.executable, LAB / 'moe/download.py', file], env=env,
                       check=True, stdout=sys.stderr, cwd=ROOT)
        result = subprocess.run(['node', LAB / 'moe/reference.mjs'], env=env,
                                check=True, stdout=subprocess.PIPE, text=True, cwd=ROOT)
        rows = [json.loads(line) for line in result.stdout.splitlines()]
        if [r['id'] for r in rows] != ['mini', 'correction']:
            raise ValueError('Missing model output')
        for row in rows:
            if (row['quant'] != quant or row['sha256'] != spec['sha256']
                    or row['modelBytes'] != spec['bytes'] or not row['mmap']
                    or not row['output']):
                raise ValueError('Invalid model or output')
            print(json.dumps(row, ensure_ascii=False), flush=True)
        if browser:
            subprocess.run([sys.executable, LAB / 'serial36/layouts.py', '--file', file],
                           check=True, stdout=sys.stderr, cwd=ROOT)
            ref = Path(temp) / 'reference.jsonl'
            ref.write_text(result.stdout)
            subprocess.run(['node', LAB / 'serial36/browser.mjs'], check=True, cwd=ROOT,
                           env=dict(env, REFERENCE=str(ref)))
    print(quant, 'temporary model removed', file=sys.stderr)


if __name__ == '__main__':
    selected = sys.argv[1:] or sorted(PROFILES, key=lambda q: PROFILES[q]['bytes'])
    if len(set(selected)) != len(selected) or not set(selected) <= PROFILES.keys():
        raise ValueError('Expected distinct names from the Qwen3.6 catalogue')
    for name in selected:
        run(name, browser=os.environ.get("BROWSER_TEST") == "1")
