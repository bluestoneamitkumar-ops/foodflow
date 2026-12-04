'use strict';

/**
 * FoodFlow — browser walkthrough of the Super Admin console and the Business Owner overview.
 *   node scripts/e2e_console.js
 */

const assert = require('assert');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5091;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_e2e_console_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'e2e');
const totp = require(path.join(ROOT, 'backend', 'totp.js'));
const { createPlatformAdmin } = require(path.join(ROOT, 'backend', 'platform_admin.js'));

const TOWN_PIN = 'Town#Console-E2E';
const SA_EMAIL = 'platform.e2e@foodflow.test';
const SA_PASSWORD = 'E2E#Platform-Console-9';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (err) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${err.message}`); }
}
function get(p) {
  return new Promise((resolve, reject) => {
    http.get(BASE + p, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  {
    const pre = new Database(TMP_DB);
    pre.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    pre.prepare(`INSERT INTO cafes (id, slug, name, status, phone, city) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', '9000000002', 'Ludhiana')`).run();
    createPlatformAdmin(pre, { email: SA_EMAIL, name: 'E2E Admin', password: SA_PASSWORD });
    pre.prepare("INSERT INTO orders (order_number, type, customer_name, subtotal, total, payment_status, status, cafe_id, created_at) VALUES ('E2E-CON-1', 'dine-in', 'E2E Guest', 450, 450, 'paid', 'paid', 'townside', CURRENT_TIMESTAMP)").run();
    pre.close();
  }

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const pageErrors = [];
  try {
    for (let i = 0; i < 80; i++) { try { if (await get('/api/public/cafe-info') === 200) break; } catch (_) { } await new Promise(r => setTimeout(r, 250)); }

    await test('Owner sees a live business overview on the dashboard (desktop and phone)', async () => {
      for (const vp of [{ width: 1366, height: 850 }, { width: 390, height: 844 }]) {
        const ctx = await browser.newContext({ viewport: vp });
        const page = await ctx.newPage();
        page.on('pageerror', e => pageErrors.push(`owner ${vp.width} :: ${e.message}`));
        await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
        await page.click('#admin-tab-pin');
        await page.fill('#admin-input-phone-pin', '7696639192');
        await page.fill('#admin-input-passcode', TOWN_PIN);
        await page.click('#btn-admin-verify-pin');
        await page.waitForSelector('#owner-overview-panel .ff-kpi', { timeout: 20000 });
        const text = await page.locator('#owner-overview-panel').innerText();
        assert(/Business overview/i.test(text), 'overview heading missing');
        assert(/Sales today/i.test(text) && /₹\s?450|₹[\d,]+/.test(text), `sales figure missing: ${text.slice(0, 200)}`);
        assert(/Finish setting up|Best sellers|Low stock/i.test(text), 'no action cards rendered');
        // The look-and-feel layer must never reveal role-gated navigation to a business owner
        const master = await page.evaluate(() => { const b = document.querySelector('.master-portal-nav-btn'); return b ? getComputedStyle(b).display : 'missing'; });
        assert.strictEqual(master, 'none', 'Master Portal nav is visible to a business owner (' + master + ')');
        const iconCount = await page.locator('#sidebar-nav .nav-item .ff-ico').count();
        assert(iconCount >= 15, 'sidebar icons missing: ' + iconCount);
        await page.screenshot({ path: path.join(OUT, `owner_overview_${vp.width}.png`) });
        await ctx.close();
      }
    });

    let saPage = null;
    await test('Super Admin signs in with email, password and authenticator code', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      saPage = await ctx.newPage();
      saPage.on('pageerror', e => pageErrors.push(`superadmin :: ${e.message}`));
      saPage.on('dialog', d => d.accept(d.type() === 'prompt' ? 'Unpaid invoice (E2E)' : undefined));
      await saPage.goto(`${BASE}/admin/platform-login.html`, { waitUntil: 'networkidle' });
      await saPage.fill('#pa-email', SA_EMAIL);
      await saPage.fill('#pa-password', SA_PASSWORD);
      await saPage.click('#pa-login-btn');
      await saPage.waitForFunction(() => (document.getElementById('mfa-secret') || {}).textContent, null, { timeout: 10000 });
      const secret = (await saPage.textContent('#mfa-secret')).trim();
      await saPage.fill('#pa-code', totp.generateCode(secret));
      await saPage.click('#pa-mfa-btn');
      await saPage.waitForURL(/\/admin\/?$/, { timeout: 15000 });
      await saPage.waitForTimeout(2500);
    });

    await test('Super Admin console lists every business with KPIs', async () => {
      await saPage.evaluate(() => window.switchSection('master-portal'));
      await saPage.waitForSelector('#ff-business-table tbody tr', { timeout: 20000 });
      const rows = await saPage.locator('#ff-business-table tbody tr').count();
      assert(rows >= 2, `expected >=2 businesses, got ${rows}`);
      const text = await saPage.locator('#platform-console-panel').innerText();
      assert(text.includes('Cafe Beta') && /Townside/i.test(text), 'businesses missing');
      assert(/Free trials/.test(text) && /MRR/.test(text), 'KPIs missing');
      await saPage.screenshot({ path: path.join(OUT, 'superadmin_console.png'), fullPage: false });
    });

    await test('Super Admin suspends and reactivates a business from the console', async () => {
      const row = saPage.locator('#ff-business-table tbody tr[data-id="cafe-beta"]');
      await row.locator('button[data-act="suspend"]').click();
      await saPage.waitForFunction(() => /suspended/.test((document.querySelector('#ff-business-table tr[data-id="cafe-beta"]') || {}).innerText || ''), null, { timeout: 10000 });
      assert.strictEqual(await get('/api/menu?cafe=cafe-beta'), 404, 'suspended business QR menu is still open');
      await saPage.locator('#ff-business-table tr[data-id="cafe-beta"] button[data-act="activate"]').click();
      await saPage.waitForFunction(() => !!document.querySelector('#ff-business-table tr[data-id="cafe-beta"] button[data-act="suspend"]'), null, { timeout: 10000 });
      assert.strictEqual(await get('/api/menu?cafe=cafe-beta'), 200, 'reactivated business QR menu still closed');
      assert(!(await saPage.locator('#ff-business-table tr[data-id="townside"] button[data-act="suspend"]').count()), 'primary business offers Suspend');
    });

    await test('Platform audit tab shows the Super Admin\'s actions', async () => {
      await saPage.click('.ff-tab[data-tab="audit"]');
      await saPage.waitForSelector('#ff-console-body table', { timeout: 10000 });
      const text = await saPage.locator('#ff-console-body').innerText();
      assert(/BUSINESS_SUSPENDED/.test(text) && /BUSINESS_ACTIVE/.test(text) && /PLATFORM_LOGIN_SUCCESS/.test(text), text.slice(0, 300));
      await saPage.click('.ff-tab[data-tab="security"]');
      await saPage.waitForFunction(() => !/Loading/.test(document.getElementById('ff-console-body').innerText), null, { timeout: 10000 });
      await saPage.screenshot({ path: path.join(OUT, 'superadmin_security.png') });
    });

    await test('No uncaught browser errors', async () => {
      assert.strictEqual(pageErrors.length, 0, pageErrors.slice(0, 6).join('\n'));
    });
  } finally {
    await browser.close();
    child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  if (failed) fs.writeFileSync(path.join(OUT, 'server_console_e2e.log'), logs);
  console.log(`\nConsole E2E Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
