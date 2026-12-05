/**
 * FoodFlow — sign-in screen: "who is signing in?" (Owner / Staff / Super Admin).
 *
 * Looks and wording only. Every sign-in still goes through the same secure endpoints:
 * - Owner and Staff: WhatsApp OTP, phone + passcode (staff use their own staff passcode), or email.
 * - Super Admin: the separate platform sign-in page (email + password + 2-step code).
 * Also fills the header with the business's own name, logo and address from /api/public/cafe-info,
 * so another business never sees Townside's details here.
 */
(function () {
  'use strict';
  var ROLE_KEY = 'ff_login_role';
  var ROLES = ['owner', 'staff', 'super'];

  var TEXT = {
    owner: {
      title: '🔐 Owner passcode login',
      help: 'Apna registered owner mobile number aur owner passcode daalein.',
      phone: 'Owner mobile number',
      code: 'Owner passcode'
    },
    staff: {
      title: '🧑‍🍳 Staff passcode login',
      help: 'Apna mobile number aur apna staff passcode daalein. Passcode owner Settings → Staff passcodes se deta hai.',
      phone: 'Your mobile number',
      code: 'Your staff passcode'
    }
  };

  function $(id) { return document.getElementById(id); }
  function show(el, on, display) { if (el) el.style.display = on ? (display || 'block') : 'none'; }

  function injectStyles() {
    if ($('ff-login-roles-css')) return;
    var css = [
      '.ff-login-who{margin:16px 0 4px}',
      '.ff-login-who-title{font-size:.78rem;font-weight:800;color:var(--text-muted,#94a3b8);text-align:center;margin-bottom:8px}',
      '.ff-login-who-title span{font-weight:600;opacity:.75}',
      '.ff-login-roles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}',
      '.ff-login-role{display:flex;flex-direction:column;align-items:center;gap:2px;padding:10px 6px;border-radius:12px;cursor:pointer;',
      'background:rgba(0,0,0,.04);border:1.5px solid rgba(148,163,184,.35);color:inherit;font:inherit;transition:border-color .2s,background .2s,transform .2s}',
      '.ff-login-role b{font-size:.86rem;white-space:nowrap}',
      '.ff-login-role small{font-size:.66rem;color:var(--text-muted,#94a3b8);line-height:1.2;text-align:center}',
      '.ff-login-role:hover{transform:translateY(-1px);border-color:rgba(232,89,12,.55)}',
      '.ff-login-role.active{border-color:#E8590C;background:rgba(245,158,11,.12);box-shadow:0 0 0 3px rgba(232,89,12,.12)}',
      '.ff-login-role:focus-visible{outline:2px solid #E8590C;outline-offset:2px}',
      '.ff-login-note{background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.3);border-radius:10px;padding:10px 12px;margin:10px 0 12px;text-align:center}',
      '.ff-login-note-title{font-size:.84rem;font-weight:800;color:var(--gold,#d97706)}',
      '.ff-login-note p{font-size:.74rem;color:var(--text-muted,#64748b);margin:4px 0 0;line-height:1.45}',
      '.ff-login-super-btn{display:block;text-align:center;text-decoration:none;padding:11px;margin-top:6px}',
      '.ff-login-help{font-size:.7rem;color:var(--text-muted,#64748b);text-align:center;margin:10px 0 0;line-height:1.5}',
      '.ff-login-help code{display:block;margin-top:4px;font-size:.66rem;word-break:break-all;background:rgba(0,0,0,.06);padding:5px 6px;border-radius:6px}',
      '@media (max-width:380px){.ff-login-role small{display:none}}'
    ].join('');
    var st = document.createElement('style');
    st.id = 'ff-login-roles-css';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function currentTab() {
    if ($('admin-panel-email') && $('admin-panel-email').style.display === 'block') return 'email';
    if ($('admin-panel-wa') && $('admin-panel-wa').style.display !== 'none') return 'wa';
    return 'pin';
  }

  function selectLoginRole(role) {
    if (ROLES.indexOf(role) < 0) role = 'owner';
    try { localStorage.setItem(ROLE_KEY, role); } catch (_) { }
    ROLES.forEach(function (r) {
      var b = $('login-role-' + r);
      if (!b) return;
      b.classList.toggle('active', r === role);
      b.setAttribute('aria-pressed', r === role ? 'true' : 'false');
    });
    var isSuper = role === 'super';
    show($('admin-panel-super'), isSuper);
    show($('admin-auth-tabs'), !isSuper, 'flex');
    if (isSuper) {
      ['admin-panel-wa', 'admin-panel-pin', 'admin-panel-email'].forEach(function (id) { show($(id), false); });
      if (typeof window.clearAdminLoginError === 'function') window.clearAdminLoginError();
      return;
    }
    var t = TEXT[role];
    var set = function (id, txt) { var el = $(id); if (el) el.textContent = txt; };
    set('admin-pin-title', t.title);
    set('admin-pin-help', t.help);
    set('admin-pin-phone-label', t.phone);
    set('admin-pin-code-label', t.code);
    show($('admin-pin-owner-forgot'), role === 'owner');
    show($('admin-pin-staff-forgot'), role === 'staff');
    // "New business? Start your free trial" is for owners only
    var trial = document.querySelector('#admin-panel-email p');
    if (trial) show(trial, role === 'owner');
    // Bring back the panel of the tab that was active before Super Admin hid it
    var tab = window.__ffLoginTab || 'pin';
    if (typeof window.switchAdminAuthTab === 'function') window.switchAdminAuthTab(tab);
  }
  window.selectLoginRole = selectLoginRole;

  // Remember which tab the person picked, so switching role keeps it
  function wrapTabSwitch() {
    var orig = window.switchAdminAuthTab;
    if (typeof orig !== 'function' || orig.__ffWrapped) return;
    var wrapped = function (tab) {
      window.__ffLoginTab = tab;
      var out = orig.apply(this, arguments);
      // Super Admin chosen: keep the owner/staff panels hidden even if other code switches tabs
      var sup = $('login-role-super');
      if (sup && sup.classList.contains('active')) {
        ['admin-panel-wa', 'admin-panel-pin', 'admin-panel-email'].forEach(function (id) { show($(id), false); });
      }
      return out;
    };
    wrapped.__ffWrapped = true;
    window.switchAdminAuthTab = wrapped;
  }

  function applyBranding(info) {
    if (!info) return;
    var name = info.cafe_name || 'FoodFlow';
    var nameEl = $('login-brand-name'); if (nameEl) nameEl.textContent = name;
    var tag = $('login-brand-tagline');
    if (tag) { tag.textContent = info.cafe_tagline || ''; show(tag, !!info.cafe_tagline); }
    var addr = $('login-brand-address');
    if (addr) { addr.textContent = info.cafe_address || ''; show(addr, !!info.cafe_address); }
    var veg = $('login-brand-veg');
    var food = String(info.cafe_food_type || '');
    if (veg) show(veg, /veg/i.test(food) && !/non/i.test(food), 'inline-flex');
    var logo = $('login-brand-logo');
    var src = info.cafe_logo || info.cafe_logo_fallback;
    if (logo && src) {
      logo.onerror = function () { if (info.cafe_logo_fallback && logo.src.indexOf('data:') !== 0) logo.src = info.cafe_logo_fallback; };
      logo.src = src;
      logo.alt = name + ' logo';
    }
  }

  function init() {
    injectStyles();
    wrapTabSwitch();
    window.__ffLoginTab = currentTab();
    var qs = new URLSearchParams(location.search);
    var role = qs.get('role');
    if (ROLES.indexOf(role) < 0) { try { role = localStorage.getItem(ROLE_KEY); } catch (_) { role = null; } }
    selectLoginRole(ROLES.indexOf(role) >= 0 ? role : 'owner');
    fetch('/api/public/cafe-info').then(function (r) { return r.ok ? r.json() : null; }).then(applyBranding).catch(function () { });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
