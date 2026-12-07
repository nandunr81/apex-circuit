// Forest: real 3D trees are generated once with ez-tree, photographed from two
// sides into a texture atlas, then planted by the thousand as cross-shaped
// billboards (cheap enough for a 20 km circuit lined with Eifel forest).
import * as THREE from 'three';
import { Tree } from '../lib/ez-tree/ez-tree.es.js';
import { mulberry } from './track.js';

const VARIANTS = [
  { preset: 'Pine Large', seed: 1234, height: [24, 32], weight: 3 },
  { preset: 'Pine Large', seed: 98765, height: [20, 28], weight: 3 },
  { preset: 'Pine Medium', seed: 4242, height: [12, 18], weight: 2 },
  { preset: 'Oak Large', seed: 777, height: [16, 22], weight: 1.2 },
  { preset: 'Ash Large', seed: 3131, height: [18, 25], weight: 1.5 },
];
const CELL_W = 256, CELL_H = 512, VIEWS = 2;

function makeAtlas(renderer, sunDir) {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xdfeaff, 0x6a7a4a, 3.2));
  const sun = new THREE.DirectionalLight(0xfff0dd, 2.6); sun.position.copy(sunDir).multiplyScalar(100); scene.add(sun);
  const fill = new THREE.DirectionalLight(0xffffff, 1.6); scene.add(fill);
  const atlasW = CELL_W * VIEWS * VARIANTS.length, atlasH = CELL_H;
  const rt = new THREE.WebGLRenderTarget(atlasW, atlasH, { samples: 4, colorSpace: THREE.SRGBColorSpace });
  const info = [];
  const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  const prevTone = renderer.toneMapping;
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear();
  renderer.toneMapping = THREE.NoToneMapping;
  VARIANTS.forEach((v, k) => {
    const tree = new Tree();
    tree.loadPreset(v.preset);
    tree.options.seed = v.seed;
    tree.generate();
    tree.traverse(o => { if (o.material) { o.material.side = THREE.DoubleSide; } });
    scene.add(tree);
    const box = new THREE.Box3().setFromObject(tree), size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    const half = Math.max(size.x, size.z) / 2 * 1.02, hgt = size.y * 1.02;
    const w = Math.max(half * 2, hgt / 2); // keep 1:2 cell aspect
    for (let view = 0; view < VIEWS; view++) {
      const cam = new THREE.OrthographicCamera(-w / 2, w / 2, w, -w * 0, 0.1, 1000);
      cam.top = w * 2 * 0.5 + 0; // set below
      const camH = w * 2;      // cell is twice as tall as wide
      cam.left = -w / 2; cam.right = w / 2; cam.top = camH; cam.bottom = 0; cam.updateProjectionMatrix();
      const ang = view * Math.PI / 2;
      cam.position.set(ctr.x + Math.sin(ang) * 200, box.min.y, ctr.z + Math.cos(ang) * 200);
      cam.lookAt(ctr.x, box.min.y, ctr.z);
      fill.position.copy(cam.position).add(new THREE.Vector3(0, 80, 0));
      const x0 = (k * VIEWS + view) * CELL_W;
      renderer.setViewport(x0, 0, CELL_W, CELL_H); renderer.setScissor(x0, 0, CELL_W, CELL_H); renderer.setScissorTest(true);
      renderer.render(scene, cam);
    }
    info.push({ width: w, height: w * 2, treeHeight: size.y, base: box.min.y });
    scene.remove(tree);
    tree.traverse(o => { o.geometry?.dispose(); });
  });
  renderer.setScissorTest(false); renderer.setRenderTarget(prevTarget); renderer.setClearColor(prevClear, prevAlpha);
  renderer.toneMapping = prevTone;
  const s = renderer.getSize(new THREE.Vector2()); renderer.setViewport(0, 0, s.x, s.y);
  rt.texture.generateMipmaps = true; rt.texture.minFilter = THREE.LinearMipmapLinearFilter;
  return { texture: rt.texture, info, atlasW, atlasH, rt };
}

