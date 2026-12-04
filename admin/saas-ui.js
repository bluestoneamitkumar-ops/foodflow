/**
 * Townside Cafe — Modern SaaS Hub UI, Theme Switcher, Branch Selector,
 * Global Localization, AI Forecast, Inventory Expiry & Billing Controls
 */
(function () {
  'use strict';
  if (typeof window === 'undefined') return;

  const THEME_KEY = 'townside_ui_theme';
  let activeSaasTab = 'overview';
  let cachedLocale = null;

  function applyUiTheme(theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', t);
    localStorage.setItem(THEME_KEY, t);
    const btn = document.getElementById('saas-theme-btn');
    if (btn) btn.textContent = t === 'light' ? '🌙 Dark' : '☀️ Light';
  }

  function toggleUiTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    applyUiTheme(cur === 'light' ? 'dark' : 'light');
  }

  function formatMoney(amount) {
    const sym = cachedLocale?.currency || '₹';
    return `${sym}${Number(amount || 0).toFixed(2)}`;
  }

  function injectTopbarControls() {
    const topbarRight = document.querySelector('.topbar-right') || document.querySelector('.topbar');
    if (!topbarRight || document.getElementById('saas-topbar-group')) return;

    const wrap = document.createElement('div');
    wrap.id = 'saas-topbar-group';
    wrap.className = 'saas-topbar-group';
    wrap.innerHTML = `
      <select id="saas-branch-select" class="saas-branch-select" title="Active Branch"></select>
      <button type="button" id="saas-sync-pill" class="saas-pill-btn online" onclick="window.TownsideOfflinePOS?.flushOfflinePosQueue()" title="Offline POS Outbox Status">🟢 POS Synced</button>
      <button type="button" id="saas-theme-btn" class="saas-pill-btn" onclick="window.TownsideSaaS.toggleTheme()" title="Switch Light/Dark Theme">☀️ Light</button>
      <button type="button" class="saas-pill-btn" onclick="window.TownsideSaaS.openHub('overview')" title="Branches, Team, Global Tax, AI Forecast & Plans">🚀 SaaS Hub</button>
    `;
    topbarRight.prepend(wrap);

    const sel = wrap.querySelector('#saas-branch-select');
    sel.addEventListener('change', () => {
      localStorage.setItem('townside_active_branch_id', sel.value);
      if (typeof notify === 'function') notify(`🏪 Active branch switched`);
    });

    applyUiTheme(localStorage.getItem(THEME_KEY) || 'light');
    if (window.TownsideOfflinePOS) window.TownsideOfflinePOS.updateSyncBadge();
  }

  async function refreshBranchDropdownAndLocale() {
    const token = localStorage.getItem('townside_token');
    if (!token) return;
    const apiBase = (typeof API !== 'undefined' && API) ? API : '/api';
    try {
      const [brRes, locRes] = await Promise.all([
        fetch(`${apiBase}/branches`).then(r => r.ok ? r.json() : null),
        fetch(`${apiBase}/saas/locale-settings`).then(r => r.ok ? r.json() : null)
      ]);
      const sel = document.getElementById('saas-branch-select');
      if (sel && brRes?.branches?.length) {
        const saved = localStorage.getItem('townside_active_branch_id') || String(brRes.branches[0].id);
        sel.innerHTML = brRes.branches.map(b => `<option value="${b.id}" ${String(b.id) === String(saved) ? 'selected' : ''}>🏪 ${b.name}</option>`).join('');
        localStorage.setItem('townside_active_branch_id', sel.value);
      }
      if (locRes && locRes.cafe_id) {
        cachedLocale = locRes;
        window.__tsCafeLocale = locRes;
      }
    } catch (_) { }
  }

  function ensureModalDom() {
    if (document.getElementById('saas-hub-overlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'saas-hub-overlay';
    overlay.innerHTML = `
      <div class="saas-hub-card">
        <div class="saas-hub-header">
          <div>
            <div style="font-size:1.05rem;font-weight:900;">🌐 Townside Global SaaS &amp; Growth Hub</div>
            <div style="font-size:0.74rem;opacity:0.72;">Multi-Branch · Team RBAC · Worldwide Currency/Tax · Offline POS · AI Forecast · Subscriptions</div>
          </div>
          <button type="button" class="saas-btn secondary" onclick="window.TownsideSaaS.closeHub()">✕ Close</button>
        </div>
        <div class="saas-hub-tabs">
          <button type="button" class="saas-tab-btn" data-tab="overview" onclick="window.TownsideSaaS.switchTab('overview')">✅ Onboarding</button>
          <button type="button" class="saas-tab-btn" data-tab="branches" onclick="window.TownsideSaaS.switchTab('branches')">🏪 Branches</button>
          <button type="button" class="saas-tab-btn" data-tab="team" onclick="window.TownsideSaaS.switchTab('team')">👥 Team &amp; RBAC</button>
          <button type="button" class="saas-tab-btn" data-tab="locale" onclick="window.TownsideSaaS.switchTab('locale')">🌍 Global Tax &amp; Currency</button>
          <button type="button" class="saas-tab-btn" data-tab="ai" onclick="window.TownsideSaaS.switchTab('ai')">🤖 AI Forecast &amp; Expiry</button>
          <button type="button" class="saas-tab-btn" data-tab="billing" onclick="window.TownsideSaaS.switchTab('billing')">💳 Plans &amp; Billing</button>
        </div>
        <div id="saas-hub-body" class="saas-hub-body">Loading...</div>
      </div>
    `;
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeHub();
    });
    document.body.appendChild(overlay);
  }

  async function apiJson(path, method = 'GET', body = null) {
    const apiBase = (typeof API !== 'undefined' && API) ? API : '/api';
    const opts = { method, headers: { 'Content-Type': 'application/json' } };
    if (body) opts.body = JSON.stringify(body);
    const res = await fetch(`${apiBase}${path}`, opts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  async function renderTab(tab) {
    const body = document.getElementById('saas-hub-body');
    if (!body) return;
    document.querySelectorAll('.saas-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    body.innerHTML = '<div style="padding:24px;text-align:center;opacity:0.7;">Loading...</div>';

    try {
      if (tab === 'overview') {
        const [onb, sub, sum] = await Promise.all([
          apiJson('/saas/onboarding'),
          apiJson('/billing/subscription'),
          apiJson('/reports/daily-summary')
        ]);
        const s = onb.steps || {};
        body.innerHTML = `
          <div class="saas-grid">
            <div class="saas-panel">
              <div style="font-size:0.75rem;opacity:0.7;">Onboarding Readiness</div>
              <div style="font-size:1.45rem;font-weight:900;margin:4px 0;">${onb.pct}% Complete (${onb.completed_count}/${onb.total_steps})</div>
              <div style="font-size:0.76rem;line-height:1.6;">
                ${s.profile_completed ? '✅' : '⬜'} Restaurant Profile<br>
                ${s.locale_configured ? '✅' : '⬜'} Global Currency &amp; Tax Configured<br>
                ${s.branch_ready ? '✅' : '⬜'} Active Branch Ready<br>
                ${s.menu_added ? '✅' : '⬜'} Menu Items Published<br>
                ${s.team_invited ? '✅' : '⬜'} Team Member Added
              </div>
            </div>
            <div class="saas-panel">
              <div style="font-size:0.75rem;opacity:0.7;">Subscription Plan</div>
              <div style="font-size:1.3rem;font-weight:900;margin:4px 0;">${sub.subscription?.plan?.name || 'Free Trial'}</div>
              <div style="font-size:0.76rem;">Status: <b>${sub.subscription?.effective_status}</b> · Branches: ${sub.usage?.branches}/${sub.subscription?.plan?.max_branches} · Users: ${sub.usage?.staff_users}/${sub.subscription?.plan?.max_staff}</div>
            </div>
            <div class="saas-panel">
              <div style="font-size:0.75rem;opacity:0.7;">Today Summary (${sum.summary?.report_date})</div>
              <div style="font-size:1.3rem;font-weight:900;margin:4px 0;">${formatMoney(sum.summary?.collected_revenue)}</div>
              <div style="font-size:0.76rem;">Orders: <b>${sum.summary?.total_orders}</b> · Expenses: ${formatMoney(sum.summary?.total_expenses)} · Low Stock: ${sum.summary?.low_stock_count}</div>
              <button class="saas-btn" style="margin-top:8px;" onclick="window.TownsideSaaS.sendDailyReport()">📤 Send Daily Summary Report</button>
            </div>
          </div>
        `;
      } else if (tab === 'branches') {
        const [br, cmp] = await Promise.all([apiJson('/branches'), apiJson('/reports/branch-comparison')]);
        body.innerHTML = `
          <div class="saas-panel" style="margin-bottom:14px;">
            <div style="font-weight:800;margin-bottom:8px;">➕ Add New Branch Location</div>
            <div class="saas-form-row">
              <input id="sb-name" placeholder="Branch Name (e.g. Downtown Outlet)" />
              <input id="sb-city" placeholder="City" />
              <input id="sb-country" placeholder="Country Code (IN, US, GB, AE)" value="IN" />
              <input id="sb-tz" placeholder="Timezone (Asia/Kolkata, America/New_York)" value="${cachedLocale?.timezone || 'Asia/Kolkata'}" />
              <input id="sb-curr" placeholder="Currency Symbol (₹, $, €, £)" value="${cachedLocale?.currency || '₹'}" />
            </div>
            <button class="saas-btn" onclick="window.TownsideSaaS.createBranch()">Create Branch</button>
          </div>
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:8px;">📊 Live Multi-Branch Performance Comparison</div>
            <table class="saas-table">
              <thead><tr><th>Branch</th><th>City</th><th>Orders</th><th>Gross Sales</th><th>Collected</th><th>AOV</th><th>Staff</th></tr></thead>
              <tbody>
                ${(cmp.branches || []).map(b => `<tr><td><b>${b.branch_name}</b> ${b.is_primary ? '⭐' : ''}</td><td>${b.city || '-'}</td><td>${b.total_orders}</td><td>${b.currency_symbol || ''}${b.gross_sales}</td><td>${b.currency_symbol || ''}${b.paid_revenue}</td><td>${b.currency_symbol || ''}${b.avg_order_value}</td><td>${b.staff_count}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        `;
      } else if (tab === 'team') {
        const data = await apiJson('/team');
        body.innerHTML = `
          <div class="saas-panel" style="margin-bottom:14px;">
            <div style="font-weight:800;margin-bottom:8px;">✉️ Invite Staff / Manager</div>
            <div class="saas-form-row">
              <input id="st-email" type="email" placeholder="Staff Email" />
              <select id="st-role">
                <option value="manager">Manager</option>
                <option value="cashier">Cashier</option>
                <option value="kitchen">Kitchen</option>
                <option value="inventory">Inventory</option>
                <option value="accountant">Accountant</option>
                <option value="support">Support</option>
              </select>
              <button class="saas-btn" onclick="window.TownsideSaaS.inviteTeam()">Send Invite</button>
            </div>
          </div>
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:8px;">Active Organization Users</div>
            <table class="saas-table">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Verified</th></tr></thead>
              <tbody>
                ${(data.members || []).map(m => `<tr><td><b>${m.name}</b></td><td>${m.email}</td><td>${m.role}</td><td>${m.email_verified ? '✅' : '⏳'}</td></tr>`).join('')}
              </tbody>
            </table>
          </div>
        `;
      } else if (tab === 'locale') {
        const loc = await apiJson('/saas/locale-settings');
        cachedLocale = loc;
        body.innerHTML = `
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:10px;">🌍 Worldwide Currency, Timezone &amp; Tax Engine</div>
            <div class="saas-form-row">
              <label>Country Code<input id="sl-country" value="${loc.country_code || 'IN'}" /></label>
              <label>Currency Code<input id="sl-ccode" value="${loc.currency_code || 'INR'}" /></label>
              <label>Currency Symbol<input id="sl-csym" value="${loc.currency || '₹'}" /></label>
              <label>Timezone (IANA)<input id="sl-tz" value="${loc.timezone || 'Asia/Kolkata'}" /></label>
            </div>
            <div class="saas-form-row">
              <label>Locale<input id="sl-locale" value="${loc.locale || 'en-IN'}" /></label>
              <label>Date Format<select id="sl-datefmt"><option value="DD/MM/YYYY" ${loc.date_format === 'DD/MM/YYYY' ? 'selected' : ''}>DD/MM/YYYY</option><option value="MM/DD/YYYY" ${loc.date_format === 'MM/DD/YYYY' ? 'selected' : ''}>MM/DD/YYYY</option><option value="YYYY-MM-DD" ${loc.date_format === 'YYYY-MM-DD' ? 'selected' : ''}>YYYY-MM-DD</option></select></label>
              <label>Tax System<select id="sl-taxsys"><option value="GST" ${loc.tax_system === 'GST' ? 'selected' : ''}>GST</option><option value="VAT" ${loc.tax_system === 'VAT' ? 'selected' : ''}>VAT</option><option value="Sales Tax" ${loc.tax_system === 'Sales Tax' ? 'selected' : ''}>Sales Tax</option><option value="None" ${loc.tax_system === 'None' ? 'selected' : ''}>None</option></select></label>
              <label>Default Tax %<input id="sl-taxrate" type="number" step="0.1" value="${loc.default_tax_rate ?? 5}" /></label>
            </div>
            <div class="saas-form-row">
              <label>City / Region Label<input id="sl-city" value="${loc.city || ''}" /></label>
              <label>Custom Domain (Optional)<input id="sl-dom" placeholder="https://pos.yourbrand.com" value="${loc.custom_domain || ''}" /></label>
            </div>
            <button class="saas-btn" onclick="window.TownsideSaaS.saveLocale()">💾 Save Global Configuration</button>
          </div>
        `;
      } else if (tab === 'ai') {
        const [fc, rec, exp] = await Promise.all([
          apiJson('/ai/sales-forecast'),
          apiJson('/ai/menu-recommendations'),
          apiJson('/inventory/expiry-alerts?days=14')
        ]);
        body.innerHTML = `
          <div class="saas-grid">
            <div class="saas-panel">
              <div style="font-weight:800;margin-bottom:6px;">📈 7-Day Real Historical Sales Forecast</div>
              <div style="font-size:0.74rem;opacity:0.75;margin-bottom:8px;">Observed ${fc.days_observed} day(s) · Avg Daily: ${formatMoney(fc.avg_daily_revenue)}</div>
              <table class="saas-table">
                <thead><tr><th>Date</th><th>Est. Orders</th><th>Projected Sales</th></tr></thead>
                <tbody>${(fc.forecast_7_days || []).map(d => `<tr><td>${d.date}</td><td>${d.projected_orders}</td><td>${formatMoney(d.projected_revenue)}</td></tr>`).join('')}</tbody>
              </table>
            </div>
            <div class="saas-panel">
              <div style="font-weight:800;margin-bottom:6px;">⚠️ Inventory Batch Expiry Alerts (Next 14d)</div>
              <div style="font-size:0.78rem;margin-bottom:8px;">Expired: <b style="color:#f87171;">${(exp.expired || []).length}</b> · Expiring Soon: <b style="color:#fbbf24;">${(exp.expiring_soon || []).length}</b></div>
              ${(exp.expired || []).concat(exp.expiring_soon || []).slice(0, 6).map(b => `<div style="font-size:0.76rem;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.06);">• <b>${b.item_name}</b> (${b.batch_number}) — Qty: ${b.quantity} ${b.unit} · Exp: ${b.expiry_date}</div>`).join('') || '<div style="font-size:0.76rem;opacity:0.7;">No batches expiring in next 14 days.</div>'}
            </div>
          </div>
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:6px;">🍽️ Menu Engineering Insights</div>
            <table class="saas-table">
              <thead><tr><th>Dish</th><th>Sold</th><th>Margin %</th><th>AI Strategy</th></tr></thead>
              <tbody>${(rec.recommendations || []).slice(0, 8).map(r => `<tr><td><b>${r.name}</b></td><td>${r.units_sold}</td><td>${r.margin_pct}%</td><td>${r.quadrant}</td></tr>`).join('')}</tbody>
            </table>
          </div>
        `;
      } else if (tab === 'billing') {
        const [plansRes, subRes, invRes] = await Promise.all([
          apiJson('/saas/plans'),
          apiJson('/billing/subscription'),
          apiJson('/billing/invoices')
        ]);
        const curCode = subRes.subscription?.plan_code;
        body.innerHTML = `
          <div class="saas-grid">
            ${(plansRes.plans || []).map(p => `
              <div class="saas-panel" style="${p.code === curCode ? 'border-color:#f5c842;' : ''}">
                <div style="font-weight:900;font-size:0.95rem;">${p.name} ${p.code === curCode ? '✅' : ''}</div>
                <div style="font-size:0.74rem;opacity:0.75;min-height:32px;margin:4px 0;">${p.description || ''}</div>
                <div style="font-size:1.15rem;font-weight:900;margin:6px 0;">$${p.price_usd_monthly}/mo · ₹${p.price_inr_monthly}/mo</div>
                <div style="font-size:0.72rem;opacity:0.8;margin-bottom:10px;">Branches: ${p.max_branches} · Users: ${p.max_staff}</div>
                <button class="saas-btn" onclick="window.TownsideSaaS.upgradePlan('${p.code}')">${p.code === curCode ? 'Current Plan' : 'Select Plan'}</button>
              </div>
            `).join('')}
          </div>
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:6px;">🧾 Billing Invoices</div>
            ${(invRes.invoices || []).length ? `<table class="saas-table"><thead><tr><th>Invoice</th><th>Plan</th><th>Amount</th><th>Status</th><th>Date</th></tr></thead><tbody>${invRes.invoices.map(i => `<tr><td>${i.invoice_number}</td><td>${i.plan_code}</td><td>${i.currency} ${i.amount}</td><td>${i.status}</td><td>${String(i.created_at).slice(0, 10)}</td></tr>`).join('')}</tbody></table>` : '<div style="font-size:0.78rem;opacity:0.7;">No paid invoices yet.</div>'}
          </div>
        `;
      }
    } catch (err) {
      body.innerHTML = `<div style="color:#f87171;padding:16px;">Error: ${err.message}</div>`;
    }
  }

  function openHub(tab = 'overview') {
    ensureModalDom();
    document.getElementById('saas-hub-overlay').classList.add('open');
    activeSaasTab = tab;
    renderTab(tab);
  }

  function closeHub() {
    document.getElementById('saas-hub-overlay')?.classList.remove('open');
  }

  window.TownsideSaaS = {
    openHub,
    closeHub,
    switchTab: (t) => { activeSaasTab = t; renderTab(t); },
    toggleTheme: toggleUiTheme,
    createBranch: async () => {
      await apiJson('/branches', 'POST', {
        name: document.getElementById('sb-name').value,
        city: document.getElementById('sb-city').value,
        country: document.getElementById('sb-country').value,
        timezone: document.getElementById('sb-tz').value,
        currency_symbol: document.getElementById('sb-curr').value
      });
      await refreshBranchDropdownAndLocale();
      renderTab('branches');
    },
    inviteTeam: async () => {
      const res = await apiJson('/team/invite', 'POST', {
        email: document.getElementById('st-email').value,
        role: document.getElementById('st-role').value
      });
      if (typeof notify === 'function') notify(`✅ Invitation sent${res.dev_invite_token ? ' (Token: ' + res.dev_invite_token + ')' : ''}`);
      renderTab('team');
    },
    saveLocale: async () => {
      await apiJson('/saas/locale-settings', 'PUT', {
        country_code: document.getElementById('sl-country').value,
        currency_code: document.getElementById('sl-ccode').value,
        currency_symbol: document.getElementById('sl-csym').value,
        timezone: document.getElementById('sl-tz').value,
        locale: document.getElementById('sl-locale').value,
        date_format: document.getElementById('sl-datefmt').value,
        tax_system: document.getElementById('sl-taxsys').value,
        tax_label: document.getElementById('sl-taxsys').value,
        default_tax_rate: Number(document.getElementById('sl-taxrate').value),
        city: document.getElementById('sl-city').value,
        custom_domain: document.getElementById('sl-dom').value
      });
      await refreshBranchDropdownAndLocale();
      if (typeof notify === 'function') notify('✅ Global localization & tax saved');
      renderTab('locale');
    },
    sendDailyReport: async () => {
      const r = await apiJson('/reports/daily-summary/send', 'POST', {});
      if (typeof notify === 'function') notify(`📊 Daily report dispatched (${(r.dispatched_channels || []).join(', ') || 'logged'})`);
      renderTab('overview');
    },
    upgradePlan: async (planCode) => {
      const r = await apiJson('/billing/checkout', 'POST', { plan_code: planCode, billing_cycle: 'monthly' });
      if (r.intent?.checkout_url) {
        window.open(r.intent.checkout_url, '_blank');
      } else if (typeof notify === 'function') {
        notify(`💳 Checkout intent prepared (${r.intent?.provider}). Configure gateway keys in .env to go live.`);
      }
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      injectTopbarControls();
      refreshBranchDropdownAndLocale();
    }, 350);
  });
})();
