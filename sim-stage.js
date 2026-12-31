/* SpinTouch simulator stage: the touchdown physics rendered as a real-time cinematic 3D scene.
   Procedural aircraft, fractal terrain, procedural foliage, Preetham sky (atmospheric scattering),
   ray-marched volumetric clouds, image-based lighting, PBR materials, soft shadows,
   planar reflections on a wet runway, emissive lights with bloom, volumetric landing-light beams,
   GPU tyre-smoke particles, god rays, anamorphic streaks, motion blur, grain and vignette. */
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { fitModels } from './models.js?v=3';
import { goPhotoreal, PR } from './photoreal.js?v=2';
import { mergeVertices, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const canvas = document.getElementById('stage3d');
if (!canvas) throw new Error('no stage');

/* ---------- quality tier ---------- */
const params = new URLSearchParams(location.search);
const lowGPU = (() => { if (params.has('low')) return true; if (params.has('high')) return false;
  const gl = document.createElement('canvas').getContext('webgl2'); if (!gl) return true;
  const dbg = gl.getExtension('WEBGL_debug_renderer_info'); const r = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '';
  return /swiftshader|llvmpipe|software|intel\(r\) (hd|uhd) graphics [2-6]/i.test(r) || (navigator.hardwareConcurrency || 4) <= 2; })();
const midGPU = !lowGPU && !params.has('high') && (() => { const gl = document.createElement('canvas').getContext('webgl2'); const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info'); const r = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '';
  return /intel|iris|radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|adreno|mali|apple m1(?! (pro|max|ultra))/i.test(r); })();   // integrated laptop graphics: same look, fewer pixels and cloud steps
const Q = lowGPU ? { dpr: .7, cloudSteps: 20, cloudScale: .3, shadow: 1024, bloom: .5, refl: 256 } : midGPU ? { dpr: Math.min(devicePixelRatio, 1, 1280 / Math.max(1, innerWidth)), cloudSteps: 22, cloudScale: .28, shadow: 1024, bloom: .8, refl: 256 } : { dpr: Math.min(devicePixelRatio, 1.5, 1600 / Math.max(1, innerWidth)), cloudSteps: 30, cloudScale: .33, shadow: 2048, bloom: 1, refl: 384 };   // clouds and fog at half resolution: nobody notices

const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Q.dpr);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = .62;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true;   // shadow caching: shadows are only redrawn when something that casts one has moved
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 1, 60000);

const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2, seg = (t, a, b) => ease(clamp((t - a) / (b - a)));
function rnd(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let x = Math.imul(seed ^ seed >>> 15, 1 | seed); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; }; }
function ctex(w, h, draw, rep, srgb = true) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); } return t; }

/* ---------- sky: physically based atmospheric scattering + image-based lighting ---------- */
const sky = new Sky(); sky.scale.setScalar(450000); scene.add(sky);
const su = sky.material.uniforms; su.turbidity.value = 5.5; su.rayleigh.value = 2.4; su.mieCoefficient.value = .006; su.mieDirectionalG.value = .86;
const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(86.2), THREE.MathUtils.degToRad(118));
su.sunPosition.value.copy(sunDir);
const pmrem = new THREE.PMREMGenerator(renderer);
{ const s2 = new THREE.Scene(); const sk = new Sky(); sk.scale.setScalar(450000); Object.assign(sk.material.uniforms, THREE.UniformsUtils.clone(su)); sk.material.uniforms.sunPosition.value.copy(sunDir); s2.add(sk);
  scene.environment = pmrem.fromScene(s2).texture; }
scene.fog = new THREE.FogExp2(0xd7a27a, .000055);

const sun = new THREE.DirectionalLight(0xffc28a, 4.2); sun.castShadow = true; sun.shadow.mapSize.set(Q.shadow, Q.shadow);
sun.shadow.bias = -.0003; sun.shadow.normalBias = .05; sun.shadow.radius = 4;
Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 2000 });
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0x8fb6c4, 0x3a3428, .5); scene.add(hemi);

/* ---------- GLSL noise shared by clouds and terrain ---------- */
const NOISE = `
float hash13(vec3 p){ p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3. - 2. * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z); }
float fbm(vec3 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++){ s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= .5; } return s; }`;


/* cloud noise baked once into a small tiling 3D texture: one texture read replaces dozens of hash calls per sample */
const noise3D = (() => { const N = 64, P = 4, data = new Uint8Array(N * N * N);
  const lat = []; for (let o = 0; o < 4; o++) { const L = P << o, R = rnd(91 + o), a = new Float32Array(L * L * L); for (let i = 0; i < a.length; i++) a[i] = R(); lat.push([L, a]); }
  const sm = f => f * f * (3 - 2 * f);
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { let s = 0, amp = .5;
    for (const [L, a] of lat) { const fx = x / N * L, fy = y / N * L, fz = z / N * L, ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
      const u = sm(fx - ix), v = sm(fy - iy), w = sm(fz - iz), g = (i, j, k) => a[((i % L) * L + (j % L)) * L + (k % L)];
      const c00 = g(ix, iy, iz) * (1 - u) + g(ix + 1, iy, iz) * u, c10 = g(ix, iy + 1, iz) * (1 - u) + g(ix + 1, iy + 1, iz) * u;
      const c01 = g(ix, iy, iz + 1) * (1 - u) + g(ix + 1, iy, iz + 1) * u, c11 = g(ix, iy + 1, iz + 1) * (1 - u) + g(ix + 1, iy + 1, iz + 1) * u;
      s += amp * ((c00 * (1 - v) + c10 * v) * (1 - w) + (c01 * (1 - v) + c11 * v) * w); amp *= .5; }
    data[(z * N + y) * N + x] = Math.min(255, Math.round((s + .03) * 255)); }
  const t = new THREE.Data3DTexture(data, N, N, N); t.format = THREE.RedFormat; t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping; t.unpackAlignment = 1; t.needsUpdate = true; return t; })();

/* ---------- fractal terrain (procedural modelling + procedural texture) ---------- */
function hashf(x, z) { const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453; return s - Math.floor(s); }
function vn(x, z) { const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi, u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  return lerp(lerp(hashf(xi, zi), hashf(xi + 1, zi), u), lerp(hashf(xi, zi + 1), hashf(xi + 1, zi + 1), u), v); }
function ridged(x, z) { let a = .5, s = 0, f = 1; for (let i = 0; i < 6; i++) { const n = 1 - Math.abs(vn(x * f, z * f) * 2 - 1); s += a * n * n; f *= 2.05; a *= .5; } return s; }
function terrainH(x, z) { const d = Math.max(0, Math.hypot(Math.max(0, Math.abs(x - 1200) - 1900), Math.max(0, Math.abs(z) - 260)) - 0);
  const flat = clamp(d / 1600); const hills = ridged(x * .00055, z * .00055) * 900 * Math.pow(flat, 1.6) + vn(x * .004, z * .004) * 6 * (.3 + flat);
  return hills - 1.5; }
const TERR = 30000, SEG = lowGPU ? 160 : 200;
const tg = new THREE.PlaneGeometry(TERR, TERR, SEG, SEG); tg.rotateX(-Math.PI / 2);
{ const p = tg.attributes.position, col = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) { const x = p.getX(i) + 1200, z = p.getZ(i); const h = terrainH(x, z); p.setXYZ(i, x, h, z);
    const rock = clamp((h - 280) / 400), snow = clamp((h - 700) / 150), dry = vn(x * .002, z * .002);
    c.setRGB(lerp(.20, .33, dry), lerp(.27, .30, dry), lerp(.12, .16, dry)); c.lerp(new THREE.Color(.36, .33, .30), rock); c.lerp(new THREE.Color(.92, .92, .95), snow);
    col.set([c.r, c.g, c.b], i * 3); }
  tg.setAttribute('color', new THREE.BufferAttribute(col, 3)); tg.computeVertexNormals(); }
const grain = ctex(512, 512, (g, w, h) => { g.fillStyle = '#808080'; g.fillRect(0, 0, w, h); const R = rnd(4); for (let i = 0; i < 26000; i++) { const v = 90 + R() * 80 | 0; g.fillStyle = `rgba(${v},${v},${v},.5)`; g.fillRect(R() * w, R() * h, 1 + R() * 3, 1 + R() * 3); } }, [900, 900], false);
const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .95 });
const rockTex = ctex(512, 512, (g, w, h) => { g.fillStyle = '#808080'; g.fillRect(0, 0, w, h); const R = rnd(13);
  for (let i = 0; i < 900; i++) { const y = R() * h, v = 70 + R() * 110 | 0; g.strokeStyle = `rgba(${v},${v},${v},.5)`; g.lineWidth = 1 + R() * 5; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(w * .3, y + (R() - .5) * 40, w * .6, y + (R() - .5) * 40, w, y + (R() - .5) * 20); g.stroke(); } }, [1, 1], false);
