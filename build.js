'use strict';
/* Assembles src/*.js into the single-file f1.html */
const fs = require('fs');
const path = require('path');
const files = [
  '00_core.js', '10_track.js', '11_landscape.js', '12_trackside.js',
  '19_car_livery.js', '20_car.js', '21_car_body.js', '22_car_wheels.js',
  '30_physics.js', '40_ai.js',
  '50_audio.js', '60_cameras.js', '70_hud.js', '75_touch.js', '80_main.js', '90_trailer.js',
];
const body = files.map(f => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8')).join('\n\n');
if (body.includes('</scr' + 'ipt')) throw new Error('body contains script terminator');
const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>Grand Prix del Sole — F1 Racing</title>
<style>
  html, body { margin: 0; padding: 0; overflow: hidden; background: #0a0d12; height: 100%; touch-action: none; overscroll-behavior: none; }
  canvas { display: block; }
</style>
</head>
<body>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
<script>
window.__errs = [];
window.addEventListener('error', function (e) {
  window.__errs.push(String(e.message).slice(0, 200) + ' @' + (e.lineno || '?') + ':' + (e.colno || '?'));
});
window.addEventListener('unhandledrejection', function (e) {
  window.__errs.push('REJ ' + String(e.reason).slice(0, 200));
});
</script>
<script>
${body}
</script>
</body>
</html>
`;
fs.writeFileSync(path.join(__dirname, 'f1.html'), html);
const distDir = path.join(__dirname, 'dist');
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(path.join(distDir, 'index.html'), html);
console.log('f1.html and dist/index.html written:', (html.length / 1024).toFixed(1), 'KB');
