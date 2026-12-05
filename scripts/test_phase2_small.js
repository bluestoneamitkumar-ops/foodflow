'use strict';

/**
 * FoodFlow — small fixes (Phase 2d: BUG-13, BUG-19 … BUG-22, BUG-24).   node scripts/test_phase2_small.js
 *
 * - Owners can open and edit their social media links (was 403)
 * - Audit log: a bad or negative limit never breaks the page or returns everything
 * - QR codes are drawn by our own server; table standees show the signed-in business's own name and links,
 *   never Townside's, and nothing is sent to an outside QR website
 * - Visual Customizer asks for no missing pictures; QR menu pages have no <img> with an empty src
 * - The offline POS shell lists files that exist, and the POS opens offline after one visit
 */

const assert = require('assert');
const crypto = require('crypto');
const { testDbSource } = require('./lib/testDb');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5105;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_small_${Date.now()}.db`);
const TOWN_PIN = '582941';
const B_PHONE = '9000000777';
const B_PIN = '640217';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function api(method, p, { body, token } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => { const text = Buffer.concat(ch).toString(); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, text, json, type: res.headers['content-type'] || '' }); });
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}

async function signIn(browser, phone, pin, { onExternal } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.missing = [];
  page.on('response', r => { if (r.status() === 404) page.missing.push(r.url().replace(BASE, '')); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => { if (onExternal) onExternal(r.request().url()); r.abort(); });
  await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
  await page.click('#admin-tab-pin');
  await page.fill('#admin-input-phone-pin', phone);
  await page.fill('#admin-input-passcode', pin);
  await page.click('#btn-admin-verify-pin');
  await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
  await page.waitForTimeout(2500);
  return { ctx, page };
}

// page.waitForFunction does not wait for a Promise, so async checks are polled from here
async function until(page, fn, arg, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  for (;;) {
    if (await page.evaluate(fn, arg).catch(() => false)) return;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await new Promise(r => setTimeout(r, 250));
  }
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  const db = new Database(TMP_DB);
  db.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);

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
      try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { }
      await new Promise(r => setTimeout(r, 250));
    }
    const register = async (name) => {
      const r = await api('POST', '/api/auth/register-restaurant', {
        body: { restaurant_name: name, owner_name: 'Test Owner', email: `small.${crypto.randomBytes(4).toString('hex')}@example.test`,
          password: 'StrongPassword#2026', country_code: 'IN', currency_code: 'INR', currency_symbol: '₹', timezone: 'Asia/Kolkata', city: 'Pune' }
      });
      assert.strictEqual(r.status, 201, r.text.slice(0, 300));
      return { tok: r.json.token, cid: r.json.cafe.id };
    };
    const A = await register('Lakeview Bistro');
    const B = await register('Other Small Cafe');

    await test('Owners can see, add and remove their social media links; another business never sees them', async () => {
      assert.strictEqual((await api('GET', '/api/social-media-links', { token: A.tok })).status, 200);
      const add = await api('POST', '/api/social-media-links', { token: A.tok, body: { platform: 'instagram', url: 'https://www.instagram.com/reel/abc123/', title: 'Our reel' } });
      assert.strictEqual(add.status, 200, add.text.slice(0, 160));
      const mine = await api('GET', '/api/social-media-links', { token: A.tok });
      assert.ok(mine.json.some(x => x.id === add.json.id));
      const theirs = await api('GET', '/api/social-media-links', { token: B.tok });
      assert.ok(!theirs.json.some(x => x.id === add.json.id), 'other business sees it');
      assert.strictEqual((await api('DELETE', `/api/social-media-links/${add.json.id}`, { token: B.tok })).status, 200);
      assert.ok((await api('GET', '/api/social-media-links', { token: A.tok })).json.some(x => x.id === add.json.id), 'another business deleted it');
      assert.strictEqual((await api('DELETE', `/api/social-media-links/${add.json.id}`, { token: A.tok })).status, 200);
      assert.ok(!(await api('GET', '/api/social-media-links', { token: A.tok })).json.some(x => x.id === add.json.id));
    });

    await test('Audit log: a bad or negative limit works and never returns everything', async () => {
      for (const l of ['abc', '-1', '0', '1e9']) {
        const r = await api('GET', `/api/audit-log?limit=${l}`, { token: A.tok });
        assert.strictEqual(r.status, 200, `limit=${l}: ${r.status} ${r.text.slice(0, 100)}`);
        assert.ok(Array.isArray(r.json) && r.json.length <= 1000, `limit=${l}`);
      }
      const two = await api('GET', '/api/audit-log?limit=2', { token: A.tok });
      assert.ok(two.json.length <= 2);
    });

    await test('QR codes are drawn by our own server (SVG); empty or very long text is refused', async () => {
      const r = await api('GET', `/api/public/qr.svg?data=${encodeURIComponent('upi://pay?pa=test@upi&am=120')}`);
      assert.strictEqual(r.status, 200);
      assert.ok(r.type.startsWith('image/svg+xml') && r.text.includes('<svg'), r.type);
      assert.strictEqual((await api('GET', '/api/public/qr.svg')).status, 400);
      assert.strictEqual((await api('GET', `/api/public/qr.svg?data=${'x'.repeat(700)}`)).status, 400);
      for (const f of ['index.html', 'Menu/index.html', 'app/index.html', 'app/app.js', 'admin/index.html', 'admin/admin.js']) {
        assert.ok(!fs.readFileSync(path.join(ROOT, f), 'utf8').includes('api.qrserver.com'), `${f} still uses an outside QR website`);
      }
    });

    await test('The offline POS shell lists only files that exist', async () => {
      const sw = fs.readFileSync(path.join(ROOT, 'admin', 'sw.js'), 'utf8');
      const list = JSON.parse(sw.match(/SHELL_ASSETS = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"'));
      assert.ok(list.includes('/admin/admin.js'), 'admin.js is in the offline shell');
      for (const u of list) assert.strictEqual((await api('GET', u)).status, 200, u);
    });

    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});

    db.prepare("UPDATE cafes SET phone = ?, manager_passcode = ?, manager_passcode_hash = NULL, status = 'active' WHERE id = ?").run(B_PHONE, B_PIN, A.cid);

    await test("Table standees of another business show its own name, no Townside text, and no QR until its links are set", async () => {
      const external = [];
      const { ctx, page } = await signIn(browser, B_PHONE, B_PIN, { onExternal: u => external.push(u) });
      await page.evaluate(() => { window.openGoogleQRModal(); window.switchSocialEngineTab && window.switchSocialEngineTab('standee'); });
      await page.waitForTimeout(500);
      const m = await page.evaluate(() => ({
        text: document.getElementById('google-qr-modal').innerText + ' ' + (document.getElementById('soc-tab-standee') || {}).innerHTML,
        name: document.getElementById('gqr-cafe-name').textContent,
        qrShown: getComputedStyle(document.getElementById('gqr-qr-box')).display !== 'none',
        missing: document.getElementById('soc-standee-missing').textContent
      }));
      assert.strictEqual(m.name.trim(), 'Lakeview Bistro');
      assert.ok(!/townside|kulhad/i.test(m.text), 'Townside text on another business standee');
      assert.strictEqual(m.qrShown, false);
      assert.ok(/Instagram handle and Google review link/.test(m.missing), m.missing);
      assert.ok(!external.some(u => /qrserver/.test(u)), 'asked an outside QR website');
      await ctx.close();
    });

    await test("Once the business has its own review link, the standee QR is drawn locally from that link", async () => {
      const row = db.prepare('SELECT settings_json FROM cafe_settings WHERE cafe_id = ?').get(A.cid);
      const s = JSON.parse((row && row.settings_json) || '{}');
      s.google_review_url = 'https://g.page/r/lakeview-bistro/review';
      s.instagram_handle = '@lakeviewbistro';
      db.prepare('UPDATE cafe_settings SET settings_json = ? WHERE cafe_id = ?').run(JSON.stringify(s), A.cid);
      const { ctx, page } = await signIn(browser, B_PHONE, B_PIN);
      await page.evaluate(() => { window.openGoogleQRModal(); window.switchSocialEngineTab && window.switchSocialEngineTab('standee'); });
      await page.waitForTimeout(1200);
      const q = await page.evaluate(() => {
        const img = document.getElementById('gqr-qr-img');
        return { src: img.getAttribute('src') || '', loaded: img.complete && img.naturalWidth > 0, cta: document.getElementById('gqr-cta').textContent,
          ig: document.getElementById('soc-standee-ig-img').getAttribute('src') || '' };
      });
      assert.ok(q.src.includes('/api/public/qr.svg?data=') && q.src.includes(encodeURIComponent('https://g.page/r/lakeview-bistro/review')), q.src);
      assert.ok(q.loaded, 'QR image did not load');
      assert.ok(q.ig.includes(encodeURIComponent('https://instagram.com/lakeviewbistro')), q.ig);
      assert.ok(/@lakeviewbistro/.test(q.cta), q.cta);
      await ctx.close();
    });

    await test('Townside keeps its own Instagram and review standee; Visual Customizer asks for no missing pictures', async () => {
      const { ctx, page } = await signIn(browser, '7696639192', TOWN_PIN);
      await page.evaluate(() => window.openGoogleQRModal());
      await page.waitForTimeout(800);
      const src = await page.evaluate(() => document.getElementById('gqr-qr-img').getAttribute('src') || '');
      assert.ok(src.includes(encodeURIComponent('https://g.page/r/townsidecafe/review')), src);
      page.missing.length = 0;
      await page.evaluate(() => window.switchSection('visual-customizer'));
      await page.waitForTimeout(3000);
      assert.deepStrictEqual(page.missing.filter(u => !u.startsWith('/api/')), [], 'missing files: ' + page.missing.join(', '));
      await ctx.close();
    });

    await test('QR menu pages have no <img> with an empty src', async () => {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      for (const u of ['/', '/Menu/', '/app/']) {
        await page.goto(`${BASE}${u}`, { waitUntil: 'networkidle' });
        const empties = await page.evaluate(() => [...document.querySelectorAll('img')].filter(i => i.getAttribute('src') !== null && i.getAttribute('src').trim() === '').map(i => i.id || i.className));
        assert.deepStrictEqual(empties, [], u);
      }
      await ctx.close();
    });

    await test('The POS opens offline after one online visit (new versioned shell cache)', async () => {
      const { ctx, page } = await signIn(browser, '7696639192', TOWN_PIN);
      await page.evaluate(() => navigator.serviceWorker && navigator.serviceWorker.ready);
      // the cache name is versioned in sw.js; read it so a version bump does not break this check
      const cacheName = fs.readFileSync(path.join(ROOT, 'admin', 'sw.js'), 'utf8').match(/CACHE_NAME\s*=\s*'([^']+)'/)[1];
      await until(page, async (name) => {
        const keys = await caches.keys();
        if (!keys.includes(name)) return false;
        const c = await caches.open(name);
        return !!(await c.match('/admin/admin.js', { ignoreSearch: true }));
      }, cacheName, 20000);
      await ctx.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      assert.ok(await page.evaluate(() => typeof window.switchSection === 'function'), 'admin.js did not load offline');
      await ctx.close();
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nPhase 2 small fixes Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
