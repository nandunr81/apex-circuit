import * as THREE from 'three';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { Track } from './track.js';
import { Terrain } from './terrain.js';
import { buildForest } from './forest.js';
import { Car, CAR_SPECS } from './car.js';
import { CarModel, loadCarTemplate } from './carModel.js';
import { input } from './input.js';
import { EngineAudio } from './audio.js';
import { Driver } from './ai.js';

const params = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);

// ---------------- renderer / scene ----------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.9;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.15, 9000);
addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

// ---------------- tracks ----------------
const TRACKS = {
  orange: { file: 'orange', name: 'Apex International', autoStart: true, width: 11, verge: 7, laps: 2, banner: 'APEX CIRCUIT', spacing: 1 },
  nordschleife: { file: 'nordschleife', name: 'Nürburgring Nordschleife', width: 9, verge: 2.6, laps: 1, banner: 'NORDSCHLEIFE', spacing: 2, kerbCurv: 0.02, dem: true },
};
const trackId = TRACKS[params.get('track')] ? params.get('track') : 'orange';
const TDEF = TRACKS[trackId];

// ---------------- sky, sun, fog ----------------
// sun direction matches the sun in the HDR sky (afternoon, high cloud)
const sun = new THREE.Vector3(0.55, 0.62, 0.40).normalize();
scene.fog = new THREE.FogExp2(0xb4bfcc, trackId === 'nordschleife' ? 0.00038 : 0.0006);
const hemi = new THREE.HemisphereLight(0xc4d6f0, 0x4a5530, 0.35); scene.add(hemi);
const sunLight = new THREE.DirectionalLight(0xfff0dc, 3.0);
sunLight.castShadow = true; sunLight.shadow.mapSize.set(2048, 2048);
Object.assign(sunLight.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 400 });
sunLight.shadow.bias = -0.0004; sunLight.shadow.normalBias = 0.04;
scene.add(sunLight, sunLight.target);
async function loadSky() {
  const hdr = await new RGBELoader().loadAsync('assets/sky/sky_1k.hdr');
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = hdr; scene.backgroundIntensity = 0.85;
  const pm = new THREE.PMREMGenerator(renderer);
  scene.environment = pm.fromEquirectangular(hdr).texture; scene.environmentIntensity = 0.7;
}

// ---------------- game state ----------------
const DT = 1 / 120;
let track, terrain, car, model, audio = new EngineAudio(), autopilot = null;
let state = 'loading'; // loading | ready | driving | paused
const lap = { hint: 0, q: {}, prevS: 0, current: null, startTime: 0, last: null, best: null, count: 0, maxS: 0, valid: true };
let camMode = 0; const camModes = ['Chase', 'Far chase', 'Hood', 'Bumper'];
const camPos = new THREE.Vector3(), camLook = new THREE.Vector3();
let simTime = 0;

async function loadTrack() {
  const def = await (await fetch(`src/tracks/${TDEF.file}.json`)).json();
  const pts = def.points || def;
  const base = { points: pts, widths: def.widths, width: TDEF.width, verge: TDEF.verge, spacing: TDEF.spacing, kerbCurv: TDEF.kerbCurv, banner: TDEF.banner, name: TDEF.name };
  if (!TDEF.autoStart) return new Track(base);
  // invented tracks: put the start line 35% along the longest straight, run it left-to-right on the map
  let t = new Track(base);
  const n = t.n; let best = 0, bestScore = Infinity; const win = 120;
  for (let i = 0; i < n; i++) { let s = 0; for (let o = 0; o < win; o += 2) s += Math.abs(t.curv[(i + o) % n]); if (s < bestScore) { bestScore = s; best = i; } }
  let startIdx = (best + Math.floor(win * 0.35)) % n;
  const reverse = t.tan[startIdx].x < 0;
  if (reverse) startIdx = n - 1 - startIdx;
  return new Track({ ...base, reverse, startFrac: startIdx / n });
}

function placeOnGrid(slot = 0) {
  const n = track.n, back = Math.round((12 + slot * 8) / (TDEF.spacing || 1));
  const i = (n - back) % n, p = track.pts[i], tn = track.tan[i], nn = track.nor[i];
  const side = slot % 2 ? -2.2 : 2.2;
  car.reset(p.x + nn.x * side, p.z + nn.z * side, Math.atan2(tn.x, tn.z), p.y);
  lap.hint = i; lap.prevS = track.dist[i]; lap.current = null; lap.maxS = 0;
}

