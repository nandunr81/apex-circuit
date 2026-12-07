// Terrain: a height grid (real DEM for the Nordschleife, procedural hills
// elsewhere), a forest mask shared with the tree placement, and a chunked
// mesh with finer detail near the track.
import * as THREE from 'three';
import { mulberry } from './track.js';

const tex = new THREE.TextureLoader();
function loadTex(url, srgb = true, repeat = 1) {
  const t = tex.load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.repeat.set(repeat, repeat);
  return t;
}

// 2D value noise (deterministic)
function makeNoise(seed) {
  const r = mulberry(seed), P = new Float32Array(512 * 512);
  for (let i = 0; i < P.length; i++) P[i] = r();
  const at = (x, y) => P[((y & 511) << 9) | (x & 511)];
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}
export const noise2 = makeNoise(11);
export function fbm(x, y, oct = 4) { let s = 0, a = 0.5, f = 1; for (let i = 0; i < oct; i++) { s += a * noise2(x * f, y * f); f *= 2.03; a *= 0.5; } return s; }

export class Terrain {
  // grid: { minX, minZ, res, width, height, data: Float32Array }
  constructor(grid, track, opts = {}) {
    Object.assign(this, grid);
    this.track = track; this.opts = opts;
    this.computeTrackDistance();
    this.computeForestMask();
  }

