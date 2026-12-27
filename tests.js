/* SpinTouch test results: every chart is drawn here from tests-data.js (results of our gmsh + scikit-fem runs). */
(async function () {
  let D = window.TESTS;
  if (!D && window.TESTS_Z) { const bin = Uint8Array.from(atob(window.TESTS_Z), c => c.charCodeAt(0));
    D = JSON.parse(await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()); }
  if (!D) return;
  const INK = '#1d2b2a', MUTE = '#6b7877', GRID = '#e7e3da', OR = '#E0560A', TE = '#1D7F81', DK = '#2B2B2B', GR = '#8C8C8C';
  const FONT = "Inter, system-ui, sans-serif";
  // perceptually even colour map (viridis) for magnitudes, teal-white-orange for signed values
  const VIR = [[68,1,84],[72,40,120],[62,74,137],[49,104,142],[38,130,142],[31,158,137],[53,183,121],[110,206,88],[181,222,43],[253,231,37]];
  const lerpC = (s, t) => { const x = Math.max(0, Math.min(1, t)) * (s.length - 1), i = Math.min(s.length - 2, Math.floor(x)), f = x - i; return s[i].map((v, k) => Math.round(v + (s[i + 1][k] - v) * f)); };
  const DIV = [[29,127,129],[132,190,190],[246,244,240],[240,160,110],[224,86,10]];
  const decode = (b64) => { const s = atob(b64), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
  const grids = {}; for (const k in D.plate.fields) grids[k] = decode(D.plate.fields[k].q || D.plate.fields[k].b64);
  const N = D.plate.N, HALF = D.plate.half;
  const LV = D.plate.levels || 255;
  const val = (k, i) => { const q = grids[k][i]; if (q === LV) return null; const f = D.plate.fields[k]; return f.lo + q / (LV - 1) * (f.hi - f.lo); };

  function setup(cv) { // crisp canvas at device pixel ratio, drawn in CSS pixels
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = r.width || cv.width, H = W * cv.height / cv.width;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); cv.style.height = H + 'px';
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); return { g, W, H };
  }
  const txt = (g, s, x, y, o = {}) => { g.font = `${o.w || 400} ${o.s || 12}px ${FONT}`; g.fillStyle = o.c || INK; g.textAlign = o.a || 'left'; g.textBaseline = o.b || 'alphabetic'; g.fillText(s, x, y); };
  const nice = (lo, hi, n = 5) => { const span = hi - lo, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0))), st = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= step0); const out = []; for (let v = Math.ceil(lo / st) * st; v <= hi + 1e-9; v += st) out.push(+v.toFixed(6)); return out; };
  const fmt = (v) => Math.abs(v) >= 1000 ? v.toLocaleString('en-GB', { maximumFractionDigits: 0 }) : (Math.abs(v) >= 10 ? (+v.toFixed(1)).toString() : (+v.toFixed(2)).toString());

  // true plate outline (mm) so map edges are crisp, and bilinear blending of the grid
  const inPlate = (x, y) => { const r = Math.hypot(x, y); if (r > 180 || r < 56) return false;
    for (let k = 0; k < 8; k++) { const a = 2 * Math.PI * k / 8; if (Math.hypot(x - 160 * Math.cos(a), y - 160 * Math.sin(a)) < 7) return false; }
    for (let k = 0; k < 6; k++) { const a = 2 * Math.PI * k / 6 + Math.PI / 6; if (Math.hypot(x - 125 * Math.cos(a), y - 125 * Math.sin(a)) < 20) return false; }
    return true; };
  const smooth = (key, fx, fy) => { const i0 = Math.floor(fx), j0 = Math.floor(fy), tx = fx - i0, ty = fy - j0; let s = 0, w = 0;
    for (const [di, dj, ww] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
      const ii = i0 + di, jj = j0 + dj; if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue; const v = val(key, jj * N + ii); if (v === null) continue; s += v * ww; w += ww; }
    if (w > 0) return s / w;
    let best = null, bd = 1e9; for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) { const ii = Math.round(fx) + di, jj = Math.round(fy) + dj; if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue; const v = val(key, jj * N + ii); if (v !== null && di * di + dj * dj < bd) { bd = di * di + dj * dj; best = v; } }
    return best; };
  // ---------- a top-view map of the plate ----------
  function plateMap(cv, key, o) {
    const { g, W, H } = setup(cv); const pad = 18, cbw = 16, size = Math.min(W - 110, H - 50), x0 = pad, y0 = 34, px = size / N;
    txt(g, o.title, x0, 20, { w: 600, s: 13 });
    const img = g.createImageData(Math.ceil(size), Math.ceil(size));
    for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) {
      const p = (j * img.width + i) * 4, mx = (i + .5) / size * 2 * HALF - HALF, my = HALF - (j + .5) / size * 2 * HALF;
      const v = inPlate(mx, my) ? smooth(key, (i + .5) / px - .5, (img.height - j - .5) / px - .5) : null;
      if (v === null) { img.data[p + 3] = 0; continue; }
      const c = o.color(v); img.data[p] = c[0]; img.data[p + 1] = c[1]; img.data[p + 2] = c[2]; img.data[p + 3] = 255;
    }
    g.putImageData(img, x0 * (cv.width / W), y0 * (cv.width / W)); // putImageData ignores transform: place in device pixels
    // redraw at correct scale: copy region then scale
    const tmp = document.createElement('canvas'); tmp.width = img.width; tmp.height = img.height; tmp.getContext('2d').putImageData(img, 0, 0);
    g.clearRect(x0 - 1, y0 - 1, W, H); txt(g, o.title, x0, 20, { w: 600, s: 13 });
    g.imageSmoothingEnabled = true; g.drawImage(tmp, x0, y0, size, size);
    // colour bar
    const cx = x0 + size + 22, ch = size * 0.8, cy = y0 + (size - ch) / 2;
    for (let k = 0; k < ch; k++) { const t = 1 - k / ch, v = o.lo + t * (o.hi - o.lo), c = (o.cbColor || o.color)(v); g.fillStyle = `rgb(${c})`; g.fillRect(cx, cy + k, cbw, 1.5); }
    (o.ticks || nice(o.lo, o.hi, 4)).forEach(v => { const y = cy + (1 - (v - o.lo) / (o.hi - o.lo)) * ch; g.fillStyle = INK; g.fillRect(cx + cbw, y, 4, 1); txt(g, o.tick ? o.tick(v) : fmt(v), cx + cbw + 7, y + 4, { s: 11, c: MUTE }); });
    txt(g, o.unit, cx, cy - 8, { s: 11, c: MUTE });
    if (o.after) o.after(g, x0, y0, size);
    cv._hover = (mx, my) => { const gi = Math.floor((mx - x0) / px), gj = N - 1 - Math.floor((my - y0) / px); if (gi < 0 || gj < 0 || gi >= N || gj >= N) return null; const v = val(key, gj * N + gi); return v === null ? null : o.hover(v); };
  }
  const toPx = (x0, y0, size) => (X, Y) => [x0 + (X + HALF) / (2 * HALF) * size, y0 + (1 - (Y + HALF) / (2 * HALF)) * size];

  // ---------- simple line and bar charts ----------
  function axes(g, W, H, o) {
    const L = 58, R = o.R || 18, T = 34, B = o.legend ? 84 : 46, iw = W - L - R, ih = H - T - B;
    const xs = (v) => L + (v - o.x0) / (o.x1 - o.x0) * iw;
    const ys = o.log ? (v) => T + (1 - (Math.log10(v) - Math.log10(o.y0)) / (Math.log10(o.y1) - Math.log10(o.y0))) * ih : (v) => T + (1 - (v - o.y0) / (o.y1 - o.y0)) * ih;
    txt(g, o.title, 14, 20, { w: 600, s: 13 });
    (o.yt || nice(o.y0, o.y1)).forEach(v => { const y = ys(v); g.fillStyle = GRID; g.fillRect(L, y, iw, 1); txt(g, o.yf ? o.yf(v) : fmt(v), L - 8, y + 4, { s: 11, c: MUTE, a: 'right' }); });
    (o.xt || nice(o.x0, o.x1)).forEach(v => { const x = xs(v); txt(g, o.xf ? o.xf(v) : fmt(v), x, T + ih + 16, { s: 11, c: MUTE, a: 'center' }); g.fillStyle = INK; g.fillRect(x, T + ih, 1, 4); });
    g.fillStyle = INK; g.fillRect(L, T + ih, iw, 1); g.fillRect(L, T, 1, ih);
    txt(g, o.xl, L + iw / 2, T + ih + 34, { s: 12, c: INK, a: 'center' });
    g.save(); g.translate(14, T + ih / 2); g.rotate(-Math.PI / 2); txt(g, o.yl, 0, 0, { s: 12, a: 'center', b: 'top' }); g.restore();
    return { xs, ys, L, T, iw, ih };
  }
  function line(g, xs, ys, X, Y, c, w = 2.2, dash = []) { g.beginPath(); g.setLineDash(dash); g.strokeStyle = c; g.lineWidth = w; X.forEach((x, i) => { const px = xs(x), py = ys(Y[i]); i ? g.lineTo(px, py) : g.moveTo(px, py); }); g.stroke(); g.setLineDash([]); }
  function legend(g, W, H, items) { let x = 58, y = H - 30; g.font = `400 12px ${FONT}`; items.forEach(([lab, c, dash]) => { const w = g.measureText(lab).width + 46; if (x + w > W - 10) { x = 58; y += 18; } g.beginPath(); g.setLineDash(dash || []); g.strokeStyle = c; g.lineWidth = 2.4; g.moveTo(x, y - 4); g.lineTo(x + 26, y - 4); g.stroke(); g.setLineDash([]); txt(g, lab, x + 32, y, { s: 12 }); x += w; }); }
  function nearestHover(cv, A, series, fmtFn) { cv._hover = (mx, my) => { const xv = A.x0 + (mx - A.L) / A.iw * (A.x1 - A.x0); let best = null; series.forEach(s => { const i = s.X.reduce((bi, x, k) => Math.abs(x - xv) < Math.abs(s.X[bi] - xv) ? k : bi, 0); const d = Math.abs(A.ys(s.Y[i]) - my); if (!best || d < best.d) best = { d, s, i }; }); return best && best.d < 30 ? fmtFn(best.s, best.i) : null; }; }

  const draw = {
    setup(cv) {
      const { g, W, H } = setup(cv); const size = Math.min(W - 40, H - 60), x0 = (W - size) / 2, y0 = 40, P = toPx(x0, y0, size), sc = size / (2 * HALF);
      txt(g, 'Top view: how the plate is held and loaded', 14, 20, { w: 600, s: 13 });
      const ring = (X, Y, r, fill, stroke, w = 1) => { g.beginPath(); const [cx, cy] = P(X, Y); g.arc(cx, cy, r * sc, 0, 7); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = w; g.stroke(); } };
      ring(0, 0, 180, '#d9dfe0', '#9aa5a6', 1.2); ring(0, 0, 56, '#fbfaf7', '#9aa5a6', 1.2);
      for (let k = 0; k < 6; k++) { const a = 2 * Math.PI * k / 6 + Math.PI / 6; ring(125 * Math.cos(a), 125 * Math.sin(a), 20, '#fbfaf7', '#9aa5a6'); }
      // light mesh impression: rings and spokes
      g.strokeStyle = 'rgba(80,100,100,.18)'; g.lineWidth = .7; for (let r = 62; r < 180; r += 9) { g.beginPath(); const [cx, cy] = P(0, 0); g.arc(cx, cy, r * sc, 0, 7); g.stroke(); }
      for (let k = 0; k < 64; k++) { const a = 2 * Math.PI * k / 64; g.beginPath(); g.moveTo(...P(56 * Math.cos(a), 56 * Math.sin(a))); g.lineTo(...P(180 * Math.cos(a), 180 * Math.sin(a))); g.stroke(); }
      for (let k = 0; k < 6; k++) { const a = 2 * Math.PI * k / 6 + Math.PI / 6; ring(125 * Math.cos(a), 125 * Math.sin(a), 20, '#fbfaf7', '#9aa5a6'); }
      ring(0, 0, 56, '#fbfaf7', '#9aa5a6', 1.2);
      for (let k = 0; k < 8; k++) { const a = 2 * Math.PI * k / 8; ring(160 * Math.cos(a), 160 * Math.sin(a), 7, TE, '#0e4f50', 1.5); const [cx, cy] = P(160 * Math.cos(a), 160 * Math.sin(a)); g.strokeStyle = TE; g.lineWidth = 1.4; for (let h = -1; h <= 1; h++) { g.beginPath(); g.moveTo(cx - 7 + h * 4, cy + 10); g.lineTo(cx - 3 + h * 4, cy + 14); g.stroke(); } }
      // loads at the bore
      const [cx, cy] = P(0, 0); const arrow = (x1, y1, x2, y2, c) => { g.strokeStyle = c; g.fillStyle = c; g.lineWidth = 3; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); const a = Math.atan2(y2 - y1, x2 - x1); g.beginPath(); g.moveTo(x2, y2); g.lineTo(x2 - 11 * Math.cos(a - .4), y2 - 11 * Math.sin(a - .4)); g.lineTo(x2 - 11 * Math.cos(a + .4), y2 - 11 * Math.sin(a + .4)); g.fill(); };
      arrow(cx, cy - 20, cx, cy + 50, OR); txt(g, '20 g down: 2,747 N', cx + 8, cy + 46, { s: 12, w: 600, c: '#a8430b' });
      g.beginPath(); g.strokeStyle = OR; g.lineWidth = 3; g.arc(cx, cy, 34, -2.6, -0.6); g.stroke(); txt(g, 'torque 41 N m', cx + 26, cy - 36, { s: 12, w: 600, c: '#a8430b' });
      g.beginPath(); g.fillStyle = OR; g.arc(cx, cy, 7, 0, 7); g.fill(); g.beginPath(); g.fillStyle = '#fff'; g.arc(cx, cy, 2.5, 0, 7); g.fill();
      txt(g, '10 g side load: 1,373 N (out of the page)', cx, cy + 82, { s: 12, w: 600, c: '#a8430b', a: 'center' });
      txt(g, 'teal: 8 bolt holes held fixed', x0, H - 10, { s: 12, c: TE, w: 600 });
      cv._hover = null;
    },
    vm(cv) { const f = D.plate.fields.vm; plateMap(cv, 'vm', { title: 'Von Mises stress, combined landing load (top view)', lo: 0, hi: f.hi, unit: 'MPa', color: v => lerpC(VIR, v / f.hi), hover: v => `${v.toFixed(1)} MPa` }); },
    disp(cv) { const f = D.plate.fields.disp; plateMap(cv, 'disp', { title: 'How far each point moves, combined load (top view)', lo: 0, hi: f.hi, unit: 'µm', color: v => lerpC(VIR, v / f.hi), hover: v => `${v.toFixed(0)} µm` }); },
    sf(cv) { const SY = 276, sfc = (s) => lerpC(VIR, (Math.log10(Math.min(1000, Math.max(10, s))) - 1) / 2);
      plateMap(cv, 'vm', { title: 'Safety factor: yield strength ÷ stress (top view)', lo: 1, hi: 3, unit: 'safety factor', ticks: [1, Math.log10(30), 2, Math.log10(300), 3], tick: v => fmt(Math.round(Math.pow(10, v))),
        color: v => sfc(SY / Math.max(v, 0.01)), cbColor: L => sfc(Math.pow(10, L)), hover: v => `safety factor ${Math.min(9999, SY / Math.max(v, .01)).toFixed(0)}` }); },
    mode(cv, k = 1) { plateMap(cv, 'mode' + k, { title: `Vibration mode ${k} at ${D.plate.freqs[k - 1].toLocaleString('en-GB')} Hz: up and down movement`, lo: -1, hi: 1, unit: 'relative', ticks: [-1, 0, 1], tick: v => v === 0 ? 'still' : (v > 0 ? 'up' : 'down'), color: v => lerpC(DIV, (v + 1) / 2), hover: v => `${v > 0 ? 'up' : 'down'} ${(Math.abs(v) * 100).toFixed(0)}% of max` }); },
    cases(cv) {
      const { g, W, H } = setup(cv); const C = D.plate.cases, names = Object.keys(C), L = 210, R = 70, T = 40, rowH = (H - T - 46) / names.length, max = 30;
      txt(g, 'Highest stress in the plate for each load case', 14, 20, { w: 600, s: 13 });
      const xs = v => L + v / max * (W - L - R);
      [0, 10, 20, 30].forEach(v => { g.fillStyle = GRID; g.fillRect(xs(v), T - 6, 1, rowH * names.length); txt(g, v, xs(v), T + rowH * names.length + 10, { s: 11, c: MUTE, a: 'center', b: 'top' }); });
      txt(g, 'Highest von Mises stress (MPa); aluminium yields at 276 MPa', L + (W - L - R) / 2, H - 8, { s: 12, a: 'center' });
      names.forEach((n, i) => { const y = T + i * rowH + rowH * .2, h = rowH * .6, v = C[n].vm, all = n.startsWith('All');
        txt(g, n, L - 10, y + h / 2 + 4, { s: 12, a: 'right', w: all ? 600 : 400 });
        g.fillStyle = all ? OR : (n.startsWith('Hard') ? '#a14a1d' : TE); g.fillRect(L, y, Math.max(2, xs(v) - L), h);
        txt(g, `${v} MPa · SF ${Math.round(276 / v)}`, xs(v) + 6, y + h / 2 + 4, { s: 11, c: INK }); });
      cv._hover = (mx, my) => { const i = Math.floor((my - T) / rowH); if (i < 0 || i >= names.length) return null; const c = C[names[i]]; return `${names[i]}: ${c.vm} MPa, moves ${c.d_um} µm`; };
    },
    ring(cv) {
      const { g, W, H } = setup(cv); const r = D.ring.r, cs = D.ring.cases;
      const A = Object.assign(axes(g, W, H, { title: 'Hoop stress across the steel rotor ring', x0: 152.5, x1: 180, y0: 0.5, y1: 20, log: true, yt: [0.5, 1, 2, 5, 10, 20], xt: [155, 160, 165, 170, 175, 180], xl: 'Radius (mm)', yl: 'Hoop stress (MPa, log scale)', legend: true }), { x0: 152.5, x1: 180 });
      const cols = [TE, OR, DK], dashes = [[6, 4], [], [2, 3]], series = [];
      Object.keys(cs).forEach((k, i) => { line(g, A.xs, A.ys, r, cs[k], cols[i], 2.4, dashes[i]); series.push({ X: r, Y: cs[k], name: k }); });
      legend(g, W, H, Object.keys(cs).map((k, i) => [k, cols[i], dashes[i]]));
      nearestHover(cv, A, series, (s, i) => `${s.name}: ${s.Y[i].toFixed(2)} MPa at r = ${s.X[i].toFixed(1)} mm`);
    },
    heat(cv) {
      const { g, W, H } = setup(cv); const h = D.heat, t = h.t;
      const A = Object.assign(axes(g, W, H, { title: 'Temperatures through one landing', x0: 0, x1: 180, y0: 0, y1: 260, yt: [0, 50, 100, 150, 200, 250], xt: [0, 30, 60, 90, 120, 150, 180], xl: 'Minutes after touchdown', yl: 'Temperature (°C)', legend: true }), { x0: 0, x1: 180 });
      g.setLineDash([2, 4]); g.strokeStyle = '#9b9b9b'; g.lineWidth = 1; g.beginPath(); g.moveTo(A.L, A.ys(150)); g.lineTo(A.L + A.iw, A.ys(150)); g.stroke(); g.setLineDash([]);
      txt(g, 'magnet limit 150 °C', A.L + A.iw - 4, A.ys(150) - 6, { s: 11, c: MUTE, a: 'right' });
      const S = [['brake heat sink', h.brake, GR, [7, 5]], ['wheel hub', h.hub, DK, []], ['stator, bolted on', h.stator_bolted, OR, []], ['stator, insulating spacer', h.stator_spacer, TE, [3, 3]]];
      S.forEach(([n, y, c, d]) => line(g, A.xs, A.ys, t, y, c, 2.3, d)); legend(g, W, H, S.map(s => [s[0], s[2], s[3]]));
      nearestHover(cv, A, S.map(s => ({ X: t, Y: s[1], name: s[0] })), (s, i) => `${s.name}: ${s.Y[i].toFixed(1)} °C at ${s.X[i].toFixed(0)} min`);
    },
    tyre(cv) {
      const { g, W, H } = setup(cv); const T = D.tyre;
      const A = Object.assign(axes(g, W, H, { title: 'Heating of the tread during the touchdown skid', x0: 0, x1: 150, y0: 0, y1: 800, xt: [0, 25, 50, 75, 100, 125, 150], xl: 'Depth into the tread (micrometres)', yl: 'Temperature rise (K)', legend: true }), { x0: 0, x1: 150 });
      g.setLineDash([2, 4]); g.strokeStyle = '#9b9b9b'; g.lineWidth = 1; g.beginPath(); g.moveTo(A.L, A.ys(200)); g.lineTo(A.L + A.iw, A.ys(200)); g.stroke(); g.setLineDash([]);
      txt(g, 'rubber starts to break down', A.L + A.iw - 4, A.ys(200) - 6, { s: 11, c: MUTE, a: 'right' });
      line(g, A.xs, A.ys, T.z, T.today, OR, 2.6); line(g, A.xs, A.ys, T.z, T.spin, TE, 2.6, [7, 4]);
      legend(g, W, H, [[`today: ${Math.round(T.today[0])} K at the surface`, OR], [`SpinTouch: ${Math.round(T.spin[0])} K`, TE, [7, 4]]]);
      nearestHover(cv, A, [{ X: T.z, Y: T.today, name: 'today' }, { X: T.z, Y: T.spin, name: 'SpinTouch' }], (s, i) => `${s.name}: +${s.Y[i].toFixed(0)} K at ${s.X[i].toFixed(0)} µm`);
    },
    sweep(cv) {
      const { g, W, H } = setup(cv); const S = D.sweep, t = S.map(s => s.t), half = H / 2;
      // top: stress, bottom: mass (two charts, shared thickness axis)
      const draw1 = (y0, h, ys0, ys1, yt, yl, Y, c, title, extra) => {
        const L = 58, R = 18, T = y0 + 30, ih = h - 70, iw = W - L - R; const xs = v => L + (v - 3.5) / (12.5 - 3.5) * iw, ys = v => T + (1 - (v - ys0) / (ys1 - ys0)) * ih;
        txt(g, title, 14, y0 + 18, { w: 600, s: 13 });
        yt.forEach(v => { g.fillStyle = GRID; g.fillRect(L, ys(v), iw, 1); txt(g, fmt(v), L - 8, ys(v) + 4, { s: 11, c: MUTE, a: 'right' }); });
        t.forEach(v => { txt(g, v, xs(v), T + ih + 16, { s: 11, c: MUTE, a: 'center' }); });
        g.fillStyle = INK; g.fillRect(L, T + ih, iw, 1); g.fillRect(L, T, 1, ih);
        g.save(); g.translate(14, T + ih / 2); g.rotate(-Math.PI / 2); txt(g, yl, 0, 0, { s: 12, a: 'center', b: 'top' }); g.restore();
        if (extra) extra(xs, ys, L, iw);
        line(g, xs, ys, t, Y, c, 2.4); Y.forEach((v, i) => { g.beginPath(); g.fillStyle = c; g.arc(xs(t[i]), ys(v), 4.5, 0, 7); g.fill(); });
        return { xs, ys };
      };
      const a = draw1(0, half, 0, 180, [0, 30, 60, 90, 120, 150, 180], 'Stress (MPa)', S.map(s => s.vm), OR, 'Highest stress against plate thickness', (xs, ys, L, iw) => {
        g.fillStyle = 'rgba(29,127,129,.10)'; g.fillRect(L, ys(92), iw, ys(0) - ys(92)); txt(g, 'safety factor 3 or better (under 92 MPa)', L + iw - 6, ys(92) + 15, { s: 11, c: TE, a: 'right' }); });
      const b = draw1(half, half, 0, 3, [0, 1, 2, 3], 'Mass (kg)', S.map(s => s.mass), TE, 'Plate mass against thickness');
      txt(g, 'Plate thickness (mm)', W / 2 + 20, H - 2, { s: 12, a: 'center' });
      cv._hover = (mx, my) => { const i = t.reduce((bi, v, k) => Math.abs(a.xs(v) - mx) < Math.abs(a.xs(t[bi]) - mx) ? k : bi, 0), s = S[i]; return `${s.t} mm: ${s.vm.toFixed(1)} MPa (SF ${s.sf.toFixed(1)}), ${s.mass.toFixed(2)} kg`; };
    },
  };

  // sweep summary text, from the data
  (function () { const S = D.sweep; if (!S || !S.length) return; const ok = S.filter(s => s.sf >= 3).sort((a, b) => a.t - b.t)[0], cur = S.find(s => s.t === 12);
    const big = document.getElementById('sweepBig'), say = document.getElementById('sweepSay'); if (!ok || !cur || !big) return;
    big.innerHTML = `<div><b>${ok.t} mm</b><span>thinnest with safety factor 3+</span></div><div><b>${ok.mass.toFixed(2)} kg</b><span>instead of ${cur.mass.toFixed(2)} kg</span></div><div><b>${((1 - ok.mass / cur.mass) * 100).toFixed(0)}%</b><span>lighter plate</span></div>`;
    say.textContent = `A ${ok.t} mm plate keeps a safety factor of ${ok.sf.toFixed(1)} and weighs ${ok.mass.toFixed(2)} kg, saving ${(cur.mass - ok.mass).toFixed(2)} kg per wheel, or ${((cur.mass - ok.mass) * 4).toFixed(1)} kg per aircraft. Below that the stress climbs steeply: at 4 mm the safety factor falls to ${S[0].sf.toFixed(1)}. Thinner plates also bend more: at ${ok.t} mm the centre moves ${(ok.d_um / 1000).toFixed(2)} mm instead of ${(cur.d_um / 1000).toFixed(2)} mm, which eats into the motor's air gap. So our next step is a ${ok.t} mm plate with stiffening ribs.`; })();

  // wire up: draw each canvas when it scrolls near, redraw on resize, hover tooltips
  const canvases = [...document.querySelectorAll('canvas[data-fig]')]; const modeK = { k: 1 };
  const render = (cv) => { try { const f = cv.dataset.fig; f === 'mode' ? draw.mode(cv, modeK.k) : draw[f](cv); cv._done = true; } catch (e) { console.error(e); } };
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting && !e.target._done) render(e.target); }), { rootMargin: '300px' });
  canvases.forEach(cv => { io.observe(cv); const tip = cv.parentElement.querySelector('.tip');
    cv.addEventListener('mousemove', ev => { const r = cv.getBoundingClientRect(), mx = ev.clientX - r.left, my = ev.clientY - r.top, s = cv._hover && cv._hover(mx, my);
      if (s) { tip.textContent = s; tip.style.left = mx + 'px'; tip.style.top = my + 'px'; tip.style.opacity = 1; } else tip.style.opacity = 0; });
    cv.addEventListener('mouseleave', () => tip.style.opacity = 0); });
  document.querySelectorAll('.chips[data-for=mode] button').forEach(b => b.addEventListener('click', () => { modeK.k = +b.dataset.k; document.querySelectorAll('.chips[data-for=mode] button').forEach(x => x.setAttribute('aria-pressed', x === b)); render(document.querySelector('canvas[data-fig=mode]')); }));
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => canvases.forEach(cv => cv._done && render(cv)), 150); });
  window.__testsRender = () => canvases.forEach(render);
})();
