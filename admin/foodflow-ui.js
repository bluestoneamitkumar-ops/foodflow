/* FoodFlow UI layer: professional line icons for the sidebar, tenant brand colour, light theme by default. */
(function () {
  'use strict';

  // Light is the default look; people who already chose a theme keep it
  try {
    if (!localStorage.getItem('townside_ui_theme')) {
      localStorage.setItem('townside_ui_theme', 'light');
      document.documentElement.setAttribute('data-theme', 'light');
    }
  } catch (_) { }

  const P = (d) => `<svg class="ff-ico" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    'master-portal': P('<path d="M3 10l9-7 9 7"/><path d="M5 9v11h14V9"/><path d="M10 20v-6h4v6"/>'),
    dashboard: P('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
    pos: P('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M7 20h10M12 16v4"/><path d="M7 9h4M7 12h2"/>'),
    tables: P('<path d="M4 9h16M6 9v10M18 9v10"/><path d="M3 9l1.5-4h15L21 9"/>'),
    kds: P('<path d="M6 13a4 4 0 118 0"/><path d="M5 13h14v6a1 1 0 01-1 1H6a1 1 0 01-1-1z"/><path d="M9 7V5M15 7V5"/>'),
    orders: P('<path d="M7 3h10a1 1 0 011 1v17l-3-2-3 2-3-2-3 2V4a1 1 0 011-1z"/><path d="M9 8h6M9 12h6"/>'),
    menu: P('<path d="M4 4v7a3 3 0 003 3v6M7 4v6M10 4v7a3 3 0 01-3 3"/><path d="M17 4c-2 1-3 4-3 8h3v8"/>'),
    attributes: P('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'),
    'visual-customizer': P('<path d="M12 3a9 9 0 100 18c1.2 0 2-.8 2-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-1 .8-1.8 1.8-1.8H18a3 3 0 003-3c0-5-4-9-9-9z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
    inventory: P('<path d="M21 8l-9-5-9 5 9 5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>'),
    recipes: P('<path d="M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z"/><path d="M5 17a3 3 0 013-3h11"/>'),
    offers: P('<path d="M20 12l-8 8-9-9V4h7z"/><circle cx="8" cy="8" r="1.4"/>'),
    'whatsapp-gateway': P('<path d="M4 20l1.3-4A8 8 0 1112 20a8 8 0 01-4-1z"/><path d="M9 9c0 3 3 6 6 6l1-2-2-1-1 .8c-.9-.4-1.7-1.200-2-2l.8-1-1-2z"/>'),
    marketing: P('<path d="M4 10v4l12 5V5z"/><path d="M16 9a3 3 0 010 6"/><path d="M6 14l1 5h3l-1-4"/>'),
    customers: P('<circle cx="9" cy="8" r="3.2"/><path d="M3 20a6 6 0 0112 0"/><path d="M16 5.5a3 3 0 010 5.600M18 20a5 5 0 00-2.500-4.300"/>'),
    staff: P('<rect x="3" y="5" width="18" height="15" rx="2"/><circle cx="9" cy="11" r="2.200"/><path d="M5.500 17a3.500 3.500 0 017 0M15 10h4M15 14h3"/>'),
    attendance: P('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="M9 15l2 2 4-4"/>'),
    suppliers: P('<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="1.800"/><circle cx="17" cy="18" r="1.800"/>'),
    expenses: P('<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.500"/><path d="M6 9v.01M18 15v.01"/>'),
    reports: P('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    financials: P('<path d="M3 17l5-5 4 4 8-8"/><path d="M15 8h5v5"/>'),
    'food-costing': P('<path d="M12 3v18M16 7c0-1.700-1.800-3-4-3s-4 1.300-4 3 1.800 3 4 3 4 1.300 4 3-1.800 3-4 3-4-1.300-4-3"/>'),
    profitability: P('<path d="M12 3a9 9 0 100 18 9 9 0 000-18z"/><path d="M12 12V3M12 12l6.400 6.400"/>'),
    'cash-reconciliation': P('<rect x="3" y="7" width="18" height="12" rx="2"/><path d="M7 7V5h10v2M12 11v4M10 13h4"/>'),
    backup: P('<path d="M4 7c0-1.100 3.600-2 8-2s8 .9 8 2-3.600 2-8 2-8-.9-8-2z"/><path d="M4 7v10c0 1.100 3.600 2 8 2s8-.9 8-2V7"/><path d="M4 12c0 1.100 3.600 2 8 2s8-.9 8-2"/>'),
    audit: P('<path d="M12 3l8 3v6c0 4.500-3.400 7.800-8 9-4.600-1.200-8-4.500-8-9V6z"/><path d="M9 12l2 2 4-4"/>'),
    settings: P('<circle cx="12" cy="12" r="3"/><path d="M19.400 15a1.700 1.700 0 00.3 1.800l.1.1a2 2 0 11-2.800 2.800l-.1-.1a1.700 1.700 0 00-1.800-.3 1.700 1.700 0 00-1 1.500V21a2 2 0 11-4 0v-.1a1.700 1.700 0 00-1.100-1.500 1.700 1.700 0 00-1.800.3l-.1.1a2 2 0 11-2.800-2.800l.1-.1a1.700 1.700 0 00.3-1.800 1.700 1.700 0 00-1.500-1H3a2 2 0 110-4h.1a1.700 1.700 0 001.500-1.100 1.700 1.700 0 00-.3-1.800l-.1-.1a2 2 0 112.800-2.800l.1.1a1.700 1.700 0 001.800.3H9a1.700 1.700 0 001-1.500V3a2 2 0 114 0v.1a1.700 1.700 0 001 1.500 1.700 1.700 0 001.800-.3l.1-.1a2 2 0 112.800 2.800l-.1.1a1.700 1.700 0 00-.3 1.800V9a1.700 1.700 0 001.500 1H21a2 2 0 110 4h-.1a1.700 1.700 0 00-1.500 1z"/>')
  };
  const FALLBACK = P('<circle cx="12" cy="12" r="3"/>');

  function iconifyNav() {
    const lo = document.getElementById('logout-btn');
    if (lo && !lo.querySelector('.ff-ico')) {
      const n = Array.from(lo.childNodes).find(x => x.nodeType === 3 && x.textContent.trim());
      if (n) n.textContent = n.textContent.replace(/^[\s\p{Extended_Pictographic}\uFE0F\u200D]+/u, '');
      lo.insertAdjacentHTML('afterbegin', P('<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>'));
    }
    document.querySelectorAll('#sidebar-nav .nav-item[data-section]').forEach((btn) => {
      if (btn.querySelector('.ff-ico')) return;
      const key = btn.getAttribute('data-section');
      // strip the leading emoji from the label, keep the words (and any child badges)
      const textNodes = Array.from(btn.childNodes).filter(n => n.nodeType === 3);
      const first = textNodes.find(n => n.textContent.trim());
      if (first) first.textContent = first.textContent.replace(/^[\s\p{Extended_Pictographic}️‍]+/u, '');
      btn.insertAdjacentHTML('afterbegin', ICONS[key] || FALLBACK);
    });
  }

  function hexOk(v) { return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(v || '').trim()); }
  async function applyBrand() {
    try {
      const u = JSON.parse(localStorage.getItem('townside_user') || 'null');
      const token = localStorage.getItem('townside_token');
      if (!u || !u.cafe_id || !token) return;
      const r = await fetch('/api/cafes/' + encodeURIComponent(u.cafe_id));
      if (!r.ok) return;
      const c = await r.json();
      // '#10b981' is the old "not chosen yet" default, so it keeps the FoodFlow brand colour
      if (hexOk(c.theme_color) && c.theme_color.toLowerCase() !== '#10b981') {
        document.documentElement.style.setProperty('--ff-brand', c.theme_color);
      }
    } catch (_) { }
  }

  // Tidy: SaaS controls were injected next to the title; keep them with the other top-bar actions
  function tidyTopbar() {
    const acts = document.querySelector('.topbar-actions');
    const grp = document.getElementById('saas-topbar-group');
    if (acts && grp && grp.parentElement !== acts) acts.insertBefore(grp, acts.firstChild);
    document.querySelectorAll('span').forEach((sp) => {
      if (sp.dataset.ffHot) return;
      if (sp.textContent.trim() === '⚡ POS Hotkeys:') { sp.dataset.ffHot = '1'; const bar = sp.parentElement && sp.parentElement.parentElement; if (bar) bar.classList.add('ff-hotkey-bar'); }
    });
  }

  function init() {
    tidyTopbar();
    setInterval(tidyTopbar, 1500);
    iconifyNav();
    applyBrand();
    // The nav can be re-rendered when roles change; keep icons in place
    const nav = document.getElementById('sidebar-nav');
    if (nav) new MutationObserver(iconifyNav).observe(nav, { childList: true, subtree: false });
    window.addEventListener('storage', applyBrand);
    window.applyFoodFlowBrand = applyBrand;
    // Same-tab sign-in does not fire 'storage': apply the brand as soon as a session token appears
    let tries = 0;
    const t = setInterval(() => { if (localStorage.getItem('townside_token')) { clearInterval(t); applyBrand(); } else if (++tries > 120) clearInterval(t); }, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
