'use strict';
/* ============================================================
   19_car_livery.js — premium team palettes + procedural finishes
   Load after THREE/F1.makeTexture and before 20_car.js.
   No dependency on the car implementation; integrate via the
   three F1 exports below.
   ============================================================ */
(function () {
  // Rich metallic bases with deliberately contrasting signal accents.
  window.F1.CAR_TEAMS = [
    { name: 'Solaris Racing', driver: 'YOU', tla: 'YOU', number: 7, color: 0xb81236, accent: 0xffc65c },
    { name: 'Azzurro GP', driver: 'R. BIANCO', tla: 'BIA', number: 11, color: 0x075c80, accent: 0x52e5df },
    { name: 'Tango Works', driver: 'M. VEGA', tla: 'VEG', number: 27, color: 0xc04a16, accent: 0x8ff0d0 },
    { name: 'Emerald RT', driver: 'S. CASTLE', tla: 'CAS', number: 44, color: 0x047a68, accent: 0xe7ef8b },
    { name: 'Nordic Pace', driver: 'L. MOREAU', tla: 'MOR', number: 9, color: 0x283f78, accent: 0xff8066 },
    { name: 'Kilo Dynamics', driver: 'T. OKADA', tla: 'OKA', number: 23, color: 0x65358f, accent: 0xf0a8ff },
  ];

  const INK = '#080c14';
  const SILVER = '#e9edf2';
  const TAU = Math.PI * 2;

  function css(hex) {
    return '#' + new THREE.Color(hex).getHexString();
  }

  // HLS shifts retain hue while creating believable metallic highlights/shadows.
  function shade(hex, lightness, saturation) {
    const col = new THREE.Color(hex);
    const hsl = {};
    col.getHSL(hsl);
    if (lightness !== undefined) hsl.l = Math.max(0, Math.min(1, lightness));
    if (saturation !== undefined) hsl.s = Math.max(0, Math.min(1, saturation));
    col.setHSL(hsl.h, hsl.s, hsl.l);
    return '#' + col.getHexString();
  }

  function spacedText(ctx, text, x, y, spacing) {
    const chars = Array.from(text);
    const widths = chars.map(ch => ctx.measureText(ch).width);
    const total = widths.reduce((sum, width) => sum + width, 0) + spacing * (chars.length - 1);
    let cursor = x - total / 2;
    ctx.textAlign = 'left';
    chars.forEach((ch, i) => { ctx.fillText(ch, cursor, y); cursor += widths[i] + spacing; });
  }

  function roundel(ctx, x, y, radius, team, accent, numberColor) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(3, 7, 13, 0.88)';
    ctx.beginPath(); ctx.arc(0, 0, radius, 0, TAU); ctx.fill();
    ctx.lineWidth = Math.max(4, radius * 0.065);
    ctx.strokeStyle = accent;
    ctx.beginPath(); ctx.arc(0, 0, radius * 0.88, 0, TAU); ctx.stroke();
    ctx.fillStyle = numberColor;
    ctx.font = `900 ${Math.round(radius * 1.16)}px Arial, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(team.number), 0, radius * 0.06);
    ctx.restore();
  }

  function sideWordmark(ctx, team, accent, x, flip) {
    ctx.save();
    ctx.translate(x, 616);
    if (flip) ctx.rotate(Math.PI);
    ctx.textBaseline = 'middle';
    ctx.fillStyle = SILVER;
    ctx.font = 'italic 900 62px Arial, sans-serif';
    ctx.fillText(team.name.toUpperCase(), 0, 0);
    ctx.fillStyle = accent;
    ctx.fillRect(2, 44, 344, 5);
    ctx.font = '700 18px Arial, sans-serif';
    spacedText(ctx, 'PRECISION  /  PERFORMANCE', 184, 77, 3);
    ctx.restore();
  }

  window.F1.createCarLiveryTexture = function (team) {
    const texture = F1.makeTexture(1024, 1024, (ctx, w, h) => {
      const base = css(team.color);
      const accent = css(team.accent);
      const rnd = F1.mulberry32(0x19cafe + team.number * 7919);

      // Clean metallic base. All lettering is applied as separate crisp decals.
      const metal = ctx.createLinearGradient(0, 0, w, 0);
      metal.addColorStop(0, shade(team.color, 0.10, 0.72));
      metal.addColorStop(0.18, shade(team.color, 0.34, 0.82));
      metal.addColorStop(0.44, base);
      metal.addColorStop(0.62, shade(team.color, 0.42, 0.92));
      metal.addColorStop(0.84, base);
      metal.addColorStop(1, shade(team.color, 0.10, 0.72));
      ctx.fillStyle = metal;
      ctx.fillRect(0, 0, w, h);

      const sheen = ctx.createLinearGradient(0, 0, 0, h);
      sheen.addColorStop(0, 'rgba(255,255,255,0.14)');
      sheen.addColorStop(0.28, 'rgba(255,255,255,0.02)');
      sheen.addColorStop(0.72, 'rgba(0,0,0,0.08)');
      sheen.addColorStop(1, 'rgba(0,0,0,0.30)');
      ctx.fillStyle = sheen;
      ctx.fillRect(0, 0, w, h);

      // Sparse metallic flake keeps the paint alive without visual clutter.
      for (let i = 0; i < 5200; i++) {
        const x = rnd() * w, y = rnd() * h;
        ctx.fillStyle = i % 3 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.055)';
        ctx.fillRect(x, y, 1.2, 1.2);
      }

      // One bold accent blade with a single fine pinstripe.
      ctx.save();
      for (const flip of [false, true]) {
        ctx.save();
        if (flip) { ctx.translate(w, 0); ctx.scale(-1, 1); }
        ctx.fillStyle = accent;
        ctx.beginPath();
        ctx.moveTo(0, 250); ctx.lineTo(1024, 92); ctx.lineTo(1024, 158); ctx.lineTo(0, 332); ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(4,8,15,0.72)';
        ctx.beginPath();
        ctx.moveTo(0, 354); ctx.lineTo(1024, 180); ctx.lineTo(1024, 194); ctx.lineTo(0, 370); ctx.closePath(); ctx.fill();
        ctx.restore();
      }
      ctx.restore();

      // Quiet carbon-toned lower field gives the bright blade a tailored edge.
      ctx.fillStyle = 'rgba(4,8,15,0.20)';
      ctx.beginPath(); ctx.moveTo(0, 860); ctx.lineTo(1024, 730); ctx.lineTo(1024, 1024); ctx.lineTo(0, 1024); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(233,237,242,0.22)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, 856); ctx.lineTo(1024, 726); ctx.stroke();
    }, { srgb: true });
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    return texture;
  };

  // Three-decal atlas: team wordmark, number roundel, title sponsor.
  // Transparent background lets the metallic paint remain the dominant surface.
  window.F1.createCarDecalTexture = function (team) {
    const texture = F1.makeTexture(1024, 1024, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      const accent = css(team.accent);
      const ink = '#080c14';
      const silver = '#f4f6f8';

      // 1 — Main team wordmark.
      ctx.save();
      ctx.translate(512, 128);
      ctx.fillStyle = silver;
      ctx.font = 'italic 900 104px Arial, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(team.name.toUpperCase(), 0, 0, 930);
      ctx.fillStyle = accent;
      ctx.fillRect(-360, 70, 720, 8);
      ctx.restore();

      // 2 — Race number roundel.
      ctx.save();
      ctx.translate(512, 384);
      ctx.fillStyle = 'rgba(4,8,15,0.90)';
      ctx.beginPath(); ctx.arc(0, 0, 96, 0, TAU); ctx.fill();
      ctx.strokeStyle = accent; ctx.lineWidth = 9;
      ctx.beginPath(); ctx.arc(0, 0, 84, 0, TAU); ctx.stroke();
      ctx.fillStyle = silver;
      ctx.font = '900 116px Arial, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(team.number), 0, 8);
      ctx.restore();

      // 3 — One restrained title-sponsor sticker.
      ctx.save();
      ctx.translate(512, 640);
      ctx.fillStyle = accent;
      ctx.fillRect(-176, -42, 18, 84);
      ctx.fillStyle = silver;
      ctx.font = 'italic 900 70px Arial, sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText('APEX FUEL', -140, 0, 330);
      ctx.restore();
    }, { srgb: true });
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    return texture;
  };

  window.F1.createCarbonTexture = function () {
    return F1.makeTexture(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#11151b';
      ctx.fillRect(0, 0, w, h);
      const cell = 16;
      for (let y = 0; y < h; y += cell) {
        for (let x = 0; x < w; x += cell) {
          const over = ((x / cell + y / cell) & 1) === 0;
          // Two directional thread gradients form a restrained 2x2 twill.
          const g = over ? ctx.createLinearGradient(x, y, x + cell, y + cell)
                         : ctx.createLinearGradient(x + cell, y, x, y + cell);
          g.addColorStop(0, '#1c222b');
          g.addColorStop(0.45, over ? '#303844' : '#252d38');
          g.addColorStop(1, '#12171e');
          ctx.fillStyle = g;
          ctx.fillRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
          ctx.strokeStyle = 'rgba(170, 188, 207, 0.075)';
          ctx.lineWidth = 1;
          for (let t = 4; t < cell; t += 4) {
            ctx.beginPath();
            if (over) { ctx.moveTo(x + t, y + 1); ctx.lineTo(x + t - cell + 1, y + cell - 1); }
            else { ctx.moveTo(x + cell - t, y + 1); ctx.lineTo(x + cell - t + cell - 1, y + cell - 1); }
            ctx.stroke();
          }
        }
      }
      // Matching edge values keep the clearcoat glint seamless when tiled.
      const glint = ctx.createLinearGradient(0, 0, 0, h);
      glint.addColorStop(0, 'rgba(210, 225, 242, 0.02)');
      glint.addColorStop(0.5, 'rgba(210, 225, 242, 0)');
      glint.addColorStop(1, 'rgba(210, 225, 242, 0.02)');
      ctx.fillStyle = glint;
      ctx.fillRect(0, 0, w, h);
    }, { srgb: true, repeat: [8, 8] });
  }
})();
