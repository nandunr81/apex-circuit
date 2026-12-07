// Track building: turns a closed centreline (metres, x/z) into road, kerbs,
// barriers, scenery and a fast "where am I on the track" query.
import * as THREE from 'three';

export const ROAD_HALF = 5.5;      // half road width (m)
export const RUNOFF = 7;           // grass/gravel strip between road edge and barrier
export const WALL = ROAD_HALF + RUNOFF;

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

// Resample a closed polyline to (roughly) uniform spacing using Catmull-Rom.
function resample(raw, spacing) {
  const n = raw.length, dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = raw[(i - 1 + n) % n], p1 = raw[i], p2 = raw[(i + 1) % n], p3 = raw[(i + 2) % n];
    for (let s = 0; s < 8; s++) {
      const t = s / 8;
      dense.push([catmull(p0[0], p1[0], p2[0], p3[0], t), catmull(p0[1], p1[1], p2[1], p3[1], t), catmull(p0[2], p1[2], p2[2], p3[2], t)]);
    }
  }
  const out = [dense[0]]; let acc = 0;
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    let d = Math.hypot(b[0] - a[0], b[2] - a[2]);
    acc += d;
    if (acc >= spacing) { out.push(b); acc = 0; }
  }
  if (Math.hypot(out[0][0] - out.at(-1)[0], out[0][2] - out.at(-1)[2]) < spacing * 0.5) out.pop();
  return out;
}

