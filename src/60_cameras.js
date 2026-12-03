'use strict';
/* ============================================================
   60_cameras.js — camera director (9 player cameras: chase, far chase,
   drone, T-cam, cockpit, sidepod, nose, rear view, TV cinematic)
   INTEGRATION NOTES:
   - Owns the single game camera. update(dt, racer, racers, phase) with
     phase ∈ 'menu' | 'countdown' | 'racing' | 'finished'.
   - TV mode shot list: trackside posts every ~200 m alternating sides
     (wallLat + 6 m, 4-8 m high), 3 low curbside cams at T1/hairpin/
     carousel, and a helicopter shot engaged on the two straights.
   - Auto-cut: min 2.4 s per shot; cut when the car is 55 m past the
     post; fire director.onCut() (integrator hooks audio whoosh).
   - During countdown the director runs scripted grid beauty shots and
     settles behind the player for lights-out; on finish it stages a
     low trackside hero shot at the line then pulls wide.
   ============================================================ */
(function () {
  const U = F1.util;
  const tA = new THREE.Vector3(), tB = new THREE.Vector3(), tC = new THREE.Vector3(),
        tD = new THREE.Vector3(), tE = new THREE.Vector3(), camLookTmp = new THREE.Vector3();

  F1.CameraDirector = class CameraDirector {
    constructor(camera, track) {
      this.camera = camera;
      this.track = track;
      this.mode = 1; // start on chase
      this.onCut = null;
      this._shotTimer = 0;
      this._activeShot = null;
      this._lookDamp = new THREE.Vector3();
      this._chaseHeading = 0;
      this._cockpitLookYaw = 0;
      this._menuAngle = 0;
      this._finishT = 0;
      this._shots = [];

      // build TV shot list
      const L = track.length;
      const anchors = [[-388, 443], [558, -22], [-421, -566]];
      const curbS = anchors.map(a => track.coarseNearestIndex(a[0], a[1]) * track.ds);
      let side = 1;
      for (let s = 120; s < L - 60; s += 160) {
        const info = track.sampleAt(s);
        const l = (track.wallLatAt(s) + 6.5) * side;
        const h = 5.5 + (s % 3) * 1.6;
        this._shots.push({
          type: 'post', s,
          pos: new THREE.Vector3(info.pos.x + info.normal.x * l, info.pos.y + h, info.pos.z + info.normal.z * l),
          height: h,
        });
        side = -side;
      }
      for (const s of curbS) {
        const info = track.sampleAt(s + 30);
        const l = (track.width / 2 + 3.0);
        this._shots.push({
          type: 'curb', s: s + 30,
          pos: new THREE.Vector3(info.pos.x + info.normal.x * l, info.pos.y + 1.0, info.pos.z + info.normal.z * l),
          height: 1.0,
        });
      }
      this._shots.push({ type: 'heli', s: -1 });
    }

    /* Player-selectable cameras. Mode ids 0-2 are the originals (0 is
       special: main.js hides the player's helmet for it). CYCLE is the
       order C / Shift+C steps through and keys 1-9 select directly. */
    static get MODES() {
      return {
        0: { name: 'COCKPIT', onboard: true },
        1: { name: 'CHASE', onboard: false },
        2: { name: 'TV CINEMATIC', onboard: false },
        3: { name: 'T-CAM', onboard: true },
        4: { name: 'NOSE CAM', onboard: true },
        5: { name: 'FAR CHASE', onboard: false },
        6: { name: 'SIDEPOD CAM', onboard: true },
        7: { name: 'REAR VIEW', onboard: true },
        8: { name: 'DRONE', onboard: false },
      };
    }
    static get CYCLE() { return [1, 5, 8, 3, 0, 6, 4, 7, 2]; }

    cycle(dir) {
      const order = CameraDirector.CYCLE;
      const i = Math.max(0, order.indexOf(this.mode));
      this.setMode(order[(i + (dir < 0 ? -1 : 1) + order.length) % order.length]);
    }
    selectSlot(n) { // n: 1-based slot in CYCLE
      const order = CameraDirector.CYCLE;
      if (n >= 1 && n <= order.length) this.setMode(order[n - 1]);
    }
    setMode(m) {
      const info = CameraDirector.MODES[m] || CameraDirector.MODES[1];
      this.mode = m;
      this.camera.near = info.onboard ? 0.05 : 0.3;
      this.camera.updateProjectionMatrix();
      this._snapNext = true; // jump straight to the new rig instead of swooping
      this._showLabel(info.name, CameraDirector.CYCLE.indexOf(m) + 1);
    }

    _showLabel(name, slot) {
      if (typeof document === 'undefined') return;
      let el = this._labelEl;
      if (!el) {
        el = this._labelEl = document.createElement('div');
        el.id = 'f1-camlabel';
        el.style.cssText = 'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);z-index:60;' +
          'pointer-events:none;font:800 13px Segoe UI,Arial,sans-serif;letter-spacing:3px;color:#eef1f5;' +
          'background:rgba(8,12,18,0.72);border-left:3px solid #00d2be;padding:7px 16px 7px 13px;' +
          'opacity:0;transition:opacity .25s ease;white-space:nowrap;';
        document.body.appendChild(el);
      }
      el.textContent = (slot > 0 ? slot + '  ·  ' : '') + name;
      el.style.opacity = '1';
      clearTimeout(this._labelTO);
      this._labelTO = setTimeout(() => { el.style.opacity = '0'; }, 1400);
    }

    update(dt, racer, racers, phase) {
      const cam = this.camera;
      const ph = racer.physics;
      const v = ph.speed || 0;

      if (phase === 'menu') {
        this._menuAngle += dt * 0.10;
        const r = 24, h = 4.2;
        cam.position.set(
          ph.pos.x + Math.cos(this._menuAngle) * r,
          ph.pos.y + h,
          ph.pos.z + Math.sin(this._menuAngle) * r
        );
        this._lookDamp.lerp(tA.copy(ph.pos).add(tD.set(0, 0.55, 0)), 1 - Math.exp(-4 * dt));
        cam.up.set(0, 1, 0);
        cam.lookAt(this._lookDamp);
        cam.fov = U.damp(cam.fov, 44, 3, dt);
        cam.updateProjectionMatrix();
        return;
      }

      if (phase === 'countdown') {
        this._countdown(dt, racer);
        return;
      }

      if (phase === 'finished') {
        this._finish(dt, racer);
        return;
      }

      const snap = this._snapNext; this._snapNext = false;
      switch (this.mode) {
        case 0: this._cockpit(dt, racer); break;
        case 1: this._chase(dt, racer, 7.0, 2.1, 0.022, snap); break;
        case 2: this._tv(dt, racer, racers); break;
        case 3: this._onboard(dt, racer, 'tcam'); break;
        case 4: this._onboard(dt, racer, 'nose'); break;
        case 5: this._chase(dt, racer, 12.5, 4.3, 0.03, snap); break;
        case 6: this._onboard(dt, racer, 'sidepod'); break;
        case 7: this._onboard(dt, racer, 'rear'); break;
        case 8: this._drone(dt, racer, snap); break;
        default: this._chase(dt, racer, 7.0, 2.1, 0.022, snap);
      }
    }

    /* ---------------- ONBOARD RIGS (car-fixed) ----------------
       Car frame: +Z forward, +X left-ish, Y up; eye point (0,0.74,0.38),
       halo hoop y≈0.915, front axle z=1.8, rear axle z=-1.8. */
    _onboard(dt, racer, kind) {
      const cam = this.camera, ph = racer.physics;
      const v = ph.speed || 0;
      const sinY = Math.sin(ph.yaw), cosY = Math.cos(ph.yaw);
      // local (x,y,z) -> world
      const toWorld = (out, x, y, z) => out.set(
        ph.pos.x + cosY * x + sinY * z,
        ph.pos.y + y,
        ph.pos.z - sinY * x + cosY * z
      );
      const tm = performance.now() * 0.001;
      const curb = ph.surface === 'curb' ? 1 : 0;
      let shake = 0.0, fov = 60, roll = 0, lookUp = 0;

      if (kind === 'tcam') {
        // classic broadcast T-bar above the airbox, looking over the driver
        toWorld(tA, 0, 1.2, -0.12);
        toWorld(tB, 0, 0.55, 12);
        shake = 0.002 + U.clamp(v / 90, 0, 1) * 0.004 + curb * 0.012;
        fov = 62 + U.clamp(v / 90, 0, 1) * 8;
        roll = -(ph.latG || 0) * 0.010;
      } else if (kind === 'nose') {
        // low on the nose ahead of the front axle — max sense of speed
        toWorld(tA, 0, 0.44, 2.15);
        toWorld(tB, 0, 0.32, 14);
        shake = 0.003 + U.clamp(v / 90, 0, 1) * 0.008 + curb * 0.025;
        fov = 70 + U.clamp(v / 90, 0, 1) * 10;
        roll = -(ph.latG || 0) * 0.014;
      } else if (kind === 'sidepod') {
        // on the sidepod shoulder, front wheel in frame
        toWorld(tA, 0.6, 0.6, 1.0);
        toWorld(tB, 0.6, 0.38, 13);
        shake = 0.003 + U.clamp(v / 90, 0, 1) * 0.006 + curb * 0.02;
        fov = 66 + U.clamp(v / 90, 0, 1) * 8;
        roll = -(ph.latG || 0) * 0.012;
      } else { // rear
        // on top of the roll hoop facing backwards: rear wing + pursuers
        toWorld(tA, 0, 1.2, -0.05);
        toWorld(tB, 0, 0.7, -14);
        shake = 0.002 + U.clamp(v / 90, 0, 1) * 0.004 + curb * 0.012;
        fov = 64;
        roll = (ph.latG || 0) * 0.010;
      }
      tA.x += Math.sin(tm * 47.3) * shake + Math.sin(tm * 29.7) * shake * 0.5;
      tA.y += Math.sin(tm * 53.7) * shake * 0.8;
      tA.z += Math.cos(tm * 41.9) * shake;
      // brake dive / throttle squat as a small pitch on the look target
      tB.y += U.clamp(-(ph.longG || 0) * 0.05, -0.35, 0.35) + lookUp;
      cam.position.copy(tA);
      cam.up.set(0, 1, 0);
      cam.lookAt(tB);
      cam.rotateZ(U.clamp(roll, -0.05, 0.05));
      cam.fov = U.damp(cam.fov, fov, 4, dt);
      cam.updateProjectionMatrix();
    }

    /* ---------------- DRONE ---------------- */
    _drone(dt, racer, snap) {
      const cam = this.camera, ph = racer.physics;
      const v = ph.speed || 0;
      let heading = ph.yaw;
      if (v > 3) heading = Math.atan2(ph.vel.x, ph.vel.z);
      this._chaseHeading = U.dampAngle(this._chaseHeading, heading, 1.8, dt);
      const back = 20 + v * 0.06, up = 11 + v * 0.03;
      const tm = performance.now() * 0.001;
      tC.set(
        ph.pos.x - Math.sin(this._chaseHeading) * back + Math.sin(tm * 0.35) * 3,
        ph.pos.y + up + Math.sin(tm * 0.5) * 0.8,
        ph.pos.z - Math.cos(this._chaseHeading) * back + Math.cos(tm * 0.3) * 3
      );
      if (snap) { cam.position.copy(tC); this._lookDamp.copy(ph.pos); }
      else cam.position.lerp(tC, 1 - Math.exp(-2.2 * dt));
      tB.copy(ph.pos).addScaledVector(ph.vel, 0.25);
      this._lookDamp.lerp(tB, 1 - Math.exp(-5 * dt));
      cam.up.set(0, 1, 0);
      cam.lookAt(this._lookDamp);
      cam.fov = U.damp(cam.fov, 48, 3, dt);
      cam.updateProjectionMatrix();
    }

    /* ---------------- COCKPIT ---------------- */
    _cockpit(dt, racer) {
      const cam = this.camera, ph = racer.physics;
      // derive the eye point directly from physics (no matrixWorld lag at speed)
      const sinY = Math.sin(ph.yaw), cosY = Math.cos(ph.yaw);
      tA.set(ph.pos.x + sinY * 0.38, ph.pos.y + 0.74, ph.pos.z + cosY * 0.38);
      const v = ph.speed || 0;
      const shakeAmp = 0.004 + U.clamp(v / 90, 0, 1) * 0.010 + (ph.surface === 'curb' ? 0.02 : 0);
      const tm = performance.now() * 0.001;
      tA.x += Math.sin(tm * 47.3) * shakeAmp + Math.sin(tm * 31.1) * shakeAmp * 0.6;
      tA.y += Math.sin(tm * 53.7) * shakeAmp * 0.8;
      tA.z += Math.cos(tm * 41.9) * shakeAmp;
      cam.position.copy(tA);

      const lookYawTarget = (ph.steerAngle || 0) * 0.9 + (ph.yawRate || 0) * 0.10;
      this._cockpitLookYaw = U.dampAngle(this._cockpitLookYaw, lookYawTarget, 7, dt);
      const yaw = ph.yaw + this._cockpitLookYaw;
      const pitch = U.clamp(-(ph.longG || 0) * 0.006, -0.06, 0.06);
      tB.set(
        tA.x + Math.sin(yaw) * Math.cos(pitch) * 10,
        tA.y + Math.sin(pitch) * 10 - 0.55,
        tA.z + Math.cos(yaw) * Math.cos(pitch) * 10
      );
      cam.up.set(0, 1, 0);
      cam.lookAt(tB);
      cam.rotateZ(U.clamp(-(ph.latG || 0) * 0.016, -0.05, 0.05));
      cam.fov = U.damp(cam.fov, 66 + U.clamp(v / 90, 0, 1) * 9, 4, dt);
      cam.updateProjectionMatrix();
    }

    /* ---------------- CHASE ---------------- */
    _chase(dt, racer, baseDist = 7.0, height = 2.1, speedDist = 0.022, snap = false) {
      const cam = this.camera, ph = racer.physics;
      const v = ph.speed || 0;
      // follow the velocity heading so drifts are visible
      let heading = ph.yaw;
      if (v > 3) heading = Math.atan2(ph.vel.x, ph.vel.z);
      if (snap) this._chaseHeading = heading;
      this._chaseHeading = U.dampAngle(this._chaseHeading, heading, 3.6, dt);
      const dist = baseDist + v * speedDist;
      tA.set(
        ph.pos.x - Math.sin(this._chaseHeading) * dist,
        ph.pos.y + height,
        ph.pos.z - Math.cos(this._chaseHeading) * dist
      );
      if (snap) cam.position.copy(tA);
      else cam.position.lerp(tA, 1 - Math.exp(-6.5 * dt));
      // look ahead of the car, biased into the corner
      const lookYaw = ph.yaw + (ph.steerAngle || 0) * 0.55 + (ph.yawRate || 0) * 0.06;
      tB.set(
        ph.pos.x + Math.sin(lookYaw) * 6,
        ph.pos.y + 0.75,
        ph.pos.z + Math.cos(lookYaw) * 6
      );
      cam.up.set(0, 1, 0);
      cam.lookAt(tB);
      cam.rotateZ(U.clamp((ph.latG || 0) * 0.012, -0.045, 0.045));
      const tm = performance.now() * 0.001;
      const sh = v > 69 ? (v - 69) * 0.00028 : 0;
      cam.position.y += Math.sin(tm * 37) * sh;
      cam.fov = U.damp(cam.fov, 60 + U.clamp(v / 90, 0, 1) * 17, 3.5, dt);
      cam.updateProjectionMatrix();
    }

    /* ---------------- TV CINEMATIC ---------------- */
    _tv(dt, racer, racers) {
      const cam = this.camera, ph = racer.physics;
      const s = ph.s, L = this.track.length;

      // helicopter on the two long straights
      const onStraight = s > L - 560 || s < 360;
      const wantHeli = onStraight && (this._activeShot == null || this._activeShot.type === 'heli');

      const needPick = !this._activeShot || this._shotExpired(s, wantHeli) || this._shotLost(ph);
      if (needPick) this._pickShot(s, wantHeli);
      const shot = this._activeShot;
      this._shotTimer += dt;
      if (this._snapLook) { this._lookDamp.copy(ph.pos); this._snapLook = false; }

      if (shot.type === 'heli') {
        tC.set(ph.pos.x - Math.sin(ph.yaw) * 46, ph.pos.y + 52, ph.pos.z - Math.cos(ph.yaw) * 46);
        tC.x += Math.sin(performance.now() * 0.00013) * 24;
        tC.z += Math.cos(performance.now() * 0.00011) * 24;
        cam.position.lerp(tC, 1 - Math.exp(-2.6 * dt));
        this._lookDamp.lerp(ph.pos, 1 - Math.exp(-4.5 * dt));
        cam.up.set(0, 1, 0);
        cam.lookAt(this._lookDamp);
        cam.fov = U.damp(cam.fov, 38, 3, dt);
      } else {
        cam.position.copy(shot.pos);
        // handheld sway
        const tm = performance.now() * 0.001;
        if (shot.type === 'curb') {
          cam.position.y = shot.pos.y + Math.sin(tm * 2.1) * 0.03;
        } else {
          cam.position.y = shot.pos.y + Math.sin(tm * 1.3) * 0.05;
        }
        // lead the car along its velocity so it sits centered through the pass
        tB.copy(ph.pos).addScaledVector(ph.vel, 0.12);
        this._lookDamp.lerp(tB, 1 - Math.exp(-9 * dt));
        cam.up.set(0, 1, 0);
        cam.lookAt(this._lookDamp);
        const dist = cam.position.distanceTo(ph.pos);
        const targetFov = U.clamp(1900 / Math.max(dist, 8), 14, 38);
        cam.fov = U.damp(cam.fov, targetFov, 5, dt);
      }
      cam.position.y = Math.max(cam.position.y, 0.4);
      cam.updateProjectionMatrix();
    }

    /* car out of the active shot's cone (or too far) → force a cut */
    _shotLost(ph) {
      const shot = this._activeShot;
      if (!shot) return true;
      if (shot.type === 'heli') return false;
      tC.subVectors(ph.pos, shot.pos);
      const dist = tC.length();
      if (dist > 240) return true;
      camLookTmp.copy(tC).normalize();
      // compare with the shot's forward (from shot pos toward its track sample)
      const info = this.track.sampleAt(shot.s + 8);
      tD.subVectors(info.pos, shot.pos).normalize();
      return camLookTmp.dot(tD) < 0.35;
    }

    _shotExpired(s, wantHeli) {
      const shot = this._activeShot;
      if (shot.type === 'heli') return !wantHeli && this._shotTimer > 3.2;
      let ahead = s - shot.s;
      if (ahead < -this.track.length / 2) ahead += this.track.length;
      if (ahead > this.track.length / 2) ahead -= this.track.length;
      return this._shotTimer > 2.4 && ahead > 55;
    }

    _pickShot(s, wantHeli) {
      if (wantHeli) {
        this._activeShot = this._shots.find(sh => sh.type === 'heli');
      } else {
        // prefer a post 60-140 m AHEAD of the car
        const cands = this._shots.filter(sh => {
          if (sh.type === 'heli') return false;
          let ahead = sh.s - s;
          if (ahead < -this.track.length / 2) ahead += this.track.length;
          if (ahead > this.track.length / 2) ahead -= this.track.length;
          return ahead > 60 && ahead < 140;
        });
        if (!cands.length) {
          let bestAhead = 1e9, best = null;
          for (const sh of this._shots) {
            if (sh.type === 'heli') continue;
            let ahead = sh.s - s;
            if (ahead < -this.track.length / 2) ahead += this.track.length;
            if (ahead > this.track.length / 2) ahead -= this.track.length;
            if (ahead > 0 && ahead < bestAhead) { bestAhead = ahead; best = sh; }
          }
          this._activeShot = best || this._shots[0];
        } else {
          this._activeShot = cands[(Math.random() * cands.length) | 0];
        }
      }
      this._shotTimer = 0;
      this._snapLook = true;
      if (this.onCut) this.onCut();
    }

    /* ---------------- COUNTDOWN DIRECTION ---------------- */
    _countdown(dt, racer) {
      const cam = this.camera, ph = racer.physics;
      this._shotTimer += dt;
      const t = this._shotTimer;
      const fwd = tD.set(Math.sin(ph.yaw), 0, Math.cos(ph.yaw));
      const right = tE.set(fwd.z, 0, -fwd.x);
      if (this._lookDamp.lengthSq() === 0) this._lookDamp.copy(ph.pos);
      let fov = 42;

      if (t < 1.8) {
        // slow arc around the front of the car
        const a = -0.7 + (t / 1.8) * 1.5;
        cam.position.copy(ph.pos)
          .addScaledVector(fwd, Math.cos(a) * 6.5)
          .addScaledVector(right, Math.sin(a) * 6.5);
        cam.position.y = ph.pos.y + 0.75;
        this._lookDamp.lerp(tA.copy(ph.pos).addScaledVector(fwd, 1.2), 1 - Math.exp(-6 * dt));
        fov = 38;
      } else if (t < 3.2) {
        // front wing macro
        const k = (t - 1.8) / 1.4;
        cam.position.copy(ph.pos).addScaledVector(fwd, 3.2).addScaledVector(right, 1.7 - k * 0.7);
        cam.position.y = ph.pos.y + 0.38;
        this._lookDamp.lerp(tA.copy(ph.pos).addScaledVector(fwd, 1.9).add(tB.set(0, 0.25, 0)), 1 - Math.exp(-6 * dt));
        fov = 29;
      } else if (t < 4.2) {
        // top-down of the grid
        cam.position.copy(ph.pos).addScaledVector(fwd, 12);
        cam.position.y = ph.pos.y + 22;
        this._lookDamp.lerp(ph.pos, 1 - Math.exp(-6 * dt));
        fov = 42;
      } else {
        // settle behind the player before lights-out
        tC.copy(ph.pos).addScaledVector(fwd, -8.5);
        tC.y = ph.pos.y + 2.2;
        cam.position.lerp(tC, 1 - Math.exp(-4 * dt));
        this._lookDamp.lerp(tA.copy(ph.pos).addScaledVector(fwd, 4), 1 - Math.exp(-6 * dt));
        fov = 58;
      }
      cam.up.set(0, 1, 0);
      if (t >= 3.2 && t < 4.2) cam.up.set(0.25, 1, 0).normalize();
      cam.lookAt(this._lookDamp);
      cam.fov = U.damp(cam.fov, fov, 4, dt);
      cam.updateProjectionMatrix();
    }

    /* ---------------- FINISH DIRECTION ---------------- */
    _finish(dt, racer) {
      const cam = this.camera, ph = racer.physics;
      this._finishT += dt;
      const L = this.track.length;
      if (this._finishT < 3.0) {
        // low hero shot at the line, panning with the car
        const info = this.track.sampleAt(12);
        const l = this.track.width / 2 + 4.5;
        tC.set(info.pos.x + info.normal.x * l, info.pos.y + 0.6, info.pos.z + info.normal.z * l);
        cam.position.lerp(tC, 1 - Math.exp(-3 * dt));
        this._lookDamp.lerp(ph.pos, 1 - Math.exp(-6 * dt));
        cam.fov = U.damp(cam.fov, U.clamp(2400 / Math.max(cam.position.distanceTo(ph.pos), 8), 17, 42), 5, dt);
      } else {
        // pull wide and high
        tC.set(ph.pos.x + 30, 22, ph.pos.z + 30);
        cam.position.lerp(tC, 1 - Math.exp(-0.8 * dt));
        this._lookDamp.lerp(ph.pos, 1 - Math.exp(-3 * dt));
        cam.fov = U.damp(cam.fov, 46, 2, dt);
      }
      cam.up.set(0, 1, 0);
      cam.lookAt(this._lookDamp);
      cam.updateProjectionMatrix();
    }

    reset() {
      this._shotTimer = 0;
      this._activeShot = null;
      this._finishT = 0;
      this._lookDamp.set(0, 0, 0);
    }
  };
})();
