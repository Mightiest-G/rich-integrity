import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {MeshoptDecoder} from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import fs from 'fs';
globalThis.self=globalThis;
globalThis.Image=class{constructor(){this.width=2;this.height=2;} set src(v){this._src=v; setTimeout(()=>this.onload&&this.onload(),0);} get src(){return this._src;}};
await MeshoptDecoder.ready;
async function load(p){
 const buf=fs.readFileSync(p);
 const loader=new GLTFLoader(); loader.setMeshoptDecoder(MeshoptDecoder);
 const g=await loader.parseAsync(buf.buffer.slice(buf.byteOffset,buf.byteOffset+buf.byteLength),'');
 g.scene.updateMatrixWorld(true);
 const names=new Set(),meshes=[];let tris=0,degen=0;
 g.scene.traverse(o=>{if(o.name)names.add(o.name); if(o.isMesh){
   const pos=o.geometry.attributes.position;
   const box=new THREE.Box3().setFromBufferAttribute(pos);box.applyMatrix4(o.matrixWorld);
   const idx=o.geometry.index; const t=(idx?.count||0)/3; tris+=t;
   if(idx){const a=idx.array; for(let i=0;i<a.length;i+=3){if(a[i]===a[i+1]||a[i+1]===a[i+2]||a[i]===a[i+2])degen++;}}
   meshes.push({verts:pos.count,tris:t,skel:o.skeleton?.bones.length||0,box:[box.min.toArray(),box.max.toArray()]});
 }});
 return {names,meshes,tris,degen,anims:g.animations.length};
}
const root=process.env.HOME+'/workspace/rich-integrity/models-compressed-20261213';
const results=JSON.parse(fs.readFileSync(root+'/work/results.json','utf8'));
const out=[];
for(const r of results){
 if(!r.wire){out.push({rel:r.rel,error:r.error});continue;}
 try{
  const a=await load(root+'/originals/'+r.rel), b=await load(root+'/compressed/'+r.rel);
  const missing=[...a.names].filter(n=>!b.names.has(n)&&!/_\d+$/.test(n));
  let boxDiff=0;
  for(let i=0;i<Math.min(a.meshes.length,b.meshes.length);i++)for(let s=0;s<2;s++)for(let c=0;c<3;c++)
    boxDiff=Math.max(boxDiff,Math.abs(a.meshes[i].box[s][c]-b.meshes[i].box[s][c]));
  const rec={rel:r.rel,trisA:a.tris,trisB:b.tris,meshesA:a.meshes.length,meshesB:b.meshes.length,
    skelA:a.meshes.map(m=>m.skel),skelB:b.meshes.map(m=>m.skel),animsA:a.anims,animsB:b.anims,
    missingNames:missing,boxDiffM:boxDiff,degenA:a.degen,degenB:b.degen};
  out.push(rec); console.log(JSON.stringify(rec));
 }catch(e){out.push({rel:r.rel,verifyError:String(e).slice(0,300)});console.log('VERIFY-FAIL',r.rel,String(e).slice(0,300));}
}
fs.writeFileSync(root+'/work/verify.json',JSON.stringify(out,null,1));
console.log('VERIFY DONE',out.length);
