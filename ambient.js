/* Page-head skies for the inner pages. One full-screen shader, drawn at reduced resolution:
   atmospheric scattering, fractal terrain in aerial perspective, ray-marched volumetric clouds with
   crepuscular light shafts, a GPU dust particle system, emissive airport lights, colour grade and grain.
   Each page gets its own time of day (data-sky on the page-head). Mouse and scroll move the camera. */
import * as THREE from 'three';

const head = document.querySelector('.page-head');
if (head && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  try { init(); } catch (e) { /* the CSS gradient stays as a fallback */ }
}

function init() {
  const P = { golden: [5, 0, 1, [.10, .19, .36], [1.0, .58, .30], [1.7, .95, .45]], blue: [-3, 1, 1, [.035, .06, .15], [.50, .28, .36], [.75, .32, .25]],
    dawn: [3, 2, 1, [.11, .17, .31], [.95, .55, .52], [1.5, .85, .62]], night: [-14, 3, 1, [.008, .012, .03], [.05, .065, .11], [.12, .14, .22]] };
  const preset = P[head.dataset.sky] || P.golden;
  const canvas = document.createElement('canvas'); canvas.className = 'head-sky'; head.prepend(canvas);
  head.classList.add('has-sky');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  const SCALE = .5; renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5) * SCALE);
  const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const el = preset[0] * Math.PI / 180, az = .35;
  const uni = { uRes: { value: new THREE.Vector2() }, uT: { value: 0 }, uSun: { value: new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)) },
    uMode: { value: preset[1] }, uExp: { value: preset[2] }, uZen: { value: new THREE.Vector3(...preset[3]) }, uHor: { value: new THREE.Vector3(...preset[4]) }, uSunC: { value: new THREE.Vector3(...preset[5]) }, uLook: { value: new THREE.Vector2() }, uScroll: { value: 0 } };
  const mat = new THREE.ShaderMaterial({ uniforms: uni, vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }`,
    fragmentShader: `precision highp float; varying vec2 vUv; uniform vec2 uRes, uLook; uniform float uT, uMode, uExp, uScroll; uniform vec3 uSun, uZen, uHor, uSunC;
    float h12(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float h13(vec3 p){ p = fract(p*.1031); p += dot(p, p.zyx + 31.32); return fract((p.x+p.y)*p.z); }
    float vn(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f);
      return mix(mix(mix(h13(i), h13(i+vec3(1,0,0)), f.x), mix(h13(i+vec3(0,1,0)), h13(i+vec3(1,1,0)), f.x), f.y),
                 mix(mix(h13(i+vec3(0,0,1)), h13(i+vec3(1,0,1)), f.x), mix(h13(i+vec3(0,1,1)), h13(i+vec3(1,1,1)), f.x), f.y), f.z); }
    float fbm(vec3 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++){ s += a*vn(p); p = p*2.03 + 7.1; a *= .5; } return s; }
    float n1(float x){ float i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(h12(vec2(i, 1.)), h12(vec2(i + 1., 1.)), f); }
    float ridge(float x, float s){ float a = .5, r = 0.; for (int i = 0; i < 6; i++){ float n = 1. - abs(n1(x + s) * 2. - 1.); r += a * n * n; x *= 2.07; a *= .5; } return r; }
    vec3 sky(vec3 d){ float mu = dot(d, uSun); float h = max(d.y, 0.);
      vec3 c = mix(uHor, uZen, pow(smoothstep(0., .6, h), .55));                        // Rayleigh: blue overhead, long red path at the horizon
      float g = .76; float mie = (1.-g*g) / pow(1. + g*g - 2.*g*mu, 1.5);                  // Mie forward scattering around the sun
      c += uSunC * mie * .035 * exp(-h * 3.);
      c += uSunC * pow(max(mu, 0.), 12.) * .25 * exp(-h * 4.);
      if (uMode > 2.5) c += step(.9965, h12(floor(d.xy * 380.))) * smoothstep(.05, .4, d.y) * .9;   // stars
      return c; }
    float cloudD(vec3 p){ float h = (p.y - 2.2) / 1.1; if (h < 0. || h > 1.) return 0.; float s = smoothstep(0., .3, h) * smoothstep(1., .5, h);
      float b = fbm(p * .35 + vec3(uT * .03 + uScroll * .6, 0., uT * .01)); return clamp((b - .55) * 3., 0., 1.) * s; }
    void main(){ vec2 uv = (gl_FragCoord.xy / uRes) * 2. - 1.; uv.x *= uRes.x / uRes.y;
      float yaw = uLook.x * .08 + sin(uT * .05) * .02, pitch = .06 + uLook.y * .04 + uScroll * .25;
      vec3 f = normalize(vec3(sin(yaw), sin(pitch), -cos(yaw))), r = normalize(cross(f, vec3(0, 1, 0))), u = cross(r, f);
      vec3 d = normalize(f + uv.x * r * .55 + uv.y * u * .55), ro = vec3(0., .8, uT * .05);
      vec3 col = sky(d);
      float sunDisk = smoothstep(.9993, .9998, dot(d, uSun)); col += uSunC * 4. * sunDisk * smoothstep(-.03, .02, uSun.y);
      // volumetric cloud layer with light shafts through the gaps
      float T = 1.; vec3 acc = vec3(0.); vec3 sunCol = uSunC;
      if (d.y > .01) { float t0 = (2.2 - ro.y) / d.y, t1 = (3.3 - ro.y) / d.y; float stp = (t1 - t0) / 18.; float t = t0 + stp * h12(gl_FragCoord.xy + fract(uT));
        for (int i = 0; i < 18; i++) { vec3 p = ro + d * t; float dn = cloudD(p);
          if (dn > .01) { float ls = cloudD(p + uSun * .35) + cloudD(p + uSun * .8); float lt = exp(-ls * 2.2); float hh = (p.y - 2.2) / 1.1;
            vec3 lc = sunCol * lt * (.5 + 2. * pow(max(dot(d, uSun), 0.), 5.)) + uZen * (1. + hh) * 1.3 + uHor * .25;
            float a = 1. - exp(-dn * stp * 1.7); acc += T * a * lc; T *= 1. - a; }
          t += stp; if (T < .03) break; }
        float far = 1. - exp(-t0 * .045); acc = mix(acc, col * (1. - T), far); T = mix(T, 1., far); }
      col = col * T + acc;
      // crepuscular rays: in-scattering along the view ray, shadowed by the cloud layer
      float shafts = 0.; for (int i = 0; i < 10; i++) { vec3 p = ro + d * (1. + float(i) * 1.4); vec3 q = p + uSun * max((2.6 - p.y) / max(uSun.y, .04), 0.); shafts += exp(-cloudD(q) * 3.); }
      col += sunCol * shafts / 10. * pow(max(dot(d, uSun), 0.), 4.) * .22 * smoothstep(-.06, .05, uSun.y);
      // the valley floor below the horizon, lost in haze towards the distance
      if (d.y < 0.) { vec3 haze = sky(normalize(vec3(d.x, .015, d.z))); col = mix(uZen * .18 + uSunC * .01, haze * .8, exp(d.y * 14.)); }
      // three ranges of fractal mountains, fading into the air with distance
      float az = atan(d.x, -d.z);
      for (int k = 0; k < 3; k++) { float fk = float(k); float hgt = .02 + (.13 - fk * .035) * ridge(az * (2.2 + fk * 1.3) + uLook.x * (.05 + fk * .04), fk * 13.1) - .03;
        if (d.y < hgt) { float dist = 3. - fk; vec3 haze = sky(normalize(vec3(d.x, .015, d.z))); vec3 rock = uZen * .25 + uSunC * .015;
          col = mix(rock, haze, clamp(dist * .2 - .05, 0., .9)); }
      }
      // airport lights on the ground at night and blue hour
      if (d.y < 0. && uMode > .5) { vec2 g = d.xz / -d.y; vec2 cell = floor(g * vec2(3., 1.)); float lr = h12(cell); vec2 lp = fract(g * vec2(3., 1.)) - .5;
        float l = smoothstep(.12, .0, length(lp * vec2(1., 3.))) * step(.82, lr) * (.5 + .5 * sin(uT * 2. + lr * 40.));
        col += vec3(1., .7, .4) * l * 1.5 * (uMode > 2.5 ? 1. : .4); }
      col *= uExp;
      // grade (teal shadows, warm highlights), filmic curve, vignette, grain
      float L = dot(col, vec3(.2126, .7152, .0722)); col = mix(col, col * vec3(.8, 1.02, 1.15), (1. - smoothstep(0., .25, L)) * .5); col = mix(col, col * vec3(1.1, 1., .86), smoothstep(.3, 1.2, L) * .4);
      col = col * (2.51 * col + .03) / (col * (2.43 * col + .59) + .14);
      col = pow(clamp(col, 0., 1.), vec3(1. / 2.2));
      vec2 q = vUv - .5; col *= 1. - dot(q, q) * .9;
      col += (h12(gl_FragCoord.xy + fract(uT * 7.) * 100.) - .5) * .03;
      gl_FragColor = vec4(col, 1.); }` });
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));

  // dust particles drifting in front of the sky, lit from the sun side
  const N = 260, g = new THREE.BufferGeometry(), p = new Float32Array(N * 3); for (let i = 0; i < N; i++) p.set([Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random()], i * 3);
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const dust = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthTest: false, blending: THREE.AdditiveBlending, uniforms: uni,
    vertexShader: `uniform float uT, uScroll; uniform vec2 uLook; varying float vA; void main(){ vec3 q = position; q.x = fract((q.x + 1.) * .5 + uT * .006 * (.4 + q.z) + uLook.x * .02 * q.z) * 2. - 1.;
      q.y = fract((q.y + 1.) * .5 + sin(uT * .2 + q.x * 3.) * .01 - uScroll * q.z * .5) * 2. - 1.; gl_Position = vec4(q.xy, 0., 1.); gl_PointSize = .8 + q.z * 1.8; vA = .15 + q.z * .35; }`,
    fragmentShader: `varying float vA; void main(){ vec2 c = gl_PointCoord - .5; float d = dot(c, c); if (d > .25) discard; gl_FragColor = vec4(vec3(1., .85, .65) * smoothstep(.25, 0., d) * vA * .6, 1.); }` }));
  scene.add(dust);

  const mouse = new THREE.Vector2(); let visible = true, t0 = performance.now();
  addEventListener('pointermove', e => mouse.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight * 2 - 1)));
  new IntersectionObserver(e => visible = e[0].isIntersecting).observe(head);
  function resize() { const w = head.clientWidth, h = head.clientHeight; renderer.setSize(w, h, false); renderer.getDrawingBufferSize(uni.uRes.value); }
  addEventListener('resize', resize); resize();
  function loop(now) { requestAnimationFrame(loop); if (!visible) return;
    uni.uT.value = (now - t0) / 1000; uni.uLook.value.lerp(mouse, .04);
    uni.uScroll.value = Math.min(1, Math.max(0, scrollY / head.clientHeight)); renderer.render(scene, cam); }
  requestAnimationFrame(loop);
}
