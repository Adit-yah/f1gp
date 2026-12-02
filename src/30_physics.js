'use strict';
/* ============================================================
   30_physics.js — F1 vehicle dynamics (slip-based bicycle model)
   INTEGRATION NOTES:
   - update(dt) must be called with FIXED dt (1/120 s) from an accumulator.
   - controls = { steer (-1..1, right +), throttle (0..1), brake (0..1), drs }
     written externally before update.
   - Derived performance (design targets, verified by construction):
       0-100 km/h ≈ 2.6-2.8 s (traction limited, ~9.5 m/s² growing with df)
       top speed ≈ 332 km/h (drag limited in 8th @ ~11.8k rpm; +6 with DRS)
       braking 300→100 km/h ≈ 2.1-2.4 s (5.5g @ 250 km/h)
       lateral ≈ 4.3-4.5 g flat-out @ 240 km/h, ≈ 2.4 g @ 100 km/h
   - DRS is automatic: opens when speed > 180 km/h, steering small,
     throttle > 0.85 (F1-game style), reduces drag 14% / df 12%.
   - Gearbox: full auto w/ 70 ms torque cut (gearShift flag set for audio).
     Reverse engages when held on brake at standstill.
   - Exposes scrapeStrength (0..1) for audio while touching walls.
   - AI helper statics: CarPhysics.maxLatAccel(v), maxBrakeDecel(v), maxAccel(v).
   ============================================================ */
