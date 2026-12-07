// Usage: node process.mjs in.glb out.glb config.json-string
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { flatten, clearNodeTransform, prune, dedup, weld, simplify, simplifyPrimitive, textureCompress, meshopt, transformMesh } from '@gltf-transform/functions';
import { MeshoptSimplifier, MeshoptEncoder } from 'meshoptimizer';
import sharp from 'sharp'; import fs from 'node:fs';
const [,, inp, out, cfgS] = process.argv; const cfg = JSON.parse(cfgS);
await MeshoptSimplifier.ready; await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({'meshopt.encoder':MeshoptEncoder,'meshopt.decoder':MeshoptEncoder});
const doc = await io.read(inp); const root = doc.getRoot(); const scene = root.listScenes()[0];
// textures replace
const texs = root.listTextures();
for (const [i, f] of Object.entries(cfg.texReplace || {})) { texs[+i].setImage(fs.readFileSync(f)).setMimeType('image/png'); }
// remove primitives by material name / mesh names
const rmMat = new RegExp(cfg.removeMat || '^$'); const rmNode = new RegExp(cfg.removeNode || '^$');
// bake skinning (static rigs) into vertex positions
function mmul(a,b){const o=new Array(16).fill(0);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o;}
for (const n of root.listNodes()) { const sk=n.getSkin(); const m=n.getMesh(); if(!sk||!m) continue;
  const joints=sk.listJoints(); const ibm=sk.getInverseBindMatrices(); const JM=joints.map((j,i)=>{const e=[];ibm.getElement(i,e);return mmul(j.getWorldMatrix(),e);});
  const mc=m.clone(); n.setMesh(mc);
  for (const p of mc.listPrimitives()) { const pos=p.getAttribute('POSITION'), nor=p.getAttribute('NORMAL'), J=p.getAttribute('JOINTS_0'), W=p.getAttribute('WEIGHTS_0'); if(!J) continue;
    const P=pos.clone(); const N=nor?nor.clone():null; const v=[],nv=[],jj=[],ww=[];
    for(let i=0;i<pos.getCount();i++){pos.getElement(i,v);J.getElement(i,jj);W.getElement(i,ww); if(N)nor.getElement(i,nv); const o=[0,0,0],on=[0,0,0];
      for(let k=0;k<4;k++){ if(!ww[k])continue; const M=JM[jj[k]]; for(let r=0;r<3;r++){o[r]+=ww[k]*(M[r]*v[0]+M[4+r]*v[1]+M[8+r]*v[2]+M[12+r]); if(N) on[r]+=ww[k]*(M[r]*nv[0]+M[4+r]*nv[1]+M[8+r]*nv[2]);}}
      P.setElement(i,o); if(N){const l=Math.hypot(...on)||1; N.setElement(i,on.map(x=>x/l));} }
    p.setAttribute('POSITION',P); if(N)p.setAttribute('NORMAL',N); p.setAttribute('JOINTS_0',null); p.setAttribute('WEIGHTS_0',null); }
  n.setSkin(null); for (const par of n.listParents()) if (par.propertyType==='Node') par.removeChild(n);
  n.setMatrix([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]); scene.addChild(n);
}
// unshare meshes
const seen = new Set();
for (const n of root.listNodes()) { const m = n.getMesh(); if (!m) continue; if (seen.has(m)) n.setMesh(m.clone()); seen.add(n.getMesh()); }
await doc.transform(flatten());
for (const n of root.listNodes()) { if (n.getMesh()) clearNodeTransform(n); }
for (const n of root.listNodes()) { const m=n.getMesh(); if(!m) continue;
  if (rmNode.test(n.getName())) { n.dispose(); continue; }
  for (const p of m.listPrimitives()) { const mat=p.getMaterial(); if (mat && rmMat.test(mat.getName())) p.dispose(); } }
// paint material marking / overrides
for (const mat of root.listMaterials()) {
  const nm = mat.getName();
  if (cfg.paintMat && new RegExp(cfg.paintMat).test(nm)) { mat.setName('PAINT_'+nm); if (cfg.paintDropTex) { mat.setBaseColorTexture(null); mat.setMetallicRoughnessTexture(null);} mat.setBaseColorFactor([1,1,1,1]); mat.setMetallicFactor(cfg.paintMetal ?? 0.6); mat.setRoughnessFactor(cfg.paintRough ?? 0.3); }
}
// collect mesh nodes
let nodes = root.listNodes().filter(n => n.getMesh());
// global orientation: yaw and scale so forward=+Z, then ground at y=0, centered
const yaw = (cfg.yaw || 0) * Math.PI / 180, c = Math.cos(yaw), s = Math.sin(yaw);
function bboxOf(prims, M) { const mn=[1e9,1e9,1e9], mx=[-1e9,-1e9,-1e9];
  for (const p of prims) { const a=p.getAttribute('POSITION'); const v=[0,0,0]; for (let i=0;i<a.getCount();i++){a.getElement(i,v); for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],v[k]);mx[k]=Math.max(mx[k],v[k]);}} } return {mn,mx}; }
