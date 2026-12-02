'use strict';
/* ============================================================
   11_landscape.js — distant Mediterranean landscape (integrator)
   Call after buildEnvironment, once its terrainHeight is exposed:
     env.distantLandscape = F1.addDistantLandscape(
       scene, track, env.terrainHeight, F1.mulberry32(20261201));
   Three opaque, fog-lit ridge rings; no shadows or transparency.
   ============================================================ */
(function () {
  const TAU = Math.PI * 2;
  const SUN_AZIMUTH = Math.atan2(-0.62, 0.30); // matches 10_track.js sun
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  // Periodic value noise keeps every ring watertight at its seam.
  function noise1D(rng, cells) {
    const values = new Float32Array(cells);
    for (let i = 0; i < cells; i++) values[i] = rng();
    return function (t) {
      const x = (((t % 1) + 1) % 1) * cells;
      const i = Math.floor(x), f = x - i;
      const s = f * f * (3 - 2 * f);
      return lerp(values[i % cells], values[(i + 1) % cells], s) * 2 - 1;
    };
  }

  function ringGeometry(rows, segments, baseColor, warmth, variation) {
    const positions = [], uvs = [], colors = [], indices = [];
    const color = new THREE.Color(baseColor);
    const warmColor = new THREE.Color(warmth);
    const scratch = new THREE.Color();
    const stride = segments + 1; // duplicated seam for continuous UVs

    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (let i = 0; i <= segments; i++) {
        const u = i / segments;
        const a = (i % segments) / segments * TAU + (row.phase || 0);
        const sample = i % segments;
        const radius = row.radius[sample];
        positions.push(Math.sin(a) * radius, row.height[sample], Math.cos(a) * radius);
        uvs.push(u, r / (rows.length - 1));

        // Static sun-facing tint supplements the scene's warm key light.
        const sun = Math.pow(Math.max(0, Math.cos(a - SUN_AZIMUTH)), 2);
        const shade = 0.94 + 0.06 * variation(u);
        scratch.copy(color).lerp(warmColor, sun * 0.20).multiplyScalar(shade);
        colors.push(scratch.r, scratch.g, scratch.b);
      }
    }

    // Outward radial rows, counter-clockwise from above: upward winding.
    for (let r = 0; r < rows.length - 1; r++) {
      for (let i = 0; i < segments; i++) {
        const a = r * stride + i, b = a + 1;
        const c = a + stride + 1, d = a + stride;
        indices.push(a, c, b, a, d, c);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(positions.length), 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }

  window.F1.addDistantLandscape = function (scene, track, terrainHeight, rng) {
    const random = typeof rng === 'function' ? rng : F1.mulberry32(20261201);
    const group = new THREE.Group();
    group.name = 'F1_DistantLandscape';
    const layers = [];
    let triangleCount = 0;

    const ground = (x, z) => {
      const y = typeof terrainHeight === 'function' ? terrainHeight(x, z) : 0;
      return Number.isFinite(y) ? y : 0;
    };
    const groundAt = (radius, angle) => ground(Math.sin(angle) * radius, Math.cos(angle) * radius);

    function addLayer(name, segments, radii, heights, material) {
      const rows = radii.map((radius, r) => ({
        radius: new Float32Array(segments),
        height: new Float32Array(segments),
        // Slightly staggered rows break up mechanical vertical facets.
        phase: r === 0 ? 0 : (r % 2 ? 0.22 : -0.16) * TAU / segments,
      }));
      for (let i = 0; i < segments; i++) {
        const a = i / segments * TAU;
        for (let r = 0; r < rows.length; r++) {
          const radius = radii[r] + (r === 0 || r === rows.length - 1 ? 0 : (heights.variation(i / segments) * (r === 2 ? 58 : 26)));
          const angle = a + rows[r].phase;
          rows[r].radius[i] = radius;
          rows[r].height[i] = groundAt(radius, angle) + heights.profile(i / segments, r, radii.length);
        }
      }
      const geometry = ringGeometry(rows, segments, material.color, material.warmth, heights.variation);
      const mesh = new THREE.Mesh(geometry, material.surface);
      mesh.name = name;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      group.add(mesh);
      layers.push(mesh);
      triangleCount += geometry.index.count / 3;
    }

    // Soft olive foothills: broad, low silhouettes nearest the circuit.
    const hillBroad = noise1D(random, 7), hillMid = noise1D(random, 13), hillFine = noise1D(random, 29);
    const hillVariation = t => 0.55 * hillBroad(t) + 0.30 * hillMid(t) + 0.15 * hillFine(t);
    addLayer('Golden foothills', 192, [1180, 1450, 1740, 2080], {
      variation: hillVariation,
      profile(t, r) {
        const h = 48 + 38 * (hillBroad(t) + 1) + 22 * (hillMid(t) + 1) + 7 * (hillFine(t) + 1);
        return [0.5, h * 0.68, h, -2][r];
      },
    }, {
      color: 0x7d8358, warmth: 0xb7a071,
      surface: new THREE.MeshStandardMaterial({
        color: 0xd8d0c5, vertexColors: true, roughness: 1, metalness: 0,
        flatShading: false, fog: true, transparent: false, opacity: 1,
      }),
    });

    // Warm limestone ridge: asymmetric slopes and irregular, sunlit crests.
    const ridgeBroad = noise1D(random, 6), ridgeMid = noise1D(random, 14), ridgePeak = noise1D(random, 27);
    const ridgeVariation = t => 0.52 * ridgeBroad(t) + 0.31 * ridgeMid(t) + 0.17 * ridgePeak(t);
    addLayer('Sunlit limestone ridge', 192, [1720, 2050, 2370, 2660], {
      variation: ridgeVariation,
      profile(t, r) {
        const mass = Math.pow(0.5 + 0.5 * ridgeBroad(t), 1.35);
        const teeth = Math.pow(0.5 + 0.5 * ridgeMid(t), 2.1);
        const h = 135 + 245 * mass + 75 * teeth + 18 * ridgePeak(t);
        return [0.5, h * 0.38, h, -3][r];
      },
    }, {
      color: 0x94836c, warmth: 0xc2a17d,
      surface: new THREE.MeshStandardMaterial({
        color: 0xd8d0c5, vertexColors: true, roughness: 1, metalness: 0,
        flatShading: true, fog: true, transparent: false, opacity: 1,
      }),
    });

    // Cool distant range: taller but heavily softened by the existing fog.
    const farBroad = noise1D(random, 5), farMid = noise1D(random, 12), farPeak = noise1D(random, 31);
    const farVariation = t => 0.50 * farBroad(t) + 0.32 * farMid(t) + 0.18 * farPeak(t);
    addLayer('Blue coastal range', 176, [2440, 2730, 2980, 3200], {
      variation: farVariation,
      profile(t, r) {
        const mass = Math.pow(0.5 + 0.5 * farBroad(t), 1.5);
        const teeth = Math.pow(0.5 + 0.5 * farMid(t), 2.4);
        const h = 205 + 265 * mass + 85 * teeth + 15 * farPeak(t);
        return [0.5, h * 0.34, h, -4][r];
      },
    }, {
      color: 0x788796, warmth: 0xae9f96,
      surface: new THREE.MeshStandardMaterial({
        color: 0xd8d0c5, vertexColors: true, roughness: 1, metalness: 0,
        flatShading: true, fog: true, transparent: false, opacity: 1,
      }),
    });

    scene.add(group);
    group.userData.triangleCount = triangleCount;
    group.userData.drawCalls = layers.length;
    group.userData.trackLength = track && Number.isFinite(track.length) ? track.length : null;
    return { group, layers, triangleCount, drawCalls: layers.length };
  };
})();
