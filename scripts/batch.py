import json, os, subprocess, sys, time
import brotli
ROOT = os.path.expanduser('~/workspace/rich-integrity/models-compressed-20261213')
GLTFPACK = os.path.expanduser('~/workspace/tools/gltf-tools/node_modules/.bin/gltfpack')
WEBP = os.path.expanduser('~/workspace/tools/gltf-tools/rich-webp.mjs')
inv = json.load(open('/tmp/rich-models.json'))
results = []
for x in sorted(inv, key=lambda y: y['size']):
    rel = x['key'][len('models/'):]
    orig = os.path.join(ROOT, 'originals', rel)
    packed = os.path.join(ROOT, 'compressed', rel)
    wire = packed + '.br'
    os.makedirs(os.path.dirname(packed), exist_ok=True)
    t0 = time.time()
    if os.path.exists(wire) and os.path.exists(packed) and os.path.getsize(packed) > 0:
        print(f'SKIP {rel}', flush=True)
    else:
        tmp = os.path.join(ROOT, 'work', 'tmp-webp.glb')
        r = subprocess.run(['node', WEBP, orig, tmp], capture_output=True, text=True)
        if r.returncode != 0:
            print(f'FAIL webp {rel}: {r.stderr[-500:]}', flush=True)
            results.append({'rel': rel, 'error': 'webp: ' + r.stderr[-300:]})
            continue
        tex = r.stdout.strip()
        r = subprocess.run([GLTFPACK, '-i', tmp, '-o', packed, '-cc', '-kn', '-vp', '16', '-vt', '16', '-vn', '12'],
                           capture_output=True, text=True)
        if r.returncode != 0:
            print(f'FAIL gltfpack {rel}: {r.stderr[-500:]} {r.stdout[-300:]}', flush=True)
            results.append({'rel': rel, 'error': 'gltfpack: ' + (r.stderr + r.stdout)[-300:]})
            continue
        data = open(packed, 'rb').read()
        assert data[:4] == b'glTF', rel
        comp = brotli.compress(data, quality=11)
        assert brotli.decompress(comp) == data
        open(wire, 'wb').write(comp)
        print(f'OK {rel} {x["size"]} -> {len(data)} -> {len(comp)} tex={tex} warn={r.stderr.strip()[:120]} {time.time()-t0:.1f}s', flush=True)
    results.append({'rel': rel, 'before': x['size'],
                    'packed': os.path.getsize(packed), 'wire': os.path.getsize(wire)})
json.dump(results, open(os.path.join(ROOT, 'work', 'results.json'), 'w'), indent=1)
ok = [r for r in results if 'wire' in r]
print(f'DONE {len(ok)}/{len(results)} before={sum(r["before"] for r in ok)} packed={sum(r["packed"] for r in ok)} wire={sum(r["wire"] for r in ok)}')
for r in results:
    if 'error' in r: print('ERROR', r)
