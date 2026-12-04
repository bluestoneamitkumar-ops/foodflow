/* FoodFlow Pro — motion and navigation polish for the owner app.
 * Looks only: sidebar groups and quick find, page entrance, scroll reveal, button ripple,
 * live alert bell and late kitchen tickets. Never changes data, ids or click handlers.
 * Honours prefers-reduced-motion. */
(function () {
  'use strict';

  const still = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ── Sidebar groups ─────────────────────────────────────────────
  const GROUPS = [
    ['Run the floor', ['dashboard', 'pos', 'tables', 'kds', 'orders']],
    ['Menu & stock', ['menu', 'attributes', 'visual-customizer', 'inventory', 'recipes']],
    ['Grow', ['offers', 'whatsapp-gateway', 'marketing', 'customers']],
    ['Team & suppliers', ['staff', 'attendance', 'suppliers']],
    ['Money', ['expenses', 'reports', 'financials', 'food-costing', 'profitability', 'cash-reconciliation']],
    ['System', ['backup', 'audit', 'settings']]
  ];
  const GROUP_OF = {};
  GROUPS.forEach(([g, list]) => list.forEach((s) => { GROUP_OF[s] = g; }));
  const FOLD_KEY = 'ff_nav_folded';
  let folded = {};
  try { folded = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (_) { folded = {}; }
  let query = '';

  const chevron = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

  function visible(btn) { return btn.style.display !== 'none'; }

  function buildGroups() {
    const nav = document.getElementById('sidebar-nav');
    if (!nav) return;
    GROUPS.forEach(([g, list]) => {
      const first = list.map((s) => nav.querySelector(`:scope > .nav-item[data-section="${s}"]`)).find(Boolean);
      if (!first) return;
      let head = nav.querySelector(`:scope > .ff-nav-group[data-ff-group="${g}"]`);
      if (!head) {
        head = document.createElement('button');
        head.type = 'button';
        head.className = 'ff-nav-group';
        head.dataset.ffGroup = g;
        head.innerHTML = `<span></span><small></small>${chevron}`;
        head.firstChild.textContent = g;
        head.addEventListener('click', () => {
          folded[g] = !head.classList.contains('collapsed');
          try { localStorage.setItem(FOLD_KEY, JSON.stringify(folded)); } catch (_) { }
          applyFolds();
        });
      }
      // keep the header right above the group's first item, and the group's items together
      if (first.previousElementSibling !== head) nav.insertBefore(head, first);
      let anchor = first;
      list.forEach((s) => {
        const b = nav.querySelector(`:scope > .nav-item[data-section="${s}"]`);
        if (!b) return;
        b.dataset.ffGroup = g;
        if (b !== first && anchor.nextElementSibling !== b) anchor.after(b);
        anchor = b;
      });
    });
    applyFolds();
  }

  function applyFolds() {
    const nav = document.getElementById('sidebar-nav');
    if (!nav) return;
    const q = query.trim().toLowerCase();
    nav.querySelectorAll(':scope > .ff-nav-group').forEach((head) => {
      const g = head.dataset.ffGroup;
      const items = [...nav.querySelectorAll(`:scope > .nav-item[data-ff-group="${g}"]`)];
      const allowed = items.filter(visible);
      const hasActive = items.some((b) => b.classList.contains('active'));
      const fold = !q && !hasActive && !!folded[g];
      head.classList.toggle('collapsed', fold);
      head.classList.toggle('has-active', hasActive);
      let shown = 0;
      items.forEach((b) => {
        const match = !q || b.textContent.toLowerCase().includes(q);
        b.classList.toggle('ff-unmatched', !match);
        b.classList.toggle('ff-folded', fold);
        if (match && visible(b)) shown++;
      });
      head.classList.toggle('ff-empty', allowed.length === 0 || (q && shown === 0));
      const cnt = fold ? String(allowed.length) : '';
      const sm = head.querySelector('small');
      if (sm.textContent !== cnt) sm.textContent = cnt;
      head.setAttribute('aria-expanded', String(!fold));
    });
  }

  function buildFinder() {
    const nav = document.getElementById('sidebar-nav');
    if (!nav || document.getElementById('ff-nav-find')) return;
    const box = document.createElement('label');
    box.className = 'ff-nav-find';
    box.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3-3"/></svg><input id="ff-nav-find" type="search" autocomplete="off" aria-label="Jump to any tab" placeholder="Jump to any tab"><kbd>Ctrl K</kbd>';
    nav.parentNode.insertBefore(box, nav);
    const input = box.querySelector('input');
    input.addEventListener('input', () => { query = input.value; applyFolds(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const hit = [...nav.querySelectorAll(':scope > .nav-item[data-section]')].find((b) => visible(b) && !b.classList.contains('ff-unmatched'));
        if (hit) { hit.click(); input.value = ''; query = ''; applyFolds(); input.blur(); }
      } else if (e.key === 'Escape') { input.value = ''; query = ''; applyFolds(); input.blur(); }
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); input.focus(); input.select(); }
    });
  }

  // ── Page entrance and scroll reveal ─────────────────────────────
  let io = null;
  function enter(sectionId) {
    const sec = document.getElementById('section-' + sectionId) || document.querySelector('.section.active');
    if (!sec || still()) return;
    sec.classList.remove('ff-enter');
    void sec.offsetWidth; // restart the animation
    sec.classList.add('ff-enter');
    clearTimeout(sec._ffT);
    sec._ffT = setTimeout(() => sec.classList.remove('ff-enter'), 1200);
    setTimeout(() => revealBelowFold(sec), 700);
  }

  function revealBelowFold(sec) {
    if (still() || !('IntersectionObserver' in window)) return;
    if (!io) {
      io = new IntersectionObserver((entries) => entries.forEach((en) => {
        if (en.isIntersecting) { en.target.classList.add('ff-in'); io.unobserve(en.target); }
      }), { rootMargin: '0px 0px -40px 0px' });
    }
    const fold = window.innerHeight;
    sec.querySelectorAll('.card, .stat-card, .table-card, .kds-ticket-card, .order-card').forEach((el) => {
      if (el.dataset.ffSeen) return;
      el.dataset.ffSeen = '1';
      if (el.getBoundingClientRect().top < fold) return;
      el.classList.add('ff-reveal');
      io.observe(el);
      // never leave anything hidden for long
      setTimeout(() => el.classList.add('ff-in'), 4000);
    });
  }

  function wrapSwitch() {
    if (typeof window.switchSection !== 'function' || window.switchSection._ffPro) return;
    const orig = window.switchSection;
    const wrapped = function (sectionId) {
      lastSwitch = { sec: document.getElementById('section-' + sectionId), t: performance.now() };
      const out = orig.apply(this, arguments);
      try { applyFolds(); enter(sectionId); } catch (_) { }
      return out;
    };
    wrapped._ffPro = true;
    window.switchSection = wrapped;
  }

  // ── Button ripple ───────────────────────────────────────────────
  function ripple(e) {
    if (still()) return;
    const b = e.target.closest && e.target.closest('.btn-primary, .btn-outline, .topbar-shortcut, .pos-item-card, .mb-nav-item');
    if (!b || b.disabled) return;
    const r = b.getBoundingClientRect();
    if (r.width < 24 || r.height < 18) return;
    if (getComputedStyle(b).position === 'static') b.classList.add('ff-ripple-host');
    const dot = document.createElement('span');
    dot.className = 'ff-ripple';
    dot.style.left = (e.clientX - r.left) + 'px';
    dot.style.top = (e.clientY - r.top) + 'px';
    b.appendChild(dot);
    setTimeout(() => dot.remove(), 650);
  }

  // ── Live cues: bell rings while alerts wait; late kitchen tickets pulse ──
  function liveCues() {
    const badge = document.getElementById('notif-badge');
    const bell = document.getElementById('notifications');
    if (badge && bell) {
      const n = parseInt(badge.textContent, 10) || 0;
      bell.classList.toggle('ff-has-alerts', n > 0 && getComputedStyle(badge).display !== 'none');
    }
    document.querySelectorAll('.kds-ticket-card').forEach((card) => {
      const t = (card.querySelector('.kds-countdown-badge') || {}).textContent || '';
      card.classList.toggle('ff-late', /late|overdue|delay|-\d/i.test(t));
    });
  }


  // ── Loading and processing states ───────────────────────────────
  // Purely visual: fetch still returns the same promise, buttons keep their handlers and text.
  let lastPress = { el: null, t: 0 };
  let lastSwitch = { sec: null, t: 0 };
  let inflight = 0;
  let barTimer = 0;

  function bar() {
    let b = document.getElementById('ff-progress');
    if (!b) { b = document.createElement('div'); b.id = 'ff-progress'; b.setAttribute('aria-hidden', 'true'); document.body.appendChild(b); }
    return b;
  }
  function busyStart() {
    inflight++;
    if (inflight === 1) {
      clearTimeout(barTimer);
      barTimer = setTimeout(() => { const b = bar(); b.className = 'run'; }, 150);
    }
  }
  function busyEnd() {
    inflight = Math.max(0, inflight - 1);
    if (inflight === 0) {
      clearTimeout(barTimer);
      const b = document.getElementById('ff-progress');
      if (b && b.className === 'run') { b.className = 'done'; setTimeout(() => { if (b.className === 'done') b.className = ''; }, 450); }
    }
  }

  function pressTarget(e) {
    const b = e.target.closest && e.target.closest('button, .btn-primary, .btn-outline, a.btn, [role="button"]');
    if (!b || b.closest('#sidebar-nav') || b.closest('.mobile-bottom-nav') || b.classList.contains('ff-nav-group')) return;
    lastPress = { el: b, t: performance.now() };
  }

  function markButton(btn, promise) {
    if (!btn || !btn.isConnected) return;
    const r = btn.getBoundingClientRect();
    if (r.width < 44 || r.height < 24) return;
    btn._ffJobs = (btn._ffJobs || 0) + 1;
    const t0 = performance.now();
    const show = setTimeout(() => { if (btn._ffJobs > 0) btn.classList.add('ff-busy'); btn.setAttribute('aria-busy', 'true'); }, 120);
    const settle = (ok) => {
      const wait = Math.max(0, 320 - (performance.now() - t0));
      setTimeout(() => {
        clearTimeout(show);
        btn._ffJobs = Math.max(0, (btn._ffJobs || 1) - 1);
        if (btn._ffJobs) return;
        const was = btn.classList.contains('ff-busy');
        btn.classList.remove('ff-busy');
        btn.removeAttribute('aria-busy');
        if (!was) return;
        const cls = ok ? 'ff-done' : 'ff-fail';
        btn.classList.add(cls);
        setTimeout(() => btn.classList.remove(cls), ok ? 900 : 450);
      }, wait);
    };
    promise.then((res) => settle(!!(res && res.ok)), () => settle(false));
  }

  function wrapFetch() {
    if (!window.fetch || window.fetch._ffPro) return;
    const orig = window.fetch;
    const wrapped = function (input, init) {
      const p = orig.apply(this, arguments);
      try {
        const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        const now = performance.now();
        busyStart();
        p.then(busyEnd, busyEnd);
        if (method !== 'GET' && lastPress.el && now - lastPress.t < 800) markButton(lastPress.el, p);
        if (method === 'GET' && lastSwitch.sec && now - lastSwitch.t < 400) sectionLoading(lastSwitch.sec, p);
      } catch (_) { }
      return p;
    };
    wrapped._ffPro = true;
    window.fetch = wrapped;
  }

  function sectionLoading(sec, p) {
    sec._ffLoads = (sec._ffLoads || 0) + 1;
    const show = setTimeout(() => { if (sec._ffLoads) sec.classList.add('ff-loading'); }, 220);
    const done = () => { clearTimeout(show); sec._ffLoads = Math.max(0, sec._ffLoads - 1); if (!sec._ffLoads) sec.classList.remove('ff-loading'); };
    p.then(done, done);
    setTimeout(() => { sec._ffLoads = 0; sec.classList.remove('ff-loading'); }, 8000);
  }

  function bootDone() {
    const boot = document.getElementById('ff-boot');
    if (!boot) return;
    boot.classList.add('gone');
    setTimeout(() => boot.remove(), 600);
  }

  function init() {
    wrapFetch();
    document.addEventListener('pointerdown', pressTarget, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && document.activeElement && document.activeElement.tagName === 'BUTTON') pressTarget({ target: document.activeElement }); }, true);
    if (document.readyState === 'complete') bootDone(); else window.addEventListener('load', bootDone);
    setTimeout(bootDone, 2500);
    buildFinder();
    buildGroups();
    wrapSwitch();
    document.addEventListener('pointerdown', ripple, { passive: true });
    const nav = document.getElementById('sidebar-nav');
    if (nav) {
      // roles show and hide items after sign-in: keep the groups in step
      let pend = 0;
      new MutationObserver(() => { if (pend) return; pend = requestAnimationFrame(() => { pend = 0; buildGroups(); }); }).observe(nav, { childList: true, attributes: true, subtree: true, attributeFilter: ['style', 'class'] });
    }
    setInterval(liveCues, 1500);
    // admin.js may define switchSection after this file in some builds
    setTimeout(wrapSwitch, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