rockTex.wrapS = rockTex.wrapT = THREE.RepeatWrapping; grain.repeat.set(1, 1);
terrainMat.onBeforeCompile = sh => {   // triplanar mapping: project the detail textures along x, y and z and blend by the surface normal
  sh.uniforms.tRock = { value: rockTex }; sh.uniforms.tGrass = { value: grain };
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP; varying vec3 vWN;')
    .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.)).xyz; vWN = normalize(mat3(modelMatrix) * objectNormal);');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tRock, tGrass; varying vec3 vWP; varying vec3 vWN;\nvec3 tri(sampler2D t, vec3 p, vec3 n, float s){ vec3 b = pow(abs(n), vec3(4.)); b /= b.x + b.y + b.z; return texture2D(t, p.yz * s).rgb * b.x + texture2D(t, p.xz * s).rgb * b.y + texture2D(t, p.xy * s).rgb * b.z; }')
    .replace('#include <color_fragment>', '#include <color_fragment>\nfloat slope = 1. - clamp(vWN.y, 0., 1.); vec3 g = tri(tGrass, vWP, vWN, .045), rk = tri(tRock, vWP, vWN, .012);\nvec3 det = mix(g, rk, smoothstep(.18, .45, slope)) * 2.;\ndiffuseColor.rgb *= det; diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.05, .95, .85), smoothstep(.25, .6, slope));');
};
const terrain = new THREE.Mesh(tg, terrainMat);
terrain.receiveShadow = true; scene.add(terrain);

/* ---------- procedural foliage: L-system trees, Poisson-disk placement, GPU instancing ---------- */
const treeTiles = [];
if (false) { const R = rnd(8);   // the forest is switched off: it cost more than everything else in the scene put together
  // 1. L-system: F = grow, [ ] = branch, + - & ^ = turn and pitch. Three species grown from different rules.
  const SPECIES = [
    { axiom: 'FFFA', rules: { A: 'F[&+FA][&-FA][^FA]', F: 'F' }, it: 4, ang: .48, len: 1.5, shrink: .78, r0: .26, leaf: 1.5, hue: .27 },   // broadleaf
    { axiom: 'FFFFA', rules: { A: 'F[&&+A][&&-A]FA', F: 'F' }, it: 5, ang: .62, len: 1.05, shrink: .82, r0: .2, leaf: .95, hue: .31 }, // conifer-like
    { axiom: 'FFA', rules: { A: 'F[+&FA][-&FA]', F: 'F' }, it: 4, ang: .55, len: 1.3, shrink: .74, r0: .22, leaf: 1.7, hue: .22 },    // rounded
  ];
  function grow(sp, seed) {
    const RR = rnd(seed); let s = sp.axiom;
    for (let i = 0; i < sp.it; i++) s = [...s].map(c => sp.rules[c] || c).join('');
    const wood = [], leaves = []; const stack = [];
    let pos = new THREE.Vector3(), dir = new THREE.Vector3(0, 1, 0), len = sp.len, rad = sp.r0, depth = 0;
    const turn = (axis, a) => dir.applyAxisAngle(axis, a + (RR() - .5) * .35).normalize();
    for (const c of s) {
      if (c === 'F') { const end = pos.clone().addScaledVector(dir, len); wood.push([pos.clone(), end.clone(), rad, rad * sp.shrink]); pos = end; }
      else if (c === '[') { stack.push([pos.clone(), dir.clone(), len, rad, depth]); len *= sp.shrink; rad *= sp.shrink * .85; depth++; }
      else if (c === ']') { if (depth >= 2) leaves.push(pos.clone()); [pos, dir, len, rad, depth] = stack.pop(); }
      else if (c === '+') turn(new THREE.Vector3(0, 1, 0), 2.2);
      else if (c === '-') turn(new THREE.Vector3(0, 1, 0), -2.2);
      else if (c === '&') { const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(1, 0, .3)).normalize(); turn(side, sp.ang); }
      else if (c === '^') { const side = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1)).normalize(); turn(side, -sp.ang * .6); }
    }
    leaves.push(pos.clone());
    // build one merged geometry for the wood and one for the leaf clusters
    const wg = [], lg = [], up = new THREE.Vector3(0, 1, 0);
    for (const [a, b, r0, r1] of wood) { const d = b.clone().sub(a), L = d.length(); const g = new THREE.CylinderGeometry(Math.max(.02, r1), Math.max(.03, r0), L, 5, 1, true);
      g.translate(0, L / 2, 0); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.normalize())); g.translate(a.x, a.y, a.z); wg.push(g); }
    for (const p of leaves) { const g = new THREE.IcosahedronGeometry(sp.leaf * (.7 + RR() * .6), 0); const pp = g.attributes.position;
      for (let i = 0; i < pp.count; i++) pp.setXYZ(i, pp.getX(i) * (1 + (RR() - .5) * .4), pp.getY(i) * .75, pp.getZ(i) * (1 + (RR() - .5) * .4));
      g.translate(p.x, p.y, p.z); lg.push(g); }
    const merge = gs => { let out = mergeGeometries(gs.map(g => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; })); out.deleteAttribute('normal'); out = mergeVertices(out, 1e-3); out.computeVertexNormals(); return out; };   // vertex indexing: every shared corner stored once
    return { wood: merge(wg), leaves: merge(lg) };
  }
  // 2. Poisson-disk sampling (Bridson): natural spacing, no clumps, no gaps, then thinned by a noise "forest" mask
  function poisson(w, h, minD, tries, RR) {
    const cell = minD / Math.SQRT2, gw = Math.ceil(w / cell), gh = Math.ceil(h / cell), grid = new Int32Array(gw * gh).fill(-1), pts = [], act = [];
    const add = (x, y) => { pts.push([x, y]); act.push(pts.length - 1); grid[(y / cell | 0) * gw + (x / cell | 0)] = pts.length - 1; };
    add(w * RR(), h * RR());
    while (act.length) { const ai = act.length * RR() | 0, [px, py] = pts[act[ai]]; let found = false;
      for (let k = 0; k < tries; k++) { const a = RR() * 6.283, d = minD * (1 + RR()), x = px + Math.cos(a) * d, y = py + Math.sin(a) * d;
        if (x < 0 || y < 0 || x >= w || y >= h) continue; const gx = x / cell | 0, gy = y / cell | 0; let ok = true;
        for (let j = Math.max(0, gy - 2); j <= Math.min(gh - 1, gy + 2) && ok; j++) for (let i = Math.max(0, gx - 2); i <= Math.min(gw - 1, gx + 2); i++) { const q = grid[j * gw + i]; if (q >= 0 && (pts[q][0] - x) ** 2 + (pts[q][1] - y) ** 2 < minD * minD) { ok = false; break; } }
        if (ok) { add(x, y); found = true; break; } }
      if (!found) act.splice(ai, 1); }
    return pts;
  }
  const pts = poisson(3000, 2200, lowGPU ? 26 : 17, 12, R);
  const placed = SPECIES.map(() => []);
  for (const [px, pz] of pts) { const x = -400 + px, z = pz - 1100; if (Math.abs(z) < 140 && x > -900 && x < 3300) continue;
    if (vn(x * .006, z * .006) < .45) continue; const h = terrainH(x, z); if (h > 420) continue;
    placed[Math.min(2, vn(x * .002 + 7, z * .002) * 3 | 0)].push([x, h, z]); }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color(), Y = new THREE.Vector3(0, 1, 0);
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x3a2b20, roughness: 1 }), leafMat = new THREE.MeshStandardMaterial({ roughness: .85, flatShading: true });
  SPECIES.forEach((sp, si) => { const list = placed[si]; if (!list.length) return; const g = grow(sp, 11 + si * 7);
    // level of detail: far away the whole tree is one low-poly blob with the same outline
    g.leaves.computeBoundingBox(); const cy = (g.leaves.boundingBox.min.y + g.leaves.boundingBox.max.y) / 2;
    // the tree seen from more than a few hundred metres: a rounded crown and a plain trunk, about 100 triangles instead of 5,000
    const crown = new THREE.IcosahedronGeometry(1, 1); crown.scale(sp.leaf * 2.6, sp.leaf * 3.2, sp.leaf * 2.6); crown.translate(0, cy, 0); crown.deleteAttribute('uv');
    const stem = new THREE.CylinderGeometry(sp.r0 * .8, sp.r0 * 1.2, cy, 5, 1, true); stem.translate(0, cy / 2, 0); stem.deleteAttribute('uv');
    const farG = mergeGeometries([crown, stem.toNonIndexed()], true);
    const items = list.map(([x, h, z]) => { const s = .8 + R() * .7; pos.set(x, h - .3, z); q.setFromAxisAngle(Y, R() * 6.283); sc.set(s, s * (.85 + R() * .35), s); m.compose(pos, q, sc);
      col.setHSL(sp.hue + (R() - .5) * .05, .25 + R() * .15, .08 + R() * .06); return { x, z, m: m.clone(), c: col.clone() }; });
  const tiles = new Map(); items.forEach(it => { const k = Math.floor(it.x / 1000) + ',' + Math.floor(it.z / 1000); if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(it); });
  tiles.forEach(list => { const mk = (g, mat, colour) => { const im = new THREE.InstancedMesh(g, mat, list.length); list.forEach((it, i) => { im.setMatrixAt(i, it.m); if (colour) im.setColorAt(i, it.c); }); im.computeBoundingSphere(); return im; };
    const near = mk(g.leaves, leafMat, true), far = mk(farG, [leafMat, woodMat], true), tr = mk(g.wood, woodMat, false);
    scene.add(near, far, tr); treeTiles.push({ c: near.boundingSphere.center.clone(), near, far, tr, all: [near, far, tr] }); });
  });
}


