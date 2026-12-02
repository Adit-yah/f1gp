'use strict';
/* Connected procedural F1 bodywork. Load after 00_core.js and before 20_car.js.
   Coordinates match 20_car.js: +Z forward, +Y up, metres. */
(function () {
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function mesh(pos, uv, index) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    return g;
  }

  // Closed solids are volume-oriented after triangulation, keeping caps and
  // sides outward even when a caller supplies sections in reverse order.
  function closedMesh(pos, uv, index) {
    let volume = 0;
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
      volume += pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1])
        + pos[a + 1] * (pos[b + 2] * pos[c] - pos[b] * pos[c + 2])
        + pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
    }
    if (volume < 0) for (let i = 0; i < index.length; i += 3) {
      const swap = index[i + 1]; index[i + 1] = index[i + 2]; index[i + 2] = swap;
    }
    return mesh(pos, uv, index);
  }

  // Superellipse section loft. Sections run from low to high Z. The optional
  // intake is a genuine annular opening; the optional cockpit removes the two
  // upper quads per ring and closes the opening with a floor and inner walls.
  function loft(sections, sides, power, intake, cockpit, openFront) {
    sections = sections.slice().sort((a, b) => a.z - b.z);
    const pos = [], uv = [], idx = [];
    const z0 = sections[0].z, z1 = sections[sections.length - 1].z;
    const span = Math.max(0.001, z1 - z0);
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      for (let j = 0; j < sides; j++) {
        const a = j / sides * TAU, c = Math.cos(a), n = Math.sin(a);
        pos.push((s.x || 0) + Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * s.w * 0.5,
          s.y + Math.sign(n) * Math.pow(Math.abs(n), 2 / power) * s.h * 0.5, s.z);
        uv.push(j / sides, (s.z - z0) / span);
      }
    }
    const top = sides / 4, holeStart = cockpit ? sections.findIndex(s => s.z === cockpit.front) : -1;
    const holeEnd = cockpit ? sections.findIndex(s => s.z === cockpit.back) : -1;
    if (cockpit && (holeStart < 0 || holeEnd <= holeStart || sides % 4 !== 0)) throw new Error('Invalid cockpit section range');
    for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < sides; j++) {
        if (cockpit && i >= holeStart && i < holeEnd && (j === top - 1 || j === top)) continue;
        const n = (j + 1) % sides;
        const a = i * sides + j, b = i * sides + n;
        const c = (i + 1) * sides + n, d = (i + 1) * sides + j;
        idx.push(a, b, d, b, c, d);
      }
    }
    if (cockpit) {
      // The rim is shared with the exterior, so there is no open edge or
      // coincident cover panel. Inner walls fall to a recessed, closed well.
      const inner = [], innerBase = pos.length / 3;
      for (let i = holeStart; i <= holeEnd; i++) {
        for (const j of [top - 1, top + 1]) {
          const o = (i * sides + j) * 3;
          inner.push(pos.length / 3);
          pos.push(pos[o] * cockpit.widthScale, cockpit.floor, pos[o + 2]);
          uv.push(j / sides, i / (sections.length - 1));
        }
      }
      const ringCount = holeEnd - holeStart + 1;
      for (let i = 0; i < ringCount - 1; i++) {
        const a = holeStart + i, b = a + 1, ia = i * 2, ib = ia + 2;
        for (const off of [0, 1]) {
          const outerA = a * sides + (off ? top + 1 : top - 1);
          const outerB = b * sides + (off ? top + 1 : top - 1);
          idx.push(outerA, innerBase + ia + off, outerB, outerB, innerBase + ia + off, innerBase + ib + off);
        }
      }
      // Front and rear cheek walls follow all three upper rim vertices; using
      // a single chord here would leave the crown vertex non-manifold.
      const cheekMids = [];
      for (const end of [holeStart, holeEnd]) {
        const ring = end * sides, bi = end === holeStart ? 0 : (ringCount - 1) * 2;
        const mid = pos.length / 3; cheekMids.push(mid);
        pos.push(0, cockpit.floor, sections[end].z); uv.push(0.5, 0.5);
        const center = pos.length / 3, z = sections[end].z;
        pos.push(0, (pos[(ring + top) * 3 + 1] + cockpit.floor) * 0.5, z); uv.push(0.5, 0.5);
        const boundary = [ring + top + 1, ring + top, ring + top - 1, innerBase + bi, mid, innerBase + bi + 1];
        for (let i = 0; i < boundary.length; i++) idx.push(center, boundary[i], boundary[(i + 1) % boundary.length]);
      }
      // Closed well floor, wound opposite the surrounding inner walls.
      const floorCenter = pos.length / 3;
      pos.push(0, cockpit.floor, (sections[holeStart].z + sections[holeEnd].z) * 0.5);
      uv.push(0.5, 0.5);
      const boundary = [];
      for (let i = 0; i < ringCount; i++) boundary.push(innerBase + i * 2);
      boundary.push(cheekMids[1]);
      for (let i = ringCount - 1; i >= 0; i--) boundary.push(innerBase + i * 2 + 1);
      boundary.push(cheekMids[0]);
      for (let i = 0; i < boundary.length; i++) idx.push(floorCenter, boundary[i], boundary[(i + 1) % boundary.length]);
    }
    let center = pos.length / 3;
    pos.push(sections[0].x || 0, sections[0].y, z0); uv.push(0.5, 0);
    for (let j = 0; j < sides; j++) idx.push(center, (j + 1) % sides, j);
    const last = sections[sections.length - 1], base = (sections.length - 1) * sides;
    if (intake) {
      const inner = [];
      for (let j = 0; j < sides; j++) {
        const a = j / sides * TAU, c = Math.cos(a), n = Math.sin(a);
        const x = (last.x || 0) + Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * last.w * intake.sx * 0.5;
        const y = last.y + intake.dy + Math.sign(n) * Math.pow(Math.abs(n), 2 / power) * last.h * intake.sy * 0.5;
        inner.push(pos.length / 3); pos.push(x, y, last.z); uv.push(0.5 + c * 0.25, 0.5 + n * 0.25);
      }
      for (let j = 0; j < sides; j++) {
        const n = (j + 1) % sides;
        idx.push(base + j, base + n, inner[n], base + j, inner[n], inner[j]);
      }
    } else if (!openFront) {
      center = pos.length / 3;
      pos.push(last.x || 0, last.y, z1); uv.push(0.5, 1);
      for (let j = 0; j < sides; j++) idx.push(center, base + j, base + (j + 1) % sides);
    }
    return intake ? mesh(pos, uv, idx) : closedMesh(pos, uv, idx);
  }

  // Closed section extruded across X; profile runs lower LE -> lower TE ->
  // upper TE -> upper LE, giving outward winding and rounded airfoil caps.
  function wing(sections, samples) {
    const pos = [], uv = [], idx = [], ring = samples || 12;
    const lowerCount = Math.ceil(ring / 2), upperCount = ring - lowerCount;
    for (let i = 0; i < sections.length; i++) {
      const s = sections[i];
      for (let j = 0; j < ring; j++) {
        const upper = j >= lowerCount;
        // Include TE once, then sample only the upper interior: no coincident
        // upper/lower vertices or zero-width trailing-edge strips.
        const u = upper ? 1 - (j - lowerCount + 1) / (upperCount + 1) : j / (lowerCount - 1);
        const thick = Math.max(0, 5 * s.thickness * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u * u * u - 0.1036 * u * u * u * u));
        const camber = Math.sin(Math.PI * u) * (s.camber || 0);
        pos.push(s.x, s.y + camber + thick * s.chord, s.z + s.chord * (0.5 - u));
        uv.push(u, i / Math.max(1, sections.length - 1));
      }
    }
    for (let i = 0; i < sections.length - 1; i++) {
      for (let j = 0; j < ring; j++) {
        const n = (j + 1) % ring;
        const a = i * ring + j, b = i * ring + n;
        const c = (i + 1) * ring + n, d = (i + 1) * ring + j;
        idx.push(a, b, d, b, c, d);
      }
    }
    for (const end of [0, sections.length - 1]) {
      const s = sections[end], c = pos.length / 3;
      pos.push(s.x, s.y, s.z); uv.push(0.5, 0.5);
      for (let j = 0; j < ring; j++) {
        const n = (j + 1) % ring;
        if (end === 0) idx.push(c, end * ring + n, end * ring + j);
        else idx.push(c, end * ring + j, end * ring + n);
      }
    }
    return closedMesh(pos, uv, idx);
  }

  function rod(a, b, radius, sides) {
    const va = new THREE.Vector3(a[0], a[1], a[2]), vb = new THREE.Vector3(b[0], b[1], b[2]);
    const dir = vb.clone().sub(va), g = new THREE.CylinderGeometry(radius, radius, dir.length(), sides || 7, 1, false);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q));
    g.translate((va.x + vb.x) * 0.5, (va.y + vb.y) * 0.5, (va.z + vb.z) * 0.5);
    return g;
  }

  // TubeGeometry leaves open ends on an open curve. Cap those ends explicitly
  // so the halo is a closed solid rather than two invisible open collars.
  function cappedTube(curve, segments, radius, radialSegments) {
    const pos = [], uv = [], idx = [], frames = curve.computeFrenetFrames(segments, false);
    for (let i = 0; i <= segments; i++) {
      const p = curve.getPointAt(i / segments);
      for (let j = 0; j < radialSegments; j++) {
        const a = j / radialSegments * TAU, n = frames.normals[i].clone().multiplyScalar(Math.cos(a))
          .addScaledVector(frames.binormals[i], Math.sin(a));
        pos.push(p.x + radius * n.x, p.y + radius * n.y, p.z + radius * n.z);
        uv.push(j / radialSegments, i / segments);
      }
    }
    for (let i = 0; i < segments; i++) for (let j = 0; j < radialSegments; j++) {
      const n = (j + 1) % radialSegments, a = i * radialSegments + j, b = i * radialSegments + n;
      const c = (i + 1) * radialSegments + n, d = (i + 1) * radialSegments + j;
      idx.push(a, b, d, b, c, d);
    }
    for (const end of [0, 1]) {
      const point = curve.getPointAt(end), tangent = curve.getTangentAt(end).normalize();
      const center = pos.length / 3, base = end * segments * radialSegments;
      pos.push(point.x, point.y, point.z); uv.push(0.5, 0.5);
      for (let j = 0; j < radialSegments; j++) {
        const a = base + j, b = base + (j + 1) % radialSegments, ia = a * 3, ib = b * 3;
        const ax = pos[ia] - point.x, ay = pos[ia + 1] - point.y, az = pos[ia + 2] - point.z;
        const bx = pos[ib] - point.x, by = pos[ib + 1] - point.y, bz = pos[ib + 2] - point.z;
        const outward = (ay * bz - az * by) * tangent.x + (az * bx - ax * bz) * tangent.y + (ax * by - ay * bx) * tangent.z;
        if ((end === 0 && outward > 0) || (end === 1 && outward < 0)) idx.push(center, b, a);
        else idx.push(center, a, b);
      }
    }
    return closedMesh(pos, uv, idx);
  }

  // Convex planform prism in XZ, used for the floor and diffuser ramps.
  function planform(points, bottom, top) {
    const pos = [], uv = [], idx = [], n = points.length;
    let area = 0;
    for (let i = 0; i < n; i++) { const p = points[i], q = points[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; }
    if (area < 0) points = points.slice().reverse();
    const xs = points.map(p => p[0]), zs = points.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    for (const y of [bottom, top]) for (const p of points) {
      pos.push(p[0], y, p[1]); uv.push((p[0] - x0) / (x1 - x0), (p[1] - z0) / (z1 - z0));
    }
    let cx = 0, cz = 0;
    for (const p of points) { cx += p[0] / n; cz += p[1] / n; }
    const bc = pos.length / 3; pos.push(cx, bottom, cz); uv.push(0.5, 0.5);
    const tc = pos.length / 3; pos.push(cx, top, cz); uv.push(0.5, 0.5);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(bc, j, i, tc, n + i, n + j, i, j, n + j, i, n + j, n + i);
    }
    return closedMesh(pos, uv, idx);
  }

  // Closed thin plate normal to X, for endplates, fins and fences.
  function plateZY(points, x, thickness) {
    let area = 0;
    for (let i = 0; i < points.length; i++) { const p = points[i], q = points[(i + 1) % points.length]; area += p[0] * q[1] - q[0] * p[1]; }
    if (area > 0) points = points.slice().reverse(); // clockwise in ZY => ring normal +X
    const pos = [], uv = [], idx = [], n = points.length;
    const zs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const z0 = Math.min(...zs), z1 = Math.max(...zs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    for (const xx of [x - thickness * 0.5, x + thickness * 0.5]) for (const p of points) {
      pos.push(xx, p[1], p[0]); uv.push((p[0] - z0) / Math.max(0.001, z1 - z0), (p[1] - y0) / Math.max(0.001, y1 - y0));
    }
    let cz = 0, cy = 0;
    for (const p of points) { cz += p[0] / n; cy += p[1] / n; }
    const a = pos.length / 3; pos.push(x - thickness * 0.5, cy, cz); uv.push(0.5, 0.5);
    const b = pos.length / 3; pos.push(x + thickness * 0.5, cy, cz); uv.push(0.5, 0.5);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(a, i, j, b, n + j, n + i, i, n + i, n + j, i, n + j, j);
    }
    return closedMesh(pos, uv, idx);
  }

  function white(g) {
    const colors = new Float32Array(g.attributes.position.count * 3); colors.fill(1);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return g;
  }

  window.F1.buildCarBodyGeometry = function () {
    const painted = [], carbon = [], accent = [];
    const P = g => painted.push(g), C = g => carbon.push(g), A = g => accent.push(g);

    // One uninterrupted survival cell: broad cockpit shoulders taper through
    // the front chassis into a narrow, raised nose bridge.
    const tub = [
      { z: -1.58, y: 0.42, w: 0.38, h: 0.27 }, { z: -1.05, y: 0.41, w: 0.51, h: 0.31 },
      { z: -0.48, y: 0.40, w: 0.61, h: 0.34 }, { z: -0.34, y: 0.395, w: 0.625, h: 0.345 },
      { z: 0.02, y: 0.39, w: 0.64, h: 0.35 }, { z: 0.38, y: 0.38, w: 0.62, h: 0.34 },
      { z: 0.64, y: 0.358, w: 0.69, h: 0.31 }, { z: 0.72, y: 0.35, w: 0.70, h: 0.30 },
      { z: 1.00, y: 0.32, w: 0.62, h: 0.26 }, { z: 1.28, y: 0.30, w: 0.43, h: 0.21 },
      { z: 1.72, y: 0.275, w: 0.28, h: 0.16 }, { z: 2.12, y: 0.25, w: 0.18, h: 0.12 },
      { z: 2.46, y: 0.235, w: 0.09, h: 0.075 },
    ];
    P(loft(tub, 16, 3.6, null, { front: -0.34, back: 0.64, floor: 0.455, widthScale: 0.80 }));

    // A recessed closed well sits below the open tub; the rolled lip follows
    // the actual superellipse shoulder height instead of floating above it.
    const well = new THREE.CylinderGeometry(1, 1, 0.008, 28);
    well.scale(0.176, 1, 0.43); well.translate(0, 0.459, 0.15); C(well);
    const lipPts = [];
    for (let i = 0; i < 32; i++) {
      const a = i / 32 * TAU, x = Math.cos(a) * 0.238, z = 0.15 + Math.sin(a) * 0.48;
      let lo = 0, hi = tub.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tub[m].z < z) lo = m; else hi = m; }
      const s0 = tub[lo], s1 = tub[hi], t = clamp((z - s0.z) / (s1.z - s0.z), 0, 1);
      const w = s0.w + (s1.w - s0.w) * t, h = s0.h + (s1.h - s0.h) * t, y = s0.y + (s1.y - s0.y) * t;
      const top = y + h * 0.5 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(x) / (w * 0.5), 3.6)), 1 / 3.6);
      lipPts.push(new THREE.Vector3(x, top + 0.004, z));
    }
    P(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lipPts, true), 40, 0.014, 6, true));
    P(loft([{ z: -0.30, y: 0.59, w: 0.34, h: 0.10 }, { z: -0.10, y: 0.61, w: 0.30, h: 0.09 }], 10, 3));

    // Low painted shoulder fairings bury the tub/pod join. Each overlaps both
    // solids along its full length, eliminating dark top-view seams without
    // adding a floating panel or changing the cockpit opening.
    for (const side of [-1, 1]) P(loft([
      { z: -1.08, y: 0.475, x: side * 0.39, w: 0.25, h: 0.075 },
      { z: -0.70, y: 0.505, x: side * 0.43, w: 0.29, h: 0.080 },
      { z: -0.20, y: 0.520, x: side * 0.44, w: 0.28, h: 0.085 },
      { z: 0.25, y: 0.515, x: side * 0.42, w: 0.25, h: 0.080 },
      { z: 0.58, y: 0.485, x: side * 0.37, w: 0.22, h: 0.070 },
    ], 12, 3.2));

    // Sidepods intersect the tub and floor along their entire inner/lower
    // edges. Their forward caps are annuli, not black patches over solid noses.
    for (const side of [-1, 1]) {
      const pod = [
        { z: -1.64, y: 0.30, w: 0.13, h: 0.11 }, { z: -1.38, y: 0.33, w: 0.32, h: 0.21 },
        { z: -1.02, y: 0.355, w: 0.45, h: 0.28 }, { z: -0.58, y: 0.37, w: 0.55, h: 0.31 },
        { z: -0.16, y: 0.36, w: 0.57, h: 0.29 }, { z: 0.28, y: 0.34, w: 0.52, h: 0.26 },
        { z: 0.64, y: 0.32, w: 0.47, h: 0.23 }, { z: 0.88, y: 0.31, w: 0.43, h: 0.205 },
      ].map(s => Object.assign(s, { x: side * 0.55 }));
      P(loft(pod, 14, 3.4, { sx: 0.62, sy: 0.58, dy: 0.008 }));
      C(loft([
        { z: 0.88, y: 0.318, x: side * 0.55, w: 0.2666, h: 0.1189 },
        { z: 0.76, y: 0.325, x: side * 0.55, w: 0.250, h: 0.110 },
        { z: 0.68, y: 0.33, x: side * 0.55, w: 0.220, h: 0.095 },
      ], 14, 3.4, null, null, true));
      // Closed recessed duct back, 0.19 m behind the annular intake mouth.
      const back = new THREE.BoxGeometry(0.205, 0.083, 0.008);
      back.translate(side * 0.55, 0.33, 0.686); C(back);
      // Upper shoulder cooling gills sit on, not inside, the tapered pod crown.
      for (let k = 0; k < 4; k++) {
        const g = new THREE.BoxGeometry(0.014, 0.008, 0.14 - k * 0.012);
        g.applyMatrix4(new THREE.Matrix4().makeRotationZ(side * -0.16));
        g.translate(side * (0.686 + k * 0.004), 0.516 - k * 0.012, -0.42 - k * 0.18); C(g);
      }
      // Contrast blade follows both pod taper and the floor junction.
      A(loft([
        { z: -1.01, y: 0.332, x: side * 0.774, w: 0.010, h: 0.026 },
        { z: -0.65, y: 0.335, x: side * 0.826, w: 0.010, h: 0.026 },
        { z: -0.25, y: 0.333, x: side * 0.837, w: 0.010, h: 0.026 },
        { z: -0.16, y: 0.332, x: side * 0.834, w: 0.010, h: 0.026 },
      ], 8, 3));
    }

    // Engine cover grows out of the tub and airbox, then tapers into the crash
    // structure. The shark fin is embedded along its upper spine.
    P(loft([
      { z: -1.98, y: 0.43, w: 0.13, h: 0.12 }, { z: -1.58, y: 0.49, w: 0.27, h: 0.29 },
      { z: -1.10, y: 0.57, w: 0.37, h: 0.40 }, { z: -0.64, y: 0.60, w: 0.40, h: 0.39 },
      { z: -0.28, y: 0.58, w: 0.32, h: 0.31 }, { z: -0.02, y: 0.52, w: 0.25, h: 0.23 },
    ], 14, 3.2));
    P(loft([
      { z: -0.48, y: 0.735, w: 0.25, h: 0.25 }, { z: -0.30, y: 0.765, w: 0.245, h: 0.255 },
      { z: -0.06, y: 0.775, w: 0.22, h: 0.235 },
    ], 12, 3.2, { sx: 0.64, sy: 0.60, dy: 0.005 }));
    C(loft([
      { z: -0.06, y: 0.780, w: 0.1408, h: 0.141 }, { z: -0.16, y: 0.775, w: 0.125, h: 0.125 },
    ], 12, 3.2, null, null, true));
    C(plateZY([[-1.94, 0.46], [-1.60, 0.67], [-0.96, 0.83], [-0.42, 0.88], [-0.24, 0.78], [-0.78, 0.73]], 0, 0.018));

    // Floor and diffuser are single closed planforms, overlapping the tub,
    // sidepods and rear crash structure rather than meeting at their edges.
    C(planform([[-0.43, 1.30], [0.43, 1.30], [0.68, 0.70], [0.82, -0.55], [0.76, -1.75], [0.60, -2.34], [-0.60, -2.34], [-0.76, -1.75], [-0.82, -0.55], [-0.68, 0.70]], 0.035, 0.092));
    C(loft([
      { z: -2.57, y: 0.245, w: 1.03, h: 0.045 }, { z: -2.30, y: 0.195, w: 1.15, h: 0.045 },
      { z: -1.90, y: 0.135, w: 1.18, h: 0.040 }, { z: -1.62, y: 0.108, w: 1.12, h: 0.035 },
    ], 12, 7));
    for (const x of [-0.42, -0.21, 0, 0.21, 0.42]) {
      C(plateZY([[-2.54, 0.085], [-2.54, 0.245], [-1.78, 0.14], [-1.70, 0.085]], x, 0.012));
    }
    C(loft([
      { z: -2.53, y: 0.32, w: 0.11, h: 0.10 }, { z: -2.10, y: 0.34, w: 0.16, h: 0.14 },
      { z: -1.64, y: 0.35, w: 0.23, h: 0.17 },
    ], 10, 3.5));

    // Front wing: three overlapping airfoils, swept tip sections, endplates
    // and vanes. Twin pylons physically join the centre section to the nose.
    C(wing([
      { x: -0.93, y: 0.105, z: 2.39, chord: 0.38, thickness: 0.12, camber: 0.014 },
      { x: -0.55, y: 0.105, z: 2.42, chord: 0.44, thickness: 0.11, camber: 0.012 },
      { x: 0, y: 0.108, z: 2.43, chord: 0.46, thickness: 0.10, camber: 0.010 },
      { x: 0.55, y: 0.105, z: 2.42, chord: 0.44, thickness: 0.11, camber: 0.012 },
      { x: 0.93, y: 0.105, z: 2.39, chord: 0.38, thickness: 0.12, camber: 0.014 },
    ], 12));
    C(wing([
      { x: -0.91, y: 0.157, z: 2.25, chord: 0.25, thickness: 0.13, camber: 0.016 },
      { x: -0.48, y: 0.16, z: 2.27, chord: 0.28, thickness: 0.12, camber: 0.014 },
      { x: 0, y: 0.162, z: 2.28, chord: 0.29, thickness: 0.11, camber: 0.012 },
      { x: 0.48, y: 0.16, z: 2.27, chord: 0.28, thickness: 0.12, camber: 0.014 },
      { x: 0.91, y: 0.157, z: 2.25, chord: 0.25, thickness: 0.13, camber: 0.016 },
    ], 12));
    C(wing([
      { x: -0.84, y: 0.203, z: 2.14, chord: 0.18, thickness: 0.14, camber: 0.014 },
      { x: 0, y: 0.207, z: 2.16, chord: 0.21, thickness: 0.13, camber: 0.012 },
      { x: 0.84, y: 0.203, z: 2.14, chord: 0.18, thickness: 0.14, camber: 0.014 },
    ], 12));
    for (const side of [-1, 1]) {
      C(plateZY([[2.61, 0.065], [2.58, 0.205], [2.20, 0.275], [2.03, 0.16], [2.12, 0.065]], side * 0.939, 0.022));
      A(plateZY([[2.59, 0.185], [2.57, 0.215], [2.23, 0.274], [2.20, 0.247]], side * 0.953, 0.008));
      C(plateZY([[2.38, 0.075], [2.34, 0.22], [2.13, 0.245], [2.06, 0.15]], side * 0.72, 0.012));
      C(rod([side * 0.045, 0.125, 2.28], [side * 0.045, 0.255, 2.20], 0.022, 6));
    }

    // Rear wing mainplane and beam wing; the existing animated DRS flap can
    // remain a separate mesh above this fixed mainplane during integration.
    C(wing([
      { x: -0.52, y: 0.905, z: -2.28, chord: 0.37, thickness: 0.13, camber: -0.018 },
      { x: 0, y: 0.92, z: -2.30, chord: 0.40, thickness: 0.12, camber: -0.020 },
      { x: 0.52, y: 0.905, z: -2.28, chord: 0.37, thickness: 0.13, camber: -0.018 },
    ], 12));
    C(wing([
      { x: -0.48, y: 0.49, z: -2.40, chord: 0.29, thickness: 0.15, camber: -0.014 },
      { x: 0, y: 0.50, z: -2.42, chord: 0.31, thickness: 0.14, camber: -0.015 },
      { x: 0.48, y: 0.49, z: -2.40, chord: 0.29, thickness: 0.15, camber: -0.014 },
    ], 12));
    for (const side of [-1, 1]) {
      C(plateZY([[-2.61, 0.78], [-2.60, 1.055], [-2.42, 1.075], [-2.04, 0.955], [-2.05, 0.77]], side * 0.533, 0.024));
      A(plateZY([[-2.59, 1.015], [-2.59, 1.056], [-2.42, 1.075], [-2.10, 0.970]], side * 0.548, 0.008));
      C(plateZY([[-2.60, 0.425], [-2.59, 0.585], [-2.27, 0.565], [-2.22, 0.445]], side * 0.493, 0.018));
      C(rod([side * 0.055, 0.37, -2.02], [side * 0.15, 0.89, -2.27], 0.024, 7));
    }

    // Floor fences and multi-blade bargeboards overlap the floor edge and tub.
    for (const side of [-1, 1]) {
      C(plateZY([[1.15, 0.095], [0.93, 0.11], [0.60, 0.34], [0.78, 0.35], [1.12, 0.18]], side * 0.46, 0.014));
      C(plateZY([[0.87, 0.095], [0.70, 0.10], [0.49, 0.27], [0.63, 0.28]], side * 0.60, 0.012));
      for (let k = 0; k < 2; k++) {
        C(plateZY([[-0.28 - k * 0.34, 0.09], [-0.43 - k * 0.34, 0.09], [-0.37 - k * 0.34, 0.27], [-0.25 - k * 0.34, 0.25]], side * (0.77 + k * 0.015), 0.012));
      }
    }

    // Halo hoop ends and all three supports penetrate the survival cell.
    const haloCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.30, 0.49, 0.61), new THREE.Vector3(-0.365, 0.79, 0.38),
      new THREE.Vector3(-0.30, 0.885, 0.02), new THREE.Vector3(0, 0.915, -0.19),
      new THREE.Vector3(0.30, 0.885, 0.02), new THREE.Vector3(0.365, 0.79, 0.38),
      new THREE.Vector3(0.30, 0.49, 0.61),
    ]);
    C(cappedTube(haloCurve, 40, 0.027, 7));
    // Route the centre pillar ahead of the helmet, then above its crown; the
    // old straight diagonal passed through the driver and camera sightline.
    C(rod([0, 0.50, 0.69], [0, 0.825, 0.57], 0.026, 7));
    C(rod([0, 0.825, 0.57], [0, 0.90, 0.02], 0.026, 7));
    C(rod([0, 0.90, 0.02], [0, 0.905, -0.19], 0.026, 7));
    for (const side of [-1, 1]) C(rod([side * 0.29, 0.50, -0.20], [side * 0.235, 0.865, -0.15], 0.024, 7));
    A(rod([0, 0.912, -0.205], [0, 0.912, -0.105], 0.030, 7));

    // Mirror stalks root inside the cockpit shoulders; housings overlap them.
    for (const side of [-1, 1]) {
      C(rod([side * 0.27, 0.48, 0.67], [side * 0.47, 0.655, 0.78], 0.009, 6));
      P(loft([
        { z: 0.745, y: 0.67, x: side * 0.49, w: 0.12, h: 0.052 },
        { z: 0.81, y: 0.67, x: side * 0.49, w: 0.13, h: 0.055 },
      ], 8, 3.5));
      A(loft([{ z: 0.807, y: 0.695, x: side * 0.49, w: 0.10, h: 0.009 }, { z: 0.817, y: 0.695, x: side * 0.49, w: 0.10, h: 0.009 }], 8, 3));
    }

    // T-cam, antenna and nose pitot, all with rooted mounts.
    C(rod([0, 0.865, -0.17], [0, 0.955, -0.17], 0.016, 6));
    C(loft([{ z: -0.225, y: 0.965, w: 0.19, h: 0.045 }, { z: -0.115, y: 0.965, w: 0.19, h: 0.045 }], 8, 3));
    C(rod([0.26, 0.48, 0.53], [0.26, 0.985, 0.53], 0.004, 5));
    C(rod([0, 0.31, 1.38], [0, 0.415, 1.43], 0.005, 5));
    C(rod([0, 0.415, 1.43], [0, 0.415, 1.64], 0.005, 5));

    const finish = list => F1.mergeGeometries(list.map(white));
    return { painted: finish(painted), carbon: finish(carbon), accent: finish(accent) };
  };
})();
