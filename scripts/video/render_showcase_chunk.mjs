import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_PATH || 'playwright');

const DIST_DIR = path.resolve(process.env.DIST_DIR || 'dist');
const WIDTH = Number(process.env.W || 1920);
const HEIGHT = Number(process.env.H || 1080);
const FPS = Number(process.env.FPS || 30);
const DURATION = Number(process.env.DUR || 96);
const TEASER_END = Number(process.env.TEASER_END || 18); // 0..18s teaser, 18..96s live opening + 9-cam gameplay + outro
const START_FRAME = Number(process.env.START_FRAME || 0);
const END_FRAME = Number(process.env.END_FRAME || Math.round(DURATION * FPS));
const OUT_MP4 = path.resolve(process.env.OUT || 'chunk.mp4');
const TELEMETRY_OUT = path.resolve(process.env.TELEMETRY_OUT || 'telemetry.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.resolve(DIST_DIR, rel);
  if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseOrigin = `http://127.0.0.1:${port}`;

const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--no-sandbox',
    '--disable-dev-shm-usage',
  ],
});

const context = await browser.newContext({
  viewport: { width: WIDTH, height: HEIGHT },
  deviceScaleFactor: 1,
});
const page = await context.newPage();
page.on('pageerror', err => console.error(`PAGEERROR:`, err));

// Deterministic rAF + clock + seeded Math.random so all matrix workers simulate identically
await page.addInitScript(() => {
  let s = 133742 >>> 0;
  Math.random = function () {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let simMs = 1000;
  let nextId = 1;
  let queued = [];
  window.__stepRAF = (dtMs) => {
    simMs += dtMs;
    const cbs = queued;
    queued = [];
    for (const cb of cbs) cb(simMs);
  };
  window.requestAnimationFrame = (cb) => {
    queued.push(cb);
    return nextId++;
  };
  window.cancelAnimationFrame = () => {};
  performance.now = () => simMs;
});

function spawnFfmpeg() {
  const ffArgs = [
    '-y', '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
    '-profile:v', 'high', '-level', '4.1', '-pix_fmt', 'yuv420p',
    '-video_track_timescale', '30000', '-r', String(FPS),
    OUT_MP4,
  ];
  const ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'ignore', 'pipe'] });
  let ffErr = '';
  ff.stderr.on('data', d => { ffErr += d.toString(); });
  const ffDone = new Promise((resolve, reject) => {
    ff.on('exit', code => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${ffErr.slice(-600)}`)));
    ff.on('error', reject);
  });
  return { ff, ffDone };
}

const { ff, ffDone } = spawnFfmpeg();
const telemetry = [];
const t0 = Date.now();
const stepMs = 1000 / FPS;

const TEASER_END_FRAME = Math.round(TEASER_END * FPS);
const teaserStart = Math.max(0, START_FRAME);
const teaserEnd = Math.min(END_FRAME, TEASER_END_FRAME);

// ---------------- PART 1: CINEMATIC TEASER (0..18s) ----------------
if (teaserStart < teaserEnd) {
  await page.goto(`${baseOrigin}/?trailer=1`, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__TRAILER && window.__F1), null, { timeout: 180000 });

  await page.evaluate(() => {
    window.__TRAILER.start();
    const hud = window.__F1 && window.__F1.hud && window.__F1.hud.root;
    if (hud) { hud.style.top = '6.2%'; hud.style.bottom = '6.2%'; }
  });

  const warmupStart = Math.max(0, teaserStart - 2);
  for (let i = warmupStart; i < teaserEnd; i++) {
    const t = i / FPS;
    const trailerT = t < 15.0 ? t : (21.0 + (t - 15.0) * 1.4);
    const snap = await page.evaluate(({ trailerT, stepMs, isFirst, t }) => {
      const g = window.__F1;
      if (isFirst) {
        window.__TRAILER.seek(0);
        window.__stepRAF(0.01);
        window.__TRAILER.renderAt(0);
      } else {
        window.__TRAILER.seek(Math.max(0, trailerT - stepMs / 1000));
        window.__stepRAF(stepMs);
      }
      const p = g.racers.find(r => r.isPlayer).physics;
      return {
        t: +t.toFixed(4),
        phase: 'teaser',
        rpm: Math.round(p.rpm || 4200),
        speedKmh: Math.round(p.speedKmh || 0),
        gear: p.gear || 1,
        drsOpen: !!p.drsOpen,
        surface: p.surface || 'asphalt',
        slip: +(p.slipRear || 0).toFixed(3),
        lights: g.race.lights || 0,
        camMode: -1,
      };
    }, { trailerT, stepMs, isFirst: i === 0, t });

    if (i >= teaserStart) {
      telemetry.push(snap);
      const buf = await page.screenshot({ type: 'png' });
      if (!ff.stdin.write(buf)) await new Promise(res => ff.stdin.once('drain', res));
      if (i === teaserStart || (i + 1) % 90 === 0 || i === teaserEnd - 1) {
        console.log(`Teaser frame ${i}/${END_FRAME} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      }
    }
  }
}

