'use strict';

/**
 * FoodFlow — Phase 5: subscriptions & billing.
 *   - billing rules (unit): trial/plan phases, 7-day grace then lock, reminders once per period,
 *     idempotent payments, renewals, first-run notice, Razorpay signature
 *   - server: Razorpay test-mode checkout against a LOCAL mock of the Razorpay API (no network, no real keys),
 *     signed payment callback and webhook, order lock after grace, Townside never locked,
 *     tenant isolation of checkouts and invoices, Super Admin plan controls (audited), menu-item plan limit.
 * Runs the server on a temporary COPY of the test database (scripts/lib/testDb.js).
 *
 *   node scripts/test_phase5_billing.js
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5098;
const MOCK_PORT = 5099;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_phase5_test_${Date.now()}.db`);
const billing = require(path.join(ROOT, 'backend', 'billing.js'));
const totp = require(path.join(ROOT, 'backend', 'totp.js'));
const { createPlatformAdmin } = require(path.join(ROOT, 'backend', 'platform_admin.js'));

const DAY = 86400000;
const RZP_KEY_ID = 'rzp_test_localmock';
const RZP_SECRET = 'local-test-secret-' + crypto.randomBytes(6).toString('hex');
const RZP_WEBHOOK_SECRET = 'local-webhook-secret-' + crypto.randomBytes(6).toString('hex');
const TOWN_PIN = 'Townside#Phase5-1';
const SA_EMAIL = 'platform.billing@foodflow.test';
const SA_PASSWORD = 'Billing#Platform-2026x';
const GAMMA_ID = 'cafe-gamma-p5';
const GAMMA_PHONE = '9000000055';
const GAMMA_PIN = 'Gamma#Phase5-55';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}
function req(method, urlPath, { headers = {}, body = null, raw = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + urlPath);
    const opts = { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { ...headers } };
    let payload = null;
    if (raw != null) payload = raw;
    else if (body) payload = JSON.stringify(body);
    if (payload != null) { opts.headers['Content-Type'] = 'application/json'; opts.headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null; try { json = JSON.parse(text); } catch (_) { }
        resolve({ status: res.statusCode, text, json });
      });
    });
    r.on('error', reject);
    if (payload != null) r.write(payload);
    r.end();
  });
}
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const sig = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

// ── Unit tests on an in-memory database ──
function memDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE cafes (id TEXT PRIMARY KEY, name TEXT, status TEXT DEFAULT 'active');
    CREATE TABLE saas_plans (code TEXT PRIMARY KEY, name TEXT, price_usd_monthly REAL, price_usd_annual REAL, price_inr_monthly REAL, price_inr_annual REAL, max_branches INTEGER, max_staff INTEGER, max_menu_items INTEGER, features_json TEXT DEFAULT '{}');
    CREATE TABLE tenant_subscriptions (cafe_id TEXT PRIMARY KEY, plan_code TEXT, status TEXT, billing_cycle TEXT DEFAULT 'monthly', currency TEXT, trial_ends_at INTEGER, current_period_start INTEGER, current_period_end INTEGER, gateway_provider TEXT, gateway_customer_id TEXT, gateway_subscription_id TEXT, cancel_at_period_end INTEGER DEFAULT 0, updated_at TEXT);
    CREATE TABLE billing_invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, cafe_id TEXT NOT NULL, invoice_number TEXT UNIQUE NOT NULL, plan_code TEXT NOT NULL, billing_cycle TEXT, amount REAL, currency TEXT, status TEXT, provider TEXT, provider_ref TEXT, period_start TEXT, period_end TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE notification_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, cafe_id TEXT, channel TEXT, recipient TEXT, subject TEXT, body_preview TEXT, status TEXT, provider TEXT, error_message TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE menu_items (id INTEGER PRIMARY KEY, cafe_id TEXT);
    INSERT INTO saas_plans VALUES ('free_trial','Free Trial',0,0,0,0,1,5,100,'{}'), ('starter','Starter',29,290,999,9990,1,10,250,'{}');
    INSERT INTO cafes (id, name) VALUES ('townside','Townside Cafe'), ('alpha','Alpha Kitchen'), ('beta','Beta Bakes');
  `);
  return db;
}
const setSub = (db, cafeId, plan, status, end, provider = null) =>
  db.prepare(`INSERT OR REPLACE INTO tenant_subscriptions (cafe_id, plan_code, status, trial_ends_at, current_period_start, current_period_end, gateway_provider)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(cafeId, plan, status, status === 'trialing' ? end : null, end - 30 * DAY, end, provider);

async function unitTests() {
  await test('Billing phases: trial, 3-day reminder, 7-day grace, then locked; Townside always complimentary', async () => {
    const db = memDb(); billing.ensureBillingSchema(db);
    const now = Date.now();
    setSub(db, 'alpha', 'free_trial', 'trialing', now + 10 * DAY);
    let st = await billing.billingState(db, 'alpha', now);
    assert.strictEqual(st.phase, 'trialing'); assert.strictEqual(st.banner, null); assert(st.can_take_orders);
    setSub(db, 'alpha', 'free_trial', 'trialing', now + 2 * DAY);
    st = await billing.billingState(db, 'alpha', now);
    assert.strictEqual(st.days_left, 2); assert.strictEqual(st.banner.level, 'warn'); assert(/ends in 2 days/.test(st.banner.message));
    setSub(db, 'alpha', 'free_trial', 'trialing', now - 2 * DAY);
    st = await billing.billingState(db, 'alpha', now);
    assert.strictEqual(st.phase, 'grace'); assert(st.can_take_orders, 'orders must still work during grace'); assert.strictEqual(st.grace_days_left, 5);
    setSub(db, 'alpha', 'starter', 'active', now - 8 * DAY);
    st = await billing.billingState(db, 'alpha', now);
    assert.strictEqual(st.phase, 'locked'); assert.strictEqual(st.can_take_orders, false); assert(/data/.test(st.banner.message));
    setSub(db, 'alpha', 'starter', 'past_due', now + 5 * DAY);
    assert.strictEqual((await billing.billingState(db, 'alpha', now)).phase, 'grace', 'past_due counts as ended');
    setSub(db, 'townside', 'free_trial', 'trialing', now - 400 * DAY);
    st = await billing.billingState(db, 'townside', now);
    assert.strictEqual(st.phase, 'complimentary'); assert(st.can_take_orders); assert.strictEqual(st.banner, null);
  });

  await test('Daily job: each reminder, grace start and lock is recorded once per period, as an in-app notice only', async () => {
    const db = memDb(); billing.ensureBillingSchema(db);
    const now = Date.now();
    setSub(db, 'alpha', 'free_trial', 'trialing', now + 2.5 * DAY);
    setSub(db, 'beta', 'starter', 'active', now - 9 * DAY);
    setSub(db, 'townside', 'free_trial', 'trialing', now - 30 * DAY);
    const r1 = await billing.runBillingSweep(db, now);
    const kinds = r1.events.map(e => `${e.cafe_id}:${e.kind}`).sort();
    assert.deepStrictEqual(kinds, ['alpha:reminder_3d', 'beta:locked']);
    assert.strictEqual((await billing.runBillingSweep(db, now + 3600000)).events.length, 0, 'second run must not repeat events');
    const r3 = await billing.runBillingSweep(db, now + 2 * DAY);
    assert.deepStrictEqual(r3.events.map(e => e.kind), ['reminder_1d']);
    const r4 = await billing.runBillingSweep(db, now + 4 * DAY);
    assert.deepStrictEqual(r4.events.map(e => e.kind), ['grace_started']);
    const notes = db.prepare('SELECT cafe_id, channel FROM notification_logs').all();
    assert(notes.every(n => n.channel === 'in_app'), 'billing job must not send WhatsApp/email');
    assert(!notes.some(n => n.cafe_id === 'townside'), 'Townside must never get billing notices');
  });

  await test('A payment activates the plan once; the same payment again changes nothing; renewals add on after the current period', async () => {
    const db = memDb(); billing.ensureBillingSchema(db);
    const now = Date.now();
    setSub(db, 'alpha', 'free_trial', 'trialing', now - 3 * DAY);
    const a = await billing.activatePayment(db, { cafeId: 'alpha', planCode: 'starter', cycle: 'monthly', amount: 999, currency: 'INR', provider: 'razorpay', providerRef: 'pay_1', now });
    assert.strictEqual(a.duplicate, false);
    assert(/^FF-\d{6}-00001$/.test(a.invoice.invoice_number), a.invoice.invoice_number);
    assert.strictEqual(a.invoice.cafe_name, 'Alpha Kitchen');
    let sub = db.prepare("SELECT * FROM tenant_subscriptions WHERE cafe_id = 'alpha'").get();
    assert.strictEqual(sub.status, 'active'); assert.strictEqual(sub.trial_ends_at, null);
    assert.strictEqual(sub.current_period_end, now + 30 * DAY);
    const again = await billing.activatePayment(db, { cafeId: 'alpha', planCode: 'starter', cycle: 'monthly', amount: 999, currency: 'INR', provider: 'razorpay', providerRef: 'pay_1', now: now + 1000 });
    assert.strictEqual(again.duplicate, true);
    assert.strictEqual(db.prepare("SELECT current_period_end e FROM tenant_subscriptions WHERE cafe_id = 'alpha'").get().e, now + 30 * DAY);
    const renew = await billing.activatePayment(db, { cafeId: 'alpha', planCode: 'starter', cycle: 'monthly', amount: 999, currency: 'INR', provider: 'razorpay', providerRef: 'pay_2', now: now + 20 * DAY });
    assert(/00002$/.test(renew.invoice.invoice_number));
    sub = db.prepare("SELECT * FROM tenant_subscriptions WHERE cafe_id = 'alpha'").get();
    assert.strictEqual(sub.current_period_end, now + 60 * DAY, 'renewal must not lose the 10 paid days left');
    assert.strictEqual((await billing.billingState(db, 'alpha', now + 20 * DAY)).phase, 'active');
  });

  await test('First start of Phase 5: a business whose trial ended long ago gets the full 7 days\' notice, once', async () => {
    const db = memDb();
    db.exec("CREATE TABLE IF NOT EXISTS billing_events (id INTEGER PRIMARY KEY AUTOINCREMENT, cafe_id TEXT NOT NULL, kind TEXT NOT NULL, period_end INTEGER NOT NULL DEFAULT 0, detail TEXT, created_at INTEGER NOT NULL, UNIQUE(cafe_id, kind, period_end))");
    const now = Date.now();
    setSub(db, 'alpha', 'free_trial', 'trialing', now - 60 * DAY);
    setSub(db, 'beta', 'starter', 'active', now + 10 * DAY);
    billing.ensureBillingSchema(db);
    const st = await billing.billingState(db, 'alpha');
    assert.strictEqual(st.phase, 'grace', 'long-expired trial must get grace, not an instant lock');
    assert.strictEqual((await billing.billingState(db, 'beta')).ends_at, now + 10 * DAY, 'running plans untouched');
    setSub(db, 'alpha', 'free_trial', 'trialing', now - 60 * DAY);
    billing.ensureBillingSchema(db);
    assert.strictEqual((await billing.billingState(db, 'alpha')).phase, 'locked', 'the notice is given only once');
  });

  await test('Razorpay payment signature: only HMAC(order|payment, key secret) is accepted', async () => {
    const good = sig('s3cret', 'order_1|pay_1');
    assert(billing.verifyRazorpayPaymentSignature('s3cret', 'order_1', 'pay_1', good));
    assert(!billing.verifyRazorpayPaymentSignature('s3cret', 'order_1', 'pay_2', good));
    assert(!billing.verifyRazorpayPaymentSignature('other', 'order_1', 'pay_1', good));
    assert(!billing.verifyRazorpayPaymentSignature('', 'order_1', 'pay_1', good));
    assert(!billing.verifyRazorpayPaymentSignature('s3cret', 'order_1', 'pay_1', ''));
  });

  await test('Checkout text carries the platform name, never Townside\'s', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'backend', 'services', 'paymentGateway.js'), 'utf8');
    assert(!/Townside/i.test(src), 'paymentGateway.js mentions Townside');
  });
}

// ── Local stand-in for the Razorpay Orders API ──
function startMockRazorpay() {
  let n = 0;
  const seen = [];
  const srv = http.createServer((rq, rs) => {
    let b = '';
    rq.on('data', c => { b += c; });
    rq.on('end', () => {
      const authOk = rq.headers.authorization === 'Basic ' + Buffer.from(`${RZP_KEY_ID}:${RZP_SECRET}`).toString('base64');
      if (rq.method === 'POST' && rq.url === '/v1/orders' && authOk) {
        const body = JSON.parse(b || '{}');
        seen.push(body);
        n++;
        rs.writeHead(200, { 'Content-Type': 'application/json' });
        return rs.end(JSON.stringify({ id: `order_mock${Date.now()}${n}`, entity: 'order', amount: body.amount, currency: body.currency, receipt: body.receipt, status: 'created', notes: body.notes }));
      }
      rs.writeHead(401, { 'Content-Type': 'application/json' });
      rs.end(JSON.stringify({ error: { description: 'mock: bad request' } }));
    });
  });
  return new Promise(res => srv.listen(MOCK_PORT, '127.0.0.1', () => res({ srv, seen })));
}

async function main() {
  await unitTests();

  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    createPlatformAdmin(pre, { email: SA_EMAIL, name: 'Billing Test Admin', password: SA_PASSWORD });
    pre.prepare(`INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES (?, ?, 'Gamma Plan Cafe', 'active', ?, ?)`).run(GAMMA_ID, GAMMA_ID, GAMMA_PHONE, GAMMA_PIN);
    pre.close();
  }
  const mock = await startMockRazorpay();

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0',
      BILLING_JOB_DISABLE: '1',
      RAZORPAY_KEY_ID: RZP_KEY_ID, RAZORPAY_KEY_SECRET: RZP_SECRET, RAZORPAY_WEBHOOK_SECRET: RZP_WEBHOOK_SECRET,
      RAZORPAY_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
      STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: ''
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });

  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const register = async (name) => {
      const r = await req('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: name, owner_name: 'Test Owner', email: `owner.${crypto.randomBytes(4).toString('hex')}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      assert.strictEqual(r.status, 201, r.text.slice(0, 300));
      return { tok: r.json.token, id: r.json.cafe.id };
    };
    const A = await register('Alpha Billing Kitchen');
    const B = await register('Beta Billing Bakes');
    const lt = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: '7696639192', passcode: TOWN_PIN } });
    assert.strictEqual(lt.status, 200, 'Townside login: ' + lt.text);
    const townTok = lt.json.token;
    const s1 = await req('POST', '/api/platform/auth/login', { body: { email: SA_EMAIL, password: SA_PASSWORD } });
    const s2 = await req('POST', '/api/platform/auth/verify-mfa', { body: { challenge_token: s1.json.challenge_token, code: totp.generateCode(s1.json.mfa_secret) } });
    assert.strictEqual(s2.status, 200, s2.text);
    const saTok = s2.json.token;

    // One dish for Alpha so orders can be placed; helper to move Alpha's trial end.
    const db = new Database(TMP_DB);
    const catId = db.prepare("INSERT INTO categories (cafe_id, name, slug, icon, active, sort_order) VALUES (?, 'Mains', ?, '🍛', 1, 1)").run(A.id, 'alpha_mains_' + Date.now()).lastInsertRowid;
    const itemId = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, price, cost, veg, available) VALUES (?, ?, ?, 150, 50, 1, 1)').run(A.id, catId, 'Alpha Thali').lastInsertRowid;
    const setTrialEnd = (cafeId, end) => db.prepare("UPDATE tenant_subscriptions SET status = 'trialing', plan_code = 'free_trial', trial_ends_at = ?, current_period_end = ?, gateway_provider = NULL WHERE cafe_id = ?").run(end, end, cafeId);
    const order = (tok, cafeId) => req('POST', tok ? '/api/orders' : `/api/orders?cafe=${encodeURIComponent(cafeId)}`, {
      headers: tok ? auth(tok) : {}, body: { type: 'takeaway', customer_name: 'Billing Guest', items: [{ menu_item_id: itemId, qty: 1 }] }
    });

    await test('A new business starts on a 14-day trial and every page can read its status', async () => {
      const r = await req('GET', '/api/billing/status', { headers: auth(A.tok) });
      assert.strictEqual(r.status, 200, r.text);
      assert.strictEqual(r.json.phase, 'trialing');
      assert(r.json.days_left >= 13 && r.json.days_left <= 14, 'days_left ' + r.json.days_left);
      assert.strictEqual(r.json.can_take_orders, true);
      const full = await req('GET', '/api/billing/subscription', { headers: auth(A.tok) });
      assert.strictEqual(full.status, 200);
      assert.strictEqual(full.json.state.phase, 'trialing');
      assert.strictEqual(full.json.subscription.currency, 'INR');
    });

    await test('During the 7 days\' grace orders still work and the owner sees a warning', async () => {
      setTrialEnd(A.id, Date.now() - 2 * DAY);
      const st = await req('GET', '/api/billing/status', { headers: auth(A.tok) });
      assert.strictEqual(st.json.phase, 'grace');
      assert(st.json.banner && /New orders stop in 5 days/.test(st.json.banner.message), JSON.stringify(st.json.banner));
      const o = await order(A.tok);
      assert([200, 201].includes(o.status), `order during grace -> ${o.status} ${o.text.slice(0, 200)}`);
    });

    await test('After grace: new POS and QR orders are refused (402), old orders stay readable', async () => {
      setTrialEnd(A.id, Date.now() - 8 * DAY);
      const pos = await order(A.tok);
      assert.strictEqual(pos.status, 402, `POS order after grace -> ${pos.status}`);
      assert.strictEqual(pos.json.code, 'SUBSCRIPTION_LOCKED');
      const qr = await order(null, A.id);
      assert.strictEqual(qr.status, 402, `QR order after grace -> ${qr.status} ${qr.text.slice(0, 200)}`);
      const sync = await req('POST', '/api/pos/offline-sync', { headers: auth(A.tok), body: { orders: [] } });
      assert.strictEqual(sync.status, 402, `offline sync after grace -> ${sync.status}`);
      const list = await req('GET', '/api/orders', { headers: auth(A.tok) });
      assert.strictEqual(list.status, 200, 'old orders must stay readable');
      assert(/Billing Guest/.test(list.text), 'grace-period order missing from list');
      const br = await req('POST', '/api/branches', { headers: auth(A.tok), body: { name: 'Second', city: 'Pune' } });
      assert.strictEqual(br.status, 403);
    });

    await test('Townside is never locked, even with an old trial date in its row', async () => {
      db.prepare("UPDATE tenant_subscriptions SET status = 'trialing', trial_ends_at = ?, current_period_end = ? WHERE cafe_id = 'townside'").run(Date.now() - 100 * DAY, Date.now() - 100 * DAY);
      const st = await req('GET', '/api/billing/status', { headers: auth(townTok) });
      assert.strictEqual(st.json.phase, 'complimentary');
      const twItem = db.prepare("SELECT id FROM menu_items WHERE cafe_id = 'townside' AND COALESCE(available,1) = 1 LIMIT 1").get();
      if (twItem) {
        const o = await req('POST', '/api/orders', { headers: auth(townTok), body: { type: 'takeaway', customer_name: 'Townside Billing Check', items: [{ menu_item_id: twItem.id, qty: 1 }] } });
        assert.notStrictEqual(o.status, 402, 'Townside order was blocked');
      }
      const co = await req('POST', '/api/billing/checkout', { headers: auth(townTok), body: { plan_code: 'starter' } });
      assert.strictEqual(co.status, 400, 'Townside must not be asked to pay');
    });

    let orderId;
    await test('Razorpay test-mode checkout: the server creates the order with the plan\'s own price', async () => {
      const r = await req('POST', '/api/billing/checkout', { headers: auth(A.tok), body: { plan_code: 'starter', billing_cycle: 'monthly' } });
      assert.strictEqual(r.status, 200, r.text.slice(0, 300));
      assert.strictEqual(r.json.intent.mode, 'live');
      assert.strictEqual(r.json.intent.provider, 'razorpay');
      assert.strictEqual(r.json.intent.razorpay_key_id, RZP_KEY_ID);
      assert.strictEqual(r.json.activated, false);
      orderId = r.json.intent.reference;
      const sent = mock.seen[mock.seen.length - 1];
      assert.strictEqual(sent.amount, 99900, 'Starter is ₹999 = 99900 paise');
      assert.strictEqual(sent.notes.cafe_id, A.id);
      const trial = await req('POST', '/api/billing/checkout', { headers: auth(A.tok), body: { plan_code: 'free_trial' } });
      assert.strictEqual(trial.status, 400, 'the free trial cannot be bought');
    });

    await test('A forged or another business\'s payment never activates a plan', async () => {
      const bad = await req('POST', '/api/billing/razorpay/verify', { headers: auth(A.tok), body: { razorpay_order_id: orderId, razorpay_payment_id: 'pay_forged', razorpay_signature: 'deadbeef' } });
      assert.strictEqual(bad.status, 400);
      const other = await req('POST', '/api/billing/razorpay/verify', { headers: auth(B.tok), body: { razorpay_order_id: orderId, razorpay_payment_id: 'pay_x', razorpay_signature: sig(RZP_SECRET, `${orderId}|pay_x`) } });
      assert.strictEqual(other.status, 404, 'Beta must not be able to use Alpha\'s checkout');
      const st = await req('GET', '/api/billing/status', { headers: auth(A.tok) });
      assert.strictEqual(st.json.phase, 'locked', 'plan changed by a forged payment');
    });

    let invoiceNo;
    await test('A signed payment activates the plan, writes one invoice and reopens orders; repeating it changes nothing', async () => {
      const payId = 'pay_mock_' + Date.now();
      const body = { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig(RZP_SECRET, `${orderId}|${payId}`) };
      const ok = await req('POST', '/api/billing/razorpay/verify', { headers: auth(A.tok), body });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.strictEqual(ok.json.activated, true);
      invoiceNo = ok.json.invoice_number;
      assert(/^FF-\d{6}-\d{5}$/.test(invoiceNo), invoiceNo);
      const st = await req('GET', '/api/billing/status', { headers: auth(A.tok) });
      assert.strictEqual(st.json.phase, 'active');
      assert(st.json.days_left >= 29, 'days_left ' + st.json.days_left);
      const o = await order(A.tok);
      assert([200, 201].includes(o.status), `order after payment -> ${o.status}`);
      const end1 = db.prepare('SELECT current_period_end e FROM tenant_subscriptions WHERE cafe_id = ?').get(A.id).e;
      const again = await req('POST', '/api/billing/razorpay/verify', { headers: auth(A.tok), body });
      assert.strictEqual(again.json.duplicate, true);
      assert.strictEqual(db.prepare('SELECT current_period_end e FROM tenant_subscriptions WHERE cafe_id = ?').get(A.id).e, end1);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM billing_invoices WHERE cafe_id = ?').get(A.id).n, 1);
    });

    await test('Webhook: only correctly signed events count, amounts must match, and each payment counts once', async () => {
      const co = await req('POST', '/api/billing/checkout', { headers: auth(B.tok), body: { plan_code: 'professional', billing_cycle: 'annual' } });
      assert.strictEqual(co.status, 200, co.text.slice(0, 200));
      const ref = co.json.intent.reference;
      const ev = (amount, payId) => JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: payId, order_id: ref, amount, currency: 'INR', status: 'captured' } } } });
      const unsigned = ev(2499000, 'pay_wh_1');
      const forged = await req('POST', '/api/billing/webhook?provider=razorpay', { raw: unsigned, headers: { 'x-razorpay-signature': sig('wrong', unsigned) } });
      assert.strictEqual(forged.status, 401);
      const wrongAmt = ev(100, 'pay_wh_cheap');
      const r0 = await req('POST', '/api/billing/webhook?provider=razorpay', { raw: wrongAmt, headers: { 'x-razorpay-signature': sig(RZP_WEBHOOK_SECRET, wrongAmt) } });
      assert.strictEqual(r0.status, 200); assert.strictEqual(r0.json.handled, false);
      // Signed over the exact bytes: extra spaces in the JSON must still verify
      const good = ev(2499000, 'pay_wh_1').replace('{', '{ ');
      const r1 = await req('POST', '/api/billing/webhook?provider=razorpay', { raw: good, headers: { 'x-razorpay-signature': sig(RZP_WEBHOOK_SECRET, good) } });
      assert.strictEqual(r1.status, 200, r1.text); assert.strictEqual(r1.json.handled, true, r1.text);
      const r2 = await req('POST', '/api/billing/webhook?provider=razorpay', { raw: good, headers: { 'x-razorpay-signature': sig(RZP_WEBHOOK_SECRET, good) } });
      assert.strictEqual(r2.json.duplicate, true);
      const sub = db.prepare('SELECT * FROM tenant_subscriptions WHERE cafe_id = ?').get(B.id);
      assert.strictEqual(sub.plan_code, 'professional'); assert.strictEqual(sub.billing_cycle, 'annual'); assert.strictEqual(sub.status, 'active');
      assert(sub.current_period_end > Date.now() + 360 * DAY);
      assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM billing_invoices WHERE cafe_id = ?').get(B.id).n, 1);
    });

    await test('Each business sees only its own invoices', async () => {
      const mine = await req('GET', `/api/billing/invoices/${invoiceNo}`, { headers: auth(A.tok) });
      assert.strictEqual(mine.status, 200);
      assert.strictEqual(mine.json.invoice.plan_name, 'Starter');
      assert.strictEqual(mine.json.business.name, 'Alpha Billing Kitchen');
      const theirs = await req('GET', `/api/billing/invoices/${invoiceNo}`, { headers: auth(B.tok) });
      assert.strictEqual(theirs.status, 404);
      const list = await req('GET', '/api/billing/invoices', { headers: auth(B.tok) });
      assert(!list.text.includes(invoiceNo), 'Alpha invoice in Beta list');
      const sw = await req('GET', `/api/billing/invoices?cafe=${A.id}`, { headers: auth(B.tok) });
      assert(sw.status === 403 || !sw.text.includes(invoiceNo), 'tenant switch leaked an invoice');
      const pub = await req('GET', '/api/billing/invoices');
      assert.strictEqual(pub.status, 401);
    });

    await test('Super Admin sets a plan by hand (reason required, audited), sees invoices and can run the daily job; owners cannot', async () => {
      const noReason = await req('PUT', `/api/master/cafes/${A.id}/subscription`, { headers: auth(saTok), body: { plan_code: 'professional', days: 30 } });
      assert.strictEqual(noReason.status, 400);
      const badPlan = await req('PUT', `/api/master/cafes/${A.id}/subscription`, { headers: auth(saTok), body: { plan_code: 'gold', days: 30, reason: 'x' } });
      assert.strictEqual(badPlan.status, 400);
      const town = await req('PUT', '/api/master/cafes/townside/subscription', { headers: auth(saTok), body: { plan_code: 'starter', days: 30, reason: 'x' } });
      assert.strictEqual(town.status, 400);
      const ok = await req('PUT', `/api/master/cafes/${A.id}/subscription`, { headers: auth(saTok), body: { plan_code: 'professional', days: 60, reason: 'Launch partner (test)' } });
      assert.strictEqual(ok.status, 200, ok.text);
      assert.strictEqual(ok.json.state.phase, 'active');
      assert.strictEqual(ok.json.state.complimentary, true);
      const audit = db.prepare("SELECT * FROM platform_audit WHERE action = 'SUBSCRIPTION_SET' AND target_business = ?").get(A.id);
      assert(audit && /Launch partner/.test(audit.detail), 'SUBSCRIPTION_SET not audited');
      const inv = await req('GET', `/api/platform/cafes/${A.id}/invoices`, { headers: auth(saTok) });
      assert.strictEqual(inv.status, 200); assert(inv.json.invoices.length >= 1);
      const sweep = await req('POST', '/api/platform/billing/run-sweep', { headers: auth(saTok) });
      assert.strictEqual(sweep.status, 200); assert(sweep.json.checked >= 3);
      const ov = await req('GET', '/api/platform/overview', { headers: auth(saTok) });
      assert.strictEqual(ov.status, 200);
      const row = ov.json.businesses.find(b => b.id === A.id);
      assert.strictEqual(row.billing_phase, 'active');
      assert('locked' in ov.json.totals && 'in_grace' in ov.json.totals);
      for (const [m, p] of [['PUT', `/api/master/cafes/${A.id}/subscription`], ['GET', `/api/platform/cafes/${A.id}/invoices`], ['POST', '/api/platform/billing/run-sweep']]) {
        const r = await req(m, p, { headers: auth(A.tok), body: m === 'GET' ? null : { plan_code: 'enterprise', days: 999, reason: 'self' } });
        assert.strictEqual(r.status, 403, `owner reached ${m} ${p} -> ${r.status}`);
      }
    });

    await test('Plan limit: a business at its menu-item limit cannot add more dishes', async () => {
      db.prepare("UPDATE tenant_subscriptions SET plan_code = 'starter' WHERE cafe_id = ?").run(A.id);
      db.prepare("UPDATE saas_plans SET max_menu_items = 1 WHERE code = 'starter'").run();
      const r = await req('POST', '/api/menu', { headers: auth(A.tok), body: { category_id: catId, name: 'Second Dish', price: 99, cost: 30 } });
      db.prepare("UPDATE saas_plans SET max_menu_items = 250 WHERE code = 'starter'").run();
      assert.strictEqual(r.status, 403, `menu limit -> ${r.status} ${r.text.slice(0, 200)}`);
      assert.strictEqual(r.json.upgrade_required, true);
      const r2 = await req('POST', '/api/menu', { headers: auth(A.tok), body: { category_id: catId, name: 'Second Dish', price: 99, cost: 30 } });
      assert.strictEqual(r2.status, 200, r2.text.slice(0, 200));
    });

    await test('Browser: the owner sees the "orders paused" banner and the Plans & Billing tab with prices and invoices', async () => {
      db.prepare("UPDATE tenant_subscriptions SET status = 'trialing', plan_code = 'free_trial', trial_ends_at = ?, current_period_end = ? WHERE cafe_id = ?").run(Date.now() - 9 * DAY, Date.now() - 9 * DAY, GAMMA_ID);
      let chromium;
      try { ({ chromium } = require('playwright')); } catch (_) { console.log('   (playwright not installed: browser check skipped)'); return; }
      const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
      try {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
        await page.click('#admin-tab-pin');
        await page.fill('#admin-input-phone-pin', GAMMA_PHONE);
        await page.fill('#admin-input-passcode', GAMMA_PIN);
        await page.click('#btn-admin-verify-pin');
        await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
        await page.waitForSelector('#ff-plan-banner', { timeout: 15000 });
        const banner = await page.textContent('#ff-plan-banner');
        assert(/New orders are paused/.test(banner), 'banner text: ' + banner);
        await page.click('#ff-plan-banner button');
        await page.waitForSelector('#saas-hub-body [data-plan="starter"]', { timeout: 10000 });
        const hub = await page.textContent('#saas-hub-overlay');
        assert(/Orders paused/.test(hub), 'phase label missing');
        assert(/₹999/.test(hub) && /₹2,499/.test(hub), 'INR prices missing');
        assert(!/Townside/i.test(hub), 'hub shows Townside text to another business');
        await page.click('button:has-text("Yearly")');
        await page.waitForFunction(() => /₹9,990/.test(document.getElementById('saas-hub-body').textContent));
        fs.mkdirSync(path.join(ROOT, 'test-results', 'ui'), { recursive: true });
        await page.screenshot({ path: path.join(ROOT, 'test-results', 'ui', 'phase5-billing-locked.png') });
        assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join(' | '));
      } finally { await browser.close(); }
    });

    db.close();
  } finally {
    child.kill();
    mock.srv.close();
    await new Promise(r => setTimeout(r, 300));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }

  console.log(`\nPhase 5 billing: ${passed} passed, ${failed} failed`);
  if (failed) {
    console.log('--- server log (tail) ---\n' + logs.split('\n').slice(-40).join('\n'));
    process.exit(1);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
