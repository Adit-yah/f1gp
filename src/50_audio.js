'use strict';
/* ============================================================
   50_audio.js — Web Audio synthesis (no samples)
   INTEGRATION NOTES:
   - init() MUST be called from a user gesture (menu click / Enter).
     All other methods are safe no-ops before init.
   - Main assigns audio.track = track after construction (used only for
     grandstand proximity zones; absence degrades gracefully).
   - update(dt, racer, racers, raceState) consumes player physics fields
     defensively; physics.gearShift flag is consumed here (set false).
   - event(name, data): 'light'{n}, 'go', 'lap'{isBest}, 'finish',
     'impact'{strength}, 'cut', 'excite'.
   - Engine: V6 firing f = rpm/60*3. saw@f + saw@0.5f + square@2f →
     tanh waveshaper (drive w/ load) → formant BPF (700→2400 Hz) → gain.
     Plus intake noise, turbo whistle, wastegate chirp, limiter flutter,
     shift click + pitch drop.
   ============================================================ */
(function () {
  const U = F1.util;

  F1.AudioSystem = class AudioSystem {
    constructor() {
      this.ctx = null;
      this.ready = false;
      this.muted = false;
      this.track = null;
      this.crowdZones = [];
      this.excitement = 0.25;
      this._prox = [];
    }

    init() {
      if (this.ready) { this.ctx.resume && this.ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;
      if (ctx.state === 'suspended') ctx.resume();

      // master chain
      this.master = ctx.createGain(); this.master.gain.value = 0.9;
      this.comp = ctx.createDynamicsCompressor();
      this.comp.threshold.value = -18; this.comp.knee.value = 12;
      this.comp.ratio.value = 6; this.comp.attack.value = 0.004; this.comp.release.value = 0.18;
      this.master.connect(this.comp); this.comp.connect(ctx.destination);

      // shared looped noise buffer (2 s white)
      const len = ctx.sampleRate * 2;
      this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const noiseSrc = () => {
        const s = ctx.createBufferSource();
        s.buffer = this.noiseBuf; s.loop = true;
        return s;
      };

      /* ---------------- ENGINE ---------------- */
      this.eOsc1 = ctx.createOscillator(); this.eOsc1.type = 'sawtooth';
      this.eOsc2 = ctx.createOscillator(); this.eOsc2.type = 'sawtooth'; this.eOsc2.detune.value = 8;
      this.eOsc3 = ctx.createOscillator(); this.eOsc3.type = 'square';
      this.eG1 = ctx.createGain(); this.eG1.gain.value = 0.5;
      this.eG2 = ctx.createGain(); this.eG2.gain.value = 0.28;
      this.eG3 = ctx.createGain(); this.eG3.gain.value = 0.07;
      this.ePre = ctx.createGain(); this.ePre.gain.value = 0.4;
      this.eShaper = ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) { const x = (i / 512) - 1; curve[i] = Math.tanh(2.6 * x); }
      this.eShaper.curve = curve; this.eShaper.oversample = '2x';
      this.eBPF = ctx.createBiquadFilter(); this.eBPF.type = 'bandpass';
      this.eBPF.frequency.value = 900; this.eBPF.Q.value = 1.1;
      this.eOut = ctx.createGain(); this.eOut.gain.value = 0.0;
      this.eOsc1.connect(this.eG1).connect(this.ePre);
      this.eOsc2.connect(this.eG2).connect(this.ePre);
      this.eOsc3.connect(this.eG3).connect(this.ePre);
      this.ePre.connect(this.eShaper).connect(this.eBPF).connect(this.eOut).connect(this.master);
      this.eOsc1.start(); this.eOsc2.start(); this.eOsc3.start();
      // idle lope LFO
      this.eLFO = ctx.createOscillator(); this.eLFO.frequency.value = 4.2;
      this.eLFOGain = ctx.createGain(); this.eLFOGain.gain.value = 0;
      this.eLFO.connect(this.eLFOGain).connect(this.ePre.gain);
      this.eLFO.start();
      // limiter flutter LFO (gain gated at redline)
      this.limLFO = ctx.createOscillator(); this.limLFO.type = 'triangle'; this.limLFO.frequency.value = 11;
      this.limLFOGain = ctx.createGain(); this.limLFOGain.gain.value = 0;
      this.limLFO.connect(this.limLFOGain).connect(this.eOut.gain);
      this.limLFO.start();

      // intake noise
      this.intakeSrc = noiseSrc();
      this.intakeHP = ctx.createBiquadFilter(); this.intakeHP.type = 'highpass'; this.intakeHP.frequency.value = 2200;
      this.intakeG = ctx.createGain(); this.intakeG.gain.value = 0;
      this.intakeSrc.connect(this.intakeHP).connect(this.intakeG).connect(this.master);
      this.intakeSrc.start();

      // turbo whistle
      this.turbo = ctx.createOscillator(); this.turbo.type = 'sine'; this.turbo.frequency.value = 3200;
      this.turboG = ctx.createGain(); this.turboG.gain.value = 0;
      this.turbo.connect(this.turboG).connect(this.master);
      this.turbo.start();

      /* ---------------- TIRES ---------------- */
      this.skidSrc = noiseSrc();
      this.skidBPF = ctx.createBiquadFilter(); this.skidBPF.type = 'bandpass';
      this.skidBPF.frequency.value = 900; this.skidBPF.Q.value = 5;
      this.skidWob = ctx.createOscillator(); this.skidWob.frequency.value = 6;
      this.skidWobG = ctx.createGain(); this.skidWobG.gain.value = 120;
      this.skidWob.connect(this.skidWobG).connect(this.skidBPF.frequency);
      this.skidWob.start();
      this.skidG = ctx.createGain(); this.skidG.gain.value = 0;
      this.skidSrc.connect(this.skidBPF).connect(this.skidG).connect(this.master);
      this.skidSrc.start();

      /* ---------------- WIND ---------------- */
      this.windSrc = noiseSrc();
      this.windLP = ctx.createBiquadFilter(); this.windLP.type = 'lowpass'; this.windLP.frequency.value = 480;
      this.windG = ctx.createGain(); this.windG.gain.value = 0;
      this.windSrc.connect(this.windLP).connect(this.windG).connect(this.master);
      this.windSrc.start();

      /* ---------------- SURFACE (curb/grass/gravel) ---------------- */
      this.surfSrc = noiseSrc();
      this.surfLP = ctx.createBiquadFilter(); this.surfLP.type = 'lowpass'; this.surfLP.frequency.value = 140;
      this.surfAM = ctx.createOscillator(); this.surfAM.type = 'square'; this.surfAM.frequency.value = 20;
      this.surfAMG = ctx.createGain(); this.surfAMG.gain.value = 0;
      this.surfG = ctx.createGain(); this.surfG.gain.value = 0;
      this.surfAM.connect(this.surfAMG);
      this.surfSrc.connect(this.surfLP); this.surfLP.connect(this.surfG);
      this.surfAMG.connect(this.surfG.gain);
      this.surfG.connect(this.master);
      this.surfSrc.start(); this.surfAM.start();

      /* ---------------- SCRAPE ---------------- */
      this.scrSrc = noiseSrc();
      this.scrBPF = ctx.createBiquadFilter(); this.scrBPF.type = 'bandpass'; this.scrBPF.frequency.value = 1900; this.scrBPF.Q.value = 2.5;
      this.scrG = ctx.createGain(); this.scrG.gain.value = 0;
      this.scrSrc.connect(this.scrBPF).connect(this.scrG).connect(this.master);
      this.scrSrc.start();

      /* ---------------- CROWD ---------------- */
      this.crowdSrc = noiseSrc();
      this.crowdBP = ctx.createBiquadFilter(); this.crowdBP.type = 'bandpass'; this.crowdBP.frequency.value = 520; this.crowdBP.Q.value = 0.6;
      this.crowdG = ctx.createGain(); this.crowdG.gain.value = 0;
      this.crowdSrc.connect(this.crowdBP).connect(this.crowdG).connect(this.master);
      this.crowdSrc.start();

      /* ---------------- PROXIMITY (2 AI slots) ---------------- */
      for (let i = 0; i < 2; i++) {
        const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 300;
        const og = ctx.createGain(); og.gain.value = 0;
        const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
        const nz = noiseSrc();
        const nbp = ctx.createBiquadFilter(); nbp.type = 'bandpass'; nbp.frequency.value = 700; nbp.Q.value = 1;
        const ng = ctx.createGain(); ng.gain.value = 0;
        osc.connect(og).connect(pan); nz.connect(nbp).connect(ng).connect(pan);
        if (pan.pan) pan.connect(this.master); else pan.connect(this.master);
        osc.start(); nz.start();
        this._prox.push({ osc, og, pan, nbp, ng });
      }

      this.ready = true;
    }

    setMuted(m) {
      this.muted = m;
      if (!this.ready) return;
      this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05);
    }

    /* one-shot helper */
    _blip(type, freq0, freq1, dur, gain, filter) {
      const ctx = this.ctx, t = ctx.currentTime;
      const o = ctx.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(freq0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(freq1, 1), t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g);
      if (filter) { g.connect(filter); filter.connect(this.master); }
      else g.connect(this.master);
      o.start(t); o.stop(t + dur + 0.05);
      setTimeout(() => { try { filter && filter.disconnect(); } catch (e) {} }, (dur + 0.2) * 1000);
    }

    _noiseBurst(dur, bpFreq, Q, gain, sweepTo) {
      const ctx = this.ctx, t = ctx.currentTime;
      const s = ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = bpFreq; f.Q.value = Q;
      if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      s.connect(f).connect(g).connect(this.master);
      s.start(t); s.stop(t + dur + 0.05);
    }

    event(name, data) {
      if (!this.ready || this.muted) return;
      data = data || {};
      switch (name) {
        case 'light': this._noiseBurst(0.05, 3400, 3, 0.25); break;
        case 'go': this._noiseBurst(0.6, 500, 0.8, 0.35, 1800); this.excitement = 1; break;
        case 'lap': this._blip('sine', 880, data.isBest ? 1560 : 1180, 0.14, 0.14); break;
        case 'finish':
          this._blip('sawtooth', 233, 233, 0.9, 0.10);
          this._blip('sawtooth', 311, 311, 0.9, 0.08);
          this.crowdCheer(2.6, 0.55);
          this.excitement = 1;
          break;
        case 'impact': this._noiseBurst(0.22, 260, 1, Math.min(0.7, 0.2 + (data.strength || 0.3)), 90);
                       this._noiseBurst(0.12, 2100, 4, 0.12); break;
        case 'cut': this._noiseBurst(0.28, 380, 1.2, 0.10, 1500); break;
        case 'excite': this.excitement = Math.min(1, this.excitement + 0.35); break;
      }
    }

    crowdCheer(dur, gain) {
      if (!this.ready) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const s = ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
      const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 800; f.Q.value = 0.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(gain, t + dur * 0.25);
      g.gain.linearRampToValueAtTime(0.001, t + dur);
      s.connect(f).connect(g).connect(this.master);
      s.start(t); s.stop(t + dur + 0.1);
    }

    update(dt, racer, racers, raceState) {
      if (!this.ready || this.muted) return;
      const ctx = this.ctx, t = ctx.currentTime;
      const ph = racer && racer.physics ? racer.physics : null;
      if (!ph) return;

      const rpm = ph.rpm != null ? ph.rpm : 4000;
      const load = ph.engineLoad != null ? ph.engineLoad : 0;
      const v = ph.speed != null ? ph.speed : 0;

      // gear shift: click + pitch drop + momentary cut
      if (ph.gearShift) {
        ph.gearShift = false;
        this._shiftDrop = 0.1;
        this._noiseBurst(0.05, 2600, 2, 0.22);
      }
      if (this._shiftDrop > 0) this._shiftDrop = Math.max(0, this._shiftDrop - dt);
      const pitchMul = this._shiftDrop > 0 ? 0.68 : 1;

      // engine oscillators — V6 firing frequency
      const f = Math.max(120, rpm / 60 * 3) * pitchMul;
      this.eOsc1.frequency.setTargetAtTime(f, t, 0.02);
      this.eOsc2.frequency.setTargetAtTime(f * 0.5, t, 0.02);
      this.eOsc3.frequency.setTargetAtTime(Math.min(f * 2, 3800), t, 0.02);
      this.eBPF.frequency.setTargetAtTime(700 + (rpm / 15000) * 1700, t, 0.05);
      const eGain = (0.13 + load * 0.42) * (0.45 + 0.55 * U.clamp(rpm / 15000, 0, 1));
      this.eOut.gain.setTargetAtTime(eGain, t, 0.04);
      this.ePre.gain.setTargetAtTime(0.34 + load * 0.5, t, 0.05);
      this.eLFOGain.gain.setTargetAtTime(rpm < 5200 ? 0.10 : 0, t, 0.1);
      // limiter flutter
      this.limLFOGain.gain.setTargetAtTime(rpm > 14500 ? eGain * 0.5 : 0, t, 0.03);

      // intake
      this.intakeG.gain.setTargetAtTime(load * U.clamp(rpm / 12000, 0, 1) * 0.10, t, 0.05);
      // turbo
      this.turbo.frequency.setTargetAtTime(2600 + (rpm / 15000) * 3600, t, 0.06);
      this.turboG.gain.setTargetAtTime(load * 0.022 * U.clamp(rpm / 11000, 0, 1), t, 0.08);
      // wastegate chirp on hard lift at high rpm
      if (this._lastLoad > 0.7 && load < 0.15 && rpm > 10000 && (this._wgCd || 0) <= 0) {
        this._noiseBurst(0.16, 4200, 3, 0.12, 2200);
        this._wgCd = 0.5;
      }
      this._lastLoad = load;
      if (this._wgCd > 0) this._wgCd -= dt;

      // tires
      const slip = Math.max(ph.slipRear || 0, (ph.lockup || 0) * 0.9);
      const skid = (ph.surface === 'asphalt' || ph.surface === 'curb') && v > 6
        ? U.clamp((slip - 0.15) * 2.2, 0, 1) * U.clamp(v / 30, 0.4, 1) : 0;
      this.skidG.gain.setTargetAtTime(skid * 0.34, t, 0.04);
      this.skidBPF.frequency.setTargetAtTime(750 + slip * 500, t, 0.08);

      // wind
      this.windG.gain.setTargetAtTime(Math.pow(U.clamp(v / 90, 0, 1), 2) * 0.4, t, 0.1);
      this.windLP.frequency.setTargetAtTime(380 + U.clamp(v / 90, 0, 1) * 420, t, 0.1);

      // surface
      let surfGain = 0, amDepth = 0, amFreq = 20;
      if (ph.surface === 'curb' && v > 4) { surfGain = 0.4 * U.clamp(v / 40, 0.3, 1); amDepth = surfGain * 0.85; amFreq = U.clamp(v / 4, 6, 48); }
      else if (ph.surface === 'grass') surfGain = 0.3 * U.clamp(v / 25, 0, 1);
      else if (ph.surface === 'gravel') surfGain = 0.5 * U.clamp(v / 25, 0, 1);
      this.surfG.gain.setTargetAtTime(surfGain * (1 - amDepth * 0.5), t, 0.03);
      this.surfAMG.gain.setTargetAtTime(amDepth, t, 0.03);
      this.surfAM.frequency.setTargetAtTime(amFreq, t, 0.05);
      this.surfLP.frequency.setTargetAtTime(ph.surface === 'grass' ? 110 : 160, t, 0.1);

      // scrape
      this.scrG.gain.setTargetAtTime((ph.scrapeStrength || 0) * 0.4, t, 0.03);

      // crowd (grandstand proximity zones by track s)
      let crowdTarget = 0;
      if (this.track) {
        const L = this.track.length;
        if (!this.crowdZones.length) {
          this.crowdZones = [
            { s0: L - 120, s1: 340, level: 1.0 },
            { s0: 940, s1: 1360, level: 0.8 },
            { s0: L - 480, s1: L - 240, level: 0.9 },
          ];
        }
        const s = ph.s;
        const circDist = (a, b) => { const d = Math.abs(a - b); return Math.min(d, L - d); };
        for (const z of this.crowdZones) {
          const inZ = z.s0 <= z.s1
            ? (s >= z.s0 && s <= z.s1)
            : (s >= z.s0 || s <= z.s1);
          const dist = inZ ? 0 : Math.min(circDist(s, z.s0), circDist(s, z.s1), circDist(s, (z.s0 + z.s1) / 2));
          if (dist < 220) crowdTarget = Math.max(crowdTarget, z.level * (1 - dist / 220));
        }
      }
      this.excitement = Math.max(0.25, this.excitement - dt * 0.05);
      this.crowdG.gain.setTargetAtTime(crowdTarget * (0.035 + this.excitement * 0.075), t, 0.3);

      // proximity AI
      if (racers && racers.length) {
        const near = [];
        for (const o of racers) {
          if (o === racer || !o.physics) continue;
          const d = ph.pos.distanceTo(o.physics.pos);
          if (d < 18) near.push({ o, d });
        }
        near.sort((a, b) => a.d - b.d);
        for (let i = 0; i < 2; i++) {
          const slot = this._prox[i];
          const n = near[i];
          if (!n) {
            slot.og.gain.setTargetAtTime(0, t, 0.1);
            slot.ng.gain.setTargetAtTime(0, t, 0.1);
            continue;
          }
          const opp = n.o.physics;
          const oppRpm = opp.rpm != null ? opp.rpm : 8000;
          const rel = (opp.vel.x - ph.vel.x) * (opp.pos.x - ph.pos.x) + (opp.vel.z - ph.vel.z) * (opp.pos.z - ph.pos.z);
          const dop = U.clamp(1 + rel / 220, 0.75, 1.35);
          slot.osc.frequency.setTargetAtTime(Math.max(100, oppRpm / 60 * 3 * 0.5 * dop), t, 0.05);
          const prox = 1 - n.d / 18;
          slot.og.gain.setTargetAtTime(prox * 0.05, t, 0.08);
          slot.ng.gain.setTargetAtTime(prox * prox * 0.12, t, 0.08);
          if (slot.pan.pan) {
            const side = (opp.pos.x - ph.pos.x) * Math.cos(ph.yaw) - (opp.pos.z - ph.pos.z) * Math.sin(ph.yaw);
            slot.pan.pan.setTargetAtTime(U.clamp(side / 8, -1, 1), t, 0.1);
          }
        }
      }
    }
  };
})();
