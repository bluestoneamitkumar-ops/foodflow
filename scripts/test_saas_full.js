'use strict';

/**
 * Full SaaS Platform Automated End-to-End Integration Suite (Phases 1–9)
 * Tests:
 * 1. Health / Readiness check
 * 2. Self-Serve Restaurant Registration, Email Verification & Email Password Reset
 * 3. Worldwide Localization (Currency/Timezone/Tax) & Onboarding Checklist
 * 4. Multi-Branch Management, Quota Limits, Plan Upgrade (Free Trial -> Professional), Invoices & Real Branch Comparison
 * 5. Team Invitations, Accept Invite & Role-Based Permissions
 * 6. Offline POS Idempotent Sync (prevents duplicate bills on retry)
 * 7. Inventory Batch Creation & Expiry Alerts
 * 8. Real Historical AI Forecasting, Menu Recommendations & Daily Business Report
 * 9. SQLite -> PostgreSQL Exporter verification
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { exportSqliteToPostgresSql } = require('./migrate_sqlite_to_postgres');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5098;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `townside_saas_full_${Date.now()}.db`);
const TMP_PG_SQL = path.join(os.tmpdir(), `townside_pg_export_${Date.now()}.sql`);

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`❌ FAIL: ${name}\n   -> ${err.message}`);
  }
}

function req(method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + urlPath);
    const opts = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method,
      headers: { ...headers }
    };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!opts.headers['Content-Type']) opts.headers['Content-Type'] = 'application/json';
      opts.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const r = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function waitForServer(timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await req('GET', '/api/health');
      if (r.status === 200 && r.json?.ok) return;
    } catch (_) { }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('SaaS test server did not start');
}

async function main() {
  const srcDb = new Database(testDbSource(), { readonly: true });
  await srcDb.backup(TMP_DB);
  srcDb.close();

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(PORT),
      CAFE_DB_NAME: TMP_DB,
      CAFE_DB_JOURNAL: 'MEMORY',
      WHATSAPP_DISABLE_AUTO_INIT: '1'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  try {
    await waitForServer();

    let regData;
    let ownerToken;
    let cafeId;
    let itemAId;
    let invItemId;

    await test('Health endpoint reports healthy DB and uptime', async () => {
      const r = await req('GET', '/api/health');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.ok, true);
      assert.strictEqual(r.json.db_ok, true);
    });

    await test('Public SaaS plans catalog exposes Free Trial, Starter, Professional, Enterprise', async () => {
      const r = await req('GET', '/api/saas/plans');
      assert.strictEqual(r.status, 200);
      const codes = r.json.plans.map(p => p.code);
      assert(codes.includes('free_trial') && codes.includes('starter') && codes.includes('professional') && codes.includes('enterprise'));
    });

    await test('Restaurant self-registration creates isolated tenant, primary branch, Free Trial & verification token', async () => {
      const r = await req('POST', '/api/auth/register-restaurant', {
        body: {
          restaurant_name: 'Alpine Bistro Global',
          owner_name: 'Elena Vance',
          email: 'elena@alpinebistro.example',
          password: 'StrongPassword#2026',
          country_code: 'US',
          currency_code: 'USD',
          currency_symbol: '$',
          timezone: 'America/New_York',
          tax_system: 'Sales Tax',
          tax_rate: 8.5,
          city: 'New York'
        }
      });
      assert.strictEqual(r.status, 201, r.text);
      regData = r.json;
      ownerToken = r.json.token;
      cafeId = r.json.cafe.id;
      assert(cafeId && cafeId.startsWith('alpine-bistro'));
      assert(r.json.dev_verification_token);

      // Verify email
      const vr = await req('POST', '/api/auth/verify-email', { body: { token: r.json.dev_verification_token } });
      assert.strictEqual(vr.status, 200);
      assert.strictEqual(vr.json.success, true);
    });

    await test('Email password reset issues token, updates password, revokes prior session, and authenticates new password', async () => {
      const reqReset = await req('POST', '/api/auth/request-password-reset', {
        body: { email: 'elena@alpinebistro.example' }
      });
      assert.strictEqual(reqReset.status, 200);
      assert(reqReset.json.dev_reset_token);

      const confReset = await req('POST', '/api/auth/confirm-password-reset', {
        body: { token: reqReset.json.dev_reset_token, new_password: 'UpdatedPassword#99' }
      });
      assert.strictEqual(confReset.status, 200);

      // Old session revoked
      const oldTry = await req('GET', '/api/branches', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(oldTry.status, 401);

      // Login with new password succeeds
      const reLogin = await req('POST', '/api/auth/login', {
        body: { email: 'elena@alpinebistro.example', password: 'UpdatedPassword#99' }
      });
      assert.strictEqual(reLogin.status, 200, reLogin.text);
      ownerToken = reLogin.json.token;
    });

    await test('Worldwide locale settings update & onboarding checklist progress', async () => {
      const putLoc = await req('PUT', '/api/saas/locale-settings', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { country_code: 'GB', currency_code: 'GBP', currency_symbol: '£', timezone: 'Europe/London', tax_system: 'VAT', default_tax_rate: 20, date_format: 'DD/MM/YYYY' }
      });
      assert.strictEqual(putLoc.status, 200);
      assert.strictEqual(putLoc.json.locale_settings.currency, '£');
      assert.strictEqual(putLoc.json.locale_settings.timezone, 'Europe/London');

      const onb = await req('GET', '/api/saas/onboarding', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(onb.status, 200);
      assert(onb.json.steps.branch_ready);
    });

    await test('Plan limits block 2nd branch on Free Trial until upgraded to Professional, then allow branch + real branch comparison', async () => {
      // 2nd branch should be blocked on Free Trial (max_branches=1)
      const blocked = await req('POST', '/api/branches', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { name: 'Alpine Soho Branch', city: 'London', currency_symbol: '£' }
      });
      assert.strictEqual(blocked.status, 403, `Expected 403 quota block, got ${blocked.status}`);
      assert.strictEqual(blocked.json.upgrade_required, true);

      // Upgrade to Professional plan (test activation)
      const upg = await req('POST', '/api/billing/checkout', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { plan_code: 'professional', billing_cycle: 'monthly', currency: 'GBP', confirm_test_activation: true }
      });
      assert.strictEqual(upg.status, 200, upg.text);
      assert.strictEqual(upg.json.activated, true);
      assert(upg.json.invoice_number);

      // Now 2nd branch succeeds
      const br2 = await req('POST', '/api/branches', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { name: 'Alpine Soho Branch', city: 'London', currency_symbol: '£' }
      });
      assert.strictEqual(br2.status, 201, br2.text);

      // Verify billing invoice recorded
      const invs = await req('GET', '/api/billing/invoices', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(invs.status, 200);
      assert(invs.json.invoices.length >= 1);

      // Real multi-branch comparison returns both branches
      const cmp = await req('GET', '/api/reports/branch-comparison', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(cmp.status, 200);
      assert.strictEqual(cmp.json.branches.length, 2);
    });

    await test('Team invitation & invite acceptance creates branch-scoped cashier with RBAC enforcement', async () => {
      const inv = await req('POST', '/api/team/invite', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { email: 'soho.cashier@alpinebistro.example', role: 'cashier' }
      });
      assert.strictEqual(inv.status, 201);
      assert(inv.json.dev_invite_token);

      const acc = await req('POST', '/api/auth/accept-invite', {
        body: { token: inv.json.dev_invite_token, name: 'Sam Cashier', password: 'CashierPass#88' }
      });
      assert.strictEqual(acc.status, 200);
      assert.strictEqual(acc.json.user.role, 'cashier');

      // Invited cashier cannot change global locale/settings (403)
      const deny = await req('PUT', '/api/saas/locale-settings', {
        headers: { Authorization: `Bearer ${acc.json.token}` },
        body: { currency_symbol: '€' }
      });
      assert.strictEqual(deny.status, 403);
    });

    await test('Offline POS idempotent sync creates order once and deduplicates retries without creating duplicate bills', async () => {
      const cat = await req('POST', '/api/categories', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { name: 'Croissants', slug: 'croissants', icon: '🥐' }
      });
      assert.strictEqual(cat.status, 200, cat.text);

      const item = await req('POST', '/api/menu', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { category_id: cat.json.id, name: 'Butter Croissant', price: 4.5, cost: 1.2 }
      });
      assert.strictEqual(item.status, 200, item.text);
      itemAId = item.json.id;

      const offlineUuid = 'off-uuid-unique-9001';
      const sync1 = await req('POST', '/api/pos/offline-sync', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: {
          transactions: [{
            client_order_uuid: offlineUuid,
            type: 'takeaway',
            customer_name: 'Offline Walk-in',
            payment_method: 'cash',
            amount_paid: 9.0,
            items: [{ menu_item_id: itemAId, qty: 2, unit_price: 4.5 }]
          }]
        }
      });
      assert.strictEqual(sync1.status, 200, sync1.text);
      assert.strictEqual(sync1.json.synced.length, 1, `Expected 1 synced, got: ${sync1.text}`);

      // Re-send same client_order_uuid -> must appear in duplicates, NOT synced!
      const sync2 = await req('POST', '/api/pos/offline-sync', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: {
          transactions: [{
            client_order_uuid: offlineUuid,
            type: 'takeaway',
            customer_name: 'Offline Walk-in',
            payment_method: 'cash',
            amount_paid: 9.0,
            items: [{ menu_item_id: itemAId, qty: 2, unit_price: 4.5 }]
          }]
        }
      });
      assert.strictEqual(sync2.status, 200);
      assert.strictEqual(sync2.json.synced.length, 0);
      assert.strictEqual(sync2.json.duplicates.length, 1);
    });

    await test('Inventory batch expiry alerts & historical AI forecast / menu engineering / daily summary work cleanly', async () => {
      const inv = await req('POST', '/api/inventory', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { name: 'Organic Cream', unit: 'L', current_stock: 5, min_stock: 2, cost_per_unit: 3 }
      });
      assert.strictEqual(inv.status, 200, inv.text);
      invItemId = inv.json.id;

      const soonDate = new Date(Date.now() + 2 * 86400 * 1000).toISOString().slice(0, 10);
      const batch = await req('POST', `/api/inventory/${invItemId}/batches`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: { batch_number: 'LOT-001', quantity: 10, expiry_date: soonDate }
      });
      assert.strictEqual(batch.status, 201);

      const alerts = await req('GET', '/api/inventory/expiry-alerts?days=7', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(alerts.status, 200);
      assert(alerts.json.expiring_soon.some(b => b.batch_number === 'LOT-001'));

      const fc = await req('GET', '/api/ai/sales-forecast', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(fc.status, 200);
      assert.strictEqual(fc.json.data_source, 'historical_sqlite_orders');
      assert.strictEqual(fc.json.forecast_7_days.length, 7);

      const rec = await req('GET', '/api/ai/menu-recommendations', { headers: { Authorization: `Bearer ${ownerToken}` } });
      assert.strictEqual(rec.status, 200);
      assert(rec.json.recommendations.some(r => r.name === 'Butter Croissant'), `Missing Butter Croissant in ${rec.text}`);

      const daily = await req('POST', '/api/reports/daily-summary/send', {
        headers: { Authorization: `Bearer ${ownerToken}` },
        body: {}
      });
      assert.strictEqual(daily.status, 200);
      assert(daily.json.summary.total_orders >= 1);
    });

    await test('SQLite -> PostgreSQL migrator exports valid PG SQL preserving Townside flagship + multi-tenant records', async () => {
      const exp = exportSqliteToPostgresSql({ sqlitePath: TMP_DB, outPath: TMP_PG_SQL });
      assert(exp.bytes > 5000);
      assert(exp.stats.menu_items >= 188, 'Must preserve Townside 188+ menu items');
      assert(exp.stats.cafes >= 2, 'Must include flagship + new SaaS cafe');
      const sqlContent = fs.readFileSync(TMP_PG_SQL, 'utf8');
      assert(sqlContent.includes('INSERT INTO "cafes"'));
      assert(sqlContent.includes('ON CONFLICT (id) DO NOTHING'));
      assert(sqlContent.includes("SELECT setval('orders_id_seq'"));
    });
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => setTimeout(r, 300));
    for (const p of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`, TMP_PG_SQL]) {
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) { }
    }
  }

  console.log(`\nSaaS Platform E2E Result: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch(err => {
  console.error('Fatal SaaS test runner error:', err);
  process.exit(1);
});