  static async loadDEM(name) {
    const meta = await (await fetch(`assets/terrain/${name}.json`)).json();
    const buf = await (await fetch(`assets/terrain/${name}.bin`)).arrayBuffer();
    const raw = new Uint16Array(buf), data = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) data[i] = raw[i] * meta.scale;
    return { minX: meta.minX, minZ: meta.minZ, res: meta.res, width: meta.width, height: meta.height, data };
  }

  // Procedural hills for invented tracks: flat near the circuit, rolling further out.
  static procedural(track, margin = 1500, res = 10) {
    const box = new THREE.Box3().setFromPoints(track.pts);
    const minX = box.min.x - margin, minZ = box.min.z - margin;
    const width = Math.ceil((box.max.x - box.min.x + 2 * margin) / res) + 1;
    const height = Math.ceil((box.max.z - box.min.z + 2 * margin) / res) + 1;
    const grid = { minX, minZ, res, width, height, data: new Float32Array(width * height), procedural: true };
    return grid;
  }

  idx(i, j) { return j * this.width + i; }
  heightAt(x, z) {
    const fx = (x - this.minX) / this.res, fz = (z - this.minZ) / this.res;
    const i = Math.max(0, Math.min(this.width - 2, Math.floor(fx))), j = Math.max(0, Math.min(this.height - 2, Math.floor(fz)));
    const u = Math.min(1, Math.max(0, fx - i)), v = Math.min(1, Math.max(0, fz - j)), d = this.data, w = this.width;
    return d[j * w + i] * (1 - u) * (1 - v) + d[j * w + i + 1] * u * (1 - v) + d[(j + 1) * w + i] * (1 - u) * v + d[(j + 1) * w + i + 1] * u * v;
  }
  distAt(x, z) {
    const i = Math.round((x - this.minX) / this.res), j = Math.round((z - this.minZ) / this.res);
    if (i < 0 || j < 0 || i >= this.width || j >= this.height) return 1e9;
    return this.dist[j * this.width + i];
  }
  forestAt(x, z) {
    const i = Math.round((x - this.minX) / this.res), j = Math.round((z - this.minZ) / this.res);
    if (i < 0 || j < 0 || i >= this.width || j >= this.height) return 0;
    return this.forest[j * this.width + i] / 255;
  }

  // Chamfer distance transform from the rasterised centreline (metres), plus
  // nearest road height for flattening procedural terrain.
  computeTrackDistance() {
    const W = this.width, H = this.height, n = W * H;
    const dist = new Float32Array(n).fill(1e9), near = new Int32Array(n).fill(-1);
    const t = this.track;
    for (let k = 0; k < t.n; k++) {
      const p = t.pts[k];
      const i = Math.round((p.x - this.minX) / this.res), j = Math.round((p.z - this.minZ) / this.res);
      if (i < 0 || j < 0 || i >= W || j >= H) continue;
      const q = j * W + i, dx = p.x - (this.minX + i * this.res), dz = p.z - (this.minZ + j * this.res);
      const d = Math.hypot(dx, dz); if (d < dist[q]) { dist[q] = d; near[q] = k; }
    }
    const r = this.res, rd = r * Math.SQRT2;
    const relax = (q, q2, c) => { if (dist[q2] + c < dist[q]) { dist[q] = dist[q2] + c; near[q] = near[q2]; } };
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const q = j * W + i;
      if (i > 0) relax(q, q - 1, r); if (j > 0) { relax(q, q - W, r); if (i > 0) relax(q, q - W - 1, rd); if (i < W - 1) relax(q, q - W + 1, rd); }
    }
    for (let j = H - 1; j >= 0; j--) for (let i = W - 1; i >= 0; i--) {
      const q = j * W + i;
      if (i < W - 1) relax(q, q + 1, r); if (j < H - 1) { relax(q, q + W, r); if (i < W - 1) relax(q, q + W + 1, rd); if (i > 0) relax(q, q + W - 1, rd); }
    }
    this.dist = dist; this.near = near;
    if (this.procedural) {
      // flat near the track, hills outward
      const d = this.data;
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const q = j * W + i, x = this.minX + i * r, z = this.minZ + j * r;
        const ry = near[q] >= 0 ? t.pts[near[q]].y : 0;
        const hills = fbm(x / 420, z / 420, 5) * 70 - 22 + fbm(x / 90, z / 90, 3) * 6;
        let s = Math.min(1, Math.max(0, (dist[q] - 40) / 260)); s = s * s * (3 - 2 * s);
        d[q] = (ry - 0.6) * (1 - s) + Math.max(ry - 0.6 + (hills > 0 ? hills : hills * 0.3), -15) * s;
        if (dist[q] < 14) d[q] = ry - 0.6;
      }
    }
  }

  computeForestMask() {
    const W = this.width, H = this.height, f = new Uint8Array(W * H), o = this.opts;
    const clear = o.clearing ?? 0.36, edge = o.forestEdge ?? 16;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const q = j * W + i, x = this.minX + i * this.res, z = this.minZ + j * this.res;
      const d = this.dist[q];
      const fields = fbm(x / 700, z / 700, 4) + (o.openNear && Math.hypot(x - o.openNear[0], z - o.openNear[1]) < o.openNear[2] ? 1 : 0);
      const e = edge + fbm(x / 60, z / 60, 2) * 14;
      let v = d > e && fields < 1 - clear ? 1 : 0;
      // soft edge
      if (v && fields > 1 - clear - 0.04) v = 0.5;
      f[q] = v * 255;
    }
    this.forest = f;
  }

  // Build mesh chunks. Fine (step 1) near the track, coarse elsewhere.
  build(scene) {
    const group = new THREE.Group(); group.name = 'terrain';
    const C = 64, W = this.width, H = this.height;
    // forest mask texture for the shader
    const maskTex = new THREE.DataTexture(this.forest, W, H, THREE.RedFormat, THREE.UnsignedByteType);
    maskTex.magFilter = THREE.LinearFilter; maskTex.minFilter = THREE.LinearFilter; maskTex.needsUpdate = true;
    const distBytes = new Uint8Array(W * H); for (let q = 0; q < W * H; q++) distBytes[q] = Math.min(255, this.dist[q]);
    const distTex = new THREE.DataTexture(distBytes, W, H, THREE.RedFormat, THREE.UnsignedByteType);
    distTex.magFilter = THREE.LinearFilter; distTex.minFilter = THREE.LinearFilter; distTex.needsUpdate = true;
    const mat = this.material(maskTex, distTex);
    for (let cj = 0; cj < H - 1; cj += C) for (let ci = 0; ci < W - 1; ci += C) {
      const i1 = Math.min(W - 1, ci + C), j1 = Math.min(H - 1, cj + C);
      let minD = Infinity;
      for (let j = cj; j <= j1; j += 4) for (let i = ci; i <= i1; i += 4) minD = Math.min(minD, this.dist[j * W + i]);
      const step = minD < 250 ? 1 : minD < 900 ? 2 : 4;
      group.add(this.chunk(ci, cj, i1, j1, step, mat));
    }
    scene.add(group); this.group = group;
    return group;
  }

  chunk(i0, j0, i1, j1, step, mat) {
    const pos = [], idx = [], W = this.width, r = this.res, d = this.data;
    const cols = Math.floor((i1 - i0) / step) + 1, rows = Math.floor((j1 - j0) / step) + 1;
    const ii = c => Math.min(i1, i0 + c * step), jj = c => Math.min(j1, j0 + c * step);
    for (let b = 0; b < rows; b++) for (let a = 0; a < cols; a++) {
      const i = ii(a), j = jj(b); pos.push(this.minX + i * r, d[j * W + i], this.minZ + j * r);
    }
    for (let b = 0; b < rows - 1; b++) for (let a = 0; a < cols - 1; a++) {
      const v = b * cols + a; idx.push(v, v + cols, v + 1, v + 1, v + cols, v + cols + 1);
    }
    // skirts hide cracks between chunks of different detail
    const skirt = (list) => {
      const base = pos.length / 3;
      list.forEach(v => { pos.push(pos[v * 3], pos[v * 3 + 1] - 25, pos[v * 3 + 2]); });
      for (let k = 0; k < list.length - 1; k++) { const a = list[k], b = list[k + 1], c = base + k, e = base + k + 1; idx.push(a, c, b, b, c, e, a, b, c, b, e, c); }
    };
    skirt([...Array(cols).keys()]);
    skirt([...Array(cols).keys()].map(a => (rows - 1) * cols + a));
    skirt([...Array(rows).keys()].map(b => b * cols));
    skirt([...Array(rows).keys()].map(b => b * cols + cols - 1));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const uv = new Float32Array(pos.length / 3 * 2);
    for (let k = 0; k < pos.length / 3; k++) { uv[k * 2] = pos[k * 3] / 9; uv[k * 2 + 1] = pos[k * 3 + 2] / 9; }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat); m.receiveShadow = true; m.matrixAutoUpdate = false;
    return m;
  }

  material(maskTex, distTex) {
    const grass = loadTex('assets/textures/grass_color.jpg'), meadow = loadTex('assets/textures/meadow_color.jpg');
    const floor = loadTex('assets/textures/forest_floor_color.jpg'), rock = loadTex('assets/textures/rock_color.jpg');
    const nrm = loadTex('assets/textures/grass_normal.jpg', false);
    const mat = new THREE.MeshStandardMaterial({ map: grass, normalMap: nrm, roughness: 1, metalness: 0 });
    mat.normalScale.set(0.6, 0.6);
    const uniforms = {
      tMeadow: { value: meadow }, tFloor: { value: floor }, tRock: { value: rock }, tMask: { value: maskTex }, tDist: { value: distTex },
      gridMin: { value: new THREE.Vector2(this.minX, this.minZ) }, gridSize: { value: new THREE.Vector2(this.width * this.res, this.height * this.res) },
    };
    mat.onBeforeCompile = sh => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos; varying vec3 vWNrm;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vWPos; varying vec3 vWNrm;
uniform sampler2D tMeadow, tFloor, tRock, tMask, tDist; uniform vec2 gridMin, gridSize;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y); }
// sample a texture at two scales and blend to hide tiling
vec3 detile(sampler2D t, vec2 uv){ return mix(texture2D(t, uv).rgb, texture2D(t, uv * 0.27 + 0.31).rgb, 0.4); }
`)
        .replace('#include <map_fragment>', `
