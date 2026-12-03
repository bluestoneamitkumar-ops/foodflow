/* FoodFlow — customer-app theme engine.
 *
 * Decides the look of the QR menu / ordering app for the active business:
 *   1. a theme the owner applied by hand (or the AI theme studio / festival scheduler applied)  -> its palette
 *   2. else, when "auto themes" is on and a festival is active today (live calendar)            -> festival palette
 *   3. else the owner's chosen style preset + brand colour (default: FoodFlow orange)
 * Also draws the festival ribbon and a light, pausable particle layer (respects reduced motion).
 */
(function () {
  'use strict';

  const STYLES = {
    classic:  { name: 'Classic',  brand: '#f97316', mode: 'light' },
    ocean:    { name: 'Ocean',    brand: '#0284c7', mode: 'light' },
    forest:   { name: 'Forest',   brand: '#16a34a', mode: 'light' },
    berry:    { name: 'Berry',    brand: '#9333ea', mode: 'light' },
    rose:     { name: 'Rose',     brand: '#e11d48', mode: 'light' },
    sunset:   { name: 'Sunset',   brand: '#ea580c', mode: 'light', gradient: ['#f97316', '#e11d48'] },
    midnight: { name: 'Midnight', brand: '#fbbf24', mode: 'dark' }
  };
  window.FF_STYLES = STYLES;

  const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
  const hex = (v) => (HEX.test(String(v || '').trim()) ? String(v).trim() : null);
  function lum(h) {
    let c = h.replace('#', '');
    if (c.length === 3) c = c.split('').map(x => x + x).join('');
    const [r, g, b] = [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  const PARTICLES = {
    golden_lanterns: ['🏮', '✨'], lanterns: ['🏮', '✨'], snowfall: ['❄', '❅'], snow: ['❄', '❅'],
    gulal: ['🟣', '🟠', '🟢', '🔴'], fireworks: ['✦', '✧', '✺'], hearts: ['💖', '💕'], confetti: ['🎊', '✨', '🎉'],
    bokeh: ['●'], tricolor: ['🟠', '⚪', '🟢'], diyas: ['🪔', '✨'], none: []
  };

  let particleLayer = null;
  function setParticles(type) {
    if (particleLayer) { particleLayer.remove(); particleLayer = null; }
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const set = PARTICLES[String(type || 'none')] || [];
    if (reduce || !set.length) return;
    particleLayer = document.createElement('div');
    particleLayer.className = 'ff-particles';
    particleLayer.setAttribute('aria-hidden', 'true');
    const count = window.innerWidth < 600 ? 10 : 18;
    for (let i = 0; i < count; i++) {
      const el = document.createElement('span');
      el.textContent = set[i % set.length];
      el.style.left = Math.round(Math.random() * 100) + '%';
      el.style.fontSize = (10 + Math.round(Math.random() * 14)) + 'px';
      el.style.animationDuration = (9 + Math.random() * 10).toFixed(1) + 's';
      el.style.animationDelay = (-Math.random() * 14).toFixed(1) + 's';
      el.style.opacity = (0.35 + Math.random() * 0.5).toFixed(2);
      particleLayer.appendChild(el);
    }
    document.body.appendChild(particleLayer);
  }

  let ribbon = null;
  function setRibbon(a) {
    if (ribbon) { ribbon.remove(); ribbon = null; }
    if (!a || a.enabled === false || !a.text) return;
    try { if (sessionStorage.getItem('ff_ribbon_closed') === a.text) return; } catch (_) { }
    ribbon = document.createElement('div');
    ribbon.className = 'ff-ribbon';
    const badge = a.badge ? `<b></b>` : '';
    ribbon.innerHTML = `${badge}<span class="ff-ribbon-t"></span><button type="button" aria-label="Close">✕</button>`;
    if (a.badge) ribbon.querySelector('b').textContent = a.badge;
    ribbon.querySelector('.ff-ribbon-t').textContent = a.text;
    ribbon.querySelector('button').addEventListener('click', () => {
      try { sessionStorage.setItem('ff_ribbon_closed', a.text); } catch (_) { }
      ribbon.remove(); ribbon = null;
    });
    const app = document.getElementById('app');
    (app || document.body).insertBefore(ribbon, (app || document.body).firstChild);
  }

  function setVars(v) {
    const root = document.documentElement;
    ['--ff-brand', '--ff-d-bg', '--ff-d-surface', '--ff-d-border', '--ff-grad-a', '--ff-grad-b'].forEach(k => root.style.removeProperty(k));
    Object.keys(v).forEach(k => { if (v[k]) root.style.setProperty(k, v[k]); });
  }

  // Turn a theme config palette into tokens (works for festival presets and AI themes)
  function fromPalette(p, fallbackBrand) {
    const accent = hex(p.gold) || hex(p.accent) || fallbackBrand;
    const bg = hex(p.bg_dark);
    const dark = !!bg && lum(bg) < 0.32;
    return {
      mode: dark ? 'dark' : 'light',
      vars: {
        '--ff-brand': accent,
        '--ff-d-bg': dark ? bg : null,
        '--ff-d-surface': dark ? (hex(p.card_bg) || hex(p.bg_mid) || bg) : null,
        '--ff-d-border': dark ? (hex(p.card_border) || null) : null
      }
    };
  }

  function decide(t, brandFallback) {
    const look = t.look || {};
    const cfg = t.theme_config || {};
    const manualTheme = t.active_theme && t.active_theme !== 'classic' && cfg.palette;
    if (manualTheme) {
      const r = fromPalette(cfg.palette, brandFallback);
      return { src: 'theme', mode: r.mode, vars: r.vars, ribbon: cfg.announcement, particles: cfg.particle_type || cfg.particle_mode, label: t.active_theme };
    }
    if (look.theme_mode !== 'manual' && t.festival && t.festival.config && t.festival.config.palette) {
      const c = t.festival.config;
      const r = fromPalette(c.palette, brandFallback);
      return { src: 'festival', mode: r.mode, vars: r.vars, ribbon: c.announcement, particles: c.particle_type || c.particle_mode, label: t.festival.name };
    }
    const st = STYLES[look.app_style] || STYLES.classic;
    const brand = hex(look.brand_color) && String(look.brand_color).toLowerCase() !== '#10b981' ? look.brand_color : st.brand;
    const vars = { '--ff-brand': brand };
    if (st.gradient) { vars['--ff-grad-a'] = st.gradient[0]; vars['--ff-grad-b'] = st.gradient[1]; }
    if (st.mode === 'dark') { vars['--ff-d-bg'] = '#0b1220'; vars['--ff-d-surface'] = '#121b2e'; vars['--ff-d-border'] = '#243049'; }
    return { src: 'style', mode: st.mode, vars, ribbon: null, particles: 'none', label: st.name };
  }

  function apply(t, brandFallback) {
    const d = decide(t, brandFallback || '#f97316');
    setVars(d.vars);
    document.documentElement.classList.toggle('ff-dark', d.mode === 'dark');
    document.documentElement.setAttribute('data-ff-theme-src', d.src);
    setRibbon(d.ribbon);
    setParticles(d.particles);
    window.FF_ACTIVE_THEME = { source: d.src, mode: d.mode, label: d.label };
    return d;
  }

  async function load() {
    try {
      const qs = new URLSearchParams(location.search);
      const cafe = (window.S && window.S.activeCafe && (window.S.activeCafe.id || window.S.activeCafe.slug)) || qs.get('cafe') || '';
      const r = await fetch('/api/public/theme' + (cafe ? '?cafe=' + encodeURIComponent(cafe) : ''), { headers: cafe ? { 'X-Cafe-Id': cafe } : {} });
      if (!r.ok) return;
      apply(await r.json());
    } catch (_) { }
  }

  window.ffApplyTheme = load;
  window.FFTheme = { apply, decide, load, STYLES };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
})();
