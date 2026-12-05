/* FoodFlow product home page ("/"): nav, scroll reveal, live plan list, business registration.
   Platform page only: it never shows any business's own name, logo or data. */
(function () {
  'use strict';
  var doc = document;
  doc.documentElement.classList.add('ffh-js');
  doc.body.classList.add('ffh-js');

  function $(id) { return doc.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Year in footer
  var y = $('ffh-year'); if (y) y.textContent = String(new Date().getFullYear());

  // Sticky nav shadow
  var nav = $('ffh-nav');
  function onScroll() { if (nav) nav.classList.toggle('is-scrolled', window.scrollY > 8); }
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();

  // Mobile menu
  var burger = $('ffh-burger'), mobile = $('ffh-mobile');
  function setMenu(open) {
    if (!burger || !mobile) return;
    burger.setAttribute('aria-expanded', open ? 'true' : 'false');
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    mobile.hidden = !open;
  }
  if (burger) burger.addEventListener('click', function () { setMenu(burger.getAttribute('aria-expanded') !== 'true'); });
  if (mobile) mobile.addEventListener('click', function (e) { if (e.target.closest('a')) setMenu(false); });
  doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') setMenu(false); });

  // Register buttons focus the first field after scrolling
  doc.addEventListener('click', function (e) {
    var a = e.target.closest('[data-ffh-register], a[href="#register"]');
    if (!a) return;
    setTimeout(function () { var f = $('ffh-reg-cafe'); if (f) f.focus({ preventScroll: true }); }, reduceMotion ? 0 : 650);
  });

  // Scroll reveal with a small stagger between siblings
  function observeReveal(root) {
    var els = Array.prototype.slice.call((root || doc).querySelectorAll('.ffh-rv:not(.is-in)'));
    if (!('IntersectionObserver' in window) || reduceMotion) { els.forEach(function (el) { el.classList.add('is-in'); }); return; }
    var io = observeReveal.io || (observeReveal.io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        en.target.classList.add('is-in');
        observeReveal.io.unobserve(en.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }));
    els.forEach(function (el) {
      var sibs = el.parentElement ? Array.prototype.filter.call(el.parentElement.children, function (c) { return c.classList.contains('ffh-rv'); }) : [];
      var i = sibs.indexOf(el);
      if (i > 0) el.style.setProperty('--d', Math.min(i, 6) * 0.07 + 's');
      io.observe(el);
    });
  }
  observeReveal();

  // ---------- Plans (live from the platform) ----------
  var FEATURE_LABELS = [
    ['pos', 'POS billing'],
    ['kds', 'Kitchen display (KDS)'],
    ['qr_menu', 'QR menu & table ordering'],
    ['offline_pos', 'Offline billing with auto sync'],
    ['multi_branch', 'Multiple branches'],
    ['ai_insights', 'AI sales insights'],
    ['custom_domain', 'Your own web address'],
    ['webhooks', 'Webhooks & API access']
  ];
  var plans = [];
  var cycle = 'monthly';

  function inr(n) {
    var v = Number(n) || 0;
    try { return '₹' + v.toLocaleString('en-IN', { maximumFractionDigits: 0 }); } catch (_) { return '₹' + Math.round(v); }
  }
  function limit(n, word) {
    var v = Number(n) || 0;
    if (v >= 999) return 'Unlimited ' + word;
    return v.toLocaleString('en-IN') + ' ' + (v === 1 ? word.replace(/es$|s$/, '') : word);
  }
  function renderPlans() {
    var box = $('ffh-plans'); if (!box) return;
    if (!plans.length) return;
    box.innerHTML = plans.map(function (p) {
      var free = !(Number(p.price_inr_monthly) > 0);
      var price = cycle === 'annual' ? p.price_inr_annual : p.price_inr_monthly;
      var pop = p.code === 'professional';
      var feats = p.features || {};
      var items = [
        '<li>' + esc(limit(p.max_branches, 'branches')) + '</li>',
        '<li>' + esc(limit(p.max_staff, 'staff logins')) + '</li>',
        '<li>' + esc(limit(p.max_menu_items, 'menu items')) + '</li>'
      ].concat(FEATURE_LABELS.filter(function (f) { return f[0] in feats; }).map(function (f) {
        return '<li class="' + (feats[f[0]] ? '' : 'no') + '">' + esc(f[1]) + '</li>';
      }));
      return '<article class="ffh-plan ffh-rv' + (pop ? ' is-pop' : '') + '" data-plan="' + esc(p.code) + '">' +
        (pop ? '<span class="ffh-plan-tag">Recommended</span>' : '') +
        '<h3>' + esc(p.name) + '</h3>' +
        '<p class="ffh-plan-desc">' + esc(p.description || '') + '</p>' +
        '<div class="ffh-price">' + (free ? 'Free <small>for 14 days</small>' :
          esc(inr(price)) + ' <small>/ ' + (cycle === 'annual' ? 'year' : 'month') + '</small>') + '</div>' +
        '<ul>' + items.join('') + '</ul>' +
        '<a class="ffh-btn ' + (pop ? 'ffh-btn-brand' : 'ffh-btn-line') + '" href="#register" data-ffh-register>' +
        (free ? 'Start free trial' : 'Start with free trial') + '</a>' +
        '</article>';
    }).join('');
    observeReveal(box);
  }
  function loadPlans() {
    fetch('/api/saas/plans', { headers: { Accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        plans = (d && Array.isArray(d.plans)) ? d.plans : [];
        if (!plans.length) throw new Error('no plans');
        renderPlans();
      })
      .catch(function () {
        var box = $('ffh-plans'); if (box) box.innerHTML = '';
        var note = $('ffh-plans-note'); if (note) note.hidden = false;
      });
  }
  Array.prototype.forEach.call(doc.querySelectorAll('.ffh-cycle button'), function (b) {
    b.addEventListener('click', function () {
      cycle = b.getAttribute('data-cycle') === 'annual' ? 'annual' : 'monthly';
      Array.prototype.forEach.call(doc.querySelectorAll('.ffh-cycle button'), function (x) {
        var on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderPlans();
    });
  });
  loadPlans();

  // ---------- Registration ----------
  var form = $('ffh-reg-form');
  function showMsg(text, kind) {
    var m = $('ffh-reg-msg'); if (!m) return;
    m.textContent = text; m.className = 'ffh-msg ' + (kind === 'ok' ? 'ok' : 'err'); m.hidden = false;
  }
  function val(id) { var el = $(id); return el ? String(el.value || '').trim() : ''; }
  function check() {
    var bad = null;
    var rules = [
      ['ffh-reg-cafe', function (v) { return v.length >= 2; }, 'Please enter your business name.'],
      ['ffh-reg-owner', function (v) { return v.length >= 2; }, 'Please enter your name.'],
      ['ffh-reg-email', function (v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }, 'Please enter a valid email address.'],
      ['ffh-reg-phone', function (v) { return !v || /^\+?[0-9]{10,14}$/.test(v.replace(/[\s-]/g, '')); }, 'Mobile number should have 10 digits.'],
      ['ffh-reg-password', function (v) { return v.length >= 8; }, 'Password needs at least 8 characters.']
    ];
    rules.forEach(function (r) {
      var el = $(r[0]); var ok = r[1](r[0] === 'ffh-reg-password' && el ? el.value : val(r[0]));
      if (el) el.classList.toggle('is-bad', !ok);
      if (!ok && !bad) bad = { el: el, msg: r[2] };
    });
    return bad;
  }
  if (form) form.addEventListener('submit', function (e) {
    e.preventDefault();
    var bad = check();
    if (bad) { showMsg(bad.msg, 'err'); if (bad.el) bad.el.focus(); return; }
    var parts = (val('ffh-reg-country') || 'IN|INR|₹|Asia/Kolkata|GST|5').split('|');
    var btn = $('ffh-reg-btn');
    var label = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="ffh-spin" aria-hidden="true"></span> Creating your workspace…'; }
    var m = $('ffh-reg-msg'); if (m) m.hidden = true;
    fetch('/api/auth/register-restaurant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        restaurant_name: val('ffh-reg-cafe'),
        owner_name: val('ffh-reg-owner'),
        email: val('ffh-reg-email'),
        phone: val('ffh-reg-phone'),
        password: $('ffh-reg-password') ? $('ffh-reg-password').value : '',
        country_code: parts[0], currency_code: parts[1], currency_symbol: parts[2],
        timezone: parts[3], tax_system: parts[4], tax_rate: Number(parts[5])
      })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      var d = res.d || {};
      if (!res.ok || !d.token) throw new Error(d.error || 'Registration failed. Please try again.');
      // Same session keys the owner app reads after sign-in.
      localStorage.setItem('townside_token', d.token);
      if (d.user) localStorage.setItem('townside_user', JSON.stringify(d.user));
      if (d.cafe) localStorage.setItem('townside_active_cafe', JSON.stringify(d.cafe));
      showMsg('Workspace created for ' + ((d.cafe && d.cafe.name) || val('ffh-reg-cafe')) + '. Opening your dashboard…', 'ok');
      setTimeout(function () { window.location.href = '/admin/'; }, 700);
    }).catch(function (err) {
      showMsg(err && err.message ? err.message : 'Registration failed. Please try again.', 'err');
      if (btn) { btn.disabled = false; btn.textContent = label; }
    });
  });
})();