/* level of detail + frustum culling for the forest: each 1 km tile is its own instanced batch, so the camera skips tiles
   it can't see, far tiles swap to a simpler tree, and trunks are dropped where they are too small to notice */
function treeLOD(far) { const cp = camera.position; for (const t of treeTiles) { const d = t.c.distanceTo(cp);
  t.near.visible = d < 350; t.far.visible = d >= 350 && d < far; t.tr.visible = d < 350; } }
/* ---------- runway: procedural asphalt + wet planar reflection ---------- */
const RW = 45, RL = 3200, RX = 1200;
const asphalt = ctex(1024, 1024, (g, w, h) => { g.fillStyle = '#2b2e30'; g.fillRect(0, 0, w, h); const R = rnd(7); for (let i = 0; i < 70000; i++) { const v = R() > .5 ? 255 : 0; g.fillStyle = `rgba(${v},${v},${v},${.03 + R() * .05})`; g.fillRect(R() * w, R() * h, 1 + R() * 2, 1 + R() * 2); } }, [100, 2]);
const aggH = ctex(512, 512, (g, w, h) => { g.fillStyle = '#9a9a9a'; g.fillRect(0, 0, w, h); const R = rnd(17);
  for (let i = 0; i < 2600; i++) { const r = 2 + R() * 7, v = 120 + R() * 135 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.beginPath(); g.ellipse(R() * w, R() * h, r, r * (.6 + R() * .4), R() * 3, 0, 7); g.fill(); }
  g.fillStyle = 'rgba(0,0,0,.55)'; for (let y = 0; y < h; y += 16) g.fillRect(0, y, w, 4);   // transverse grooves cut into the runway for drainage
}, [1, 1], false);
aggH.wrapS = aggH.wrapT = THREE.RepeatWrapping;
const runwayMat = new THREE.MeshStandardMaterial({ map: asphalt, roughness: .55, metalness: 0 });
runwayMat.onBeforeCompile = sh => {   // parallax occlusion mapping: march the view ray through the height field so stones and grooves have real depth
  sh.uniforms.tH = { value: aggH };
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWP;').replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.)).xyz;');
  sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
uniform sampler2D tH; varying vec3 vWP;
vec2 pom(vec2 uv, vec3 V){ const float N = 16.; float dl = 1. / N; vec2 dUV = V.xz / max(V.y, .08) * .012 / N; float layer = 0.; vec2 c = uv; float h = 1. - texture2D(tH, c).r;
  for (float i = 0.; i < 16.; i++) { if (layer >= h) break; c -= dUV; h = 1. - texture2D(tH, c).r; layer += dl; }
  vec2 prev = c + dUV; float a = h - layer, b = (1. - texture2D(tH, prev).r) - layer + dl; return mix(c, prev, a / (a - b + 1e-5)); }`)
    .replace('#include <map_fragment>', `#include <map_fragment>
vec3 Vw = normalize(cameraPosition - vWP); vec2 puv = pom(vWP.xz * .5, Vw); float ag = texture2D(tH, puv).r;
diffuseColor.rgb *= mix(.55, 1.25, ag);`);
};
const runway = new THREE.Mesh(new THREE.PlaneGeometry(RL, RW), runwayMat);
runway.rotation.x = -Math.PI / 2; runway.position.set(RX, .05, 0); runway.receiveShadow = true; scene.add(runway);
const paint = new THREE.MeshStandardMaterial({ color: 0xe8e8e2, roughness: .6 });
function mark(x, z, lx, lz) { const m = new THREE.Mesh(new THREE.PlaneGeometry(lx, lz), paint); m.rotation.x = -Math.PI / 2; m.position.set(x, .09, z); m.receiveShadow = true; scene.add(m); }
for (let x = -320; x < 2700; x += 60) mark(x, 0, 30, .9);
for (let i = 0; i < 8; i++) mark(-370, -15.75 + i * 4.5, 45, 1.8);
for (const x of [0]) for (const s of [-1, 1]) mark(x, s * 9, 45, 10);
for (const x of [150, 300, 450]) for (const s of [-1, 1]) mark(x, s * 7, 22, 1.8);
// wet patches: a planar mirror blended into the asphalt by a procedural wetness mask
const wetShader = {
  uniforms: { color: { value: new THREE.Color(0x888888) }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTime: { value: 0 } },
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW; void main(){ vUv = textureMatrix * vec4(position,1.); vW = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; varying vec4 vUv; varying vec3 vW; ${NOISE}
    void main(){ float wet = smoothstep(.48, .68, fbm(vec3(vW.x*.03, vW.z*.12, 0.)));
      vec3 refl = texture2DProj(tDiffuse, vUv + vec4(vnoise(vW*.8)*.006,0.,0.,0.)).rgb;
      gl_FragColor = vec4(refl * .9, wet * .78);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }` };
const wet = new Reflector(new THREE.PlaneGeometry(RL, RW), { shader: wetShader, textureWidth: Q.refl, textureHeight: Q.refl, clipBias: .003, multisample: 0 });
wet.material.transparent = true; wet.rotation.x = -Math.PI / 2; wet.position.set(RX, .07, 0); scene.add(wet);
// edge lights, threshold lights, approach-light "rabbit" (emissive, picked up by bloom)
const lampG = new THREE.SphereGeometry(.28, 8, 6);
const edgeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, .86, .6).multiplyScalar(6), toneMapped: false });
const grnMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(.2, 1, .35).multiplyScalar(6), toneMapped: false });
const edgeLights = new THREE.InstancedMesh(lampG, edgeMat, 220); { let k = 0; const m = new THREE.Matrix4();
  for (let x = -370; x < 2830; x += 60) for (const s of [-1, 1]) { m.makeTranslation(x, .4, s * (RW / 2 + 1.2)); edgeLights.setMatrixAt(k++, m); } edgeLights.count = k; } scene.add(edgeLights);
const thr = new THREE.InstancedMesh(lampG, grnMat, 24); { const m = new THREE.Matrix4(); for (let i = 0; i < 24; i++) { m.makeTranslation(-372, .4, -23 + i * 2); thr.setMatrixAt(i, m); } } scene.add(thr);
const rabbit = []; for (let i = 0; i < 18; i++) { const l = new THREE.Mesh(lampG, new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(2), toneMapped: false })); l.scale.setScalar(1.6); l.position.set(-400 - i * 30, 1.2, 0); scene.add(l); rabbit.push(l); }

/* ---------- airport scenery ---------- */
if (false) { const bm = new THREE.MeshStandardMaterial({ color: 0xa9b3b7, roughness: .6, metalness: .2 }), glass = new THREE.MeshStandardMaterial({ color: 0x18303a, roughness: .1, metalness: .8, emissive: 0xffc070, emissiveIntensity: .35 });
  for (let i = 0; i < 7; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(90 + i * 10, 16 + (i % 3) * 7, 55), i % 2 ? bm : glass); b.position.set(150 + i * 230, 8 + (i % 3) * 3.5, 330 + (i % 2) * 40); b.castShadow = b.receiveShadow = true; scene.add(b); }
  const tw = new THREE.Mesh(new THREE.CylinderGeometry(4, 6, 55, 16), bm); tw.position.set(820, 27, 320); scene.add(tw);
  const cab = new THREE.Mesh(new THREE.CylinderGeometry(9, 7, 8, 16), glass); cab.position.set(820, 58, 320); scene.add(cab); }