function resetToTrack() {
  const q = track.query(car.x, car.z, lap.hint, {});
  const i = q.i, p = track.pts[i], tn = track.tan[i];
  car.reset(p.x, p.z, Math.atan2(tn.x, tn.z), p.y);
  lap.valid = false;
}

const tick = () => new Promise(r => setTimeout(r, 0));
async function init() {
  const prog = $('loadbar'), txt = $('loadtext');
  const step = (pct, msg) => { prog.style.width = pct + '%'; txt.textContent = msg; return tick(); };
  await step(5, 'Loading sky…'); await loadSky();
  await step(12, 'Building track…');
  track = await loadTrack();
  track.build(scene);
  await step(25, TDEF.dem ? 'Loading Eifel terrain…' : 'Shaping terrain…');
  const grid = TDEF.dem ? await Terrain.loadDEM(TDEF.file) : Terrain.procedural(track);
  terrain = new Terrain(grid, track, TDEF.dem ? { clearing: 0.3, forestEdge: 14, openNear: [track.pts[0].x, track.pts[0].z, 700] } : { clearing: 0.4, forestEdge: 30 });
  terrain.build(scene);
  await step(45, 'Growing the forest…');
  buildForest(scene, renderer, terrain, sun, { minDist: TDEF.dem ? 12 : 26, maxDist: TDEF.dem ? 420 : 500 });
  await step(70, 'Loading car…');
  const carId = params.get('car') || 'm3gtr';
  const spec = CAR_SPECS[carId];
  const gltf = await loadCarTemplate(spec.file, e => { if (e.total) prog.style.width = (70 + 28 * e.loaded / e.total) + '%'; });
  model = new CarModel(gltf, params.get('paint') ? '#' + params.get('paint') : spec.paint);
  scene.add(model.root);
  car = new Car(spec, model.geo);
  placeOnGrid(0);
  if (params.has('autopilot')) autopilot = new Driver(track, car, 1);
  $('trackname').textContent = `${TDEF.name} · ${(track.length / 1000).toFixed(2)} km`;
  $('carname').textContent = spec.name;
  for (const b of document.querySelectorAll('[data-track]')) b.classList.toggle('on', b.dataset.track === trackId);
  prog.style.width = '100%';
  state = 'ready';
  $('loading').classList.add('hidden'); $('start').classList.remove('hidden');
  snapCamera();
  window.__game = { track, terrain, car, lap, get state() { return state; }, start, setAutopilot: v => autopilot = v ? new Driver(track, car, 1) : null };
}
for (const b of document.querySelectorAll('[data-track]')) b.addEventListener('click', e => { e.stopPropagation(); const u = new URL(location.href); u.searchParams.set('track', b.dataset.track); location.href = u.toString(); });

function start() {
  if (state !== 'ready' && state !== 'paused') return;
  state = 'driving'; $('start').classList.add('hidden'); $('pause').classList.add('hidden');
  try { audio.start(); } catch (e) { /* audio is optional */ }
}
$('go').addEventListener('click', start);
addEventListener('keydown', e => {
  if (e.code === 'Enter' && state === 'ready') start();
  else if ((e.code === 'Escape' || e.code === 'KeyP') && state === 'driving') { state = 'paused'; $('pause').classList.remove('hidden'); audio.setMuted(true); }
  else if ((e.code === 'Escape' || e.code === 'KeyP' || e.code === 'Enter') && state === 'paused') { start(); audio.setMuted(false); }
});
$('pause').addEventListener('click', () => { if (state === 'paused') { start(); audio.setMuted(false); } });

