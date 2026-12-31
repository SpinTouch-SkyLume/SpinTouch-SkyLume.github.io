/* SpinTouch cinematic landing: one scroll-driven WebGL film.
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
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const canvas = document.getElementById('cinema');
const journey = document.getElementById('journey');
if (!canvas || !journey) throw new Error('no cinema');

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
scene.add(new THREE.HemisphereLight(0x8fb6c4, 0x3a3428, .5));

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
const terrain = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .95, map: grain }));
terrain.receiveShadow = true; scene.add(terrain);

/* ---------- procedural foliage: seeded, instanced trees (one copy of each tree drawn thousands of times) ---------- */
const treeTiles = [];
if (false) { const N = lowGPU ? 2500 : 6000, R = rnd(8);
  const trunkG = new THREE.CylinderGeometry(.25, .35, 3, 5); trunkG.translate(0, 1.5, 0);
  const crownG = new THREE.ConeGeometry(2.2, 7, 9, 3); { const pp = crownG.attributes.position, RR = rnd(3); for (let i = 0; i < pp.count; i++) { if (pp.getY(i) < 3.4) pp.setXYZ(i, pp.getX(i) * (.8 + RR() * .45), pp.getY(i) + (RR() - .5) * .6, pp.getZ(i) * (.8 + RR() * .45)); } crownG.computeVertexNormals(); } crownG.translate(0, 6, 0);
  const crownFar = new THREE.ConeGeometry(2.2, 7, 5, 1); crownFar.translate(0, 6, 0);   // the simple far-away tree
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3b2a1e, roughness: 1 }), crownMat = new THREE.MeshStandardMaterial({ roughness: .9 }), items = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), pos = new THREE.Vector3(), col = new THREE.Color(); let k = 0;
  for (let i = 0; i < N * 4 && k < N; i++) { const x = -2500 + R() * 7500, z = (R() - .5) * 4000; if (Math.abs(z) < 160 && x > -900 && x < 3300) continue;
    if (vn(x * .006, z * .006) < .48) continue; const h = terrainH(x, z); if (h > 500) continue;
    const sc = .7 + R() * .9; pos.set(x, h, z); q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), R() * 6.28); s.set(sc, sc * (.8 + R() * .5), sc); m.compose(pos, q, s);
    col.setHSL(.24 + R() * .08, .18 + R() * .15, .07 + R() * .05); items.push({ x, z, m: m.clone(), c: col.clone() }); k++; }
  const tiles = new Map(); items.forEach(it => { const k = Math.floor(it.x / 1000) + ',' + Math.floor(it.z / 1000); if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(it); });
  tiles.forEach(list => { const mk = (g, mat, colour) => { const im = new THREE.InstancedMesh(g, mat, list.length); list.forEach((it, i) => { im.setMatrixAt(i, it.m); if (colour) im.setColorAt(i, it.c); }); im.computeBoundingSphere(); return im; };
    const near = mk(crownG, crownMat, true), far = mk(crownFar, crownMat, true), tr = mk(trunkG, trunkMat, false);
    scene.add(near, far, tr); treeTiles.push({ c: near.boundingSphere.center.clone(), near, far, tr, all: [near, far, tr] }); });
}
/* level of detail + frustum culling for the forest: each 1 km tile is its own instanced batch, so the camera skips tiles
   it can't see, far tiles swap to a simpler tree, and trunks are dropped where they are too small to notice */
function treeLOD(far) { const cp = camera.position; for (const t of treeTiles) { const d = t.c.distanceTo(cp);
  t.near.visible = d < 900; t.far.visible = d >= 900 && d < far; t.tr.visible = d < 600; } }


/* ---------- runway: procedural asphalt + wet planar reflection ---------- */
const RW = 45, RL = 3200, RX = 1200;
const asphalt = ctex(1024, 1024, (g, w, h) => { g.fillStyle = '#2b2e30'; g.fillRect(0, 0, w, h); const R = rnd(7); for (let i = 0; i < 70000; i++) { const v = R() > .5 ? 255 : 0; g.fillStyle = `rgba(${v},${v},${v},${.03 + R() * .05})`; g.fillRect(R() * w, R() * h, 1 + R() * 2, 1 + R() * 2); } }, [100, 2]);
const runway = new THREE.Mesh(new THREE.PlaneGeometry(RL, RW), new THREE.MeshStandardMaterial({ map: asphalt, roughness: .55, metalness: 0 }));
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