/* ---------- volumetric clouds: ray-marched through a slab ---------- */
const CLOUD = { y0: 1700, y1: 2500 };
const cloudMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.BackSide,
  uniforms: { uTime: { value: 0 }, uSun: { value: sunDir }, uSteps: { value: Q.cloudSteps }, uJit: { value: 0 }, tNoise: { value: noise3D }, uSky: { value: new THREE.Color(0x9fb8c6) }, uSunCol: { value: new THREE.Color(1.0, .72, .48) } },
  vertexShader: `varying vec3 vW; void main(){ vW = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vW,1.); }`,
  fragmentShader: `precision highp float; varying vec3 vW; uniform float uTime; uniform vec3 uSun, uSky, uSunCol; uniform float uSteps, uJit; uniform highp sampler3D tNoise; ${NOISE}
    float fbmT(vec3 p){ return texture(tNoise, p * .25).r; }
    const float Y0 = ${CLOUD.y0.toFixed(1)}, Y1 = ${CLOUD.y1.toFixed(1)};
    float dens(vec3 p){ float h = (p.y - Y0) / (Y1 - Y0); float shape = smoothstep(0., .25, h) * smoothstep(1., .55, h);
      vec3 q = p * .00042 + vec3(uTime * .004, 0., uTime * .001); float base = fbmT(q);
      float d = smoothstep(.66, .88, base) * shape;   // fewer, softer clouds: thin sharp-edged sheets shimmered on screen if (d <= 0.) return 0.;
      d -= fbmT(p * .0021 + uTime * .01) * .2 * (1. - d); return clamp(d, 0., 1.) * .007; }   // lighter, see-through cloud: builds up gradually instead of in hard layers
    void main(){ vec3 ro = cameraPosition, rd = normalize(vW - ro);
      if (abs(rd.y) < 1e-3) discard;
      float t0 = (Y0 - ro.y) / rd.y, t1 = (Y1 - ro.y) / rd.y; float tn = max(min(t0, t1), 0.), tf = max(t0, t1);
      if (tf <= 0. || abs(rd.y) < 1e-4) discard;
      tf = min(tf, tn + 9000.); float stepL = (tf - tn) / uSteps;
      // a different start offset every frame; CloudPass blends the frames together, so the steps never show as stripes, layers or flicker
      float t = tn + stepL * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))) + uJit);
      float T = 1.; vec3 col = vec3(0.); float cosA = dot(rd, uSun);
      float ph = mix(.08, 1.6 / pow(1. + .64 - 1.6 * cosA, 1.5) * .35, .6) + .25;
      for (float i = 0.; i < 64.; i++) { if (i >= uSteps || T < .02 || t > tf) break; vec3 p = ro + rd * t; float d = dens(p);
        if (d > 0.) { float ld = 0.; for (int j = 1; j <= 2; j++) ld += dens(p + uSun * float(j) * 180.); ld *= 1.5; float lt = exp(-ld * 90. * 1.6);
          float powder = 1. - exp(-d * 180.); float h = (p.y - Y0) / (Y1 - Y0);
          vec3 lc = uSunCol * 5.2 * lt * ph * mix(.6, 1., powder) + uSky * (.55 + .5 * h);
          float a = 1. - exp(-d * stepL); col += T * a * lc; T *= 1. - a; }
        t += stepL; }
      float far = clamp((tn - 3000.) / 13000., 0., 1.); col = mix(col, uSky * 1.4, far * .7);
      gl_FragColor = vec4(col, (1. - T) * (1. - far * .35)); }` });
const clouds = new THREE.Mesh(new THREE.BoxGeometry(60000, CLOUD.y1 - CLOUD.y0, 60000), cloudMat);
clouds.position.y = (CLOUD.y0 + CLOUD.y1) / 2; clouds.frustumCulled = false; clouds.renderOrder = 2;
const cloudScene = new THREE.Scene(); cloudScene.add(clouds); // drawn at reduced resolution by CloudPass below
{ const ob = wet.onBeforeRender; wet.onBeforeRender = function (r, s, c) { const v = clouds.visible; clouds.visible = false; const tv = treeTiles.map(t => t.all.map(o => o.visible)); treeTiles.forEach(t => t.all.forEach(o => o.visible = false));
  const su = r.shadowMap.autoUpdate, sn = r.shadowMap.needsUpdate; r.shadowMap.needsUpdate = false; ob.call(this, r, s, c); r.shadowMap.needsUpdate = sn;   // the mirror skips the forest and reuses the cached shadows
  treeTiles.forEach((t, i) => t.all.forEach((o, j) => o.visible = tv[i][j])); clouds.visible = v; }; }

/* ---------- the airliner (procedural modelling, PBR) ---------- */
const plane = new THREE.Group(); scene.add(plane);
const white = new THREE.MeshPhysicalMaterial({ color: 0xf2f4f5, roughness: .28, metalness: .05, clearcoat: .8, clearcoatRoughness: .15 });
const grey = new THREE.MeshPhysicalMaterial({ color: 0xc3cacd, roughness: .32, metalness: .55 });
const teal = new THREE.MeshPhysicalMaterial({ color: 0x008083, roughness: .3, clearcoat: .9 });
const orange = new THREE.MeshPhysicalMaterial({ color: 0xfd5901, roughness: .32, clearcoat: .9 });
const dark = new THREE.MeshStandardMaterial({ color: 0x121a1d, roughness: .15, metalness: .6 });
const metal = new THREE.MeshStandardMaterial({ color: 0xa2acb0, roughness: .25, metalness: 1 });
const sh = m => { m.castShadow = true; m.receiveShadow = true; return m; };
{ const pts = []; for (let i = 0; i <= 70; i++) { const y = lerp(-19, 18.6, i / 70); let r = 2; if (y > 12.5) r = 2 * Math.sqrt(Math.max(0, 1 - ((y - 12.5) / 6.1) ** 2)); if (y < -9) r = lerp(2, .35, ((-9 - y) / 10) ** 1.2); pts.push(new THREE.Vector2(Math.max(r, .001), y)); }
  let g = new THREE.LatheGeometry(pts, 72); g.rotateZ(-Math.PI / 2); const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i); if (x < -9) p.setY(i, p.getY(i) + ((-9 - x) / 10) ** 1.6 * 1.5); if (x > 14) p.setY(i, p.getY(i) - ((x - 14) / 4.6) ** 2 * .35); }
  g.computeVertexNormals(); plane.add(sh(new THREE.Mesh(g, white)));
  const s1 = new THREE.Mesh(new THREE.CylinderGeometry(2.014, 2.014, 24, 48, 1, true, Math.PI * .58, Math.PI * .1), teal); s1.rotation.z = Math.PI / 2; s1.position.x = 1.5; plane.add(s1); const s1b = s1.clone(); s1b.rotation.x = Math.PI; plane.add(s1b);
  const s2 = new THREE.Mesh(new THREE.CylinderGeometry(2.016, 2.016, 24, 48, 1, true, Math.PI * .68, Math.PI * .035), orange); s2.rotation.z = Math.PI / 2; s2.position.x = 1.5; plane.add(s2); const s2b = s2.clone(); s2b.rotation.x = Math.PI; plane.add(s2b);
  const winMat = new THREE.MeshStandardMaterial({ color: 0x0c1418, emissive: 0xffcf8a, emissiveIntensity: .04, roughness: .2 });
  const wg = new THREE.BoxGeometry(.32, .42, .08); for (let i = 0; i < 30; i++) for (const sd of [-1, 1]) { const w = new THREE.Mesh(wg, winMat); w.position.set(10.5 - i * .74, .55, sd * 1.96); plane.add(w); }
  for (const sd of [-1, 1]) for (let k = 0; k < 3; k++) { const c = new THREE.Mesh(new THREE.BoxGeometry(.55, .45, .1), dark); c.position.set(16 + k * .45, .95 - k * .08, sd * (1.35 - k * .35)); c.rotation.y = sd * (.5 + k * .35); plane.add(c); } }