// ---------------- simulation ----------------
const ctl = {};
function physicsStep(dt) {
  const inp = autopilot ? autopilot.control(ctl) : input;
  // surface under the car
  const q = track.query(car.x, car.z, lap.hint, lap.q); lap.hint = q.i;
  const off = Math.abs(q.lateral) - q.half;
  car.surface = off > 1.3 ? 0.72 : 1;
  car.y = q.y;
  const tn = track.tan[q.i];
  const fwdDot = Math.sin(car.h) * tn.x + Math.cos(car.h) * tn.z;
  car.slopeFwd = q.slope * fwdDot;
  car.step(dt, inp, { gripScale: 1, slope: car.slopeFwd });
  if (off > 1.3 && car.speed > 1) { car.vx *= 1 - 0.35 * dt; car.vy *= 1 - 0.6 * dt; }
  // barrier collision
  const q2 = track.query(car.x, car.z, lap.hint, {});
  const half = model.geo.size.W * 0.45;
  const side = Math.sign(q2.lateral) || 1;
  const limit = track.wallAt(q2.i, side) - half;
  if (Math.abs(q2.lateral) > limit) {
    const nn = track.nor[q2.i];
    const push = Math.abs(q2.lateral) - limit;
    car.x -= nn.x * side * push; car.z -= nn.z * side * push;
    const [wx, wz] = car.worldVel();
    const vn = (wx * nn.x + wz * nn.z) * side; // speed into the wall
    if (vn > 0) {
      const e = 0.25;
      let nx = wx - (1 + e) * vn * nn.x * side, nz = wz - (1 + e) * vn * nn.z * side;
      const scrub = Math.max(0.6, 1 - vn * 0.03);
      car.setWorldVel(nx * scrub, nz * scrub);
      car.r *= 0.6;
      car.wallHit = Math.min(1, vn / 15);
    }
  }
  // lap timing
  const s = q2.s;
  if (lap.current !== null) lap.maxS = Math.max(lap.maxS, s < track.length * 0.9 ? s : lap.maxS);
  if (lap.prevS > track.length - 60 && s < 60) {
    if (lap.current !== null && lap.maxS > track.length * 0.6) {
      const t = simTime - lap.startTime;
      if (lap.valid) { lap.last = t; if (lap.best === null || t < lap.best) { lap.best = t; flash('NEW BEST LAP'); } else flash('LAP ' + fmt(t)); }
      else { lap.last = t; flash('LAP INVALID'); }
      lap.count++;
    }
    lap.current = 0; lap.startTime = simTime; lap.maxS = 0; lap.valid = true;
  } else if (lap.prevS < 60 && s > track.length - 60) {
    lap.current = null; // reversed over the line
  }
  lap.prevS = s;
  if (off > 3.5 && TDEF.verge > 4) lap.valid = lap.current === null ? lap.valid : false; // all four wheels well off track
  simTime += dt;
}

// ---------------- camera ----------------
function desiredCamera(outPos, outLook) {
  const sh = Math.sin(car.h), ch = Math.cos(car.h);
  const fwd = new THREE.Vector3(sh, 0, ch);
  const base = model.root.position;
  if (camMode === 0 || camMode === 1) {
    const back = camMode === 0 ? 6.0 : 9.5, up = camMode === 0 ? 2.0 : 3.2;
    // follow the velocity direction a little so slides are visible
    const [wx, wz] = car.worldVel(); const sp = Math.hypot(wx, wz);
    const dir = fwd.clone(); if (sp > 5) dir.lerp(new THREE.Vector3(wx / sp, 0, wz / sp), 0.35).normalize();
    outPos.copy(base).addScaledVector(dir, -back).add(new THREE.Vector3(0, up, 0));
    outLook.copy(base).addScaledVector(fwd, 3).add(new THREE.Vector3(0, 0.9, 0));
  } else {
    const z = camMode === 2 ? 0.6 : model.geo.size.L / 2 + 0.1, y = camMode === 2 ? 1.25 : 0.55;
    outPos.copy(base).addScaledVector(fwd, z + car.cgOffset).add(new THREE.Vector3(0, y, 0));
    outLook.copy(outPos).addScaledVector(fwd, 10).add(new THREE.Vector3(0, -0.15, 0));
  }
}
function snapCamera() { desiredCamera(camPos, camLook); camera.position.copy(camPos); camera.lookAt(camLook); }
const tmpP = new THREE.Vector3(), tmpL = new THREE.Vector3();
function updateCamera(dt) {
  if (params.get('cam') === 'top') { const c = model.root.position; camera.position.set(c.x, +(params.get('h') || 120), c.z + 1); camera.lookAt(c); camera.fov = 60; camera.updateProjectionMatrix(); sunLight.position.copy(c).addScaledVector(sun, 200); sunLight.target.position.copy(c); return; }
  desiredCamera(tmpP, tmpL);
  const k = camMode >= 2 ? 1 : 1 - Math.exp(-dt * 7);
  camPos.lerp(tmpP, k); camLook.lerp(tmpL, camMode >= 2 ? 1 : 1 - Math.exp(-dt * 14));
  camera.position.copy(camPos); camera.lookAt(camLook);
  camera.fov = 60 + Math.min(14, car.speed * 0.12) * (camMode < 2 ? 1 : 0.5); camera.updateProjectionMatrix();
  // keep the shadow camera centred on the car
  sunLight.position.copy(model.root.position).addScaledVector(sun, 200);
  sunLight.target.position.copy(model.root.position);
}