export class Track {
  // def: { name, points:[[x,z]...] or [[x,z,y]...], startFrac, reverse }
  constructor(def) {
    this.def = def;
    let raw = def.points.map(p => [p[0], p[2] ?? 0, p[1]]); // -> [x, y, z]
    if (def.reverse) raw.reverse();
    const pts = resample(raw, 1.0);
    // rotate so index 0 is the start/finish line
    const k = Math.floor((def.startFrac ?? 0) * pts.length);
    this.pts = pts.slice(k).concat(pts.slice(0, k)).map(p => new THREE.Vector3(p[0], p[1], p[2]));
    const n = this.n = this.pts.length;
    this.tan = []; this.nor = []; this.dist = []; this.curv = [];
    let d = 0;
    for (let i = 0; i < n; i++) {
      const a = this.pts[(i - 1 + n) % n], b = this.pts[(i + 1) % n];
      const t = new THREE.Vector3(b.x - a.x, 0, b.z - a.z).normalize();
      this.tan.push(t);
      this.nor.push(new THREE.Vector3(t.z, 0, -t.x)); // left-hand side normal (car forward +Z, left +X)
      this.dist.push(d);
      d += this.pts[i].distanceTo(this.pts[(i + 1) % n]);
    }
    this.length = d;
    for (let i = 0; i < n; i++) { // signed curvature from tangent change over +-6 m
      const t0 = this.tan[(i - 6 + n) % n], t1 = this.tan[(i + 6) % n];
      this.curv.push((t0.x * t1.z - t0.z * t1.x) / 12);
    }
    this.wallL = null; this.wallR = null;
    // spatial grid for global nearest lookup (used on reset / spawn)
    this.cell = 20; this.grid = new Map();
    this.pts.forEach((p, i) => {
      const key = Math.floor(p.x / this.cell) + ',' + Math.floor(p.z / this.cell);
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key).push(i);
    });
    this.computeWalls();
  }

  // Per-sample barrier distance on each side, pulled in where another part of
  // the track runs close by so barriers never cut across a neighbouring section.
  computeWalls() {
    const n = this.n, L = new Float32Array(n).fill(WALL), R = new Float32Array(n).fill(WALL);
    const reach = 2 * WALL + 4;
    for (let i = 0; i < n; i++) {
      const p = this.pts[i], nn = this.nor[i];
      const cx = Math.floor(p.x / this.cell), cz = Math.floor(p.z / this.cell), r = Math.ceil(reach / this.cell);
      for (let a = cx - r; a <= cx + r; a++) for (let b = cz - r; b <= cz + r; b++) {
        const l = this.grid.get(a + ',' + b); if (!l) continue;
        for (const k of l) {
          let di = Math.abs(k - i); di = Math.min(di, n - di);
          if (di < 45) continue;
          const q = this.pts[k], dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
          if (d > reach) continue;
          const lat = dx * nn.x + dz * nn.z;
          const half = Math.max(ROAD_HALF + 1.6, d / 2 - 0.3);
          if (lat > 0) L[i] = Math.min(L[i], half); else R[i] = Math.min(R[i], half);
        }
      }
    }
    // smooth (min-filter then average) so barriers flow
    const smooth = a => { const o = new Float32Array(n); for (let i = 0; i < n; i++) { let m = Infinity; for (let k = -12; k <= 12; k++) m = Math.min(m, a[(i + k + n) % n]); o[i] = m; }
      const o2 = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = -6; k <= 6; k++) s += o[(i + k + n) % n]; o2[i] = s / 13; } return o2; };
    this.wallL = smooth(L); this.wallR = smooth(R);
  }
  wallAt(i, side) { return side > 0 ? this.wallL[i] : this.wallR[i]; }

  // Global nearest centreline sample.
  nearestGlobal(x, z) {
    let best = 0, bd = Infinity;
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let r = 1; r < 50 && bd === Infinity; r++) {
      for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
        const l = this.grid.get(i + ',' + j); if (!l) continue;
        for (const k of l) { const p = this.pts[k]; const dd = (p.x - x) ** 2 + (p.z - z) ** 2; if (dd < bd) { bd = dd; best = k; } }
      }
    }
    return best;
  }

  // Local search from a hint index. Returns { i, lateral, along, y }.
  query(x, z, hint, out = {}) {
    const n = this.n; let best = hint, bd = Infinity;
    for (let o = -25; o <= 25; o++) {
      const k = (hint + o + n) % n, p = this.pts[k];
      const dd = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (dd < bd) { bd = dd; best = k; }
    }
    if (bd > 60 * 60) best = this.nearestGlobal(x, z);
    const p = this.pts[best], t = this.tan[best], nn = this.nor[best];
    const dx = x - p.x, dz = z - p.z;
    const along = dx * t.x + dz * t.z;
    out.i = best; out.lateral = dx * nn.x + dz * nn.z; out.along = along;
    // interpolate height
    const q = this.pts[(best + (along >= 0 ? 1 : n - 1)) % n];
    const f = Math.min(1, Math.abs(along) / Math.max(0.01, p.distanceTo(q)));
    out.y = p.y + (q.y - p.y) * f;
    out.s = (this.dist[best] + along + this.length) % this.length; // distance from start line
    return out;
  }

  build(scene, opts = {}) {
    const group = new THREE.Group(); group.name = 'track';
    const n = this.n;
    const tex = makeAsphaltTexture();
    // ---- road ribbon (with painted edge lines in the texture) ----
    group.add(this.ribbon(-ROAD_HALF, ROAD_HALF, 0.02, new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, metalness: 0 }), true));
    // ---- runoff (lighter tarmac/gravel near the road, then grass under everything) ----
    const runoffMat = new THREE.MeshStandardMaterial({ map: makeNoiseTexture('#7d8a52', '#6b7845', 256), roughness: 1 });
    group.add(this.ribbon(ROAD_HALF, k => this.wallL[k], 0.01, runoffMat));
    group.add(this.ribbon(k => -this.wallR[k], -ROAD_HALF, 0.01, runoffMat));
    // ---- kerbs on corners ----
    group.add(this.kerbs());
    // ---- barriers ----
    group.add(this.barriers());
    // ---- start/finish ----
    group.add(this.startLine());
    // ---- ground ----
    const box = new THREE.Box3().setFromPoints(this.pts);
    const size = box.getSize(new THREE.Vector3()), ctr = box.getCenter(new THREE.Vector3());
    const gtex = makeNoiseTexture('#5f7d3a', '#4e6a2f', 512); gtex.repeat.set(size.x / 20 + 20, size.z / 20 + 20);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size.x + 400, size.z + 400), new THREE.MeshStandardMaterial({ map: gtex, roughness: 1 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(ctr.x, box.min.y - 0.05, ctr.z); ground.receiveShadow = true;
    group.add(ground);
    // ---- scenery ----
    group.add(this.trees(box));
    group.add(this.grandstand());
    group.traverse(o => { if (o.isMesh && o !== ground) { o.receiveShadow = true; } });
    scene.add(group);
    this.group = group;
    return group;
  }

  // Ribbon between lateral offsets a..b (left positive). uv.x across, uv.y along (metres/10).
  ribbon(a, b, lift, mat, uvAcross01 = false) {
    const n = this.n, pos = [], uv = [], idx = [];
    const fa = typeof a === 'function' ? a : () => a, fb = typeof b === 'function' ? b : () => b;
    for (let i = 0; i <= n; i++) {
      const k = i % n, p = this.pts[k], nn = this.nor[k];
      for (const [j, off] of [[0, fa(k)], [1, fb(k)]]) {
        pos.push(p.x + nn.x * off, p.y + lift, p.z + nn.z * off);
        uv.push(uvAcross01 ? j : off / 4, (i === n ? this.length : this.dist[k]) / 10);
      }
      if (i < n) { const v = i * 2; idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat); m.receiveShadow = true; return m;
  }

  kerbs() {
    const n = this.n, pos = [], col = [], idx = [];
    const red = new THREE.Color('#c8202a'), white = new THREE.Color('#f2f2f2');
    const kerbAt = new Array(n).fill(0);
    for (let i = 0; i < n; i++) if (Math.abs(this.curv[i]) > 0.012) kerbAt[i] = Math.sign(this.curv[i]);
    // widen kerb zones a little
    const k2 = kerbAt.slice();
    for (let i = 0; i < n; i++) if (kerbAt[i]) for (let o = -8; o <= 8; o++) { const j = (i + o + n) % n; if (!k2[j]) k2[j] = kerbAt[i]; }
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (!k2[i]) continue;
      const j = (i + 1) % n;
      for (const side of [1, -1]) {
        const c = (Math.floor(this.dist[i] / 3) % 2) ? red : white;
        const quad = [];
        for (const k of [i, j]) {
          const p = this.pts[k], nn = this.nor[k];
          for (const off of [ROAD_HALF - 0.1, ROAD_HALF + 1.2]) {
            const h = off > ROAD_HALF ? 0.06 : 0.04;
            quad.push([p.x + nn.x * off * side, p.y + h, p.z + nn.z * off * side]);
          }
        }
        for (const q of quad) { pos.push(...q); col.push(c.r, c.g, c.b); }
        if (side === 1) idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3); else idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
        v += 4;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
  }

  barriers() {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ map: makeBarrierTexture(), roughness: 0.6, metalness: 0.2, side: THREE.DoubleSide });
    for (const side of [1, -1]) {
      const n = this.n, pos = [], uv = [], idx = [];
      for (let i = 0; i <= n; i++) {
        const k = i % n, p = this.pts[k], nn = this.nor[k];
        const w = this.wallAt(k, side);
        const x = p.x + nn.x * w * side, z = p.z + nn.z * w * side;
        pos.push(x, p.y, z, x, p.y + 1.0, z);
        const d = (i === n ? this.length : this.dist[k]) / 4;
        uv.push(d, 0, d, 1);
        if (i < n) { const v = i * 2; idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat); m.castShadow = true; group.add(m);
    }
    return group;
  }

  startLine() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 32;
    const x = c.getContext('2d');
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { x.fillStyle = (i + j) % 2 ? '#111' : '#eee'; x.fillRect(i * 16, j * 16, 16, 16); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const g = new THREE.Group();
    const p = this.pts[0], tn = this.tan[0];
    const line = new THREE.Mesh(new THREE.PlaneGeometry(ROAD_HALF * 2, 1.6), new THREE.MeshStandardMaterial({ map: t, roughness: 0.8 }));
    line.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group(); holder.position.set(p.x, p.y + 0.035, p.z); holder.rotation.y = Math.atan2(tn.x, tn.z);
    holder.add(line);
    g.add(holder);
    // gantry
    const postMat = new THREE.MeshStandardMaterial({ color: '#d9dde3', metalness: 0.6, roughness: 0.4 });
    const nn = this.nor[0];
    for (const s of [1, -1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 7, 0.4), postMat);
      post.position.set(p.x + nn.x * (ROAD_HALF + 1.5) * s, p.y + 3.5, p.z + nn.z * (ROAD_HALF + 1.5) * s); post.castShadow = true;
      g.add(post);
    }
    const beamCanvas = document.createElement('canvas'); beamCanvas.width = 512; beamCanvas.height = 64;
    const bx = beamCanvas.getContext('2d'); bx.fillStyle = '#14161c'; bx.fillRect(0, 0, 512, 64);
    bx.fillStyle = '#ff6a1a'; bx.font = 'bold 40px system-ui, sans-serif'; bx.textAlign = 'center'; bx.textBaseline = 'middle'; bx.fillText('APEX CIRCUIT', 256, 34);
    const bt = new THREE.CanvasTexture(beamCanvas); bt.colorSpace = THREE.SRGBColorSpace;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(ROAD_HALF * 2 + 3.4, 1.2, 0.5), [postMat, postMat, postMat, postMat, new THREE.MeshStandardMaterial({ map: bt }), new THREE.MeshStandardMaterial({ map: bt })]);
    beam.position.set(p.x, p.y + 6.6, p.z);
    beam.rotation.y = Math.atan2(tn.x, tn.z);
    beam.castShadow = true;
    g.add(beam);
    return g;
  }

  // Is (x,z) at least `min` metres from every part of the centreline?
  clearOf(x, z, min) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell), r = Math.ceil(min / this.cell) + 1;
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const l = this.grid.get(i + ',' + j); if (!l) continue;
      for (const k of l) { const p = this.pts[k]; if ((p.x - x) ** 2 + (p.z - z) ** 2 < min * min) return false; }
    }
    return true;
  }

  trees(box) {
    const rng = mulberry(7);
    const trunks = [], crowns = [];
    const want = Math.min(1600, Math.floor(this.length * 0.9));
    let tries = 0;
    while (crowns.length < want && tries++ < want * 30) {
      const x = box.min.x - 120 + rng() * (box.max.x - box.min.x + 240);
      const z = box.min.z - 120 + rng() * (box.max.z - box.min.z + 240);
      if (!this.clearOf(x, z, WALL + 6)) continue;
      const k = this.nearestGlobal(x, z); const y = this.pts[k].y;
      const s = 0.7 + rng() * 0.8;
      crowns.push([x, y, z, s, rng()]);
    }
    const g = new THREE.Group();
    const trunkGeo = new THREE.CylinderGeometry(0.25, 0.35, 3, 6); trunkGeo.translate(0, 1.5, 0);
    const crownGeo = new THREE.ConeGeometry(2.4, 7, 7); crownGeo.translate(0, 6, 0);
    const tm = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: '#5a4030', roughness: 1 }), crowns.length);
    const cm = new THREE.InstancedMesh(crownGeo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1 }), crowns.length);
    const m = new THREE.Matrix4(), col = new THREE.Color();
    crowns.forEach(([x, y, z, s, r], i) => {
      m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r * 6), new THREE.Vector3(s, s * (0.8 + r * 0.5), s));
      tm.setMatrixAt(i, m); cm.setMatrixAt(i, m);
      col.setHSL(0.27 + r * 0.08, 0.5, 0.1 + r * 0.08); cm.setColorAt(i, col);
    });
    tm.castShadow = cm.castShadow = true;
    g.add(tm, cm); return g;
  }

  grandstand() {
    // a simple stand alongside the main straight, outside the barrier on the right
    const g = new THREE.Group();
    // pick the side of the main straight with open space
    const i = (this.n - 25) % this.n, p = this.pts[i], nn = this.nor[i], t = this.tan[i];
    let side = 1;
    for (const sd of [1, -1]) { const w = this.wallAt(i, sd) + 18; if (this.clearOf(p.x + nn.x * w * sd, p.z + nn.z * w * sd, 15)) { side = sd; break; } }
    const off = this.wallAt(i, side) + 4;
    const mat = new THREE.MeshStandardMaterial({ color: '#8b9099', roughness: 0.8 });
    const seatMat = new THREE.MeshStandardMaterial({ color: '#2b5fa8', roughness: 0.7 });
    for (let r = 0; r < 6; r++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(60, 0.6 + r * 0.8, 1.6), r % 2 ? seatMat : mat);
      step.position.set(p.x + nn.x * side * (off + r * 1.6), p.y + (0.6 + r * 0.8) / 2, p.z + nn.z * side * (off + r * 1.6));
      step.rotation.y = Math.atan2(t.x, t.z) + Math.PI / 2;
      step.castShadow = true; g.add(step);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(62, 0.3, 11), mat);
    roof.position.set(p.x + nn.x * side * (off + 4), p.y + 8, p.z + nn.z * side * (off + 4));
    roof.rotation.y = Math.atan2(t.x, t.z) + Math.PI / 2; roof.castShadow = true; g.add(roof);
    return g;
  }
}

