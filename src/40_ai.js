'use strict';
/* ============================================================
   40_ai.js — AI opponent racecraft
   INTEGRATION NOTES:
   - Racing line: curvature-seeded inside offsets, relaxed by repeated
     low-pass blending (outside-in-outside emerges from smoothing).
   - Speed profile: implicit downforce-aware corner limit
     v² = μ·m·g / (m·|κ| − μ·dfCoeff)   (unlimited when denominator ≤ 0)
     then BACKWARD pass with CarPhysics.maxBrakeDecel(v) and FORWARD pass
     with CarPhysics.maxAccel(v), wrapped twice around the loop.
   - update() writes racer.physics.controls ONLY. reactionDelay honored
     after raceState.goTime. F1.AIController.RUBBERBAND toggles ±3% assist.
   ============================================================ */
(function () {
  const U = F1.util;
  const PC = F1.CarPhysics;
  const CP = F1.PHYS_CONSTS;

  F1.AIController = class AIController {
    constructor(racer, track, opts = {}) {
      this.racer = racer;
      this.track = track;
      this.skill = opts.skill != null ? opts.skill : 0.97;
      this.aggression = opts.aggression != null ? opts.aggression : 0.5;
      this.rng = opts.rng || F1.mulberry32((opts.seed || 1) * 7919);
      this.reactionDelay = 0.15 + this.rng() * 0.3;
      this.goSeen = false;

      const N = track.samples, L = track.length, maxLat = track.width / 2 - 1.2;
      // ---- racing line ----
      // curvature sign: POSITIVE = right turn (yaw = atan2(tx, tz) increases);
      // inside of a right turn is +lat (normal = up × tangent points right) →
      // apex offset follows the SAME sign as curvature.
      const target = new Float32Array(N);
      for (let i = 0; i < N; i++) target[i] = U.clamp(track.curvature[i] * 280, -maxLat, maxLat);
      const lat = Float32Array.from(target);
      for (let pass = 0; pass < 140; pass++) {
        for (let i = 0; i < N; i++) {
          const p = lat[(i - 1 + N) % N], n = lat[(i + 1) % N];
          lat[i] = 0.20 * target[i] + 0.40 * p + 0.40 * n;
          lat[i] = U.clamp(lat[i], -maxLat, maxLat);
        }
      }
      this.lineLat = Array.from(lat);

      // ---- speed profile ----
      const mu = CP.muBase;
      const prof = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        // wide windowed max curvature — direction reversals (esses) must slow the car
        let k = 0;
        for (let w = -4; w <= 10; w++) k = Math.max(k, Math.abs(track.curvature[(i + w + N) % N]));
        k += 1e-4;
        const denom = CP.mass * k - mu * CP.dfCoeff;
        prof[i] = denom <= 1e-6 ? 200 : Math.sqrt(mu * CP.mass * 9.81 * 0.90 / denom);
        // direction reversals (esses) need transient grip the steady-state math
        // ignores — detect flips across a 4-sample gap so gradual inflections count
        let flips = 0;
        let maxK = 0;
        for (let w = -6; w < 12; w += 4) {
          const cA = track.curvature[(i + w + N) % N];
          const cB = track.curvature[(i + w + 4 + N) % N];
          if (cA * cB < 0) flips++;
        }
        for (let w = -4; w <= 10; w++) maxK = Math.max(maxK, Math.abs(track.curvature[(i + w + N) % N]));
        if (flips >= 1) prof[i] = Math.min(prof[i], 50);            // ~180 km/h through reversals
        else if (maxK > 0.004) prof[i] = Math.min(prof[i], 62);     // ~223 km hood in linked corners
        else prof[i] = Math.min(prof[i], 90);                       // straights (DRS)
      }
      const ds = track.ds;
      for (let wrap = 0; wrap < 3; wrap++) {
        for (let j = N - 1; j >= 0; j--) {
          const nxt = prof[(j + 1) % N];
          const ab = Math.min(52, PC.maxBrakeDecel(nxt)) * 0.92;
          prof[j] = Math.min(prof[j], Math.sqrt(nxt * nxt + 2 * ab * ds));
        }
      }
      for (let wrap = 0; wrap < 3; wrap++) {
        for (let j = 0; j < N; j++) {
          const prv = prof[(j - 1 + N) % N];
          const aa = Math.max(2.5, PC.maxAccel(prv)) * 0.9;
          prof[j] = Math.min(prof[j], Math.sqrt(prv * prv + 2 * aa * ds));
        }
      }
      this._baseProf = Array.from(prof); // pre-skill profile, for setPace()
      this.pace = 1;
      for (let i = 0; i < N; i++) prof[i] = Math.min(prof[i] * this.skill, 95);
      this.speedProf = Array.from(prof);

      // per-driver character
      this.phase1 = this.rng() * 100;
      this.phase2 = this.rng() * 100;
      this.paceJitter = 0.985 + this.rng() * 0.03;
      this.noiseAmp = 0.7 * (1 - this.skill) + 0.06;
      this.passSide = 0;
      this.passHold = 0;
      this.mistakeTimer = 6 + this.rng() * 14;
      this.mistakeActive = 0;
      this.rubber = 1;
      this.avoidOffset = 0;   // smoothed passing offset
      this._tp = new THREE.Vector3();
    }

    /* Difficulty: scale the target speed profile (and how sloppy the
       driver is). pace 1 = original behaviour. */
    setPace(pace) {
      this.pace = pace;
      const k = this.skill * pace;
      for (let i = 0; i < this._baseProf.length; i++) this.speedProf[i] = Math.min(this._baseProf[i] * k, 95);
      this.noiseAmp = pace >= 1 ? 0.03 : 0.7 * Math.max(0, 1 - k) + 0.06;
    }

    reset() {
      this.goSeen = false;
      this.passSide = 0;
      this.passHold = 0;
      this.mistakeTimer = 6 + this.rng() * 14;
      this.mistakeActive = 0;
      this.rubber = 1;
      this.avoidOffset = 0;
      this._stuck = 0;
      this._recoveryT = 0;
      this._lastRaceTime = null;
    }

    profAt(s) {
      const N = this.track.samples;
      let i = Math.round((s / this.track.ds)) % N; if (i < 0) i += N;
      return this.speedProf[i];
    }

    lineAt(s) {
      const N = this.track.samples;
      let i = Math.round((s / this.track.ds)) % N; if (i < 0) i += N;
      return this.lineLat[i];
    }

    _snapToTrack(sAhead, speed) {
      const info = this.track.sampleAt(sAhead);
      const lat = U.clamp(this.lineAt(sAhead), -(this.track.width / 2 - 1.6), this.track.width / 2 - 1.6);
      const ph = this.racer.physics;
      ph.pos.copy(info.pos).addScaledVector(info.normal, lat);
      ph.pos.y = info.pos.y + 0.05;
      ph.yaw = Math.atan2(info.tangent.x, info.tangent.z);
      ph.vel.set(Math.sin(ph.yaw) * speed, 0, Math.cos(ph.yaw) * speed);
      ph.yawRate = 0;
      this._stuck = 0;
      this._recoveryT = 0;
    }

    update(dt, racers, raceState) {
      const r = this.racer, ph = r.physics, track = this.track, N = track.samples;
      const ctl = ph.controls;

      // start reaction
      if (!raceState || raceState.goTime == null || raceState.raceTime < raceState.goTime + this.reactionDelay) {
        ctl.steer = 0; ctl.throttle = 0; ctl.brake = 0;
        return;
      }

      // A race restart rewinds raceTime; discard any recovery state from the old run.
      if (this._lastRaceTime != null && raceState.raceTime + 0.25 < this._lastRaceTime) this.reset();
      this._lastRaceTime = raceState.raceTime;

      const v = Math.max(ph.vLong, 0);
      const s = ph.s;

      // stuck rescue FIRST (beached in gravel / wall-hug): snap back onto the line
      if (ph.speed < 4.5) this._stuck = (this._stuck || 0) + dt;
      else this._stuck = 0;
      if (this._stuck > 3.0) {
        this._snapToTrack(s + 6, 16);
        ctl.steer = 0; ctl.throttle = 0.5; ctl.brake = 0;
        return;
      }

      // Recovery is bounded: reverse briefly to rotate, then pivot forward.
      // Without the timeout a car can reach reverse speed and never satisfy the
      // low-speed rescue, leaving it driving backwards around the circuit forever.
      const needsRecovery = ph.headingDot < 0.15
        || (ph.speed < 2.5 && raceState.raceTime > (raceState.goTime || 0) + 4);
      if (needsRecovery) {
        this._recoveryT = (this._recoveryT || 0) + dt;
        const info = track.sampleAt(s + 8);
        this._tp.copy(info.pos).addScaledVector(info.normal, this.lineAt(s + 8) || 0);
        const dx = this._tp.x - ph.pos.x, dz = this._tp.z - ph.pos.z;
        const ang = U.wrapAngle(Math.atan2(dx, dz) - ph.yaw);
        if (this._recoveryT < 1.8 && ph.headingDot < -0.2) {
          ctl.throttle = 0; ctl.brake = 0.7; ctl.steer = U.clamp(-ang * 1.5, -1, 1);
        } else {
          ctl.steer = U.clamp(ang * 2, -1, 1);
          const inGravel = ph.surface === 'gravel' || ph.surface === 'grass';
          ctl.throttle = ph.headingDot > 0.6 ? (inGravel ? 0.95 : 0.55) : 0.32;
          ctl.brake = 0;
        }
        ctl.drs = false;
        if (this._recoveryT > 4.5) {
          this._snapToTrack(s + 10, 14);
          ctl.steer = 0; ctl.throttle = 0.5; ctl.brake = 0;
        }
        return;
      }
      this._recoveryT = 0;

      // rubber banding (subtle)
      if (F1.AIController.RUBBERBAND) {
        let playerS = 0;
        for (const o of racers) if (o.isPlayer) playerS = o.lap * track.length + o.physics.s;
        const myS = r.lap * track.length + s;
        const gap = playerS - myS;
        const push = this.pace >= 1 ? U.clamp((gap - 40) / 400, 0, 1) * 0.045 : 0;
        const want = gap > 70 ? 1.028 + push : (gap < -70 ? 0.972 : 1);
        this.rubber = U.damp(this.rubber, want, 0.25, dt);
      }

      // occasional mistakes for lower skill
      this.mistakeTimer -= dt;
      if (this.mistakeTimer < 0) {
        this.mistakeTimer = 7 + this.rng() * 16;
        if (this.pace < 1 && this.rng() < (1 - this.skill * this.pace) * 1.6) this.mistakeActive = 1.8;
      }
      if (this.mistakeActive > 0) this.mistakeActive -= dt;

      // launch phase: gentler throttle, no passing moves until strung out
      const launching = raceState.raceTime < (raceState.goTime || 0) + 3.0 || v < 14;

      // ---- avoidance / passing (with commitment + anti-ram) ----
      let ahead = null, aheadDist = 1e9, aheadV = 0, sideBySide = false;
      for (const o of racers) {
        if (o === r) continue;
        const op = o.physics;
        let dsA = op.s - s;
        if (dsA > track.length / 2) dsA -= track.length;
        if (dsA < -track.length / 2) dsA += track.length;
        if (dsA < -4.5 || dsA > 26) continue;
        const latDiff = op.lateral - ph.lateral;
        if (Math.abs(latDiff) > 2.6) continue;
        if (dsA > 1.5 && dsA < aheadDist) { ahead = o; aheadDist = dsA; aheadV = Math.max(op.vLong, 0); }
        if (Math.abs(dsA) <= 4.2) sideBySide = true;
      }
      if (ahead && !launching) {
        if (!this.passSide) {
          const room = track.width / 2 - 1.6;
          let side = (ahead.physics.lateral > ph.lateral) ? -1 : 1;
          if (Math.abs(ahead.physics.lateral + side * 3.4) > room) side = -side;
          this.passSide = side;
        }
        this.passHold = 1.4;
      } else {
        this.passHold = (this.passHold || 0) - dt;
        if (this.passHold <= 0) this.passSide = 0;
      }
      const passOffset = this.passSide ? this.passSide * (3.4 + (ahead && ahead.isPlayer ? 0.55 : 0.15)) : 0;
      this.avoidOffset = U.damp(this.avoidOffset, passOffset, 2.6, dt);

      // ---- steering: pure pursuit on line + avoidance ----
      const look = U.clamp(5 + v * 0.28, 6, 26);
      const sT = s + look;
      const noise = Math.sin(sT * 0.013 + this.phase1) * this.noiseAmp + Math.sin(sT * 0.007 + this.phase2) * this.noiseAmp * 0.7;
      const desiredLat = U.clamp(this.lineAt(sT) + noise + this.avoidOffset, -(track.width / 2 - 1.0), (track.width / 2 - 1.0));
      const info = track.sampleAt(sT);
      this._tp.copy(info.pos).addScaledVector(info.normal, desiredLat);
      const dx = this._tp.x - ph.pos.x, dz = this._tp.z - ph.pos.z;
      const dist = Math.max(Math.hypot(dx, dz), 0.5);
      const ang = U.wrapAngle(Math.atan2(dx, dz) - ph.yaw);
      // classic pure pursuit: δ = L · κ, κ = 2·sin(ang)/ld
      const kappa = 2 * Math.sin(ang) / dist;
      const maxSteer = U.lerp(0.42, 0.088, U.clamp(v / 82, 0, 1));
      // Stanley-style cross-track correction: strong, direct rejoin force
      const eLat = ph.lateral - desiredLat;
      const xtrack = U.clamp(-eLat * 0.055, -0.35, 0.35);
      const steerAngle = U.clamp(kappa * 3.6 + xtrack, -maxSteer * 1.2, maxSteer * 1.2);
      ctl.steer = U.clamp(steerAngle / maxSteer, -1, 1);

      // ---- speed control: exact braking-feasibility feedforward ----
      // vAllowed = min over lookahead of sqrt(vProf² + 2·aBrake·d) — the car can
      // always stop in time for the slowest point ahead.
      let vAllow = 1e9;
      const dsStep = track.ds * 3;
      for (let d = 0; d <= 170; d += dsStep) {
        let vp = this.profAt(s + d) * this.rubber * 0.97 * this.paceJitter;
        if (this.mistakeActive > 0) vp *= 1.05;
        const ab = Math.min(44, F1.CarPhysics.maxBrakeDecel(Math.max(vp, 10))) * 0.80;
        vAllow = Math.min(vAllow, Math.sqrt(vp * vp + 2 * ab * d));
      }
      // traffic: don't ram the car ahead — match speed unless committed alongside
      if (ahead && aheadDist < 13 && Math.abs(this.avoidOffset) < 2.2) {
        vAllow = Math.min(vAllow, aheadV + 1.5 + Math.max(0, aheadDist - 5) * 0.9);
      }
      if (ahead && aheadDist < 6.5) vAllow = Math.min(vAllow, aheadV + 0.8);
      let lift = 0;
      if (ahead && aheadDist < 11) lift = U.clamp((v - aheadV) * 0.07 + (11 - aheadDist) * 0.025, 0, 0.45);
      if (sideBySide) lift = Math.max(lift, 0.3);
      vAllow *= 1 - lift * 0.35;
      if (launching) vAllow = Math.min(vAllow, 46);
      if (v > vAllow + 0.3) {
        ctl.brake = U.clamp((v - vAllow) * 0.45 + 0.15, 0, 1);
        ctl.throttle = 0;
      } else {
        ctl.throttle = U.clamp(0.2 + (vAllow - v) * 0.35, 0, 1);
        ctl.brake = 0;
      }
      // don't power-slide the car away on high-curvature exits
      const curvHere = Math.abs(track.curvature[Math.round(s / track.ds) % N]);
      if (curvHere > 0.012 && v > 22) ctl.throttle = Math.min(ctl.throttle, 0.75);
      // traction control: rear sliding → feed throttle back gently, don't spin
      const tc = this.pace >= 1 ? 1 : 0.5;
      if (ph.slipRear > 0.55) ctl.throttle = Math.min(ctl.throttle, U.lerp(1, 0.35, U.clamp((ph.slipRear - 0.55) / 0.45, 0, 1) * tc));
      if (ph.slipFront > 0.8 && v > 25 && this.pace >= 1) { ctl.throttle = Math.min(ctl.throttle, 0.5); }
      ctl.drs = ph.drsAvail;
    }
  };
  F1.AIController.RUBBERBAND = true;
})();
