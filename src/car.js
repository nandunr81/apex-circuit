// Vehicle dynamics: a planar two-track-ish model tuned to feel closer to a
// simulation than an arcade racer. Rear-wheel drive, load transfer, a
// Pacejka-style tyre curve, friction circle, gearbox and aero.
//
// Conventions: world Y up. Car forward = local +Z, left = local +X.
// heading h: forward vector = (sin h, cos h) in (x, z).

const G = 9.81;

export const CAR_SPECS = {
  m3gtr: {
    name: 'M3 GTR (E46)', file: 'assets/cars/m3gtr.glb',
    mass: 1350, cgHeight: 0.48, frontWeight: 0.52,
    torque: [[1000, 300], [3000, 380], [5000, 430], [6500, 420], [7800, 370], [8400, 330]],
    redline: 8300, idle: 950, gears: [3.3, 2.3, 1.75, 1.4, 1.17, 1.0], final: 3.62, reverse: 3.2,
    mu: 1.18, cda: 0.74, cla: 0.55, brake: 1.25, brakeBias: 0.62, steerLock: 0.52,
    paint: '#e8641c',
  },
  m3touring: {
    name: 'M3 CS Touring', file: 'assets/cars/m3touring.glb',
    mass: 1780, cgHeight: 0.52, frontWeight: 0.53,
    torque: [[1000, 350], [2700, 650], [5500, 650], [6250, 590], [7000, 520], [7300, 480]],
    redline: 7200, idle: 800, gears: [4.11, 2.65, 1.78, 1.36, 1.12, 0.9], final: 3.15, reverse: 3.5,
    mu: 1.12, cda: 0.75, cla: 0.25, brake: 1.15, brakeBias: 0.64, steerLock: 0.5,
    paint: '#1d4e8f',
  },
  ae86: {
    name: 'Trueno GT-Apex (AE86)', file: 'assets/cars/ae86.glb',
    mass: 960, cgHeight: 0.5, frontWeight: 0.53,
    torque: [[1000, 105], [3000, 135], [4800, 155], [6600, 145], [7600, 125], [8000, 110]],
    redline: 7700, idle: 850, gears: [3.59, 2.06, 1.38, 1.0, 0.86, 0.86], final: 4.3, reverse: 3.5,
    mu: 1.05, cda: 0.68, cla: 0.0, brake: 1.0, brakeBias: 0.6, steerLock: 0.55,
    paint: '#f2f2f2',
  },
};

function interp(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) if (x <= table[i][0]) {
    const [x0, y0] = table[i - 1], [x1, y1] = table[i];
    return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
  }
  return table.at(-1)[1];
}

// Simplified Pacejka "magic formula" normalised to peak 1.
function tyre(slip, B = 9, C = 1.65, E = 0.2) {
  const Bx = B * slip;
  return Math.sin(C * Math.atan(Bx - E * (Bx - Math.atan(Bx))));
}

export class Car {
  constructor(spec, geo) {
    this.spec = spec;
    // geometry from the model: wheel positions
    this.wheelR = geo.r; this.a = geo.zF; this.b = -geo.zR; // CG at z=0 of physics frame
    this.L = this.a + this.b; this.track = geo.track;
    // move CG according to weight distribution: distance from front axle = L*(1-frontWeight)
    const aW = this.L * (1 - spec.frontWeight);
    this.cgOffset = this.a - aW; // model z of the CG
    this.a = aW; this.b = this.L - aW;
    this.Iz = spec.mass * (this.L * this.L) * 0.42 + spec.mass * 0.3;
    this.reset(0, 0, 0);
  }

  reset(x, z, heading, y = 0) {
    this.x = x; this.z = z; this.y = y; this.h = heading;
    this.vx = 0; this.vy = 0; this.r = 0;            // local forward / left velocity, yaw rate
    this.ax = 0; this.ay = 0;                         // local accelerations (for load transfer & visuals)
    this.steer = 0; this.gear = 1; this.rpm = this.spec.idle; this.clutch = 1;
    this.shiftTimer = 0; this.wheelSpin = 0; this.wheelAngle = 0;
    this.slipFront = 0; this.slipRear = 0; this.wheelspin = 0; this.lockup = 0;
    this.surface = 1; this.wallHit = 0;
    if (this.tcs === undefined) this.tcs = true;
    if (this.abs === undefined) this.abs = true;
  }

  get speed() { return Math.hypot(this.vx, this.vy); }

