'use strict';

/**
 * FoodFlow — product home page at "/".   node scripts/test_saas_home.js
 *
 * - "/" is FoodFlow's own page: no business's name (no "Townside") anywhere on it
 * - A business's own page stays at /welcome, and on that business's own web address "/" still shows it
 * - Plans come from the live plan list (/api/saas/plans) with the real prices; Monthly/Yearly switch works
 * - Sign-in cards go to Owner, Staff and Super Admin sign-in
 * - Registration: wrong input is caught on the page; a real registration creates the workspace and opens /admin/
 * - Phone width: no sideways scroll, menu button opens the links
 * - Owner app "Digital Menu" buttons open the business's own menu, not "/"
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
const PORT = 5121;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_saas_home_${Date.now()}.db`);

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
const fetchText = (p, headers = {}) => new Promise((resolve, reject) => {
  http.get(BASE + p, { headers }, (res) => {
    const ch = []; res.on('data', c => ch.push(c));
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(ch).toString(), headers: res.headers }));
  }).on('error', reject);
});

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();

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
      try { if ((await fetchText('/api/health')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }

    // Give Townside its own web address before anything asks for "/" (the address list is cached for a minute).
    const db = new Database(TMP_DB);
    db.prepare("UPDATE cafes SET custom_domain = 'https://townside-own.example' WHERE id = 'townside'").run();
    db.close();

    await test("On a business's own web address, \"/\" still shows that business's page", async () => {
      for (const host of ['townside-own.example', 'www.townside-own.example', `townside-own.example:${PORT}`]) {
        const r = await fetchText('/', { Host: host });
        assert.strictEqual(r.status, 200);
        assert.ok(/Townside/i.test(r.body), `${host}: business page not served`);
        assert.ok(!r.body.includes('/home/home.js'), `${host}: product page served`);
      }
    });

    await test('"/" is the FoodFlow product page, with no business name in it', async () => {
      const r = await fetchText('/');
      assert.strictEqual(r.status, 200);
      assert.ok(r.body.includes('/home/home.js'), 'home page not served');
      assert.ok(/FoodFlow/.test(r.body));
      assert.ok(!/townside/i.test(r.body), 'Townside appears on the product page');
      assert.ok(/no-store/.test(String(r.headers['cache-control'] || '')), 'home page may be cached');
      for (const f of ['/home/home.css', '/home/home.js']) {
        const a = await fetchText(f);
        assert.strictEqual(a.status, 200, f);
        assert.ok(!/Townside/.test(a.body), `Townside in ${f}`); // session keys are named townside_* (shared with the owner app)
      }
    });

    await test("The business's own page is still at /welcome", async () => {
      const r = await fetchText('/welcome/');
      assert.strictEqual(r.status, 200);
      assert.ok(/Townside/i.test(r.body));
    });

    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const open = async (url, viewport = { width: 1440, height: 900 }) => {
      const ctx = await browser.newContext({ viewport });
      await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', e => errs.push(e.message));
      await page.goto(BASE + url, { waitUntil: 'networkidle' });
      return { ctx, page, errs };
    };

    const planList = JSON.parse((await fetchText('/api/saas/plans')).body).plans;

    await test('Plans come from the live plan list with real prices; Monthly/Yearly switch works', async () => {
      const { ctx, page, errs } = await open('/');
      await page.waitForSelector('.ffh-plan[data-plan]', { timeout: 10000 });
      const codes = await page.$$eval('.ffh-plan[data-plan]', els => els.map(e => e.getAttribute('data-plan')));
      assert.deepStrictEqual(codes, planList.map(p => p.code));
      const paid = planList.find(p => Number(p.price_inr_monthly) > 0);
      const fmt = (n) => '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 });
      let price = await page.textContent(`.ffh-plan[data-plan="${paid.code}"] .ffh-price`);
      assert.ok(price.includes(fmt(paid.price_inr_monthly)) && /month/.test(price), 'monthly price: ' + price);
      await page.click('.ffh-cycle button[data-cycle="annual"]');
      price = await page.textContent(`.ffh-plan[data-plan="${paid.code}"] .ffh-price`);
      assert.ok(price.includes(fmt(paid.price_inr_annual)) && /year/.test(price), 'yearly price: ' + price);
      assert.strictEqual(await page.getAttribute('.ffh-cycle button[data-cycle="annual"]', 'aria-pressed'), 'true');
      const text = await page.evaluate(() => document.body.innerText);
      assert.ok(!/townside/i.test(text), 'Townside shown on the product page');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    await test('Sign-in cards go to Owner, Staff and Super Admin sign-in', async () => {
      const { ctx, page } = await open('/');
      assert.strictEqual(await page.getAttribute('#ffh-role-owner', 'href'), '/admin/?role=owner');
      assert.strictEqual(await page.getAttribute('#ffh-role-staff', 'href'), '/admin/?role=staff');
      assert.strictEqual(await page.getAttribute('#ffh-role-super', 'href'), '/admin/platform-login.html');
      await page.click('#ffh-role-staff');
      await page.waitForURL(/\/admin\/\?role=staff/);
      await page.waitForSelector('#login-role-staff');
      await page.waitForTimeout(600);
      assert.strictEqual(await page.getAttribute('#login-role-staff', 'aria-pressed'), 'true');
      await ctx.close();
    });

    await test('Registration catches wrong input on the page and does not send it', async () => {
      const { ctx, page } = await open('/');
      let posted = 0;
      page.on('request', r => { if (r.url().includes('/api/auth/register-restaurant')) posted++; });
      await page.fill('#ffh-reg-cafe', 'Green Leaf Test');
      await page.fill('#ffh-reg-owner', 'Test Owner');
      await page.fill('#ffh-reg-email', 'not-an-email');
      await page.fill('#ffh-reg-password', 'short');
      await page.click('#ffh-reg-btn');
      await page.waitForSelector('#ffh-reg-msg:not([hidden])');
      assert.ok(/email/i.test(await page.textContent('#ffh-reg-msg')));
      await page.fill('#ffh-reg-email', 'owner@greenleaf-test.example');
      await page.click('#ffh-reg-btn');
      await page.waitForTimeout(200);
      assert.ok(/8 characters/i.test(await page.textContent('#ffh-reg-msg')));
      assert.strictEqual(posted, 0, 'invalid form was sent');
      await ctx.close();
    });

    await test('A real registration creates the workspace and opens the owner app', async () => {
      const { ctx, page, errs } = await open('/');
      const email = `owner${Date.now()}@greenleaf-test.example`;
      await page.fill('#ffh-reg-cafe', 'Green Leaf Test Cafe');
      await page.fill('#ffh-reg-owner', 'Test Owner');
      await page.fill('#ffh-reg-email', email);
      await page.fill('#ffh-reg-phone', '9000011122');
      await page.fill('#ffh-reg-password', 'GreenLeaf#2026');
      await page.click('#ffh-reg-btn');
      await page.waitForURL(/\/admin\/$/, { timeout: 15000 });
      const cafe = await page.evaluate(() => JSON.parse(localStorage.getItem('townside_active_cafe') || 'null'));
      assert.ok(cafe && cafe.id && cafe.id !== 'townside', 'no new business in session');
      assert.ok(await page.evaluate(() => !!localStorage.getItem('townside_token')), 'no session token');
      const check = new Database(TMP_DB, { readonly: true });
      const row = check.prepare('SELECT name FROM cafes WHERE id = ?').get(cafe.id);
      check.close();
      assert.ok(row && row.name === 'Green Leaf Test Cafe', 'business not saved');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    await test('Phone width: no sideways scroll; menu button opens and closes the links', async () => {
      const { ctx, page, errs } = await open('/', { width: 390, height: 844 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, 'page scrolls sideways by ' + overflow + 'px');
      assert.ok(await page.isVisible('#ffh-burger'));
      assert.ok(!(await page.isVisible('#ffh-mobile')));
      await page.click('#ffh-burger');
      assert.ok(await page.isVisible('#ffh-mobile a[href="#plans"]'));
      await page.click('#ffh-mobile a[href="#plans"]');
      assert.ok(!(await page.isVisible('#ffh-mobile')), 'menu stayed open');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    await test('Owner app "Digital Menu" buttons open the business\'s own menu, not "/"', async () => {
      const html = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');
      assert.ok(!/<a href="\/" target="_blank"/.test(html), 'a menu button still links to "/"');
      assert.ok((html.match(/data-ff-menu-link/g) || []).length >= 5);
      const { ctx, page } = await open('/admin/');
      await page.evaluate(() => {
        localStorage.setItem('townside_active_cafe', JSON.stringify({ id: 'green-leaf' }));
        const a = document.querySelector('a[data-ff-menu-link]');
        a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      });
      assert.strictEqual(await page.getAttribute('a[data-ff-menu-link]', 'href'), '/Menu/?cafe=green-leaf');
      await ctx.close();
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-3000)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
