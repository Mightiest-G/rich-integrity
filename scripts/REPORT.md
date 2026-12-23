# Rich Integrity models-v2 compression — 2026-12-13

Pipeline: PNG→WebP lossless / JPEG→WebP q95 (sharp via gltf-transform; KTX2 and existing WebP left as-is),
gltfpack `-cc -kn -vp 16 -vt 16 -vn 12`, brotli q11 stored with `Content-Encoding: br`,
`Content-Type: model/gltf-binary`. Uploaded to `models-v2/<same relative path>` in bucket
`rich-integrity-assets`. Originals under `models/` untouched. Decoder at bucket root `meshopt_decoder.js`.

Totals: 37 models, 113.60 MB → 60.74 MB packed → 50.52 MB wire (-55.5%).

Top 8 (before → packed → wire MB): pusher 56.20→10.41→9.40; esmeralda 9.07→8.28→5.53;
sword 6.97→6.94→3.28; warden 6.94→4.31→3.59; walter 4.58→2.63→2.57; trippy_v2 2.31→2.13→2.05;
kits/wall 1.84→1.78→1.69; kits/cave-arch 1.72→1.58→1.46.

Verification (Three GLTFLoader+MeshoptDecoder, original vs compressed): triangle counts identical
for 36/37; warden 162,619→162,449 (-170 degenerate tris dropped by gltfpack weld/quantize;
identical-material primitives merged). Node names preserved everywhere (-kn); mesh/primitive
object names change where primitives merge (warden, pusher, trippy_v2). Bone counts and animation
counts identical (pusher 91 bones/15 anims, warden 78/10, walter 65, trippy_v2 37).
Union bbox diff ≤1.2e-5 m on merged models, ≤1.7e-5 m overall. No index-degenerate tris in output.
sword.glb keeps KTX2 textures (needs KTX2/Basis loader as before); verified via gltf-transform
(tris 38,727=38,727, names preserved) since Three verify harness has no KTX2 loader.

Served check: all 37 `models-v2/` URLs return 200 with `Content-Encoding: br` and
Content-Length = .br size when the client sends `Accept-Encoding: br` (browsers do).
Without it, Cloudflare transparently decompresses to identity GLB. Spot check:
models-v2/kits/pillar.glb wire bytes brotli-decompress to a byte-identical packed GLB (glTF magic).
Decoder https://pub-f6609787affe4c598971d5246cd95af5.r2.dev/meshopt_decoder.js → 200,
text/javascript, 29,030 bytes.

Local artifacts: originals/, compressed/ (.glb + .glb.br), work/results.json, work/verify.json,
work/batch.log, work/upload.log. No browser verification possible from this subagent.
