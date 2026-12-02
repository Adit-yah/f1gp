'use strict';
/* ============================================================
   12_trackside.js — premium, low-draw-call trackside dressing
   INTEGRATION NOTES:
   Load after 10_track.js. Call once, after F1.buildEnvironment:
     F1.addTracksideDetails(scene, track, terrainHeight, rng);
   terrainHeight is the same (x, z) callback used to build the terrain.
   Returns { group, triangles, drawCalls, counts }. Six meshes total;
   no lights, transparency, external assets, or per-frame updates.
   Existing brake boards are left alone; new 200/100/50 boards are at
   Il Bacino and Il Girone. Tree accents stay inside the existing 34 m
   tree-exclusion corridor and outside stand/pit footprints.
   ============================================================ */
window.F1.addTracksideDetails = function (scene, track, terrainHeight, rng) {
  const group = new THREE.Group();
  group.name = 'TracksideDetails';
  const random = typeof rng === 'function' ? rng : F1.mulberry32(120050);
  const structure = [], lamps = [], cypressParts = [], poplarParts = [], treeRows = [[], []];
  const rockSpots = [];
  const half = track.width / 2;
  const UP = new THREE.Vector3(0, 1, 0);
  const counts = { floodlights: 0, marshalHuts: 0, marshalPosts: 0, cameraPlatforms: 0, distanceBoards: 0, rocks: 0, trees: 0, pitMarkings: 0 };

  // Warm service-equipment palette, with restrained team accents.
  const C = {
    steel: 0x525a61, darkSteel: 0x30373d, concrete: 0xb9ad94, hut: 0xd7c9aa,
    roof: 0x704b35, timber: 0x765337, glass: 0x527789, white: 0xf0ead9,
    amber: 0xe5aa42, red: 0xb84635, teal: 0x247c79, navy: 0x263e55,
    leafA: 0x394f32, leafB: 0x50623a, bark: 0x60472e,
  };

  function colorize(geo, hex) {
    const col = new THREE.Color(hex), n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    geo.deleteAttribute('uv'); // untextured structural batches
    return geo;
  }

  function box(bucket, color, w, h, d, x, y, z, rx, ry, rz) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx || ry || rz) g.rotateX(rx || 0), g.rotateY(ry || 0), g.rotateZ(rz || 0);
    g.translate(x, y, z);
    bucket.push(colorize(g, color));
  }

  function plane(bucket, color, w, h, x, y, z, rx, ry, rz) {
    const g = new THREE.PlaneGeometry(w, h);
    if (rx || ry || rz) g.rotateX(rx || 0), g.rotateY(ry || 0), g.rotateZ(rz || 0);
    g.translate(x, y, z);
    bucket.push(colorize(g, color));
  }

  function cylinder(bucket, color, rt, rb, h, segments, x, y, z, rx, rz) {
    const g = new THREE.CylinderGeometry(rt, rb, h, segments);
    if (rx || rz) g.rotateX(rx || 0), g.rotateZ(rz || 0);
    g.translate(x, y, z);
    bucket.push(colorize(g, color));
  }

  function beam(bucket, color, a, b, width) {
    const dir = new THREE.Vector3().subVectors(b, a), len = dir.length();
    if (len < 0.001) return;
    const g = new THREE.BoxGeometry(width, len, width);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
    bucket.push(colorize(g, color));
  }

  function roof(bucket, color, w, d, y0, y1) {
    const x = w / 2, z = d / 2;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([
      -x,y0,-z, x,y0,-z, x,y0,z, -x,y0,z, 0,y1,-z, 0,y1,z,
    ], 3));
    g.setIndex([0,4,1, 1,4,5, 1,5,2, 2,5,3, 2,3,0, 0,3,4, 3,5,4, 0,1,2, 0,2,3]);
    g.computeVertexNormals();
    bucket.push(colorize(g, color));
  }

  function inRange(s, a, b) {
    const L = track.length, c = (a + b) / 2;
    if (c < 0 || c > L) s = (s + L) % L;
    return s >= Math.min(a, b) && s <= Math.max(a, b);
  }

  function gravelAt(s, lat) {
    return track.gravelZones.some(z => inRange(s, z.s0, z.s1) && lat * z.side > half);
  }

  // Match the visible ribbon/gravel, then the analytic terrain on grass.
  function surfaceY(info, s, lat, x, z) {
    if (gravelAt(s, lat)) {
      const t = F1.util.clamp((Math.abs(lat) - (half + 1.5)) / 18.5, 0, 1);
      return info.pos.y - 0.02 - t * 0.20;
    }
    if (Math.abs(lat) <= half) return info.pos.y + 0.05;
    if (Math.abs(lat) <= half + 1.35) return info.pos.y + 0.10;
    return terrainHeight(x, z);
  }

  // Conservative footprints of the existing stands, pit building and tires.
  const standBoxes = [
    [-529,-499,-100,100], [-550,-500,380,480], [-490,-350,-665,-630],
    [-15,105,-280,-245], [600,690,-80,15],
  ];
  const tireAnchors = [[-440,470],[560,-45],[-421,-600],[-250,-300],[470,445],[-455,340]];
  function clearOfExisting(x, z, margin) {
    if (x > -464 - margin && x < -439 + margin && z > -127 - margin && z < 37 + margin) return false;
    for (const b of standBoxes) if (x > b[0]-margin && x < b[1]+margin && z > b[2]-margin && z < b[3]+margin) return false;
    for (const a of tireAnchors) if (Math.hypot(x-a[0], z-a[1]) < 13 + margin) return false;
    return true;
  }

  function place(s, side, extra, margin) {
    const info = track.sampleAt(s);
    const wall = track.wallLatAt(s);
    const lat = side * (wall + extra);
    const x = info.pos.x + info.normal.x * lat, z = info.pos.z + info.normal.z * lat;
    if (margin && !clearOfExisting(x, z, margin)) return null;
    return {
      s, side, info, x, z, y: surfaceY(info, s, lat, x, z),
      // Local +Z faces the racing line.
      yaw: Math.atan2(-info.normal.x * side, -info.normal.z * side),
    };
  }

  function anchor(x, z, side, extra, margin) {
    const i = track.coarseNearestIndex(x, z);
    return place(i * track.ds, side, extra, margin);
  }

  function rootMatrix(p) {
    const q = new THREE.Quaternion().setFromAxisAngle(UP, p.yaw);
    return new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z), q, new THREE.Vector3(1,1,1));
  }

  function stamp(bucket, p, target) {
    const m = rootMatrix(p);
    for (const g of bucket) { g.applyMatrix4(m); (target || structure).push(g); }
  }

  // Floodlights: tapered lattice masts and warm lamp banks, all merged.
  function floodlight(p) {
    const s = [], l = [];
    const corners = [[-1, -1],[1,-1],[1,1],[-1,1]];
    for (const [sx,sz] of corners) beam(s, C.steel, new THREE.Vector3(sx*1.25,0,sz*1.25), new THREE.Vector3(sx*0.48,27,sz*0.48), 0.20);
    for (let level = 5; level < 27; level += 5.5) {
      const f = level / 27, a = 1.25 + (0.48-1.25)*f, b = a * 0.88;
      for (let k = 0; k < 4; k++) {
        const c0 = corners[k], c1 = corners[(k+1)%4];
        beam(s, C.darkSteel, new THREE.Vector3(c0[0]*a,level,c0[1]*a), new THREE.Vector3(c1[0]*b,level+2.6,c1[1]*b), 0.09);
        beam(s, C.darkSteel, new THREE.Vector3(c0[0]*a,level,c0[1]*a), new THREE.Vector3(c1[0]*a,level,c1[1]*a), 0.10);
      }
    }
    box(s, C.darkSteel, 4.8, 1.9, 0.5, 0, 27.7, 0);
    box(s, C.steel, 5.0, 0.16, 0.8, 0, 28.75, 0);
    for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) {
      box(l, 0xffe0a1, 1.18, 0.66, 0.16, (col-1)*1.45, 27.25 + row*0.9, 0.32);
    }
    box(s, C.concrete, 3.0, 0.18, 3.0, 0, 0.09, 0);
    stamp(s, p); stamp(l, p, lamps); counts.floodlights++;
  }

  function flag(bucket, x, y, z, color) {
    cylinder(bucket, C.steel, 0.035, 0.045, 3.4, 6, x, y+1.7, z);
    plane(bucket, color, 0.9, 0.5, x+0.45, y+3.05, z, 0, 0, -0.06);
  }

  function marshalHut(p, accent) {
    const s = [];
    box(s, C.concrete, 3.8, 0.25, 3.2, 0, 0.125, 0);
    box(s, C.hut, 3.2, 2.15, 2.6, 0, 1.325, 0);
    roof(s, C.roof, 3.8, 3.2, 2.4, 3.05);
    plane(s, C.glass, 1.35, 0.72, -0.55, 1.75, 1.306);
    box(s, C.darkSteel, 0.72, 1.65, 0.08, 0.9, 1.05, 1.32);
    box(s, accent, 3.25, 0.16, 2.65, 0, 0.55, 0);
    box(s, C.concrete, 1.0, 0.18, 0.55, 0.9, 0.09, 1.75);
    box(s, C.steel, 0.08, 0.8, 0.08, -1.65, 2.75, 1.45);
    flag(s, 1.55, 0.25, -1.1, accent);
    stamp(s, p); counts.marshalHuts++;
  }

  function marshalPost(p, accent) {
    const s = [];
    for (const x of [-0.72,0.72]) for (const z of [-0.55,0.55]) box(s, C.steel, 0.10, 0.75, 0.10, x, 0.375, z);
    box(s, C.timber, 1.8, 0.14, 1.4, 0, 0.78, 0);
    plane(s, C.glass, 1.55, 0.62, 0, 1.45, 0.62, -0.16);
    box(s, C.roof, 1.95, 0.10, 1.55, 0, 2.15, 0, -0.08);
    box(s, accent, 1.82, 0.12, 1.42, 0, 0.86, 0);
    flag(s, -0.82, 0.8, -0.5, accent);
    stamp(s, p); counts.marshalPosts++;
  }

  function cameraPlatform(p) {
    const s = [];
    for (const x of [-1.05,1.05]) for (const z of [-0.8,0.8]) box(s, C.steel, 0.13, 2.9, 0.13, x, 1.45, z);
    box(s, C.darkSteel, 2.8, 0.18, 2.3, 0, 2.9, 0);
    for (const x of [-1.3,1.3]) {
      box(s, C.steel, 0.07, 0.07, 2.1, x, 3.75, 0);
      for (const z of [-1,0,1]) box(s, C.steel, 0.06, 0.85, 0.06, x, 3.32, z);
    }
    box(s, C.steel, 2.65, 0.07, 0.07, 0, 3.75, -1.0);
    for (const x of [-1.15,1.15]) box(s, C.steel, 0.09, 2.0, 0.09, x, 3.85, -0.85);
    box(s, C.navy, 2.9, 0.12, 2.5, 0, 4.85, -0.1, -0.06);
    box(s, C.darkSteel, 0.85, 0.55, 1.05, 0, 3.28, 0.18);
    cylinder(s, C.navy, 0.22, 0.22, 0.45, 10, 0, 3.3, 0.86, Math.PI/2);
    cylinder(s, C.glass, 0.16, 0.16, 0.03, 10, 0, 3.3, 1.10, Math.PI/2);
    box(s, C.amber, 0.55, 0.12, 0.08, 0, 4.58, 1.12);
    stamp(s, p); counts.cameraPlatforms++;
  }

  // One atlas keeps all braking boards to a single draw call.
  const boardTex = F1.makeTexture(512, 128, (c, w, h) => {
    const labels = ['200','100','50','200','100','50'];
    for (let i = 0; i < labels.length; i++) {
      const col = i % 4, row = (i / 4) | 0, x = col*128, y = row*64;
      c.fillStyle = '#f1ead8'; c.fillRect(x,y,128,64);
      c.fillStyle = '#b84635'; c.fillRect(x,y+54,128,10);
      c.fillStyle = '#24313b'; c.font = '900 43px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(labels[i], x+64, y+30);
      c.strokeStyle = '#24313b'; c.lineWidth = 3; c.strokeRect(x+3,y+3,122,58);
    }
  }, { srgb: true });
  const boardGeos = [];
  function distanceBoard(p, labelIndex) {
    const s = [];
    for (const x of [-0.62,0.62]) cylinder(s, C.steel, 0.045, 0.055, 1.65, 6, x, 0.825, 0);
    box(s, C.navy, 1.65, 1.22, 0.12, 0, 1.55, 0);
    const g = new THREE.PlaneGeometry(1.52, 1.10);
    const col = labelIndex % 4, row = (labelIndex / 4) | 0, uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (col + uv.getX(i))/4, 1 - (row + 1 - uv.getY(i))/2);
    g.translate(0, 1.55, 0.066);
    g.applyMatrix4(rootMatrix(p));
    boardGeos.push(g);
    stamp(s, p); counts.distanceBoards++;
  }

  // Place the larger landmarks from world anchors, snapped back to the circuit.
  [
    [-492,220,-1], [-440,230,1], [620,155,1], [-305,-355,-1],
    [350,-60,1], [510,470,1],
  ].forEach(a => { const p = anchor(a[0],a[1],a[2],5.5,2.5); if (p) floodlight(p); });

  [
    [-455,380,-1,C.teal], [540,85,1,C.red], [-300,-395,1,C.navy], [320,-140,-1,C.amber],
  ].forEach(a => { const p = anchor(a[0],a[1],a[2],4.5,2); if (p) marshalHut(p,a[3]); });

  [
    [-140,535,-1,C.red], [250,550,-1,C.teal], [590,240,1,C.amber], [-430,-520,-1,C.navy],
  ].forEach(a => { const p = anchor(a[0],a[1],a[2],3.8,1.2); if (p) marshalPost(p,a[3]); });

  [
    [-496,125,-1], [-496,-145,-1], [-320,495,-1], [575,320,1],
  ].forEach(a => { const p = anchor(a[0],a[1],a[2],3.8,1.8); if (p) cameraPlatform(p); });

  // New board sets approach corners that do not already have brake markers.
  [[-238,-290],[-421,-566]].forEach((a, set) => {
    const i = track.coarseNearestIndex(a[0],a[1]), info = track.sampleAt(i*track.ds);
    const side = info.curvature > 0 ? -1 : 1;
    [200,100,50].forEach((distance, k) => {
      const p = place(i*track.ds-distance, side, 2.2, 0.8);
      if (p) distanceBoard(p, set*3+k);
    });
  });

  // Pit-apron service lane: inset dashes and box guides, not another pit wall.
  {
    const i = track.coarseNearestIndex(-470,-45), s0 = i*track.ds-76, step = 7.5;
    for (let k = 0; k < 20; k++) {
      const p = place(s0+k*step, 1, 1.75, 0);
      if (!p) continue;
      const g = new THREE.PlaneGeometry(0.11, 2.4);
      g.rotateX(-Math.PI/2); g.rotateY(Math.atan2(p.info.tangent.x,p.info.tangent.z));
      g.translate(p.x, terrainHeight(p.x,p.z)+0.025, p.z);
      structure.push(colorize(g, C.white));
      if (k % 2 === 0) {
        const q = place(s0+k*step+1.8, 1, 2.35, 0);
        if (!q) continue;
        const t = new THREE.PlaneGeometry(0.48, 0.95);
        t.rotateX(-Math.PI/2); t.rotateY(Math.atan2(q.info.tangent.x,q.info.tangent.z));
        t.translate(q.x, terrainHeight(q.x,q.z)+0.027, q.z);
        structure.push(colorize(t, C.amber)); counts.pitMarkings++;
      }
      counts.pitMarkings++;
    }
  }

  // Small embedded rock clusters sit only in actual gravel runoff.
  for (const zone of track.gravelZones) for (const s of [zone.s0+28,zone.s1-28]) {
    for (let k = 0; k < 4; k++) {
      const ss = s + (random()-0.5)*15, lat = zone.side*(half+3.4+random()*5.3);
      const info = track.sampleAt(ss), x = info.pos.x+info.normal.x*lat, z = info.pos.z+info.normal.z*lat;
      if (!clearOfExisting(x,z,0.5)) continue;
      rockSpots.push({ x, y: surfaceY(info,ss,lat,x,z), z, sx: 0.35+random()*0.75, sy: 0.25+random()*0.45, sz: 0.35+random()*0.7, rx: random()*3, ry: random()*6, rz: random()*3 });
    }
  }

  // Two deliberate avenue accents; <34 m offset avoids the existing groves.
  [
    { x:-90,z:535,side:-1,type:0 }, { x:455,z:395,side:1,type:1 },
  ].forEach(row => {
    const i = track.coarseNearestIndex(row.x,row.z);
    for (let k = 0; k < 10; k++) {
      const p = place(i*track.ds-45+k*10, row.side, 16+random()*2, 2);
      if (p) treeRows[row.type].push({ x:p.x, y:terrainHeight(p.x,p.z)-0.04, z:p.z, s:0.82+random()*0.28, r:random()*6.28 });
    }
  });

  function makeCypress() {
    const g = [];
    cylinder(g,C.bark,0.13,0.23,2.4,6,0,1.2,0);
    for (let k = 0; k < 3; k++) {
      const cone = new THREE.ConeGeometry(1.05-k*0.22,3.5-k*0.35,8);
      cone.translate(0,3.0+k*1.35,0); g.push(colorize(cone,k%2?C.leafB:C.leafA));
    }
    return F1.mergeGeometries(g);
  }

  function makePoplar() {
    const g = [];
    cylinder(g,C.bark,0.14,0.24,2.8,6,0,1.4,0);
    const crown = new THREE.IcosahedronGeometry(1,1);
    crown.scale(0.9,3.0,0.9); crown.translate(0,4.8,0); g.push(colorize(crown,C.leafB));
    const side = new THREE.IcosahedronGeometry(0.75,0);
    side.scale(0.8,1.8,0.8); side.translate(0.45,4.0,0.15); g.push(colorize(side,C.leafA));
    return F1.mergeGeometries(g);
  }

  function addInstances(geo, material, list, name) {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(geo,material,list.length), m = new THREE.Matrix4();
    const q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    list.forEach((p,i) => {
      q.setFromEuler(new THREE.Euler(p.rx||0,p.r||p.ry||0,p.rz||0));
      v.set(p.x,p.y,p.z); sc.set(p.sx||p.s||1,p.sy||p.s||1,p.sz||p.s||1);
      m.compose(v,q,sc); mesh.setMatrixAt(i,m);
    });
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = name;
    group.add(mesh);
  }

  // Six batches: structure, lamp faces, board faces, rocks, and two tree rows.
  if (structure.length) {
    const mesh = new THREE.Mesh(F1.mergeGeometries(structure),new THREE.MeshStandardMaterial({ vertexColors:true, roughness:0.76, metalness:0.16 }));
    mesh.name = 'TracksideStructure'; mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh);
  }
  if (lamps.length) {
    const mesh = new THREE.Mesh(F1.mergeGeometries(lamps),new THREE.MeshStandardMaterial({ color:0xffe3ae, emissive:0xffc46b, emissiveIntensity:0.85, roughness:0.35 }));
    mesh.name = 'FloodlightLamps'; group.add(mesh);
  }
  if (boardGeos.length) {
    const mesh = new THREE.Mesh(F1.mergeGeometries(boardGeos),new THREE.MeshStandardMaterial({ map:boardTex, roughness:0.68, side:THREE.DoubleSide }));
    mesh.name = 'DistanceBoards'; mesh.castShadow = true; group.add(mesh);
  }
  if (rockSpots.length) {
    const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1,0),new THREE.MeshStandardMaterial({ color:0xffffff, roughness:1 }),rockSpots.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3(), col = new THREE.Color();
    rockSpots.forEach((p,i) => {
      // Sink the lower third so irregular stones never perch on the gravel.
      v.set(p.x,p.y+p.sy*0.45,p.z); q.setFromEuler(new THREE.Euler(p.rx,p.ry,p.rz)); sc.set(p.sx,p.sy,p.sz);
      m.compose(v,q,sc); mesh.setMatrixAt(i,m);
      col.setHSL(0.10+random()*0.025,0.12+random()*0.10,0.38+random()*0.16); mesh.setColorAt(i,col);
    });
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'GravelRocks'; group.add(mesh);
    counts.rocks = rockSpots.length;
  }
  const treeMat = new THREE.MeshStandardMaterial({ vertexColors:true, roughness:0.95 });
  addInstances(makeCypress(),treeMat,treeRows[0],'CypressRow');
  addInstances(makePoplar(),treeMat,treeRows[1],'PoplarRow');
  counts.trees = treeRows[0].length+treeRows[1].length;

  scene.add(group);
  let triangles = 0, drawCalls = 0;
  group.traverse(o => {
    if (!o.isMesh) return;
    drawCalls++;
    const g = o.geometry, n = g.index ? g.index.count : g.attributes.position.count;
    triangles += (n/3)*(o.isInstancedMesh ? o.count : 1);
  });
  triangles = Math.round(triangles);
  group.userData.trackside = { triangles, drawCalls, counts };
  return { group, triangles, drawCalls, counts };
};