let rot = [c,0,-s,0, 0,1,0,0, s,0,c,0, 0,0,0,1];
for (const n of nodes) transformMesh(n.getMesh(), rot);
let allP = nodes.flatMap(n => n.getMesh().listPrimitives());
let bb = bboxOf(allP); const len = bb.mx[2]-bb.mn[2]; const sc = (cfg.length || len) / len;
const T = [sc,0,0,0, 0,sc,0,0, 0,0,sc,0, -sc*(bb.mn[0]+bb.mx[0])/2, -sc*bb.mn[1], -sc*(bb.mn[2]+bb.mx[2])/2, 1];
for (const n of nodes) transformMesh(n.getMesh(), T);
bb = bboxOf(allP); const W = bb.mx[0]-bb.mn[0], H=bb.mx[1], L=bb.mx[2]-bb.mn[2];
console.log('size W,H,L', W.toFixed(2), H.toFixed(2), L.toFixed(2));
if (process.env.DUMP) for (const n of nodes) for (const p of n.getMesh().listPrimitives()) { const b=bboxOf([p]); if (b.mn[1]<(+process.env.DUMPY||0.5)) console.log(n.getName().padEnd(45), (p.getMaterial()?.getName()||'').padEnd(30), b.mn.map(x=>x.toFixed(2)).join(','), '|', b.mx.map(x=>x.toFixed(2)).join(','), p.getAttribute('POSITION').getCount()); }
// split wheel-material primitives into 4 corners by triangle centroid
const wheelMat = new RegExp(cfg.wheelMat);
const groups = {FL:[],FR:[],RL:[],RR:[]};
function subPrim(p, tris) { // tris: array of [i0,i1,i2]
  const remap = new Map(); const order=[]; const idx=[];
  for (const t of tris) for (const v of t) { if(!remap.has(v)){remap.set(v,order.length);order.push(v);} idx.push(remap.get(v)); }
  const np = doc.createPrimitive().setMaterial(p.getMaterial()).setMode(p.getMode());
  for (const sem of p.listSemantics()) { const a=p.getAttribute(sem); const n=a.getElementSize(); const Arr=a.getArray().constructor; const out=new Arr(order.length*n); const el=[];
    order.forEach((v,i)=>{a.getElement(v,el); for(let k=0;k<n;k++) out[i*n+k]=el[k];});
    np.setAttribute(sem, doc.createAccessor().setType(a.getType()).setArray(out).setNormalized(a.getNormalized())); }
  np.setIndices(doc.createAccessor().setType('SCALAR').setArray(order.length>65535?new Uint32Array(idx):new Uint16Array(idx)));
  return np; }
for (const n of nodes) for (const p of [...n.getMesh().listPrimitives()]) {
  const mat=p.getMaterial(); const key=n.getName()+'|'+(mat?.getName()||'');
  if (!wheelMat.test(key)) continue;
  const pos=p.getAttribute('POSITION'); const ind=p.getIndices(); const cnt=ind?ind.getCount():pos.getCount();
  const buckets={FL:[],FR:[],RL:[],RR:[]}; const v=[0,0,0];
  for (let t=0;t<cnt;t+=3){ const tri=[0,1,2].map(j=>ind?ind.getScalar(t+j):t+j); let cx=0,cz=0; for(const i of tri){pos.getElement(i,v);cx+=v[0];cz+=v[2];}
    buckets[(cz>0?'F':'R')+(cx>0?'L':'R')].push(tri); }
  for (const [k,tris] of Object.entries(buckets)) if (tris.length) groups[k].push(subPrim(p,tris));
  n.getMesh().removePrimitive(p);
}
const wheelInfo = {};
const sceneRootNode = doc.createNode('car'); scene.addChild(sceneRootNode);
for (const [k, g] of Object.entries(groups)) {
  if (!g.length) { console.log('no wheel parts for', k); continue; }
  const bb = bboxOf(g); const ctr=[0,1,2].map(i=>(bb.mn[i]+bb.mx[i])/2); const r=Math.max(bb.mx[1]-bb.mn[1], bb.mx[2]-bb.mn[2])/2;
  ctr[1]=r; // wheel centre height = radius (wheel sits on ground)
  wheelInfo[k]={x:+ctr[0].toFixed(3),y:+ctr[1].toFixed(3),z:+ctr[2].toFixed(3),r:+r.toFixed(3)};
  const wn = doc.createNode('wheel_'+k).setTranslation(ctr); const mesh = doc.createMesh('wheelmesh_'+k);
  for (const p of g) mesh.addPrimitive(p);
  transformMesh(mesh, [1,0,0,0, 0,1,0,0, 0,0,1,0, -ctr[0],-ctr[1],-ctr[2],1]);
  wn.setMesh(mesh); sceneRootNode.addChild(wn);
  console.log(k, g.length, 'parts', JSON.stringify(wheelInfo[k]));
}
const body = doc.createNode('body'); sceneRootNode.addChild(body);
for (const n of nodes) { scene.removeChild(n); if (n.getMesh().listPrimitives().length) body.addChild(n); else n.dispose(); }
sceneRootNode.setExtras({ wheels: wheelInfo, size:{W,H,L} });
await doc.transform(prune(), dedup(), weld());
if (cfg.simplifyMat) { const re=new RegExp(cfg.simplifyMat); for (const m of root.listMeshes()) for (const p of m.listPrimitives()) if (re.test(p.getMaterial()?.getName()||'')) simplifyPrimitive(p, { simplifier: MeshoptSimplifier, ratio: cfg.simplifyRatio ?? 0.3, error: 0.01 }); }
if (cfg.simplify) await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: cfg.simplify, error: cfg.simplifyError ?? 0.0005 }));
await doc.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [1024,1024] }), meshopt({ encoder: MeshoptEncoder, level: 'medium' }));
await io.write(out, doc);
console.log('tris', root.listMeshes().reduce((a,m)=>a+m.listPrimitives().reduce((b,p)=>b+(p.getIndices()?.getCount()||0)/3,0),0), 'bytes', fs.statSync(out).size);
