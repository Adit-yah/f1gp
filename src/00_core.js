'use strict';
/* ============================================================
   00_core.js — shared utilities, input, config (integrator)
   INTEGRATION NOTES: none. Pure helpers + input. Loaded first.
   ============================================================ */
window.F1 = {};

F1.CONFIG = {
  TRACK_WIDTH: 13,
  SAMPLES: 1000,
  LAPS: 3,
  AI_COUNT: 5,
  FIXED_DT: 1 / 120,
  MAX_SUBSTEPS: 8,
};

F1.util = {
  clamp(v, a, b) { return v < a ? a : (v > b ? b : v); },
  lerp(a, b, t) { return a + (b - a) * t; },
  damp(a, b, lambda, dt) { return a + (b - a) * (1 - Math.exp(-lambda * dt)); },
  wrapAngle(a) {
    a = (a + Math.PI) % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    return a - Math.PI;
  },
  dampAngle(a, b, lambda, dt) {
    return a + F1.util.wrapAngle(b - a) * (1 - Math.exp(-lambda * dt));
  },
  moveTowards(a, b, maxDelta) {
    const d = b - a;
    return Math.abs(d) <= maxDelta ? b : a + Math.sign(d) * maxDelta;
  },
  smoothstep(t) { t = F1.util.clamp(t, 0, 1); return t * t * (3 - 2 * t); },
  remap(v, a, b, c, d) { return c + (d - c) * F1.util.clamp((v - a) / (b - a), 0, 1); },
  formatTime(sec, showPlus) {
    if (!isFinite(sec) || sec < 0 && !showPlus) return '--:--.---';
    const sign = sec < 0 ? '-' : (showPlus ? '+' : '');
    sec = Math.abs(sec);
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.floor((sec * 1000) % 1000);
    return sign + m + ':' + String(s).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
  },
};

F1.mulberry32 = function (seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/* Merge BufferGeometries (position/normal/uv[/color]) into one non-indexed geometry. */
F1.mergeGeometries = function (geoms) {
  const list = geoms.filter(g => g && g.attributes && g.attributes.position);
  if (!list.length) return new THREE.BufferGeometry();
  const nonIndexed = list.map(g => g.index ? g.toNonIndexed() : g);
  const has = name => nonIndexed.every(g => g.attributes[name]);
  const count = nonIndexed.reduce((n, g) => n + g.attributes.position.count, 0);
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'color']) {
    if (!has(name)) continue;
    const size = nonIndexed[0].attributes[name].itemSize;
    const arr = new Float32Array(count * size);
    let off = 0;
    for (const g of nonIndexed) {
      arr.set(g.attributes[name].array, off);
      off += g.attributes[name].array.length;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  return out;
};

/* Canvas texture helper. drawFn(ctx, w, h). */
F1.makeTexture = function (w, h, drawFn, opts = {}) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  drawFn(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (opts.srgb !== false) t.encoding = THREE.sRGBEncoding;
  if (opts.repeat) t.repeat.set(opts.repeat[0], opts.repeat[1]);
  t.anisotropy = opts.anisotropy || 4;
  return t;
};

F1.Input = class {
  constructor() {
    this.keys = new Set();
    this.pressed = new Set();
    this._capture = true;
    window.addEventListener('keydown', (e) => {
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (this._capture && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Enter'].includes(e.code)) {
        e.preventDefault();
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }
  down(code) { return this.keys.has(code); }
  clear() { this.keys.clear(); this.pressed.clear(); }
  consumePress(code) {
    if (this.pressed.has(code)) { this.pressed.delete(code); return true; }
    return false;
  }
  endFrame() { this.pressed.clear(); }
  get steer() {
    return ((this.down('ArrowRight') || this.down('KeyD')) ? 1 : 0)
         - ((this.down('ArrowLeft') || this.down('KeyA')) ? 1 : 0);
  }
  get throttle() { return (this.down('ArrowUp') || this.down('KeyW')) ? 1 : 0; }
  get brake() { return (this.down('ArrowDown') || this.down('KeyS')) ? 1 : 0; }
  get handbrake() { return this.down('Space') ? 1 : 0; }
};
