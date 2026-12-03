'use strict';
/* ============================================================
   80_main.js — game assembly & main loop (integrator)
   ============================================================ */
(function () {
  const U = F1.util;

  // ---------------- renderer / scene ----------------
  function showBootError(message) {
    if (document.getElementById('f1boot')) return;
    const d = document.createElement('div');
    d.id = 'f1boot';
    d.style.cssText = 'position:fixed;inset:0;background:rgba(6,9,15,0.96);z-index:10000;display:flex;' +
      'align-items:center;justify-content:center;font-family:Segoe UI,Arial,sans-serif;color:#eef1f5;text-align:center;';
    const box = document.createElement('div');
    box.style.cssText = 'max-width:460px;padding:28px;';
    const title = document.createElement('div');
    title.textContent = 'UNABLE TO START RACE';
    title.style.cssText = 'font-size:26px;font-weight:900;letter-spacing:2px;margin-bottom:12px;';
    const body = document.createElement('div');
    body.textContent = message;
    body.style.cssText = 'font-size:15px;line-height:1.6;color:#9fb2c8;margin-bottom:22px;';
    const btn = document.createElement('button');
    btn.textContent = 'RELOAD GAME';
    btn.style.cssText = 'background:#00d2be;color:#062a20;border:none;border-radius:3px;padding:12px 28px;' +
      'font:900 15px Segoe UI,Arial,sans-serif;letter-spacing:2px;cursor:pointer;';
    btn.addEventListener('click', () => location.reload());
    box.append(title, body, btn);
    d.appendChild(box);
    document.body.appendChild(d);
  }

  // NOTE: no powerPreference — 'high-performance' can select a blocked discrete
  // GPU on hybrid-GPU Windows machines, yielding a black canvas with no errors.
  function createRenderer() {
    try {
      const r = new THREE.WebGLRenderer({ antialias: true });
      r.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      r.setSize(window.innerWidth, window.innerHeight);
      r.shadowMap.enabled = true;
      r.shadowMap.type = THREE.PCFSoftShadowMap;
      r.outputEncoding = THREE.sRGBEncoding;
      r.toneMapping = THREE.ACESFilmicToneMapping;
      r.toneMappingExposure = 0.92;
      return r;
    } catch (err) {
      showBootError('The 3D renderer could not start. Check that WebGL is enabled and hardware acceleration is available, then reload.');
      throw err;
    }
  }
  let renderer = createRenderer();
  document.body.appendChild(renderer.domElement);

  // Rebuild the renderer on a FRESH canvas after GPU context death (background
  // tab eviction, driver resets). Three.js r128 cannot revive a lost context,
  // but a new renderer re-uploads the whole scene from CPU-side data. Game
  // state is pure JS, so the race continues seamlessly.
  let rebuildCount = 0;
  function rebuildRenderer() {
    rebuildCount++;
    try { renderer.dispose(); } catch (e) { /* already dead */ }
    if (renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
    renderer = createRenderer();
    document.body.appendChild(renderer.domElement);
    scene.traverse(o => {
      if (o.material) {
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) m.needsUpdate = true;
      }
    });
    fitRenderer();
    renderer.render(scene, camera);
  }

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.3, 4000);

  F1.buildEnvironment._renderer = renderer;
  const track = new F1.Track(F1.TRACK_POINTS, F1.CONFIG.SAMPLES);
  const env = F1.buildEnvironment(scene, track);

  const input = new F1.Input();
  const audio = new F1.AudioSystem();
  audio.track = track;

  const director = new F1.CameraDirector(camera, track);
  const hud = new F1.HUD(env.minimap);

  // ---------------- racers ----------------
  const PLAYER_SLOT = 3; // P4 on the grid
  const aiSkills = [1.005, 0.992, 0.978, 0.958, 0.938];
  const racers = [];
  let aiCount = 0;
  for (let slot = 0; slot < 6; slot++) {
    const isPlayer = slot === PLAYER_SLOT;
    const team = isPlayer ? F1.TEAMS[0] : F1.TEAMS[1 + aiCount];
    const physics = new F1.CarPhysics({
      track, isPlayer,
      tuning: isPlayer ? { gripMul: 1.0, powerMul: 1.0 } : { gripMul: 0.985, powerMul: 0.99 },
    });
    physics.reset(track.gridSlots[slot]);
    const visual = F1.buildCarVisual(team, { isPlayer });
    scene.add(visual.group);
    scene.add(visual.getSkidMesh());
    scene.add(visual.getSmokePoints());
    scene.add(visual.getSparkPoints());
    const racer = {
      team, name: team.driver, tla: team.tla, isPlayer,
      physics, visual, ai: null,
      lap: 1, sPrev: physics.s, lapStartTime: 0, lastLap: null, bestLap: null,
      finished: false, finishTime: null, position: slot + 1, gridPosition: slot + 1,
      crossedOnce: false, settingBest: false,
    };
    if (!isPlayer) {
      racer.ai = new F1.AIController(racer, track, {
        skill: aiSkills[aiCount], aggression: 0.5 + aiCount * 0.08,
        seed: 101 + aiCount * 37, rng: F1.mulberry32(31 + aiCount * 977),
      });
      aiCount++;
    }
    racers.push(racer);
  }
  const player = racers[PLAYER_SLOT];

  // ---------------- race controller wiring ----------------
  const race = new F1.RaceController({ env, laps: F1.CONFIG.LAPS });
  race.reset(racers);
  race._gridPos = track.gridSlots[PLAYER_SLOT].pos.clone();
  race.onLight = (n) => audio.event('light', { n });
  race.onGo = (info) => {
    audio.event('go');
    if (info && info.jumpStart) hud.flashCenter('JUMP START! +2s PENALTY', 2000);
    else hud.flashCenter('LIGHTS OUT!', 1000, 'go');
  };
  race.onPlayerLap = (info) => {
    audio.event('lap', { isBest: info.isBest });
    if (info.finished) {
      hud.flashCenter('CHEQUERED FLAG', 2500, 'go');
      audio.event('finish');
    } else if (info.prevBest != null && info.lapTime != null) {
      const d = info.lapTime - info.prevBest;
      if (Math.abs(d) < 60) hud.flashDelta((d >= 0 ? '+' : '−') + Math.abs(d).toFixed(3), d >= 0 ? 'pos' : 'neg');
    }
  };
  race.onFinish = (rows) => {
    hud.showResults(rows, 'GRAND PRIX DEL SOLE · 3 LAPS');
  };

  // ---------------- AI difficulty ----------------
  const DIFFICULTY = {
    EASY:   { pace: 0.90, grip: 0.97,  power: 0.95 },
    MEDIUM: { pace: 1.00, grip: 1.0,   power: 1.0 },  // same car as the player, clean driving
    HARD:   { pace: 1.04, grip: 1.03,  power: 1.03 },
  };
  let difficulty = 'MEDIUM';
  try { const d = localStorage.getItem('f1gp.difficulty'); if (DIFFICULTY[d]) difficulty = d; } catch (e) { /* storage off */ }
  function applyDifficulty() {
    const d = DIFFICULTY[difficulty];
    for (const r of racers) {
      if (!r.ai) continue;
      r.ai.setPace(d.pace);
      r.physics.tuning.gripMul = d.grip;
      r.physics.tuning.powerMul = d.power;
    }
  }
  (function buildDifficultyPicker() {
    const startBtn = document.getElementById('h-startbtn');
    if (!startBtn) return;
    const css = document.createElement('style');
    css.textContent = `
      .f1diff { display: flex; align-items: center; gap: 8px; margin: -8px 0 18px; }
      .f1diff span { color: #8b97a6; font: 800 9px Segoe UI, Arial, sans-serif; letter-spacing: 2px; margin-right: 6px; }
      .f1diff button { background: rgba(255,255,255,0.06); color: #c8d0db; border: 1px solid rgba(255,255,255,0.18);
        padding: 8px 14px; font: 800 11px Segoe UI, Arial, sans-serif; letter-spacing: 2px; cursor: pointer; border-radius: 2px; }
      .f1diff button.sel { background: #ff3b30; border-color: #ff3b30; color: #fff; }`;
    document.head.appendChild(css);
    const row = document.createElement('div');
    row.className = 'f1diff';
    row.innerHTML = '<span>AI DIFFICULTY</span>';
    for (const name of Object.keys(DIFFICULTY)) {
      const b = document.createElement('button');
      b.textContent = name; b.dataset.d = name;
      b.addEventListener('click', () => {
        difficulty = name;
        try { localStorage.setItem('f1gp.difficulty', name); } catch (e) { /* storage off */ }
        row.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x.dataset.d === name));
        applyDifficulty();
        b.blur();
      });
      row.appendChild(b);
    }
    row.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x.dataset.d === difficulty));
    const actions = startBtn.parentNode;
    actions.parentNode.insertBefore(row, actions);
  })();
  applyDifficulty();
  window.__f1difficulty = () => difficulty;

  function startRace() {
    if (race.state !== 'menu') return;
    audio.init();
    setPaused(false);
    hud.hideMenu();
    hud.hideResults();
    race.beginCountdown();
  }
  hud.onStartRequest = startRace;

  function restartRace() {
    audio.init();
    setPaused(false);
    hud.hideMenu();
    hud.hideResults();
    director.reset();
    for (let i = 0; i < racers.length; i++) {
      racers[i].physics.reset(track.gridSlots[i]);
      racers[i].visual.reset();
      if (racers[i].ai) racers[i].ai.reset();
    }
    playerAI.reset();
    race.reset(racers);
    race._gridPos = track.gridSlots[PLAYER_SLOT].pos.clone();
    race.beginCountdown();
  }
  hud.onRestartRequest = restartRace;

  hud.showMenu();

  // ---------------- standings ----------------
  const L = track.length;
  function computeStandings() {
    const order = racers.slice().sort((a, b) => {
      const pa = a.lap * L + a.physics.s, pb = b.lap * L + b.physics.s;
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return pb - pa;
    });
    const standings = [];
    let prevProg = null;
    for (let i = 0; i < order.length; i++) {
      const r = order[i];
      r.position = i + 1;
      const prog = r.lap * L + r.physics.s;
      let gapText;
      if (i === 0) gapText = r.finished ? 'FIN' : 'LEADER';
      else {
        const gapS = prevProg != null ? (prevProg - prog) / Math.max(r.physics.speed, 22) : 0;
        gapText = r.finished ? 'FIN' : '+' + Math.max(0, gapS).toFixed(1);
      }
      standings.push({ tla: r.tla, color: r.team.color, isPlayer: r.isPlayer, gapText, position: i + 1, lap: r.lap, finished: r.finished });
      prevProg = prog;
    }
    return { order, standings };
  }

  // ---------------- collisions ----------------
  const cols = { a: new THREE.Vector3(), b: new THREE.Vector3(), n: new THREE.Vector3(), tmp: new THREE.Vector3() };
  let noCollide = false; // debug
  function carCollisions() {
    if (noCollide) return;
    for (let i = 0; i < racers.length; i++) {
      for (let j = i + 1; j < racers.length; j++) {
        const A = racers[i].physics, B = racers[j].physics;
        const dx = B.pos.x - A.pos.x, dz = B.pos.z - A.pos.z;
        if (dx * dx + dz * dz > 60) continue;
        for (const oa of [1.35, -1.35]) {
          cols.a.set(A.pos.x + Math.sin(A.yaw) * oa, 0, A.pos.z + Math.cos(A.yaw) * oa);
          for (const ob of [1.35, -1.35]) {
            cols.b.set(B.pos.x + Math.sin(B.yaw) * ob, 0, B.pos.z + Math.cos(B.yaw) * ob);
            const ddx = cols.b.x - cols.a.x, ddz = cols.b.z - cols.a.z;
            const d2 = ddx * ddx + ddz * ddz;
            const R = 2.15;
            if (d2 > R * R || d2 < 1e-6) continue;
            const d = Math.sqrt(d2);
            cols.n.set(ddx / d, 0, ddz / d);
            const overlap = R - d;
            A.pos.x -= cols.n.x * overlap * 0.5; A.pos.z -= cols.n.z * overlap * 0.5;
            B.pos.x += cols.n.x * overlap * 0.5; B.pos.z += cols.n.z * overlap * 0.5;
            const rvx = B.vel.x - A.vel.x, rvz = B.vel.z - A.vel.z;
            const vn = rvx * cols.n.x + rvz * cols.n.z;
            if (vn < 0) {
              const imp = -vn * 0.55;
              A.vel.x -= cols.n.x * imp; A.vel.z -= cols.n.z * imp;
              B.vel.x += cols.n.x * imp; B.vel.z += cols.n.z * imp;
              if (-vn > 4 && (racers[i].isPlayer || racers[j].isPlayer)) {
                audio.event('impact', { strength: U.clamp(-vn / 15, 0.2, 1) });
              }
            }
          }
        }
      }
    }
  }

  // ---------------- input ----------------
  let paused = false;
  let autopilot = false; // debug: AI drives the player car
  const playerAI = new F1.AIController(player, track, { skill: 0.995, aggression: 0.55, seed: 777, rng: F1.mulberry32(4242) });
  let prevPlayerPos = player.position || 1;
  function setPaused(value) {
    if (value && race.state !== 'racing') return;
    paused = value;
    input.clear();
    if (paused) hud.showPause();
    else hud.hidePause();
  }
  hud.onResumeRequest = () => setPaused(false);
  F1.TouchControls.attach(input, () => !paused && (race.state === 'racing' || race.state === 'countdown'));

  function handleKeys() {
    let camChanged = false;
    if (input.consumePress('KeyC')) {
      director.cycle(input.down('ShiftLeft') || input.down('ShiftRight') ? -1 : 1);
      camChanged = true;
    }
    for (let n = 1; n <= 9; n++) {
      if (input.consumePress('Digit' + n) || input.consumePress('Numpad' + n)) {
        director.selectSlot(n);
        camChanged = true;
      }
    }
    if (camChanged) player.visual.setCockpitMode(director.mode === 0);
    if (input.consumePress('KeyM')) audio.setMuted(!audio.muted);
    if (input.consumePress('Enter')) startRace();
    if (input.consumePress('KeyR')) restartRace();
    if (input.consumePress('KeyK')) { autopilot = !autopilot; } // hidden debug: AI drives the player
    if (input.consumePress('KeyN')) { noCollide = !noCollide; } // hidden debug: no car-car collisions
    if (input.consumePress('KeyJ')) { // hidden debug: canvas/composite diagnostics
      renderer.render(scene, camera);
      const url = renderer.domElement.toDataURL('image/png');
      window.__PIX = {
        png: url.length,
        w: renderer.domElement.width, h: renderer.domElement.height,
        cw: renderer.domElement.clientWidth, ch: renderer.domElement.clientHeight,
        cam: camera.position.toArray().map(v => +v.toFixed(1)),
        fov: +camera.fov.toFixed(1),
        calls: renderer.info.render.calls,
        bg: scene.background ? String(scene.background) : 'none',
      };
      window.__PIXURL = url;
    }
    if (input.consumePress('KeyF')) { // hidden debug: force finish
      player.lap = race.laps + 1; player.finished = true; player.finishTime = race.raceTime;
      race._finishWait = 0.5;
    }
    if (input.consumePress('KeyD')) { // hidden debug: dump AI/track data around the player
      const p = player.physics;
      const N = track.samples;
      const out = { s: Math.round(p.s), lat: +p.lateral.toFixed(2), v: Math.round(p.speedKmh), yaw: +p.yaw.toFixed(2), samples: [] };
      const i0 = Math.round(p.s / track.ds);
      for (let w = -8; w <= 24; w++) {
        const i = ((i0 + w) % N + N) % N;
        out.samples.push({
          s: Math.round(track.s[i]), k: +track.curvature[i].toFixed(5),
          line: +playerAI.lineAt(track.s[i]).toFixed(2),
          prof: Math.round(playerAI.profAt(track.s[i])),
        });
      }
      window.__DBG = JSON.stringify(out);
    }
    if ((input.consumePress('KeyP') || input.consumePress('Escape')) && race.state === 'racing') {
      setPaused(!paused);
    }
  }

  function mapPlayerInput() {
    const c = player.physics.controls;
    // input.steer: A=-1, D=+1. Physics convention: positive steer angle turns
    // toward +X, which is SCREEN-LEFT from the chase camera (three.js looks
    // down -Z), so flip the sign to make A = left on screen.
    c.steer = -input.steer;
    c.throttle = input.throttle;
    c.brake = input.brake;
    c.handbrake = !!input.handbrake;
  }

  // ---------------- main loop ----------------
  let last = performance.now();
  let acc = 0;
  let frameCount = 0;
  const FIXED = F1.CONFIG.FIXED_DT;
  let lastStandings = null;

  function frame(now) {
    frameCount++;
    requestAnimationFrame(frame);
    const rawMs = now - last;
    let dt = Math.min(rawMs / 1000, 0.1);
    last = now;
    fitRenderer();
    handleKeys();
    input.endFrame();
    if (paused) { renderer.render(scene, camera); return; }

    const raceStateSnapshot = race.raceState;

    // 1. controllers (player input + AI) → controls
    if (race.state === 'racing' || race.state === 'finished') {
      if (autopilot) playerAI.update(dt, racers, raceStateSnapshot);
      else mapPlayerInput();
    }
    for (const r of racers) {
      if (r.ai) r.ai.update(dt, racers, raceStateSnapshot);
    }

    // 2. race state machine (gates controls pre-go, lap counting)
    race.update(dt, racers, input.throttle);

    // 3. physics substeps
    acc += dt;
    let steps = 0;
    while (acc >= FIXED && steps < F1.CONFIG.MAX_SUBSTEPS) {
      for (const r of racers) r.physics.update(FIXED);
      carCollisions();
      acc -= FIXED;
      steps++;
    }
    if (steps === F1.CONFIG.MAX_SUBSTEPS) acc = 0;

    // 4. visuals
    for (const r of racers) r.visual.update(dt, r.physics, track);

    // 5. standings + overtake excitement
    const { order, standings } = computeStandings();
    if (player.position < prevPlayerPos && race.state === 'racing') audio.event('excite');
    prevPlayerPos = player.position;

    // 6. camera / env / audio / hud
    director.update(dt, player, racers, race.state);
    env.updateSun(player.physics.pos);
    audio.update(dt, player, racers, race.raceState);
    if (race.state !== 'menu') {
      hud.update(dt, player, standings, race.raceState);
    }
    lastStandings = standings;

    renderer.render(scene, camera);
    // black-canary probe must run in the SAME task as the render, or the
    // already-composited buffer reads back as zeros (false black).
    if (frameCount % 120 === 0 && F1.__canaryProbe) F1.__canaryProbe();
    window.__F1.tickFrame(rawMs);
  }

  window.addEventListener('resize', fitRenderer);
  // self-heal canvas size (panes that resize without window events); never renders.
  function fitRenderer() {
    const w = Math.max(1, window.innerWidth), h = Math.max(1, window.innerHeight);
    const pr = renderer.getPixelRatio();
    if (renderer.domElement.width !== Math.floor(w * pr) || renderer.domElement.height !== Math.floor(h * pr)
        || camera.aspect !== w / h) {
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    }
  }
  // survive GPU context loss (background-tab eviction, driver resets):
  // rebuild the renderer on a fresh canvas; the canary below is the backstop.
  document.addEventListener('webglcontextlost', (e) => {
    if (e.target !== renderer.domElement && e.target.tagName !== 'CANVAS') return;
    e.preventDefault();
  }, true);
  document.addEventListener('webglcontextrestored', () => {
    rebuildRenderer();
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      fitRenderer();
      try { if (renderer.getContext().isContextLost()) rebuildRenderer(); } catch (e) { /* ignore */ }
    }
  });
  // canary: a live frame is never pure black at the probe pixel (sky between
  // HUD panels); fires only from the render task so the readback is valid.
  (function blackCanary() {
    const px = new Uint8Array(4);
    let strikes = 0;
    let lastReload = 0;
    try { lastReload = +(sessionStorage.getItem('f1rl') || 0); } catch (e) {}
    const doReload = () => {
      try { sessionStorage.setItem('f1rl', String(Date.now())); } catch (e) {}
      location.reload();
    };
    const showFallback = () => {
      if (document.getElementById('f1gfx')) return;
      const d = document.createElement('div');
      d.id = 'f1gfx';
      d.style.cssText = 'position:fixed;inset:0;background:rgba(6,9,15,0.88);z-index:9999;display:flex;' +
        'align-items:center;justify-content:center;font-family:Segoe UI,Arial;color:#eef1f5;text-align:center;';
      d.innerHTML = '<div><div style="font-size:26px;font-weight:900;letter-spacing:2px;margin-bottom:10px">' +
        'GRAPHICS RECOVERY</div><div style="font-size:15px;color:#9fb2c8;max-width:420px;margin:0 auto 22px">' +
        'The browser reported a dead graphics context. This is usually fixed by reloading, ' +
        'closing other GPU-heavy tabs, or restarting the browser.</div>' +
        '<button id="f1gfxbtn" style="background:#00d2be;color:#062a20;font-weight:900;font-size:15px;' +
        'letter-spacing:2px;padding:12px 34px;border:none;border-radius:3px;cursor:pointer">RELOAD GAME</button></div>';
      document.body.appendChild(d);
      document.getElementById('f1gfxbtn').addEventListener('click', doReload);
    };
    F1.__canaryProbe = function () {
      const gl = renderer.getContext();
      if (gl.isContextLost()) { strikes++; }
      else {
        // A dead/cleared buffer is pure black EVERYWHERE. Dark cockpit
        // bodywork or a zoomed TV shot can black out one spot, so a strike
        // only counts when every probe point across the frame reads 0,0,0.
        const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
        const probes = [[0.10, 0.72], [0.35, 0.88], [0.62, 0.93], [0.88, 0.76], [0.22, 0.30], [0.80, 0.28], [0.50, 0.55]];
        let allBlack = true;
        for (const [fx, fy] of probes) {
          gl.readPixels(Math.floor(W * fx), Math.floor(H * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          if (px[0] !== 0 || px[1] !== 0 || px[2] !== 0) { allBlack = false; break; }
        }
        window.__CANARY = { allBlack, strikes, calls: renderer.info.render.calls };
        if (allBlack) strikes++;
        else {
          strikes = 0;
          const el = document.getElementById('f1gfx');
          if (el) el.remove();
        }
      }
      if (strikes >= 3) {
        strikes = 0;
        if (rebuildCount < 2) rebuildRenderer();
        else if (Date.now() - lastReload > 25000) doReload();
        else showFallback();
      }
    };
  })();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && race.state === 'racing') setPaused(true);
  });

  // debug handle
  let fps = 0, fpsAcc = 0, fpsN = 0;
  window.__F1 = {
    racers, race, track, env, audio, director, renderer, scene, camera, hud,
    get fps() { return fps; },
    tickFrame(dtMs) { fpsAcc += dtMs; fpsN++; if (fpsN >= 30) { fps = Math.round(1000 / (fpsAcc / fpsN)); fpsAcc = 0; fpsN = 0; } },
    get autopilot() { return autopilot; },
    set autopilot(v) { autopilot = !!v; },
    finishNow() {
      player.lap = race.laps + 1; player.finished = true; player.finishTime = race.raceTime;
      race._finishWait = 0.5;
    },
  };

  requestAnimationFrame(frame);
})();