// ---------- procedural textures ----------
function makeAsphaltTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#3b3d40'; x.fillRect(0, 0, 256, 512);
  const img = x.getImageData(0, 0, 256, 512);
  for (let i = 0; i < img.data.length; i += 4) { const v = (Math.random() - 0.5) * 26; img.data[i] += v; img.data[i + 1] += v; img.data[i + 2] += v; }
  x.putImageData(img, 0, 0);
  // darker racing line in the middle, painted white edge lines
  const grd = x.createLinearGradient(0, 0, 256, 0);
  grd.addColorStop(0.25, 'rgba(0,0,0,0)'); grd.addColorStop(0.5, 'rgba(0,0,0,0.12)'); grd.addColorStop(0.75, 'rgba(0,0,0,0)');
  x.fillStyle = grd; x.fillRect(0, 0, 256, 512);
  x.fillStyle = '#e8e8e8'; x.fillRect(4, 0, 6, 512); x.fillRect(246, 0, 6, 512);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function makeNoiseTexture(a, b, size) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const x = c.getContext('2d'); x.fillStyle = a; x.fillRect(0, 0, size, size);
  for (let i = 0; i < size * size / 6; i++) { x.fillStyle = Math.random() < 0.5 ? b : a; x.globalAlpha = 0.5; x.fillRect(Math.random() * size, Math.random() * size, 2, 2); }
  x.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
function makeBarrierTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = '#c9ccd1'; x.fillRect(0, 0, 128, 64);
  x.fillStyle = '#a9adb3'; x.fillRect(0, 20, 128, 6); x.fillRect(0, 40, 128, 6);
  x.fillStyle = '#d23a2f'; x.fillRect(0, 0, 64, 10); x.fillStyle = '#f4f4f4'; x.fillRect(64, 0, 64, 10);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
export function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
