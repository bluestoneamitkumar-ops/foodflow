/* FoodFlow — Business Owner overview (dashboard) and Super Admin console (master portal).
 * Uses /api/owner/overview and /api/platform/* (see backend/platform_console.js). */
(function () {
  'use strict';

  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (v) => '₹' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const fmtDate = (ms) => ms ? new Date(Number(ms)).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  const fmtTime = (ms) => ms ? new Date(Number(ms)).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

  async function getJson(url, opts) {
    const r = await fetch(url, opts);
    let j = null;
    try { j = await r.json(); } catch (_) { }
    if (!r.ok) {
      const e = new Error((j && (j.error || j.message)) || `Request failed (${r.status})`);
      e.status = r.status;
      throw e;
    }
    return j;
  }
  const postJson = (url, body) => getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

  // ─────────────────────────── Business owner overview ───────────────────────────
  function ensureOwnerPanel() {
    let panel = document.getElementById('owner-overview-panel');
    if (panel) return panel;
    const section = document.getElementById('section-dashboard');
    if (!section) return null;
    panel = document.createElement('div');
    panel.id = 'owner-overview-panel';
    panel.className = 'ff-owner-panel';
    section.insertBefore(panel, section.firstChild);
    return panel;
  }

  function sparkBars(series) {
    const max = Math.max(1, ...series.map(d => d.sales));
    return `<div class="ff-bars" role="img" aria-label="Sales for the last 7 days">${series.map(d => {
      const h = Math.max(3, Math.round((d.sales / max) * 56));
      const label = new Date(d.day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short' });
      return `<div class="ff-bar-col" title="${esc(d.day)}: ${esc(money(d.sales))} · ${d.orders} orders"><div class="ff-bar" style="height:${h}px"></div><span>${esc(label)}</span></div>`;
    }).join('')}</div>`;
  }

  function renderOwnerOverview(d) {
    const panel = ensureOwnerPanel();
    if (!panel) return;
    const t = d.today;
    const diff = d.yesterday.sales ? Math.round(((t.sales - d.yesterday.sales) / d.yesterday.sales) * 100) : null;
    const sub = d.subscription;
    let subLine = '';
    if (sub) {
      if (sub.status === 'trialing' && sub.trial_days_left != null) subLine = `<span class="ff-pill ${sub.trial_days_left <= 3 ? 'warn' : ''}">Free trial · ${Math.max(0, sub.trial_days_left)} day(s) left</span>`;
      else if (sub.status === 'expired') subLine = '<span class="ff-pill danger">Trial expired: choose a plan to keep using FoodFlow</span>';
      else subLine = `<span class="ff-pill ok">${esc(sub.plan_name || sub.plan_code)} plan · ${esc(sub.status)}</span>`;
    }
    const pending = d.setup.filter(s => !s.done);
    const setupHtml = pending.length ? `
      <div class="ff-card">
        <div class="ff-card-title">Finish setting up (${d.setup_done}/${d.setup_total})</div>
        <div class="ff-progress"><div style="width:${Math.round(d.setup_done / d.setup_total * 100)}%"></div></div>
        <ul class="ff-checklist">${d.setup.map(s => `<li class="${s.done ? 'done' : ''}">${s.done ? '✓' : '○'} ${s.done ? esc(s.label) : `<a href="#" data-ff-section="${esc(s.section)}">${esc(s.label)}</a>`}</li>`).join('')}</ul>
      </div>` : '';
    const branches = d.branches.length > 1 ? `
      <div class="ff-card">
        <div class="ff-card-title">Branches today</div>
        <table class="ff-table"><tbody>${d.branches.map(b => `<tr><td>${esc(b.name)}${b.is_primary ? ' <small>(main)</small>' : ''}</td><td>${b.orders_today} orders</td><td class="num">${esc(money(b.sales_today))}</td></tr>`).join('')}</tbody></table>
      </div>` : '';
    const low = d.low_stock.count ? `
      <div class="ff-card">
        <div class="ff-card-title">Low stock (${d.low_stock.count})</div>
        <ul class="ff-list">${d.low_stock.items.map(i => `<li><span>${esc(i.name)}</span><span class="num warn">${esc(i.current_stock)} / ${esc(i.min_stock)} ${esc(i.unit || '')}</span></li>`).join('')}</ul>
        <a href="#" data-ff-section="inventory" class="ff-link">Open inventory →</a>
      </div>` : '';
    const top = d.top_items.length ? `
      <div class="ff-card">
        <div class="ff-card-title">Best sellers (7 days)</div>
        <ul class="ff-list">${d.top_items.map(i => `<li><span>${esc(i.name)}</span><span class="num">${i.qty} sold</span></li>`).join('')}</ul>
      </div>` : '';

    panel.innerHTML = `
      <div class="ff-owner-head">
        <div>
          <div class="ff-kicker">Business overview${d.branch && d.branch.name ? ` · ${esc(d.branch.name)}` : ''}</div>
          <h2>${esc(d.business.name || '')}</h2>
        </div>
        <div>${subLine}</div>
      </div>
      <div class="ff-kpis">
        <div class="ff-kpi"><span>Sales today</span><b>${esc(money(t.sales))}</b><small>${diff == null ? 'No sales yesterday' : `${diff >= 0 ? '▲' : '▼'} ${Math.abs(diff)}% vs yesterday`}</small></div>
        <div class="ff-kpi"><span>Orders today</span><b>${t.orders}</b><small>${t.open_orders} open · ${t.unpaid_orders} unpaid</small></div>
        <div class="ff-kpi"><span>Average bill</span><b>${esc(money(t.avg_ticket))}</b><small>${t.voided} voided today</small></div>
        <div class="ff-kpi"><span>Last 7 days</span>${sparkBars(d.last7)}</div>
      </div>
      <div class="ff-grid">${setupHtml}${top}${branches}${low}</div>`;
    panel.querySelectorAll('[data-ff-section]').forEach(a => a.addEventListener('click', (e) => {
      e.preventDefault();
      if (typeof window.switchSection === 'function') window.switchSection(a.getAttribute('data-ff-section'));
    }));
  }

  async function loadOwnerOverview() {
    try {
      const d = await getJson('/api/owner/overview');
      renderOwnerOverview(d);
    } catch (err) {
      const panel = document.getElementById('owner-overview-panel');
      if (panel) panel.innerHTML = err.status === 403 ? '' : `<div class="ff-card ff-error">Business overview unavailable: ${esc(err.message)}</div>`;
    }
  }
  window.loadOwnerOverview = loadOwnerOverview;

  if (typeof window.loadDashboard === 'function') {
    const origLoadDashboard = window.loadDashboard;
    window.loadDashboard = function () {
      loadOwnerOverview();
      return origLoadDashboard.apply(this, arguments);
    };
  }

  // ─────────────────────────── Super Admin console ───────────────────────────
  const consoleState = { tab: 'businesses', data: null };

  function ensureConsolePanel() {
    let panel = document.getElementById('platform-console-panel');
    if (panel) return panel;
    const grid = document.getElementById('master-cafes-grid');
    if (!grid || !grid.parentNode) return null;
    panel = document.createElement('div');
    panel.id = 'platform-console-panel';
    panel.className = 'ff-console';
    grid.parentNode.insertBefore(panel, grid);
    return panel;
  }

  function statusPill(s) {
    const cls = { active: 'ok', trialing: '', suspended: 'danger', archived: 'muted', expired: 'danger', grace: 'danger', locked: 'danger' }[s] || '';
    return `<span class="ff-pill ${cls}">${esc(s || '—')}</span>`;
  }

  function renderBusinesses(d) {
    return `
      <div class="ff-table-wrap"><table class="ff-table ff-table-stack" id="ff-business-table">
        <thead><tr><th>Business</th><th>Status</th><th>Plan</th><th class="num">Today</th><th class="num">30 days</th><th class="num">Menu / Staff / Branches</th><th>Last order</th><th></th></tr></thead>
        <tbody>${d.businesses.map(b => `
          <tr data-id="${esc(b.id)}">
            <td class="ff-cell-title"><b>${esc(b.name)}</b>${b.is_primary ? ' <small class="ff-pill">primary</small>' : ''}<br><small>${esc(b.city || '')} ${b.phone ? '· ' + esc(b.phone) : ''}</small></td>
            <td data-label="Status">${statusPill(b.status)}</td>
            <td data-label="Plan"><span class="ff-cell-v">${esc(b.plan_name || b.plan_code || '—')}${b.complimentary ? ' <small>(complimentary)</small>' : ''}<br><small>${statusPill(b.billing_phase === 'grace' || b.billing_phase === 'locked' ? b.billing_phase : b.subscription_status)}${b.trial_days_left != null && b.subscription_status !== 'active' ? ` ${Math.max(0, b.trial_days_left)}d left` : ''}</small></span></td>
            <td class="num" data-label="Today">${b.orders_today} · ${esc(money(b.sales_today))}</td>
            <td class="num" data-label="30 days">${b.orders_30d} · ${esc(money(b.sales_30d))}</td>
            <td class="num" data-label="Menu / Staff / Branches">${b.menu_items} / ${b.staff} / ${b.branches}</td>
            <td data-label="Last order"><small>${esc(b.last_order_at || '—')}</small></td>
            <td class="ff-actions">
              ${b.is_primary ? '' : (b.status === 'active'
                ? `<button type="button" class="btn-outline" data-act="suspend">Suspend</button>`
                : `<button type="button" class="btn-outline" data-act="activate">Reactivate</button>`)}
              ${(b.subscription_status === 'trialing' || b.subscription_status === 'expired') ? `<button type="button" class="btn-outline" data-act="trial">+ Trial days</button>` : ''}
              ${b.is_primary ? '' : `<button type="button" class="btn-outline" data-act="plan">Set plan</button><button type="button" class="btn-outline" data-act="invoices">Invoices</button>`}
              ${b.is_primary || b.status === 'archived' ? '' : `<button type="button" class="btn-outline" data-act="archive">Archive</button>`}
            </td>
          </tr>`).join('')}</tbody>
      </table></div>`;
  }

  async function renderLockouts(body) {
    body.innerHTML = '<div class="ff-muted">Loading…</div>';
    try {
      const j = await getJson('/api/platform/security/lockouts');
      if (!j.lockouts.length) { body.innerHTML = '<div class="ff-muted">No accounts are locked right now.</div>'; return; }
      body.innerHTML = `<table class="ff-table"><thead><tr><th>Account</th><th class="num">Failures</th><th>Locked until</th><th></th></tr></thead><tbody>${j.lockouts.map(l => `
        <tr><td><code>${esc(l.key)}</code></td><td class="num">${l.failures}</td><td>${esc(fmtTime(l.locked_until))}</td>
        <td><button type="button" class="btn-outline" data-unlock="${esc(l.key)}">Unlock</button></td></tr>`).join('')}</tbody></table>`;
      body.querySelectorAll('[data-unlock]').forEach(btn => btn.addEventListener('click', async () => {
        btn.disabled = true;
        try { await postJson('/api/platform/security/unlock', { key: btn.getAttribute('data-unlock') }); renderLockouts(body); }
        catch (e) { alert(e.message); btn.disabled = false; }
      }));
    } catch (e) { body.innerHTML = `<div class="ff-error">${esc(e.message)}</div>`; }
  }

  async function renderAudit(body) {
    body.innerHTML = '<div class="ff-muted">Loading…</div>';
    try {
      const j = await getJson('/api/platform/audit?limit=150');
      if (!j.events.length) { body.innerHTML = '<div class="ff-muted">No platform activity recorded yet.</div>'; return; }
      body.innerHTML = `<div class="ff-table-wrap"><table class="ff-table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Business</th><th>Details</th><th>IP</th></tr></thead><tbody>${j.events.map(e => `
        <tr><td><small>${esc(fmtTime(e.created_at))}</small></td><td>${esc(e.admin_email || '—')}</td><td><code>${esc(e.action)}</code></td><td>${esc(e.target_business || '')}</td><td><small>${esc(e.detail || '')}</small></td><td><small>${esc(e.ip || '')}</small></td></tr>`).join('')}</tbody></table></div>`;
    } catch (e) { body.innerHTML = `<div class="ff-error">${esc(e.message)}</div>`; }
  }

  function renderConsole() {
    const panel = ensureConsolePanel();
    const d = consoleState.data;
    if (!panel || !d) return;
    const t = d.totals;
    panel.innerHTML = `
      <div class="ff-kpis">
        <div class="ff-kpi"><span>Businesses</span><b>${t.businesses}</b><small>${t.active} active · ${t.suspended} suspended · ${t.archived} archived</small></div>
        <div class="ff-kpi"><span>Free trials</span><b>${t.trialing}</b><small>${t.trial_expired} expired · ${t.in_grace || 0} in grace · ${t.locked || 0} orders paused</small></div>
        <div class="ff-kpi"><span>Paying · MRR</span><b>${t.paying} · ${esc(money(t.mrr_inr))}</b><small>monthly recurring revenue · ${t.complimentary} complimentary</small></div>
        <div class="ff-kpi"><span>Platform sales today</span><b>${esc(money(t.sales_today))}</b><small>${t.orders_today} orders · ${esc(money(t.sales_30d))} in 30 days</small></div>
      </div>
      <div class="ff-tabs ff-tabs-scroll" role="tablist">
        ${[['businesses', 'Businesses'], ['security', 'Locked accounts'], ['audit', 'Platform audit']].map(([k, l]) => `<button type="button" role="tab" class="ff-tab ${consoleState.tab === k ? 'active' : ''}" data-tab="${k}">${l}</button>`).join('')}
        <button type="button" class="ff-tab ff-refresh" data-refresh="1" title="Refresh">↻</button>
      </div>
      <div class="ff-tab-body" id="ff-console-body"></div>`;
    const body = panel.querySelector('#ff-console-body');
    if (consoleState.tab === 'businesses') {
      body.innerHTML = renderBusinesses(d);
      body.querySelectorAll('button[data-act]').forEach(btn => btn.addEventListener('click', () => businessAction(btn)));
    } else if (consoleState.tab === 'security') renderLockouts(body);
    else renderAudit(body);
    panel.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { consoleState.tab = b.getAttribute('data-tab'); renderConsole(); }));
    panel.querySelector('[data-refresh]').addEventListener('click', loadPlatformConsole);
  }

  async function businessAction(btn) {
    const id = btn.closest('tr').getAttribute('data-id');
    const b = consoleState.data.businesses.find(x => x.id === id);
    const act = btn.getAttribute('data-act');
    try {
      if (act === 'suspend' || act === 'archive') {
        const reason = prompt(`${act === 'suspend' ? 'Suspend' : 'Archive'} "${b.name}"? Its staff are signed out and its QR menu closes. No data is deleted.\n\nReason:`);
        if (!reason || !reason.trim()) return;
        await postJson(`/api/platform/cafes/${encodeURIComponent(id)}/status`, { status: act === 'suspend' ? 'suspended' : 'archived', reason: reason.trim() });
      } else if (act === 'activate') {
        if (!confirm(`Reactivate "${b.name}"?`)) return;
        await postJson(`/api/platform/cafes/${encodeURIComponent(id)}/status`, { status: 'active' });
      } else if (act === 'trial') {
        const days = Number(prompt(`Extend the free trial of "${b.name}" by how many days? (1-90)`, '7'));
        if (!days) return;
        await postJson(`/api/platform/cafes/${encodeURIComponent(id)}/extend-trial`, { days });
      } else if (act === 'plan') {
        const plan = prompt(`Set the plan of "${b.name}" by hand (no payment is taken; it counts as complimentary).\n\nPlan code: starter, professional or enterprise`, b.plan_code && b.plan_code !== 'free_trial' ? b.plan_code : 'starter');
        if (!plan) return;
        const days = Number(prompt('For how many days? (1-3660)', '30'));
        if (!days) return;
        const reason = prompt('Reason (kept in the platform audit):');
        if (!reason || !reason.trim()) return;
        await getJson(`/api/master/cafes/${encodeURIComponent(id)}/subscription`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan_code: plan.trim(), status: 'active', days, reason: reason.trim() }) });
      } else if (act === 'invoices') {
        const j = await getJson(`/api/platform/cafes/${encodeURIComponent(id)}/invoices`);
        const lines = (j.invoices || []).map(i => `${i.invoice_number} · ${i.plan_code} · ${i.currency} ${i.amount} · ${i.status} · ${String(i.period_start || '').slice(0, 10)}`);
        alert(`${b.name}: ${j.state ? j.state.phase : ''}\n\n${lines.length ? lines.join('\n') : 'No invoices yet.'}`);
        return;
      }
      await loadPlatformConsole();
    } catch (e) { alert(e.message); }
  }

  async function loadPlatformConsole() {
    const panel = ensureConsolePanel();
    if (!panel) return;
    try {
      consoleState.data = await getJson('/api/platform/overview');
      renderConsole();
      const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
      const t = consoleState.data.totals;
      set('master-stat-total-cafes', `${t.businesses} businesses`);
      set('master-stat-active-cafes', `${t.active} active`);
      set('master-stat-total-volume', money(t.sales_30d));
      set('master-cafe-count-badge', String(t.active));
      // The console KPIs replace the older fleet strip (keep only its WhatsApp gateway card)
      ['master-stat-total-cafes', 'master-stat-active-cafes', 'master-stat-total-volume'].forEach(id => { const el = document.getElementById(id); const card = el && el.closest('.stat-card'); if (card) card.style.display = 'none'; });
    } catch (e) {
      panel.innerHTML = e.status === 403 || e.status === 401 ? '' : `<div class="ff-error">Console unavailable: ${esc(e.message)}</div>`;
    }
  }
  window.loadPlatformConsole = loadPlatformConsole;

  if (typeof window.loadMasterPortal === 'function') {
    const origLoadMaster = window.loadMasterPortal;
    window.loadMasterPortal = async function () {
      const r = await origLoadMaster.apply(this, arguments);
      await loadPlatformConsole();
      return r;
    };
  }

  // ─────────────────────────── Styles ───────────────────────────
  const css = `
    .ff-owner-panel, .ff-console { margin-bottom: 18px; }
    .ff-owner-head { display:flex; justify-content:space-between; align-items:flex-end; gap:12px; flex-wrap:wrap; margin-bottom:12px; }
    .ff-owner-head h2 { margin:2px 0 0; font-size:1.35rem; }
    .ff-kicker { font-size:.72rem; letter-spacing:.08em; text-transform:uppercase; color:var(--text-muted, #9aa); font-weight:700; }
    .ff-kpis { display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:12px; margin-bottom:12px; }
    .ff-kpi, .ff-card { background:rgba(255,255,255,.04); border:1px solid rgba(255,255,255,.09); border-radius:12px; padding:14px 16px; }
    .ff-kpi span { display:block; font-size:.76rem; color:var(--text-muted, #9aa); font-weight:600; }
    .ff-kpi b { display:block; font-size:1.45rem; margin:4px 0 2px; }
    .ff-kpi small { color:var(--text-muted, #9aa); font-size:.74rem; }
    .ff-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:12px; }
    .ff-card-title { font-weight:700; margin-bottom:8px; }
    .ff-progress { height:6px; background:rgba(255,255,255,.08); border-radius:4px; overflow:hidden; margin-bottom:8px; }
    .ff-progress div { height:100%; background:#22c55e; }
    .ff-checklist, .ff-list { list-style:none; margin:0; padding:0; font-size:.86rem; }
    .ff-checklist li { padding:4px 0; } .ff-checklist li.done { color:var(--text-muted, #9aa); text-decoration:line-through; }
    .ff-list li { display:flex; justify-content:space-between; gap:8px; padding:4px 0; border-bottom:1px dashed rgba(255,255,255,.06); }
    .ff-checklist a, .ff-link { color:#38bdf8; text-decoration:none; } .ff-link { display:inline-block; margin-top:8px; font-size:.82rem; }
    .ff-bars { display:flex; align-items:flex-end; gap:6px; height:74px; margin-top:4px; }
    .ff-bar-col { flex:1; display:flex; flex-direction:column; align-items:center; justify-content:flex-end; gap:3px; font-size:.62rem; color:var(--text-muted, #9aa); }
    .ff-bar { width:100%; max-width:22px; background:#38bdf8; border-radius:3px 3px 0 0; }
    .ff-pill { display:inline-block; padding:2px 9px; border-radius:999px; font-size:.72rem; font-weight:700; background:rgba(56,189,248,.15); color:#7dd3fc; border:1px solid rgba(56,189,248,.3); }
    .ff-pill.ok { background:rgba(34,197,94,.15); color:#4ade80; border-color:rgba(34,197,94,.35); }
    .ff-pill.warn { background:rgba(245,158,11,.15); color:#fbbf24; border-color:rgba(245,158,11,.35); }
    .ff-pill.danger { background:rgba(239,68,68,.15); color:#f87171; border-color:rgba(239,68,68,.35); }
    .ff-pill.muted { background:rgba(148,163,184,.12); color:#94a3b8; border-color:rgba(148,163,184,.3); }
    .num { text-align:right; white-space:nowrap; } .warn { color:#fbbf24; }
    .ff-tabs { display:flex; gap:6px; border-bottom:1px solid rgba(255,255,255,.1); margin:6px 0 0; flex-wrap:wrap; }
    .ff-tab { background:none; border:none; color:var(--text-muted, #9aa); padding:9px 14px; font-weight:700; cursor:pointer; border-bottom:2px solid transparent; }
    .ff-tab.active { color:var(--gold-light, #f5c842); border-bottom-color:var(--gold-light, #f5c842); }
    .ff-refresh { margin-left:auto; }
    .ff-tab-body { padding:12px 0; }
    .ff-table-wrap { overflow-x:auto; }
    .ff-table { width:100%; border-collapse:collapse; font-size:.84rem; }
    .ff-table th, .ff-table td { padding:8px 10px; border-bottom:1px solid rgba(255,255,255,.07); text-align:left; vertical-align:top; }
    .ff-table th { font-size:.72rem; text-transform:uppercase; letter-spacing:.05em; color:var(--text-muted, #9aa); }
    .ff-table th.num, .ff-table td.num { text-align:right; }
    .ff-actions { white-space:nowrap; } .ff-actions .btn-outline { font-size:.74rem; padding:4px 8px; margin:2px; }
    .ff-muted { color:var(--text-muted, #9aa); padding:10px 0; } .ff-error { color:#f87171; padding:10px 0; }
    @media (max-width: 640px) { .ff-kpi b { font-size:1.2rem; } .ff-table { font-size:.78rem; } }
  `;
  const style = document.createElement('style');
  style.id = 'ff-console-style';
  style.textContent = css;
  document.head.appendChild(style);

  // The dashboard may already have loaded before this script ran
  if (document.getElementById('section-dashboard')?.classList.contains('active') && localStorage.getItem('townside_token')) {
    loadOwnerOverview();
  }
})();