// ---------------- PART 2: LIVE OPENING + ALL 9 CAMERAS GAMEPLAY (18..96s) ----------------
const gameStart = Math.max(START_FRAME, TEASER_END_FRAME);
const gameEnd = END_FRAME;

if (gameStart < gameEnd) {
  await page.goto(`${baseOrigin}/`, { waitUntil: 'networkidle', timeout: 120000 });
  await page.waitForFunction(() => Boolean(window.__F1 && window.__F1.hud), null, { timeout: 180000 });

  await page.evaluate(() => {
    const style = document.createElement('style');
    style.textContent = `
      #sc-pill { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); z-index: 600;
        padding: 7px 18px; background: rgba(6,9,15,0.82); border: 1px solid rgba(255,255,255,0.16);
        border-left: 3px solid #ff3b30; border-radius: 4px; color: #f7f8fa;
        font: 800 12px/1.2 'Segoe UI', Roboto, Arial, sans-serif; letter-spacing: 2px;
        text-transform: uppercase; pointer-events: none; opacity: 0;
        box-shadow: 0 8px 24px rgba(0,0,0,0.45); white-space: nowrap; }
      #sc-pill b { color: #00d2be; margin-right: 8px; }
      #sc-outro { position: fixed; inset: 0; z-index: 650; pointer-events: none; opacity: 0;
        background: radial-gradient(circle at 50% 50%, rgba(4,7,12,0.55), rgba(2,3,6,0.92));
        display: flex; flex-direction: column; align-items: center; justify-content: center;
        font-family: 'Segoe UI', Roboto, Arial, sans-serif; color: #fff; text-align: center; }
      #sc-outro small { color: #ff3b30; font-size: 13px; font-weight: 900; letter-spacing: 6px; margin-bottom: 10px; }
      #sc-outro h1 { margin: 0; font-size: clamp(40px, 5vw, 72px); font-weight: 900; letter-spacing: 5px; line-height: 1; }
      #sc-outro p { margin: 16px 0 22px; color: #d5dce6; font-size: 13px; font-weight: 700; letter-spacing: 3px; }
      #sc-outro .url { color: #00d2be; font-size: 16px; font-weight: 900; letter-spacing: 3px;
        padding: 9px 22px; background: rgba(2,3,6,0.8); border: 1px solid rgba(0,210,190,0.5); border-radius: 4px; }
    `;
    document.head.appendChild(style);
    const pill = document.createElement('div');
    pill.id = 'sc-pill';
    document.body.appendChild(pill);
    const outro = document.createElement('div');
    outro.id = 'sc-outro';
    outro.innerHTML = `
      <small>GRAND PRIX</small>
      <h1>DEL SOLE</h1>
      <p>9 CAMERAS · SLIP-BASED PHYSICS · REAL-TIME WEB AUDIO</p>
      <div class="url">PLAY FREE · F1GP-ALPHA.VERCEL.APP</div>`;
    document.body.appendChild(outro);

    const g = window.__F1;
    window.__origRender = g.renderer.render.bind(g.renderer);
    window.__origCanary = window.F1 && window.F1.__canaryProbe ? window.F1.__canaryProbe : null;
    window.__setFastForward = (ffOn) => {
      if (ffOn) {
        g.renderer.render = () => {};
        if (window.F1) window.F1.__canaryProbe = null;
      } else {
        g.renderer.render = window.__origRender;
        if (window.F1) window.F1.__canaryProbe = window.__origCanary;
      }
    };
  });

  // Showcase all 9 camera perspectives from CameraDirector.CYCLE: [1, 5, 8, 3, 0, 6, 4, 7, 2]
  const RACE_CAMERA_SCHEDULE = [
    { at: 0.0,  end: 7.2,  mode: 1, tag: 'CAM 1/9 · CHASE',       text: 'THIRD-PERSON CHASE & TURN 1 LAUNCH' },
    { at: 7.5,  end: 13.7, mode: 5, tag: 'CAM 2/9 · FAR CHASE',   text: 'WIDE PACK VIEW & SLIPSTREAMING' },
    { at: 14.0, end: 20.2, mode: 8, tag: 'CAM 3/9 · DRONE',       text: 'AERIAL CHASE & RACING LINES' },
    { at: 20.5, end: 27.2, mode: 3, tag: 'CAM 4/9 · T-CAM',       text: 'F1 ONBOARD ROLL-HOOP & DRS ACTIVE' },
    { at: 27.5, end: 34.2, mode: 0, tag: 'CAM 5/9 · COCKPIT',     text: 'HALO COCKPIT · LIVE STEERING & G-FORCE' },
    { at: 34.5, end: 40.7, mode: 6, tag: 'CAM 6/9 · SIDEPOD CAM', text: 'SUSPENSION TRAVEL & FRONT TIRE PHYSICS' },
    { at: 41.0, end: 47.2, mode: 4, tag: 'CAM 7/9 · NOSE CAM',    text: '300+ KM/H LOW-ASPHALT SPEED' },
    { at: 47.5, end: 53.2, mode: 7, tag: 'CAM 8/9 · REAR VIEW',   text: 'DEFENDING AGAINST CHASING PACK' },
    { at: 53.5, end: 62.5, mode: 2, tag: 'CAM 9/9 · TV BROADCAST',text: 'TRACKSIDE POSTS · CURB CAMS & HELICOPTER' },
  ];

  let raceStarted = false;
  let racingStartGTime = null;

  for (let i = TEASER_END_FRAME; i < gameEnd; i++) {
    const t = i / FPS;
    const gTime = t - TEASER_END;
    const renderingThisFrame = i >= gameStart;
    const ffOn = i < Math.max(TEASER_END_FRAME, gameStart - 3);

    if (!raceStarted && gTime >= 4.2) {
      raceStarted = true;
      await page.evaluate(() => {
        const g = window.__F1;
        g.autopilot = true;
        const btn = document.getElementById('h-startbtn');
        if (btn) btn.click();
      });
    }

    const snap = await page.evaluate(({ ffOn, stepMs, gTime, t, renderingThisFrame, racingStartGTime, RACE_CAMERA_SCHEDULE }) => {
      const g = window.__F1;
      window.__setFastForward(ffOn);

      let targetMode = g.director.mode;
      let activeCallout = null;
      let pillClock = gTime;

      if (g.race.state === 'menu') {
        if (gTime <= 4.1) {
          activeCallout = { at: 0.0, end: 4.1, tag: 'OPENING SEQUENCE', text: 'CONTROLS · AI DIFFICULTY · [C / 1-9] 9 CAMERAS' };
        }
      } else if (g.race.state === 'countdown') {
        activeCallout = { at: 4.2, end: 11.0, tag: 'RACE START', text: '5-LIGHT F1 GANTRY COUNTDOWN · 6 DRIVERS' };
      } else if (g.race.state === 'racing' || g.race.state === 'finished') {
        const raceT = racingStartGTime != null ? (gTime - racingStartGTime) : 0;
        pillClock = raceT;
        for (const c of RACE_CAMERA_SCHEDULE) {
          if (raceT >= c.at) targetMode = c.mode;
          if (raceT >= c.at && raceT <= c.end) activeCallout = c;
        }
        if (g.director.mode !== targetMode) {
          g.director.setMode(targetMode);
          g.racers.find(r => r.isPlayer).visual.setCockpitMode(targetMode === 0);
        }
      }

      window.__stepRAF(stepMs);

      if (renderingThisFrame) {
        const pill = document.getElementById('sc-pill');
        if (pill) {
          if (activeCallout && gTime < 71.5) {
            pill.innerHTML = `<b>${activeCallout.tag}</b>${activeCallout.text}`;
            const fadeIn = Math.min(1, Math.max(0, (pillClock - activeCallout.at) / 0.35));
            const fadeOut = Math.min(1, Math.max(0, (activeCallout.end - pillClock) / 0.35));
            pill.style.opacity = String(Math.min(fadeIn, fadeOut));
          } else {
            pill.style.opacity = '0';
          }
        }
        const outro = document.getElementById('sc-outro');
        if (outro) {
          let op = 0;
          if (gTime >= 72.0) {
            const a = Math.min(1, (gTime - 72.0) / 0.9);
            const b = gTime > 77.2 ? Math.max(0, 1 - (gTime - 77.2) / 0.8) : 1;
            op = a * b;
          }
          outro.style.opacity = String(op);
        }
      }

      const p = g.racers.find(r => r.isPlayer).physics;
      return {
        t: +t.toFixed(4),
        phase: g.race.state || 'racing',
        rpm: Math.round(p.rpm || 4200),
        speedKmh: Math.round(p.speedKmh || 0),
        gear: p.gear || 1,
        drsOpen: !!p.drsOpen,
        surface: p.surface || 'asphalt',
        slip: +(p.slipRear || 0).toFixed(3),
        lights: g.race.lights || 0,
        camMode: g.director.mode,
      };
    }, { ffOn, stepMs, gTime, t, renderingThisFrame, racingStartGTime, RACE_CAMERA_SCHEDULE });

    if (racingStartGTime == null && snap.phase === 'racing') {
      racingStartGTime = gTime;
    }

    if (renderingThisFrame) {
      telemetry.push(snap);
      const buf = await page.screenshot({ type: 'png' });
      if (!ff.stdin.write(buf)) await new Promise(res => ff.stdin.once('drain', res));
      const doneCount = i - gameStart + 1;
      const totalCount = gameEnd - gameStart;
      if (doneCount === 1 || doneCount % 90 === 0 || i === gameEnd - 1) {
        console.log(`Gameplay frame ${i}/${END_FRAME} (${doneCount}/${totalCount}, ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      }
    }
  }
}

ff.stdin.end();
await ffDone;
await browser.close();
server.close();
fs.writeFileSync(TELEMETRY_OUT, JSON.stringify(telemetry));
console.log(`CHUNK_DONE ${OUT_MP4} (${telemetry.length} frames)`);
