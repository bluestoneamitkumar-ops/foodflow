/* Welcome page — premium motion layer. Looks only: scroll progress, tightening header, section
 * highlight in the menu, counting metrics, staggered grids, 3D dish cards with steam, floating
 * dishes, click-to-load map, back-to-top. Everything shows at once for reduced motion. */
(function () {
  'use strict';
  const still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => [...(r || document).querySelectorAll(s)];

  // map and review links follow the business's own name and address
  function placeQuery() {
    const name = ($('.dynamic-cafe-name') || {}).textContent || '';
    const addr = ($('.wp-map-info .dynamic-cafe-address') || $('.dynamic-cafe-address') || {}).textContent || '';
    return encodeURIComponent((name + ' ' + addr).replace(/\s+/g, ' ').trim());
  }
  function syncLinks() {
    const q = placeQuery();
    if (!q) return;
    $$('.wp-review-link').forEach((a) => { a.href = 'https://www.google.com/maps/search/?api=1&query=' + q; });
    const dir = $('#wp-map-dir'); if (dir) dir.href = 'https://maps.google.com/?q=' + q;
  }

  function initMap() {
    const btn = $('#wp-map-load'); const card = $('#wp-map-card');
    if (!btn || !card) return;
    btn.addEventListener('click', () => {
      if (card.querySelector('iframe')) return;
      const f = document.createElement('iframe');
      f.title = 'Map'; f.loading = 'lazy'; f.referrerPolicy = 'no-referrer-when-downgrade';
      f.src = 'https://maps.google.com/maps?q=' + placeQuery() + '&z=16&output=embed';
      card.insertBefore(f, card.firstChild);
      card.classList.add('wp-live');
      btn.textContent = 'Live map shown';
      btn.disabled = true;
    });
  }

  function initProgress() {
    const bar = document.createElement('div'); bar.id = 'wp-progress'; bar.setAttribute('aria-hidden', 'true'); document.body.appendChild(bar);
    const top = document.createElement('button');
    top.id = 'wp-top'; top.type = 'button'; top.setAttribute('aria-label', 'Back to top');
    top.innerHTML = '<svg viewBox="0 0 50 50" aria-hidden="true"><circle class="wp-top-ring" cx="25" cy="25" r="22"/><path class="wp-top-arrow" d="M18 28l7-7 7 7"/></svg>';
    top.addEventListener('click', () => window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' }));
    document.body.appendChild(top);
    const ring = top.querySelector('.wp-top-ring');
    const nav = $('.top-nav');
    let ticking = false;
    const update = () => {
      ticking = false;
      const max = Math.max(1, document.documentElement.scrollHeight - innerHeight);
      const p = Math.min(1, scrollY / max);
      bar.style.setProperty('--p', p.toFixed(4));
      ring.style.strokeDashoffset = String(Math.round(138 * (1 - p)));
      top.classList.toggle('show', scrollY > innerHeight * 0.8);
      if (nav) nav.classList.toggle('wp-scrolled', scrollY > 30);
    };
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    update();
  }

  // a glowing line slides under the menu link of the section in view
  function initSpy() {
    const wrap = $('.nav-links'); if (!wrap) return;
    const links = $$('.nav-links a[href^="#"]');
    const ink = document.createElement('span'); ink.className = 'wp-nav-ink'; wrap.appendChild(ink);
    const move = (a) => {
      if (!a) return;
      links.forEach((l) => l.classList.toggle('active', l === a));
      ink.style.left = a.offsetLeft + 'px'; ink.style.width = a.offsetWidth + 'px';
    };
    move(links.find((l) => l.classList.contains('active')) || links[0]);
    if (!('IntersectionObserver' in window)) return;
    const io = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting) move(links.find((l) => l.getAttribute('href') === '#' + e.target.id));
    }), { rootMargin: '-45% 0px -50% 0px' });
    links.forEach((l) => { const t = document.getElementById(l.getAttribute('href').slice(1)); if (t) io.observe(t); });
    addEventListener('resize', () => move(links.find((l) => l.classList.contains('active'))));
  }

  // "3.0s", "100%", "0.0s" count up once when seen; text that isn't a plain number stays as is
  function initCounters() {
    $$('.metric-card .val').forEach((el) => {
      const m = el.textContent.trim().match(/^(\d+(?:\.\d+)?)(\D*)$/);
      if (!m || still) return;
      const target = parseFloat(m[1]); const dec = (m[1].split('.')[1] || '').length; const suffix = m[2]; const final = el.textContent;
      const run = () => {
        const t0 = performance.now();
        const step = (t) => { const p = Math.min(1, (t - t0) / 1300); const e = 1 - Math.pow(1 - p, 3); el.textContent = p < 1 ? (target * e).toFixed(dec) + suffix : final; if (p < 1) requestAnimationFrame(step); };
        requestAnimationFrame(step);
      };
      if (!('IntersectionObserver' in window)) return;
      const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); run(); } }, { threshold: .4 });
      io.observe(el);
    });
  }

  function initStagger() {
    const grids = $$('.food-strip-grid, .features-grid, .metrics-strip, .visit-info-mini-grid, .category-quick-pills');
    if (still || !('IntersectionObserver' in window)) return;
    grids.forEach((g) => {
      if (g.getBoundingClientRect().top < innerHeight) return; // already on screen: no hide/show flash
      g.classList.add('wp-stagger');
      [...g.children].forEach((c, i) => { c.style.transitionDelay = Math.min(i * 0.08, 0.6) + 's'; });
      const io = new IntersectionObserver((es) => { if (es[0].isIntersecting) { io.disconnect(); g.classList.add('wp-in'); } }, { rootMargin: '0px 0px -60px 0px' });
      io.observe(g);
      setTimeout(() => g.classList.add('wp-in'), 6000);
    });
  }

  // dish cards tilt toward the pointer; hot drinks get rising steam
  function initCards() {
    $$('.food-card').forEach((card) => {
      const img = card.querySelector('.food-card-img-wrap img');
      if (img && /kulhad|chai|tea|coffee/i.test(img.getAttribute('src') + ' ' + img.alt) && !still) {
        const s = document.createElement('span'); s.className = 'wp-steam'; s.setAttribute('aria-hidden', 'true'); s.innerHTML = '<i></i><i></i><i></i>';
        card.querySelector('.food-card-img-wrap').appendChild(s);
      }
      if (still || !matchMedia('(hover: hover)').matches) return;
      card.addEventListener('pointermove', (e) => {
        const r = card.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
        card.style.transform = `perspective(900px) rotateY(${(x * 8).toFixed(2)}deg) rotateX(${(-y * 8).toFixed(2)}deg) translateY(-6px)`;
      });
      card.addEventListener('pointerleave', () => { card.style.transform = ''; });
    });
  }

  // floating dishes drift a little with the pointer
  function initOrbit() {
    const orbit = $('.wp-orbit'); if (!orbit || still || !matchMedia('(hover: hover)').matches) return;
    const hero = $('.hero-section');
    hero.addEventListener('pointermove', (e) => {
      const x = e.clientX / innerWidth - .5, y = e.clientY / innerHeight - .5;
      orbit.style.transform = `translate3d(${(x * -18).toFixed(1)}px, ${(y * -14).toFixed(1)}px, 0)`;
    });
  }

  function init() {
    initProgress(); initSpy(); initCounters(); initStagger(); initCards(); initOrbit(); initMap();
    syncLinks();
    // loadCafeSettings() fills the name and address a moment later
    setTimeout(syncLinks, 1500); setTimeout(syncLinks, 4000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