/* ---------- GPU particles: tyre smoke computed entirely in the vertex shader ---------- */
const NP = lowGPU ? 1400 : 3600;
const pg = new THREE.BufferGeometry(); { const seeds = new Float32Array(NP * 4), R = rnd(21); for (let i = 0; i < NP * 4; i++) seeds[i] = R(); pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NP * 3), 3)); pg.setAttribute('seed', new THREE.BufferAttribute(seeds, 4)); }
const smokeMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false,
  uniforms: { uAge: { value: -1 }, uAmount: { value: 1 }, uOrigin: { value: new THREE.Vector3() }, uScale: { value: 900 }, uSun: { value: sunDir } },
  vertexShader: `attribute vec4 seed; uniform float uAge, uAmount, uScale; uniform vec3 uOrigin; varying float vA; varying float vL;
    void main(){ float birth = seed.x * .5; float age = uAge - birth; float life = 2.2 + seed.y * 2.;
      if (age < 0. || age > life || seed.w > uAmount) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; vA = 0.; return; }
      float k = age / life; float side = seed.z > .5 ? 1. : -1.;
      vec3 p = uOrigin + vec3(-age * (6. + seed.y * 10.) - pow(age, .6) * 4., .2 + pow(age, .7) * (1.2 + seed.w * 2.2), side * (.5 + age * (1.4 + seed.z * 2.)));
      vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv; gl_PointSize = uScale * (.35 + k * 2.4) / -mv.z;
      vA = (1. - k) * smoothstep(0., .08, k) * .55; vL = seed.y; }`,
  fragmentShader: `varying float vA; varying float vL; void main(){ vec2 c = gl_PointCoord - .5; float d = dot(c, c); if (d > .25) discard;
      float a = smoothstep(.25, 0., d) * vA; gl_FragColor = vec4(mix(vec3(.78,.76,.74), vec3(1.,.9,.82), vL) * 1.4, a); }` });
const smoke = new THREE.Points(pg, smokeMat); smoke.frustumCulled = false; smoke.renderOrder = 3; scene.add(smoke);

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
      fragmentShader: `uniform sampler2D tDiffuse, tCloud; varying vec2 vUv; void main(){ vec4 c = texture2D(tCloud, vUv); vec4 b = texture2D(tDiffuse, vUv); gl_FragColor = vec4(b.rgb * (1. - c.a) + c.rgb, b.a); }`, depthTest: false, depthWrite: false })); }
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

