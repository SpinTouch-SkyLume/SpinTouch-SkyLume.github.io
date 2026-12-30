/* SpinTouch opening titles: the logo assembles out of light, the globe spins up, then the camera flies into it.
   Twilight atmospheric scattering, procedural cloud sea, GPU particle system, PBR + image-based lighting,
   procedural brushed-metal texture, extruded logo with soft shadow and contact AO, volumetric light shaft,
   emissive + bloom, god rays, anamorphic streak, radial motion blur, colour grading, grain. */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const wrap = document.getElementById('opening');
const root = document.documentElement;
const finish = () => { root.classList.add('opened', 'loaded'); window.__hold = false; window.dispatchEvent(new Event('opening-done')); setTimeout(() => wrap && wrap.remove(), 1400); };
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
// play the opening every time the site is opened from a link; skip it only when coming back to Home from another page of the site
let seen = false; try { const fromSite = !!document.referrer && new URL(document.referrer).origin === location.origin && !/\/(index\.html)?$/.test(new URL(document.referrer).pathname); seen = fromSite && sessionStorage.getItem('st-opened') === '1'; sessionStorage.setItem('st-opened', '1'); } catch (e) {}
if (!wrap || reduce || seen) { if (wrap) wrap.remove(); root.classList.add('opened'); window.__hold = false; window.dispatchEvent(new Event('opening-done')); }
else start().catch(() => finish());

