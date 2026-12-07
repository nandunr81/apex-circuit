// Keyboard input with smoothing so digital keys feel less twitchy.
const keys = new Set();
const pressed = new Set();
addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (!keys.has(e.code)) pressed.add(e.code);
  keys.add(e.code);
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

export const input = {
  throttle: 0, brake: 0, steer: 0, handbrake: false, shiftUp: false, shiftDown: false, manual: false,
  down: c => keys.has(c),
  // true once per key press
  hit(c) { if (pressed.has(c)) { pressed.delete(c); return true; } return false; },
  update(dt, speed = 0) {
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const dn = keys.has('ArrowDown') || keys.has('KeyS');
    const lf = keys.has('ArrowLeft') || keys.has('KeyA');
    const rt = keys.has('ArrowRight') || keys.has('KeyD');
    const ramp = (v, on, upRate, downRate) => on ? Math.min(1, v + upRate * dt) : Math.max(0, v - downRate * dt);
    this.throttle = ramp(this.throttle, up, 3.5, 6);
    this.brake = ramp(this.brake, dn, 4, 8);
    const target = (lf ? 1 : 0) - (rt ? 1 : 0);
    // steering returns to centre faster than it goes out; slower at speed
    const out = 3.2 / (1 + speed / 60), back = 5;
    if (target === 0) this.steer = Math.sign(this.steer) * Math.max(0, Math.abs(this.steer) - back * dt);
    else this.steer = Math.max(-1, Math.min(1, this.steer + Math.sign(target - this.steer) * Math.min(Math.abs(target - this.steer), (Math.sign(target) !== Math.sign(this.steer) ? back : out) * dt)));
    this.handbrake = keys.has('Space');
    if (this.hit('KeyM')) this.manual = !this.manual;
    this.shiftUp = this.hit('KeyE') || this.hit('ShiftRight');
    this.shiftDown = this.hit('KeyQ') || this.hit('ControlRight');
  },
};