vec2 wuv = vWPos.xz / 9.0;
vec2 guv = (vWPos.xz - gridMin) / gridSize;
float forest = texture2D(tMask, guv).r;
float tdist = texture2D(tDist, guv).r * 255.0;
float n = vnoise(vWPos.xz / 23.0) * 0.6 + vnoise(vWPos.xz / 97.0) * 0.4;
vec3 cGrass = detile(map, wuv);
vec3 cMeadow = detile(tMeadow, wuv * 0.8);
vec3 cFloor = detile(tFloor, wuv * 1.2) * vec3(0.75, 0.78, 0.7);
vec3 cRock = texture2D(tRock, wuv * 0.6).rgb;
vec3 col = mix(cGrass, cMeadow, smoothstep(0.35, 0.75, n));
col = mix(col, cMeadow * vec3(1.05, 1.0, 0.9), smoothstep(30.0, 8.0, tdist));     // mown verges near the track
col = mix(col, cFloor, smoothstep(0.3, 0.8, forest));
float slope = 1.0 - clamp(vWNrm.y, 0.0, 1.0);
col = mix(col, cRock, smoothstep(0.35, 0.6, slope) * 0.8);
// distant forest reads as dark canopy
float camD = length(vWPos - cameraPosition);
col = mix(col, vec3(0.06, 0.1, 0.05) * (0.8 + n * 0.4), forest * smoothstep(380.0, 900.0, camD));
diffuseColor.rgb *= col * vec3(0.82, 1.0, 0.68);
`);
    };
    return mat;
  }
}
