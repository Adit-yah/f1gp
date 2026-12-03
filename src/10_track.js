'use strict';
/* ============================================================
   10_track.js — circuit geometry + full environment
   INTEGRATION NOTES:
   Circuit "Grand Prix del Sole" (~4.3 km, clockwise on the map):
     0  Start/Finish — 800 m main straight (DRS 1)
     1  T1 "Curva Prima"      heavy-brake right, r≈80        (gravel outside)
     2  "Le Serpentine"       fast esses L-R-L               (T1 exit → salita)
     3  "La Salita"           uphill right sweepers, +10 m
     4  "Punto Cieco"         blind crest 10.4 m
     5  "Il Strappo"          kink right downhill
     6  "Hairpin del Sole"    slowest corner, tight right     (gravel outside)
     7  "Reto del Sud"        fast left-arc back sweeper (DRS 2)
     8  "Il Bacino"           dipping double-apex left −5 m  (gravel outside)
     9  "Il Girone"           long carousel right onto the straight (gravel outside)
   Elevation: −5.0 m … +10.4 m. Start line at sample s = 0 (just north of
   the carousel exit on the main straight). Grid slots are placed at
   s = L − 15 … (behind the line). groundInfo() surfaces: asphalt / curb /
   grass / gravel. wallLatAt(): width/2 + 4.5 (9.5 in gravel runoff zones).
   env.setStartLights(-1..5) drives the gantry emissive pods.
   NOTE for integrator: set F1.buildEnvironment._renderer = renderer BEFORE
   calling F1.buildEnvironment(scene, track) (needed for the PMREM env map).
   ============================================================ */