/* ---------- the journey: scroll progress p in [0,1] drives everything ---------- */
const V = 68; const TD = 400;                  // touchdown groundspeed (m/s) and touchdown x
const tmpV = new THREE.Vector3(), look = new THREE.Vector3(), prevCam = new THREE.Vector3(), prevLook = new THREE.Vector3(), sunW = new THREE.Vector3();
function planeState(p) { // position, pitch, gear, wheel speed (fraction of full), descent
  const k = [ [0, -9200, 3150], [.16, -7600, 3050], [.30, -4600, 1450], [.44, -1300, 260], [.58, -250, 34], [.72, TD, 0], [.86, 1250, 0], [1, 1700, 0] ];
  let i = 0; while (i < k.length - 2 && p > k[i + 1][0]) i++;
  const a = k[i], b = k[i + 1], u = (p - a[0]) / (b[0] - a[0]);
  const x = lerp(a[1], b[1], u), y = lerp(a[2], b[2], u);
  const pitch = p < .3 ? .02 : p < .72 ? lerp(.02, .07, seg(p, .55, .71)) : lerp(.07, 0, seg(p, .72, .78));
  return { x, y: Math.max(0, y), pitch, gear: seg(p, .40, .47), spin: p < .5 ? 0 : seg(p, .52, .64) * .5 };
}
let spinAng = 0, lastT = performance.now(), idle = 0, prevP = 0;
function frame(p, dt) {
  idle += dt; const S = planeState(p);
  plane.position.set(S.x, S.y + 5.035 + Math.sin(S.pitch) * 1.4 + Math.sin(idle * .9) * (S.y > 50 ? .6 : 0), 0); plane.rotation.set(Math.sin(idle * .5) * (S.y > 50 ? .012 : 0), 0, S.pitch);
  gearOut(S.gear);
  const full = V / .585; const onGround = p >= .72; const wSpeed = onGround ? full * lerp(1, .5, seg(p, .8, 1)) : full * S.spin; spinAng += wSpeed * dt * (onGround ? .15 : .35);
  mainWheels.forEach(w => w.rotation.z = w.userData.flip ? spinAng : -spinAng); noseWheels.forEach(w => w.rotation.z = (w.userData.flip ? 1 : -1) * spinAng * 1.5);
  glowMat.color.setRGB(1, .35, .05).multiplyScalar(seg(p, .52, .6) * 3.5 * (1 - seg(p, .74, .8)));
  // landing lights + beams, strobe
  const ll = seg(p, .36, .42); beamMat.uniforms.uI.value = ll * 1.1; spot.intensity = ll * 900; landLamps.forEach(l => l.material.color.setRGB(1, .95, .85).multiplyScalar(ll * 30));
  navLights[2].visible = false; navLights[3].visible = (idle % 2.4) < 1.2;
  rabbit.forEach(l => { l.visible = false; });
  // GPU smoke: scrubbed by scroll in slow motion around touchdown
  const age = (p - .72) * 60; smokeMat.uniforms.uAge.value = p > .719 ? age : -1; smokeMat.uniforms.uAmount.value = .16; smokeMat.uniforms.uOrigin.value.set(TD - 1.4, .05, 3.8);
  smokeMat.uniforms.uScale.value = innerHeight * 1.3;
  // camera choreography
  const P = plane.position; let cp, lk, fov = 38;
  if (p < .16) { const u = seg(p, 0, .16); cp = tmpV.set(P.x + lerp(-58, -30, u), P.y + lerp(14, 4, u), lerp(70, 46, u)); lk = look.set(P.x + 6, P.y + 1, 0); }
  else if (p < .30) { const u = seg(p, .16, .30); cp = tmpV.set(P.x + lerp(-30, -90, u), P.y + lerp(4, 22, u), lerp(46, -40, u)); lk = look.set(P.x + lerp(6, 40, u), P.y - lerp(0, 60, u), 0); fov = lerp(38, 46, u); }
  else if (p < .44) { const u = seg(p, .30, .44); cp = tmpV.set(P.x + lerp(-90, 60, u), P.y + lerp(22, -6, u), lerp(-40, 34, u)); lk = look.set(P.x, P.y - 2, 0); fov = lerp(46, 34, u); }
  else if (p < .58) { const u = seg(p, .44, .58); cp = tmpV.set(P.x + lerp(60, 4, u), P.y + lerp(-6, -5.2, u), lerp(34, 9.5, u)); lk = look.set(P.x - 1.4, P.y - 4.4, lerp(0, 4.2, u)); fov = lerp(34, 30, u); }
  else if (p < .72) { const u = seg(p, .58, .72); cp = tmpV.set(P.x + lerp(4, 3.2, u), Math.max(.9, P.y + lerp(-5.2, -4.4, u)), lerp(9.5, 8.4, u)); lk = look.set(P.x - 1.6, Math.max(.6, P.y - 4.5), 4.1); fov = 30; }
  else if (p < .86) { const u = seg(p, .72, .86); cp = tmpV.set(P.x + lerp(3.2, -14, u), lerp(.9, 2.2, u), lerp(8.4, 16, u)); lk = look.set(P.x + lerp(-1.6, 4, u), .8, 3.4); fov = lerp(30, 36, u); }
  else { const u = seg(p, .86, 1); cp = tmpV.set(P.x + lerp(-60, -260, u), lerp(8, 160, u), lerp(60, 220, u)); lk = look.set(P.x + lerp(0, 180, u), 0, 0); fov = lerp(34, 40, u); }
  if (camera.aspect < 1) fov = Math.min(75, 2 * Math.atan(Math.tan(fov * Math.PI / 360) / camera.aspect) * 360 / Math.PI);   // tall phone screens: widen the view so the plane stays in frame
  camera.position.copy(cp); camera.lookAt(lk); if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  // shadows follow the plane
  sun.position.copy(P).addScaledVector(sunDir, 900); sun.target.position.copy(P);
  // lens uniforms: sun on screen, motion blur from camera velocity, time
  sunW.copy(camera.position).addScaledVector(sunDir, 10000).project(camera);
  lens.uniforms.uSun.value.set(sunW.x * .5 + .5, sunW.y * .5 + .5); lens.uniforms.uSunVis.value = sunW.z < 1 && Math.abs(sunW.x) < 1.6 && Math.abs(sunW.y) < 1.6 ? 1 : 0;
  const v = new THREE.Vector3().copy(lk).project(camera), v0 = prevLook.clone().project(camera);
  const mv = new THREE.Vector2(v.x - v0.x, v.y - v0.y).multiplyScalar(.5); const camMove = camera.position.distanceTo(prevCam) / Math.max(dt, .001) / 2000;
  lens.uniforms.uVel.value.lerp(new THREE.Vector2(mv.x * 1.5 + Math.sign(mv.x || 1) * Math.min(camMove, .004), mv.y * 1.5), .35).clampLength(0, .012);
  prevCam.copy(camera.position); prevLook.copy(lk);
  lens.uniforms.uTime.value = idle; cloudMat.uniforms.uTime.value = idle;
  // exposure + fog follow altitude (thin, bright air above the clouds; denser haze near the ground)
  renderer.toneMappingExposure = lerp(.55, .8, seg(p, .2, .45)) * lerp(1, .82, seg(p, .86, 1));
  scene.fog.density = lerp(.000035, .00011, seg(p, .25, .45));
  wet.visible = !noWet && camera.position.y < 40 && p > .5;   // the wet-runway mirror only runs when the camera is down at the runway
  treeLOD(tier >= 2 ? 5000 : 9000);
  hud(p, S, wSpeed);
}
const $ = id => document.getElementById(id), hA = $('hudAlt'), hS = $('hudSpd'), hR = $('hudRpm'), hSt = $('hudState'), tl = $('tlFill');
let lastHud = '';
function hud(p, S, w) { if (!hA) return;
  const alt = Math.max(0, Math.round(S.y * 3.28084 / 10) * 10), gs = Math.round(lerp(250, 140, seg(p, 0, .3)) * (p > .72 ? lerp(1, .25, seg(p, .74, 1)) : 1));
  const rpm = Math.round(w * 60 / (2 * Math.PI) / 10) * 10;
  const st = p < .42 ? 'DESCENT · SPINTOUCH OFF' : p < .52 ? 'GEAR DOWN · SYSTEM CHECK' : p < .72 ? 'SPIN-UP · MOTOR ON' : p < .8 ? 'TOUCHDOWN · MOTOR OFF' : 'ROLLOUT · FREEWHEELING';
  const key = alt + '|' + gs + '|' + rpm + '|' + st; if (key === lastHud) return; lastHud = key;
  hA.textContent = alt.toLocaleString('en-GB'); hS.textContent = gs; hR.textContent = rpm.toLocaleString('en-GB'); hSt.textContent = st;
  hR.parentElement.classList.toggle('live', rpm > 0 && p < .8); if (tl) tl.style.transform = `scaleX(${p})`; }

