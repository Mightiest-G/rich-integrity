import json, os, sys, urllib.parse, urllib.request, urllib.error
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request
ROOT = os.path.expanduser('~/workspace/rich-integrity/models-compressed-20261213')
ACCOUNT_ID = "83852d2c77b0fad4addf919fb580c34e"
BASE = f"https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/r2"
BUCKET = "rich-integrity-assets"

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")

def put(key, filepath, content_type, content_encoding=None):
    data = open(filepath, 'rb').read()
    url = BASE + f"/buckets/{BUCKET}/objects/" + urllib.parse.quote(key, safe="/")
    req = urllib.request.Request(url, data=data, method="PUT")
    req.add_header("Content-Type", content_type)
    if content_encoding:
        req.add_header("Content-Encoding", content_encoding)
    add_surrogate_to_request(req, "custom.cloudflare", allowed_hosts=["api.cloudflare.com"])
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(req, timeout=300) as resp:
            body = resp.read()
    except urllib.error.HTTPError as e:
        detail = e.read().decode('utf-8', 'replace')[:500]
        print(f"HTTP {e.code} PUT {key}: {detail}", flush=True)
        if e.code == 429:
            print("RATE LIMITED - STOPPING", flush=True)
            sys.exit(429)
        raise SystemExit(f"upload failed {key} HTTP {e.code}")
    print(f"UP {key} {len(data)} bytes", flush=True)
    return len(data)

results = json.load(open(os.path.join(ROOT, 'work', 'results.json')))
done = []
for r in results:
    if 'wire' not in r:
        print('SKIP failed', r['rel']); continue
    key = 'models-v2/' + r['rel']
    n = put(key, os.path.join(ROOT, 'compressed', r['rel'] + '.br'),
            'model/gltf-binary', 'br')
    assert n == r['wire']
    done.append(key)
put('meshopt_decoder.js',
    os.path.expanduser('~/workspace/creamy-chronicles/web-nude-camp/meshopt_decoder.js'),
    'text/javascript')
print(f"UPLOADED {len(done)} models + decoder")
json.dump(done, open(os.path.join(ROOT, 'work', 'uploaded.json'), 'w'))
