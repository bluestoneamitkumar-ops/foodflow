/**
 * FoodFlow — SaaS Hub UI, Theme Switcher, Branch Selector,
 * Global Localization, AI Forecast, Inventory Expiry & Billing Controls
 * Phase 5: Plans & Billing tab (Razorpay Checkout, invoices) and the plan-status banner.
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
      <button type="button" id="saas-sync-pill" class="saas-pill-btn online" onclick="window.TownsideOfflinePOS?.flushOfflinePosQueue()" title="Offline POS Outbox Status">🟢 POS Synced</button>
      <button type="button" id="saas-theme-btn" class="saas-pill-btn" onclick="window.TownsideSaaS.toggleTheme()" title="Switch Light/Dark Theme">☀️ Light</button>
      <button type="button" class="saas-pill-btn" onclick="window.TownsideSaaS.openHub('overview')" title="Branches, Team, Global Tax, AI Forecast & Plans">🚀 SaaS Hub</button>
    `;
    topbarRight.prepend(wrap);

    // Phase 6: branch switcher sits next to the business name (stays visible on a phone)
    const branchWrap = document.createElement('div');
    branchWrap.className = 'ff-branch-wrap';
    branchWrap.innerHTML = '<select id="saas-branch-select" class="saas-branch-select" title="Branch shown on every screen" aria-label="Branch"></select>';
    const cafeSwitch = document.querySelector('.topbar-actions .admin-cafe-switcher-wrap');
    if (cafeSwitch && cafeSwitch.parentNode) cafeSwitch.parentNode.insertBefore(branchWrap, cafeSwitch.nextSibling);
    else wrap.prepend(branchWrap);

    // Phase 6: the branch switcher really changes what every screen shows (X-Branch-Id on each API call)
    const sel = branchWrap.querySelector('#saas-branch-select');
    sel.addEventListener('change', () => {
      if (window.FF_BRANCH) window.FF_BRANCH.set(sel.value === 'all' ? null : sel.value);
      const label = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent.replace(/^\S+\s/, '') : '';
      if (typeof notify === 'function') notify(`🏪 Now showing: ${label}`);
      // Reload so POS, tables, kitchen, stock and reports all load for the chosen branch
      setTimeout(() => location.reload(), 250);
    });

    applyUiTheme(localStorage.getItem(THEME_KEY) || 'light');
    if (window.TownsideOfflinePOS) window.TownsideOfflinePOS.updateSyncBadge();
  }

  async function refreshBranchDropdownAndLocale() {
    const token = localStorage.getItem('townside_token');
    if (!token) return;
    const apiBase = (typeof API !== 'undefined' && API) ? API : '/api';
    try {
      const [ctx, locRes] = await Promise.all([
        fetch(`${apiBase}/branches/context`).then(r => r.ok ? r.json() : null),
        fetch(`${apiBase}/saas/locale-settings`).then(r => r.ok ? r.json() : null)
      ]);
      const sel = document.getElementById('saas-branch-select');
      const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      if (sel && ctx && Array.isArray(ctx.branches)) {
        const ids = ctx.branches.map(b => String(b.id));
        let saved = window.FF_BRANCH ? window.FF_BRANCH.current() : null;
        if (ctx.locked) {
          // Staff tied to one branch: show it, no choice
          saved = String(ctx.current_branch_id);
          sel.innerHTML = ctx.branches.map(b => `<option value="${b.id}" selected>🏪 ${esc(b.name)}</option>`).join('');
          sel.disabled = true;
          sel.title = 'Your branch';
        } else if (ctx.branches.length > 1) {
          if (saved && !ids.includes(String(saved))) saved = null;
          sel.innerHTML = `<option value="all" ${!saved ? 'selected' : ''}>🏢 All branches</option>` +
            ctx.branches.map(b => `<option value="${b.id}" ${String(b.id) === String(saved) ? 'selected' : ''}>🏪 ${esc(b.name)}${b.is_primary ? ' (main)' : ''}</option>`).join('');
          sel.disabled = false;
          sel.title = 'Branch shown on every screen';
        } else {
          // One branch only (e.g. a single cafe): nothing to switch, keep the header clean
          saved = null;
          sel.innerHTML = '';
        }
        if (window.FF_BRANCH) window.FF_BRANCH.set(ctx.locked ? null : saved);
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
            <div style="font-size:1.05rem;font-weight:900;">🌐 SaaS &amp; Growth Hub</div>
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
        const [br, cmp, sum, inv, trs] = await Promise.all([
          apiJson('/branches'), apiJson('/reports/branch-comparison'), apiJson('/reports/branch-summary'),
          apiJson('/inventory').catch(() => []), apiJson('/inventory/transfers').catch(() => ({ transfers: [] }))
        ]);
        const esc = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        const activeBranches = (br.branches || []).filter(b => b.status === 'active');
        const brOpts = (sel) => activeBranches.map(b => `<option value="${b.id}" ${String(b.id) === String(sel) ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
        const money = (n) => formatMoney(n);
        const summaryPanel = `
          <div class="saas-panel" style="margin-bottom:14px;" id="sb-summary">
            <div style="font-weight:800;margin-bottom:8px;">🏪 Today by branch</div>
            <table class="saas-table">
              <thead><tr><th>Branch</th><th>Orders</th><th>Sales</th><th>Avg bill</th><th>Expenses</th><th>Sales − expenses</th><th>Best seller</th><th>Low stock</th></tr></thead>
              <tbody>
                ${(sum.branches || []).map(b => `<tr><td><b>${esc(b.branch_name)}</b> ${b.is_primary ? '⭐' : ''}</td><td>${b.orders}</td><td>${money(b.sales)}</td><td>${money(b.avg_bill)}</td><td>${money(b.expenses)}</td><td>${money(b.net)}</td><td>${esc(b.top_item || '—')}</td><td>${b.low_stock}</td></tr>`).join('')}
                ${(sum.branches || []).length > 1 ? `<tr><td><b>Total</b></td><td><b>${sum.totals.orders}</b></td><td><b>${money(sum.totals.sales)}</b></td><td></td><td><b>${money(sum.totals.expenses)}</b></td><td><b>${money(sum.totals.net)}</b></td><td></td><td></td></tr>` : ''}
              </tbody>
            </table>
          </div>`;
        const transferPanel = activeBranches.length > 1 ? `
          <div class="saas-panel" style="margin-bottom:14px;" id="sb-transfer">
            <div style="font-weight:800;margin-bottom:8px;">🔁 Move stock between branches</div>
            <div class="saas-form-row">
              <select id="tr-item">${(Array.isArray(inv) ? inv : []).map(i => `<option value="${i.id}">${esc(i.name)} (${esc(i.unit || '')})</option>`).join('')}</select>
              <select id="tr-from" title="From">${brOpts(activeBranches[0] && activeBranches[0].id)}</select>
              <select id="tr-to" title="To">${brOpts(activeBranches[1] && activeBranches[1].id)}</select>
              <input id="tr-qty" type="number" min="0" step="any" placeholder="Quantity" />
              <input id="tr-notes" placeholder="Note (optional)" />
            </div>
            <button class="saas-btn" onclick="window.TownsideSaaS.transferStock()">Move stock</button>
            <table class="saas-table" style="margin-top:10px;">
              <thead><tr><th>When</th><th>Item</th><th>Qty</th><th>From</th><th>To</th><th>By</th></tr></thead>
              <tbody>
                ${((trs && trs.transfers) || []).slice(0, 10).map(t => `<tr><td>${esc((() => { const d = new Date(String(t.created_at || '').replace(' ', 'T') + 'Z'); return isNaN(d) ? String(t.created_at || '') : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); })())}</td><td>${esc(t.item_name)}</td><td>${t.quantity} ${esc(t.unit || '')}</td><td>${esc(t.from_branch_name)}</td><td>${esc(t.to_branch_name)}</td><td>${esc(t.created_by_name || '')}</td></tr>`).join('') || '<tr><td colspan="6" style="opacity:.7">No transfers yet</td></tr>'}
              </tbody>
            </table>
          </div>` : '';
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
          ${summaryPanel}
          ${transferPanel}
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
        const [data, brData] = await Promise.all([apiJson('/team'), apiJson('/branches').catch(() => ({ branches: [] }))]);
        const teamBranches = (brData.branches || []).filter(b => b.status === 'active');
        const branchName = (id) => { const b = teamBranches.find(x => x.id === id); return b ? b.name : (id ? '—' : 'All branches'); };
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
              ${teamBranches.length > 1 ? `<select id="st-branch" title="Works in branch"><option value="">All branches</option>${teamBranches.map(b => `<option value="${b.id}">${String(b.name).replace(/[&<>"']/g, '')}</option>`).join('')}</select>` : ''}
              <button class="saas-btn" onclick="window.TownsideSaaS.inviteTeam()">Send Invite</button>
            </div>
          </div>
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:8px;">Active Organization Users</div>
            <table class="saas-table">
              <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Branch</th><th>Verified</th></tr></thead>
              <tbody>
                ${(data.members || []).map(m => `<tr><td><b>${m.name}</b></td><td>${m.email}</td><td>${m.role}</td><td>${m.role === 'owner' ? 'All branches' : branchName(m.branch_id)}</td><td>${m.email_verified ? '✅' : '⏳'}</td></tr>`).join('')}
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
        const sub = subRes.subscription || {};
        const st = subRes.state || {};
        const curCode = sub.plan_code;
        const inr = (sub.currency || 'INR') === 'INR';
        const cycle = billingCycleChoice;
        const price = (p) => inr
          ? `₹${Number(cycle === 'annual' ? p.price_inr_annual : p.price_inr_monthly).toLocaleString('en-IN')}`
          : `$${Number(cycle === 'annual' ? p.price_usd_annual : p.price_usd_monthly).toLocaleString('en-US')}`;
        const phaseLabel = { complimentary: 'Complimentary', trialing: 'Free trial', active: 'Active', grace: 'Plan ended (grace)', locked: 'Orders paused' }[st.phase] || esc(st.phase || '');
        const phaseColor = { complimentary: '#22c55e', trialing: '#3b82f6', active: '#22c55e', grace: '#f59e0b', locked: '#ef4444' }[st.phase] || '#64748b';
        const endLine = st.phase === 'complimentary' ? 'No payment needed.'
          : st.ends_at ? `${st.phase === 'trialing' || st.phase === 'active' ? 'Ends' : 'Ended'} ${fmtDate(st.ends_at)}${st.days_left > 0 ? ` · ${st.days_left} day${st.days_left === 1 ? '' : 's'} left` : ''}` : '';
        const usage = subRes.usage || {};
        const plan = sub.plan || {};
        const bar = (used, max, label) => {
          const pct = max ? Math.min(100, Math.round((used / max) * 100)) : 0;
          return `<div style="margin:6px 0;font-size:0.74rem;">${label}: <b>${used}</b> / ${max >= 999 ? 'Unlimited' : max}
            <div style="height:6px;border-radius:4px;background:rgba(127,127,127,0.2);margin-top:3px;"><div style="height:6px;border-radius:4px;width:${pct}%;background:${pct >= 90 ? '#ef4444' : 'var(--ff-brand, #3b82f6)'};"></div></div></div>`;
        };
        const canBuy = st.phase !== 'complimentary';
        body.innerHTML = `
          <div class="saas-panel" style="border-left:4px solid ${phaseColor};">
            <div style="display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:flex-start;">
              <div>
                <div style="font-size:0.72rem;opacity:0.7;">Current plan</div>
                <div style="font-size:1.2rem;font-weight:900;margin:2px 0;">${esc(plan.name || st.plan_name || 'Free Trial')} <span style="font-size:0.72rem;padding:2px 8px;border-radius:10px;background:${phaseColor};color:#fff;vertical-align:middle;">${phaseLabel}</span></div>
                <div style="font-size:0.78rem;opacity:0.85;">${esc(endLine)}</div>
                ${st.banner ? `<div style="font-size:0.78rem;margin-top:6px;color:${phaseColor};font-weight:700;">${esc(st.banner.message)}</div>` : ''}
              </div>
              <div style="min-width:220px;flex:1;max-width:340px;">
                ${bar(usage.branches || 0, plan.max_branches || 1, 'Branches')}
                ${bar(usage.staff_users || 0, plan.max_staff || 5, 'Staff logins')}
                ${bar(usage.menu_items || 0, plan.max_menu_items || 100, 'Menu items')}
              </div>
            </div>
          </div>
          ${canBuy ? `
          <div style="display:flex;gap:8px;align-items:center;margin:10px 0;">
            <span style="font-size:0.78rem;opacity:0.8;">Pay</span>
            <button type="button" class="saas-btn ${cycle === 'monthly' ? '' : 'secondary'}" onclick="window.TownsideSaaS.setCycle('monthly')">Monthly</button>
            <button type="button" class="saas-btn ${cycle === 'annual' ? '' : 'secondary'}" onclick="window.TownsideSaaS.setCycle('annual')">Yearly (2 months free)</button>
          </div>
          <div class="saas-grid">
            ${(plansRes.plans || []).filter(p => Number(p.price_inr_monthly) > 0).map(p => `
              <div class="saas-panel" style="${p.code === curCode ? 'border-color:var(--ff-brand, #3b82f6);' : ''}">
                <div style="font-weight:900;font-size:0.95rem;">${esc(p.name)} ${p.code === curCode ? '✅' : ''}</div>
                <div style="font-size:0.74rem;opacity:0.75;min-height:32px;margin:4px 0;">${esc(p.description || '')}</div>
                <div style="font-size:1.15rem;font-weight:900;margin:6px 0;">${price(p)}<span style="font-size:0.72rem;font-weight:600;opacity:0.7;"> / ${cycle === 'annual' ? 'year' : 'month'}</span></div>
                <div style="font-size:0.72rem;opacity:0.8;margin-bottom:10px;">Branches: ${p.max_branches >= 999 ? 'Unlimited' : p.max_branches} · Staff: ${p.max_staff >= 9999 ? 'Unlimited' : p.max_staff} · Menu items: ${Number(p.max_menu_items).toLocaleString('en-IN')}</div>
                <button type="button" class="saas-btn" data-plan="${esc(p.code)}" onclick="window.TownsideSaaS.upgradePlan('${esc(p.code)}')">${p.code === curCode && st.phase === 'active' ? 'Renew' : 'Choose ' + esc(p.name)}</button>
              </div>
            `).join('')}
          </div>
          <div style="font-size:0.72rem;opacity:0.7;margin:4px 0 10px;">Payments are processed by ${subRes.providers?.razorpay?.enabled ? 'Razorpay' : subRes.providers?.stripe?.enabled ? 'Stripe' : 'the payment gateway'}. Card or UPI details never reach this system.</div>
          ` : ''}
          <div class="saas-panel">
            <div style="font-weight:800;margin-bottom:6px;">🧾 Invoices</div>
            ${(invRes.invoices || []).length ? `<table class="saas-table"><thead><tr><th>Invoice</th><th>Plan</th><th>Period</th><th>Amount</th><th>Status</th><th></th></tr></thead><tbody>${invRes.invoices.map(i => `<tr>
              <td>${esc(i.invoice_number)}</td><td>${esc(i.plan_code)}</td>
              <td>${esc(String(i.period_start || '').slice(0, 10))} → ${esc(String(i.period_end || '').slice(0, 10))}</td>
              <td>${esc(i.currency)} ${Number(i.amount).toLocaleString('en-IN')}</td><td>${esc(i.status)}</td>
              <td><button type="button" class="saas-btn secondary" onclick="window.TownsideSaaS.printInvoice('${esc(i.invoice_number)}')">View / Print</button></td></tr>`).join('')}</tbody></table>` : '<div style="font-size:0.78rem;opacity:0.7;">No invoices yet.</div>'}
          </div>
        `;
      }
    } catch (err) {
      body.innerHTML = `<div style="color:#f87171;padding:16px;">Error: ${err.message}</div>`;
    }
  }

  // ── Phase 5: Plans & Billing helpers ──
  let billingCycleChoice = 'monthly';
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = (ms) => { try { return new Date(Number(ms)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { return ''; } };
  const say = (msg) => { if (typeof notify === 'function') notify(msg); else alert(msg); };

  function loadRazorpayScript() {
    if (window.Razorpay) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const sc = document.createElement('script');
      sc.src = 'https://checkout.razorpay.com/v1/checkout.js';
      sc.onload = () => resolve();
      sc.onerror = () => reject(new Error('Could not load Razorpay Checkout. Check the internet connection.'));
      document.head.appendChild(sc);
    });
  }

  async function upgradePlan(planCode) {
    const btn = document.querySelector(`[data-plan="${planCode}"]`);
    if (btn) btn.disabled = true;
    try {
      const r = await apiJson('/billing/checkout', 'POST', { plan_code: planCode, billing_cycle: billingCycleChoice });
      const it = r.intent || {};
      if (it.mode === 'live' && it.provider === 'razorpay') {
        await loadRazorpayScript();
        const rzp = new window.Razorpay({
          key: it.razorpay_key_id,
          order_id: it.reference,
          amount: Math.round(Number(it.amount) * 100),
          currency: it.currency || 'INR',
          name: 'FoodFlow',
          description: `${it.plan_name || planCode} plan for ${it.business_name || 'your business'}`,
          prefill: it.prefill || {},
          handler: async (resp) => {
            try {
              const v = await apiJson('/billing/razorpay/verify', 'POST', resp);
              say(`✅ Payment received. Invoice ${v.invoice_number}.`);
            } catch (e) {
              say('⚠️ Payment done but not confirmed yet: ' + e.message + '. It will update automatically when the gateway confirms.');
            }
            renderTab('billing');
            refreshPlanBanner();
          }
        });
        rzp.on('payment.failed', (resp) => say('❌ Payment failed: ' + ((resp && resp.error && resp.error.description) || 'try again')));
        rzp.open();
      } else if (it.mode === 'live' && it.checkout_url) {
        window.location.href = it.checkout_url;
      } else {
        say('Online payment is not set up on this server yet. Please contact FoodFlow support to change your plan.');
      }
    } catch (e) {
      say('❌ ' + e.message);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function printInvoice(number) {
    try {
      const r = await apiJson('/billing/invoices/' + encodeURIComponent(number));
      const i = r.invoice; const b = r.business || {};
      const w = window.open('', '_blank', 'width=720,height=860');
      if (!w) return say('Allow pop-ups to print the invoice.');
      w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Invoice ${esc(i.invoice_number)}</title>
        <style>body{font-family:system-ui,Segoe UI,Arial,sans-serif;color:#111;margin:32px;}h1{font-size:20px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:18px}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left;font-size:14px}.r{text-align:right}.muted{color:#555;font-size:13px}@media print{button{display:none}}</style></head><body>
        <h1>Subscription invoice</h1><div class="muted">FoodFlow</div>
        <p><b>Invoice:</b> ${esc(i.invoice_number)}<br><b>Date:</b> ${esc(fmtDate(i.paid_at || Date.parse(i.created_at)))}<br><b>Status:</b> ${esc(i.status)}</p>
        <p><b>Billed to:</b> ${esc(i.cafe_name || b.name)}<br><span class="muted">${esc([b.address, b.city].filter(Boolean).join(', '))}${b.email ? '<br>' + esc(b.email) : ''}${b.phone ? '<br>' + esc(b.phone) : ''}</span></p>
        <table><thead><tr><th>Description</th><th>Period</th><th class="r">Amount</th></tr></thead><tbody>
        <tr><td>${esc(i.plan_name)} plan (${esc(i.billing_cycle)})</td><td>${esc(String(i.period_start || '').slice(0, 10))} to ${esc(String(i.period_end || '').slice(0, 10))}</td><td class="r">${esc(i.currency)} ${Number(i.amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td></tr>
        </tbody></table>
        <p class="muted">Paid via ${esc(i.provider)}${i.provider_ref ? ' · Ref ' + esc(i.provider_ref) : ''}</p>
        <button onclick="window.print()">Print</button></body></html>`);
      w.document.close();
    } catch (e) { say('❌ ' + e.message); }
  }

  // Plan-status banner for every signed-in page (reminder 3 days before the end, grace, orders paused)
  async function refreshPlanBanner() {
    let data = null;
    try {
      const res = await fetch(((typeof API !== 'undefined' && API) ? API : '/api') + '/billing/status');
      if (res.ok) data = await res.json();
    } catch (_) { }
    let bar = document.getElementById('ff-plan-banner');
    if (!data || !data.banner) { if (bar) bar.remove(); return; }
    const host = document.querySelector('.main-content');
    if (!host) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'ff-plan-banner';
      bar.setAttribute('role', 'status');
      host.prepend(bar);
    }
    const danger = data.banner.level === 'danger';
    const role = (typeof currentUser !== 'undefined' && currentUser && currentUser.role) || '';
    const isOwner = /owner|admin|superadmin/i.test(role);
    bar.style.cssText = `margin:8px 12px;padding:10px 14px;border-radius:10px;font-size:0.85rem;display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap;background:${danger ? '#fee2e2' : '#fef3c7'};color:${danger ? '#991b1b' : '#92400e'};border:1px solid ${danger ? '#fca5a5' : '#fcd34d'};`;
    bar.innerHTML = `<span>${danger ? '⛔' : '⏳'} ${esc(data.banner.message)}${isOwner ? '' : ' Please tell the owner.'}</span>` +
      (isOwner ? `<button type="button" class="saas-btn" onclick="window.TownsideSaaS.openHub('billing')">Choose a plan</button>` : '');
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
        role: document.getElementById('st-role').value,
        branch_id: document.getElementById('st-branch')?.value || null
      });
      if (typeof notify === 'function') notify(`✅ Invitation sent${res.dev_invite_token ? ' (Token: ' + res.dev_invite_token + ')' : ''}`);
      renderTab('team');
    },
    transferStock: async () => {
      try {
        const r = await apiJson('/inventory/transfers', 'POST', {
          inventory_item_id: Number(document.getElementById('tr-item').value),
          from_branch_id: Number(document.getElementById('tr-from').value),
          to_branch_id: Number(document.getElementById('tr-to').value),
          quantity: Number(document.getElementById('tr-qty').value),
          notes: document.getElementById('tr-notes').value
        });
        if (typeof notify === 'function') notify(`✅ Stock moved (left in source branch: ${r.from_branch_stock})`);
        renderTab('branches');
      } catch (err) {
        if (typeof notify === 'function') notify(`⚠️ ${err.message}`, 'error'); else alert(err.message);
      }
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
    setCycle: (c) => { billingCycleChoice = c === 'annual' ? 'annual' : 'monthly'; renderTab('billing'); },
    upgradePlan,
    printInvoice,
    refreshPlanBanner
  };

  document.addEventListener('DOMContentLoaded', () => {
    setTimeout(() => {
      injectTopbarControls();
      refreshBranchDropdownAndLocale();
      refreshPlanBanner();
      if (/[?&]billing=success/.test(location.search)) openHub('billing');
    }, 350);
    setInterval(refreshPlanBanner, 15 * 60 * 1000);
    // Show the banner right after sign-in too (admin.js calls showDashboardView() once signed in)
    if (typeof window.showDashboardView === 'function' && !window.showDashboardView.__ffPlanBanner) {
      const orig = window.showDashboardView;
      window.showDashboardView = function (...args) {
        const out = orig.apply(this, args);
        setTimeout(refreshPlanBanner, 600);
        return out;
      };
      window.showDashboardView.__ffPlanBanner = true;
    }
  });
})();
