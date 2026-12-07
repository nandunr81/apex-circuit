// Track building: turns a closed centreline (metres, x/z/y) into road,
// verges, kerbs, armco barriers and a fast "where am I on the track" query.
import * as THREE from 'three';

const texLoader = new THREE.TextureLoader();
function loadTex(url, srgb = true) {
  const t = texLoader.load(url); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace; return t;
}

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

// Resample a closed polyline (with an extra per-point value) to uniform spacing.
function resample(raw, spacing) {
  const n = raw.length, dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = raw[(i - 1 + n) % n], p1 = raw[i], p2 = raw[(i + 1) % n], p3 = raw[(i + 2) % n];
    const segLen = Math.hypot(p2[0] - p1[0], p2[2] - p1[2]);
    const sub = Math.max(1, Math.ceil(segLen / (spacing * 0.5)));
    for (let s = 0; s < sub; s++) {
      const t = s / sub;
      dense.push([catmull(p0[0], p1[0], p2[0], p3[0], t), p1[1] + (p2[1] - p1[1]) * t, catmull(p0[2], p1[2], p2[2], p3[2], t), p1[3] + (p2[3] - p1[3]) * t]);
    }
  }
  const out = [dense[0]]; let acc = 0;
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    acc += Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (acc >= spacing) { out.push(b); acc = 0; }
  }
  if (Math.hypot(out[0][0] - out.at(-1)[0], out[0][2] - out.at(-1)[2]) < spacing * 0.5) out.pop();
  return out;
}

