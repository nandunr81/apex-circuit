// Simple driver: follows the centreline with pure pursuit and brakes for
// corners using a curvature-based speed profile. Used for testing now and
// as the base for AI opponents later.
export class Driver {
  constructor(track, car, skill = 1) {
    this.track = track; this.car = car; this.skill = skill; this.hint = 0; this.q = {};
    this.lineOffset = 0;
    // speed profile: v = sqrt(mu * g * R), then backward pass for braking distance
    const n = track.n, mu = car.spec.mu * 0.92 * skill;
    const v = new Float32Array(n);
    for (let i = 0; i < n; i++) { const k = Math.max(1e-4, Math.abs(track.curv[i])); v[i] = Math.min(85, Math.sqrt(mu * 9.81 / k)); }
    const decel = mu * 9.81 * 0.75;
    for (let pass = 0; pass < 2; pass++) for (let i = n - 1; i >= 0; i--) {
      const j = (i + 1) % n, d = track.dist[j] - track.dist[i] + (j === 0 ? track.length : 0);
      v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * decel * d));
    }
    this.vTarget = v;
  }
  control(out = {}) {
    const t = this.track, c = this.car, q = t.query(c.x, c.z, this.hint, this.q); this.hint = q.i;
    const speed = Math.max(0, c.vx);
    const look = Math.max(6, speed * 0.55);
    const j = (q.i + Math.round(look)) % t.n;
    const p = t.pts[j], nn = t.nor[j];
    const tx = p.x + nn.x * this.lineOffset, tz = p.z + nn.z * this.lineOffset;
    // target in car frame
    const dx = tx - c.x, dz = tz - c.z, sh = Math.sin(c.h), ch = Math.cos(c.h);
    const fwd = dx * sh + dz * ch, left = dx * ch - dz * sh;
    const curvature = 2 * left / (fwd * fwd + left * left);
    const L = c.L;
    let steer = Math.atan(curvature * L) / Math.max(0.05, c.spec.steerLock / (1 + speed * speed / 900));
    // counter-steer when the rear slides
    steer += c.slipRear * 1.0;
    out.steer = Math.max(-1, Math.min(1, steer));
    const vt = this.vTarget[(q.i + Math.round(speed * 0.25)) % t.n];
    const err = vt - speed;
    out.throttle = err > 0 ? Math.min(1, err * 0.35 + 0.2) : 0;
    out.brake = err < -1 ? Math.min(Math.abs(out.steer) > 0.5 ? 0.25 : 1, -err * 0.12) : 0;
    if (Math.abs(c.slipRear) > 0.12) out.throttle *= 0.4;
    out.handbrake = false; out.shiftUp = false; out.shiftDown = false; out.manual = false;
    return out;
  }
}