function wingGeo(rf, ra, tf, ta, span, th) { const s = new THREE.Shape(); s.moveTo(rf, 0); s.lineTo(tf, span); s.lineTo(ta, span); s.lineTo(ra, 0); s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: th, bevelEnabled: true, bevelThickness: th * .4, bevelSize: .12, bevelSegments: 2 }); g.rotateX(Math.PI / 2); g.translate(0, th / 2, 0); return g; }
const navLights = [];
for (const sd of [-1, 1]) {
  const w = sh(new THREE.Mesh(wingGeo(3.2, -3.8, -5.4, -7.2, 16.5, .38), grey)); w.position.set(0, -1.2, sd * 1.6); w.scale.z = sd; w.rotation.x = sd * .08; plane.add(w);
  const tip = sh(new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.2, .12), teal)); tip.position.set(-6.6, .7, sd * 18.2); tip.rotation.z = -.35; plane.add(tip);
  const nl = new THREE.Mesh(new THREE.SphereGeometry(.16, 10, 8), new THREE.MeshBasicMaterial({ color: (sd > 0 ? new THREE.Color(.1, 1, .25) : new THREE.Color(1, .08, .05)).multiplyScalar(8), toneMapped: false })); nl.position.set(-5.6, 0, sd * 18.1); plane.add(nl); navLights.push(nl);
  const hs = sh(new THREE.Mesh(wingGeo(-14.2, -17.6, -17.6, -18.9, 6.2, .22), grey)); hs.position.set(0, .9, sd * .6); hs.scale.z = sd; hs.rotation.x = sd * .1; plane.add(hs);
  const prof = [new THREE.Vector2(.82, 2.2), new THREE.Vector2(1, 1.6), new THREE.Vector2(1.02, -.4), new THREE.Vector2(.85, -1.6), new THREE.Vector2(.45, -2.2)];
  const eg = new THREE.LatheGeometry(prof, 40); eg.rotateZ(-Math.PI / 2); const e = sh(new THREE.Mesh(eg, white)); e.position.set(2.6, -2.35, sd * 5.8); plane.add(e);
  const fan = new THREE.Mesh(new THREE.CircleGeometry(.8, 32), dark); fan.rotation.y = Math.PI / 2; fan.position.set(4.75, -2.35, sd * 5.8); plane.add(fan);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(.86, .1, 10, 40), metal); lip.rotation.y = Math.PI / 2; lip.position.set(4.78, -2.35, sd * 5.8); plane.add(lip);
  const py = sh(new THREE.Mesh(new THREE.BoxGeometry(3.2, .9, .3), grey)); py.position.set(1.6, -1.55, sd * 5.8); plane.add(py); }
{ const s = new THREE.Shape(); s.moveTo(-11.5, 0); s.lineTo(-18.6, 0); s.lineTo(-19.6, 7.6); s.lineTo(-17.4, 7.6); s.closePath();
  const fg = new THREE.ExtrudeGeometry(s, { depth: .32, bevelEnabled: true, bevelThickness: .12, bevelSize: .1, bevelSegments: 2 }); fg.translate(0, 0, -.16);
  const fin = sh(new THREE.Mesh(fg, teal)); fin.position.y = 1.6; plane.add(fin);
  const strobe = new THREE.Mesh(new THREE.SphereGeometry(.18, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(14), toneMapped: false })); strobe.position.set(-19.3, 9.25, 0); plane.add(strobe); navLights.push(strobe);
  const bcn = new THREE.Mesh(new THREE.SphereGeometry(.2, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, .05, .02).multiplyScalar(10), toneMapped: false })); bcn.position.set(2, -2.05, 0); plane.add(bcn); navLights.push(bcn); }