(function () {
  const U = F1.util;

  F1.PHYS_CONSTS = {
    mass: 798, wheelbase: 3.6, a: 1.8, b: 1.8, cogH: 0.32, Iz: 1050,
    muBase: 1.9, dfCoeff: 2.4, dragCoeff: 1.0, dfFrontSplit: 0.45,
    brakeBias: 0.56, brakeMaxForce: 26000, brakeTorqueCut: 0,
    tireB: 11.0, tireC: 1.55, idleRpm: 4000, maxRpm: 15000, shiftRpm: 12350,
    downRpm: 7900, powerKw: 786, rWheel: 0.36,
    ratios: [11.4, 10.10, 8.95, 7.93, 7.03, 6.23, 5.52, 4.89],
    gripMulPlayer: 1.0,
  };
  const C = F1.PHYS_CONSTS;

  function torqueAt(rpm) {
    // Nm at crank — rises to flat 680 Nm from 9500, falls after 12500
    if (rpm <= 4000) return 330;
    if (rpm < 9500) return 330 + (rpm - 4000) / 5500 * 350;
    if (rpm <= 12500) return 680;
    return Math.max(120, 680 - (rpm - 12500) / 2500 * 560);
  }

  F1.CarPhysics = class CarPhysics {
    constructor(opts = {}) {
      this.track = opts.track;
      this.isPlayer = !!opts.isPlayer;
      this.tuning = Object.assign({ gripMul: 1, powerMul: 1 }, opts.tuning);
      this.controls = { steer: 0, throttle: 0, brake: 0, handbrake: false, drs: false };

      this.pos = new THREE.Vector3();
      this.vel = new THREE.Vector3();
      this.yaw = 0;
      this.yawRate = 0;
      this.speed = 0; this.speedKmh = 0;
      this.vLong = 0; this.vLat = 0;
      this.latG = 0; this.longG = 0;
      this.rpm = C.idleRpm; this.gear = 1; this.gearName = 'N';
      this.engineLoad = 0; this.gearShift = false;
      this.wheelSpin = [0, 0, 0, 0];
      this.steerAngle = 0;
      this.slipFront = 0; this.slipRear = 0; this.lockup = 0;
      this.surface = 'asphalt'; this.surfaceGrip = 1;
      this.drsOpen = false; this.drsAvail = false;
      this.suspension = [0.5, 0.5, 0.5, 0.5];
      this.s = 0; this.lateral = 0; this.headingDot = 1; this.nearestHint = 0;
      this.scrapeStrength = 0;
      this._axPrev = 0;
      this._shiftTimer = 0;
      this._temp = { f: new THREE.Vector3(), r: new THREE.Vector3(), fwd: { x: 0, z: 1 } };
    }

    reset(slot) {
      this.pos.copy(slot.pos);
      this.yaw = slot.yaw;
      this.vel.set(0, 0, 0);
      this.controls.steer = 0; this.controls.throttle = 0;
      this.controls.brake = 0; this.controls.handbrake = false; this.controls.drs = false;
      this.yawRate = 0; this.vLong = 0; this.vLat = 0;
      this.gear = 1; this.rpm = C.idleRpm;
      this.steerAngle = 0; this._shiftTimer = 0;
      this.nearestHint = 0;
      const n = this.track.nearest(this.pos, 0, { x: Math.sin(this.yaw), z: Math.cos(this.yaw) });
      this.s = n.s; this.lateral = n.lat; this.nearestHint = n.hint;
      this.pos.y = this.track.groundInfo(this.s, this.lateral).height;
    }

    applyPush(impulse, posShift) {
      this.vel.addScaledVector(impulse, 1 / C.mass);
      if (posShift) this.pos.add(posShift);
    }

    /* ------ AI helpers ------ */
    static maxLatAccel(v) {
      return C.muBase * (9.81 * C.mass + C.dfCoeff * v * v) / C.mass;
    }
    static maxBrakeDecel(v) {
      return (C.muBase * (9.81 * C.mass + C.dfCoeff * v * v) + C.dragCoeff * v * v) / C.mass;
    }
    static maxAccel(v) {
      const gripA = C.muBase * (0.54 * 9.81 * C.mass + 0.55 * C.dfCoeff * v * v) / C.mass;
      const powA = (C.powerKw * 1000) / Math.max(v, 8) / C.mass;
      return Math.min(gripA, powA) * 0.94;
    }

    update(dt) {
      const track = this.track;
      const ctl = this.controls;

      // ---- steering (speed-sensitive, rate-limited rack) ----
      const vAbs = Math.abs(this.vLong);
      const maxSteer = U.lerp(0.42, 0.088, U.clamp(vAbs / 82, 0, 1));
      const target = ctl.steer * maxSteer;
      const rate = U.lerp(5.5, 2.6, U.clamp(vAbs / 82, 0, 1));
      this.steerAngle = U.moveTowards(this.steerAngle, target, rate * maxSteer * dt * 2.2);
      this.steerAngle = U.clamp(this.steerAngle, -maxSteer, maxSteer);

      // ---- local velocities ----
      const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
      this.vLong = this.vel.x * sinY + this.vel.z * cosY;
      this.vLat = this.vel.x * cosY - this.vel.z * sinY;
      this.speed = Math.hypot(this.vel.x, this.vel.z);
      this.speedKmh = this.speed * 3.6;

      // ---- surface ----
      const ground = track.groundInfo(this.s, this.lateral);
      this.surface = ground.surface;
      this.surfaceGrip = ground.grip;
      const muEff = C.muBase * ground.grip * this.tuning.gripMul;

      // ---- vertical loads (weight transfer + downforce) ----
      const dfTotal = C.dfCoeff * this.vLong * this.vLong * (this.drsOpen ? 0.88 : 1);
      const transfer = C.mass * this._axPrev * C.cogH / C.wheelbase;
      let FzF = 0.46 * C.mass * 9.81 - transfer + C.dfFrontSplit * dfTotal;
      let FzR = 0.54 * C.mass * 9.81 + transfer + (1 - C.dfFrontSplit) * dfTotal;
      FzF = Math.max(120, FzF); FzR = Math.max(120, FzR);

      // ---- slip angles ----
      const vRef = Math.max(vAbs, 2.5);
      const alphaF = Math.atan2(this.vLat + this.yawRate * C.a, vRef) - this.steerAngle;
      const alphaR = Math.atan2(this.vLat - this.yawRate * C.b, vRef);
      const tire = (a) => Math.sin(C.tireC * Math.atan(C.tireB * a));
      let FyF = -muEff * FzF * tire(alphaF);
      let FyR = -muEff * FzR * tire(alphaR);

      // ---- gearbox / engine ----
      if (this._shiftTimer > 0) this._shiftTimer -= dt;
      const ratio = this.gear > 0 ? C.ratios[this.gear - 1] : -3.2;
      let rpm = Math.abs(this.vLong) / C.rWheel * ratio * 9.5493;
      let launchBoost = 0;
      if (this.gear > 0 && vAbs < 2.5) {
        rpm = C.idleRpm + ctl.throttle * 6200;
        launchBoost = 1;
      }
      this.rpm = U.clamp(rpm, C.idleRpm * 0.9, C.maxRpm);
      // auto shifts
      if (this.gear > 0 && this._shiftTimer <= 0) {
        if (this.rpm > C.shiftRpm && this.gear < 8 && ctl.throttle > 0.25 && vAbs > 8) {
          this.gear++; this._shiftTimer = 0.07; this.gearShift = true;
        } else if (this.rpm < C.downRpm && this.gear > 1) {
          this.gear--; this._shiftTimer = 0.06; this.gearShift = true;
        }
      }
      // reverse: hold S at a standstill to engage; S accelerates backward,
      // W brakes / returns to forward once (nearly) stopped.
      if (this.gear > 0 && ctl.brake > 0.5 && this.vLong < 0.4 && ctl.throttle < 0.1) {
        this.gear = -1;
      } else if (this.gear === -1 && ctl.throttle > 0.3 && this.vLong > -0.5) {
        this.gear = 1;
      }
      this.gearName = this.gear === -1 ? 'R' : (this.speed < 0.6 ? 'N' : String(this.gear));

      // ---- longitudinal forces ----
      const throttle = this._shiftTimer > 0 ? 0 : ctl.throttle;
      this.engineLoad = U.clamp(this._shiftTimer > 0 ? 0.12 : ctl.throttle, 0, 1);
      let Fdrive = 0;
      if (this.gear > 0) {
        Fdrive = torqueAt(this.rpm) * C.ratios[this.gear - 1] * 0.92 / C.rWheel
          * throttle * this.tuning.powerMul;
      } else if (this.gear === -1) {
        // in reverse, S (brake axis) drives backward and W acts as the brake;
        // thrust cuts off past ~32 km/h so the slip model never sees fast
        // backward driving
        Fdrive = this.vLong < -9 ? 0 : -2800 * ctl.brake;
      }

      // engine braking + rolling resistance + surface drag
      let Fresist = 0.014 * C.mass * 9.81;
      if (this.gear > 0 && throttle < 0.05 && vAbs > 2) Fresist += Math.min(1600, 800 + this.rpm * 0.05);
      if (ground.surface === 'grass') Fresist += 1300 + 42 * this.speed;
      // gravel must stay slow but never trap the car: drag is kept below the
      // grip-limited drive force (~3.6 kN) so full throttle always crawls out
      if (ground.surface === 'gravel') Fresist += 1500 + 38 * this.speed;
      if (ground.surface === 'curb') Fresist += 220;
      const drag = C.dragCoeff * this.vLong * this.vLong * (this.drsOpen ? 0.86 : 1);

      // brakes (with near-ideal distribution; combined slip can still lock a corner)
      let FbrakeDemandF = 0, FbrakeDemandR = 0;
      const handbrake = ctl.handbrake ? 1 : 0;
      const brakeIn = this.gear === -1 ? ctl.throttle : Math.max(ctl.brake, handbrake * 0.65);
      if (brakeIn > 0.02 && vAbs > 0.4) {
        const total = brakeIn * C.brakeMaxForce;
        FbrakeDemandF = total * C.brakeBias;
        FbrakeDemandR = total * (1 - C.brakeBias) + handbrake * C.brakeMaxForce * 0.55;
      }

      // ---- friction circle per axle ----
      const dirLong = this.vLong >= 0 ? 1 : -1;
      let FxF = -FbrakeDemandF * dirLong;
      let FxR = Fdrive - FbrakeDemandR * dirLong;
      let clippedR = false, clippedF = false;
      const capF = muEff * FzF, capR = muEff * FzR * (1 - handbrake * 0.32);
      // rear: combine drive/brake with lateral
      let magR = Math.hypot(FxR, FyR);
      if (magR > capR) {
        clippedR = true;
        const k = capR / magR;
        FxR *= k; FyR *= k;
      }
      let magF = Math.hypot(FxF, FyF);
      if (magF > capF) {
        clippedF = true;
        const k = capF / magF;
        FxF *= k; FyF *= k;
      }

      // ---- integrate (forces in body frame → world) ----
      const FxTot = FxF + FxR - dirLong * (drag + Fresist * (vAbs > 0.3 ? 1 : 0));
      const FyTot = FyF + FyR;
      const ax = FxTot / C.mass, ay = FyTot / C.mass;
      const fx = sinY * ax + cosY * ay;
      const fz = cosY * ax - sinY * ay;
      this.vel.x += fx * dt;
      this.vel.z += fz * dt;
      this.longG = ax / 9.81; this.latG = ay / 9.81;
      this._axPrev = ax;

      const torque = C.a * FyF - C.b * FyR;
      this.yawRate += (torque / C.Iz) * dt;
      this.yawRate *= (1 - Math.min(0.5, (0.35 + vAbs * 0.004) * dt)); // mild yaw damping
      // low-speed kinematic steering blend. SIGNED vLong: like a real car,
      // reversing with a steering input rotates the car the opposite way
      // (backing up with A swings the tail left, nose right).
      const kinYaw = U.clamp((this.vLong / C.wheelbase) * Math.tan(this.steerAngle), -1.4, 1.4);
      const wKin = U.clamp(1 - vAbs / 5, 0, 1);
      this.yawRate = this.yawRate * (1 - wKin) + kinYaw * wKin;
      this.yaw += this.yawRate * dt;

      this.pos.x += this.vel.x * dt;
      this.pos.z += this.vel.z * dt;

      // ---- track position / ground height ----
      this._temp.fwd.x = Math.sin(this.yaw);
      this._temp.fwd.z = Math.cos(this.yaw);
      const near = track.nearest(this.pos, this.nearestHint, this._temp.fwd);
      this.s = near.s; this.lateral = near.lat;
      this.headingDot = near.headingDot; this.nearestHint = near.hint;
      const g2 = track.groundInfo(this.s, this.lateral);
      this.pos.y = g2.height;

      // ---- walls ----
      this.scrapeStrength = Math.max(0, this.scrapeStrength - dt * 8);
      const wall = track.wallLatAt(this.s, this.lateral);
      if (Math.abs(this.lateral) > wall) {
        const i = near.hint;
        const nrm = track.normals[i];
        const sign = Math.sign(this.lateral);
        const over = Math.abs(this.lateral) - wall;
        this.pos.x -= nrm.x * sign * over;
        this.pos.z -= nrm.z * sign * over;
        this.lateral = sign * wall;
        const vOut = this.vel.x * nrm.x * sign + this.vel.z * nrm.z * sign;
        if (vOut > 0) {
          this.vel.x -= nrm.x * sign * vOut * 1.4;
          this.vel.z -= nrm.z * sign * vOut * 1.4;
        }
        // scrub speed along the wall
        this.vel.multiplyScalar(1 - Math.min(0.42, 1.1 * dt));
        this.scrapeStrength = Math.min(1, 0.4 + Math.abs(vOut) / 10);
      }

      // ---- DRS ----
      this.drsAvail = this.speed > 50 && Math.abs(ctl.steer) < 0.3 && this.surface === 'asphalt';
      this.drsOpen = this.drsAvail && ctl.throttle > 0.85;

      // ---- exposed slip state ----
      this.slipFront = U.clamp(Math.abs(alphaF) / 0.15, 0, 1);
      this.slipRear = U.clamp(Math.abs(alphaR) / 0.15, 0, 1) + (clippedR && Math.abs(Fdrive) > 100 ? 0.35 : 0);
      this.slipRear = U.clamp(this.slipRear, 0, 1);
      this.lockup = U.clamp((clippedF ? 0.55 : 0) + (brakeIn > 0.6 && Math.abs(alphaF) > 0.1 ? 0.45 : 0) + handbrake * 0.35, 0, 1);

      // ---- wheels + suspension visuals ----
      const wBase = this.vLong / C.rWheel;
      const overspin = clippedR && Fdrive > 200 ? 1.35 : 1.0;
      const lockF = this.lockup > 0.5 ? 0.15 : 1.0;
      this.wheelSpin[0] = wBase * lockF; this.wheelSpin[1] = wBase * lockF;
      this.wheelSpin[2] = wBase * overspin; this.wheelSpin[3] = wBase * overspin;
      // suspension reacts to load transfer only (aero squash excluded)
      const staticCorner = C.mass * 9.81 * 0.25;
      const susF = U.clamp(0.5 - transfer / 2 / 3200, 0, 1);
      const susR = U.clamp(0.5 + transfer / 2 / 3200, 0, 1);
      this.suspension[0] = U.damp(this.suspension[0], susF, 12, dt);
      this.suspension[1] = this.suspension[0];
      this.suspension[2] = U.damp(this.suspension[2], susR, 12, dt);
      this.suspension[3] = this.suspension[2];
      void staticCorner;

      // NaN guard
      if (!isFinite(this.vel.x) || !isFinite(this.pos.x) || !isFinite(this.yawRate)) {
        this.vel.set(0, 0, 0); this.yawRate = 0;
      }
    }
  };
})();
