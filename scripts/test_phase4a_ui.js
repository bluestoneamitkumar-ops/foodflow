'use strict';

/**
 * FoodFlow — Phase 4a UI polish checks (browser).   node scripts/test_phase4a_ui.js
 *
 * - Printed bills and the settings form of a second business never show Townside's details
 * - Money is shown with the sign before the symbol (-₹1,234.5) and loss is coloured
 * - Settings tabs, top bar and section headers never clip their text (desktop + phone)
 * - Phone: toasts sit above the bottom navigation; Super Admin console shows cards
 * - Welcome page: no invented reviews/ratings; every section becomes visible
 * - Dark theme renders without page errors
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
const PORT = 5094;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_phase4a_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'phase4a');
const security = require(path.join(ROOT, 'backend', 'security.js'));
const totp = require(path.join(ROOT, 'backend', 'totp.js'));
const { createPlatformAdmin } = require(path.join(ROOT, 'backend', 'platform_admin.js'));
const TOWN_PIN = 'Town#Phase4a-1';
const BETA_PHONE = '9000000002';
const BETA_PIN = 'Beta#Phase4a-2';
const SA_EMAIL = 'platform.4a@foodflow.test';
const SA_PASSWORD = 'P4a#Platform-Console-9';
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function api(method, p, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + p); const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = null;
    if (body) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => { const text = Buffer.concat(ch).toString(); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, text, json }); });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

async function signIn(browser, viewport, phone, pin, theme) {
  const ctx = await browser.newContext({ viewport });
  if (theme) await ctx.addInitScript((t) => { try { localStorage.setItem('townside_ui_theme', t); } catch (_) { } }, theme);
  const page = await ctx.newPage();
  page.pageErrors = [];
  page.on('pageerror', e => page.pageErrors.push(e.message));
  await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
  await page.click('#admin-tab-pin');
  await page.fill('#admin-input-phone-pin', phone);
  await page.fill('#admin-input-passcode', pin);
  await page.click('#btn-admin-verify-pin');
  await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
  await page.waitForTimeout(3000);
  return { ctx, page };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB); src.close();
  {
    const d = new Database(TMP_DB);
    d.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    createPlatformAdmin(d, { email: SA_EMAIL, name: 'Phase 4a Admin', password: SA_PASSWORD });
    d.close();
  }
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' }
  });
  let logs = ''; child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (let i = 0; i < 80; i++) { try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { } await new Promise(r => setTimeout(r, 250)); }

    // ── A second business with its own, mostly empty, profile ──
    let betaId = null;
    {
      const r = await api('POST', '/api/auth/register-restaurant', { body: { restaurant_name: 'Cafe Beta', name: 'Cafe Beta', owner_name: 'Beta Owner', email: 'owner@cafebeta4a.test', password: 'Beta#Owner-2026', phone: BETA_PHONE, city: 'Ludhiana', business_type: 'cafe', food_type: 'Veg & Non-Veg' } });
      assert([200, 201].includes(r.status), `register -> ${r.status}: ${r.text.slice(0, 200)}`);
      const d = new Database(TMP_DB);
      betaId = d.prepare('SELECT id FROM cafes WHERE phone LIKE ?').get('%' + BETA_PHONE).id;
      d.prepare("UPDATE cafes SET status = 'active', manager_passcode_hash = ? WHERE id = ?").run(security.hashSecret(BETA_PIN), betaId);
      d.close();
    }

    const TOWNSIDE_MARKERS = /Townside|townsidecafe|Bhatwan|Bhanguri|Pathankot|7696639192|okhdfcbank|Sip · Bite · Vibe/i;

    await test('Settings form of a new business is not pre-filled with Townside details', async () => {
      const { ctx, page } = await signIn(browser, DESKTOP, BETA_PHONE, BETA_PIN);
      await page.evaluate(() => window.switchSection('settings'));
      await page.waitForTimeout(2000);
      const vals = await page.evaluate(() => ['set-cafe_name', 'set-cafe_tagline', 'set-cafe_address', 'set-cafe_email', 'set-receipt_footer']
        .map(id => [id, (document.getElementById(id) || {}).value || '']));
      for (const [id, v] of vals) assert(!TOWNSIDE_MARKERS.test(v), `${id} pre-filled with Townside value: "${v}"`);
      assert.strictEqual(vals[0][1], 'Cafe Beta', 'business name should be its own');
      await ctx.close();
    });

    await test('Printed bill of a second business shows only its own name, tax rate and footer', async () => {
      const { ctx, page } = await signIn(browser, DESKTOP, BETA_PHONE, BETA_PIN);
      const token = await page.evaluate(() => localStorage.getItem('townside_token'));
      const put = await api('PUT', '/api/settings', { token, body: { receipt_footer: 'Beta says thanks — see you soon', tax_rate: 12 } });
      assert(put.status < 300, `save settings -> ${put.status}`);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForTimeout(3000);
      const html = await page.evaluate(() => {
        window.currentSettings = Object.assign({}, window.currentSettings, { receipt_footer: 'Beta says thanks — see you soon', tax_rate: 12 });
        window.lastDetectedFestivalData = null; window.currentActiveTheme = null;
        window.renderReceipt('TEST-1', { order_number: 'B-0001', type: 'takeaway', items: [{ name: 'Beta Margherita', qty: 2, unit_price: 100, line_total: 200 }], subtotal: 200, tax: 24, total: 224, payment_method: 'cash' }, 'B-0001');
        return document.getElementById('receipt-preview-content').innerHTML;
      });
      const text = html.replace(/<[^>]+>/g, ' ');
      assert(/Cafe Beta/i.test(text), 'business name missing on bill');
      assert(/Beta says thanks/.test(text), 'business footer missing on bill');
      assert(/GST \(12%\)/.test(text), 'GST label should show the business\'s own rate (12%)');
      const hit = text.match(/.{0,40}(Townside|@townsidecafe|Pure Vegetarian Cafe|Bhatwan).{0,40}/i);
      assert(!hit, `Townside content on Cafe Beta bill: ${hit && hit[0]}`);
      assert(!/src="\/logo\.png"/.test(html), 'Townside logo used on another business\'s bill');
      await ctx.close();
    });

    await test('Reports: loss shows as -₹ and in the loss colour; labels have no empty brackets', async () => {
      const { ctx, page } = await signIn(browser, DESKTOP, '7696639192', TOWN_PIN);
      const fmt = await page.evaluate(() => [window.formatSignedINR(-53513.95), window.formatSignedINR(1234.5), window.formatSignedINR(0)]);
      assert.deepStrictEqual(fmt, ['-₹53,513.95', '₹1,234.5', '₹0']);
      await page.evaluate(() => window.switchSection('reports'));
      await page.waitForTimeout(2500);
      const r = await page.evaluate(() => {
        const el = document.getElementById('pnl-net-profit');
        return { text: el.textContent, neg: el.classList.contains('is-negative'), pos: el.classList.contains('is-positive'), labels: [...document.querySelectorAll('#section-reports .stat-label')].map(l => l.textContent) };
      });
      assert(!/₹-/.test(r.text), `minus sign after the symbol: ${r.text}`);
      assert(r.neg !== r.pos, 'net profit has no profit/loss state');
      assert(r.text.startsWith('-') === r.neg, `sign and colour disagree: ${r.text}`);
      assert(!r.labels.some(l => /\(\s*\)/.test(l)), `empty brackets in labels: ${r.labels.join(' | ')}`);
      // header actions are fully visible (not clipped)
      const clipped = await page.evaluate(() => [...document.querySelectorAll('#section-reports .card-header button')].filter(b => b.scrollWidth > b.clientWidth + 1).map(b => b.textContent.trim()));
      assert.deepStrictEqual(clipped, [], 'clipped header buttons: ' + clipped.join(', '));
      await ctx.close();
    });

    for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
      await test(`Settings tabs and top bar never clip their text (${label}, dark theme)`, async () => {
        const { ctx, page } = await signIn(browser, vp, '7696639192', TOWN_PIN, 'dark');
        await page.evaluate(() => window.switchSection('settings'));
        await page.waitForTimeout(1500);
        const tabs = await page.evaluate(() => [...document.querySelectorAll('.ff-tabstrip > button')].map(b => ({ t: b.textContent.trim().replace(/\s+/g, ' '), clipped: b.scrollWidth > b.clientWidth + 1 })));
        assert(tabs.length >= 6, 'settings tab strip not found');
        const bad = tabs.filter(t => t.clipped).map(t => t.t);
        assert.deepStrictEqual(bad, [], 'clipped tabs: ' + bad.join(' | '));
        const bar = await page.evaluate(() => {
          const title = document.getElementById('page-title').getBoundingClientRect();
          const actions = document.querySelector('.topbar-actions');
          const vis = [...actions.children].filter(c => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0);
          const a = actions.getBoundingClientRect();
          return { titleRight: title.right, actionsLeft: a.left, overflow: actions.scrollWidth > actions.clientWidth + 1, firstLeft: vis.length ? vis[0].getBoundingClientRect().left : a.left, dark: document.documentElement.getAttribute('data-theme') };
        });
        assert.strictEqual(bar.dark, 'dark', 'dark theme not applied');
        assert(bar.titleRight <= bar.actionsLeft + 1, `page title overlaps the top bar actions (${bar.titleRight} > ${bar.actionsLeft})`);
        assert(!bar.overflow && bar.firstLeft >= bar.actionsLeft - 1, 'top bar actions are clipped');
        await page.screenshot({ path: path.join(OUT, `settings_dark_${label}.png`) });
        assert.deepStrictEqual(page.pageErrors, [], 'page errors: ' + page.pageErrors.join(' | '));
        await ctx.close();
      });
    }

    await test('Phone: toasts appear above the bottom navigation', async () => {
      const { ctx, page } = await signIn(browser, PHONE, '7696639192', TOWN_PIN);
      await page.evaluate(() => window.notify('Phase 4a toast check'));
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const t = [...document.querySelectorAll('.toast-msg')].pop();
        const nav = document.querySelector('.mobile-bottom-nav');
        return { toastBottom: t.getBoundingClientRect().bottom, navTop: nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().top : innerHeight };
      });
      assert(r.toastBottom <= r.navTop + 1, `toast (${r.toastBottom}) covers the bottom navigation (${r.navTop})`);
      await ctx.close();
    });

    await test('Phone: Super Admin console shows KPIs in two columns and each business as a card', async () => {
      const ctx = await browser.newContext({ viewport: PHONE });
      const page = await ctx.newPage();
      await page.goto(`${BASE}/admin/platform-login.html`, { waitUntil: 'networkidle' });
      await page.fill('#pa-email', SA_EMAIL);
      await page.fill('#pa-password', SA_PASSWORD);
      await page.click('#pa-login-btn');
      await page.waitForFunction(() => (document.getElementById('mfa-secret') || {}).textContent, null, { timeout: 10000 });
      await page.fill('#pa-code', totp.generateCode((await page.textContent('#mfa-secret')).trim()));
      await page.click('#pa-mfa-btn');
      await page.waitForURL(/\/admin\/?$/, { timeout: 15000 });
      await page.waitForTimeout(2500);
      await page.evaluate(() => window.switchSection('master-portal'));
      await page.waitForSelector('#ff-business-table tbody tr', { timeout: 20000 });
      const r = await page.evaluate(() => {
        const kpis = [...document.querySelectorAll('#platform-console-panel .ff-kpi')].map(k => k.getBoundingClientRect());
        const row = document.querySelector('#ff-business-table tbody tr').getBoundingClientRect();
        return { cols: new Set(kpis.map(k => Math.round(k.top))).size, kpis: kpis.length, theadShown: getComputedStyle(document.querySelector('#ff-business-table thead')).display !== 'none', rowRight: row.right, vw: innerWidth };
      });
      assert(r.kpis >= 4 && r.cols <= Math.ceil(r.kpis / 2), `KPIs not in two columns (${r.kpis} cards on ${r.cols} rows)`);
      assert(!r.theadShown, 'table header still shown on phone');
      assert(r.rowRight <= r.vw + 1, `business card wider than the screen (${r.rowRight} > ${r.vw})`);
      await page.locator('#platform-console-panel').screenshot({ path: path.join(OUT, 'console_phone.png') });
      await ctx.close();
    });

    await test('Welcome page: no invented reviews or ratings, and every section becomes visible', async () => {
      for (const vp of [DESKTOP, PHONE]) {
        const ctx = await browser.newContext({ viewport: vp });
        const page = await ctx.newPage();
        const errs = []; page.on('pageerror', e => errs.push(e.message));
        await page.goto(`${BASE}/welcome/`, { waitUntil: 'networkidle' });
        const text = await page.locator('body').innerText();
        assert(!/4\.9 Rated|Loved by Our Regulars|Rahul Sharma|Priya Verma|Deeksha/i.test(text), 'invented review/rating text on welcome page');
        for (let y = 0; y < 14000; y += 400) { await page.mouse.wheel(0, 400); await page.waitForTimeout(40); }
        await page.waitForTimeout(1200);
        const hidden = await page.evaluate(() => [...document.querySelectorAll('.reveal-on-scroll')].filter(e => !e.classList.contains('revealed')).length);
        assert.strictEqual(hidden, 0, `${hidden} welcome section(s) never became visible`);
        assert.deepStrictEqual(errs, [], 'page errors: ' + errs.join(' | '));
        await ctx.close();
      }
      const rm = await browser.newContext({ viewport: PHONE, reducedMotion: 'reduce' });
      const p = await rm.newPage();
      await p.goto(`${BASE}/welcome/`, { waitUntil: 'networkidle' });
      const hiddenRM = await p.evaluate(() => [...document.querySelectorAll('.reveal-on-scroll')].filter(e => getComputedStyle(e).opacity !== '1').length);
      assert.strictEqual(hiddenRM, 0, 'reduced-motion visitors see hidden sections');
      await rm.close();
    });
  } finally {
    await browser.close(); child.kill();
    await new Promise(r => setTimeout(r, 700));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
    if (failed) fs.writeFileSync(path.join(ROOT, 'test-results', 'server_phase4a.log'), logs);
  }
  console.log(`\nPhase 4a UI Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
