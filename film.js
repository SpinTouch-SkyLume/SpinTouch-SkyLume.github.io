/* The landing film: real footage of A320 landings (Wikimedia Commons, CC BY 3.0), cut to the scroll.
   Only one clip plays at a time and nothing is drawn in 3D, so it stays smooth on any laptop or phone. */
const journey = document.getElementById('journey');
const stage = journey && journey.querySelector('.journey-stage');
if (stage) {
  const mob = innerWidth < 760 || /Mobi|Android/i.test(navigator.userAgent);
  const T = (d, n) => { const q = mob ? '480p' : '1080p'; const u = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/' + d + '/' + n + '/' + n; return { webm: u + '.' + q + '.vp9.webm', mov: u + '.360p.mpeg4.mov' }; };
  const SRC = {
    spirit: T('2/27', 'Spirit_Airlines_A320neo_%28N902NK%29_Landing_Portland_Airport_%28PDX%29.webm'),
    cabin: T('a/a5', 'A320_landing_at_Beirut_Intl_airport_.webm') };
  // scroll range -> clip, start, end (seconds), playback speed
  const SHOTS = [
    { p0: 0,   p1: .13, v: 'cabin',  a: 100, b: 118, rate: 1 },    // descending over the coast
    { p0: .13, p1: .43, v: 'spirit', a: 14,  b: 31,  rate: 1 },    // on final approach, wheels hanging still
    { p0: .43, p1: .56, v: 'spirit', a: 32,  b: 39,  rate: .3 },   // touchdown in slow motion
    { p0: .56, p1: .72, img: true },                               // concept render of SpinTouch in the hub
    { p0: .72, p1: .87, v: 'cabin',  a: 126, b: 146, rate: 1 },    // touchdown seen from the cabin
    { p0: .87, p1: 1.01, v: 'cabin', a: 146, b: 163, rate: 1 } ];  // rollout
  const vids = {};
  for (const k of Object.keys(SRC)) {
    const v = document.createElement('video'); v.className = 'film-v'; v.muted = true; v.playsInline = true; v.preload = k === 'cabin' ? 'auto' : 'metadata'; v.setAttribute('aria-hidden', 'true');
    v.innerHTML = '<source src="' + SRC[k].webm + '" type="video/webm"><source src="' + SRC[k].mov + '" type="video/mp4">';
    stage.prepend(v); vids[k] = v; }
  const img = document.createElement('figure'); img.className = 'film-img';
  img.innerHTML = '<img src="cutaway.jpg" alt="Concept render of the SpinTouch motor inside an A320 main wheel" loading="lazy"><figcaption>Concept render of SpinTouch inside the wheel hub</figcaption>';
  stage.prepend(img);
  let cur = null, shot = null;
  const prog = () => { const r = journey.getBoundingClientRect(); return Math.min(1, Math.max(0, -r.top / (journey.offsetHeight - innerHeight))); };
  function pick() {
    const p = prog(), s = SHOTS.find(x => p >= x.p0 && p < x.p1) || SHOTS[SHOTS.length - 1];
    if (s === shot) return; shot = s;
    img.classList.toggle('on', !!s.img);
    for (const k in vids) { const on = s.v === k; vids[k].classList.toggle('on', on); if (!on) vids[k].pause(); }
    if (s.v) { cur = vids[s.v]; cur.playbackRate = s.rate; try { cur.currentTime = s.a; } catch (e) {} const pr = cur.play(); if (pr) pr.catch(() => {}); }
  }
  // keep each clip inside its own shot, looping
  for (const k in vids) vids[k].addEventListener('timeupdate', () => { if (shot && shot.v === k && vids[k].currentTime >= shot.b) { vids[k].currentTime = shot.a; } });
  let vis = true;
  new IntersectionObserver(e => { vis = e[0].isIntersecting; if (!vis) for (const k in vids) vids[k].pause(); else { shot = null; pick(); } }).observe(journey);
  const tl = document.getElementById('tlFill');
  const onScroll = () => { if (!vis) return; pick(); if (tl) tl.style.width = (prog() * 100).toFixed(1) + '%'; };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}
