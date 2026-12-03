/* FoodFlow — "Menu Look & Themes" panel (top of Visual Media & Theme Studio).
 * Style presets + brand colour, automatic festival/calendar themes, and an AI theme generator
 * (uses the business's own Gemini key from Settings when present; otherwise the built-in generator).
 * Talks to: GET /api/public/theme, POST /api/theme/look, POST /api/themes/generate-by-keyword, POST /api/themes/:id/apply */
(function () {
  'use strict';
  const STYLES = {
    classic: ['Classic', '#f97316'], ocean: ['Ocean', '#0284c7'], forest: ['Forest', '#16a34a'], berry: ['Berry', '#9333ea'],
    rose: ['Rose', '#e11d48'], sunset: ['Sunset', '#ea580c'], midnight: ['Midnight', '#fbbf24']
  };
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const j = async (url, opts) => {
    const r = await fetch(url, opts);
    let d = null; try { d = await r.json(); } catch (_) { }
    if (!r.ok) throw new Error((d && (d.error || d.message)) || `Request failed (${r.status})`);
    return d;
  };
  const post = (url, body) => j(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  let state = { look: { app_style: 'classic', theme_mode: 'auto', brand_color: null }, festival: null, active_theme: 'classic', cafe_id: '', generated: null };

  function panel() {
    let p = document.getElementById('ff-look-panel');
    if (p) return p;
    const sec = document.getElementById('section-visual-customizer');
    if (!sec) return null;
    p = document.createElement('div');
    p.id = 'ff-look-panel';
    p.className = 'ff-look card';
    sec.insertBefore(p, sec.firstChild);
    return p;
  }

  function swatches() {
    return Object.keys(STYLES).map(k => {
      const on = state.look.app_style === k;
      return `<button type="button" class="ff-sw ${on ? 'on' : ''}" data-style="${k}" aria-pressed="${on}"><i style="background:${STYLES[k][1]}"></i><span>${esc(STYLES[k][0])}</span></button>`;
    }).join('');
  }

  function render() {
    const p = panel();
    if (!p) return;
    const auto = state.look.theme_mode !== 'manual';
    const fest = state.festival;
    const customApplied = state.active_theme && state.active_theme !== 'classic';
    const g = state.generated;
    p.innerHTML = `
      <div class="ff-look-head">
        <div><div class="ff-kicker">Customer menu</div><h3>Menu look &amp; themes</h3>
          <p>Choose how your QR menu and ordering app look. Festivals can switch the theme for you.</p></div>
        <a class="btn-outline" id="ff-look-preview" href="/Menu/?cafe=${encodeURIComponent(state.cafe_id)}" target="_blank" rel="noopener">Preview menu ↗</a>
      </div>
      <div class="ff-look-grid">
        <div class="ff-look-col">
          <div class="ff-look-label">Style &amp; brand colour</div>
          <div class="ff-sws">${swatches()}</div>
          <div class="ff-look-row">
            <label>Brand colour <input type="color" id="ff-look-color" value="${esc(state.look.brand_color && /^#/.test(state.look.brand_color) && state.look.brand_color.toLowerCase() !== '#10b981' ? state.look.brand_color : STYLES[state.look.app_style] ? STYLES[state.look.app_style][1] : '#f97316')}"></label>
            <button type="button" class="btn-outline" id="ff-look-resetcolor">Use style colour</button>
          </div>
        </div>
        <div class="ff-look-col">
          <div class="ff-look-label">Automatic themes (live calendar)</div>
          <label class="ff-toggle"><input type="checkbox" id="ff-look-auto" ${auto ? 'checked' : ''}><span>Switch themes automatically for festivals</span></label>
          <p class="ff-look-note">${fest ? `Today: <b>${esc(fest.name)}</b> is active${customApplied ? ', but a theme you applied by hand is showing instead' : ''}.` : (auto ? 'No festival today. Your style shows; the next festival will switch it on its own.' : 'Automatic themes are off. Your chosen style always shows.')}</p>
          ${customApplied ? `<p class="ff-look-note">Theme applied by hand: <b>${esc(state.active_theme)}</b> <button type="button" class="btn-outline" id="ff-look-reset">Back to automatic</button></p>` : ''}
        </div>
      </div>
      <div class="ff-look-ai">
        <div class="ff-look-label">Create a theme with AI</div>
        <div class="ff-look-row">
          <input type="text" id="ff-ai-prompt" maxlength="120" placeholder="Describe the mood, e.g. monsoon chai evenings, IPL final night, Eid brunch">
          <button type="button" class="btn-primary" id="ff-ai-go">Generate</button>
        </div>
        <p class="ff-look-note">Uses your own Gemini key from Settings when one is saved. Without a key, a simple built-in generator makes the palette.</p>
        ${g ? `<div class="ff-ai-result">
          <div class="ff-ai-pal">${['bg_dark', 'bg_mid', 'gold', 'card_bg', 'card_border'].map(k => `<i title="${k}" style="background:${esc((g.config.palette || {})[k] || '#888')}"></i>`).join('')}</div>
          <div><b>${esc(g.name)}</b><br><small>${esc((g.config.announcement && g.config.announcement.text) || '')}</small></div>
          <button type="button" class="btn-primary" id="ff-ai-apply">Apply to my menu</button>
        </div>` : ''}
      </div>
      <div class="ff-look-msg" id="ff-look-msg" role="status"></div>`;
    wire(p);
  }

  function msg(t, bad) {
    const m = document.getElementById('ff-look-msg');
    if (m) { m.textContent = t || ''; m.className = 'ff-look-msg' + (bad ? ' bad' : ''); }
  }

  async function save(patch, okText) {
    try {
      await post('/api/theme/look', patch);
      await load();
      msg(okText || 'Saved. Your menu will update within a few seconds.');
    } catch (e) { msg(e.message, true); }
  }

  function wire(p) {
    p.querySelectorAll('[data-style]').forEach(b => b.addEventListener('click', () => save({ app_style: b.getAttribute('data-style'), brand_color: '' }, 'Style saved.')));
    const color = p.querySelector('#ff-look-color');
    if (color) color.addEventListener('change', () => save({ brand_color: color.value }, 'Brand colour saved.'));
    const rc = p.querySelector('#ff-look-resetcolor');
    if (rc) rc.addEventListener('click', () => save({ brand_color: '' }, 'Using the style colour.'));
    const auto = p.querySelector('#ff-look-auto');
    if (auto) auto.addEventListener('change', () => save({ theme_mode: auto.checked ? 'auto' : 'manual' }, auto.checked ? 'Festival themes are on.' : 'Festival themes are off.'));
    const reset = p.querySelector('#ff-look-reset');
    if (reset) reset.addEventListener('click', () => save({ reset_theme: true, theme_mode: 'auto' }, 'Back to automatic themes.'));
    const go = p.querySelector('#ff-ai-go');
    if (go) go.addEventListener('click', async () => {
      const kw = (p.querySelector('#ff-ai-prompt').value || '').trim();
      if (kw.length < 3) { msg('Write a few words about the mood you want.', true); return; }
      go.disabled = true; go.textContent = 'Generating...'; msg('');
      try {
        const d = await post('/api/themes/generate-by-keyword', { keyword: kw });
        state.generated = d.theme;
        render();
        msg('Theme created. Apply it when you like it.');
      } catch (e) { msg(e.message, true); go.disabled = false; go.textContent = 'Generate'; }
    });
    const ap = p.querySelector('#ff-ai-apply');
    if (ap) ap.addEventListener('click', async () => {
      ap.disabled = true;
      try {
        await post(`/api/themes/${encodeURIComponent(state.generated.id)}/apply`, {});
        state.generated = null;
        await load();
        msg('Theme applied to your menu.');
      } catch (e) { msg(e.message, true); ap.disabled = false; }
    });
  }

  async function load() {
    try {
      const u = JSON.parse(localStorage.getItem('townside_user') || 'null') || {};
      const t = await j('/api/public/theme' + (u.cafe_id ? '?cafe=' + encodeURIComponent(u.cafe_id) : ''));
      state = Object.assign(state, { look: t.look || state.look, festival: t.festival || null, active_theme: t.active_theme || 'classic', cafe_id: t.cafe_id || u.cafe_id || '' });
    } catch (_) { }
    render();
  }
  window.loadMenuLook = load;

  if (typeof window.switchSection === 'function') {
    const orig = window.switchSection;
    window.switchSection = function (name) {
      const r = orig.apply(this, arguments);
      if (name === 'visual-customizer') load();
      return r;
    };
  }

  const css = `
    .ff-look { padding: 18px 20px; margin-bottom: 18px; }
    .ff-look-head { display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:flex-start; margin-bottom:14px; }
    .ff-look-head h3 { margin: 2px 0 4px; font-size: 1.15rem; } .ff-look-head p { margin:0; color: var(--ff-text-2, #64748b); font-size:.86rem; }
    .ff-look-grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap:18px; }
    .ff-look-label { font-size:.74rem; font-weight:700; letter-spacing:.06em; text-transform:uppercase; color: var(--ff-text-3, #94a3b8); margin-bottom:8px; }
    .ff-sws { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:10px; }
    .ff-sw { display:inline-flex; align-items:center; gap:8px; padding:7px 12px 7px 8px; border:1.5px solid var(--ff-border, #e4e7ee); background: var(--ff-surface, #fff); border-radius:999px; cursor:pointer; font-weight:600; font-size:.82rem; color: var(--ff-text, #0f172a); }
    .ff-sw i { width:20px; height:20px; border-radius:50%; display:inline-block; box-shadow: inset 0 0 0 2px rgba(255,255,255,.5); }
    .ff-sw.on { border-color: var(--ff-brand, #f97316); box-shadow: 0 0 0 3px var(--ff-brand-100, rgba(249,115,22,.18)); }
    .ff-look-row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
    .ff-look-row input[type=text] { flex:1; min-width:220px; }
    .ff-look-row input[type=color] { width:44px; height:34px; padding:2px; border-radius:8px; vertical-align:middle; }
    .ff-toggle { display:flex; gap:10px; align-items:center; font-weight:600; font-size:.9rem; cursor:pointer; }
    .ff-toggle input { width:18px; height:18px; accent-color: var(--ff-brand, #f97316); }
    .ff-look-note { font-size:.8rem; color: var(--ff-text-2, #64748b); margin:8px 0 0; }
    .ff-look-ai { margin-top:18px; padding-top:16px; border-top:1px solid var(--ff-border, #e4e7ee); }
    .ff-ai-result { display:flex; gap:14px; align-items:center; flex-wrap:wrap; margin-top:12px; padding:12px; border:1px dashed var(--ff-border-strong, #cfd5e1); border-radius:12px; }
    .ff-ai-pal { display:flex; } .ff-ai-pal i { width:26px; height:26px; border-radius:50%; margin-left:-6px; border:2px solid var(--ff-surface, #fff); }
    .ff-ai-pal i:first-child { margin-left:0; }
    .ff-look-msg { min-height:20px; margin-top:10px; font-size:.84rem; color: var(--ff-ok, #16a34a); font-weight:600; } .ff-look-msg.bad { color: var(--ff-danger, #dc2626); }
  `;
  const st = document.createElement('style'); st.id = 'ff-look-style'; st.textContent = css; document.head.appendChild(st);
})();