// Two crossed quads sharing the atlas cells of one variant.
function crossGeometry(k, aspect) {
  const g = new THREE.BufferGeometry(), pos = [], uv = [], nrm = [], idx = [];
  for (let view = 0; view < VIEWS; view++) {
    const ang = view * Math.PI / 2, cx = Math.cos(ang), cz = -Math.sin(ang);
    const u0 = (k * VIEWS + view) / (VARIANTS.length * VIEWS), u1 = (k * VIEWS + view + 1) / (VARIANTS.length * VIEWS);
    const b = pos.length / 3, w = aspect / 2;
    pos.push(-w * cx, 0, -w * cz, w * cx, 0, w * cz, w * cx, 1, w * cz, -w * cx, 1, -w * cz);
    uv.push(u0, 0, u1, 0, u1, 1, u0, 1);
    for (let i = 0; i < 4; i++) nrm.push(0, 1, 0);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

export function buildForest(scene, renderer, terrain, sunDir, opts = {}) {
  const atlas = makeAtlas(renderer, sunDir);
  const mat = new THREE.MeshLambertMaterial({ map: atlas.texture, emissive: 0xffffff, emissiveMap: atlas.texture, emissiveIntensity: 0.22, alphaTest: 0.45, side: THREE.DoubleSide });
  mat.onBeforeCompile = sh => {
    // trees further away get slightly darker and bluer, like a real forest edge
    sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>');
  };
  const depthMat = new THREE.MeshDepthMaterial({ map: atlas.texture, alphaTest: 0.45, depthPacking: THREE.RGBADepthPacking });
  const geos = VARIANTS.map((v, k) => crossGeometry(k, atlas.info[k].width / atlas.info[k].height));
  const rng = mulberry(opts.seed ?? 5);
  const totalW = VARIANTS.reduce((a, v) => a + v.weight, 0);
  const pick = () => { let r = rng() * totalW; for (let k = 0; k < VARIANTS.length; k++) { r -= VARIANTS[k].weight; if (r <= 0) return k; } return 0; };
  const maxDist = opts.maxDist ?? 420, CH = 800;
  const chunks = new Map();
  const T = terrain, W = T.width, H = T.height;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const q = j * W + i, f = T.forest[q] / 255;
    if (!f) continue;
    const d = T.dist[q]; if (d > maxDist) continue;
    const density = (d < 70 ? 1.6 : d < 160 ? 0.9 : 0.45) * f * (opts.density ?? 1);
    let n = Math.floor(density) + (rng() < density % 1 ? 1 : 0);
    for (let t = 0; t < n; t++) {
      const x = T.minX + (i + rng() - 0.5) * T.res, z = T.minZ + (j + rng() - 0.5) * T.res;
      if (T.distAt(x, z) < (opts.minDist ?? 14)) continue;
      const k = pick(), v = VARIANTS[k];
      const h = v.height[0] + rng() * (v.height[1] - v.height[0]);
      const key = Math.floor(x / CH) + ',' + Math.floor(z / CH);
      if (!chunks.has(key)) chunks.set(key, VARIANTS.map(() => []));
      chunks.get(key)[k].push([x, T.heightAt(x, z) - 0.3, z, h, rng() * Math.PI * 2]);
    }
  }
  const group = new THREE.Group(); group.name = 'forest';
  const m = new THREE.Matrix4(), qn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3(), p = new THREE.Vector3();
  let count = 0;
  for (const lists of chunks.values()) lists.forEach((list, k) => {
    if (!list.length) return;
    const info = atlas.info[k];
    const im = new THREE.InstancedMesh(geos[k], mat, list.length);
    list.forEach(([x, y, z, h, rot], i) => {
      const s = h / info.treeHeight * info.height; // quad height that gives this tree height
      qn.setFromAxisAngle(up, rot); sc.set(s, s, s); p.set(x, y, z);
      im.setMatrixAt(i, m.compose(p, qn, sc));
    });
    im.castShadow = true; im.receiveShadow = false; im.customDepthMaterial = depthMat;
    im.computeBoundingSphere(); im.frustumCulled = true;
    group.add(im); count += list.length;
  });
  scene.add(group);
  console.log('forest trees', count);
  return { group, count, atlas };
}
