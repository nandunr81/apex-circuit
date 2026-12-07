// Loads a processed car GLB (see tools/process-car.mjs) and drives its visuals:
// wheel spin and steer, body roll/pitch, brake lights.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const cache = new Map();

export async function loadCarTemplate(url, onProgress) {
  if (!cache.has(url)) cache.set(url, loader.loadAsync(url, onProgress));
  return cache.get(url);
}

export class CarModel {
  constructor(gltf, paint) {
    const src = gltf.scene.getObjectByName('car') || gltf.scene;
    this.root = new THREE.Group();
    this.body = new THREE.Group();          // rolls & pitches
    this.root.add(this.body);
    const clone = src.clone(true);
    const info = src.userData.wheels ? src.userData : (src.userData || {});
    this.wheels = {};
    const paintMat = [];
    clone.traverse(o => {
      if (o.isMesh) {
        o.castShadow = true; o.receiveShadow = false;
        if (o.material && o.material.name.startsWith('PAINT_')) {
          if (!paintMat.includes(o.material)) { o.material = o.material.clone(); paintMat.push(o.material); }
          else o.material = paintMat[paintMat.indexOf(o.material)];
        }
      }
    });
    // detach wheels so they don't roll with the body
    for (const k of ['FL', 'FR', 'RL', 'RR']) {
      const w = clone.getObjectByName('wheel_' + k);
      if (!w) continue;
      const steer = new THREE.Group(); steer.position.copy(w.position);
      const spin = new THREE.Group(); steer.add(spin);
      w.position.set(0, 0, 0); spin.add(w);
      this.root.add(steer);
      this.wheels[k] = { steer, spin };
    }
    this.body.add(clone);
    const wi = info.wheels || {};
    this.geo = {
      r: (wi.FL?.r ?? 0.33),
      zF: (wi.FL?.z ?? 1.4), zR: (wi.RL?.z ?? -1.3),
      track: Math.abs((wi.FL?.x ?? 0.78) - (wi.FR?.x ?? -0.78)),
      size: info.size || { W: 1.85, H: 1.35, L: 4.5 },
    };
    this.paintMaterials = paintMat;
    if (paint) this.setPaint(paint);
    // brake light glow: a small emissive strip at the rear
    const bl = new THREE.Mesh(new THREE.PlaneGeometry(this.geo.size.W * 0.8, 0.08), new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0 }));
    bl.position.set(0, 0.78, -this.geo.size.L / 2 - 0.02); bl.rotation.y = Math.PI;
    this.brakeLight = bl; this.body.add(bl);
  }

  setPaint(color) { for (const m of this.paintMaterials) { m.color.set(color); } }

  // Offset of the CG relative to the model origin (physics frame -> model frame)
  update(car, braking) {
    const sh = Math.sin(car.h), ch = Math.cos(car.h);
    this.root.position.set(car.x - sh * car.cgOffset, car.y, car.z - ch * car.cgOffset);
    this.root.rotation.y = car.h;
    // body roll and pitch from accelerations
    const roll = THREE.MathUtils.clamp(-car.ay * 0.0045, -0.05, 0.05);
    const pitch = THREE.MathUtils.clamp(-car.ax * 0.0035, -0.035, 0.035);
    this.body.rotation.set(pitch, 0, roll);
    for (const [k, w] of Object.entries(this.wheels)) {
      w.spin.rotation.x = car.wheelAngle;
      if (k[0] === 'F') w.steer.rotation.y = car.steer;
    }
    this.brakeLight.material.opacity = braking ? 0.85 : 0;
  }
}