const bodyParts = plane.children.slice();
// landing lights with volumetric beams
const beamMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uI: { value: 0 } },
  vertexShader: `varying float vY; varying vec3 vN, vV; void main(){ vY = uv.y; vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
  fragmentShader: `uniform float uI; varying float vY; varying vec3 vN, vV; void main(){ float rim = pow(abs(dot(vN, vV)), 1.6); gl_FragColor = vec4(vec3(1., .93, .8) * uI * rim * pow(vY, 2.2) * .5, 1.); }` });
const beams = [], landLamps = [];
for (const sd of [-1, 1]) { const bg = new THREE.ConeGeometry(9, 70, 32, 1, true); bg.translate(0, -35, 0); bg.rotateZ(Math.PI / 2 + .12);
  const b = new THREE.Mesh(bg, beamMat); b.position.set(2.6, -1.5, sd * 3.2); plane.add(b); beams.push(b);
  const ll = new THREE.Mesh(new THREE.SphereGeometry(.22, 12, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(1, .95, .85).multiplyScalar(0), toneMapped: false })); ll.position.set(2.6, -1.5, sd * 3.2); plane.add(ll); landLamps.push(ll); }
const spot = new THREE.SpotLight(0xfff0d8, 0, 600, .35, .6, 1.2); spot.position.set(3, -1.5, 0); spot.target.position.set(80, -18, 0); plane.add(spot, spot.target);

/* ---------- gear with SpinTouch hubs (emissive accent ring) ---------- */
const hubTex = ctex(512, 512, (g, w, h) => { g.fillStyle = '#fd5901'; g.fillRect(0, 0, w, h); g.fillStyle = 'rgba(0,0,0,.22)'; g.beginPath(); g.arc(256, 256, 250, 0, 7); g.arc(256, 256, 232, 0, 7, true); g.fill();
  g.font = '800 70px Outfit, Arial'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = 'rgba(255,255,255,.95)'; g.fillText('SPINTOUCH', 256, 256);
  g.fillStyle = '#3a2a20'; for (let i = 0; i < 10; i++) { const a = i / 10 * 6.283; g.beginPath(); g.arc(256 + Math.cos(a) * 200, 256 + Math.sin(a) * 200, 12, 0, 7); g.fill(); } });
const sideTex = ctex(1024, 1024, (g) => { g.fillStyle = '#141516'; g.fillRect(0, 0, 1024, 1024); g.translate(512, 512); g.font = '700 46px Outfit, Arial'; g.fillStyle = '#5a5f63'; g.textAlign = 'center';
  const tx = 'SPINTOUCH ✦ 46x17.0R20 ✦ 30 PLY ✦ TUBELESS ✦ TEAM SKYLUME ✦ '.split(''); tx.forEach((c, i) => { g.save(); g.rotate(i / tx.length * 6.283); g.fillText(c, 0, -390); g.restore(); }); g.fillStyle = '#fff'; g.fillRect(-14, -500, 28, 70); });
const tyreMat = new THREE.MeshPhysicalMaterial({ color: 0x151617, roughness: .8, sheen: .3 });
const glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, .35, .05).multiplyScalar(0), toneMapped: false });
function makeWheel(r) { const grp = new THREE.Group(), W = r * .62, RI = r * .62, prof = [new THREE.Vector2(RI, -W / 2)];
  for (let i = 0; i <= 12; i++) { const a = -Math.PI / 2 + i / 12 * Math.PI; prof.push(new THREE.Vector2(r - W * .32 + Math.cos(a) * W * .32, Math.sin(a) * W / 2)); } prof.push(new THREE.Vector2(RI, W / 2));
  let tg2 = new THREE.LatheGeometry(prof, 72); tg2.deleteAttribute('normal'); tg2.deleteAttribute('uv'); tg2 = mergeVertices(tg2, 1e-4); tg2.computeVertexNormals(); tg2.rotateX(Math.PI / 2); grp.add(sh(new THREE.Mesh(tg2, tyreMat)));
  const ring = new THREE.Mesh(new THREE.RingGeometry(RI, r * .93, 64), new THREE.MeshStandardMaterial({ map: sideTex, roughness: .85 })); { const uv = ring.geometry.attributes.uv, pp = ring.geometry.attributes.position; for (let i = 0; i < pp.count; i++) uv.setXY(i, .5 + pp.getX(i) / (2 * r * 1.04), .5 + pp.getY(i) / (2 * r * 1.04)); }
  ring.position.z = W * .48; grp.add(ring);
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(RI, RI, W * .9, 48, 1, true), metal); rim.rotation.x = Math.PI / 2; grp.add(rim);
  const hub = new THREE.Mesh(new THREE.CircleGeometry(RI * .98, 48), new THREE.MeshPhysicalMaterial({ map: hubTex, roughness: .35, clearcoat: .9 })); hub.position.z = W * .46; grp.add(hub);
  const glow = new THREE.Mesh(new THREE.RingGeometry(RI * .98, RI * 1.03, 64), glowMat); glow.position.z = W * .465; grp.add(glow);
  return grp; }
const pivots = [], mainWheels = [], noseWheels = [];
for (const sd of [-1, 1]) { const pv = new THREE.Group(); pv.position.set(-1.4, -1.85, sd * 3.8); pv.userData.sd = sd; plane.add(pv); pivots.push(pv);
  const st = sh(new THREE.Mesh(new THREE.CylinderGeometry(.16, .2, 2.6, 16), metal)); st.position.y = -1.3; pv.add(st);
  const ax = sh(new THREE.Mesh(new THREE.CylinderGeometry(.1, .1, 1.3, 12), metal)); ax.rotation.x = Math.PI / 2; ax.position.y = -2.6; pv.add(ax);
  const box = sh(new THREE.Mesh(new THREE.BoxGeometry(.5, .4, .3), teal)); box.position.set(.3, -.75, sd * .15); pv.add(box);
  for (const k of [-1, 1]) { const w = makeWheel(.585); w.position.set(0, -2.6, k * .5); if (k < 0) { w.rotation.y = Math.PI; w.userData.flip = true; } pv.add(w); mainWheels.push(w); } }
const nosePivot = new THREE.Group(); nosePivot.position.set(13.6, -2, 0); plane.add(nosePivot);
{ const ns = sh(new THREE.Mesh(new THREE.CylinderGeometry(.12, .14, 2.6, 12), metal)); ns.position.y = -1.3; nosePivot.add(ns);
  for (const k of [-1, 1]) { const w = makeWheel(.38); w.position.set(0, -2.62, k * .3); if (k < 0) { w.rotation.y = Math.PI; w.userData.flip = true; } nosePivot.add(w); noseWheels.push(w); } }
fitModels(THREE, { plane, bodyParts, navLights, mainWheels, noseWheels, pivots, nosePivot, white, metal, sh }).catch(e => console.warn('model', e));
function gearOut(r) { pivots.forEach(pv => { pv.rotation.x = pv.userData.sd * (1 - r) * Math.PI / 2; pv.position.y = -1.85 + .75 * (1 - r); }); nosePivot.rotation.z = (1 - r) * Math.PI / 2; }

/* ---------- post: bloom + one cinematic lens pass ---------- */
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

/* ---------- clouds are ray-marched at reduced resolution, occluded by terrain and aircraft, then composited ---------- */
class CloudPass extends Pass {
  constructor() { super(); this.scale = Q.cloudScale; this.rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true });
    this.depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.hist = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false })); this.hi = 0; this.fresh = true; this.pm = new Float32Array(16);
    // blends each new cloud frame into the previous ones (strongly while the camera is still, lightly while it moves)
    this.res = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tCur: { value: null }, tHist: { value: null }, uW: { value: 0 } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
      fragmentShader: `uniform sampler2D tCur, tHist; uniform float uW; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tCur, vUv); if (!(c.r == c.r && c.a == c.a)) c = vec4(0.); c = clamp(c, 0., 40.);
          vec4 h = texture2D(tHist, vUv); if (!(h.r == h.r && h.a == h.a)) h = c; gl_FragColor = mix(c, h, uW); }`, depthTest: false, depthWrite: false }));
    this.quad = new FullScreenQuad(new THREE.ShaderMaterial({ uniforms: { tDiffuse: { value: null }, tCloud: { value: null } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
      fragmentShader: `uniform sampler2D tDiffuse, tCloud; varying vec2 vUv; void main(){ vec4 c = texture2D(tCloud, vUv); vec4 b = texture2D(tDiffuse, vUv); if (!(c.r == c.r && c.a == c.a)) c = vec4(0.); c = clamp(c, 0., 40.); if (!(b.r == b.r && b.g == b.g && b.b == b.b)) b = vec4(0., 0., 0., 1.); gl_FragColor = vec4(b.rgb * (1. - c.a) + c.rgb, b.a); }`, depthTest: false, depthWrite: false })); }
  setSize(w, h) { this.ok = false; this.w = w; this.h = h; const cw = Math.max(1, Math.round(w * this.scale)), ch = Math.max(1, Math.round(h * this.scale)); this.rt.setSize(cw, ch); this.hist.forEach(t => t.setSize(cw, ch)); this.fresh = true; }
  render(r, writeBuffer, readBuffer) {
    const ac = r.autoClear, cc = r.getClearAlpha(), col = new THREE.Color(); r.getClearColor(col);
    this.n = (this.n || 0) + 1; const redo = true; this.force = false;
    cloudMat.uniforms.uJit.value = (this.n * .6180339887) % 1;
    if (redo) { this.ok = true; r.setRenderTarget(this.rt); r.setClearColor(0x000000, 0); r.clear(); }
    if (redo && clouds.visible) {
      const keep = scene.children.map(o => o.visible); scene.children.forEach(o => o.visible = (o === terrain || o === plane)); beams.forEach(b => b.visible = false);
      scene.overrideMaterial = this.depthOnly; const fog = scene.fog; scene.fog = null; r.autoClear = false; const su2 = r.shadowMap.autoUpdate; r.shadowMap.autoUpdate = false; r.render(scene, camera); r.shadowMap.autoUpdate = su2;
      scene.overrideMaterial = null; scene.fog = fog; scene.children.forEach((o, i) => o.visible = keep[i]); beams.forEach(b => b.visible = true);
      r.render(cloudScene, camera); r.autoClear = ac; }
    r.setClearColor(col, cc);
    this.quad.material.uniforms.tDiffuse.value = readBuffer.texture; { const cm = camera.matrixWorld.elements; let mv = 0; for (let k = 0; k < 16; k++) { mv += Math.abs(cm[k] - this.pm[k]) * (k >= 12 ? .05 : 50); this.pm[k] = cm[k]; } const R = this.res.material.uniforms; R.tCur.value = this.rt.texture; R.tHist.value = this.hist[this.hi].texture; R.uW.value = this.fresh ? 0 : (mv > .3 ? .5 : .92); this.fresh = false; this.hi = 1 - this.hi; r.setRenderTarget(this.hist[this.hi]); this.res.render(r); }
    this.quad.material.uniforms.tCloud.value = this.hist[this.hi].texture;
    r.setRenderTarget(this.renderToScreen ? null : writeBuffer); this.quad.render(r); }
}
const cloudPass = new CloudPass(); composer.addPass(cloudPass);
// keep every pixel finite before the bloom: the sun's very bright pixels could overflow, and the bloom blur then turned whole frames black for an instant (the flicker)
composer.addPass(new ShaderPass({ uniforms: { tDiffuse: { value: null } }, vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv; void main(){ vec4 c = texture2D(tDiffuse, vUv); if (!(c.r == c.r && c.g == c.g && c.b == c.b && c.a == c.a)) c = vec4(0., 0., 0., 1.); gl_FragColor = clamp(c, 0., 64.); }` }));
const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), .4 * Q.bloom, .5, 5.0); composer.addPass(bloom);
const lens = new ShaderPass({ uniforms: { tDiffuse: { value: null }, uSun: { value: new THREE.Vector2(.5, .5) }, uSunVis: { value: 0 }, uVel: { value: new THREE.Vector2() }, uTime: { value: 0 }, uAspect: { value: 1 }, uFade: { value: 0 }, uTexel: { value: new THREE.Vector2(1e-3, 1e-3) } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uSun, uVel, uTexel; uniform float uSunVis, uTime, uAspect, uFade; varying vec2 vUv;
    float lum(vec3 c){ return dot(c, vec3(.2126,.7152,.0722)); }
    void main(){ vec2 uv = vUv; vec3 col;
      // edge smoothing (FXAA-style): blend across an edge only where the brightness jumps
      vec3 c0 = texture2D(tDiffuse, uv).rgb; float lC = lum(c0);
      float lN = lum(texture2D(tDiffuse, uv + vec2(0., uTexel.y)).rgb), lS = lum(texture2D(tDiffuse, uv - vec2(0., uTexel.y)).rgb);
      float lE = lum(texture2D(tDiffuse, uv + vec2(uTexel.x, 0.)).rgb), lW = lum(texture2D(tDiffuse, uv - vec2(uTexel.x, 0.)).rgb);
      float range = max(max(lN, lS), max(max(lE, lW), lC)) - min(min(lN, lS), min(min(lE, lW), lC));
      if (range > max(.04, .12 * max(lC, 1e-3))) { vec2 dir = normalize(vec2(-(lN - lS), lE - lW) + 1e-5) * uTexel * .75;
        c0 = .5 * (texture2D(tDiffuse, uv + dir).rgb + texture2D(tDiffuse, uv - dir).rgb); }
      col = c0;
      // a little motion blur along the camera's movement, only while it moves fast
      if (false) { vec3 m = col; for (int i = 1; i < 5; i++) m += texture2D(tDiffuse, uv - uVel * (float(i) / 4. - .5)).rgb; col = m / 5.; }
      // (sun shafts removed: they cost 16 extra texture reads per pixel and drew ghost copies of clouds)
      // colour grade and a soft vignette
      float L = lum(col); col = mix(col, col * vec3(.86, 1.0, 1.08), (1. - smoothstep(0., .3, L)) * .4); col = mix(col, col * vec3(1.06, 1., .9), smoothstep(.45, 1.6, L) * .3);
      vec2 cc = uv - .5; col *= mix(1., smoothstep(1.1, .3, length(cc * vec2(uAspect * .8, 1.))), .4);
      col *= 1. - uFade;
      if (!(col.r == col.r) || !(col.g == col.g) || !(col.b == col.b)) col = vec3(0.);
      gl_FragColor = vec4(clamp(col, 0., 64.), 1.); }` });
composer.addPass(lens); composer.addPass(new OutputPass());

/* ================== SpinTouch simulator stage ==================
   The physics trace (sim.js) drives the aircraft, every wheel, the smoke and the rubber marks. */
const TD = 400; const S = { m: 64500 };                                     // touchdown point on the runway, m
const glows = [];                                   // each main wheel gets its own glow ring
mainWheels.forEach(w => w.traverse(o => { if (o.material === glowMat) { o.material = glowMat.clone(); glows.push(o.material); } }));

/* spring bones: the wings flex and the engines nod on a damped spring driven by the load on the gear */
const wingU = { value: 0 }, wingMat = grey.clone();
wingMat.onBeforeCompile = sh => { sh.uniforms.uFlex = wingU;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uFlex;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nfloat sp = clamp(position.z / 16.5, 0., 1.); transformed.y += uFlex * sp * sp;'); };
const flexers = [];
plane.children.forEach(o => {
  if (o.isMesh && o.material === grey && Math.abs(o.position.y + 1.2) < 1e-6) o.material = wingMat;
  else if (Math.abs(o.position.z) > 3 && !pivots.includes(o)) { const sp = Math.min(1, Math.max(0, (Math.abs(o.position.z) - 1.6) / 16.5)); flexers.push([o, o.position.y, sp * sp]); } });
const bone = { x: 0, v: 0 };
function springBones(n, dt) { const w = 2 * Math.PI * 1.6, z = .08, target = -.32 * n;            // about 30 cm of tip droop per g on the gear
  for (let h = 0; h < Math.ceil(dt / .004); h++) { const d = Math.min(.004, dt); bone.v += (w * w * (target - bone.x) - 2 * z * w * bone.v) * d; bone.x += bone.v * d; }
  wingU.value = bone.x; flexers.forEach(([o, y0, k]) => o.position.y = y0 + bone.x * k); }

/* shadow catching + contact AO: a soft dark pool under each tyre where it meets the runway */
const aoTex = ctex(128, 128, g => { const gr = g.createRadialGradient(64, 64, 4, 64, 64, 62); gr.addColorStop(0, 'rgba(0,0,0,.85)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); });
const aos = [0, 1, 2, 3].map(() => { const m = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.1), new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, depthWrite: false, opacity: 0 })); m.rotation.x = -Math.PI / 2; m.renderOrder = 1; scene.add(m); return m; });


/* GPU particle smoke: CPU only writes birth time, origin and a seed into a ring buffer; the shader animates the rest */
const NS = lowGPU ? 3000 : 7000;
const sg = new THREE.BufferGeometry();
const aBirth = new Float32Array(NS).fill(-99), aOrig = new Float32Array(NS * 3), aSeed = new Float32Array(NS * 4);
sg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NS * 3), 3));
sg.setAttribute('birth', new THREE.BufferAttribute(aBirth, 1)); sg.setAttribute('orig', new THREE.BufferAttribute(aOrig, 3)); sg.setAttribute('seed', new THREE.BufferAttribute(aSeed, 4));
const smokeM = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { uT: { value: 0 }, uScale: { value: 900 }, uSun: { value: sunDir } },
  vertexShader: `attribute float birth; attribute vec3 orig; attribute vec4 seed; uniform float uT, uScale; varying float vA; varying float vL;
    void main(){ float age = uT - birth; float life = 1.6 + seed.y * 2.2;
      if (age < 0. || age > life) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; vA = 0.; return; }
      float k = age / life;
      vec3 p = orig + vec3(-age * (3. + seed.x * 6.) , .15 + pow(age, .7) * (.8 + seed.z * 1.6), (seed.w - .5) * age * 3.);
      vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
      gl_PointSize = uScale * (.45 + k * 2.6) / -mv.z; vA = (1. - k) * smoothstep(0., .06, k) * .5; vL = seed.y; }`,
  fragmentShader: `varying float vA; varying float vL; void main(){ vec2 c = gl_PointCoord - .5; float d = dot(c, c); if (d > .25) discard;
    gl_FragColor = vec4(mix(vec3(.80,.78,.76), vec3(1.,.93,.86), vL) * 1.3, smoothstep(.25, 0., d) * vA); }` });
const smokeP = new THREE.Points(sg, smokeM); smokeP.frustumCulled = false; smokeP.renderOrder = 3; scene.add(smokeP);
let sHead = 0;
function emit(n, x, y, z, t) { for (let k = 0; k < n; k++) { const i = sHead++ % NS; aBirth[i] = t; aOrig.set([x + (Math.random() - .5) * .4, y, z + (Math.random() - .5) * .35], i * 3); aSeed.set([Math.random(), Math.random(), Math.random(), Math.random()], i * 4); }
  sg.attributes.birth.needsUpdate = sg.attributes.orig.needsUpdate = sg.attributes.seed.needsUpdate = true; }

/* rubber marks: painted live onto a transparent canvas laid over the touchdown zone */
const MW = 2048, MH = 256, ML = 160, MWd = 16;      // 160 m x 16 m of runway
const mc = document.createElement('canvas'); mc.width = MW; mc.height = MH; const mx = mc.getContext('2d');
const mTex = new THREE.CanvasTexture(mc); mTex.colorSpace = THREE.SRGBColorSpace; mTex.anisotropy = 8;
const marks = new THREE.Mesh(new THREE.PlaneGeometry(ML, MWd), new THREE.MeshStandardMaterial({ map: mTex, transparent: true, roughness: .9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
marks.rotation.x = -Math.PI / 2; marks.position.set(TD + ML / 2 - 20, .095, 0); scene.add(marks);
const toMark = (x, z) => [((x - (TD - 20)) / ML) * MW, (z / MWd + .5) * MH];
function rubberMark(x0, z0, x1, z1, a) { const p0 = toMark(x0, z0), p1 = toMark(x1, z1);
  mx.strokeStyle = `rgba(14,12,11,${a})`; mx.lineWidth = .32 / MWd * MH; mx.lineCap = 'round'; mx.beginPath(); mx.moveTo(...p0); mx.lineTo(...p1); mx.stroke(); markDirty = true; }
let markDirty = false, markTick = 0;   // the rubber-mark texture is sent to the GPU at most every third frame

/* cameras */
const CAMS = {
  chase:  (P, t) => ({ p: [P.x - 62, P.y + 6, -34], l: [P.x - 9, P.y - 1.5, 7], fov: 30 }),
  spotter:(P, t) => ({ p: [TD + 260, 1.7, -95], l: [P.x - 2, P.y - .8, 0], fov: 14 }),      // a plane spotter at the runway edge with a long lens
  wheels: (P, t) => ({ p: [P.x + 2.6, 1.1, -11.5], l: [P.x - 1.8, .7, -3.8], fov: 30 }),
  side:   (P, t) => ({ p: [P.x - 4, 3, -48], l: [P.x + 2, 2.6, 0], fov: 32 }),
  above:  (P, t) => ({ p: [P.x - 2, 110, 0], l: [P.x - 2, 0, 0], fov: 30, up: [1, 0, 0] }),
  low:    (P, t) => ({ p: [TD + 60, .6, 9], l: [P.x, 2, 0], fov: 26 }),
  gear:   (P, t) => ({ p: [P.x - 48, P.y - 3.7, 0], l: [P.x - 1.4, P.y - 4.4, 0], fov: 18 }),                // behind the main gear: all four main wheels side by side
  front:  (P, t) => ({ p: [P.x + 70, 2.2, 6], l: [P.x - 2, P.y - 2.6, 0], fov: 24 }),          // head-on, low, moving with the aircraft
  tyre:   (P, t) => ({ p: [P.x + 2.5, .35, -9.8], l: [P.x - 1.6, .55, -4.3], fov: 26 }),       // level with the left outer tyre's contact patch
};
let camFrom = 'chase', camBlend = 1, camT0 = 0;
let camMode = 'chase', mag = 40, worksMask = [1, 1, 1, 1], prespin = .5, wetOn = false;
const spin = [0, 0, 0, 0]; const lastW = [null, null, null, null];
const tmp = new THREE.Vector3(), prevCam = new THREE.Vector3(), prevLook = new THREE.Vector3(), sunW = new THREE.Vector3();
let lastT = -9;

function frame(trace, t, dt) {
  if (markDirty && ++markTick % 3 === 0) { mTex.needsUpdate = true; markDirty = false; }
  // before touchdown: on final approach, sinking at 1.5 m/s with gear down
  const V0 = 69.4, pre = t < 0;
  const s = pre ? trace[0] : trace[Math.min(trace.length - 1, Math.max(0, Math.round(t / (trace[1].t - trace[0].t))))];
  const X = pre ? V0 * t : s.X, Y = pre ? 0 : s.Y, psi = pre ? 0 : s.psi;
  const alt = pre ? -t * 1.5 : 0;
  const comp = pre ? [0, 0] : s.comp, roll = pre ? 0 : s.roll;
  plane.position.set(TD + X, 5.035 + Math.sin(.06) * 1.4 + alt - (comp[0] + comp[1]) / 2, Y * mag);
  plane.rotation.set(-roll * Math.PI / 180, -psi * Math.PI / 180 * mag, pre ? .06 : Math.max(0, .06 - t * .02), 'YXZ');
  gearOut(1);
  pivots.forEach((pv, j) => { const c = comp[j]; pv.children.forEach(ch => { if (ch.userData.y0 === undefined) ch.userData.y0 = ch.position.y;
    if (ch === pv.children[0]) { ch.scale.y = (2.6 - c) / 2.6; ch.position.y = -(2.6 - c) / 2; } else if (ch.userData.y0 < -2) ch.position.y = ch.userData.y0 + c; }); });
  springBones(pre ? 0 : (s.N[0] + s.N[1] + s.N[2] + s.N[3]) / (S.m * 9.81), dt);
  // each wheel spins at its own speed, glows if its motor is running, smokes and marks the runway while it slides
  const V = pre ? V0 : s.V;
  for (let i = 0; i < 4; i++) {
    const ratio = pre ? worksMask[i] * prespin : s.w[i];
    spin[i] += ratio * V / .585 * dt * .22;
    const w = mainWheels[i]; w.rotation.z = w.userData.flip ? spin[i] : -spin[i];
    glows[i].color.setRGB(1, .35, .05).multiplyScalar(worksMask[i] && prespin > 0 ? (pre ? 3.2 : Math.max(0, 3.2 - t * 12)) : 0);
    w.getWorldPosition(tmp);
    aos[i].position.set(tmp.x, .1, tmp.z); aos[i].material.opacity = Math.max(0, 1 - (tmp.y - .585) / 2.5) * .7;
    const slip = pre ? 0 : 1 - s.w[i], f = pre ? 0 : Math.abs(s.fx[i]) / 1.4e5;
    if (!pre && slip > .02 && t > lastT) {
      emit(Math.min(40, Math.round(slip * f * 90 * (lowGPU ? .5 : 1))), tmp.x - .3, .15, tmp.z, t);
      if (lastW[i]) rubberMark(lastW[i][0], lastW[i][1], tmp.x, tmp.z, Math.min(.7, slip * 1.1));
      lastW[i] = [tmp.x, tmp.z];
    } else if (!pre) lastW[i] = null;
  }
  noseWheels.forEach(w => w.rotation.z = 0);
  lastT = t; smokeM.uniforms.uT.value = t; smokeM.uniforms.uScale.value = innerHeight * 1.2;
  // landing lights on, rabbit lights flashing, strobes
  const front = camMode === 'low' ? .35 : 1; beamMat.uniforms.uI.value = .8 * front; spot.intensity = 600 * front; landLamps.forEach(l => l.material.color.setRGB(1, .95, .85).multiplyScalar(14 * front));
  idle += dt; navLights[2].visible = false; navLights[3].visible = (idle % 2.4) < 1.2;
  rabbit.forEach(l => { l.visible = false; });
  // camera, with the sideways movement kept honest: we follow along the runway only
  const P = plane.position; let c = CAMS[camMode](P, t);
  if (camBlend < 1) { camBlend = Math.min(1, (performance.now() - camT0) / 1200); const e = ease(camBlend), c0 = CAMS[camFrom](P, t);   // glide between shots, but always locked on the aircraft
    c = { p: c0.p.map((v, i) => lerp(v, c.p[i], e)), l: c0.l.map((v, i) => lerp(v, c.l[i], e)), fov: lerp(c0.fov, c.fov, e), up: e < .5 ? c0.up : c.up }; }
  camera.up.set(...(c.up || [0, 1, 0])); camera.position.set(...c.p); camera.lookAt(tmp.set(...c.l)); if (camera.fov !== c.fov) { camera.fov = c.fov; camera.updateProjectionMatrix(); }
  sun.position.copy(P).addScaledVector(sunDir, 900); sun.target.position.copy(P);
  sunW.copy(camera.position).addScaledVector(sunDir, 10000).project(camera);
  lens.uniforms.uSun.value.set(sunW.x * .5 + .5, sunW.y * .5 + .5); lens.uniforms.uSunVis.value = !PR.on && sunW.z < 1 && Math.abs(sunW.x) < 1.6 && Math.abs(sunW.y) < 1.6 ? 1 : 0;
  const v = tmp.set(...c.l).project(camera).clone(), v0 = prevLook.clone().project(camera);
  lens.uniforms.uVel.value.lerp(new THREE.Vector2((v.x - v0.x) * .75, (v.y - v0.y) * .75), .35).clampLength(0, .012);
  prevLook.set(...c.l); lens.uniforms.uTime.value = idle; cloudMat.uniforms.uTime.value = idle;
  renderer.toneMappingExposure = PR.on ? PR.exp : .78; scene.fog.density = PR.on ? PR.fog : .00011; wet.visible = wetOn && camera.position.y < 60; treeLOD(7000);
}
let idle = 0;
function resetRun() { sHead = 0; aBirth.fill(-99); sg.attributes.birth.needsUpdate = true; mx.clearRect(0, 0, MW, MH); mTex.needsUpdate = true; lastW.fill(null); lastT = -9; }
function resize() { const r = canvas.getBoundingClientRect(), w = Math.max(1, r.width), h = Math.max(1, r.height); renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); camera.aspect = w / h; { const off = w > 860 ? w * .03 : 0; if (off) camera.setViewOffset(w, h, -off, 0, w, h); else camera.clearViewOffset(); } camera.updateProjectionMatrix(); lens.uniforms.uAspect.value = w / h; { const pr = renderer.getPixelRatio(); lens.uniforms.uTexel.value.set(1 / (w * pr), 1 / (h * pr)); } }
new ResizeObserver(resize).observe(canvas); resize();
let noWet = false, shT = -99, shCam = '', shTick = 0, tier = 0; const fts = []; let lastF = performance.now();
// dynamic resolution: aim for a smooth 60 fps by nudging the render size up or down a little at a time
const DR = { max: renderer.getPixelRatio(), min: Math.min(renderer.getPixelRatio(), .55), cur: renderer.getPixelRatio(), seen: 0 };
function dynRes(ft) { if (++DR.seen < 60 || DR.seen > 420) return; fts.push(ft); if (fts.length < 40) return; fts.sort((a, b) => a - b); const med = fts[fts.length >> 1], p90 = fts[Math.floor(fts.length * .9)]; fts.length = 0;
  let n = DR.cur; if (med > 1 / 52 || p90 > 1 / 36) n = Math.max(DR.min, DR.cur - (med > 1 / 40 ? .15 : .08)); 
  if (Math.abs(n - DR.cur) > .01) { DR.cur = n; DR.seen = 1e9; renderer.setPixelRatio(n); resize(); } }   // one change only: repeated resizes showed as flicker
function adapt() { const now = performance.now(), d = (now - lastF) / 1000; lastF = now; if (d < .25 && !document.hidden) dynRes(d); }
try { renderer.compile(scene, camera); } catch (e) {}
window.__S = { renderer, composer, cloudPass, bloom, lens, DR, wet };
goPhotoreal(THREE, { scene, renderer, sky, terrain, treeTiles, clouds, cloudPass, runwayMat, sun, hemi }).catch(e => console.warn('photo', e));
window.Stage = {
  frame: (trace, t, dt) => { frame(trace, t, dt);
    renderer.shadowMap.needsUpdate = t !== shT || camMode !== shCam || false; shT = t; shCam = camMode;   // shadows: every other frame while moving   // shadows only redrawn when the aircraft moves
    composer.render(); adapt(); },
  set: o => { if (o.wet != null) wetOn = o.wet; if (o.cam && o.cam !== camMode && CAMS[o.cam]) { camFrom = camMode; camMode = o.cam; camBlend = 0; camT0 = performance.now(); } if (o.mag != null) mag = o.mag; if (o.works) worksMask = o.works; if (o.prespin != null) prespin = o.prespin; },
  reset: resetRun, lowGPU,
};
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); window.dispatchEvent(new Event('stage-lost')); });
canvas.addEventListener('webglcontextrestored', () => window.dispatchEvent(new Event('stage-restored')));
window.dispatchEvent(new Event('stage-ready'));