async function start() {
  window.__hold = true;               // the landing film waits underneath
  const canvas = wrap.querySelector('canvas');
  const low = (navigator.hardwareConcurrency || 4) <= 4 && /Mobi|Android/i.test(navigator.userAgent);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, low ? .75 : 1));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.VSMShadowMap;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, .1, 400);
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2, seg = (t, a, b) => ease(clamp((t - a) / (b - a)));
  const easeOut = t => 1 - Math.pow(1 - clamp(t), 4);

  /* ---------- logo image → texture, particle targets, globe texture ---------- */
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = 'logo.svg'; });
  const LW = 10, LH = LW * img.height / img.width;
  const G = { u: 646 / 1200, v: 349 / 764, r: 109 / 1200 };   // the globe inside the logo, in image units
  const GX = (G.u - .5) * LW, GY = (.5 - G.v) * LH, GR = G.r * LW;
  const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0);
  const data = cx.getImageData(0, 0, cv.width, cv.height).data;
  // logo without the globe disc (the globe becomes a real sphere)
  const cut = document.createElement('canvas'); cut.width = cv.width; cut.height = cv.height; const cc = cut.getContext('2d'); cc.drawImage(img, 0, 0);
  cc.globalCompositeOperation = 'destination-out'; cc.beginPath(); cc.arc(G.u * cv.width, G.v * cv.height, G.r * cv.width + 2.5, 0, 7); cc.fill();
  const logoTex = new THREE.CanvasTexture(cut); logoTex.colorSpace = THREE.SRGBColorSpace; logoTex.anisotropy = 8;

  /* ---------- atmosphere: twilight scattering sky + procedural cloud sea (one background shader) ---------- */
  const sunDir = new THREE.Vector3(.04, .03, -1).normalize();
  const NOISE = `float h13(vec3 p){ p = fract(p*.1031); p += dot(p, p.zyx + 31.32); return fract((p.x+p.y)*p.z); }
    float vn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f);
      return mix(mix(mix(h13(i), h13(i+vec3(1,0,0)), f.x), mix(h13(i+vec3(0,1,0)), h13(i+vec3(1,1,0)), f.x), f.y),
                 mix(mix(h13(i+vec3(0,0,1)), h13(i+vec3(1,0,1)), f.x), mix(h13(i+vec3(0,1,1)), h13(i+vec3(1,1,1)), f.x), f.y), f.z); }
    float fbm(vec3 p){ float a = .5, s = 0.; for (int i = 0; i < 5; i++){ s += a*vn(p); p = p*2.02 + 7.1; a *= .5; } return s; }`;
  const skyMat = new THREE.ShaderMaterial({ depthWrite: false, side: THREE.BackSide, uniforms: { uSun: { value: sunDir }, uT: { value: 0 }, uGlow: { value: 0 } },
    vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); gl_Position = (projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.)).xyww; }`,
    fragmentShader: `varying vec3 vD; uniform vec3 uSun; uniform float uT, uGlow; ${NOISE}
      vec3 sky(vec3 d){ float mu = dot(d, uSun); float h = max(d.y, -.02);
        vec3 betaR = vec3(5.8, 13.5, 33.1) * .05; float ray = .75 * (1. + mu*mu);
        float g = .82; float mie = (1.-g*g) / pow(1. + g*g - 2.*g*mu, 1.5) * .02;
        vec3 ext = exp(-betaR * (1.2 / (h + .08)));            // long path at the horizon reddens the light
        vec3 c = (betaR * ray * .06) * (1. - ext) * 3.2 + vec3(1., .55, .25) * mie * (1. - exp(-1. / (h + .15))) * 1.6;
        c += vec3(.012, .02, .045) * smoothstep(.0, .6, h);   // deep blue overhead
        return c * .28; }
      void main(){ vec3 d = normalize(vD); vec3 col = sky(d);
        // sea of cloud tops below the horizon, lit from the low sun
        if (d.y < 0.) { float t = -.6 / d.y; vec2 p = d.xz * t; float dist = t;
          float n = fbm(vec3(p * .9 + vec2(uT * .02, uT * .05), uT * .03)); float n2 = fbm(vec3(p * 3. - uT * .04, 2.));
          float dens = smoothstep(.35, .75, n * .8 + n2 * .3);
          float lit = pow(clamp(dot(normalize(vec3(p.x, 0., p.y) * -1.), vec3(uSun.x, 0., uSun.z)) * .5 + .5, 0., 1.), 3.);
          vec3 cl = mix(vec3(.012, .016, .026), vec3(.5, .22, .1), lit * (.35 + .65 * n2)) * (.4 + .8 * dens);
          float fog = 1. - exp(-dist * .045); col = mix(cl * mix(.55, 1., dens), col, fog); }
        float sun = smoothstep(.9994, .9999, dot(d, uSun)); col += vec3(4., 2.1, 1.) * sun * (1. + uGlow * 1.5);
        col += vec3(1., .45, .18) * (pow(max(dot(d, uSun), 0.), 300.) * .6 + pow(max(dot(d, uSun), 0.), 30.) * .05) * (.4 + uGlow * 1.2);
        gl_FragColor = vec4(col, 1.); }` });
  const skyM = new THREE.Mesh(new THREE.SphereGeometry(200, 48, 24), skyMat); skyM.renderOrder = -1; skyM.frustumCulled = false; scene.add(skyM);

  // image-based lighting: a warm twilight environment baked from a simple gradient room
  const pm = new THREE.PMREMGenerator(renderer);
  { const env = new THREE.Scene(); const g = new THREE.SphereGeometry(10, 32, 16);
    const m = new THREE.ShaderMaterial({ side: THREE.BackSide, vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
      fragmentShader: `varying vec3 vP; void main(){ float y = vP.y; vec3 c = mix(vec3(.04,.03,.04), vec3(.10,.13,.22), smoothstep(-.2, .8, y));
        c += vec3(2.4, 1.1, .45) * pow(max(dot(vP, normalize(vec3(.3, .15, -1.))), 0.), 8.);
        c += vec3(.9, .95, 1.1) * pow(max(dot(vP, normalize(vec3(-.6, .7, .8))), 0.), 24.) * 1.4; gl_FragColor = vec4(c, 1.); }` });
    env.add(new THREE.Mesh(g, m)); scene.environment = pm.fromScene(env, .02).texture; }

  /* ---------- lights ---------- */
  const key = new THREE.DirectionalLight(0xffd2a8, 2.2); key.position.set(-6, 7, 12); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.radius = 10; key.shadow.blurSamples = 16;
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 6, bottom: -6, near: 1, far: 40 }); scene.add(key);
  const rim = new THREE.DirectionalLight(0xff8a3c, 3); rim.position.set(2, 1, -10); scene.add(rim);
  const sweep = new THREE.PointLight(0xfff1dd, 0, 14, 1.6); scene.add(sweep);

  /* ---------- the logo: brushed copper, extruded in layers, soft shadow on a backing card ---------- */
  const logo = new THREE.Group(); scene.add(logo);
  const brushed = (() => { const c = document.createElement('canvas'); c.width = c.height = 512; const g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 2600; i++) { const y = Math.random() * 512, v = 100 + Math.random() * 60 | 0; g.strokeStyle = `rgba(${v},${v},${v},.35)`; g.lineWidth = Math.random() * 1.4; g.beginPath(); g.moveTo(0, y); g.lineTo(512, y + (Math.random() - .5) * 6); g.stroke(); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(3, 3); return t; })();
  const face = new THREE.MeshPhysicalMaterial({ map: logoTex, color: 0xffffff, metalness: .5, roughness: .34, roughnessMap: brushed, clearcoat: .6, clearcoatRoughness: .2, alphaTest: .5,
    emissive: 0xfd5901, emissiveMap: logoTex, emissiveIntensity: 0, transparent: true, opacity: 0, envMapIntensity: 1.3 });
  const plate = new THREE.PlaneGeometry(LW, LH);
  const faceMesh = new THREE.Mesh(plate, face); faceMesh.castShadow = true; faceMesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: logoTex, alphaTest: .5 }); logo.add(faceMesh);
  const layers = [];
  for (let i = 1; i <= 10; i++) { const k = i / 10;
    const m = new THREE.MeshStandardMaterial({ map: logoTex, color: new THREE.Color().setRGB(.55 - k * .35, .28 - k * .19, .12 - k * .09), metalness: .6, roughness: .5, alphaTest: .5, transparent: true, opacity: 0 });
    const l = new THREE.Mesh(plate, m); l.position.z = -i * .022; logo.add(l); layers.push(l); }
  // the backing card only exists to catch a soft shadow, it fades away before the fly-through
  const card = new THREE.Mesh(new THREE.PlaneGeometry(40, 26), new THREE.ShadowMaterial({ opacity: 0, transparent: true })); card.position.z = -1.6; card.receiveShadow = true; scene.add(card);

  /* ---------- the globe: a real sphere, procedural continents everywhere except the face the logo shows ---------- */
  const globeTex = (() => { const W = 1024, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'); const out = g.createImageData(W, H);
    const hash = (x, y) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
    const vnz = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
      return lerp(lerp(hash(xi, yi), hash(xi + 1, yi), u), lerp(hash(xi, yi + 1), hash(xi + 1, yi + 1), u), v); };
    const fb = (x, y) => { let a = .5, s = 0; for (let i = 0; i < 5; i++) { s += a * vnz(x, y); x *= 2.1; y *= 2.1; a *= .5; } return s; };
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const lon = (i / W - .25) * Math.PI * 2, lat = (.5 - j / H) * Math.PI;
      let land; const fx = Math.cos(lat) * Math.sin(lon), fy = Math.sin(lat), front = Math.cos(lat) * Math.cos(lon);
      const proc = fb(Math.cos(lon) * 2.2 + 9, Math.sin(lon) * 2.2 + lat * 1.6) > .52;
      if (front > .05) { const px = Math.round((G.u + fx * G.r) * cv.width), py = Math.round((G.v - fy * G.r * cv.width / cv.height) * cv.height);
        const a = data[(py * cv.width + px) * 4 + 3]; const mine = a < 128; const blend = clamp((front - .05) / .25); land = blend > .5 ? mine : proc; }
      else land = proc;
      const o = (j * W + i) * 4; if (land) { out.data[o] = 26; out.data[o + 1] = 20; out.data[o + 2] = 18; } else { out.data[o] = 205; out.data[o + 1] = 106; out.data[o + 2] = 32; } out.data[o + 3] = 255; }
    g.putImageData(out, 0, 0); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; })();
  const globeMat = new THREE.MeshPhysicalMaterial({ map: globeTex, roughness: .42, metalness: .35, clearcoat: .8, clearcoatRoughness: .25, emissive: 0xff6a10, emissiveMap: globeTex, emissiveIntensity: 0, sheen: .4, sheenColor: new THREE.Color(1, .6, .3) });
  const globe = new THREE.Mesh(new THREE.SphereGeometry(GR, 96, 64), globeMat); globe.position.set(GX, GY, .02); globe.castShadow = true; logo.add(globe);
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(GR * 1.12, 64, 32), new THREE.ShaderMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.BackSide, uniforms: { uI: { value: 0 } },
    vertexShader: `varying vec3 vN, vV; void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform float uI; varying vec3 vN, vV; void main(){ float f = pow(1. - abs(dot(vN, vV)), 3.); gl_FragColor = vec4(vec3(1., .5, .18) * f * uI * 3., 1.); }` }));
  atmo.position.copy(globe.position); logo.add(atmo);

  /* ---------- GPU particle system: every particle is a pixel of the logo, flying in along the swoosh ---------- */
  const pts = [], step = low ? 4 : 2;
  for (let y = 0; y < cv.height; y += step) for (let x = 0; x < cv.width; x += step) if (data[(y * cv.width + x) * 4 + 3] > 140) pts.push([(x / cv.width - .5) * LW, (.5 - y / cv.height) * LH]);
  const N = pts.length, tgt = new Float32Array(N * 3), seed = new Float32Array(N * 4), R = Math.random;
  pts.forEach((p, i) => { tgt.set([p[0], p[1], (R() - .5) * .04], i * 3); const along = clamp((p[0] / LW + .5) * .7 + (p[1] / LH + .5) * .3); seed.set([R(), R(), R(), along], i * 4); });
  const pg = new THREE.BufferGeometry(); pg.setAttribute('position', new THREE.BufferAttribute(tgt, 3)); pg.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
  const pMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uT: { value: 0 }, uBurst: { value: 0 }, uFade: { value: 1 }, uSize: { value: 30 } },
    vertexShader: `attribute vec4 seed; uniform float uT, uBurst, uFade, uSize; varying float vA, vHot;
      vec3 curl(vec3 p){ return vec3(sin(p.y*1.7+uT*.9)+cos(p.z*1.3), sin(p.z*1.9-uT*.7)+cos(p.x*1.1), sin(p.x*1.5+uT*.5)+cos(p.y*1.2)); }
      void main(){ float arrive = .55 + seed.w * 1.7 + seed.x * .35; float k = clamp((uT - arrive + 1.25) / 1.25, 0., 1.); float e = 1. - pow(1. - k, 4.);
        // start far out along the swoosh direction, spiralling in
        float a = seed.y * 6.283; vec3 start = position + vec3(-14. + seed.w * 6., -7. + seed.w * 2., 6. + seed.z * 10.) + vec3(cos(a), sin(a), 0.) * (3. + seed.z * 5.);
        vec3 p = mix(start, position, e) + curl(position * .6 + seed.xyz * 4.) * (1. - e) * 1.8;
        // the burst: everything streams past the camera
        p += (vec3(position.xy * .35, 2.5) + curl(position + 3.) * .6) * uBurst * uBurst * (8. + seed.z * 12.);
        vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv;
        gl_PointSize = uSize * (.55 + seed.z * .9) * (1. + (1. - e) * 1.5 + uBurst * 3.) / -mv.z;
        vA = smoothstep(0., .15, k) * uFade * (.55 + .45 * seed.x); vHot = 1. - e; }`,
    fragmentShader: `varying float vA, vHot; void main(){ vec2 c = gl_PointCoord - .5; float d = dot(c, c); if (d > .25) discard;
      float a = smoothstep(.25, .0, d) * vA; gl_FragColor = vec4(mix(vec3(1., .42, .08), vec3(1., .85, .6), vHot) * (2.2 + vHot * 3.) * a, a); }` });
  const particles = new THREE.Points(pg, pMat); particles.frustumCulled = false; logo.add(particles);

  // atmospheric dust drifting through the light shaft
  const ND = low ? 600 : 1800, dg = new THREE.BufferGeometry(), dp = new Float32Array(ND * 3); for (let i = 0; i < ND; i++) dp.set([(R() - .5) * 30, (R() - .5) * 16, (R() - .5) * 20 - 2], i * 3);
  dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
  const dMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uT: { value: 0 }, uI: { value: 0 } },
    vertexShader: `uniform float uT; varying float vB; void main(){ vec3 p = position; p.x += sin(uT * .2 + p.y) * .6 + uT * .25; p.y += sin(uT * .3 + p.x * .5) * .4;
      vec4 mv = modelViewMatrix * vec4(p, 1.); gl_Position = projectionMatrix * mv; gl_PointSize = 22. / -mv.z;
      vB = exp(-pow(length(p.xy - vec2(1., .6)) / 5., 2.)); }`,
    fragmentShader: `uniform float uI; varying float vB; void main(){ vec2 c = gl_PointCoord - .5; float d = dot(c, c); if (d > .25) discard; gl_FragColor = vec4(vec3(1., .75, .5) * (.15 + vB * 1.2) * uI * smoothstep(.25, 0., d), 1.); }` });
  scene.add(new THREE.Points(dg, dMat));

  // volumetric light shaft from the sun behind the globe, raking towards the camera
  const shaftMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, uniforms: { uI: { value: 0 }, uT: { value: 0 } },
    vertexShader: `varying vec2 vUv; varying vec3 vN, vV; void main(){ vUv = uv; vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform float uI, uT; varying vec2 vUv; varying vec3 vN, vV; float h(float x){ return fract(sin(x)*43758.5); }
      void main(){ float stripes = .6 + .4 * sin(vUv.x * 40. + uT * .3) * sin(vUv.x * 17. - uT * .2); float f = pow(abs(dot(vN, vV)), 2.) * pow(1. - vUv.y, 1.6) * vUv.y * 4.;
        gl_FragColor = vec4(vec3(1., .62, .3) * f * stripes * uI * .35, 1.); }` });
  const shaftG = new THREE.ConeGeometry(9, 40, 48, 1, true); shaftG.translate(0, -20, 0); shaftG.rotateX(-Math.PI / 2);
  const shaft = new THREE.Mesh(shaftG, shaftMat); shaft.position.set(GX, GY, -24); scene.add(shaft);

  /* ---------- post: bloom, then one lens pass (god rays, streak, zoom blur, aberration, grade, grain) ---------- */
  const composer = new EffectComposer(renderer); composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), .65, .6, 1.1); composer.addPass(bloom);
  const lens = new ShaderPass({ uniforms: { tDiffuse: { value: null }, uC: { value: new THREE.Vector2(.5, .5) }, uRays: { value: 0 }, uZoom: { value: 0 }, uT: { value: 0 }, uAspect: { value: 1 }, uFlash: { value: 0 } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tDiffuse; uniform vec2 uC; uniform float uRays, uZoom, uT, uAspect, uFlash; varying vec2 vUv;
      float lum(vec3 c){ return dot(c, vec3(.2126,.7152,.0722)); } float h12(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233))) * 43758.5453); }
      void main(){ vec2 uv = vUv; vec2 dir = uv - uC; vec3 col = vec3(0.);
        // radial motion blur for the fly-through
        if (uZoom > .001) { for (int i = 0; i < 12; i++) { float s = 1. - uZoom * float(i) / 11. * .35; col += texture2D(tDiffuse, uC + dir * s).rgb; } col /= 12.; } else col = texture2D(tDiffuse, uv).rgb;
        // chromatic aberration
        float ca = dot(dir, dir) * (.01 + uZoom * .05); col.r = mix(col.r, texture2D(tDiffuse, uv + dir * ca).r, .8); col.b = mix(col.b, texture2D(tDiffuse, uv - dir * ca).b, .8);
        // god rays from the globe
        vec2 d = dir / 32. * .95; vec2 c = uv - d * h12(uv * 731.); float ill = 1.; vec3 gr = vec3(0.);
        for (int i = 0; i < 32; i++) { c -= d; vec3 s = texture2D(tDiffuse, c).rgb; gr += min(s * max(lum(s) - 1., 0.), vec3(2.)) * ill; ill *= .93; }
        col += gr * .1 * uRays;
        // anamorphic streak
        vec3 st = vec3(0.); for (int i = -8; i <= 8; i++) { vec3 s = texture2D(tDiffuse, uv + vec2(float(i) * .024 / uAspect * 1.5, 0.)).rgb; st += min(s * max(lum(s) - 3., 0.), vec3(3.)) * exp(-abs(float(i)) * .44); }
        st *= 2.;
        col += st * vec3(1., .55, .25) * .02;
        // colour grade: lift / gamma / gain, teal shadows and amber highlights, a touch of contrast
        float L = lum(col); col = mix(col, col * vec3(.82, 1.02, 1.12), (1. - smoothstep(0., .35, L)) * .5); col = mix(col, col * vec3(1.1, 1., .86), smoothstep(.4, 1.2, L) * .4);
        col = pow(max(col, 0.), vec3(.96)); col = (col - .5) * 1.06 + .5 + vec3(.004, .006, .012);
        col = mix(vec3(lum(col)), col, 1.08);
        col += vec3(1., .82, .6) * uFlash;
        vec2 cc = uv - .5; col *= mix(1., smoothstep(1.1, .2, length(cc * vec2(uAspect * .85, 1.))), .7);
        col += (h12(uv * 900.) - .5) * .008;   // fixed, faint grain: a grain that changes every frame read as flicker
        gl_FragColor = vec4(col, 1.); }` });
  composer.addPass(lens); composer.addPass(new OutputPass());

  function resize() { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); composer.setPixelRatio(renderer.getPixelRatio()); composer.setSize(w, h); camera.aspect = w / h;
    camera.updateProjectionMatrix(); lens.uniforms.uAspect.value = w / h; pMat.uniforms.uSize.value = 26 * h / 800 * renderer.getPixelRatio(); }
  addEventListener('resize', resize); resize();

  /* ---------- the timeline ---------- */
  const titles = wrap.querySelectorAll('[data-at]'); const END = 7.2;
  const tmp = new THREE.Vector3(); let t = 0, last = performance.now(), skipping = false, done = false;
  const skip = () => { if (!skipping && t < 5.6) { skipping = true; t = Math.max(t, 5.6); } };
  wrap.querySelector('.op-skip').addEventListener('click', skip);
  addEventListener('keydown', e => { if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') skip(); });
  addEventListener('wheel', skip, { passive: true }); addEventListener('touchmove', skip, { passive: true });
  wrap.classList.add('on');
  window.__op = { draw: tt => { t = tt; draw(); }, shaft, bloom, lens, skyMat, particles, scene };
  function frame(now) { if (done || window.__opTest) return; const dt = Math.min(.05, (now - last) / 1000); last = now; t += dt * (skipping ? 1.6 : 1);
    draw(); if (t >= END) { done = true; finish(); renderer.dispose(); return; } requestAnimationFrame(frame); }
  function draw() {
    // camera: slow dolly with parallax that shows the logo's depth, then a fly into the globe
    const fly = seg(t, 5.6, 6.9);
    const camZ = lerp(lerp(26, 17.5, easeOut(t / 5.4)), 1.25, fly), camX = lerp(lerp(-3.2, .2, ease(clamp(t / 5.4))), GX, fly), camY = lerp(lerp(-1.4, .1, ease(clamp(t / 5.4))), GY, fly);
    camera.position.set(camX, camY, camZ); camera.lookAt(tmp.set(lerp(0, GX, fly), lerp(0, GY, fly), 0)); { const f0 = lerp(30, 52, fly); camera.fov = camera.aspect < 1.2 ? Math.min(80, 2 * Math.atan(Math.tan(f0 * Math.PI / 360) * 1.2 / camera.aspect) * 360 / Math.PI) : f0; } camera.updateProjectionMatrix();   // tall screens: widen so the whole logo fits
    // assembly
    pMat.uniforms.uT.value = t; const solid = seg(t, 2.9, 3.7);
    pMat.uniforms.uFade.value = lerp(1, .12, solid) * (1 - seg(t, 6.3, 6.9)) + seg(t, 5.55, 5.7) * (1 - seg(t, 6.3, 6.9)) * .9;
    pMat.uniforms.uBurst.value = seg(t, 5.55, 6.9);
    const show = solid * (1 - seg(t, 5.5, 5.9)); face.opacity = show; layers.forEach(l => l.material.opacity = show);
    face.emissiveIntensity = .22 + (1 - solid) * 2 + Math.max(0, 1 - Math.abs(t - 3.3) * 2) * 1.1;
    card.material.opacity = .45 * solid * (1 - seg(t, 5, 5.6));
    // globe spins up (SpinTouch!) and settles exactly on the logo's face
    const gs = easeOut((t - 1.8) / 1.1); globe.scale.setScalar(Math.max(.001, gs)); atmo.scale.setScalar(Math.max(.001, gs));
    globe.rotation.y = -Math.PI * 2 * 1.5 * (1 - easeOut((t - 1.4) / 2.6)); globe.rotation.x = .25 * (1 - easeOut((t - 1.4) / 2.6));
    globeMat.emissiveIntensity = .25 + Math.max(0, 1 - Math.abs(t - 3.4)) * .9 + fly * 6; atmo.material.uniforms.uI.value = .4 + seg(t, 3, 4) * .8 + fly * 3;
    // light: a sweep across the copper, the sun flaring behind the globe, the shaft and dust
    sweep.intensity = 60 * Math.sin(clamp((t - 3.4) / 1.5) * Math.PI); sweep.position.set(lerp(-7, 7, clamp((t - 3.4) / 1.5)), 2.2, 3.2);
    skyMat.uniforms.uT.value = t; skyMat.uniforms.uGlow.value = seg(t, 2.8, 4.2) + fly * 2;
    shaftMat.uniforms.uI.value = seg(t, .3, 2.5) * (1 - fly); shaftMat.uniforms.uT.value = t; dMat.uniforms.uT.value = t; dMat.uniforms.uI.value = seg(t, 0, 1.5) * (1 - fly);
    tmp.set(GX, GY, 0).project(camera); lens.uniforms.uC.value.set(tmp.x * .5 + .5, tmp.y * .5 + .5);
    lens.uniforms.uRays.value = .35 + seg(t, 3, 4.2) * .9 - seg(t, 4.6, 5.4) * .5 + fly * 1.5; lens.uniforms.uZoom.value = fly; lens.uniforms.uT.value = t;
    lens.uniforms.uFlash.value = seg(t, 6.4, 6.9) * .9 * (1 - seg(t, 6.9, 7.2));
    renderer.toneMappingExposure = lerp(.35, 1, seg(t, 0, .9)) * (1 + fly * .4);
    titles.forEach(el => { const a = +el.dataset.at, b = +el.dataset.to; const o = Math.min(seg(t, a, a + .6), 1 - seg(t, b - .6, b)); el.style.opacity = o; el.style.transform = `translateY(${(1 - seg(t, a, a + 1)) * 14}px)`; el.style.letterSpacing = el.classList.contains('op-pre') ? `${.5 + seg(t, a, b) * .25}em` : ''; });
    if (t > 6.6 && !root.classList.contains('opening-out')) { root.classList.add('opening-out'); window.__hold = false; window.dispatchEvent(new Event('opening-out')); }
    composer.render(); }
  // wait for the landing film to finish building so the opening never stutters
  const go = () => { root.classList.add('loaded'); try { renderer.compile(scene, camera); } catch (e) {} t = 0; draw(); wrap.classList.add('live'); last = performance.now(); requestAnimationFrame(frame); };
  if (document.getElementById('cinema') && !root.classList.contains('cinema-ready')) { let started = false; const g2 = () => { if (!started) { started = true; go(); } }; addEventListener('cinema-ready', g2, { once: true }); setTimeout(g2, 4000); }
  else go();
}
