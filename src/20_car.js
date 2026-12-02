'use strict';
/* ============================================================
   20_car.js — procedural F1 car + visual FX
   INTEGRATION NOTES:
   - CarVisual.update(dt, physics, track) consumes the SPEC §30 physics
     fields (wheelSpin[4], steerAngle, drsOpen, suspension[4], longG,
     latG, speed, slipRear, lockup, surface, controls.brake, gearName,
     speedKmh, slipFront).
   - Cockpit eye point: visual.cockpitAnchor (0, 0.74, 0.38) in body space,
     matching 60_cameras.js. Hardware is centred at its own pivots so helmet
     look and steering input never orbit parts around the car origin.
     setCockpitMode(bool) hides the player's helmet/visor for the helmet cam.
   - Draw calls per car ≈ 31 (merged body paint/carbon/accent/decals + suspension +
     4 wheel groups × (wheel, disc, caliper, duct, cover accent) + cockpit/DRS/rain light + FX).
   - Geometry is built once (module cache) and shared by all six cars.
   ============================================================ */
(function () {
  const U = F1.util;

  F1.TEAMS = F1.CAR_TEAMS;

  /* ---------------- shared geometry cache ---------------- */
  const WHEEL = { frontR: 0.34, rearR: 0.36, frontW: 0.305, rearW: 0.405, halfTrackF: 0.80, halfTrackR: 0.78, axleF: 1.8, axleR: -1.8 };
  let GEO = null;
  let CARBON_TEX = null;

  function carbonTexture() {
    if (!CARBON_TEX) CARBON_TEX = F1.createCarbonTexture();
    return CARBON_TEX;
  }

  function liveryTexture(team) {
    return F1.createCarLiveryTexture(team);
  }

  function sharedGeometry() {
    if (GEO) return GEO;
    const body = F1.buildCarBodyGeometry();
    const wheels = F1.buildCarWheelGeometry();

    // Integrator-owned parts are centred locally and positioned by named
    // groups below. Nothing here is baked into car space: animated parts must
    // rotate about their own centre, not about the car origin.
    const helmet = new THREE.SphereGeometry(0.145, 24, 16);
    const visor = new THREE.SphereGeometry(0.147, 24, 8, 0.55, Math.PI - 1.10, 1.16, 0.46);
    const shoulders = new THREE.BoxGeometry(0.44, 0.11, 0.30);

    // F1-style wheel: carbon face, thick hand grips and a recessed display.
    // The whole assembly is tilted as one group; its screen shares that frame.
    const swheelParts = [
      new THREE.BoxGeometry(0.25, 0.145, 0.025),
      new THREE.BoxGeometry(0.035, 0.155, 0.036),
      new THREE.BoxGeometry(0.18, 0.020, 0.030),
      new THREE.BoxGeometry(0.16, 0.025, 0.030),
    ];
    swheelParts[1].translate(-0.132, 0, 0);
    swheelParts[2].translate(0, 0.070, -0.002);
    swheelParts[3].translate(0, -0.070, -0.002);
    for (const x of [-0.132, 0.132]) {
      const grip = new THREE.BoxGeometry(0.010, 0.105, 0.039);
      grip.translate(x, -0.004, 0.003); swheelParts.push(grip);
    }
    // Recessed display surround and a pair of rear shift paddles.
    const screenSurround = new THREE.BoxGeometry(0.110, 0.066, 0.008);
    screenSurround.translate(0, 0.006, 0.015); swheelParts.push(screenSurround);
    for (const x of [-0.082, 0.082]) {
      const paddle = new THREE.BoxGeometry(0.026, 0.095, 0.008);
      paddle.translate(x, 0, -0.024); swheelParts.push(paddle);
    }
    const swheel = F1.mergeGeometries(swheelParts);
    swheelParts.forEach(g => g.dispose());

    // The flap extends aft (-Z) from its hinge. Positive X rotation therefore
    // lifts the trailing edge away from the fixed mainplane.
    const flap = new THREE.BoxGeometry(1.0, 0.022, 0.25);
    flap.translate(0, 0, -0.125);
    const flapTrailingEdge = new THREE.BoxGeometry(0.98, 0.004, 0.012);
    flapTrailingEdge.translate(0, 0.011, -0.244);

    // Two saddles bridge the mainplane's upper surface to the flap hinge;
    // the hinge barrels themselves stay fixed while the flap rotates.
    const drsHardwareParts = [];
    for (const x of [-0.37, 0.37]) {
      const saddle = new THREE.BoxGeometry(0.026, 0.030, 0.036);
      saddle.translate(x, 1.008, -2.29); drsHardwareParts.push(saddle);
      const barrel = new THREE.CylinderGeometry(0.011, 0.011, 0.042, 12);
      barrel.rotateZ(Math.PI / 2); barrel.translate(x, 1.025, -2.29);
      drsHardwareParts.push(barrel);
    }
    const drsHardware = F1.mergeGeometries(drsHardwareParts);
    drsHardwareParts.forEach(g => g.dispose());

    const steeringColumnParts = [];
    const column = new THREE.CylinderGeometry(0.016, 0.019, 1, 10);
    const columnA = new THREE.Vector3(0, 0.475, 0.48);
    const columnB = new THREE.Vector3(0, 0.575, 0.596);
    const columnDir = columnB.clone().sub(columnA);
    column.scale(1, columnDir.length(), 1);
    column.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), columnDir.clone().normalize())));
    column.translate((columnA.x + columnB.x) * 0.5, (columnA.y + columnB.y) * 0.5, (columnA.z + columnB.z) * 0.5);
    steeringColumnParts.push(column);
    const steeringBushing = new THREE.BoxGeometry(0.075, 0.038, 0.045);
    steeringBushing.translate(0, 0.480, 0.485); steeringColumnParts.push(steeringBushing);
    const steeringColumn = F1.mergeGeometries(steeringColumnParts);
    steeringColumnParts.forEach(g => g.dispose());

    // Rear cap of the crash structure is z=-2.53, centre y=0.32. The lens
    // sits on that face (not on top of the engine cover), inside a bezel.
    const rainLight = new THREE.BoxGeometry(0.12, 0.070, 0.018);
    rainLight.translate(0, 0.326, -2.540);
    const rainBezel = new THREE.BoxGeometry(0.148, 0.098, 0.014);
    rainBezel.translate(0, 0.326, -2.534);

    // Team-coloured F1 wheel-cover accent rings. The shared mesh carries both
    // faces; rear wheels scale it along X to match their wider covers.
    const accentPos = [], accentUv = [], accentIdx = [], accentSegments = 24;
    for (const s of [-1, 1]) {
      const x = s * 0.1475;
      for (let j = 0; j < accentSegments; j++) {
        const a0 = j / accentSegments * Math.PI * 2, a1 = (j + 1) / accentSegments * Math.PI * 2;
        const o = accentPos.length / 3;
        accentPos.push(x, Math.cos(a0) * 0.216, Math.sin(a0) * 0.216,
          x, Math.cos(a0) * 0.223, Math.sin(a0) * 0.223,
          x, Math.cos(a1) * 0.223, Math.sin(a1) * 0.223,
          x, Math.cos(a1) * 0.216, Math.sin(a1) * 0.216);
        accentUv.push(0, 0, 0, 1, 1, 1, 1, 0);
        if (s > 0) accentIdx.push(o, o + 1, o + 2, o, o + 2, o + 3);
        else accentIdx.push(o + 2, o + 1, o, o + 3, o + 2, o);
      }
    }
    const wheelAccent = new THREE.BufferGeometry();
    wheelAccent.setAttribute('position', new THREE.Float32BufferAttribute(accentPos, 3));
    wheelAccent.setAttribute('uv', new THREE.Float32BufferAttribute(accentUv, 2));
    wheelAccent.setIndex(accentIdx); wheelAccent.computeVertexNormals();

    // Three crisp decal types, merged into one draw call per car. UVs select
    // the wordmark, number and sponsor regions from the shared atlas layout.
    function decalPlane(w, h, x, y, z, rx, ry, v0, v1) {
      const g = new THREE.PlaneGeometry(w, h);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setY(i, v0 + uv.getY(i) * (v1 - v0));
      if (rx) g.rotateX(rx);
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      return g;
    }
    const decalParts = [
      decalPlane(0.98, 0.19, 0.838, 0.37, -0.38, 0, Math.PI / 2, 0.75, 1.00),
      decalPlane(0.98, 0.19, -0.838, 0.37, -0.38, 0, -Math.PI / 2, 0.75, 1.00),
      decalPlane(0.24, 0.24, 0, 0.412, 1.45, -Math.PI / 2, 0, 0.50, 0.75),
      decalPlane(0.34, 0.085, 0, 0.795, -1.05, -Math.PI / 2, 0, 0.25, 0.50),
    ];
    const decals = F1.mergeGeometries(decalParts);
    decalParts.forEach(g => g.dispose());

    GEO = Object.assign({}, body, wheels, {
      helmet, visor, shoulders, swheel, flap, flapTrailingEdge, drsHardware,
      steeringColumn, rainLight, rainBezel, wheelAccent, decals,
    });
    return GEO;
  }

  /* ---------------- particle FX ---------------- */
  class ParticleFX {
    constructor(capacity, opts) {
      this.cap = capacity;
      this.pos = new Float32Array(capacity * 3);
      this.vel = new Float32Array(capacity * 3);
      this.life = new Float32Array(capacity);
      this.maxLife = new Float32Array(capacity);
      this.size = new Float32Array(capacity);
      this.head = 0;
      this.gravity = opts.gravity || 0;
      this.grow = opts.grow || 0;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
      geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1));
      geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
        uniforms: { uColor: { value: new THREE.Color(opts.color) }, uGrow: { value: this.grow } },
        vertexShader: `
          attribute float aLife; attribute float aSize;
          uniform float uGrow;
          varying float vLife; varying float vNear;
          void main(){
            vLife = aLife;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            float dist = max(1.0, -mv.z);
            gl_PointSize = min(aSize * (1.0 + (1.0 - aLife) * uGrow) * (240.0 / dist), 160.0);
            vNear = smoothstep(1.5, 8.0, -mv.z); // fade particles the camera drives through
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: `
          varying float vLife; varying float vNear; uniform vec3 uColor;
          void main(){
            vec2 d = gl_PointCoord - 0.5;
            float r = length(d);
            float a = smoothstep(0.5, 0.12, r) * min(1.0, vLife * 2.2) * vNear;
            if (a < 0.01) discard;
            gl_FragColor = vec4(uColor, a);
          }`,
      });
      this.points = new THREE.Points(geo, mat);
      this.points.name = opts.additive ? 'FX_sparks' : 'FX_tireSmoke';
      this.points.frustumCulled = false;
      this.material = mat;
    }
    spawn(x, y, z, vx, vy, vz, size, life) {
      const i = this.head; this.head = (this.head + 1) % this.cap;
      this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
      this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
      this.life[i] = 1; this.maxLife[i] = life; this.size[i] = size;
    }
    update(dt) {
      const g = this.gravity;
      for (let i = 0; i < this.cap; i++) {
        if (this.life[i] <= 0) continue;
        this.life[i] -= dt / this.maxLife[i];
        this.vel[i * 3 + 1] += g * dt;
        this.pos[i * 3] += this.vel[i * 3] * dt;
        this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
        this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      }
      const geo = this.points.geometry;
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aLife.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
    }
    reset() { this.life.fill(0); this.points.geometry.attributes.aLife.needsUpdate = true; }
  }

  /* ---------------- skid marks ---------------- */
  class SkidRibbon {
    constructor(maxQuads) {
      this.max = maxQuads;
      this.pos = new Float32Array(maxQuads * 4 * 3);
      this.head = 0;
      const idx = new Uint32Array(maxQuads * 6);
      for (let i = 0; i < maxQuads; i++) {
        idx[i * 6] = i * 4; idx[i * 6 + 1] = i * 4 + 1; idx[i * 6 + 2] = i * 4 + 2;
        idx[i * 6 + 3] = i * 4; idx[i * 6 + 4] = i * 4 + 2; idx[i * 6 + 5] = i * 4 + 3;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      this.mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color: 0x0b0b0d, transparent: true, opacity: 0.42,
        polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, depthWrite: false,
      }));
      this.mesh.name = 'FX_skidRibbon';
      this.mesh.frustumCulled = false;
      this.last = [null, null]; // rear wheels L/R
    }
    add(wheelIdx, cx, cy, cz, dirX, dirZ) {
      const px = -dirZ * 0.14, pz = dirX * 0.14; // half-width across travel
      const last = this.last[wheelIdx];
      const i = this.head; this.head = (this.head + 1) % this.max;
      const o = i * 12;
      if (!last) {
        this.pos[o] = cx - px; this.pos[o + 1] = cy; this.pos[o + 2] = cz - pz;
        this.pos[o + 3] = cx + px; this.pos[o + 4] = cy; this.pos[o + 5] = cz + pz;
        this.last[wheelIdx] = { cx, cy, cz, px, pz };
        this.mesh.geometry.attributes.position.needsUpdate = true;
        return;
      }
      this.pos[o] = last.cx - last.px; this.pos[o + 1] = last.cy; this.pos[o + 2] = last.cz - last.pz;
      this.pos[o + 3] = last.cx + last.px; this.pos[o + 4] = last.cy; this.pos[o + 5] = last.cz + last.pz;
      this.pos[o + 6] = cx + px; this.pos[o + 7] = cy; this.pos[o + 8] = cz + pz;
      this.pos[o + 9] = cx - px; this.pos[o + 10] = cy; this.pos[o + 11] = cz - pz;
      this.last[wheelIdx] = { cx, cy, cz, px, pz };
      this.mesh.geometry.attributes.position.needsUpdate = true;
    }
    break_(wheelIdx) { this.last[wheelIdx] = null; }
    reset() { this.pos.fill(0); this.last = [null, null]; this.mesh.geometry.attributes.position.needsUpdate = true; }
  }

  /* ---------------- CarVisual ---------------- */
  F1.buildCarVisual = function (team, opts = {}) {
    sharedGeometry();
    const isPlayer = !!opts.isPlayer;

    const group = new THREE.Group();
    group.name = 'CarVisual_' + team.tla;
    const bodyGroup = new THREE.Group();
    bodyGroup.name = 'BodyGroup_pitchRoll';
    group.add(bodyGroup);

    // Clear-coated paint, woven clear-coated carbon and anodised accents need
    // distinct roughness responses; a single rough plastic material flattens
    // all three under the trackside lights.
    const liveryMat = new THREE.MeshPhysicalMaterial({
      map: liveryTexture(team), metalness: 0.38, roughness: 0.25,
      clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 1.3,
    });
    const carbonMat = new THREE.MeshPhysicalMaterial({
      map: carbonTexture(), vertexColors: true, roughness: 0.36, metalness: 0.32,
      clearcoat: 0.85, clearcoatRoughness: 0.22, envMapIntensity: 0.95,
    });
    const accentMat = new THREE.MeshPhysicalMaterial({
      color: team.accent, metalness: 0.68, roughness: 0.22,
      clearcoat: 1, clearcoatRoughness: 0.09, envMapIntensity: 1.2,
    });
    const paintedMesh = new THREE.Mesh(GEO.painted, liveryMat);
    const carbonMesh = new THREE.Mesh(GEO.carbon, carbonMat);
    const accentMesh = new THREE.Mesh(GEO.accent, accentMat);
    paintedMesh.name = 'Body_paint'; carbonMesh.name = 'Body_carbon'; accentMesh.name = 'Body_accent';
    paintedMesh.castShadow = true; carbonMesh.castShadow = true; accentMesh.castShadow = true;
    paintedMesh.receiveShadow = true; carbonMesh.receiveShadow = true; accentMesh.receiveShadow = true;
    const decalMat = new THREE.MeshStandardMaterial({
      map: F1.createCarDecalTexture(team), transparent: true, alphaTest: 0.02,
      depthWrite: false, roughness: 0.38, metalness: 0.12, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    const decalMesh = new THREE.Mesh(GEO.decals, decalMat);
    decalMesh.name = 'Body_decals';
    bodyGroup.add(paintedMesh, carbonMesh, accentMesh, decalMesh);

    // 22_car_wheels.js already bakes suspension vertices in car space. Keep
    // this mesh directly under group: bodyGroup would apply chassis pitch/roll
    // a second time to those baked chassis pickups, while its wheel ends would
    // still follow the independent wheel pivots.
    const suspensionMesh = new THREE.Mesh(GEO.suspension, carbonMat);
    suspensionMesh.name = 'Suspension_carSpace';
    suspensionMesh.castShadow = false; suspensionMesh.receiveShadow = true;
    group.add(suspensionMesh);

    const rainLightMat = new THREE.MeshStandardMaterial({
      color: 0x4a0503, emissive: 0xff1a0a, emissiveIntensity: 2.2,
      roughness: 0.24, metalness: 0.1, toneMapped: false,
    });
    const rainBezel = new THREE.Mesh(GEO.rainBezel, carbonMat);
    rainBezel.name = 'RainLight_bezel'; rainBezel.castShadow = false;
    const rainLight = new THREE.Mesh(GEO.rainLight, rainLightMat);
    rainLight.name = 'RainLight_lens';
    bodyGroup.add(rainBezel, rainLight);

    // Hinge at the upper mainplane, aft of its mid-chord. Closed rotation is
    // nearly flat; opening swings the trailing edge UP and aft, increasing the
    // slot instead of rotating the flap down through the fixed aerofoil.
    const drsAssembly = new THREE.Group();
    drsAssembly.name = 'DRS_assembly';
    const drsHardware = new THREE.Mesh(GEO.drsHardware, accentMat);
    drsHardware.name = 'DRS_fixed_hinges'; drsHardware.castShadow = false;
    const drsPivot = new THREE.Group();
    drsPivot.name = 'DRS_pivot';
    drsPivot.position.set(0, 1.025, -2.29);
    const flapMesh = new THREE.Mesh(GEO.flap, carbonMat);
    flapMesh.name = 'DRS_flap'; flapMesh.castShadow = true; flapMesh.receiveShadow = true;
    const flapTrailingEdge = new THREE.Mesh(GEO.flapTrailingEdge, accentMat);
    flapTrailingEdge.name = 'DRS_trailingEdge';
    drsPivot.add(flapMesh, flapTrailingEdge);
    drsPivot.rotation.x = 0.025;
    drsAssembly.add(drsHardware, drsPivot);
    bodyGroup.add(drsAssembly);

    // Driver hardware is seated in the 21_car_body.js well (y=0.556) and
    // below the halo hoop (y≈0.915). The eye point remains (0, 0.74, 0.38).
    const cockpit = new THREE.Group();
    cockpit.name = 'Cockpit_driverHardware';
    const helmetPivot = new THREE.Group();
    helmetPivot.name = 'Helmet_pivot';
    helmetPivot.position.set(0, 0.690, 0.255);
    const helmetMat = new THREE.MeshPhysicalMaterial({
      color: team.color, metalness: 0.28, roughness: 0.22,
      clearcoat: 1, clearcoatRoughness: 0.07, envMapIntensity: 1.25,
    });
    const helmet = new THREE.Mesh(GEO.helmet, helmetMat);
    helmet.name = 'Helmet_shell'; helmet.castShadow = true;
    const visorMat = new THREE.MeshPhysicalMaterial({
      color: 0x111923, metalness: 0.72, roughness: 0.10,
      clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5,
      transparent: true, opacity: 0.93, side: THREE.DoubleSide,
    });
    const visor = new THREE.Mesh(GEO.visor, visorMat);
    visor.name = 'Helmet_visor';
    // Visor shares the helmet pivot, so yaw/roll cannot slide it off the shell.
    helmetPivot.add(helmet, visor);
    const shoulders = new THREE.Mesh(GEO.shoulders, new THREE.MeshStandardMaterial({
      color: 0x20232a, roughness: 0.94, metalness: 0,
    }));
    shoulders.name = 'Driver_shoulders'; shoulders.position.set(0, 0.505, 0.235);
    shoulders.castShadow = true;

    const steeringAssembly = new THREE.Group();
    steeringAssembly.name = 'SteeringWheel_assembly';
    steeringAssembly.position.set(0, 0.590, 0.610);
    steeringAssembly.rotation.x = -0.32;
    const swheel = new THREE.Mesh(GEO.swheel, carbonMat);
    swheel.name = 'SteeringWheel_carbon'; swheel.castShadow = true;
    const steeringColumn = new THREE.Mesh(GEO.steeringColumn, carbonMat);
    steeringColumn.name = 'SteeringColumn'; steeringColumn.castShadow = false;
    steeringAssembly.add(swheel);
    cockpit.add(helmetPivot, shoulders, steeringAssembly, steeringColumn);
    bodyGroup.add(cockpit);

    // Player live wheel screen: a child of the tilted wheel, not an independently
    // placed billboard. Local +Z is the face normal; it steers with the wheel.
    let screenTex = null;
    let screen = null;
    if (isPlayer) {
      const cnv = document.createElement('canvas'); cnv.width = 128; cnv.height = 64;
      screenTex = new THREE.CanvasTexture(cnv);
      screenTex.encoding = THREE.sRGBEncoding;
      screenTex.minFilter = THREE.LinearFilter;
      screen = new THREE.Mesh(new THREE.PlaneGeometry(0.096, 0.052),
        new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false }));
      screen.name = 'SteeringWheel_liveScreen';
      screen.position.set(0, 0.006, 0.0195);
      steeringAssembly.add(screen);
    }

    // wheels: FL FR RL RR. 22_car_wheels.js centres every brake part on the
    // axle. Its duct and caliper lug use local +X, which must be mirrored toward
    // the chassis centre. The caliper stays on the rear (-Z) side; never mirror Z.
    const wheels = [];
    const wheelMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.66, metalness: 0.12,
      clearcoat: 0.18, clearcoatRoughness: 0.5, envMapIntensity: 0.75,
    });
    const frontDiscMat = new THREE.MeshStandardMaterial({
      vertexColors: true, emissive: 0xff3808, emissiveIntensity: 0,
      roughness: 0.44, metalness: 0.68, envMapIntensity: 1.0,
    });
    const rearDiscMat = frontDiscMat.clone();
    // Caliper vertex colours encode the red body, white ribs and steel lug;
    // tinting the whole mesh with the team accent destroys that detail.
    const caliperMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.30, metalness: 0.48,
      clearcoat: 0.8, clearcoatRoughness: 0.16, envMapIntensity: 1.1,
    });
    const wheelDefs = [
      { name: 'FL', x: -WHEEL.halfTrackF, z: WHEEL.axleF, r: WHEEL.frontR, front: true },
      { name: 'FR', x: WHEEL.halfTrackF, z: WHEEL.axleF, r: WHEEL.frontR, front: true },
      { name: 'RL', x: -WHEEL.halfTrackR, z: WHEEL.axleR, r: WHEEL.rearR, front: false },
      { name: 'RR', x: WHEEL.halfTrackR, z: WHEEL.axleR, r: WHEEL.rearR, front: false },
    ];
    const ductMat = carbonMat.clone();
    ductMat.side = THREE.DoubleSide;
    ductMat.roughness = 0.42;
    for (const wd of wheelDefs) {
      const side = Math.sign(wd.x);
      const pivot = new THREE.Group();
      pivot.name = 'Wheel_' + wd.name;
      pivot.position.set(wd.x, wd.r, wd.z);
      const spinner = new THREE.Mesh(wd.front ? GEO.wheelFront : GEO.wheelRear, wheelMat);
      spinner.name = 'Wheel_' + wd.name + '_tireRim';
      spinner.castShadow = true; spinner.receiveShadow = true;
      const disc = new THREE.Mesh(GEO.disc, wd.front ? frontDiscMat : rearDiscMat);
      disc.name = 'Brake_' + wd.name + '_disc';
      // Local +X on the brake hardware points OUTBOARD in the module. Flip it
      // for the right wheel and keep it for the left so every duct/caliper lug
      // faces the chassis centre instead of protruding through the tire.
      disc.scale.x = -side;
      const caliper = new THREE.Mesh(GEO.caliper, caliperMat);
      caliper.name = 'Brake_' + wd.name + '_caliper';
      caliper.scale.x = -side;
      const duct = new THREE.Mesh(GEO.brakeDuct, ductMat);
      duct.name = 'BrakeDuct_' + wd.name;
      duct.scale.x = -side;
      duct.castShadow = false;
      const coverAccent = new THREE.Mesh(GEO.wheelAccent, accentMat);
      coverAccent.name = 'Wheel_' + wd.name + '_coverAccent';
      coverAccent.scale.x = wd.front ? 1 : 1.34;
      pivot.add(spinner, disc, caliper, duct, coverAccent);
      group.add(pivot);
      wheels.push({ pivot, spinner, disc, base: wd.r, front: wd.front });
    }

    // FX
    const smoke = new ParticleFX(110, { color: 0xc9c9cd, grow: 3.2 });
    const sparks = new ParticleFX(70, { color: 0xffb347, additive: true, gravity: -14, grow: 0.4 });
    const skids = new SkidRibbon(420);

    const cockpitAnchor = new THREE.Object3D();
    cockpitAnchor.name = 'Cockpit_eyeAnchor';
    cockpitAnchor.position.set(0, 0.74, 0.38);
    bodyGroup.add(cockpitAnchor);

    const tmpW = new THREE.Vector3();
    const tmpF = new THREE.Vector3();
    let smokeAcc = 0, sparkAcc = 0, screenAcc = 0, drsPos = 0, helmetYaw = 0, helmetRoll = 0;

    const visual = {
      group, cockpitAnchor, team, isPlayer,
      setCockpitMode(on) { helmetPivot.visible = !on; },
      getSkidMesh() { return skids.mesh; },
      getSmokePoints() { return smoke.points; },
      getSparkPoints() { return sparks.points; },
      reset() {
        smoke.reset(); sparks.reset(); skids.reset();
        drsPos = 0; helmetYaw = 0; helmetRoll = 0;
        group.position.set(0, 0, 0); group.rotation.set(0, 0, 0);
        bodyGroup.rotation.set(0, 0, 0);
        helmetPivot.rotation.set(0, 0, 0);
        steeringAssembly.rotation.set(-0.32, 0, 0);
        drsPivot.rotation.x = 0.025;
      },
      update(dt, physics) {
        group.position.copy(physics.pos);
        group.rotation.set(0, physics.yaw, 0);

        // body pitch/roll from weight transfer
        bodyGroup.rotation.x = U.clamp(-physics.longG * 0.0075, -0.05, 0.05);
        bodyGroup.rotation.z = U.clamp(physics.latG * 0.011, -0.06, 0.06);

        // wheels
        for (let i = 0; i < 4; i++) {
          const w = wheels[i];
          const spin = (physics.wheelSpin ? physics.wheelSpin[i] : 0) * dt;
          w.spinner.rotation.x += spin;
          // The friction disc rotates with the hub; caliper and duct do not.
          w.disc.rotation.x += spin;
          if (i < 2) w.pivot.rotation.y = physics.steerAngle || 0;
          const sus = physics.suspension ? physics.suspension[i] : 0.5;
          w.pivot.position.y = w.base + (0.5 - sus) * 0.055;
        }

        // DRS: 0.025 rad closed (1.4°), 0.70 rad open (40.1°). The hinge is
        // stationary; only the flap moves, so the slot grows without detachment.
        drsPos = U.damp(drsPos, physics.drsOpen ? 1 : 0, 10, dt);
        drsPivot.rotation.x = 0.025 + drsPos * 0.675;

        // Helmet and visor are children of one centred pivot. Steering wheel
        // turns about its own tilted face normal, keeping the live screen seated.
        const steer = physics.steerAngle || 0;
        helmetYaw = U.dampAngle(helmetYaw, steer * 1.6 + (physics.yawRate || 0) * 0.12, 8, dt);
        helmetRoll = U.damp(helmetRoll, U.clamp(-(physics.latG || 0) * 0.05, -0.3, 0.3), 6, dt);
        helmetPivot.rotation.set(0, helmetYaw, helmetRoll);
        steeringAssembly.rotation.z = -steer * 1.35;

        // Brake glow. The handbrake acts on the rear axle in 30_physics.js, so
        // heat the rear discs even when the foot brake is released.
        const controls = physics.controls || {};
        const brake = controls.brake || 0;
        const handbrake = controls.handbrake ? 1 : 0;
        const heat = U.clamp((physics.speed || 0) / 55, 0, 1);
        frontDiscMat.emissiveIntensity = brake * heat * 1.1;
        rearDiscMat.emissiveIntensity = Math.max(brake, handbrake * 0.85) * heat * 1.35;

        // live wheel screen (player only, 10 Hz)
        if (screenTex) {
          screenAcc += dt;
          if (screenAcc > 0.1) {
            screenAcc = 0;
            const c = screenTex.image.getContext('2d');
            c.fillStyle = '#080a10'; c.fillRect(0, 0, 128, 64);
            c.fillStyle = '#00d2be'; c.font = '900 44px Consolas, monospace';
            c.textAlign = 'center'; c.fillText(physics.gearName || 'N', 32, 46);
            c.fillStyle = '#e8e8ec'; c.font = '900 26px Consolas, monospace';
            c.textAlign = 'right'; c.fillText(String(Math.round(physics.speedKmh || 0)), 118, 40);
            c.font = '700 12px Consolas, monospace'; c.fillStyle = '#7d8aa0';
            c.fillText('KM/H', 118, 56);
            screenTex.needsUpdate = true;
          }
        }

        // ---- FX ----
        const v = physics.speed || 0;
        const slipping = Math.max((physics.slipRear || 0), (physics.lockup || 0) * 0.9);
        const onAsphalt = physics.surface === 'asphalt' || physics.surface === 'curb';

        // tire smoke — only genuine lockup/big slides (not every hard exit)
        if (onAsphalt && v > 5 && slipping > 0.5) {
          smokeAcc += dt * (6 + slipping * 34);
          while (smokeAcc > 1) {
            smokeAcc -= 1;
            for (const wi of [2, 3]) {
              wheels[wi].pivot.getWorldPosition(tmpW);
              smoke.spawn(
                tmpW.x + (Math.random() - 0.5) * 0.3, tmpW.y - 0.15, tmpW.z + (Math.random() - 0.5) * 0.3,
                (Math.random() - 0.5) * 1.6, 1.2 + Math.random() * 1.6,
                (Math.random() - 0.5) * 1.6,
                0.45 + Math.random() * 0.4, 0.7 + Math.random() * 0.5);
            }
          }
        }

        // underfloor sparks
        const onCurb = physics.surface === 'curb';
        if (v > 52 || (onCurb && v > 30)) {
          sparkAcc += dt * (v > 52 ? 7 : 2) + (onCurb ? dt * 26 : 0);
          while (sparkAcc > 1) {
            sparkAcc -= 1;
            tmpF.set(Math.sin(physics.yaw), 0, Math.cos(physics.yaw));
            group.getWorldPosition(tmpW);
            const side = Math.random() < 0.5 ? -1 : 1;
            sparks.spawn(
              tmpW.x + tmpF.x * (-1.6) + side * 0.5, 0.06, tmpW.z + tmpF.z * (-1.6) + side * 0.3,
              -tmpF.x * (v * 0.5) + (Math.random() - 0.5) * 3, 1.5 + Math.random() * 3.5,
              -tmpF.z * (v * 0.5) + (Math.random() - 0.5) * 3,
              0.06 + Math.random() * 0.05, 0.22 + Math.random() * 0.15);
          }
        }

        // skid marks — y follows the wheel (track elevation), never sea level
        if (onAsphalt && v > 4 && (physics.slipRear || 0) > 0.18) {
          tmpF.set(Math.sin(physics.yaw), 0, Math.cos(physics.yaw));
          for (const [li, wi] of [[0, 2], [1, 3]]) {
            wheels[wi].pivot.getWorldPosition(tmpW);
            skids.add(li, tmpW.x, tmpW.y - wheels[wi].base + 0.03, tmpW.z, tmpF.x, tmpF.z);
          }
        } else {
          skids.break_(0); skids.break_(1);
        }

        smoke.update(dt);
        sparks.update(dt);
      },
      dispose() {
        // Dispose per-car resources once. Module-cached GEO and CARBON_TEX are
        // shared by every car and intentionally remain alive; livery canvases
        // and the player's live screen are per-car and must be released.
        const sharedGeo = new Set(Object.values(GEO));
        const geometries = new Set();
        const materials = new Set();
        group.traverse(o => {
          if (o.geometry && !sharedGeo.has(o.geometry)) geometries.add(o.geometry);
          if (o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const mat of mats) materials.add(mat);
          }
        });
        geometries.forEach(g => g.dispose());
        materials.forEach(m => m.dispose());
        if (liveryMat.map) liveryMat.map.dispose();
        if (decalMat.map) decalMat.map.dispose();
        if (screenTex) screenTex.dispose();
        group.clear();
      },
    };
    return visual;
  };
})();
