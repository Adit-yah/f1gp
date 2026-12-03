'use strict';
/* ============================================================
   70_hud.js — broadcast HUD + race structure (F1.HUD, F1.RaceController)
   INTEGRATION NOTES:
   - HUD injects its own DOM/CSS (prefix f1hud-). update(dt, racer,
     standings, raceState). Assign hud.onStartRequest / onRestartRequest.
   - RaceController({env, laps}): states menu → countdown → racing →
     finished. Assign rc.onStart / rc.onGo / rc.onFinish(rows).
     Call rc.update(dt, racers, rawPlayerThrottle) BEFORE physics each
     frame — it gates controls (pre-go zeroing, jump-start penalty).
   - Lap logic: grid sits behind the line; first forward crossing of the
     line starts lap-1 timing; each further crossing completes a lap.
     Race ends when the player crosses having completed `laps` laps;
     unfinished AI get progress-estimated gaps.
   ============================================================ */
(function () {
  const U = F1.util;

  /* ============================== HUD ============================== */
  F1.HUD = class HUD {
    constructor(minimapData) {
      this.minimapData = minimapData || { pts: [] };
      this._build();
      this._mapInit = false;
      this._lastVals = {};
      this.onStartRequest = null;
      this.onRestartRequest = null;
      this.onResumeRequest = null;
    }

    _build() {
      const root = document.createElement('div');
      root.id = 'f1hud';
      root.innerHTML = `
      <style>
        #f1hud {
          --accent: #ff3b30; --accent-2: #ffd166; --white: #f7f8fa; --muted: #9aa6b6;
          position: fixed; inset: 0; pointer-events: none; z-index: 50;
          font-family: 'Segoe UI', Roboto, Arial, sans-serif; color: var(--white);
          user-select: none; overflow: hidden; text-shadow: 0 2px 12px rgba(0,0,0,0.55);
        }
        #f1hud * { box-sizing: border-box; }
        #f1hud .num { font-variant-numeric: tabular-nums; }
        #f1hud .eyebrow { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: 2.4px; text-transform: uppercase; }
        #f1hud canvas { display: block; }

        /* Slim position tower */
        .f1hud-tower { position: absolute; left: 28px; top: 26px; width: 196px;
          padding: 12px 14px 10px; background: linear-gradient(90deg, rgba(4,7,12,0.72), rgba(4,7,12,0));
          border-left: 2px solid var(--accent); }
        .tower-head { display: flex; align-items: flex-end; justify-content: space-between; margin-bottom: 8px; }
        .position-big { display: flex; align-items: baseline; gap: 4px; line-height: 1; }
        .position-big b { font-size: 44px; font-weight: 900; letter-spacing: -2px; }
        .position-big small { color: var(--muted); font-size: 12px; font-weight: 800; }
        .f1hud-tower .trow { display: flex; align-items: center; gap: 7px; padding: 4px 0; font-size: 11px; font-weight: 800; }
        .f1hud-tower .trow.me { color: var(--accent); }
        .f1hud-tower .p { width: 14px; color: var(--muted); font-size: 10px; }
        .f1hud-tower .chip { width: 3px; height: 12px; border-radius: 2px; }
        .f1hud-tower .tla { width: 34px; letter-spacing: 0.8px; }
        .f1hud-tower .gap { margin-left: auto; color: var(--muted); font-size: 10px; }

        /* Lap */
        .f1hud-lapcounter { position: absolute; top: 26px; left: 50%; transform: translateX(-50%); text-align: center; min-width: 150px; }
        .lap-big { display: flex; align-items: baseline; justify-content: center; gap: 6px; line-height: 1; margin-top: 3px; }
        .lap-big b { font-size: 38px; font-weight: 900; letter-spacing: -1px; }
        .lap-big i { font-style: normal; color: var(--muted); font-size: 17px; }
        .lap-big span { color: var(--muted); font-size: 17px; font-weight: 800; }
        .lap-progress { display: flex; gap: 4px; margin-top: 9px; }
        .lap-progress i { flex: 1; height: 2px; background: rgba(255,255,255,0.18); }
        .lap-progress i.on { background: var(--accent); box-shadow: 0 0 10px var(--accent); }

        /* Borderless minimap */
        .f1hud-mapwrap { position: absolute; right: 26px; top: 22px; width: 196px; }
        .map-head { display: flex; justify-content: space-between; align-items: center; padding: 0 6px 2px; }
        .map-head b { font-size: 10px; letter-spacing: 2px; }
        .map-head span { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: 1px; }
        #h-map { width: 190px; height: 190px; filter: drop-shadow(0 8px 18px rgba(0,0,0,0.45)); }

        /* Timing — no box, just a sharp data stack */
        .f1hud-times { position: absolute; left: 28px; bottom: 28px; width: 224px; padding-left: 14px;
          border-left: 2px solid var(--accent); background: linear-gradient(90deg, rgba(4,7,12,0.58), transparent); }
        .timing-current span { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: 2px; }
        .timing-current strong { display: block; font-size: 32px; line-height: 1.05; font-weight: 800; letter-spacing: -1px; margin: 2px 0 9px; }
        .timing-row { display: flex; justify-content: space-between; align-items: center; padding: 2px 0; }
        .timing-row span { color: var(--muted); font-size: 9px; font-weight: 800; letter-spacing: 1.5px; }
        .timing-row b { font-size: 13px; font-weight: 700; }
        .timing-row .best { color: var(--accent-2); }

        /* Circular speed / RPM dial */
        .f1hud-cluster { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); width: 190px; height: 190px; }
        .speed-dial { position: absolute; inset: 0; border-radius: 50%; }
        .dial-ring { position: absolute; inset: 0; border-radius: 50%;
          background: conic-gradient(from 220deg, var(--accent) 0deg, var(--accent-2) calc(var(--rpm, 0) * 270deg), rgba(255,255,255,0.14) calc(var(--rpm, 0) * 270deg), rgba(255,255,255,0.14) 270deg, transparent 270deg);
          -webkit-mask: radial-gradient(circle, transparent 62%, #000 63% 69%, transparent 70%);
          mask: radial-gradient(circle, transparent 62%, #000 63% 69%, transparent 70%);
          filter: drop-shadow(0 0 8px rgba(255,59,48,0.45)); }
        .dial-ticks { position: absolute; inset: 6px; border-radius: 50%;
          background: repeating-conic-gradient(from 220deg, rgba(255,255,255,0.38) 0deg 1deg, transparent 1deg 15deg);
          -webkit-mask: radial-gradient(circle, transparent 71%, #000 72% 74%, transparent 75%);
          mask: radial-gradient(circle, transparent 71%, #000 72% 74%, transparent 75%); opacity: 0.55; }
        .dial-core { position: absolute; inset: 45px; border-radius: 50%; display: flex; flex-direction: column; align-items: center; justify-content: center;
          background: radial-gradient(circle at 50% 35%, rgba(15,20,28,0.72), rgba(4,7,12,0.88)); border: 1px solid rgba(255,255,255,0.08); }
        .dial-speed { font-size: 46px; line-height: 0.82; font-weight: 900; letter-spacing: -2px; text-align: center; }
        .dial-speed small { display: block; margin-top: 6px; color: var(--muted); font-size: 7px; letter-spacing: 2px; }
        .dial-bottom { position: absolute; left: 50%; bottom: 20px; transform: translateX(-50%); display: flex; align-items: flex-end; gap: 18px; }
        .dial-gear { text-align: center; }
        .dial-gear small { display: block; color: var(--muted); font-size: 7px; font-weight: 800; letter-spacing: 1.2px; }
        .dial-gear b { color: var(--accent); font-size: 26px; line-height: 1; font-weight: 900; }
        .dial-drs { padding: 3px 6px; border: 1px solid rgba(255,255,255,0.2); border-radius: 3px; color: var(--muted); font-size: 8px; font-weight: 900; letter-spacing: 0.8px; }
        .dial-drs.on { color: #061b16; background: #35e0c8; border-color: #35e0c8; box-shadow: 0 0 14px rgba(53,224,200,0.55); }
        #h-rev { display: none; }

        /* Countdown + messages */
        .f1hud-lights { position: absolute; top: 14%; left: 50%; transform: translateX(-50%); display: none; gap: 14px; padding: 13px 20px; background: rgba(3,5,8,0.9); border-radius: 4px; }
        .f1hud-lights.show { display: flex; }
        .f1hud-lights i { width: 32px; height: 32px; border-radius: 50%; background: #210708; border: 2px solid #3d0b0b; }
        .f1hud-lights i.lit { background: #ff2015; border-color: #ff6a5e; box-shadow: 0 0 24px #ff2015; }
        .f1hud-center { position: absolute; top: 31%; left: 50%; transform: translate(-50%, -50%); text-align: center; font-weight: 900; }
        .f1hud-center .big { font-size: 70px; letter-spacing: 6px; text-shadow: 0 6px 30px rgba(0,0,0,0.8); }
        .f1hud-center .big.go { color: var(--accent); }
        .f1hud-center .delta { font-size: 36px; padding: 6px 18px; background: rgba(3,6,10,0.62); border-radius: 3px; }
        .f1hud-center .delta.neg { color: var(--accent-2); }
        .f1hud-center .delta.pos { color: #ff5b52; }
        .f1hud-wrong { position: absolute; top: 22%; left: 50%; transform: translateX(-50%); display: none; padding: 8px 18px;
          color: #fff; background: rgba(190,20,20,0.88); border: 1px solid #ff6b6b; font-size: 14px; font-weight: 900; letter-spacing: 3px; animation: f1blink 0.55s steps(2) infinite; }
        @keyframes f1blink { 50% { opacity: 0.3; } }

        /* Overlays */
        .f1hud-overlay { position: absolute; inset: 0; display: none; pointer-events: auto; }
        .f1hud-overlay.show { display: block; }
        #f1hud.menu-mode > :not(.f1hud-overlay) { display: none !important; }
        .f1hud-btn { pointer-events: auto; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
          background: var(--accent); color: #fff; border: none; border-radius: 2px; padding: 15px 34px;
          font: 900 13px 'Segoe UI', Arial, sans-serif; letter-spacing: 2.4px; box-shadow: 0 12px 34px rgba(255,59,48,0.25); transition: 120ms; }
        .f1hud-btn:hover { transform: translateY(-1px); filter: brightness(1.1); }
        .f1hud-btn.secondary { color: var(--white); background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.18); box-shadow: none; }

        /* Cinematic menu */
        #h-menu { background: linear-gradient(90deg, rgba(3,6,10,0.97) 0%, rgba(3,6,10,0.86) 38%, rgba(3,6,10,0.20) 100%); }
        .menu-shell { position: relative; width: 100%; height: 100%; }
        .menu-main { position: absolute; left: 6vw; bottom: 9vh; width: min(650px, 56vw); }
        .menu-kicker { color: var(--accent); font-size: 11px; font-weight: 900; letter-spacing: 4px; margin-bottom: 14px; }
        .menu-title { margin: 0; font-size: clamp(54px, 6.4vw, 96px); line-height: 0.88; font-weight: 900; letter-spacing: -3px; }
        .menu-title span { color: var(--accent); }
        .menu-sub { margin: 18px 0 24px; max-width: 520px; color: #b9c3d0; font-size: 14px; line-height: 1.6; }
        .menu-stats { display: flex; gap: 0; margin-bottom: 26px; }
        .menu-stat { min-width: 104px; padding: 0 22px; border-left: 1px solid rgba(255,255,255,0.18); }
        .menu-stat:first-child { padding-left: 0; border-left: none; }
        .menu-stat b { display: block; font-size: 24px; font-weight: 900; }
        .menu-stat span { color: var(--muted); font-size: 8px; font-weight: 800; letter-spacing: 1.8px; }
        .menu-actions { display: flex; align-items: center; gap: 18px; }
        .menu-hint { color: var(--muted); font-size: 10px; font-weight: 700; letter-spacing: 1px; }
        .menu-side { position: absolute; right: 5vw; top: 10vh; width: 280px; }
        .track-card { padding: 0 0 18px; border-bottom: 1px solid rgba(255,255,255,0.16); margin-bottom: 18px; }
        #h-menumap { width: 240px; height: 240px; margin-left: 18px; filter: drop-shadow(0 0 18px rgba(255,59,48,0.18)); }
        .track-card h3 { margin: 4px 0 6px; font-size: 20px; letter-spacing: 2px; }
        .track-card p { margin: 0; color: var(--muted); font-size: 11px; line-height: 1.7; }
        .controls-card h3 { margin: 0 0 12px; color: var(--muted); font-size: 9px; letter-spacing: 2.4px; }
        .control-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 9px 16px; }
        .control-grid div { color: #c8d0db; font-size: 10px; }
        .control-grid b { display: inline-block; min-width: 50px; color: var(--white); font-size: 9px; letter-spacing: 0.5px; }

        /* Angular pause / results */
        #h-pause, #h-results { background: rgba(3,6,10,0.72); backdrop-filter: blur(6px); }
        .f1hud-pause-inner, .f1hud-res-inner { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%);
          width: min(720px, 92vw); padding: 38px; text-align: center; background: linear-gradient(145deg, rgba(14,19,28,0.98), rgba(5,8,13,0.96));
          border-top: 3px solid var(--accent); box-shadow: 0 30px 100px rgba(0,0,0,0.55);
          clip-path: polygon(18px 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%, 0 18px); }
        .f1hud-pause-title { font-size: 54px; font-weight: 900; letter-spacing: 8px; }
        .f1hud-pause-hint { margin: 8px 0 24px; color: var(--muted); font-size: 11px; letter-spacing: 1px; }
        .f1hud-pause-actions { display: flex; gap: 10px; justify-content: center; }
        .f1hud-res-head { font-size: 38px; font-weight: 900; letter-spacing: 3px; }
        .f1hud-sub { color: var(--muted); font-size: 10px; letter-spacing: 2px; margin-top: 6px; }
        .f1hud-res-table { width: 100%; margin: 22px auto 26px; border-collapse: collapse; font-size: 13px; }
        .f1hud-res-table th { padding: 9px 12px; color: var(--muted); font-size: 8px; letter-spacing: 2px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.14); }
        .f1hud-res-table td { padding: 10px 12px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.05); }
        .f1hud-res-table tr.me td { background: rgba(255,59,48,0.10); }
        .f1hud-res-table .chip2 { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 9px; }
        .f1hud-res-table .bl { color: var(--accent-2); font-weight: 800; }

        @media (max-width: 900px) {
          .f1hud-tower { transform: scale(0.82); transform-origin: top left; }
          .f1hud-mapwrap { transform: scale(0.82); transform-origin: top right; }
          .f1hud-times { transform: scale(0.84); transform-origin: bottom left; }
          .f1hud-cluster { transform: translateX(-50%) scale(0.82); transform-origin: bottom center; }
          .menu-main { width: 70vw; bottom: 7vh; }
          .menu-side { width: 230px; right: 3vw; }
          #h-menumap { width: 190px; height: 190px; margin-left: 18px; }
        }
      </style>

      <div class="f1hud-tower">
        <div class="tower-head"><span class="eyebrow">Position</span><span class="position-big"><b id="h-position">P4</b><small id="h-field">/ 6</small></span></div>
        <div id="h-tower"></div>
      </div>

      <div class="f1hud-mapwrap">
        <div class="map-head"><b>DEL SOLE</b><span>3.7 KM</span></div>
        <canvas id="h-map" width="200" height="200"></canvas>
      </div>

      <div class="f1hud-lapcounter">
        <span class="eyebrow">Lap</span>
        <div class="lap-big"><b id="h-lap">1</b><i>/</i><span id="h-laptotal">3</span></div>
        <div class="lap-progress" id="h-lapprogress"><i class="on"></i><i></i><i></i></div>
      </div>

      <div class="f1hud-times num">
        <div class="timing-current"><span>Lap time</span><strong id="h-cur">--:--.---</strong></div>
        <div class="timing-row"><span>LAST</span><b id="h-last">--:--.---</b></div>
        <div class="timing-row"><span>BEST</span><b class="best" id="h-best">--:--.---</b></div>
      </div>

      <div class="f1hud-cluster">
        <canvas id="h-rev" width="430" height="30"></canvas>
        <div class="speed-dial">
          <div class="dial-ring" id="h-rpmring"></div>
          <div class="dial-ticks"></div>
          <div class="dial-core"><div class="dial-speed num"><span id="h-speed">0</span><small>KM/H</small></div></div>
          <div class="dial-bottom">
            <div class="dial-gear"><small>GEAR</small><b class="num" id="h-gear">N</b></div>
            <div class="dial-drs" id="h-drs">DRS</div>
          </div>
        </div>
      </div>

      <div class="f1hud-lights" id="h-lights"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="f1hud-center" id="h-center"></div>
      <div class="f1hud-wrong" id="h-wrong">WRONG WAY</div>

      <div class="f1hud-overlay" id="h-menu">
        <div class="menu-shell">
          <div class="menu-main">
            <div class="menu-kicker">GRAND PRIX · DEL SOLE</div>
            <h1 class="menu-title">CHASE THE<br><span>GOLDEN HOUR</span></h1>
            <p class="menu-sub">Three laps. Five rivals. One perfect line through the Mediterranean sunset.</p>
            <div class="menu-stats">
              <div class="menu-stat"><b>3.7</b><span>KM</span></div>
              <div class="menu-stat"><b>12</b><span>CORNERS</span></div>
              <div class="menu-stat"><b>3</b><span>LAPS</span></div>
              <div class="menu-stat"><b>6</b><span>DRIVERS</span></div>
            </div>
            <div class="menu-actions"><button class="f1hud-btn" id="h-startbtn">START RACE</button><span class="menu-hint">or press ENTER</span></div>
          </div>
          <div class="menu-side">
            <div class="track-card">
              <canvas id="h-menumap" width="190" height="190"></canvas>
              <h3>DEL SOLE</h3>
              <p>Golden-hour circuit<br>3.7 km · 12 corners<br>Medium-downforce layout</p>
            </div>
            <div class="controls-card">
              <h3>DRIVER CONTROLS</h3>
              <div class="control-grid">
                <div><b>W / ↑</b>Throttle</div><div><b>S / ↓</b>Brake / Reverse</div>
                <div><b>A D</b>Steering</div><div><b>SPACE</b>Handbrake</div>
                <div><b>C / 1-9</b>Camera</div><div><b>P / ESC</b>Pause</div>
                <div><b>M</b>Mute</div><div><b>R</b>Restart</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="f1hud-overlay" id="h-pause">
        <div class="f1hud-pause-inner">
          <div class="f1hud-pause-title">PAUSED</div>
          <div class="f1hud-pause-hint">Press P or Esc to resume</div>
          <div class="f1hud-pause-actions"><button class="f1hud-btn" id="h-resumebtn">RESUME</button><button class="f1hud-btn secondary" id="h-pauserestartbtn">RESTART</button></div>
        </div>
      </div>

      <div class="f1hud-overlay" id="h-results">
        <div class="f1hud-res-inner">
          <div class="f1hud-res-head">RACE CLASSIFICATION</div>
          <div class="f1hud-sub" id="h-res-sub"></div>
          <table class="f1hud-res-table num" id="h-res-table"></table>
          <div><button class="f1hud-btn" id="h-restartbtn">RESTART · R</button></div>
        </div>
      </div>`;


      document.body.appendChild(root);
      this.root = root;
      this.$ = (id) => root.querySelector('#' + id);
      this.$('h-startbtn').addEventListener('click', () => this.onStartRequest && this.onStartRequest());
      this.$('h-restartbtn').addEventListener('click', () => this.onRestartRequest && this.onRestartRequest());
      this.$('h-resumebtn').addEventListener('click', () => this.onResumeRequest && this.onResumeRequest());
      this.$('h-pauserestartbtn').addEventListener('click', () => this.onRestartRequest && this.onRestartRequest());
      this._revCtx = this.$('h-rev').getContext('2d');
      this._mapCtx = this.$('h-map').getContext('2d');
      this._menuMapCtx = this.$('h-menumap').getContext('2d');
      this._drawMenuMap();
    }

    _drawMenuMap() {
      const ctx = this._menuMapCtx, pts = this.minimapData.pts;
      if (!pts.length) return;
      const S = 190;
      const tr = this._fit(pts, S, S);
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.beginPath();
      pts.forEach((p, i) => {
        const x = (p[0] - tr.cx) * tr.k + S / 2, y = (p[1] - tr.cz) * tr.k + S / 2;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.closePath();
      ctx.strokeStyle = 'rgba(255,59,48,0.12)'; ctx.lineWidth = 10; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.88)'; ctx.lineWidth = 2; ctx.stroke();
      // start tick
      const p0 = pts[0];
      const x = (p0[0] - tr.cx) * tr.k + S / 2, y = (p0[1] - tr.cz) * tr.k + S / 2;
      ctx.fillStyle = '#ff3b30';
      ctx.beginPath(); ctx.arc(x, y, 5, 0, 7); ctx.fill();
    }

    _fit(pts, w, h) {
      let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
      for (const p of pts) {
        minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]);
      }
      const k = Math.min((w - 30) / (maxX - minX), (h - 30) / (maxZ - minZ));
      return { k, cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2 };
    }

    showMenu() {
      this.$('h-menu').classList.add('show');
      this.$('h-results').classList.remove('show');
      this.root.classList.add('menu-mode');
    }
    hideMenu() {
      this.$('h-menu').classList.remove('show');
      this.root.classList.remove('menu-mode');
    }
    showResults(rows, header) {
      this.$('h-res-sub').textContent = header || '';
      let html = '<tr><th></th><th>DRIVER</th><th>TEAM</th><th>TIME</th><th>BEST LAP</th></tr>';
      const bestOverall = Math.min(...rows.map(r => r.bestLap != null ? r.bestLap : 1e9));
      for (const r of rows) {
        const col = '#' + new THREE.Color(r.color).getHexString();
        html += `<tr class="${r.isPlayer ? 'me' : ''}">
          <td><b>P${r.position}</b></td>
          <td><span class="chip2" style="background:${col}"></span>${r.tla}</td>
          <td style="color:#9fb2c8">${r.team || ''}</td>
          <td>${r.timeText}</td>
          <td class="${r.bestLap === bestOverall ? 'bl' : ''}">${r.bestLapText}</td></tr>`;
      }
      this.$('h-res-table').innerHTML = html;
      this.$('h-results').classList.add('show');
    }
    hideResults() { this.$('h-results').classList.remove('show'); }
    showPause() { this.$('h-pause').classList.add('show'); }
    hidePause() { this.$('h-pause').classList.remove('show'); }

    flashCenter(text, ms, cls) {
      const el = this.$('h-center');
      el.innerHTML = text ? `<div class="big ${cls || ''}">${text}</div>` : '';
      if (this._flashTO) clearTimeout(this._flashTO);
      if (ms) this._flashTO = setTimeout(() => { el.innerHTML = ''; }, ms);
    }
    flashDelta(text, cls) {
      const el = this.$('h-center');
      el.innerHTML = `<div class="delta ${cls}">${text}</div>`;
      if (this._flashTO) clearTimeout(this._flashTO);
      this._flashTO = setTimeout(() => { el.innerHTML = ''; }, 2600);
    }

    _set(id, text) {
      if (this._lastVals[id] !== text) { this._lastVals[id] = text; this.$(id).textContent = text; }
    }

    update(dt, racer, standings, raceState) {
      const ph = racer ? racer.physics : null;
      if (!ph) return;
      this._set('h-speed', String(Math.round(ph.speedKmh || 0)));
      this._set('h-gear', ph.gearName || 'N');
      this.$('h-drs').classList.toggle('on', !!ph.drsOpen);
      this.$('h-drs').textContent = ph.drsOpen ? 'DRS ON' : 'DRS';
      const me = standings.find(s => s.isPlayer);
      this._set('h-position', 'P' + (me ? me.position : 1));
      this._set('h-field', '/ ' + standings.length);
      this._set('h-lap', String(Math.min(raceState.lap || 1, raceState.laps)));
      this._set('h-laptotal', String(raceState.laps));
      const trackLen = ph.track ? ph.track.length : 1;
      const lapProgress = ph.s > trackLen * 0.88 ? 0 : ph.s / trackLen;
      const lapBars = this.$('h-lapprogress').children;
      for (let i = 0; i < lapBars.length; i++) lapBars[i].classList.toggle('on', lapProgress >= (i + 1) / 3 - 0.001);
      this._set('h-cur', U.formatTime(raceState.lapTime));
      this._set('h-last', U.formatTime(raceState.lastLap));
      this._set('h-best', raceState.bestLap ? U.formatTime(raceState.bestLap) : '--:--.---');
      this.$('h-wrong').style.display = raceState.wrongWay ? 'block' : 'none';
      // countdown lights replica
      const lightsEl = this.$('h-lights');
      const showLights = raceState.state === 'countdown';
      lightsEl.classList.toggle('show', showLights);
      if (showLights) {
        const pods = lightsEl.children;
        for (let i = 0; i < 5; i++) pods[i].classList.toggle('lit', i < (raceState.lights || 0));
      }
      // Circular RPM ring.
      const rpmN = U.clamp((ph.rpm || 0) / 15000, 0, 1);
      this.$('h-rpmring').style.setProperty('--rpm', rpmN.toFixed(3));
      // tower — rebuild only when the order changes
      const tw = this.$('h-tower');
      const towerKey = standings.map(s => s.tla + s.position).join(',');
      if (this._lastTowerKey !== towerKey) {
        this._lastTowerKey = towerKey;
        let html = '';
        for (const s of standings) {
          const col = '#' + new THREE.Color(s.color).getHexString();
          html += `<div class="trow ${s.isPlayer ? 'me' : ''}">
            <span class="p">${s.position}</span><span class="chip" style="background:${col}"></span>
            <span class="tla">${s.tla}</span><span class="gap num">${s.gapText}</span></div>`;
        }
        tw.innerHTML = html;
      } else {
        const rows = tw.querySelectorAll('.trow .gap');
        standings.forEach((s, i) => { if (rows[i] && rows[i].textContent !== s.gapText) rows[i].textContent = s.gapText; });
      }
      // minimap — dark track bed, thin accent racing line, clear driver dots.
      const mctx = this._mapCtx;
      mctx.clearRect(0, 0, 200, 200);
      const tr = this._fit(this.minimapData.pts, 200, 200);
      const traceTrack = () => {
        mctx.beginPath();
        this.minimapData.pts.forEach((p, i) => {
          const x = (p[0] - tr.cx) * tr.k + 100, y = (p[1] - tr.cz) * tr.k + 100;
          i ? mctx.lineTo(x, y) : mctx.moveTo(x, y);
        });
        mctx.closePath();
      };
      mctx.lineJoin = 'round'; mctx.lineCap = 'round';
      traceTrack(); mctx.strokeStyle = 'rgba(255,59,48,0.10)'; mctx.lineWidth = 11; mctx.stroke();
      traceTrack(); mctx.strokeStyle = 'rgba(255,255,255,0.16)'; mctx.lineWidth = 5; mctx.stroke();
      traceTrack(); mctx.strokeStyle = 'rgba(255,59,48,0.82)'; mctx.lineWidth = 1.8; mctx.stroke();

      const p0 = this.minimapData.pts[0], p1 = this.minimapData.pts[1] || p0;
      const sx = (p0[0] - tr.cx) * tr.k + 100, sy = (p0[1] - tr.cz) * tr.k + 100;
      const tx = (p1[0] - p0[0]) * tr.k, ty = (p1[1] - p0[1]) * tr.k;
      const tl = Math.max(0.001, Math.hypot(tx, ty)), nx = -ty / tl, ny = tx / tl;
      mctx.strokeStyle = 'rgba(255,255,255,0.9)'; mctx.lineWidth = 2;
      mctx.beginPath(); mctx.moveTo(sx - nx * 6, sy - ny * 6); mctx.lineTo(sx + nx * 6, sy + ny * 6); mctx.stroke();

      for (const r of (raceState.racers || [])) {
        if (!r.physics) continue;
        const x = (r.physics.pos.x - tr.cx) * tr.k + 100, y = (r.physics.pos.z - tr.cz) * tr.k + 100;
        if (r.isPlayer) {
          const pulse = 6.5 + Math.sin(performance.now() * 0.006) * 1.8;
          mctx.beginPath(); mctx.arc(x, y, pulse, 0, 7);
          mctx.fillStyle = 'rgba(255,59,48,0.20)'; mctx.fill();
          mctx.beginPath(); mctx.arc(x, y, 4.2, 0, 7);
          mctx.fillStyle = '#ffffff'; mctx.fill();
          mctx.lineWidth = 2; mctx.strokeStyle = '#ff3b30'; mctx.stroke();
        } else {
          const col = '#' + new THREE.Color(r.team.color).getHexString();
          mctx.beginPath(); mctx.arc(x, y, 3.4, 0, 7);
          mctx.fillStyle = col; mctx.fill();
          mctx.lineWidth = 1.2; mctx.strokeStyle = 'rgba(4,8,14,0.9)'; mctx.stroke();
        }
      }
    }
  };

  /* ======================== RaceController ======================== */
  F1.RaceController = class RaceController {
    constructor(opts = {}) {
      this.env = opts.env;
      this.laps = opts.laps || F1.CONFIG.LAPS;
      this.state = 'menu';
      this.lights = -1;
      this.goTime = null;
      this.raceTime = 0;
      this._cdT = 0;
      this._holdT = 0;
      this._goFired = false;
      this.jumpStart = false;
      this.playerPenaltyUntil = 0;
      this.wrongWay = false;
      this._wrongT = 0;
      this._finishWait = -1;
      this._gridPos = null;
      this.results = null;
      this.onStart = null; this.onGo = null; this.onFinish = null;
      this.racers = [];
    }

    beginCountdown() {
      this.state = 'countdown';
      this._cdT = 0;
      this._holdT = -1;
      this._goFired = false;
      this.lights = -1;
      this.jumpStart = false;
      this.playerPenaltyUntil = 0;
      this._finishWait = -1;
      this.wrongWay = false;
      this.goTime = null;
      this.raceTime = 0;
      if (this.env) this.env.setStartLights(-1);
      if (this.onStart) this.onStart();
    }

    reset(racers) {
      this.racers = racers || this.racers;
      for (const r of this.racers) {
        r.lap = 1; r.sPrev = r.physics.s; r.crossedOnce = false;
        r._lapDistance = 0;
        r.lapStartTime = 0; r.lastLap = null; r.bestLap = null;
        r.finished = false; r.finishTime = null; r.position = r.gridPosition || 1;
      }
      this.results = null;
    }

    update(dt, racers, rawPlayerThrottle) {
      this.racers = racers;
      const player = racers.find(r => r.isPlayer);

      if (this.state === 'menu') {
        for (const r of racers) this._zeroControls(r);
        return;
      }

      if (this.state === 'countdown') {
        this._cdT += dt;
        // light sequence: settle 1.0s, then 5 lights at 0.9s intervals
        if (this._cdT >= 1.0) {
          const n = Math.min(5, 1 + Math.floor((this._cdT - 1.0) / 0.9));
          if (n !== this.lights && n <= 5) {
            this.lights = n;
            if (this.env) this.env.setStartLights(n);
            if (this.onLight) this.onLight(n);
          }
          if (this.lights >= 5 && this._holdT < 0) this._holdT = 0.4 + Math.random() * 0.9;
          if (this._holdT > 0) {
            this._holdT -= dt;
            if (this._holdT <= 0) this._fireGo(racers, player);
          }
        }
        // jump start detection
        if (player && this._gridPos && !this.jumpStart) {
          if (player.physics.pos.distanceTo(this._gridPos) > 0.35) this.jumpStart = true;
        }
        for (const r of racers) this._zeroControls(r);
        return;
      }

      if (this.state !== 'racing') return;
      this.raceTime += dt;

      // player throttle penalty (jump start)
      if (player && this.raceTime < this.playerPenaltyUntil) {
        player.physics.controls.throttle = 0;
      }

      // lap counting
      const L = racers[0].physics.track.length;
      for (const r of racers) {
        const cur = r.physics.s;
        let ds = cur - r.sPrev;
        if (ds > L / 2) ds -= L;
        else if (ds < -L / 2) ds += L;
        r._lapDistance = (r._lapDistance || 0) + ds;
        if (r.sPrev > L * 0.88 && cur < L * 0.12 && r.physics.headingDot > 0) {
          if (!r.crossedOnce) {
            r.crossedOnce = true;
            r.lapStartTime = this.raceTime;
            r._lapDistance = 0;
          } else if (r._lapDistance >= L * 0.9) {
            // Require real net forward progress. Reversing over the line and
            // crossing again must not award a lap without completing the circuit.
            const lt = this.raceTime - r.lapStartTime;
            const prevBest = r.bestLap;
            r.lastLap = lt;
            r.settingBest = !(r.bestLap != null) || lt < r.bestLap;
            if (r.settingBest) r.bestLap = lt;
            r.lapStartTime = this.raceTime;
            r._lapDistance = 0;
            r.lap++;
            if (r.lap > this.laps && !r.finished) {
              r.finished = true;
              r.finishTime = this.raceTime;
            }
            if (r.isPlayer && this.onPlayerLap) {
              this.onPlayerLap({ lapTime: lt, prevBest, isBest: r.settingBest, lap: r.lap, finished: r.finished });
            }
          }
        }
        r.sPrev = cur;
      }

      // wrong way (player)
      if (player) {
        const t = player.physics.track.tangents[player.physics.nearestHint];
        const along = player.physics.vel.x * t.x + player.physics.vel.z * t.z;
        if (along < -2 && player.physics.speed > 3) this._wrongT += dt; else this._wrongT = 0;
        this.wrongWay = this._wrongT > 1.2;
      }

      // player finished → results after short wait
      if (player && player.finished && this._finishWait < 0) this._finishWait = 1.2;
      if (this._finishWait > 0) {
        this._finishWait -= dt;
        if (this._finishWait <= 0) {
          this.state = 'finished';
          this.results = this._buildResults(racers, L);
          if (this.onFinish) this.onFinish(this.results);
        }
      }
    }

    _fireGo(racers, player) {
      if (this._goFired) return;
      this._goFired = true;
      this.lights = 0;
      this.state = 'racing';
      if (this.env) this.env.setStartLights(0);
      this.goTime = this.raceTime;
      this.raceTime = 0;
      for (const r of racers) { r.lap = 1; r.lapStartTime = 0; r.crossedOnce = false; }
      if (this.jumpStart) this.playerPenaltyUntil = 2.0;
      if (this.onGo) this.onGo({ jumpStart: this.jumpStart });
    }

    _zeroControls(r) {
      const c = r.physics.controls;
      c.steer = 0; c.throttle = 0; c.brake = 0; c.handbrake = false; c.drs = false;
    }

    _buildResults(racers, L) {
      const scored = racers.map(r => ({
        r,
        prog: r.lap * L + r.physics.s,
        finished: r.finished,
        time: r.finishTime,
      }));
      scored.sort((a, b) => {
        if (a.finished && b.finished) return a.time - b.time;
        if (a.finished) return -1;
        if (b.finished) return 1;
        return b.prog - a.prog;
      });
      const rows = [];
      for (let i = 0; i < scored.length; i++) {
        const e = scored[i];
        e.r.position = i + 1;
        let timeText, gapS;
        if (i === 0) {
          timeText = e.finished ? U.formatTime(e.time) : U.formatTime(this.raceTime);
          gapS = 0;
        } else {
          const leader = scored[0];
          if (e.finished && leader.finished) gapS = e.time - leader.time;
          else gapS = (leader.prog - e.prog) / 58;
          timeText = e.finished ? U.formatTime(e.time) : '+' + gapS.toFixed(1);
        }
        rows.push({
          tla: e.r.tla, name: e.r.name, team: e.r.team.name, color: e.r.team.color,
          isPlayer: e.r.isPlayer, position: i + 1,
          timeText: i === 0 ? timeText : (e.finished ? '+' + (e.time - (scored[0].time || this.raceTime)).toFixed(1) : timeText),
          gapText: '+' + gapS.toFixed(1),
          bestLap: e.r.bestLap,
          bestLapText: e.r.bestLap != null ? U.formatTime(e.r.bestLap) : '--:--.---',
          finished: e.finished,
        });
      }
      return rows;
    }

    get raceState() {
      const player = this.racers.find(r => r.isPlayer);
      return {
        state: this.state, lights: this.lights, goTime: this.goTime, raceTime: this.raceTime,
        lap: player ? player.lap : 1, laps: this.laps,
        lapTime: player ? (this.state === 'racing' ? this.raceTime - player.lapStartTime : 0) : 0,
        lastLap: player ? player.lastLap : null,
        bestLap: player ? player.bestLap : null,
        wrongWay: this.wrongWay,
        playerPenaltyUntil: this.playerPenaltyUntil,
        racers: this.racers,
      };
    }
  };
})();
