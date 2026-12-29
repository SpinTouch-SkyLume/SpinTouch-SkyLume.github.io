/* Loads the aircraft and tyre meshes used by the landing film and the simulator.
   A320neo body: model downloaded from Printables, rescaled to the real 37.57 m length and given a simple SkyLume livery.
   Tyres: "Landing Gears For RC Planes" by SofianeRC (Printables), CC BY 4.0, rescaled to A320 main (46x17R20)
   and nose (30x8.8R15) tyre sizes. The file is built from the two STL files in img/ and gzip-compressed. */
import { toCreasedNormals, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const srgb = c => c.map(x => Math.pow(x / 255, 2.2));
const WHITE = srgb([242, 244, 245]), GREY = srgb([196, 202, 206]), TEAL = srgb([0, 128, 131]), DARK = srgb([22, 30, 34]);
function livery(X, Y, Z) { const aZ = Math.abs(Z);
  if (X < -13.2 && Y > 2.15 && aZ < .7) return TEAL;                          // fin
  if (aZ > 16.6 && Y > .25) return TEAL;                                       // sharklets
  if (X > 15.9 && X < 17.7 && Y > .55 && Y < 1.3 && aZ < 1.6) return DARK;     // cockpit windows
  const band = aZ > 4.2 && aZ < 7.6 && X > -1;                                  // engines stay white
  if (aZ > 2.15 && Y > (band ? -1.25 : -1.4)) return GREY;                     // wings and tailplane
  return WHITE; }

let cache = null;
export function loadModels(THREE) {
  if (cache) return cache;
  cache = (async () => {
    const res = await fetch('img/a320.bin?v=4');
    if (!res.ok || typeof DecompressionStream === 'undefined') throw new Error('model ' + res.status);
    const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const dv = new DataView(buf); let o = 4; const nV = dv.getUint32(o, true); o += 4;
    const mn = [0, 1, 2].map(i => dv.getFloat32(o + i * 4, true)), mx = [0, 1, 2].map(i => dv.getFloat32(o + 12 + i * 4, true)); o += 28;
    const q = new Uint16Array(buf, o, nV * 3); o = Math.ceil((o + nV * 6) / 4) * 4;
    const nI = dv.getUint32(o, true); o += 4; const idx = new Uint32Array(buf.slice(o, o + nI * 4)); o += nI * 4;
    const nP = dv.getUint32(o, true); o += 4; const prof = new Float32Array(buf.slice(o, o + nP * 8));
    const P = new Float32Array(nV * 3); for (let i = 0; i < nV * 3; i++) { const a = i % 3; P[i] = mn[a] + q[i] / 65535 * (mx[a] - mn[a]); }
    const geo = (pos, ix, col) => { let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(ix, 1)); g = toCreasedNormals(g, Math.PI / 5); g.computeBoundingSphere(); return g; };
    const col = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) col.set(livery(P[i], P[i + 1], P[i + 2]), i);
    // the printed tyre's cross-section (tread grooves included), turned on a lathe and remapped to each real size
    let r0 = 1e9, r1 = 0; for (let i = 0; i < nP; i++) { r0 = Math.min(r0, prof[i * 2]); r1 = Math.max(r1, prof[i * 2]); }
    const tyre = (rOut, rIn, w) => { const b = (rOut - rIn) / (r1 - r0), a = rIn - r0 * b, pts = [];
      for (let i = 0; i < nP; i++) pts.push(new THREE.Vector2(a + b * prof[i * 2], prof[i * 2 + 1] * w / 31));
      pts.push(pts[0].clone());
      let g = new THREE.LatheGeometry(pts, 96); g.deleteAttribute('normal'); g.deleteAttribute('uv'); g = mergeVertices(g, 1e-5); g.computeVertexNormals(); g.rotateX(Math.PI / 2); return g; };
    return { plane: geo(P, idx, col), tyreMain: tyre(.585, .255, .43), tyreNose: tyre(.38, .19, .22) };
  })();
  return cache;
}

/* Swaps the hand-built airliner for the real model once it has loaded (the hand-built one stays as a fallback). */
export function fitModels(THREE, o) {
  const { plane, bodyParts, navLights, mainWheels, noseWheels, pivots, nosePivot, white, metal, sh } = o;
  return loadModels(THREE).then(M => {
    bodyParts.forEach(p => { if (!navLights.includes(p) && !pivots.includes(p) && p !== nosePivot) p.visible = false; });
    const mat = white.clone(); mat.vertexColors = true; mat.color.set(0xffffff);
    const body = sh(new THREE.Mesh(M.plane, mat)); body.receiveShadow = false; plane.add(body);   // self-shadowing on the detailed body shimmered from frame to frame
    // lights move to the real wingtips, fin top and belly
    if (navLights[0]) navLights[0].position.set(-5.85, 2.9, -18.1);
    if (navLights[1]) navLights[1].position.set(-5.85, 2.9, 18.1);
    if (navLights[2]) navLights[2].position.set(-18.3, 7.9, 0);
    if (navLights[3]) navLights[3].position.set(2, -2.2, 0);
    // upper gear legs reach up into the wing and the belly
    pivots.forEach(pv => { const up = sh(new THREE.Mesh(new THREE.CylinderGeometry(.2, .2, .9, 16), metal)); up.position.y = .3; pv.add(up); });
    const fit = (w, g, ri) => { const t = w.children[0]; t.geometry = g; t.material = t.material.clone(); t.material.roughness = .9;
      if (w.children[1]) w.children[1].visible = false;          // the printed sidewall decal goes
      for (let i = 2; i < w.children.length; i++) { const c = w.children[i]; if (c.geometry && c.geometry.type === 'CylinderGeometry') c.scale.set(ri, 1, ri); else c.scale.set(ri, ri, 1); } };
    mainWheels.forEach(w => fit(w, M.tyreMain, .255 / .363));
    noseWheels.forEach(w => fit(w, M.tyreNose, .19 / .2356));
    return body;
  });
}
