'use strict';
/* 22_car_wheels.js — wheel/brake/suspension geometry.
   Meters, Y up, +Z forward. Wheel/brake/duct parts have an X axle at (0,0,0);
   suspension is already in car space. Load after 00_core.js and THREE. */
(function () {
  const WHEEL = { frontR: .34, rearR: .36, frontW: .305, rearW: .405, halfTrackF: .80, halfTrackR: .78, axleF: 1.8, axleR: -1.8 };
  const TAU = Math.PI * 2;
  const AXLE_ROT = new THREE.Matrix4().makeRotationZ(-Math.PI / 2); // cylinder Y -> X
  const FACE_ROT = new THREE.Matrix4().makeRotationY(Math.PI / 2);  // torus/ring Z -> X
  const CARBON = 0x24272c, TIRE = 0x1b1c1f, RIM = 0x555c66, ALLOY = 0xaeb6c2;
  const WHITE = 0xf1f3f5, ACCENT = 0xc62c32, STEEL = 0x727982, COMPOUND = 0xe10600;

  function paint(g, hex) {
    const c = new THREE.Color(hex), n = g.attributes.position.count;
    const a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }
  function part(list, g, hex) { list.push(paint(g, hex)); return g; }
  function cylinder(list, r1, r2, length, x, hex, sides = 32, open = false) {
    const g = new THREE.CylinderGeometry(r1, r2, length, sides, 1, open);
    g.applyMatrix4(AXLE_ROT); g.translate(x, 0, 0); return part(list, g, hex);
  }
  // Flat decorative bands avoid the high radial cost of small torus tubes.
  function ring(list, radius, tube, x, hex, sides = 24) {
    return flatBand(list, radius + tube, radius - tube, x, hex, sides, true);
  }
  function box(list, sx, sy, sz, x, y, z, hex, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
    g.translate(x, y, z); return part(list, g, hex);
  }
  function flatBand(list, outer, inner, x, hex, segments = 24, double = true) {
    const pos = [], uv = [], idx = [], layers = double ? 2 : 1;
    for (let layer = 0; layer < layers; layer++) for (let j = 0; j < segments; j++) {
      const a = j / segments * TAU, c = Math.cos(a), s = Math.sin(a);
      pos.push(x, c * outer, s * outer, x, c * inner, s * inner);
      uv.push(j / segments, 1, j / segments, 0);
    }
    for (let layer = 0; layer < layers; layer++) for (let j = 0; j < segments; j++) {
      const n = (j + 1) % segments, a = layer * segments * 2 + j * 2,
        b = layer * segments * 2 + n * 2;
      if (!layer && !(layers === 1 && x < 0)) idx.push(a, b, a + 1, a + 1, b, b + 1);
      else idx.push(a + 1, b, a, a + 1, b + 1, b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return part(list, g, hex);
  }
  function rod(list, a, b, radius, hex, sides = 6) {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b);
    const d = vb.clone().sub(va);
    const g = new THREE.CylinderGeometry(radius, radius, d.length(), sides, 1);
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())));
    g.translate((va.x + vb.x) / 2, (va.y + vb.y) / 2, (va.z + vb.z) / 2);
    return part(list, g, hex);
  }
  function joint(list, p, radius, hex = WHITE) {
    const g = new THREE.OctahedronGeometry(radius, 0); g.translate(...p); return part(list, g, hex);
  }
  // Closed annulus with real depth, including the inner wall.
  function annulus(list, outer, inner, depth, x, hex, segments = 32) {
    const pos = [], uv = [], idx = [], x0 = x - depth / 2, x1 = x + depth / 2;
    for (let j = 0; j < segments; j++) {
      const a = j / segments * TAU, c = Math.cos(a), s = Math.sin(a);
      pos.push(x1, c * outer, s * outer, x1, c * inner, s * inner,
        x0, c * outer, s * outer, x0, c * inner, s * inner);
      uv.push(j / segments, 1, j / segments, 0, j / segments, 1, j / segments, 0);
    }
    for (let j = 0; j < segments; j++) {
      const n = (j + 1) % segments, a = j * 4, b = n * 4;
      idx.push(a, b, a + 1, a + 1, b, b + 1); // +X face
      idx.push(a + 3, b + 3, a + 2, a + 2, b + 3, b + 2); // -X face
      idx.push(a + 2, b + 2, a, a, b + 2, b); // outer wall
      idx.push(a + 1, b + 1, a + 3, a + 3, b + 1, b + 3); // inner wall
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals();
    return part(list, g, hex);
  }
  function finish(geoms) {
    const merged = F1.mergeGeometries(geoms);
    // The merger keeps these attributes only when every source provides them.
    for (const name of ['position', 'normal', 'uv', 'color']) {
      if (!merged.attributes[name]) throw new Error('Wheel geometry missing ' + name);
    }
    // Drop zero-area seam triangles emitted by extruded vent-hole triangulation.
    const names = ['position', 'normal', 'uv', 'color'], p = merged.attributes.position;
    const data = {}, counts = {};
    for (const name of names) { data[name] = merged.attributes[name].array; counts[name] = merged.attributes[name].itemSize; }
    const kept = [], ax = new THREE.Vector3(), bx = new THREE.Vector3(), cx = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 3) {
      ax.fromBufferAttribute(p, i); bx.fromBufferAttribute(p, i + 1); cx.fromBufferAttribute(p, i + 2);
      if (bx.sub(ax).cross(cx.sub(ax)).lengthSq() > 1e-16) kept.push(i, i + 1, i + 2);
    }
    const g = new THREE.BufferGeometry();
    for (const name of names) {
      const src = data[name], size = counts[name], dst = new Float32Array(kept.length * size);
      for (let i = 0; i < kept.length; i++) dst.set(src.subarray(kept[i] * size, (kept[i] + 1) * size), i * size);
      g.setAttribute(name, new THREE.BufferAttribute(dst, size));
    }
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  }

  function aeroCover(list, outer, inner, faceX, s, hex) {
    const pos = [], uv = [], idx = [], backX = s * (faceX - .008), frontX = s * faceX;
    function quad(a0, r0, a1, r1, x) {
      const o = pos.length / 3, c0 = Math.cos(a0), s0 = Math.sin(a0),
        c1 = Math.cos(a1), s1 = Math.sin(a1);
      pos.push(x, c0 * r0, s0 * r0, x, c0 * r1, s0 * r1,
        x, c1 * r1, s1 * r1, x, c1 * r0, s1 * r0);
      uv.push(0, 0, 0, 1, 1, 1, 1, 0);
      if (s > 0) idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
      else idx.push(o + 2, o + 1, o, o + 3, o + 2, o);
    }
    const segments = 22, step = TAU / segments;
    // Dark continuous backing, metal borders, and 16 open radial vent slots.
    for (let j = 0; j < segments; j++) {
      const a = j * step;
      quad(a, inner, a + step, outer, backX);
      quad(a, .205, a + step, outer, frontX);
      quad(a, inner, a + step, .132, frontX);
    }
    for (let k = 0; k < 16; k++) {
      const a = k * TAU / 16 + .028;
      quad(a, .132, a + TAU / 16 - .056, .205, frontX);
    }
    // Shallow outer/inner walls give the cover real thickness without hidden faces.
    for (let j = 0; j < segments; j++) {
      const a = j * step, b = a + step, o = pos.length / 3;
      pos.push(backX, Math.cos(a) * outer, Math.sin(a) * outer,
        backX, Math.cos(b) * outer, Math.sin(b) * outer,
        frontX, Math.cos(b) * outer, Math.sin(b) * outer,
        frontX, Math.cos(a) * outer, Math.sin(a) * outer,
        backX, Math.cos(a) * inner, Math.sin(a) * inner,
        backX, Math.cos(b) * inner, Math.sin(b) * inner,
        frontX, Math.cos(b) * inner, Math.sin(b) * inner,
        frontX, Math.cos(a) * inner, Math.sin(a) * inner);
      uv.push(0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1);
      if (s > 0) idx.push(o, o + 1, o + 2, o, o + 2, o + 3,
        o + 4, o + 6, o + 5, o + 4, o + 7, o + 6);
      else idx.push(o + 2, o + 1, o, o + 3, o + 2, o,
        o + 5, o + 6, o + 4, o + 6, o + 7, o + 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeVertexNormals(); part(list, g, hex);
  }

  function buildWheel(r, w) {
    const out = [], rimR = w > .35 ? .239 : .229, beadR = rimR + .002;
    const faceX = w / 2 - .006, hubHalf = w > .35 ? .160 : .118;
    const profile = [[beadR, -w / 2], [r * .70, -w / 2], [r * .91, -w / 2 + .002],
      [r * .972, -w / 2 + .009], [r * .994, -w / 2 + .022], [r, -w / 2 + .039],
      [r, w / 2 - .039], [r * .994, w / 2 - .022], [r * .972, w / 2 - .009],
      [r * .91, w / 2 - .002], [r * .70, w / 2], [beadR, w / 2], [beadR, -w / 2]]
      .map(p => new THREE.Vector2(p[0], p[1]));
    const tire = new THREE.LatheGeometry(profile, 28);
    tire.applyMatrix4(AXLE_ROT); part(out, tire, TIRE);
    for (const x of [-w * .18, 0, w * .18]) {
      const g = new THREE.TorusGeometry(r + .0007, .0012, 3, 16);
      g.applyMatrix4(FACE_ROT); g.translate(x, 0, 0); part(out, g, 0x202226);
    }
    for (const s of [-1, 1]) {
      const x = s * (w / 2 - .008);
      ring(out, beadR + .006, .005, x, 0x30343a, 20);
      ring(out, r * .866, .0018, s * (w / 2 - .004), 0x35383d, 24);
      ring(out, r * .905, .0012, s * (w / 2 - .004), 0x2a2d31, 24);
      // Red soft-compound sidewall band: the tread stays realistic black rubber.
      ring(out, r * .935, .0038, s * (w / 2 - .0015), COMPOUND, 28);
      cylinder(out, rimR + .004, rimR + .004, .019, x, RIM, 24, true);
      ring(out, rimR + .004, .004, x, ALLOY, 20);
      box(out, .0012, .012, .028, s * (w / 2 - .0043), r * .92, 0, 0xd8b83e, .12);
      cylinder(out, .004, .004, .022, s * (w / 2 - .022), ALLOY, 4)
        .translate(0, rimR * .73, rimR * .31);
    }
    cylinder(out, rimR, rimR, w * .82, 0, 0x333840, 24, true);
    cylinder(out, rimR - .012, rimR - .012, w * .84, 0, CARBON, 24, true);

    // Closed aero faces; no structural spokes exist behind the vents.
    for (const s of [-1, 1]) {
      aeroCover(out, rimR - .008, .084, faceX, s, 0x3a4048);
      flatBand(out, rimR - .009, rimR - .0105, s * (faceX + .0004), 0x707986, 24, false);
      flatBand(out, .1132, .1108, s * (faceX + .0004), 0x505762, 20, false);
      flatBand(out, .095, .094, s * (faceX + .0004), 0x363c44, 20, false);
    }
    cylinder(out, .072, .077, hubHalf * 2, 0, 0x3a4049, 12);
    for (const s of [-1, 1]) {
      cylinder(out, .069, .077, .018, s * (faceX - .010), ALLOY, 12);
      cylinder(out, .060, .060, .006, s * (faceX + .0005), 0x6e7681, 12);
      cylinder(out, .039, .044, .012, s * (faceX + .008), 0x9ba3ae, 6);
      cylinder(out, .024, .024, .002, s * (faceX + .0145), WHITE, 8);
      flatBand(out, .0515, .0465, s * (faceX + .004), ACCENT, 16, false);
      for (let k = 0; k < 6; k++) {
        const a = k * TAU / 6, g = new THREE.CircleGeometry(.0035, 5);
        g.rotateY(s * Math.PI / 2);
        g.translate(s * (faceX + .0015), Math.cos(a) * .064, Math.sin(a) * .064);
        part(out, g, STEEL);
      }
    }
    return out;
  }

  function buildDisc() {
    const out = [], radius = .211;
    // The rotor, friction faces and centered bell retain the original envelopes.
    annulus(out, radius, .137, .014, 0, 0x34383e, 32);
    for (const s of [-1, 1]) {
      flatBand(out, radius - .003, .151, s * .0101, 0x5a5148, 32, false);
      flatBand(out, .202, .200, s * .0103, 0x282b30, 24, false);
      flatBand(out, .184, .182, s * .0103, 0x282b30, 24, false);
      // Eight dark drilling marks suggest perforations without modeled bores.
      for (let k = 0; k < 8; k++) {
        const a = k * TAU / 8 + (s > 0 ? .04 : 0), rr = k % 2 ? .192 : .171;
        const g = new THREE.CircleGeometry(.0034, 4);
        g.rotateY(s * Math.PI / 2); g.translate(s * .0104, Math.cos(a) * rr, Math.sin(a) * rr);
        part(out, g, 0x111316);
      }
    }
    annulus(out, .137, .092, .038, 0, 0x626872, 20);
    cylinder(out, .063, .063, .086, 0, STEEL, 12);
    return out;
  }

  function caliperSector(list, outer, inner, depth, x, hex, bevel) {
    const a0 = -.47, a1 = .47, shape = new THREE.Shape();
    shape.absarc(0, 0, outer, a0, a1, false);
    shape.lineTo(Math.cos(a1) * inner, Math.sin(a1) * inner);
    shape.absarc(0, 0, inner, a1, a0, true); shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false,
      curveSegments: 4, steps: 1 });
    // Shape +X becomes local -Z: caliper trails the axle, never leads it.
    g.rotateY(Math.PI / 2); g.translate(x - depth / 2, 0, 0); return part(list, g, hex);
  }

  function buildCaliper() {
    const out = [];
    for (const s of [-1, 1]) {
      caliperSector(out, .226, .152, .022, s * .0265, ACCENT, 0); // jaw
      caliperSector(out, .205, .157, .003, s * .01175, 0x443d36, 0); // pad
    }
    // Bridge and ribs wrap outside the disc radius, leaving both friction faces free.
    caliperSector(out, .228, .215, .078, 0, ACCENT, 0);
    for (let k = 0; k < 3; k++) {
      const a = (k - 1) * .22;
      box(out, .082, .010, .016, 0, Math.sin(a) * .221, -Math.cos(a) * .221,
        STEEL, a - Math.PI / 2);
    }
    // Symmetric carrier ring bolts to the upright through the suspension module.
    for (const s of [-1, 1]) {
      ring(out, .150, .009, s * .055, STEEL, 20);
      rod(out, [s * .036, -.040, -.220], [s * .055, -.075, -.129], .010, ACCENT, 6);
    }
    return out;
  }

  function buildDuct() {
    const out = [];
    // Hollow loft: inlet clears the tire sidewall; outlet aims at the disc face.
    const sections = [
      { z: .275, x: .305, y: .065, rx: .072, ry: .070 },
      { z: .205, x: .255, y: .055, rx: .068, ry: .064 },
      { z: .060, x: .150, y: .025, rx: .055, ry: .054 },
      { z: -.090, x: .090, y: .012, rx: .045, ry: .043 },
    ];
    const sides = 12, pos = [], uv = [], idx = [];
    for (let layer = 0; layer < 2; layer++) for (const s of sections) {
      for (let j = 0; j < sides; j++) {
        const a = j / sides * TAU, inset = layer ? .009 : 0;
        pos.push(s.x + Math.cos(a) * (s.rx - inset), s.y + Math.sin(a) * (s.ry - inset), s.z);
        uv.push(j / sides, (s.z - sections[3].z) / (sections[0].z - sections[3].z));
      }
    }
    const layerSize = sections.length * sides;
    for (let layer = 0; layer < 2; layer++) for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const n = (j + 1) % sides, base = layer * layerSize + i * sides,
          a = base + j, b = base + n, c = base + sides + n, d = base + sides;
        if (!layer) idx.push(a, d, b, b, d, c); else idx.push(a, b, d, b, c, d);
      }
    }
    // Close inlet/outlet rims and give the shell visible thickness.
    for (const i of [0, sections.length - 1]) for (let j = 0; j < sides; j++) {
      const n = (j + 1) % sides, a = i * sides + j, b = i * sides + n;
      if (!i) idx.push(a, b, a + layerSize, b, b + layerSize, a + layerSize);
      else idx.push(a + layerSize, b + layerSize, a, b, a, b + layerSize);
    }
    const shell = new THREE.BufferGeometry();
    shell.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    shell.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    shell.setIndex(idx);
    const flatShell = shell.toNonIndexed(); flatShell.computeVertexNormals(); part(out, flatShell, CARBON);
    // Inlet lip and vanes rooted in the lower shell (not floating inside the mouth).
    const s = sections[0];
    const lip = new THREE.TorusGeometry(1, .075, 4, 12);
    lip.scale(s.rx, s.ry, 1); lip.translate(s.x, s.y, s.z); part(out, lip, 0x464c55);
    for (const dx of [-.034, .034]) {
      const vane = new THREE.Shape(), stations = [sections[0], sections[1], sections[2]];
      for (let i = 0; i < stations.length; i++) {
        const q = stations[i], k = Math.sqrt(1 - (dx / q.rx) ** 2);
        const bottom = q.y - q.ry * k + .008;
        if (!i) vane.moveTo(-q.z, bottom); else vane.lineTo(-q.z, bottom);
      }
      for (let i = stations.length - 1; i >= 0; i--) {
        const q = stations[i]; vane.lineTo(-q.z, q.y + q.ry * .30);
      }
      vane.closePath();
      const g = new THREE.ExtrudeGeometry(vane, { depth: .004, bevelEnabled: false, steps: 1 });
      g.rotateY(Math.PI / 2); g.translate(s.x + dx - .002, 0, 0); part(out, g, 0x4e555f);
    }
    return out;
  }

  function buildSuspension() {
    const out = [];
    // The body module has no rear gearbox; this cradle anchors the rear hardpoints.
    box(out, .340, .240, .600, 0, .360, -1.840, CARBON);
    for (const axle of [WHEEL.axleF, WHEEL.axleR]) {
      const front = axle > 0, half = front ? WHEEL.halfTrackF : WHEEL.halfTrackR;
      const width = front ? WHEEL.frontW : WHEEL.rearW, cy = front ? WHEEL.frontR : WHEEL.rearR;
      const rackX = front ? .075 : .145, rackZ = axle + (front ? .34 : -.32);
      // Rack ends are buried in the narrow nose/gearbox, not suspended in air.
      rod(out, [-rackX, cy - .055, rackZ], [rackX, cy - .055, rackZ], .024, CARBON, 8);
      for (const s of [-1, 1]) {
        const ux = s * (half - width / 2 - .008), lx = s * (half - width / 2 - .026);
        const uprightX = s * (half - width / 2 + .006);
        const lower = [lx, cy - .085, axle], upper = [ux, cy + .055, axle];
        // Upright is inboard of the rotor; spindle reaches the rotating hub.
        rod(out, [uprightX, cy - .10, axle], [uprightX, cy + .075, axle], .031, 0x606773, 8);
        cylinder(out, .052, .052, width * .76, s * (half - .012), 0x4d545f, 12)
          .translate(0, cy, axle);
        for (const end of [lower, upper]) joint(out, end, .021, WHITE);
        // Carrier struts land on the caliper's stationary ring, clear of bell/rotor.
        for (const y of [-.075, .075]) {
          rod(out, [uprightX, cy + (y < 0 ? -.085 : .055), axle],
            [s * (half - .055), cy + y, axle - .129], .009, STEEL, 8);
        }
        // Paired A-arms use pickups inside the survival cell or gearbox cradle.
        for (const level of [0, 1]) {
          const hi = level === 1, end = hi ? upper : lower;
          const ix = s * (front ? .100 : .140);
          const y = front ? (hi ? .315 : .245) : (hi ? .435 : .305);
          const spread = front ? (hi ? .100 : .200) : .200;
          const p1 = [ix, y, axle - spread], p2 = [ix, y, axle + spread];
          rod(out, p1, end, hi ? .0105 : .013, CARBON);
          rod(out, p2, end, hi ? .0105 : .013, CARBON);
          rod(out, p1, p2, hi ? .008 : .009, CARBON);
          for (const p of [p1, p2]) {
            joint(out, p, .016, WHITE);
            box(out, .026, .047, .055, p[0] - s * .013, p[1], p[2], 0x333841);
          }
        }
        // Pushrod and rocker are seated in the chassis, including their pivot.
        const pushLow = [lx, cy - .075, axle + .014];
        const pushHigh = [s * .235, front ? .400 : .450, axle + (front ? .060 : -.060)];
        const rocker = [s * .150, front ? .365 : .430, axle + (front ? -.120 : .120)];
        rod(out, pushLow, pushHigh, .011, WHITE);
        for (const p of [pushLow, pushHigh]) joint(out, p, .018, WHITE);
        rod(out, pushHigh, rocker, .016, CARBON);
        joint(out, rocker, .020, WHITE);
        box(out, .040, .085, .062, ...pushHigh, 0x3b414a);
        // Steering tie (front) / toe link (rear), terminating on the upright.
        const tieA = [s * rackX, cy - .055, rackZ];
        const tieB = [ux, cy - .025, axle + (front ? .095 : -.085)];
        rod(out, tieA, tieB, .008, STEEL);
        joint(out, tieA, .017, WHITE); joint(out, tieB, .017, WHITE);
        rod(out, tieB, [ux, cy + .040, axle], .010, CARBON);
      }
    }
    return out;
  }

  window.F1.buildCarWheelGeometry = function () {
    const suspension = buildSuspension();
    return {
      wheelFront: finish(buildWheel(WHEEL.frontR, WHEEL.frontW)),
      wheelRear: finish(buildWheel(WHEEL.rearR, WHEEL.rearW)),
      disc: finish(buildDisc()),
      caliper: finish(buildCaliper()),
      suspension: finish(suspension),
      brakeDuct: finish(buildDuct()),
    };
  };
})();
