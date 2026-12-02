'use strict';
/* Scripted cinematic trailer mode. Enable with ?trailer=1, then call
   window.__TRAILER.start() when recording begins. No gameplay files are changed. */
(function () {
  if (!/[?&]trailer=1/.test(location.search)) return;
  if (!window.__F1) return;

  const g = window.__F1;
  const U = F1.util;
  const L = g.track.length;
  const player = g.racers.find(r => r.isPlayer);
  const line = g.track.sampleAt(0);
  const DURATION = 48;
  let time = 0, running = false, done = false;
  let originalDirector = null, originalRace = null, originalAI = [], originalPhysics = [], originalVisibility = [];

  const overlay = document.createElement('div');
  overlay.id = 'trailer-overlay';
  overlay.innerHTML = `
    <style>
      #trailer-overlay { position: fixed; inset: 0; z-index: 500; pointer-events: none; color: #fff;
        font-family: 'Segoe UI', Roboto, Arial, sans-serif; user-select: none; overflow: hidden; }
      #trailer-overlay .bar { position: absolute; left: 0; right: 0; height: 6.2%; background: #020306; z-index: 3; }
      #trailer-overlay .bar.top { top: 0; } #trailer-overlay .bar.bottom { bottom: 0; }
      #trailer-overlay .vignette { position: absolute; inset: 0; z-index: 2;
        background: radial-gradient(circle at 50% 42%, transparent 42%, rgba(0,0,0,0.20) 78%, rgba(0,0,0,0.55) 100%); }
      #trailer-overlay .grain { position: absolute; inset: 0; z-index: 2; opacity: 0.05; mix-blend-mode: soft-light;
        background-image: repeating-radial-gradient(circle at 17% 23%, #fff 0 0.5px, transparent 0.8px 3px); }
      #trailer-overlay .title { position: absolute; left: 50%; top: 44%; transform: translate(-50%,-50%);
        z-index: 4; text-align: center; font-weight: 900; letter-spacing: 5px; line-height: 0.95;
        font-size: clamp(38px, 5.4vw, 78px); text-shadow: 0 8px 34px rgba(0,0,0,0.75); opacity: 0; }
      #trailer-overlay .title small { display: block; margin-bottom: 12px; color: #ff3b30; font-size: 12px; letter-spacing: 6px; }
      #trailer-overlay .sub { position: absolute; left: 50%; top: 57%; transform: translateX(-50%);
        z-index: 4; color: #d5dce6; font-size: 12px; font-weight: 700; letter-spacing: 3px;
        text-align: center; text-shadow: 0 3px 14px #000; opacity: 0; white-space: nowrap; }
      #trailer-overlay .fade { position: absolute; inset: 0; z-index: 6; background: #020306; opacity: 1; }
      #trailer-overlay .flag { position: absolute; right: 7%; bottom: 10%; z-index: 4; display: flex; gap: 5px; opacity: 0; }
      #trailer-overlay .flag i { width: 18px; height: 18px; background: #fff; }
      #trailer-overlay .flag i:nth-child(odd) { background: #111; }
    </style>
    <div class="bar top"></div><div class="bar bottom"></div>
    <div class="vignette"></div><div class="grain"></div>
    <div class="title" id="trailer-title"></div>
    <div class="sub" id="trailer-sub"></div>
    <div class="flag" id="trailer-flag"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
    <div class="fade" id="trailer-fade"></div>`;
  document.body.appendChild(overlay);
  const $title = overlay.querySelector('#trailer-title');
  const $sub = overlay.querySelector('#trailer-sub');
  const $fade = overlay.querySelector('#trailer-fade');
  const $flag = overlay.querySelector('#trailer-flag');

  const V = {
    pos: new THREE.Vector3(), target: new THREE.Vector3(), fwd: new THREE.Vector3(), right: new THREE.Vector3(),
  };

  function wrap(s) { return ((s % L) + L) % L; }
  function smooth(a, b, x) { const t = U.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function fadeWindow(t, a, b, c, d) { return smooth(a, b, t) * (1 - smooth(c, d, t)); }

  function setCamera(pos, target, fov) {
    g.camera.position.copy(pos);
    g.camera.lookAt(target);
    g.camera.fov = fov;
    g.camera.updateProjectionMatrix();
  }

  function place(racer, s, lat, speed, yawOffset) {
    const ph = racer.physics;
    const info = g.track.sampleAt(wrap(s));
    ph.pos.copy(info.pos).addScaledVector(info.normal, lat);
    ph.pos.y = info.pos.y + 0.02;
    ph.yaw = Math.atan2(info.tangent.x, info.tangent.z) + (yawOffset || 0);
    const sp = Math.max(0, speed);
    ph.vel.set(info.tangent.x * sp, 0, info.tangent.z * sp);
    ph.s = wrap(s); ph.lateral = lat; ph.headingDot = Math.cos(yawOffset || 0);
    ph.speed = sp; ph.speedKmh = sp * 3.6; ph.vLong = sp; ph.vLat = 0;
    ph.surface = 'asphalt'; ph.surfaceGrip = 1; ph.scrapeStrength = 0;
    ph.gear = sp < 0.5 ? 1 : U.clamp(1 + Math.floor(sp * 3.6 / 42), 1, 8);
    ph.gearName = sp < 0.5 ? 'N' : String(ph.gear);
    ph.rpm = U.clamp(4200 + (sp * 3.6 % 42) / 42 * 7600, 4200, 14800);
    ph.drsAvail = sp > 52; ph.drsOpen = sp > 55;
    ph.wheelSpin = [sp / 0.36, sp / 0.36, sp / 0.36, sp / 0.36];
    ph.suspension = [0.5, 0.5, 0.5, 0.5];
    ph.controls.steer = 0; ph.controls.throttle = 0; ph.controls.brake = 0; ph.controls.handbrake = false;
    ph.slipRear = 0; ph.slipFront = 0; ph.lockup = 0; ph.longG = 0; ph.latG = 0; ph.yawRate = 0;
    ph.nearestHint = info.i || 0;
  }

  function placeGrid(launchSpeed) {
    for (let i = 0; i < g.racers.length; i++) {
      const s = L - 15 - Math.floor(i / 2) * 11.5 + launchSpeed * 0.12;
      const lat = (i % 2 === 0 ? -1 : 1) * 2.1;
      place(g.racers[i], s, lat, launchSpeed, 0);
    }
  }

  function placePack(baseS, spread) {
    const offsets = [0, -18, -9, 9, 20, 31];
    for (let i = 0; i < g.racers.length; i++) {
      const r = g.racers[i];
      const lat = (i % 2 === 0 ? -1 : 1) * (1.4 + (i % 3) * 0.45);
      place(r, baseS + offsets[i], lat, 62 + (i % 3) * 2.5, 0);
    }
  }

  function behindPlayer(dist, height, lookAhead, fov) {
    const ph = player.physics;
    V.fwd.set(Math.sin(ph.yaw), 0, Math.cos(ph.yaw));
    V.pos.copy(ph.pos).addScaledVector(V.fwd, -dist); V.pos.y += height;
    V.target.copy(ph.pos).addScaledVector(V.fwd, lookAhead); V.target.y += 0.65;
    setCamera(V.pos, V.target, fov);
  }

  function cockpit() {
    const ph = player.physics;
    const sy = Math.sin(ph.yaw), cy = Math.cos(ph.yaw);
    V.pos.set(ph.pos.x + sy * 0.38, ph.pos.y + 0.74, ph.pos.z + cy * 0.38);
    V.target.set(V.pos.x + sy * 10, V.pos.y - 0.55, V.pos.z + cy * 10);
    setCamera(V.pos, V.target, 68);
  }

  function orbitPlayer(angle, radius, height, fov, targetY) {
    const ph = player.physics;
    V.pos.set(ph.pos.x + Math.cos(angle) * radius, ph.pos.y + height, ph.pos.z + Math.sin(angle) * radius);
    V.target.copy(ph.pos); V.target.y += targetY == null ? 0.42 : targetY;
    setCamera(V.pos, V.target, fov);
  }

  function trackside(s, side, height, distance, fov) {
    const info = g.track.sampleAt(wrap(s));
    V.pos.copy(info.pos).addScaledVector(info.normal, side * distance); V.pos.y += height;
    V.target.copy(player.physics.pos); V.target.y += 0.45;
    setCamera(V.pos, V.target, fov);
  }

  function showHUD(on) { g.hud.root.style.display = on ? '' : 'none'; }
  function title(html, sub, opacity) {
    $title.innerHTML = html || '';
    $sub.textContent = sub || '';
    $title.style.opacity = opacity == null ? 0 : opacity;
    $sub.style.opacity = opacity == null ? 0 : opacity;
  }

  function update(dt) {
    if (!running || done) return;
    time = Math.min(DURATION, time + dt);
    const t = time;
    g.race.state = 'racing';
    g.race.raceTime = Math.max(0, t - 4);
    g.race.lights = t < 4 ? U.clamp(Math.floor(t / 0.72), 0, 5) : 0;
    g.env.setStartLights(g.race.lights);
    showHUD(false);
    $flag.style.opacity = 0;

    if (t < 4) {
      placeGrid(0);
      for (const r of g.racers) r.visual.group.visible = true;
      const info = g.track.sampleAt(6);
      V.pos.copy(info.pos).addScaledVector(info.tangent, -14).addScaledVector(info.normal, 2.5); V.pos.y += 2.2;
      V.target.copy(info.pos); V.target.y += 6.3;
      setCamera(V.pos, V.target, 36);
      $fade.style.opacity = 1 - smooth(0.2, 1.2, t);
      title('', '', 0);
      return;
    }

    if (t < 8) {
      const k = t - 4;
      placeGrid(k * 11);
      for (const r of g.racers) r.visual.group.visible = true;
      if (k < 1.8) {
        const info = g.track.sampleAt(0);
        V.pos.copy(info.pos).addScaledVector(info.normal, -10); V.pos.y += 1.1;
        V.target.copy(player.physics.pos); V.target.y += 0.6;
        setCamera(V.pos, V.target, 46);
      } else {
        behindPlayer(7.5 + k, 2.0, 7, 58);
      }
      $fade.style.opacity = 0;
      title('', '', 0);
      return;
    }

    if (t < 15) {
      for (const r of g.racers) r.visual.group.visible = r === player;
      place(player, 70 + (t - 8) * 3.5, 0, 7, 0);
      player.visual.setCockpitMode(false);
      if (t < 10.6) {
        const a = -0.8 + (t - 8) * 0.55;
        orbitPlayer(a, 6.4, 1.65, 42);
      } else if (t < 12.7) {
        orbitPlayer(Math.PI / 2 + (t - 10.6) * 0.18, 7.2, 1.25, 40);
      } else if (t < 14.1) {
        orbitPlayer(Math.PI + (t - 12.7) * 0.30, 6.0, 1.8, 40);
      } else {
        cockpit();
      }
      $fade.style.opacity = 0;
      title('<small>GRAND PRIX</small>DEL SOLE', 'CHASE THE GOLDEN HOUR', fadeWindow(t, 8.4, 9.2, 10.2, 11.0));
      return;
    }

    if (t < 21) {
      for (const r of g.racers) r.visual.group.visible = true;
      placeGrid(0);
      player.visual.setCockpitMode(false);
      if (t < 17.2) {
        const z = -105 + (t - 15) * 18;
        V.pos.set(-464, 3.0, z); V.target.set(-480, 1.0, z + 18);
        setCamera(V.pos, V.target, 48);
      } else if (t < 19.2) {
        V.pos.set(-522, 8.5, 18); V.target.set(-476, 1.0, -4);
        setCamera(V.pos, V.target, 52);
      } else {
        const ph = player.physics;
        V.pos.set(ph.pos.x + 2.4, ph.pos.y + 1.25, ph.pos.z + 2.6);
        V.target.set(ph.pos.x, ph.pos.y + 0.62, ph.pos.z + 0.2);
        setCamera(V.pos, V.target, 44);
      }
      $fade.style.opacity = 0;
      title('3.7 KM · 12 CORNERS · 3 LAPS', 'SIX DRIVERS. ONE GOLDEN HOUR.', fadeWindow(t, 15.4, 16.2, 18.4, 19.2));
      return;
    }

    if (t < 34) {
      showHUD(true);
      for (const r of g.racers) r.visual.group.visible = true;
      const base = 120 + (t - 21) * 58;
      placePack(base, 1);
      player.visual.setCockpitMode(false);
      const shot = Math.floor((t - 21) / 2.15);
      switch (shot % 6) {
        case 0: behindPlayer(8.2, 2.2, 8, 61); break;
        case 1: cockpit(); player.visual.setCockpitMode(true); break;
        case 2: trackside(base + 28, 1, 4.5, 15, 42); break;
        case 3: behindPlayer(6.2, 1.25, 9, 66); break;
        case 4: trackside(base + 45, -1, 8.5, 20, 38); break;
        default: behindPlayer(10.5, 4.2, 10, 55); break;
      }
      $fade.style.opacity = 0;
      title('', '', 0);
      return;
    }

    if (t < 40) {
      showHUD(true);
      for (const r of g.racers) r.visual.group.visible = true;
      const base = L - 430 + (t - 34) * 72;
      placePack(base, 1);
      player.visual.setCockpitMode(false);
      if (t < 36.8) {
        trackside(base + 35, 1, 3.2, 13, 46);
      } else if (t < 38.8) {
        behindPlayer(8.5, 2.0, 10, 64);
      } else {
        const info = g.track.sampleAt(0);
        V.pos.copy(info.pos).addScaledVector(info.normal, -11); V.pos.y += 2.0;
        V.target.copy(player.physics.pos); V.target.y += 0.5;
        setCamera(V.pos, V.target, 44);
      }
      $fade.style.opacity = 0;
      $flag.style.opacity = t > 39.2 ? smooth(39.2, 39.8, t) : 0;
      title('', '', 0);
      return;
    }

    if (t < 45) {
      showHUD(false);
      for (const r of g.racers) r.visual.group.visible = r === player;
      place(player, 18, 0, 0, 0);
      player.visual.setCockpitMode(false);
      orbitPlayer(0.5 + (t - 40) * 0.35, 6.8, 1.8, 42);
      $fade.style.opacity = 0;
      title('<small>GRAND PRIX</small>DEL SOLE', 'CHASE THE GOLDEN HOUR', fadeWindow(t, 40.2, 41.0, 44.2, 45.0));
      return;
    }

    showHUD(false);
    for (const r of g.racers) r.visual.group.visible = true;
    orbitPlayer(1.2 + (t - 45) * 0.15, 8.5, 2.2, 44);
    $fade.style.opacity = smooth(46.8, 48.0, t);
    title('GRAND PRIX DEL SOLE', 'START YOUR ENGINE', 1 - smooth(47.0, 47.8, t));
    if (t >= DURATION) done = true;
  }

  function start() {
    if (running) return;
    running = true; done = false; time = 0;
    originalDirector = g.director.update;
    originalRace = g.race.update;
    originalAI = g.racers.map(r => r.ai ? r.ai.update : null);
    originalPhysics = g.racers.map(r => r.physics.update);
    originalVisibility = g.racers.map(r => r.visual.group.visible);
    g.director.update = update;
    g.race.update = function () {};
    for (let i = 0; i < g.racers.length; i++) {
      if (originalAI[i]) g.racers[i].ai.update = function () {};
      g.racers[i].physics.update = function () {};
    }
    g.race.state = 'racing';
    g.hud.hideMenu(); g.hud.hideResults(); g.hud.hidePause();
  }

  function reset() {
    running = false; done = false; time = 0;
    if (originalDirector) g.director.update = originalDirector;
    if (originalRace) g.race.update = originalRace;
    for (let i = 0; i < g.racers.length; i++) {
      if (originalAI[i]) g.racers[i].ai.update = originalAI[i];
      g.racers[i].physics.update = originalPhysics[i];
      g.racers[i].visual.group.visible = originalVisibility[i];
    }
    showHUD(true);
    overlay.style.display = 'none';
  }

  function seek(t) {
    if (!running) start();
    time = U.clamp(t, 0, DURATION);
    done = false;
    update(0);
  }

  function renderAt(t) {
    if (!running) start();
    time = U.clamp(t, 0, DURATION);
    done = false;
    update(0);
    for (const r of g.racers) r.visual.update(0, r.physics);
    g.renderer.render(g.scene, g.camera);
  }

  window.__TRAILER = { start, reset, seek, renderAt, get time() { return time; }, get running() { return running; }, get done() { return done; }, duration: DURATION };
  overlay.style.display = 'block';
  showHUD(false);
})();