  // input: { throttle 0..1, brake 0..1, steer -1..1 (left +), handbrake bool, shiftUp, shiftDown }
  step(dt, input, env) {
    const s = this.spec, m = s.mass;
    const speed = this.speed;
    const grip = s.mu * (env.gripScale ?? 1) * this.surface;

    // ---- steering: rate-limited, speed-sensitive lock ----
    const lock = s.steerLock / (1 + speed * speed / 900);
    const target = input.steer * lock;
    const rate = 2.2 * (Math.abs(target) < Math.abs(this.steer) ? 1.6 : 1);
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, target - this.steer));

    // ---- gearbox (automatic with manual override) ----
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    const wantReverse = input.brake > 0.1 && input.throttle < 0.05 && this.vx < 0.5 && this.gear >= 1 && speed < 0.8;
    if (wantReverse && this.gear === 1 && this._brakeHold > 0.35) this.gear = -1;
    this._brakeHold = (input.brake > 0.1 && speed < 0.8) ? (this._brakeHold || 0) + dt : 0;
    if (this.gear === -1 && input.throttle > 0.05 && this.vx > -0.5) this.gear = 1;
    if (this.gear > 0 && this.shiftTimer === 0) {
      if (input.shiftUp && this.gear < s.gears.length) { this.gear++; this.shiftTimer = 0.25; }
      else if (input.shiftDown && this.gear > 1) { this.gear--; this.shiftTimer = 0.25; }
      else if (!input.manual) {
        if (this.rpm > s.redline - 250 && this.gear < s.gears.length) { this.gear++; this.shiftTimer = 0.22; }
        else if (this.gear > 1) {
          const lower = this.wheelOmegaToRpm(this.vx / this.wheelR, this.gear - 1);
          if (lower < s.redline * 0.68) { this.gear--; this.shiftTimer = 0.22; }
        }
      }
    }

    // ---- engine ----
    const ratio = this.gear === -1 ? -s.reverse * s.final : s.gears[this.gear - 1] * s.final;
    const wheelRpm = Math.abs(this.vx) / this.wheelR * 60 / (2 * Math.PI);
    let rpm = Math.max(s.idle, wheelRpm * Math.abs(ratio));
    if (speed < 3 && input.throttle > 0) rpm = Math.max(rpm, s.idle + input.throttle * 3500 * (1 - speed / 3)); // clutch slip off the line
    this.rpm += (Math.min(rpm, s.redline + 200) - this.rpm) * Math.min(1, dt * 18);
    const limiter = this.rpm > s.redline ? 0 : 1;
    const shifting = this.shiftTimer > 0.1 ? 0.0 : 1;
    const torque = interp(s.torque, this.rpm) * input.throttle * limiter * shifting;
    let driveForce = torque * ratio * 0.88 / this.wheelR;
    // engine braking
    if (input.throttle < 0.05 && this.gear > 0 && this.vx > 1) driveForce -= (15 + this.rpm * 0.006) * Math.abs(ratio) / this.wheelR;

    // ---- aero ----
    const v2 = this.vx * this.vx;
    const drag = 0.5 * 1.225 * s.cda * v2 * Math.sign(this.vx) + 0.013 * m * G * Math.sign(this.vx) * Math.min(1, Math.abs(this.vx));
    const downforce = 0.5 * 1.225 * s.cla * v2;

    // ---- loads with longitudinal & lateral transfer ----
    const W = m * G + downforce;
    const dLong = m * this.ax * s.cgHeight / this.L;
    let Fzf = Math.max(200, W * this.b / this.L - dLong);
    let Fzr = Math.max(200, W * this.a / this.L + dLong);
    // lateral transfer reduces axle grip a bit (tyre load sensitivity)
    const latT = Math.min(0.45, Math.abs(m * this.ay * s.cgHeight / this.track) / W);
    // front axle carries more roll stiffness, so it loses more grip in corners (stable, mild understeer)
    const loadSensF = 1 - 0.3 * latT, loadSensR = 1 - 0.1 * latT;

    // ---- slip angles ----
    const vxs = Math.max(Math.abs(this.vx), 4) * Math.sign(this.vx || 1);
    const alphaF = Math.atan2(this.vy + this.a * this.r, Math.abs(vxs)) - this.steer * Math.sign(vxs);
    const alphaR = Math.atan2(this.vy - this.b * this.r, Math.abs(vxs));

    // ---- longitudinal forces ----
    let brakeF = input.brake * s.brake * m * G;
    let Fxf = 0, Fxr = driveForce;
    if (Math.abs(this.vx) > 0.3) {
      // electronic brake-force distribution: share braking by axle load, never more rear than the bias allows
      const sgn = Math.sign(this.vx);
      const rearShare = Math.min(1 - s.brakeBias, Fzr / (Fzf + Fzr) * 0.92);
      Fxf -= brakeF * (1 - rearShare) * sgn;
      Fxr -= brakeF * rearShare * sgn;
    } else if (input.brake > 0 && this.gear !== -1) { this.vx *= 0.8; this.vy *= 0.8; }
    if (input.handbrake) Fxr -= Math.sign(this.vx) * grip * Fzr * 0.9;

    const maxF = grip * Fzf * loadSensF, maxR = grip * Fzr * loadSensR * (s.rearGrip ?? 1.06) * (input.handbrake ? 0.55 : 1);
    // traction control: keep drive force under the grip limit, cut more as the rear slides
    this.tcsActive = false;
    if (this.tcs && Fxr > 0) {
      const lim = maxR * 0.9 * (1 - Math.min(0.7, Math.max(0, Math.abs(alphaR) - 0.05) * 5));
      if (Fxr > lim) { Fxr = lim; this.tcsActive = true; }
    }
    // friction circle: longitudinal use reduces lateral capacity
    this.lockup = Math.max(0, Math.abs(Fxf) / maxF - 1);
    // ABS: braking never exceeds ~92% of what the tyre can hold
    if (this.abs && Math.sign(Fxf) === -Math.sign(this.vx)) Fxf = Math.max(-maxF * 0.92, Math.min(maxF * 0.92, Fxf));
    if (this.abs && !input.handbrake && Math.sign(Fxr) === -Math.sign(this.vx)) Fxr = Math.max(-maxR * 0.85, Math.min(maxR * 0.85, Fxr));
    Fxf = Math.max(-maxF * 0.98, Math.min(maxF * 0.98, Fxf));
    this.wheelspin = Math.max(0, Math.abs(Fxr) / maxR - 1);
    Fxr = Math.max(-maxR * 0.98, Math.min(maxR * 0.98, Fxr));
    const latF = Math.sqrt(Math.max(0.05, 1 - (Fxf / maxF) ** 2));
    const latR = Math.sqrt(Math.max(0.05, 1 - (Fxr / maxR) ** 2)) * (this.wheelspin > 0 ? 0.85 : 1);

    // ---- lateral forces ----
    const Fyf = -maxF * latF * tyre(alphaF, 13, 1.4);
    const Fyr = -maxR * latR * tyre(alphaR, 15, 1.4);
    this.slipFront = alphaF; this.slipRear = alphaR;

    // ---- equations of motion (body frame) ----
    const cs = Math.cos(this.steer), sn = Math.sin(this.steer);
    const Fx = Fxr + Fxf * cs - Fyf * sn - drag;
    const Fy = Fyr + Fyf * cs + Fxf * sn;
    const Mz = this.a * (Fyf * cs + Fxf * sn) - this.b * Fyr;
    const slope = env.slope || 0;
    const axb = Fx / m - G * slope / Math.sqrt(1 + slope * slope), ayb = Fy / m;
    this.vx += (axb + this.vy * this.r) * dt;
    this.vy += (ayb - this.vx * this.r) * dt;
    this.r += Mz / this.Iz * dt;
    // low-speed stabilisation (tyre relaxation)
    if (speed < 3) { const k = Math.min(1, dt * (3 - speed) * 2); this.vy *= 1 - k; this.r *= 1 - k * (input.steer && Math.abs(this.vx) > 0.5 ? 0 : 1); }
    if (Math.abs(this.vx) < 0.05 && input.throttle === 0 && input.brake === 0) this.vx = 0;
    this.ax += (axb - this.ax) * Math.min(1, dt * 8);
    this.ay += (ayb - this.ay) * Math.min(1, dt * 8);

    // ---- integrate position ----
    const sh = Math.sin(this.h), ch = Math.cos(this.h);
    // forward = (sh, ch), left = (ch, -sh)
    this.x += (this.vx * sh + this.vy * ch) * dt;
    this.z += (this.vx * ch - this.vy * sh) * dt;
    this.h += this.r * dt;

    // ---- wheels (visual) ----
    this.wheelAngle += (this.vx / this.wheelR) * dt * (input.handbrake ? 0.2 : 1);
  }

  wheelOmegaToRpm(omega, gear) { return Math.abs(omega) * 60 / (2 * Math.PI) * this.spec.gears[gear - 1] * this.spec.final; }

  // World-space velocity.
  worldVel() { const sh = Math.sin(this.h), ch = Math.cos(this.h); return [this.vx * sh + this.vy * ch, this.vx * ch - this.vy * sh]; }
  setWorldVel(wx, wz) { const sh = Math.sin(this.h), ch = Math.cos(this.h); this.vx = wx * sh + wz * ch; this.vy = wx * ch - wz * sh; }
}
