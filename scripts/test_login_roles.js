'use strict';

/**
 * FoodFlow — clear sign-in for each role.   node scripts/test_login_roles.js
 *
 * /admin/ sign-in:
 * - Asks "who is signing in?": Owner, Staff, Super Admin
 * - Staff sees staff wording (own number + staff passcode) and can really sign in with a staff passcode
 * - Super Admin opens the separate secure platform page (no owner/staff fields shown)
 * - No red "WhatsApp offline" error on first load; the WhatsApp tab shows a calm note instead
 * - Header shows the business's own name from /api/public/cafe-info
 * Platform sign-in page links back to Owner / Staff sign-in.
 * Welcome popup:
 * - Opens on the passcode tab, shows the three roles with a Super Admin link
 * - WhatsApp tab shows the offline note, not a broken QR image
 * - Register Cafe fields stay inside the popup (desktop and phone)
 * - Passcode field accepts long passcodes (not cut at 10 characters)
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
const PORT = 5115;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_login_roles_${Date.now()}.db`);
const STAFF_PHONE = '9000000777';
const STAFF_PIN = '4817';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
const get = (p) => new Promise((resolve, reject) => { http.get(BASE + p, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject); });

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  const db = new Database(TMP_DB);
  db.prepare("DELETE FROM staff WHERE phone LIKE ?").run('%' + STAFF_PHONE);
  db.prepare("INSERT INTO staff (name, role, phone, status, passcode, cafe_id) VALUES ('Test Cashier', 'cashier', ?, 'active', ?, 'townside')").run(STAFF_PHONE, STAFF_PIN);

  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d; });
  child.stderr.on('data', d => { logs += d; });
  let browser;
  try {
    for (let i = 0; i < 120; i++) {
      try { if (await get('/api/public/cafe-info') === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const cafeName = await new Promise((resolve, reject) => http.get(BASE + '/api/public/cafe-info', (res) => {
      const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => resolve(JSON.parse(Buffer.concat(ch).toString()).cafe_name));
    }).on('error', reject));
    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const open = async (url, viewport = { width: 1440, height: 900 }) => {
      const ctx = await browser.newContext({ viewport });
      await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', e => errs.push(e.message));
      await page.goto(BASE + url, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1200);
      return { ctx, page, errs };
    };
    const visible = (page, sel) => page.evaluate((s) => { const el = document.querySelector(s); return !!el && el.offsetParent !== null; }, sel);

    await test('/admin/ asks who is signing in; Owner is the default; no red offline error on load', async () => {
      const { ctx, page, errs } = await open('/admin/');
      for (const r of ['owner', 'staff', 'super']) assert.ok(await visible(page, `#login-role-${r}`), r + ' button missing');
      assert.strictEqual(await page.getAttribute('#login-role-owner', 'aria-pressed'), 'true');
      assert.ok(await visible(page, '#admin-input-passcode'), 'passcode field not shown');
      assert.strictEqual(await page.textContent('#admin-pin-phone-label'), 'Owner mobile number');
      assert.ok(!(await visible(page, '#login-error')), 'error box shown on first load: ' + await page.textContent('#login-error'));
      assert.strictEqual((await page.textContent('#login-brand-name')).trim(), cafeName);
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    await test('WhatsApp tab shows a calm offline note, not a QR box', async () => {
      const { ctx, page } = await open('/admin/');
      await page.click('#admin-tab-wa');
      assert.ok(await visible(page, '#admin-wa-offline-note'), 'offline note not shown');
      assert.ok(!(await visible(page, '#admin-login-qr-box')), 'QR box shown');
      // the 30s gateway poll must not pull the person off the tab they chose
      await page.click('#admin-tab-email');
      await page.evaluate(() => window.checkAdminGatewayStatus());
      await page.waitForTimeout(500);
      assert.ok(await visible(page, '#admin-input-email'), 'gateway check moved the person off the Email tab');
      await ctx.close();
    });

    await test('Staff sees staff wording and signs in with their own staff passcode', async () => {
      const { ctx, page, errs } = await open('/admin/');
      await page.click('#login-role-staff');
      assert.strictEqual(await page.textContent('#admin-pin-code-label'), 'Your staff passcode');
      assert.ok(await visible(page, '#admin-pin-staff-forgot'));
      assert.ok(!(await visible(page, '#admin-pin-owner-forgot')));
      await page.fill('#admin-input-phone-pin', STAFF_PHONE);
      await page.fill('#admin-input-passcode', STAFF_PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      const user = await page.evaluate(() => JSON.parse(localStorage.getItem('townside_user') || '{}'));
      assert.ok(user && user.name, 'no signed-in user');
      assert.notStrictEqual(String(user.role).toLowerCase(), 'owner', 'staff signed in as owner');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    await test('Super Admin choice opens the separate secure page and hides owner/staff fields', async () => {
      const { ctx, page } = await open('/admin/');
      await page.click('#login-role-super');
      assert.ok(await visible(page, '#btn-open-super-login'));
      assert.strictEqual(await page.getAttribute('#btn-open-super-login', 'href'), '/admin/platform-login.html');
      for (const s of ['#admin-input-passcode', '#admin-input-email', '#admin-auth-tabs']) assert.ok(!(await visible(page, s)), s + ' still visible');
      // other code switching tabs must not bring owner fields back while Super Admin is chosen
      await page.evaluate(() => window.switchAdminAuthTab('pin'));
      assert.ok(!(await visible(page, '#admin-input-passcode')), 'passcode panel came back');
      // the choice is remembered on reload
      await page.reload({ waitUntil: 'networkidle' });
      assert.strictEqual(await page.getAttribute('#login-role-super', 'aria-pressed'), 'true');
      await ctx.close();
    });

    await test('Platform sign-in page says Super Admin only and links back to Owner / Staff sign-in', async () => {
      const { ctx, page } = await open('/admin/platform-login.html');
      assert.ok(/Super Admin only/.test(await page.textContent('.sub')));
      assert.strictEqual(await page.getAttribute('p.back a', 'href'), '/admin/?role=owner');
      await page.click('p.back a');
      await page.waitForLoadState('networkidle');
      assert.strictEqual(await page.getAttribute('#login-role-owner', 'aria-pressed'), 'true');
      await ctx.close();
    });

    await test('Welcome popup opens on passcode, shows the roles and a Super Admin link; no broken QR', async () => {
      const { ctx, page, errs } = await open('/welcome');
      await page.evaluate(() => openAuthModal());
      await page.waitForTimeout(900);
      assert.ok(await visible(page, '#auth-input-passcode'), 'passcode tab not default');
      assert.strictEqual(await page.getAttribute('#auth-input-passcode', 'maxlength'), '32');
      assert.ok(await visible(page, '#auth-role-guide'));
      assert.strictEqual(await page.getAttribute('#auth-super-link', 'href'), '/admin/platform-login.html');
      await page.evaluate(() => switchAuthTab('wa'));
      assert.ok(await visible(page, '#auth-wa-offline-note'), 'offline note missing');
      assert.ok(!(await visible(page, '#auth-qr-img')), 'broken QR image shown');
      // the popup's top is on screen
      const top = await page.evaluate(() => document.querySelector('.auth-modal-card').getBoundingClientRect().top);
      assert.ok(top >= 0, 'popup top cut off: ' + top);
      // visitors don't see an internal "gateway offline" pill
      assert.ok(!(await visible(page, '#wa-gateway-indicator')), 'gateway offline pill shown to visitors');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    for (const vp of [{ n: 'desktop', width: 1440, height: 900 }, { n: 'phone', width: 390, height: 844 }]) {
      await test(`Register Cafe fields stay inside the popup (${vp.n})`, async () => {
        const { ctx, page } = await open('/welcome', { width: vp.width, height: vp.height });
        await page.evaluate(() => { openAuthModal(); switchAuthTab('signup'); });
        await page.waitForTimeout(600);
        const out = await page.evaluate(() => {
          const card = document.querySelector('.auth-modal-card').getBoundingClientRect();
          return [...document.querySelectorAll('#auth-panel-signup input, #auth-panel-signup select')]
            .filter(el => { const r = el.getBoundingClientRect(); return r.right > card.right + 1 || r.left < card.left - 1; })
            .map(el => el.id);
        });
        assert.deepStrictEqual(out, [], 'fields outside the popup');
        await ctx.close();
      });
    }
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nLogin roles Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