export class Track {
  // def: { points:[[x,z,(y)]...], widths?, startFrac, reverse, verge, name }
  constructor(def) {
    this.def = def;
    const defaultW = def.width ?? 11;
    let raw = def.points.map((p, i) => [p[0], p[2] ?? 0, p[1], def.widths ? def.widths[i] : defaultW]); // -> [x, y, z, width]
    if (def.reverse) raw.reverse();
    const pts = resample(raw, def.spacing ?? 1.0);
    const k = Math.floor((def.startFrac ?? 0) * pts.length);
    const rot = pts.slice(k).concat(pts.slice(0, k));
    this.pts = rot.map(p => new THREE.Vector3(p[0], p[1], p[2]));
    this.half = Float32Array.from(rot, p => p[3] / 2);
    const n = this.n = this.pts.length;
    this.verge = def.verge ?? 7;   // distance from road edge to the barrier
    this.tan = []; this.nor = []; this.dist = []; this.curv = []; this.slope = new Float32Array(n);
    let d = 0;
    for (let i = 0; i < n; i++) {
      const a = this.pts[(i - 1 + n) % n], b = this.pts[(i + 1) % n];
      const t = new THREE.Vector3(b.x - a.x, 0, b.z - a.z); const len = t.length(); t.normalize();
      this.tan.push(t);
      this.nor.push(new THREE.Vector3(t.z, 0, -t.x)); // left-hand normal (car forward +Z, left +X)
      this.slope[i] = (b.y - a.y) / Math.max(0.01, len);
      this.dist.push(d);
      d += Math.hypot(this.pts[(i + 1) % n].x - this.pts[i].x, this.pts[(i + 1) % n].z - this.pts[i].z);
    }
    this.length = d;
    const w = Math.max(3, Math.round(6 / (def.spacing ?? 1)));
    for (let i = 0; i < n; i++) {
      const t0 = this.tan[(i - w + n) % n], t1 = this.tan[(i + w) % n];
      this.curv.push((t0.x * t1.z - t0.z * t1.x) / (2 * w * (def.spacing ?? 1)));
    }
    this.cell = 20; this.grid = new Map();
    this.pts.forEach((p, i) => {
      const key = Math.floor(p.x / this.cell) + ',' + Math.floor(p.z / this.cell);
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key).push(i);
    });
    this.computeWalls();
  }

  // Per-sample barrier distance each side, pulled in where another part of the track runs close.
  computeWalls() {
    const n = this.n, L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) L[i] = R[i] = this.half[i] + this.verge;
    const reach = 2 * (12 + this.verge) + 4, sp = this.def.spacing ?? 1;
    for (let i = 0; i < n; i++) {
      const p = this.pts[i], nn = this.nor[i];
      const cx = Math.floor(p.x / this.cell), cz = Math.floor(p.z / this.cell), r = Math.ceil(reach / this.cell);
      for (let a = cx - r; a <= cx + r; a++) for (let b = cz - r; b <= cz + r; b++) {
        const l = this.grid.get(a + ',' + b); if (!l) continue;
        for (const k of l) {
          let di = Math.abs(k - i); di = Math.min(di, n - di);
          if (di * sp < 45) continue;
          const q = this.pts[k];
          if (Math.abs(q.y - p.y) > 6) continue; // bridge / different level
          const dx = q.x - p.x, dz = q.z - p.z, dd = Math.hypot(dx, dz);
          if (dd > reach) continue;
          const lat = dx * nn.x + dz * nn.z;
          const half = Math.max(this.half[i] + 1.6, dd / 2 - 0.3);
          if (lat > 0) L[i] = Math.min(L[i], half); else R[i] = Math.min(R[i], half);
        }
      }
    }
    const win = Math.round(12 / sp), avg = Math.round(6 / sp);
    const smooth = a => { const o = new Float32Array(n); for (let i = 0; i < n; i++) { let m = Infinity; for (let k = -win; k <= win; k++) m = Math.min(m, a[(i + k + n) % n]); o[i] = m; }
      const o2 = new Float32Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = -avg; k <= avg; k++) s += o[(i + k + n) % n]; o2[i] = s / (2 * avg + 1); } return o2; };
    this.wallL = smooth(L); this.wallR = smooth(R);
  }
  wallAt(i, side) { return side > 0 ? this.wallL[i] : this.wallR[i]; }

  nearestGlobal(x, z) {
    let best = 0, bd = Infinity;
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let r = 1; r < 400 && bd === Infinity; r++) {
      for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
        const l = this.grid.get(i + ',' + j); if (!l) continue;
        for (const k of l) { const p = this.pts[k]; const dd = (p.x - x) ** 2 + (p.z - z) ** 2; if (dd < bd) { bd = dd; best = k; } }
      }
    }
    return best;
  }

  // Local search from a hint index. Returns { i, lateral, along, y, s, slope, half }.
  query(x, z, hint, out = {}) {
    const n = this.n; let best = hint, bd = Infinity;
    const win = Math.round(25 / (this.def.spacing ?? 1));
    for (let o = -win; o <= win; o++) {
      const k = (hint + o + n) % n, p = this.pts[k];
      const dd = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (dd < bd) { bd = dd; best = k; }
    }
    if (bd > 60 * 60) best = this.nearestGlobal(x, z);
    const p = this.pts[best], t = this.tan[best], nn = this.nor[best];
    const dx = x - p.x, dz = z - p.z;
    const along = dx * t.x + dz * t.z;
    out.i = best; out.lateral = dx * nn.x + dz * nn.z; out.along = along;
    out.y = p.y + this.slope[best] * along;
    out.slope = this.slope[best];
    out.half = this.half[best];
    out.s = (this.dist[best] + along + this.length) % this.length;
    return out;
  }

  build(scene, opts = {}) {
    const group = new THREE.Group(); group.name = 'track';
    // ---- road ----
    const asphalt = loadTex('assets/textures/asphalt_color.jpg'), asphaltN = loadTex('assets/textures/asphalt_normal.jpg', false);
    const roadMat = new THREE.MeshStandardMaterial({ map: asphalt, normalMap: asphaltN, color: 0x6c6c70, roughness: 0.88, metalness: 0 });
    roadMat.normalScale.set(0.8, 0.8);
    group.add(this.ribbon(k => -this.half[k], k => this.half[k], () => 0.03, () => 0.03, roadMat, 'road'));
    // ---- painted edge lines ----
    const paint = new THREE.MeshStandardMaterial({ color: 0xe9e9e4, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 });
    group.add(this.ribbon(k => this.half[k] - 0.45, k => this.half[k] - 0.3, () => 0.04, () => 0.04, paint));
    group.add(this.ribbon(k => -this.half[k] + 0.3, k => -this.half[k] + 0.45, () => 0.04, () => 0.04, paint));
    // ---- grass verges: from the road edge to a little past the barrier, then down to the terrain ----
    const meadow = loadTex('assets/textures/meadow_color.jpg'), gN = loadTex('assets/textures/grass_normal.jpg', false);
    const vergeMat = new THREE.MeshStandardMaterial({ map: meadow, normalMap: gN, color: 0xa9c58e, roughness: 1 });
    for (const side of [1, -1]) {
      const wall = k => this.wallAt(k, side);
      const a = k => side * this.half[k], b = k => side * (wall(k) + 2), c = k => side * (wall(k) + 4.5);
      group.add(this.ribbon(side > 0 ? a : b, side > 0 ? b : a, side > 0 ? () => 0.01 : () => -0.05, side > 0 ? () => -0.05 : () => 0.01, vergeMat, 'world'));
      group.add(this.ribbon(side > 0 ? b : c, side > 0 ? c : b, side > 0 ? () => -0.05 : () => -0.75, side > 0 ? () => -0.75 : () => -0.05, vergeMat, 'world'));
    }
    group.add(this.kerbs());
    group.add(this.armco());
    group.add(this.startLine());
    if (opts.grandstand !== false) group.add(this.grandstand());
    group.traverse(o => { if (o.isMesh) o.receiveShadow = true; });
    scene.add(group);
    this.group = group;
    return group;
  }

  // Ribbon between lateral offsets fa(k)..fb(k) (left positive) with height offsets ha/hb.
  ribbon(fa, fb, ha, hb, mat, uvMode = 'road') {
    const n = this.n, pos = [], uv = [], idx = [];
    for (let i = 0; i <= n; i++) {
      const k = i % n, p = this.pts[k], nn = this.nor[k];
      const d = i === n ? this.length : this.dist[k];
      for (const [j, off, h] of [[0, fa(k), ha(k)], [1, fb(k), hb(k)]]) {
        const x = p.x + nn.x * off, z = p.z + nn.z * off;
        pos.push(x, p.y + h, z);
        if (uvMode === 'world') uv.push(x / 9, z / 9);
        else uv.push(off / 7, d / 7);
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
    const red = new THREE.Color('#b8232b'), white = new THREE.Color('#e8e8e8');
    const thr = this.def.kerbCurv ?? 0.012, sp = this.def.spacing ?? 1;
    const kerbAt = new Int8Array(n);
    for (let i = 0; i < n; i++) if (Math.abs(this.curv[i]) > thr) kerbAt[i] = Math.sign(this.curv[i]);
    const k2 = kerbAt.slice(), ext = Math.round(8 / sp);
    for (let i = 0; i < n; i++) if (kerbAt[i]) for (let o = -ext; o <= ext; o++) { const j = (i + o + n) % n; if (!k2[j]) k2[j] = kerbAt[i]; }
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (!k2[i]) continue;
      const j = (i + 1) % n;
      for (const side of [1, -1]) {
        const c = (Math.floor(this.dist[i] / 2) % 2) ? red : white;
        for (const k of [i, j]) {
          const p = this.pts[k], nn = this.nor[k], hw = this.half[k];
          for (const [off, h] of [[hw - 0.15, 0.035], [hw + 0.3, 0.09], [hw + 1.1, 0.06]]) {
            pos.push(p.x + nn.x * off * side, p.y + h, p.z + nn.z * off * side); col.push(c.r, c.g, c.b);
          }
        }
        for (const [a, b] of [[0, 1], [1, 2]]) {
          const A = v + a, B = v + b, C = v + 3 + a, D = v + 3 + b;
          if (side === 1) idx.push(A, C, B, B, C, D); else idx.push(A, B, C, B, D, C);
        }
        v += 6;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    return new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }));
  }

  // Galvanised double W-beam armco on posts, both sides.
  armco() {
    const group = new THREE.Group();
    const steel = new THREE.MeshStandardMaterial({ color: 0xc8ccd0, metalness: 0.6, roughness: 0.45, side: THREE.DoubleSide });
    const n = this.n, sp = this.def.spacing ?? 1;
    const postGeo = new THREE.BoxGeometry(0.12, 1.0, 0.12); postGeo.translate(0, 0.5, 0);
    const posts = [];
    for (const side of [1, -1]) {
      for (const [h0, h1] of [[0.42, 0.72], [0.8, 1.05]]) {
        const pos = [], idx = [];
        for (let i = 0; i <= n; i++) {
          const k = i % n, p = this.pts[k], nn = this.nor[k], w = this.wallAt(k, side) * side;
          const prof = [[h0, 0], [(h0 + h1) / 2, -0.07 * side], [h1, 0]];
          for (const [h, bulge] of prof) pos.push(p.x + nn.x * (w + bulge), p.y + h, p.z + nn.z * (w + bulge));
          if (i < n) { const v = i * 3; idx.push(v, v + 3, v + 1, v + 1, v + 3, v + 4, v + 1, v + 4, v + 2, v + 2, v + 4, v + 5); }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setIndex(idx); g.computeVertexNormals();
        const m = new THREE.Mesh(g, steel); m.castShadow = true; group.add(m);
      }
      const every = Math.max(1, Math.round(4 / sp));
      for (let i = 0; i < n; i += every) {
        const p = this.pts[i], nn = this.nor[i], w = (this.wallAt(i, side) + 0.15) * side;
        posts.push([p.x + nn.x * w, p.y, p.z + nn.z * w, Math.atan2(nn.x, nn.z)]);
      }
    }
    const im = new THREE.InstancedMesh(postGeo, new THREE.MeshStandardMaterial({ color: 0x8d9298, metalness: 0.7, roughness: 0.5 }), posts.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    posts.forEach(([x, y, z, r], i) => im.setMatrixAt(i, m.compose(v.set(x, y, z), q.setFromAxisAngle(up, r), one)));
    im.castShadow = true; group.add(im);
    return group;
  }

  startLine() {
    const c = document.createElement('canvas'); c.width = 256; c.height = 32;
    const x = c.getContext('2d');
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { x.fillStyle = (i + j) % 2 ? '#111' : '#eee'; x.fillRect(i * 16, j * 16, 16, 16); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const g = new THREE.Group();
    const p = this.pts[0], tn = this.tan[0], nn = this.nor[0], hw = this.half[0];
    const line = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2, 1.2), new THREE.MeshStandardMaterial({ map: t, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -3 }));
    line.rotation.x = -Math.PI / 2;
    const holder = new THREE.Group(); holder.position.set(p.x, p.y + 0.045, p.z); holder.rotation.y = Math.atan2(tn.x, tn.z);
    holder.add(line); g.add(holder);
    const postMat = new THREE.MeshStandardMaterial({ color: '#d9dde3', metalness: 0.6, roughness: 0.4 });
    for (const s of [1, -1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.4, 7, 0.4), postMat);
      const w = this.wallAt(0, s) + 0.8;
      post.position.set(p.x + nn.x * w * s, p.y + 3.5, p.z + nn.z * w * s); post.castShadow = true;
      g.add(post);
    }
    const beamCanvas = document.createElement('canvas'); beamCanvas.width = 512; beamCanvas.height = 64;
    const bx = beamCanvas.getContext('2d'); bx.fillStyle = '#14161c'; bx.fillRect(0, 0, 512, 64);
    bx.fillStyle = '#ff6a1a'; bx.font = 'bold 40px system-ui, sans-serif'; bx.textAlign = 'center'; bx.textBaseline = 'middle'; bx.fillText(this.def.banner || 'APEX CIRCUIT', 256, 34);
    const bt = new THREE.CanvasTexture(beamCanvas); bt.colorSpace = THREE.SRGBColorSpace;
    const span = this.wallAt(0, 1) + this.wallAt(0, -1) + 2.4;
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span, 1.2, 0.5), [postMat, postMat, postMat, postMat, new THREE.MeshStandardMaterial({ map: bt }), new THREE.MeshStandardMaterial({ map: bt })]);
    const mid = (this.wallAt(0, 1) - this.wallAt(0, -1)) / 2;
    beam.position.set(p.x + nn.x * mid, p.y + 6.6, p.z + nn.z * mid);
    beam.rotation.y = Math.atan2(tn.x, tn.z);
    beam.castShadow = true;
    g.add(beam);
    return g;
  }

  clearOf(x, z, min) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell), r = Math.ceil(min / this.cell) + 1;
    for (let i = cx - r; i <= cx + r; i++) for (let j = cz - r; j <= cz + r; j++) {
      const l = this.grid.get(i + ',' + j); if (!l) continue;
      for (const k of l) { const p = this.pts[k]; if ((p.x - x) ** 2 + (p.z - z) ** 2 < min * min) return false; }
    }
    return true;
  }

  grandstand() {
    const g = new THREE.Group(), sp = this.def.spacing ?? 1;
    const i = (this.n - Math.round(25 / sp)) % this.n, p = this.pts[i], nn = this.nor[i], t = this.tan[i];
    let side = 1;
    for (const sd of [1, -1]) { const w = this.wallAt(i, sd) + 18; if (this.clearOf(p.x + nn.x * w * sd, p.z + nn.z * w * sd, 15)) { side = sd; break; } }
    const off = this.wallAt(i, side) + 4;
    const mat = new THREE.MeshStandardMaterial({ color: '#8b9099', roughness: 0.8 });
    const seatMat = new THREE.MeshStandardMaterial({ color: '#2b5fa8', roughness: 0.7 });
    for (let r = 0; r < 6; r++) {
      const h = 0.6 + r * 0.8 + 1;
      const step = new THREE.Mesh(new THREE.BoxGeometry(60, h, 1.6), r % 2 ? seatMat : mat);
      step.position.set(p.x + nn.x * side * (off + r * 1.6), p.y - 1 + h / 2, p.z + nn.z * side * (off + r * 1.6));
      step.rotation.y = Math.atan2(t.x, t.z) + Math.PI / 2;
      step.castShadow = true; g.add(step);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(62, 0.3, 11), mat);
    roof.position.set(p.x + nn.x * side * (off + 4), p.y + 8, p.z + nn.z * side * (off + 4));
    roof.rotation.y = Math.atan2(t.x, t.z) + Math.PI / 2; roof.castShadow = true; g.add(roof);
    return g;
  }
}

export function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