(function () {

  /* ---------------- circuit control points (x, z, y) ---------------- */
  F1.TRACK_POINTS = [
    [-480, -20, 0.0],   // 0 start line area (straight begins after carousel)
    [-480, 150, 0.3],
    [-480, 290, 1.0],   // braking zone for T1
    [-462, 375, 1.6],
    [-388, 443, 2.1],   // T1 apex (right)
    [-280, 462, 2.4],   // T1 exit
    [-172, 474, 2.8],   // esses
    [-72, 522, 3.2],
    [28, 505, 3.6],
    [118, 455, 4.0],
    [215, 486, 3.4],    // esses out
    [330, 508, 4.4],    // salita
    [422, 470, 6.4],
    [490, 405, 8.8],
    [537, 322, 10.4],   // blind crest
    [549, 230, 9.2],
    [588, 143, 7.6],    // kink right
    [598, 72, 7.0],     // hairpin approach (brake)
    [585, 8, 6.4],
    [558, -22, 6.1],    // hairpin apex
    [524, -36, 5.8],    // exit
    [430, -52, 5.0],    // back sweeper (fast left arc)
    [300, -95, 3.9],
    [172, -133, 2.8],
    [45, -165, 1.7],
    [-85, -196, 0.6],   // bacino entry
    [-192, -252, -0.8],
    [-282, -330, -2.6], // apex 2
    [-338, -425, -5.0], // exit heading south
    [-355, -505, -4.2], // carousel entry
    [-378, -551, -3.0],
    [-421, -566, -1.6], // carousel bottom
    [-464, -551, -0.4],
    [-482, -505, 0.6],  // carousel exit heading north
    [-480, -300, 0.35],
    [-480, -160, 0.1],
  ].map(p => ({ x: p[0], z: p[1], y: p[2] }));

  const UP = new THREE.Vector3(0, 1, 0);
  const tmpV1 = new THREE.Vector3(), tmpV2 = new THREE.Vector3(), tmpV3 = new THREE.Vector3();

  /* ---------------- Track ---------------- */
  F1.Track = class Track {
    constructor(points, samples) {
      samples = samples || F1.CONFIG.SAMPLES;
      this.samples = samples;
      this.width = F1.CONFIG.TRACK_WIDTH;
      const cps = points.map(p => new THREE.Vector3(p.x, p.y, p.z));
      const curve = new THREE.CatmullRomCurve3(cps, true, 'catmullrom', 0.5);

      // uniform arc-length sampling (getSpacedPoints returns samples+1, last == first)
      const pts = curve.getSpacedPoints(samples);
      this.points = [];
      for (let i = 0; i < samples; i++) this.points.push(pts[i].clone());
      this.ds = curve.getLength() / samples;
      this.length = this.ds * samples;

      this.tangents = [];
      this.normals = [];
      this.s = [];
      for (let i = 0; i < samples; i++) {
        const t = curve.getTangentAt(i / samples).setY(0).normalize();
        this.tangents.push(t);
        this.normals.push(new THREE.Vector3().crossVectors(UP, t).normalize());
        this.s.push(i * this.ds);
      }

      // signed curvature = d(yaw)/ds, smoothed
      const yaw = this.tangents.map(t => Math.atan2(t.x, t.z));
      const raw = [];
      for (let i = 0; i < samples; i++) {
        const a = yaw[(i + 1) % samples] - yaw[(i - 1 + samples) % samples];
        raw.push(F1.util.wrapAngle(a) / (2 * this.ds));
      }
      this.curvature = smoothArray(raw, 4);

      // curb zones: |curvature| above threshold, dilated
      this.curbZone = new Uint8Array(samples);
      const thr = 0.0065;
      const flag = [];
      for (let i = 0; i < samples; i++) flag.push(Math.abs(this.curvature[i]) > thr ? 1 : 0);
      for (let i = 0; i < samples; i++) {
        let f = 0;
        for (let k = -18; k <= 6; k++) f = Math.max(f, flag[(i + k + samples) % samples]);
        this.curbZone[i] = f;
      }

      // gravel runoff zones: s-ranges outside key corners (world anchors → s).
      // curvature > 0 = right turn; the runoff (outside) is the opposite side.
      this.gravelZones = [];
      const anchors = [[-388, 443], [558, -22], [-421, -566], [-238, -290]];
      for (const a of anchors) {
        const i = this.coarseNearestIndex(a[0], a[1]);
        const sC = i * this.ds;
        const sgn = Math.sign(this.curvature[i]);
        this.gravelZones.push({ s0: sC - 85, s1: sC + 85, side: sgn !== 0 ? -sgn : 1 });
      }

      // grid slots: staggered, pole 15 m before the line
      this.gridSlots = [];
      for (let g = 0; g < 6; g++) {
        const sg = this.length - 15 - Math.floor(g / 2) * 11.5;
        const side = (g % 2 === 0) ? -1 : 1; // pole on the left
        const info = this.sampleAt(sg);
        const pos = tmpV1.copy(info.pos).addScaledVector(info.normal, side * 2.1).clone();
        this.gridSlots.push({ pos, yaw: Math.atan2(info.tangent.x, info.tangent.z), s: sg });
      }
    }

    wrap(i) { return ((i % this.samples) + this.samples) % this.samples; }

    coarseNearestIndex(x, z) {
      let best = 0, bd = Infinity;
      for (let i = 0; i < this.samples; i += 4) {
        const p = this.points[i];
        const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
        if (d < bd) { bd = d; best = i; }
      }
      return best;
    }

    sampleAt(sMeters) {
      const L = this.length;
      let s = sMeters % L; if (s < 0) s += L;
      const f = s / this.ds;
      const i0 = Math.floor(f) % this.samples;
      const i1 = this.wrap(i0 + 1);
      const t = f - Math.floor(f);
      const pos = tmpV1.copy(this.points[i0]).lerp(this.points[i1], t).clone();
      const tan = tmpV2.copy(this.tangents[i0]).lerp(this.tangents[i1], t).normalize().clone();
      const nor = tmpV3.crossVectors(UP, tan).normalize().clone();
      const cur = this.curvature[i0] + (this.curvature[i1] - this.curvature[i0]) * t;
      return { pos, tangent: tan, normal: nor, curvature: cur, i: i0 };
    }

    posAt(s, lat, out) {
      const info = this.sampleAt(s);
      out = out || new THREE.Vector3();
      out.copy(info.pos).addScaledVector(info.normal, lat);
      return out;
    }

    /* fast nearest-point query with hint; forward optional for headingDot */
    nearest(pos, hint, forward) {
      const N = this.samples;
      let bestI = -1, bestD = Infinity;
      const scan = (from, to, step) => {
        for (let k = from; k <= to; k += step) {
          const i = this.wrap(k);
          const p = this.points[i];
          const d = (p.x - pos.x) * (p.x - pos.x) + (p.z - pos.z) * (p.z - pos.z);
          if (d < bestD) { bestD = d; bestI = i; }
        }
      };
      if (hint != null && hint >= 0) {
        scan(hint - 45, hint + 45, 1);
        if (bestD > 900) { bestD = Infinity; bestI = -1; scan(0, N - 1, 8); scan(bestI - 10, bestI + 10, 1); }
      } else {
        scan(0, N - 1, 8);
        scan(bestI - 10, bestI + 10, 1);
      }
      const p = this.points[bestI];
      const tan = this.tangents[bestI], nor = this.normals[bestI];
      const dx = pos.x - p.x, dz = pos.z - p.z;
      const along = dx * tan.x + dz * tan.z;
      const lat = dx * nor.x + dz * nor.z;
      let headingDot = 1;
      if (forward) headingDot = forward.x * tan.x + forward.z * tan.z;
      return {
        i: bestI,
        s: (this.s[bestI] + along + this.length) % this.length,
        lat,
        headingDot,
        hint: bestI,
      };
    }

    wallLatAt(s, lat) {
      const inGravel = this.gravelZones.some(z => inRange(s, z.s0, z.s1, this.length)
        && (lat == null || lat * z.side > this.width / 2));
      return this.width / 2 + (inGravel ? 9.5 : 4.5);
    }

    groundInfo(s, lat) {
      const N = this.samples;
      // floor + matching frac: round() with a floor fraction interpolates the
      // wrong segment half the time — a height step every ds meters (felt as
      // constant bumping on gradients)
      let f = (s / this.ds) % N; if (f < 0) f += N;
      const si = Math.floor(f) % N;
      const i1 = this.wrap(si + 1);
      const frac = f - Math.floor(f);
      const half = this.width / 2;
      const aLat = Math.abs(lat);
      const y = this.points[si].y + (this.points[i1].y - this.points[si].y) * frac;
      if (aLat <= half) return { surface: 'asphalt', grip: 1.0, height: y + 0.05, rumble: 0 };
      if (aLat <= half + 1.35 && this.curbZone[si]) return { surface: 'curb', grip: 0.92, height: y + 0.075, rumble: 1 };
      if (this.gravelZones.some(z => inRange(s, z.s0, z.s1, this.length) && lat * z.side > half)) {
        return { surface: 'gravel', grip: 0.45, height: y - 0.05, rumble: 0 };
      }
      return { surface: 'grass', grip: 0.52, height: y - 0.09, rumble: 0 };
    }
  };

  function inRange(s, a, b, L) {
    let x = s; const c = (a + b) / 2;
    if (c < 0 || c > L) x = (x + L) % L;
    return x >= Math.min(a, b) && x <= Math.max(a, b);
  }

  function smoothArray(arr, halfWin) {
    const out = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      let sum = 0, n = 0;
      for (let k = -halfWin; k <= halfWin; k++) {
        const j = ((i + k) % arr.length + arr.length) % arr.length;
        sum += arr[j]; n++;
      }
      out[i] = sum / n;
    }
    return Array.from(out);
  }

  /* =================================================================
     ENVIRONMENT
     ================================================================= */
  F1.buildEnvironment = function (scene, track) {
    const rng = F1.mulberry32(20260816);
    const L = track.length, ds = track.ds, N = track.samples;
    const env = { sun: null, minimap: { pts: [] } };

    // ---- sun / lights / fog ----
    const sunDir = new THREE.Vector3(-0.62, 0.42, 0.30).normalize(); // low warm sun from the west
    const sun = new THREE.DirectionalLight(0xffd39a, 1.35);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -150; sun.shadow.camera.right = 150;
    sun.shadow.camera.top = 150; sun.shadow.camera.bottom = -150;
    sun.shadow.camera.near = 100; sun.shadow.camera.far = 700;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    scene.add(sun); scene.add(sun.target);
    scene.add(new THREE.HemisphereLight(0x8397c9, 0x5e573f, 0.42));
    env.sun = sun;
    env.updateSun = function (p) {
      const sx = Math.round(p.x / 2) * 2, sz = Math.round(p.z / 2) * 2;
      sun.position.set(sx + sunDir.x * 380, sunDir.y * 380, sz + sunDir.z * 380);
      sun.target.position.set(sx, 0, sz);
      sun.target.updateMatrixWorld();
    };

    scene.fog = new THREE.Fog(0xb98c68, 300, 2800);

    // ---- sky dome ----
    // Default: canvas-gradient texture on MeshBasicMaterial (cannot fail).
    // The fancier shader sky + PMREM path is behind ?fancy=1.
    const fancy = /[?&]fancy=1/.test(location.search);
    const skyGeo = new THREE.SphereGeometry(2400, 32, 18);
    let skyMat;
    if (fancy) {
      skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: { sunDir: { value: sunDir } },
        vertexShader: `
          varying vec3 vDir;
          void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `
          varying vec3 vDir; uniform vec3 sunDir;
          void main(){
            float h = clamp(vDir.y, 0.0, 1.0);
            vec3 zen = vec3(0.13, 0.27, 0.55);
            vec3 hor = vec3(0.98, 0.78, 0.55);
            vec3 col = mix(hor, zen, pow(h, 0.55));
            float sd = max(dot(normalize(vDir), normalize(sunDir)), 0.0);
            col += vec3(1.0, 0.85, 0.6) * pow(sd, 90.0) * 1.2;
            col += vec3(1.0, 0.7, 0.42) * pow(sd, 7.0) * 0.35;
            float band = exp(-abs(vDir.y - 0.02) * 22.0);
            col += vec3(0.9, 0.55, 0.3) * band * (0.25 + 0.4 * pow(sd, 3.0));
            gl_FragColor = vec4(col, 1.0);
          }`,
      });
    } else {
      const sunX = 0.5 + Math.atan2(sunDir.x, sunDir.z) / (Math.PI * 2);
      const skyTex = F1.makeTexture(2048, 1024, (c, w, h) => {
        const g = c.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0.00, '#0b1b3d');   // deep zenith blue
        g.addColorStop(0.22, '#213d73');
        g.addColorStop(0.45, '#526b9e');
        g.addColorStop(0.62, '#8f6f98');   // violet-pink transition
        g.addColorStop(0.72, '#c27d74');
        g.addColorStop(0.82, '#df9a63');
        g.addColorStop(0.90, '#efb978');   // golden horizon
        g.addColorStop(1.00, '#b97f5c');
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);

        // Warm haze sits low on the dome and keeps the horizon luminous.
        const band = c.createLinearGradient(0, h * 0.66, 0, h * 0.94);
        band.addColorStop(0, 'rgba(255,150,100,0)');
        band.addColorStop(0.48, 'rgba(255,166,112,0.30)');
        band.addColorStop(1, 'rgba(255,205,150,0)');
        c.fillStyle = band;
        c.fillRect(0, 0, w, h);

        const sx = w * sunX, sy = h * 0.755;
        const wide = c.createRadialGradient(sx, sy, 8, sx, sy, w * 0.58);
        wide.addColorStop(0, 'rgba(255,178,110,0.38)');
        wide.addColorStop(0.45, 'rgba(255,150,95,0.14)');
        wide.addColorStop(1, 'rgba(255,150,95,0)');
        c.fillStyle = wide;
        c.fillRect(0, 0, w, h);

        // Layered bloom plus a compact sun disc reads cleanly at track level.
        for (const [r, col] of [[340, 'rgba(255,140,85,0.16)'], [190, 'rgba(255,170,105,0.26)'], [92, 'rgba(255,215,160,0.58)'], [34, 'rgba(255,244,214,0.92)']]) {
          const rg = c.createRadialGradient(sx, sy, 1, sx, sy, r);
          rg.addColorStop(0, col);
          rg.addColorStop(1, 'rgba(255,235,205,0)');
          c.fillStyle = rg;
          c.beginPath(); c.arc(sx, sy, r, 0, 7); c.fill();
        }
        const disc = c.createRadialGradient(sx, sy, 0, sx, sy, 18);
        disc.addColorStop(0, 'rgba(255,255,248,1)');
        disc.addColorStop(0.55, 'rgba(255,249,225,0.98)');
        disc.addColorStop(1, 'rgba(255,232,185,0)');
        c.fillStyle = disc;
        c.beginPath(); c.arc(sx, sy, 18, 0, 7); c.fill();

        // Thin curved cirrus veils; softer and less oval than the old clouds.
        c.save();
        c.filter = 'blur(1.2px)';
        for (let i = 0; i < 24; i++) {
          const y = h * (0.06 + rng() * 0.46);
          const x = rng() * w, len = 130 + rng() * 330;
          const cg = c.createLinearGradient(x - len / 2, y, x + len / 2, y);
          cg.addColorStop(0, 'rgba(255,240,228,0)');
          cg.addColorStop(0.5, `rgba(255,240,228,${0.05 + rng() * 0.10})`);
          cg.addColorStop(1, 'rgba(255,240,228,0)');
          c.strokeStyle = cg; c.lineWidth = 1.5 + rng() * 3.5;
          c.beginPath();
          c.moveTo(x - len / 2, y);
          c.bezierCurveTo(x - len * 0.15, y - 8 - rng() * 10, x + len * 0.18, y + 6 + rng() * 8, x + len / 2, y - 2);
          c.stroke();
        }
        c.restore();

        // Very light dithering prevents visible bands in the smooth gradient.
        for (let i = 0; i < 5000; i++) {
          c.fillStyle = i % 2 ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.018)';
          c.fillRect(rng() * w, rng() * h, 1, 1);
        }
      }, { srgb: true, anisotropy: 4 });
      skyTex.wrapS = THREE.RepeatWrapping;
      skyMat = new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false, depthWrite: false });
    }
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.frustumCulled = false;
    scene.add(sky);

    // sun glow sprite
    const glowTex = F1.makeTexture(128, 128, (c, w, h) => {
      const g = c.createRadialGradient(64, 64, 2, 64, 64, 64);
      g.addColorStop(0, 'rgba(255,240,210,1)');
      g.addColorStop(0.25, 'rgba(255,210,150,0.55)');
      g.addColorStop(1, 'rgba(255,190,120,0)');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    }, { srgb: true });
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    glow.position.copy(sunDir).multiplyScalar(2100);
    glow.scale.set(1250, 1250, 1);
    scene.add(glow);

    // clouds — fat soft cumulus (lit tops, warm-shaded undersides) + cirrus
    const cloudTex = F1.makeTexture(512, 256, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      // base deck: wide overlapping puffs (darker warm underside)
      for (let i = 0; i < 46; i++) {
        const x = 40 + rng() * (w - 80), y = h * 0.62 + rng() * h * 0.22;
        const r = 26 + rng() * 46;
        const g = c.createRadialGradient(x, y, 1, x, y, r);
        g.addColorStop(0, 'rgba(238,204,188,0.30)');
        g.addColorStop(1, 'rgba(238,204,188,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      }
      // upper mounds: bright white, built upward
      for (let i = 0; i < 40; i++) {
        const x = 40 + rng() * (w - 80), y = h * 0.38 + rng() * h * 0.26;
        const r = 20 + rng() * 40;
        const g = c.createRadialGradient(x, y - r * 0.2, 1, x, y, r);
        g.addColorStop(0, 'rgba(255,246,240,0.42)');
        g.addColorStop(1, 'rgba(255,246,240,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      }
      // crown highlights (sun-kissed tops)
      for (let i = 0; i < 16; i++) {
        const x = 60 + rng() * (w - 120), y = h * 0.30 + rng() * h * 0.16;
        const r = 14 + rng() * 22;
        const g = c.createRadialGradient(x, y, 1, x, y, r);
        g.addColorStop(0, 'rgba(255,252,248,0.55)');
        g.addColorStop(1, 'rgba(255,252,248,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      }
    }, { srgb: true });
    const cirrusTex = F1.makeTexture(512, 128, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      for (let i = 0; i < 20; i++) {
        const y = h * (0.25 + rng() * 0.5);
        const lw = 60 + rng() * 300;
        const g = c.createLinearGradient(w / 2 - lw / 2, y, w / 2 + lw / 2, y);
        g.addColorStop(0, 'rgba(255,240,228,0)');
        g.addColorStop(0.5, `rgba(255,240,228,${0.16 + rng() * 0.16})`);
        g.addColorStop(1, 'rgba(255,240,228,0)');
        c.strokeStyle = g; c.lineWidth = 2 + rng() * 5;
        c.beginPath();
        c.moveTo(w / 2 - lw / 2, y + (rng() - 0.5) * 10);
        c.quadraticCurveTo(w / 2, y + (rng() - 0.5) * 18, w / 2 + lw / 2, y + (rng() - 0.5) * 10);
        c.stroke();
      }
    }, { srgb: true });
    for (let i = 0; i < 18; i++) { // big cumulus
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, fog: false, opacity: 0.62 + rng() * 0.3 }));
      const a = rng() * Math.PI * 2, r = 900 + rng() * 1700;
      sp.position.set(Math.cos(a) * r, 300 + rng() * 220, Math.sin(a) * r);
      const s = 460 + rng() * 620;
      sp.scale.set(s, s * (0.42 + rng() * 0.18), 1);
      scene.add(sp);
    }
    for (let i = 0; i < 10; i++) { // thin high veils
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: cirrusTex, transparent: true, depthWrite: false, fog: false, opacity: 0.4 + rng() * 0.35 }));
      const a = rng() * Math.PI * 2, r = 1200 + rng() * 1400;
      sp.position.set(Math.cos(a) * r, 480 + rng() * 260, Math.sin(a) * r);
      const s = 900 + rng() * 900;
      sp.scale.set(s, s * (0.16 + rng() * 0.1), 1);
      scene.add(sp);
    }

    // ---- PMREM environment for reflections (fancy path only) ----
    try {
      if (!fancy) throw new Error('pmrem disabled by default');
      const pmrem = new THREE.PMREMGenerator(F1.buildEnvironment._renderer);
      const envScene = new THREE.Scene();
      envScene.add(new THREE.Mesh(new THREE.SphereGeometry(60, 24, 12), skyMat));
      const ground = new THREE.Mesh(new THREE.SphereGeometry(55, 8, 4, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0x6f6250, side: THREE.BackSide }));
      envScene.add(ground);
      scene.environment = pmrem.fromScene(envScene, 0.04).texture;
      pmrem.dispose();
    } catch (e) { /* reflections optional */ }

    // ---- terrain ----
    const grassTex = F1.makeTexture(512, 512, (c, w, h) => {
      // muted olive-green base — saturation stays LOW so the warm sun/hemi
      // light provides the golden-hour color (research: #4a8b4d..#698155 band)
      c.fillStyle = '#3f5733'; c.fillRect(0, 0, w, h);
      // subtle value-only meadow patches (±8%), no hue jumps
      for (let i = 0; i < 70; i++) {
        const x = rng() * w, y = rng() * h, r = 30 + rng() * 80;
        const g = c.createRadialGradient(x, y, 1, x, y, r);
        const light = rng() < 0.5;
        g.addColorStop(0, light ? 'rgba(122,140,86,0.16)' : 'rgba(70,88,52,0.18)');
        g.addColorStop(1, light ? 'rgba(122,140,86,0)' : 'rgba(70,88,52,0)');
        c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
      }
      // fine grass speckle, low contrast
      for (let i = 0; i < 9000; i++) {
        const v = rng();
        c.fillStyle = v < 0.45 ? 'rgba(74,94,56,0.5)' : (v < 0.82 ? 'rgba(102,120,70,0.45)' : 'rgba(132,142,88,0.38)');
        c.fillRect(rng() * w, rng() * h, 2 + rng() * 3, 2 + rng() * 3);
      }
      // sparse sun-catching dry blades
      for (let i = 0; i < 900; i++) {
        c.fillStyle = 'rgba(168,168,110,0.30)';
        c.fillRect(rng() * w, rng() * h, 1 + rng() * 2, 2 + rng() * 2);
      }
    }, { repeat: [280, 280], anisotropy: 8 });
    // ---- terrain: dense grid so vertices exist near the track to shape the
    // corridor correctly (a CircleGeometry fan has no interior vertices and
    // its giant triangles slice through the track plane — grass over asphalt).
    const terrainHeight = (x, z) => {
      // nearest centerline sample (coarse), then exact projection onto the two
      // adjacent segments so distance and elevation follow grades precisely
      let bd = Infinity, bi = 0;
      for (let j = 0; j < N; j += 2) {
        const p = track.points[j];
        const d = (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z);
        if (d < bd) { bd = d; bi = j; }
      }
      let dist = Math.sqrt(bd), by = track.points[bi].y;
      for (const off of [0, -1]) {
        const a = track.points[(bi + off + N) % N], b = track.points[(bi + off + 1) % N];
        const abx = b.x - a.x, abz = b.z - a.z;
        const len2 = abx * abx + abz * abz;
        if (len2 < 1e-6) continue;
        let t = ((x - a.x) * abx + (z - a.z) * abz) / len2;
        t = Math.max(0, Math.min(1, t));
        const px = a.x + abx * t, pz = a.z + abz * t;
        const dd = Math.hypot(x - px, z - pz);
        if (dd < dist) { dist = dd; by = a.y + (b.y - a.y) * t; }
      }
      if (dist < 10) return by - 0.45;             // carve under ribbon + curbs
      if (dist < 70) return by - 0.10;             // flat shoulder following track
      const n = Math.sin(x * 0.011) * Math.cos(z * 0.009) + 0.5 * Math.sin(x * 0.031 + 2) * Math.sin(z * 0.027);
      const fade = F1.util.clamp((dist - 70) / 160, 0, 1);
      // gentle distant rise only — a tall rise reads as a grass wall over the track
      const rise = F1.util.smoothstep((dist - 500) / 1400) * 10;
      return by - 0.10 + n * 2.2 * fade + rise;
    };
    const terraGeo = new THREE.PlaneGeometry(6000, 6000, 120, 120);
    terraGeo.rotateX(-Math.PI / 2);
    const tpos = terraGeo.attributes.position;
    for (let i = 0; i < tpos.count; i++) {
      tpos.setY(i, terrainHeight(tpos.getX(i), tpos.getZ(i)));
    }
    terraGeo.computeVertexNormals();
    const terrain = new THREE.Mesh(terraGeo, new THREE.MeshStandardMaterial({
      map: grassTex, color: 0xa8a58c, roughness: 1, metalness: 0,
    }));
    terrain.receiveShadow = true;
    scene.add(terrain);

    // ---- track ribbon (vertex-colored rubber groove) ----
    const COLS = 10;
    const trackPos = new Float32Array(N * COLS * 3), trackUV = new Float32Array(N * COLS * 2);
    const trackCol = new Float32Array(N * COLS * 3), trackIdx = [];
    for (let i = 0; i < N; i++) {
      const p = track.points[i], nrm = track.normals[i];
      const grooveLat = F1.util.clamp(track.curvature[i] * 2600, -3.6, 3.6);
      for (let cIdx = 0; cIdx < COLS; cIdx++) {
        const u = cIdx / (COLS - 1);
        const lat = (u - 0.5) * track.width;
        const k = (i * COLS + cIdx) * 3;
        trackPos[k] = p.x + nrm.x * lat;
        trackPos[k + 1] = p.y + 0.05;
        trackPos[k + 2] = p.z + nrm.z * lat;
        trackUV[(i * COLS + cIdx) * 2] = u;
        trackUV[(i * COLS + cIdx) * 2 + 1] = track.s[i] / 3;
        const groove = 1 - 0.34 * Math.exp(-Math.pow((lat - grooveLat) / 2.0, 2));
        const edgeDirt = 1 - 0.10 * Math.exp(-Math.pow((Math.abs(lat) - track.width / 2 + 1.2) / 1.0, 2));
        const shade = groove * edgeDirt;
        trackCol[k] = shade; trackCol[k + 1] = shade; trackCol[k + 2] = shade;
      }
      if (i < N - 1) for (let cIdx = 0; cIdx < COLS - 1; cIdx++) {
        const a = i * COLS + cIdx, b = (i + 1) * COLS + cIdx;
        trackIdx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    // close the loop
    for (let cIdx = 0; cIdx < COLS - 1; cIdx++) {
      const a = (N - 1) * COLS + cIdx, b = cIdx;
      trackIdx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.BufferAttribute(trackPos, 3));
    tGeo.setAttribute('uv', new THREE.BufferAttribute(trackUV, 2));
    tGeo.setAttribute('color', new THREE.BufferAttribute(trackCol, 3));
    tGeo.setIndex(trackIdx);
    tGeo.computeVertexNormals();
    const asphaltTex = F1.makeTexture(512, 512, (c, w, h) => {
      c.fillStyle = '#303236'; c.fillRect(0, 0, w, h);
      for (let i = 0; i < 16000; i++) {
        const v = 0.2 + rng() * 0.62;
        c.fillStyle = `rgba(${v * 255 | 0},${v * 255 | 0},${v * 255 | 0},0.65)`;
        c.fillRect(rng() * w, rng() * h, 1 + rng() * 2, 1 + rng() * 2);
      }
      for (let i = 0; i < 30; i++) { // patches
        c.fillStyle = `rgba(26,26,29,${0.10 + rng() * 0.12})`;
        c.beginPath(); c.arc(rng() * w, rng() * h, 18 + rng() * 46, 0, 7); c.fill();
      }
      for (let i = 0; i < 18; i++) { // faint tire-wear striping along travel
        c.fillStyle = `rgba(18,18,20,${0.05 + rng() * 0.06})`;
        c.fillRect(40 + rng() * (w - 80), rng() * h, 26 + rng() * 40, 60 + rng() * 140);
      }
      // edge lines (u spans track width; clamp wrapS)
      c.fillStyle = '#e8e8e4';
      c.fillRect(0, 0, 7, h); c.fillRect(w - 7, 0, 7, h);
    }, { srgb: true, anisotropy: 8 });
    asphaltTex.wrapS = THREE.ClampToEdgeWrapping;
    const trackMesh = new THREE.Mesh(tGeo, new THREE.MeshStandardMaterial({
      map: asphaltTex, vertexColors: true, roughness: 0.96, metalness: 0,
    }));
    trackMesh.receiveShadow = true;
    scene.add(trackMesh);

    // ---- curbs ----
    const curbTex = F1.makeTexture(64, 64, (c, w, h) => {
      c.fillStyle = '#d43a2f'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#f2f0ea'; c.fillRect(0, 0, w, h / 2);
    }, { repeat: [1, 1], anisotropy: 4 });
    const curbGeos = [];
    const addCurbStrip = (side) => {
      let run = [];
      const flush = (run) => {
        if (run.length < 3) return;
        const pos = [], uv = [], idx = [];
        run.forEach((i, ri) => {
          const p = track.points[i], nrm = track.normals[i];
          const l0 = side * (track.width / 2 - 0.05), l1 = side * (track.width / 2 + 1.25);
          pos.push(p.x + nrm.x * l0, p.y + 0.075, p.z + nrm.z * l0);
          pos.push(p.x + nrm.x * l1, p.y + 0.10, p.z + nrm.z * l1);
          uv.push(0, track.s[i] / 4, 1, track.s[i] / 4);
          if (ri < run.length - 1) {
            const a = ri * 2, b = (ri + 1) * 2;
            if (side > 0) idx.push(a, b, a + 1, a + 1, b, b + 1);
            else idx.push(a, a + 1, b, a + 1, b + 1, b);
          }
        });
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        g.setIndex(idx); g.computeVertexNormals();
        curbGeos.push(g);
      };
      for (let i = 0; i < N; i++) {
        if (track.curbZone[i]) run.push(i);
        else { flush(run); run = []; }
      }
      flush(run);
    };
    addCurbStrip(1); addCurbStrip(-1);
    if (curbGeos.length) {
      const curbMesh = new THREE.Mesh(F1.mergeGeometries(curbGeos),
        new THREE.MeshStandardMaterial({ map: curbTex, roughness: 0.8 }));
      curbMesh.receiveShadow = true;
      scene.add(curbMesh);
    }

    // ---- start/finish line + grid boxes (decals) ----
    const decalMat = new THREE.MeshBasicMaterial({ color: 0xf5f5f2, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const checkTex = F1.makeTexture(128, 32, (c, w, h) => {
      for (let x = 0; x < 8; x++) for (let y = 0; y < 2; y++) {
        c.fillStyle = (x + y) % 2 ? '#111' : '#f5f5f2';
        c.fillRect(x * 16, y * 16, 16, 16);
      }
    }, { srgb: true });
    const lineInfo = track.sampleAt(0);
    const lineMesh = new THREE.Mesh(new THREE.PlaneGeometry(track.width, 1.6),
      new THREE.MeshBasicMaterial({ map: checkTex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    lineMesh.rotation.x = -Math.PI / 2;
    lineMesh.rotation.z = -Math.atan2(lineInfo.tangent.x, lineInfo.tangent.z);
    lineMesh.position.copy(lineInfo.pos); lineMesh.position.y += 0.065;
    scene.add(lineMesh);
    // grid slots: thin F1-style line brackets (no filled slabs)
    {
      const lineMat = new THREE.MeshBasicMaterial({ color: 0xf2f0e4, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      const lineGeos = [];
      const addLine = (w, l, x, z, yaw) => {
        const g = new THREE.BoxGeometry(w, 0.02, l);
        const m = new THREE.Matrix4().makeRotationY(yaw);
        g.applyMatrix4(m);
        g.translate(x, 0.015, z);
        lineGeos.push(g);
      };
      track.gridSlots.forEach(slot => {
        const s = Math.sin(slot.yaw), c = Math.cos(slot.yaw);
        const local = (lx, lz) => ({ x: slot.pos.x + c * lx + s * lz, z: slot.pos.z - s * lx + c * lz });
        // two side rails + front bar (car faces +Z local)
        let p = local(1.15, 0); addLine(0.09, 3.0, p.x, p.z, slot.yaw);
        p = local(-1.15, 0); addLine(0.09, 3.0, p.x, p.z, slot.yaw);
        p = local(0, -1.5); addLine(2.4, 0.09, p.x, p.z, slot.yaw);
      });
      const gridMesh = new THREE.Mesh(F1.mergeGeometries(lineGeos), lineMat);
      scene.add(gridMesh);
      void decalMat;
    }

    // ---- gravel beds ----
    const gravelTex = F1.makeTexture(256, 256, (c, w, h) => {
      c.fillStyle = '#c8b088'; c.fillRect(0, 0, w, h);
      for (let i = 0; i < 5200; i++) {
        const v = 160 + rng() * 90;
        c.fillStyle = `rgba(${v | 0},${(v * 0.92) | 0},${(v * 0.72) | 0},0.75)`;
        c.fillRect(rng() * w, rng() * h, 2 + rng() * 2.5, 2 + rng() * 2.5);
      }
    }, { repeat: [6, 26], anisotropy: 4 });
    const gravelMat = new THREE.MeshStandardMaterial({ map: gravelTex, roughness: 1, side: THREE.DoubleSide });
    for (const zone of track.gravelZones) {
      const pos = [], uvA = [], idx = [];
      const steps = Math.round((zone.s1 - zone.s0) / ds);
      for (let k = 0; k <= steps; k++) {
        const s = zone.s0 + k * ds;
        const info = track.sampleAt(s);
        const l0 = zone.side * (track.width / 2 + 1.5);
        const l1 = zone.side * (track.width / 2 + 20);
        pos.push(info.pos.x + info.normal.x * l0, info.pos.y - 0.02, info.pos.z + info.normal.z * l0);
        pos.push(info.pos.x + info.normal.x * l1, info.pos.y - 0.22, info.pos.z + info.normal.z * l1);
        uvA.push(0, k / steps, 1, k / steps);
        if (k < steps) { const a = k * 2, b = (k + 1) * 2; idx.push(a, a + 1, b, a + 1, b + 1, b); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
      g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, gravelMat);
      m.receiveShadow = true;
      scene.add(m);
    }

    // ---- barriers ----
    const barrierTex = F1.makeTexture(128, 64, (c, w, h) => {
      c.fillStyle = '#cfcbc2'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#c2372d'; c.fillRect(0, h * 0.42, w, h * 0.16);
      c.fillStyle = 'rgba(0,0,0,0.12)'; c.fillRect(0, h - 8, w, 8);
      for (let i = 0; i < 90; i++) { c.fillStyle = 'rgba(0,0,0,0.06)'; c.fillRect(rng() * w, rng() * h, 3, 2); }
    }, { srgb: true });
    const blockGeo = new THREE.BoxGeometry(3.4, 1.05, 0.75);
    const barrierMat = new THREE.MeshStandardMaterial({ map: barrierTex, roughness: 0.85 });
    const spots = [];
    for (let i = 0; i < N; i += 2) {
      const s = track.s[i];
      const wl = track.wallLatAt(s);
      for (const side of [1, -1]) {
        const p = track.points[i], nrm = track.normals[i];
        const x = p.x + nrm.x * side * (wl + 0.4), z = p.z + nrm.z * side * (wl + 0.4);
        spots.push({ x, y: p.y + 0.44, z, yaw: Math.atan2(track.tangents[i].x, track.tangents[i].z) });
      }
    }
    const barriers = new THREE.InstancedMesh(blockGeo, barrierMat, spots.length);
    barriers.castShadow = true; barriers.receiveShadow = true;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    spots.forEach((sp, i) => {
      e.set(0, sp.yaw, 0); q.setFromEuler(e);
      m4.compose(new THREE.Vector3(sp.x, sp.y, sp.z), q, new THREE.Vector3(1, 1, 2.0));
      barriers.setMatrixAt(i, m4);
    });
    barriers.instanceMatrix.needsUpdate = true;
    scene.add(barriers);

    // ---- tire stacks at corner anchors ----
    const tireGeo = new THREE.TorusGeometry(0.55, 0.24, 8, 14);
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1c1c1e, roughness: 0.95 });
    const tireSpots = [];
    for (const a of [[-440, 470], [560, -45], [-421, -600], [-250, -300], [470, 445], [-455, 340]]) {
      // follow the track's elevation at each anchor so stacks never float
      const ti = track.coarseNearestIndex(a[0], a[1]);
      const ty = track.points[ti].y;
      for (let k = 0; k < 9; k++) {
        const ang = rng() * 0.6 - 0.3;
        tireSpots.push({ x: a[0] + Math.cos(ang) * k * 1.35, z: a[1] + Math.sin(ang) * k * 1.35, y: ty - 0.05 + (k % 2) * 0.5 });
      }
    }
    const tires = new THREE.InstancedMesh(tireGeo, tireMat, tireSpots.length * 2);
    tires.castShadow = true;
    tireSpots.forEach((sp, i) => {
      for (let lv = 0; lv < 2; lv++) {
        e.set(Math.PI / 2, rng() * 3, 0); q.setFromEuler(e);
        m4.compose(new THREE.Vector3(sp.x, sp.y + lv * 0.5, sp.z), q, new THREE.Vector3(1, 1, 1));
        tires.setMatrixAt(i * 2 + lv, m4);
      }
    });
    tires.instanceMatrix.needsUpdate = true;
    scene.add(tires);

    // ---- catch fencing along the main straight ----
    const fenceTex = F1.makeTexture(128, 128, (c, w, h) => {
      c.clearRect(0, 0, w, h);
      c.strokeStyle = 'rgba(105,112,124,0.5)'; c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(0, 0); c.lineTo(w, 0); c.lineTo(w, h); c.lineTo(0, h); c.closePath(); c.stroke();
      c.beginPath(); c.moveTo(w / 2, 0); c.lineTo(w / 2, h); c.stroke();
      c.beginPath(); c.moveTo(0, h / 2); c.lineTo(w, h / 2); c.stroke();
    }, { repeat: [110, 3], srgb: true });
    const fenceMat = new THREE.MeshBasicMaterial({ map: fenceTex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    for (const side of [1, -1]) {
      const pos = [], uvA = [], idx = [];
      const s0 = track.length - 470, s1 = track.length - 40; // along main straight south portion
      const steps = 60;
      for (let k = 0; k <= steps; k++) {
        const s = s0 + (s1 - s0) * k / steps;
        const info = track.sampleAt(s);
        const l = side * (track.wallLatAt(s) + 1.8);
        pos.push(info.pos.x + info.normal.x * l, info.pos.y, info.pos.z + info.normal.z * l);
        pos.push(info.pos.x + info.normal.x * l, info.pos.y + 5.4, info.pos.z + info.normal.z * l);
        uvA.push(k / steps * 0.5, 0, k / steps * 0.5, 1);
        if (k < steps) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
      g.setIndex(idx);
      scene.add(new THREE.Mesh(g, fenceMat));
    }

    // ---- grandstands ----
    const crowdTex = F1.makeTexture(256, 128, (c, w, h) => {
      c.fillStyle = '#232830'; c.fillRect(0, 0, w, h);
      const cols = ['#d94f4f', '#e0e0e0', '#4f7bd9', '#e8c04f', '#59b36a', '#c47fd9', '#e08a4f', '#7ad4e0'];
      for (let y = 4; y < h; y += 7) for (let x = 2; x < w; x += 5) {
        if (rng() < 0.9) { c.fillStyle = cols[(rng() * cols.length) | 0]; c.fillRect(x + rng(), y + rng(), 2.6, 3.4); }
      }
    }, { repeat: [10, 2], srgb: true });
    const standSignTex = F1.makeTexture(512, 96, (c, w, h) => {
      const g = c.createLinearGradient(0, 0, w, 0);
      g.addColorStop(0, '#111820'); g.addColorStop(0.5, '#1d2733'); g.addColorStop(1, '#111820');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
      c.fillStyle = '#ff3b30'; c.fillRect(0, 0, 12, h); c.fillRect(w - 12, 0, 12, h);
      c.fillStyle = '#f4f6f8'; c.font = '900 46px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('DEL SOLE  ·  GRAND PRIX', w / 2, h / 2 + 2);
    }, { srgb: true });
    function buildStand(cx, cz, yaw, len) {
      const grp = new THREE.Group();
      const ty = track.points[track.coarseNearestIndex(cx, cz)].y;
      const conc = new THREE.MeshStandardMaterial({ color: 0x77766f, roughness: 0.9 });
      const steel = new THREE.MeshStandardMaterial({ color: 0x3f4652, roughness: 0.6, metalness: 0.6 });
      const base = new THREE.Mesh(new THREE.BoxGeometry(len, 1.2, 20), conc);
      base.position.y = 0.6; grp.add(base);
      const seat = new THREE.Mesh(new THREE.BoxGeometry(len, 0.8, 24), conc);
      seat.rotation.x = -0.42; seat.position.set(0, 4.2, -1);
      grp.add(seat);
      const crowd = new THREE.Mesh(new THREE.PlaneGeometry(len, 25.6),
        new THREE.MeshStandardMaterial({ map: crowdTex, roughness: 1 }));
      crowd.rotation.set(-Math.PI / 2 + 0.42, 0, 0);
      crowd.position.set(0, 4.65, -1);
      grp.add(crowd);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(len + 2, 0.42, 23), steel);
      roof.position.set(0, 11.2, -1); roof.rotation.x = 0.06;
      grp.add(roof);
      // Tier lines, front fascia and a lit event banner make the stand read as
      // a real grandstand instead of a sloped concrete box.
      for (let r = 0; r < 6; r++) {
        const row = new THREE.Mesh(new THREE.BoxGeometry(len - 2, 0.10, 0.55), conc);
        row.position.set(0, 2.7 + r * 0.52, 6.4 - r * 0.62);
        grp.add(row);
      }
      const fascia = new THREE.Mesh(new THREE.BoxGeometry(len, 1.15, 0.35), steel);
      fascia.position.set(0, 5.55, 8.2); grp.add(fascia);
      const banner = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(len - 4, 70), 1.0),
        new THREE.MeshBasicMaterial({ map: standSignTex }));
      banner.position.set(0, 5.58, 8.39); grp.add(banner);
      for (let k = -2; k <= 2; k++) {
        const aisle = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.12, 8.5),
          new THREE.MeshStandardMaterial({ color: 0x3b414a, roughness: 0.9 }));
        aisle.position.set(k * len * 0.18, 4.1, 2.3); aisle.rotation.x = -0.42; grp.add(aisle);
      }
      const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.08, 0.08), steel);
      rail.position.set(0, 6.35, 8.35); grp.add(rail);
      for (let k = -1; k <= 1; k += 1) {
        for (const dz of [8.5, -10.5]) {
          const col = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 10.6, 8), steel);
          col.position.set(k * len * 0.46, 5.6, dz);
          grp.add(col);
        }
      }
      const back = new THREE.Mesh(new THREE.BoxGeometry(len, 8.5, 0.6),
        new THREE.MeshStandardMaterial({ color: 0x7d8aa0, roughness: 0.85 }));
      back.position.set(0, 4.2, -11.5); grp.add(back);
      grp.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      grp.position.set(cx, ty - 0.15, cz);
      grp.rotation.y = yaw;
      scene.add(grp);
    }
    // main straight (outside = west side), T1, carousel stadium, back sweeper, hairpin
    buildStand(-514, 0, Math.PI / 2, 190);
    buildStand(-524, 430, Math.PI / 2 + 0.5, 96);
    buildStand(-421, -648, 0, 130);
    buildStand(45, -262, 0.06, 110);
    buildStand(648, -34, -Math.PI / 2, 84);

    // ---- pit complex: ALONG the main straight, east side (opposite the big
    // grandstand). The straight runs north (+Z) at x ≈ -480; every long
    // element must have its length on Z or it will wall the track off.
    const pitZ0 = -120, pitZ1 = 30, pitZc = (pitZ0 + pitZ1) / 2;
    const pitX = -452;    // building centerline, ~23 m off the track
    const wallX = -466.6; // pit wall just behind the east barrier row
    const pitBaseY = track.points[track.coarseNearestIndex(-470, -45)].y - 0.1;
    const pitGrp = new THREE.Group();
    const glassTex = F1.makeTexture(256, 64, (c, w, h) => {
      c.fillStyle = '#2b3a4a'; c.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 32) { c.fillStyle = 'rgba(160,200,230,0.25)'; c.fillRect(x + 2, 4, 28, h - 8); }
      c.fillStyle = '#d9dee6'; c.fillRect(0, 0, w, 6);
    }, { repeat: [12, 1], srgb: true });
    const pitBody = new THREE.Mesh(new THREE.BoxGeometry(15, 9, pitZ1 - pitZ0),
      new THREE.MeshStandardMaterial({ color: 0x5f6872, roughness: 0.8 }));
    pitBody.position.set(pitX, 4.5, pitZc); pitGrp.add(pitBody);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(pitZ1 - pitZ0, 3.6),
      new THREE.MeshStandardMaterial({ map: glassTex, roughness: 0.3, metalness: 0.4 }));
    glass.rotation.y = -Math.PI / 2; // face west, toward the track
    glass.position.set(pitX - 7.55, 5.2, pitZc); pitGrp.add(glass);
    const roofSign = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.4, pitZ1 - pitZ0),
      new THREE.MeshStandardMaterial({ color: 0x0d5f63, roughness: 0.6 }));
    roofSign.position.set(pitX + 6.8, 9.8, pitZc); pitGrp.add(roofSign);
    // Pit lane surface and white edge lines.
    const pitLane = new THREE.Mesh(new THREE.BoxGeometry(6.5, 0.05, pitZ1 - pitZ0 + 18),
      new THREE.MeshStandardMaterial({ color: 0x34373b, roughness: 0.95 }));
    pitLane.position.set(wallX - 3.4, 0.02, pitZc); pitGrp.add(pitLane);
    const laneLineMat = new THREE.MeshBasicMaterial({ color: 0xe8e6df });
    for (const dx of [-6.55, -0.35]) {
      const laneLine = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.012, pitZ1 - pitZ0 + 18), laneLineMat);
      laneLine.position.set(wallX + dx, 0.055, pitZc); pitGrp.add(laneLine);
    }
    // Six garage bays with team-coloured headers and dark roller doors.
    const garageDark = new THREE.MeshStandardMaterial({ color: 0x151a21, roughness: 0.72, metalness: 0.25 });
    const garageColors = [0xb81236, 0x075c80, 0xc04a16, 0x047a68, 0x283f78, 0x65358f];
    for (let k = 0; k < 6; k++) {
      const z = pitZ0 + 13 + k * 23.2;
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.10, 3.5, 5.2), garageDark);
      door.position.set(pitX - 7.58, 2.15, z); pitGrp.add(door);
      const header = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.55, 5.6),
        new THREE.MeshStandardMaterial({ color: garageColors[k], roughness: 0.45, metalness: 0.25 }));
      header.position.set(pitX - 7.62, 4.25, z); pitGrp.add(header);
      for (let slat = 0; slat < 5; slat++) {
        const rib = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.035, 5.0),
          new THREE.MeshStandardMaterial({ color: 0x2b333d, roughness: 0.8 }));
        rib.position.set(pitX - 7.65, 1.0 + slat * 0.55, z); pitGrp.add(rib);
      }
    }
    const upperGlass = new THREE.Mesh(new THREE.PlaneGeometry(pitZ1 - pitZ0 - 6, 2.0),
      new THREE.MeshStandardMaterial({ map: glassTex, roughness: 0.22, metalness: 0.55 }));
    upperGlass.rotation.y = -Math.PI / 2; upperGlass.position.set(pitX - 7.57, 7.15, pitZc); pitGrp.add(upperGlass);
    const pitSignTex = F1.makeTexture(512, 96, (c, w, h) => {
      c.fillStyle = '#0b1119'; c.fillRect(0, 0, w, h);
      c.fillStyle = '#ff3b30'; c.fillRect(0, 0, 10, h);
      c.fillStyle = '#f4f6f8'; c.font = '900 44px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('SOLARIS RACING  ·  PIT LANE', w / 2, h / 2);
    }, { srgb: true });
    const pitSign = new THREE.Mesh(new THREE.PlaneGeometry(58, 1.35),
      new THREE.MeshBasicMaterial({ map: pitSignTex }));
    pitSign.rotation.y = -Math.PI / 2; pitSign.position.set(pitX - 7.7, 9.15, pitZc); pitGrp.add(pitSign);
    const pitWall = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.95, pitZ1 - pitZ0),
      new THREE.MeshStandardMaterial({ color: 0xb9bfc6, roughness: 0.85 }));
    pitWall.position.set(wallX, 0.5, pitZc); pitGrp.add(pitWall);
    const pitWallCap = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.14, pitZ1 - pitZ0),
      new THREE.MeshStandardMaterial({ color: 0x2f3844, roughness: 0.7 }));
    pitWallCap.position.set(wallX, 1.02, pitZc); pitGrp.add(pitWallCap);
    // pit-wall equipment: team monitor pods + telemetry rigs facing the track
    const podMat = new THREE.MeshStandardMaterial({ color: 0x39424e, roughness: 0.6, metalness: 0.3 });
    for (let k = 0; k < 9; k++) {
      const z = pitZ0 + 12 + k * 14.5;
      const pod = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.75, 1.1), podMat);
      pod.position.set(wallX, 1.45, z);
      pitGrp.add(pod);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.4),
        new THREE.MeshBasicMaterial({ color: 0x1d8f8f }));
      screen.position.set(wallX - 0.35, 1.55, z);
      screen.rotation.y = -Math.PI / 2;
      pitGrp.add(screen);
    }
    pitGrp.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    pitGrp.position.set(0, pitBaseY, 0);
    scene.add(pitGrp);

    // ---- start gantry with 5 light pods ----
    const gantry = new THREE.Group();
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.5, metalness: 0.7 });
    for (const side of [1, -1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 7, 0.5), postMat);
      post.position.set(side * (track.width / 2 + 1.6), 3.5, 0);
      gantry.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(track.width + 5, 1.1, 0.7), postMat);
    beam.position.set(0, 6.6, 0);
    gantry.add(beam);
    const gantrySign = new THREE.Mesh(new THREE.PlaneGeometry(track.width + 3.5, 0.72),
      new THREE.MeshBasicMaterial({ map: standSignTex }));
    gantrySign.position.set(0, 6.62, -0.36); gantry.add(gantrySign);
    // F1-style light panels: 5 black housings hanging off the beam, each
    // with 4 rows x 2 round lamps under little visors. The top two rows are
    // the red start lights (lit together per panel); the bottom rows stay dark.
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.6, metalness: 0.3 });
    const visorMat = new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.8 });
    const lampOff = new THREE.MeshStandardMaterial({ color: 0x2a0606, roughness: 0.35, metalness: 0.1 });
    const lampDim = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.35 });
    const lampOn = new THREE.MeshBasicMaterial({ color: 0xff2a14, toneMapped: false });
    const lampGlowTex = F1.makeTexture(64, 64, (c, w, h) => {
      const g = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      g.addColorStop(0, 'rgba(255,90,60,1)'); g.addColorStop(0.25, 'rgba(255,40,20,0.55)');
      g.addColorStop(1, 'rgba(255,20,10,0)');
      c.fillStyle = g; c.fillRect(0, 0, w, h);
    });
    const lampGlowMat = new THREE.MeshBasicMaterial({ map: lampGlowTex, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false });
    const lampGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.08, 20).rotateX(Math.PI / 2);
    const visorGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.16, 20, 1, true, 0, Math.PI).rotateX(Math.PI / 2).rotateZ(Math.PI / 2);
    const lampGlowGeo = new THREE.PlaneGeometry(1.3, 1.3);
    const panelLamps = []; // per panel: { lamps: [mesh], glows: [mesh] }
    for (let i = 0; i < 5; i++) {
      const px = (i - 2) * 1.55;
      const housing = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.15, 0.42), housingMat);
      housing.position.set(px, 5.55, -0.6);
      gantry.add(housing);
      const entry = { lamps: [], glows: [] };
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 2; col++) {
          const lx = px + (col - 0.5) * 0.46, ly = 6.3 - row * 0.5, lz = -0.84;
          const red = row < 2;
          const lamp = new THREE.Mesh(lampGeo, red ? lampOff : lampDim);
          lamp.position.set(lx, ly, lz);
          gantry.add(lamp);
          const visor = new THREE.Mesh(visorGeo, visorMat);
          visor.position.set(lx, ly + 0.02, lz - 0.08);
          gantry.add(visor);
          if (red) {
            entry.lamps.push(lamp);
            const glow = new THREE.Mesh(lampGlowGeo, lampGlowMat);
            glow.position.set(lx, ly, lz - 0.06);
            glow.rotation.y = Math.PI; // face the approaching cars (-Z side)
            glow.visible = false;
            gantry.add(glow);
            entry.glows.push(glow);
          }
        }
      }
      panelLamps.push(entry);
    }
    const gInfo = track.sampleAt(6);
    gantry.position.copy(gInfo.pos);
    gantry.rotation.y = Math.atan2(gInfo.tangent.x, gInfo.tangent.z);
    gantry.traverse(o => { if (o.isMesh) o.castShadow = o.material !== lampGlowMat; });
    scene.add(gantry);
    env.setStartLights = function (count) {
      for (let i = 0; i < 5; i++) {
        const on = (4 - i) < count; // fill left→right as seen from the grid
        for (const l of panelLamps[i].lamps) l.material = on ? lampOn : lampOff;
        for (const g of panelLamps[i].glows) g.visible = on;
      }
    };

    // ---- ad boards ----
    const brands = ['APEX FUEL', 'TRAKTECH', 'VELOCE', 'SOLARIS', 'GP SERIES'];
    const boardGeos = {}; brands.forEach(b => boardGeos[b] = []);
    const boardMat = {};
    brands.forEach(b => {
      boardMat[b] = new THREE.MeshStandardMaterial({
        map: F1.makeTexture(512, 96, (c, w, h) => {
          const grads = { 'APEX FUEL': ['#c8102e', '#7a0a1c'], 'TRAKTECH': ['#12324f', '#081c2e'], 'VELOCE': ['#e8e6e0', '#b9b6ae'], 'SOLARIS': ['#0d5f63', '#063335'], 'GP SERIES': ['#1d1f24', '#0d0e10'] };
          const g = c.createLinearGradient(0, 0, w, 0);
          g.addColorStop(0, grads[b][0]); g.addColorStop(1, grads[b][1]);
          c.fillStyle = g; c.fillRect(0, 0, w, h);
          c.fillStyle = b === 'VELOCE' ? '#1d1f24' : '#f2f0ea';
          c.font = '900 52px Arial';
          c.textAlign = 'center'; c.textBaseline = 'middle';
          c.fillText(b, w / 2, h / 2 + 2);
          c.fillStyle = 'rgba(255,255,255,0.15)'; c.fillRect(0, 0, w, 8);
        }, { srgb: true }),
        roughness: 0.7,
      });
    });
    let boardCount = 0;
    for (let i = 0; i < N; i += 14) {
      const s = track.s[i];
      const onStraight = (s > L - 520 || s < 380) || (s > 1050 && s < 1450);
      if (!onStraight || rng() < 0.35) continue;
      const side = rng() < 0.5 ? 1 : -1;
      const wl = track.wallLatAt(s);
      const p = track.points[i], nrm = track.normals[i];
      const b = brands[boardCount % brands.length];
      const g = new THREE.PlaneGeometry(8, 1.5);
      const mm = new THREE.Matrix4().makeRotationY(Math.atan2(nrm.x, nrm.z) + (side > 0 ? Math.PI : 0));
      g.applyMatrix4(mm);
      // behind the barrier row (blocks span wallLat+0.03..0.78) so boards
      // never intersect them, lifted to sit just above the blocks
      g.translate(p.x + nrm.x * side * (wl + 1.35), p.y + 0.85, p.z + nrm.z * side * (wl + 1.35));
      boardGeos[b].push(g);
      boardCount++;
    }
    brands.forEach(b => {
      if (boardGeos[b].length) {
        const m = new THREE.Mesh(F1.mergeGeometries(boardGeos[b]), boardMat[b]);
        m.castShadow = true;
        scene.add(m);
      }
    });

    // ---- brake markers ----
    function marker(sWorld, text) {
      const info = track.sampleAt(sWorld);
      const side = 1;
      const tex = F1.makeTexture(96, 128, (c, w, h) => {
        c.fillStyle = '#10232e'; c.fillRect(0, 0, w, h);
        c.strokeStyle = '#e8e6e0'; c.lineWidth = 6; c.strokeRect(4, 4, w - 8, h - 8);
        c.fillStyle = '#e8e6e0'; c.font = '900 64px Arial';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillText(text, w / 2, h / 2);
      }, { srgb: true });
      const g = new THREE.Group();
      const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.5), new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.8 }));
      sign.position.y = 1.4;
      g.add(sign);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 6), new THREE.MeshStandardMaterial({ color: 0x888888 }));
      pole.position.y = 0.7; g.add(pole);
      const l = track.width / 2 + 2.2;
      g.position.set(info.pos.x + info.normal.x * side * l, info.pos.y, info.pos.z + info.normal.z * side * l);
      g.rotation.y = Math.atan2(info.normal.x, info.normal.z);
      scene.add(g);
    }
    const sT1 = track.coarseNearestIndex(-388, 443) * ds;
    const sHairpin = track.coarseNearestIndex(558, -22) * ds;
    marker(sT1 - 100, '100'); marker(sT1 - 50, '50');
    marker(sHairpin - 100, '100'); marker(sHairpin - 50, '50');

    // ---- trees (instanced, 3 richer variants, planted in groves) ----
    function makeConifer() {
      const geos = [];
      const trunk = new THREE.CylinderGeometry(0.16, 0.26, 1.8, 6);
      colorize(trunk, 0x553d24); geos.push(trunk);
      for (let b = 0; b < 4; b++) {
        const r = 1.8 - b * 0.38;
        const cone = new THREE.ConeGeometry(r, 2.0 - b * 0.22, 8);
        colorize(cone, new THREE.Color().setHSL(0.32 + rng() * 0.02, 0.30 + rng() * 0.06, 0.22 + b * 0.015 + rng() * 0.03).getHex());
        cone.translate((rng() - 0.5) * 0.16, 2.1 + b * 1.2, (rng() - 0.5) * 0.16);
        geos.push(cone);
      }
      return F1.mergeGeometries(geos);
    }
    function makeBroadleaf() {
      const geos = [];
      const trunk = new THREE.CylinderGeometry(0.18, 0.3, 2.3, 6);
      colorize(trunk, 0x5d4228); geos.push(trunk);
      for (let b = 0; b < 3; b++) {
        const s = new THREE.SphereGeometry(1.55 - b * 0.28, 8, 6);
        colorize(s, new THREE.Color().setHSL(0.26 + rng() * 0.04, 0.32 + rng() * 0.08, 0.30 + rng() * 0.07).getHex());
        s.translate((b - 1) * 0.8, 3.0 + b * 0.55, (b % 2) * 0.75 - 0.35);
        geos.push(s);
      }
      return F1.mergeGeometries(geos);
    }
    function makePoplar() {
      const geos = [];
      const trunk = new THREE.CylinderGeometry(0.12, 0.2, 2.6, 6);
      colorize(trunk, 0x553d24); geos.push(trunk);
      const body = new THREE.SphereGeometry(1, 9, 8);
      body.scale(0.75, 3.5, 0.75);
      colorize(body, new THREE.Color().setHSL(0.28, 0.28, 0.27).getHex());
      body.translate(0, 5.0, 0);
      geos.push(body);
      return F1.mergeGeometries(geos);
    }
    function colorize(geo, hex) {
      const c = new THREE.Color(hex);
      const count = geo.attributes.position.count;
      const arr = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    }
    const treeMats = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    const variants = [makeConifer(), makeBroadleaf(), makePoplar()];
    const placements = [[], [], []];
    const TREE_EXC = [[-514, 0, 130], [-524, 430, 90], [-421, -648, 110], [45, -262, 95], [648, -34, 80], [-457, -35, 110]];
    const canPlant = (x, z) => {
      const i = track.coarseNearestIndex(x, z);
      const p = track.points[i];
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < 34 || d > 700) return false;
      for (const exc of TREE_EXC) {
        if (Math.hypot(x - exc[0], z - exc[1]) < exc[2]) return false;
      }
      return true;
    };
    let treeCount = 0, attempts = 0;
    while (treeCount < 420 && attempts < 9000) {
      attempts++;
      if (rng() < 0.6) {
        // grove: dense same-species cluster — reads as woodland, not scatter
        const cx = -1050 + rng() * 1850, cz = -800 + rng() * 1450;
        if (!canPlant(cx, cz)) continue;
        const n = 8 + ((rng() * 11) | 0);
        const groveR = 26 + rng() * 55;
        const v = (rng() * 3) | 0;
        for (let t = 0; t < n; t++) {
          const a = rng() * 6.283, rr = groveR * Math.sqrt(rng());
          const x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
          if (!canPlant(x, z)) continue;
          placements[v].push({ x, z, y: terrainHeight(x, z) - 0.05, s: 0.8 + rng() * 0.9, r: rng() * 6.28 });
          treeCount++;
        }
      } else {
        // lone specimen
        const x = -1050 + rng() * 1850, z = -800 + rng() * 1450;
        if (!canPlant(x, z)) continue;
        placements[(rng() * 3) | 0].push({ x, z, y: terrainHeight(x, z) - 0.05, s: 0.85 + rng() * 0.95, r: rng() * 6.28 });
        treeCount++;
      }
    }
    placements.forEach((list, vi) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(variants[vi], treeMats, list.length);
      im.castShadow = true;
      list.forEach((t, i) => {
        e.set(0, t.r, 0); q.setFromEuler(e);
        m4.compose(new THREE.Vector3(t.x, t.y, t.z), q, new THREE.Vector3(t.s, t.s, t.s));
        im.setMatrixAt(i, m4);
      });
      im.instanceMatrix.needsUpdate = true;
      scene.add(im);
    });

    // ---- distant landscape + premium trackside detail layers ----
    if (F1.addDistantLandscape) F1.addDistantLandscape(scene, track, terrainHeight, rng);
    if (F1.addTracksideDetails) F1.addTracksideDetails(scene, track, terrainHeight, rng);

    // ---- minimap data ----
    const stride = Math.max(1, Math.round(N / 220));
    for (let i = 0; i < N; i += stride) env.minimap.pts.push([track.points[i].x, track.points[i].z]);

    return env;
  };
})();
