/* SpinTouch motion layer: smooth scroll, the film's chapters, sideways scroll, reveals, cursor. */
(() => {
  const root = document.documentElement, clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const G = window.gsap, ST = window.ScrollTrigger;

  /* loader */
  const done = () => root.classList.add('loaded');
  if (document.getElementById('cinema')) { addEventListener('cinema-ready', () => setTimeout(done, 350)); setTimeout(done, 7000); }
  else done();
  addEventListener('error', e => { if (/cinema/.test(e.filename || '')) { root.classList.add('no-webgl'); done(); } }, true);

  /* smooth scroll */
  let lenis = null;
  if (window.Lenis && !reduce) {
    lenis = new Lenis({ lerp: .085, wheelMultiplier: .9, smoothWheel: true });
    if (G && ST) { lenis.on('scroll', ST.update); G.ticker.add(t => lenis.raf(t * 1000)); G.ticker.lagSmoothing(0); }
    else { const raf = t => { lenis.raf(t); requestAnimationFrame(raf); }; requestAnimationFrame(raf); }
    document.querySelectorAll('a[href^="#"]').forEach(a => a.addEventListener('click', e => { const t = document.querySelector(a.getAttribute('href')); if (t) { e.preventDefault(); lenis.scrollTo(t, { duration: 2.2 }); } }));
  }
  if (G && ST) G.registerPlugin(ST);

  /* nav: hides while you scroll down, comes back when you scroll up */
  const nav = document.querySelector('.nav'); let lastY = scrollY;
  const journey = document.getElementById('journey');
  function onScroll() { const y = scrollY;
    if (nav) { nav.classList.toggle('away', y > lastY && y > 200); if (y < lastY - 2) nav.classList.remove('away');
      nav.classList.toggle('solid', journey ? y > journey.offsetHeight - innerHeight * .5 : y > innerHeight * .55); }
    lastY = y; }
  addEventListener('scroll', onScroll, { passive: true }); onScroll();

  /* the film's chapters */
  if (journey) {
    const stage = journey.querySelector('.journey-stage'), chapters = [...journey.querySelectorAll('.chapter')], intro = journey.querySelector('.c-intro');
    const brandParts = [];
    function tickJourney() {
      { const rr = journey.getBoundingClientRect(); if (rr.bottom < -50 || rr.top > innerHeight + 50) { requestAnimationFrame(tickJourney); return; } }   // off screen: skip the work
      const r = journey.getBoundingClientRect(), p = clamp(-r.top / (journey.offsetHeight - innerHeight));
      stage.classList.toggle('letterbox', p > .015 && p < .995); stage.classList.toggle('show-hud', p > .11);
      chapters.forEach(c => { if (c === intro) return; const a = +c.dataset.in, b = +c.dataset.out, span = b - a;
        const t = (p - a) / span; let o = 0, y = 0, bl = 0;
        if (t > 0 && t < 1) { const fi = clamp(t / .22), fo = clamp((1 - t) / .22); o = Math.min(fi, fo); y = (1 - fi) * 40 - (1 - fo) * 40; bl = (1 - o) * 10; }
        c.style.opacity = o; c.style.filter = bl > .2 ? `blur(${bl.toFixed(1)}px)` : '';
        const base = c.classList.contains('c-end') && innerWidth > 800 ? 'translate(-50%,-50%) ' : '';
        c.style.transform = base + `translateY(${y.toFixed(1)}px)`; c.style.visibility = o > 0 ? 'visible' : 'hidden'; });
      if (intro) { const k = clamp(p / .09); intro.style.opacity = 1 - k; intro.style.visibility = k < 1 ? 'visible' : 'hidden';
        intro.style.transform = `translateY(${-k * 60}px)`; if (brandParts[0]) { brandParts[0].style.transform = `translateX(${-k * 12}vw)`; brandParts[1].style.transform = `translateX(${k * 12}vw)`; } }
      requestAnimationFrame(tickJourney); }
    requestAnimationFrame(tickJourney);
    if (G) { const tl = G.timeline({ paused: true }).from(intro.querySelectorAll('.eyebrow, .intro-logo, .h-intro, .scroll-cue'), { y: 50, opacity: 0, scale: .96, duration: 1.6, ease: 'expo.out', stagger: .14 });
      const play = () => tl.play(); if (root.classList.contains('opening-out') || root.classList.contains('opened') || !document.getElementById('opening')) setTimeout(play, 400);
      else { addEventListener('opening-out', play, { once: true }); addEventListener('opening-done', play, { once: true }); setTimeout(play, 12000); } }
  }

  if (!G || !ST) return;

  /* who: the cards slide sideways as you scroll down */
  const who = document.querySelector('.who-h'), track = who && who.querySelector('.who-track');
  if (who && track && innerWidth > 800 && !reduce) {
    G.to(track, { x: () => -(track.scrollWidth - innerWidth), ease: 'none',
      scrollTrigger: { trigger: who, start: 'top top', end: () => '+=' + (track.scrollWidth - innerWidth), pin: true, scrub: 1, invalidateOnRefresh: true } });
  }
  const sq = document.querySelector('.squiggle path');
  if (sq) G.to(sq, { strokeDashoffset: 0, duration: 1.6, ease: 'power2.inOut', scrollTrigger: { trigger: sq, start: 'top 85%' } });

  /* headings rise line by line, everything else drifts in */
  document.querySelectorAll('.page-head h1, .big:not(.who-intro .big), .section-title').forEach(h => {
    G.from(h, { yPercent: 40, opacity: 0, rotate: 1.5, transformOrigin: 'left bottom', duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: h, start: 'top 88%' } }); });
  document.querySelectorAll('.irow').forEach((r, i) => G.from(r, { y: 60, opacity: 0, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: r, start: 'top 90%' } }));
  document.querySelectorAll('.next-card2').forEach((r, i) => G.from(r, { y: 40, opacity: 0, duration: 1, delay: i * .1, ease: 'expo.out', scrollTrigger: { trigger: r, start: 'top 95%' } }));
  const rv = new Set([...document.querySelectorAll('.reveal, .page-head .lead, .parts, .src-card, .work-row, .step, .safe-card, .card, .form, .tabs')]);
  rv.forEach(el => el.classList.remove('reveal'));
  rv.forEach(el =>
    G.from(el, { y: 50, opacity: 0, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: el, start: 'top 90%' } }));
  document.querySelectorAll('img, video').forEach(m => { if (m.closest('.nav')) return;
    G.fromTo(m, { scale: 1.08 }, { scale: 1, ease: 'none', scrollTrigger: { trigger: m, start: 'top bottom', end: 'bottom top', scrub: true } }); });
  document.querySelectorAll('.step video, .work-row img, .parts img, .parts-media img, figure img').forEach(m => { m.classList.add('shutter');
    ST.create({ trigger: m, start: 'top 85%', once: true, onEnter: () => m.classList.add('open') }); });
  addEventListener('load', () => ST.refresh());
  // videos only play while you can see them (out of sight, out of the GPU)
  const vio = new IntersectionObserver(es => es.forEach(e => { const v = e.target; if (e.isIntersecting) { const pr = v.play(); if (pr) pr.catch(() => {}); } else v.pause(); }), { rootMargin: '150px' });
  document.querySelectorAll('video').forEach(v => { v.removeAttribute('autoplay'); v.pause(); vio.observe(v); });
  // safety net: if a trigger was missed (late-loading media, very fast scrolling), anything on screen still appears
  let rf = 0; document.querySelectorAll('img, video').forEach(m => ['load', 'loadedmetadata', 'error'].forEach(ev => m.addEventListener(ev, () => { clearTimeout(rf); rf = setTimeout(() => ST.refresh(), 200); }, { once: true })));
  const onScreen = el => { const r = el.getBoundingClientRect(); return r.top < innerHeight * .95 && r.bottom > 0; };
  const seen = new WeakMap();
  setInterval(() => { const now = performance.now(); ST.getAll().forEach(t => { const a = t.animation; if (!a || t.vars.scrub || t.vars.pin || !t.trigger || a.progress() === 1 || !onScreen(t.trigger)) return;
      if (!seen.has(a)) seen.set(a, now); if (!a.isActive()) a.play(); if (now - seen.get(a) > 1600) a.progress(1); });   // never leave something on screen half-faded
    document.querySelectorAll('.shutter:not(.open)').forEach(m => { if (onScreen(m)) m.classList.add('open'); }); }, 700);

  /* cursor + magnetic buttons */
  if (matchMedia('(hover: hover)').matches && !reduce) {
    const c = document.createElement('div'); c.className = 'cursor'; document.body.appendChild(c);
    const xs = G.quickTo(c, 'x', { duration: .25, ease: 'power3' }), ys = G.quickTo(c, 'y', { duration: .25, ease: 'power3' });
    addEventListener('pointermove', e => { c.classList.add('on'); xs(e.clientX); ys(e.clientY); });
    document.addEventListener('pointerover', e => c.classList.toggle('big', !!e.target.closest('a, button, .who-card, input, textarea, select')));
    document.querySelectorAll('.magnetic, .btn, .nav-cta').forEach(b => {
      b.addEventListener('pointermove', e => { const r = b.getBoundingClientRect(); G.to(b, { x: (e.clientX - r.left - r.width / 2) * .3, y: (e.clientY - r.top - r.height / 2) * .4, duration: .4, ease: 'power3' }); });
      b.addEventListener('pointerleave', () => G.to(b, { x: 0, y: 0, duration: .8, ease: 'elastic.out(1, .4)' })); });
  }
})();