// ---------------- HUD ----------------
function fmt(t) { if (t == null) return '--:--.---'; const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(3).padStart(6, '0')}`; }
let flashTimer = 0;
function flash(text) { const el = $('flash'); el.textContent = text; el.classList.add('show'); flashTimer = 2.2; }
function updateHud(dt) {
  $('speed').textContent = Math.round(Math.abs(car.vx) * 3.6);
  $('gear').textContent = car.gear === -1 ? 'R' : (car.speed < 0.5 && input.throttle === 0 ? 'N' : car.gear);
  const rpmFrac = Math.min(1, car.rpm / (car.spec.redline + 200));
  $('rpmfill').style.width = (rpmFrac * 100).toFixed(1) + '%';
  $('rpmfill').classList.toggle('red', car.rpm > car.spec.redline - 400);
  $('rpm').textContent = Math.round(car.rpm / 100) * 100;
  $('mode').textContent = input.manual ? 'MANUAL' : 'AUTO';
  $('cur').textContent = lap.current === null ? '--:--.---' : fmt(simTime - lap.startTime);
  $('cur').classList.toggle('invalid', !lap.valid && lap.current !== null);
  $('last').textContent = fmt(lap.last); $('best').textContent = fmt(lap.best);
  $('laps').textContent = lap.count;
  $('cam').textContent = camModes[camMode];
  if (flashTimer > 0) { flashTimer -= dt; if (flashTimer <= 0) $('flash').classList.remove('show'); }
}

// ---------------- main loop ----------------
let acc = 0, lastT = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  let dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  if (state === 'loading') return;
  if (state === 'driving') {
    input.update(dt, car.speed);
    if (input.hit('KeyR')) resetToTrack();
    if (input.hit('KeyC')) camMode = (camMode + 1) % camModes.length;
    acc += dt;
    while (acc >= DT) { physicsStep(DT); acc -= DT; }
    audio.update(car.rpm, autopilot ? ctl.throttle : input.throttle, Math.max(Math.abs(car.slipRear), Math.abs(car.slipFront) * 0.8, car.wheelspin * 0.3, car.lockup * 0.3), car.speed);
    updateHud(dt);
  }
  model.update(car, (autopilot ? ctl.brake : input.brake) > 0.05);
  updateCamera(dt);
  renderer.render(scene, camera);
  window.__frames = (window.__frames || 0) + 1;
}
requestAnimationFrame(frame);

// headless test hook: run N seconds of simulation as fast as possible
window.__trace = (seconds, every = 0.25) => { const out = []; let t = 0; while (t < seconds) { for (let i = 0; i < Math.round(every / DT); i++) physicsStep(DT); t += every; const q = track.query(car.x, car.z, lap.hint, {}); out.push([t.toFixed(2), q.s.toFixed(0), q.lateral.toFixed(1), (car.speed * 3.6).toFixed(0), car.gear, car.r.toFixed(2), car.slipRear.toFixed(2), car.slipFront.toFixed(2), (ctl.steer ?? 0).toFixed(2), (ctl.throttle ?? 0).toFixed(1), (ctl.brake ?? 0).toFixed(1), autopilot ? (autopilot.vTarget[q.i] * 3.6).toFixed(0) : 0].join(' ')); } return out.join('\n'); };
window.__simulate = seconds => { const steps = Math.round(seconds / DT); for (let i = 0; i < steps; i++) physicsStep(DT); model.update(car, false); updateCamera(1); return { lap: { ...lap, q: undefined }, x: car.x, z: car.z, v: car.speed }; };

init().catch(e => { console.error(e); $('loadtext').textContent = 'Failed to load: ' + e.message; });