/* ---------- sizing, scroll and loop ---------- */
function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); lens.uniforms.uAspect.value = w / h; { const pr = renderer.getPixelRatio(); lens.uniforms.uTexel.value.set(1 / (w * pr), 1 / (h * pr)); } }
addEventListener('resize', resize); resize();
let target = 0, cur = 0, visible = true;
function progress() { const r = journey.getBoundingClientRect(); return clamp(-r.top / (journey.offsetHeight - innerHeight)); }
new IntersectionObserver(e => { visible = e[0].isIntersecting; }, { rootMargin: '200px' }).observe(journey);   // off screen: stop drawing and hide the canvas
window.__cinema = { THREE, scene, clouds, cloudPass, bloom, lens, renderer, camera, setP: p => { target = cur = p; }, render: (p, dt = 1 / 30) => { frame(p, dt); composer.render(); } };
const fpsLog = []; let tier = 0, lastT0 = performance.now(), noWet = false;
let settle = 0, skip = false, shadowP = -1, shadowTick = 0;
// dynamic resolution: aim for a smooth 60 fps by nudging the render size up or down a little at a time
const DR = { max: renderer.getPixelRatio(), min: Math.min(renderer.getPixelRatio(), .55), cur: renderer.getPixelRatio(), seen: 0 };
function dynRes(ft) { if (++DR.seen < 60 || DR.seen > 420) return; fpsLog.push(ft); if (fpsLog.length < 40) return; fpsLog.sort((a, b) => a - b); const med = fpsLog[fpsLog.length >> 1], p90 = fpsLog[Math.floor(fpsLog.length * .9)]; fpsLog.length = 0;
  let n = DR.cur; if (med > 1 / 52 || p90 > 1 / 36) n = Math.max(DR.min, DR.cur - (med > 1 / 40 ? .15 : .08)); 
  if (Math.abs(n - DR.cur) > .01) { DR.cur = n; DR.seen = 1e9; renderer.setPixelRatio(n); resize(); } }   // one change only: repeated resizes showed as flicker
function loop(now) { const dt = Math.min(.05, (now - lastT) / 1000);
  if (visible && !window.__manual && !window.__hold && !document.hidden) { target = progress();
    lastT = now; cur += (target - cur) * Math.min(1, dt * 6); frame(cur, dt);
    renderer.shadowMap.needsUpdate = Math.abs(cur - shadowP) > 1e-7 || (++shadowTick % 60 === 0); if (renderer.shadowMap.needsUpdate) shadowP = cur;
    composer.render();
    const raw = (now - lastT0) / 1000;
    if (raw < .25) dynRes(raw); }
  else lastT = now;
  lastT0 = now;
  requestAnimationFrame(loop); }
requestAnimationFrame(loop);
try { renderer.compile(scene, camera); frame(0, 1 / 60); composer.render(); } catch (e) {}   // warm up: compile every shader now, not mid-transition
document.documentElement.classList.add('cinema-ready');
window.dispatchEvent(new Event('cinema-ready'));
