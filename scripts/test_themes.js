'use strict';

/**
 * FoodFlow — theme system: calendar/festival auto themes, owner look settings, per-business isolation,
 * and the customer app actually rendering them (browser).   node scripts/test_themes.js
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
const PORT = 5085;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_themes_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'ui');
const security = require(path.join(ROOT, 'backend', 'security.js'));
const TOWN_PIN = 'Town#Themes-1';
const BETA_PIN = 'Beta#Themes-2';
const BETA_PHONE = '9000000002';
const CASHIER_PW = 'Cashier#Themes-88';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function req(method, p, { token, body } = {}) {
  return new Promise((resolve) => {
    const u = new URL(BASE + p); const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload = null;
    if (body) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(payload); }
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c));
      res.on('end', () => { const text = Buffer.concat(ch).toString(); let json = null; try { json = JSON.parse(text); } catch (_) { } resolve({ status: res.statusCode, text, json }); });
    });
    r.on('error', (e) => resolve({ status: -1, text: e.message }));
    if (payload) r.write(payload); r.end();
  });
}
const todayIst = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB); src.close();
  {
    const d = new Database(TMP_DB);
    d.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN);
    // never call the owner's real Gemini key from a test: the built-in generator is used instead
    try { d.prepare("UPDATE settings SET gemini_api_key = ''").run(); } catch (_) { }
    d.prepare(`INSERT INTO cafes (id, slug, name, status, phone, manager_passcode) VALUES ('cafe-beta', 'cafe-beta', 'Cafe Beta', 'active', ?, ?)`).run(BETA_PHONE, BETA_PIN);
    d.close();
  }
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' }
  });
  let logs = ''; child.stdout.on('data', d => logs += d); child.stderr.on('data', d => logs += d);
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (let i = 0; i < 80; i++) { if ((await req('GET', '/api/public/cafe-info')).status === 200) break; await new Promise(r => setTimeout(r, 250)); }
    const lt = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: '7696639192', passcode: TOWN_PIN } });
    const lb = await req('POST', '/api/auth/verify-master-passcode', { body: { phone: BETA_PHONE, passcode: BETA_PIN } });
    assert.strictEqual(lt.status, 200, lt.text); assert.strictEqual(lb.status, 200, lb.text);
    const townTok = lt.json.token, betaTok = lb.json.token;

    await test('No festival is reported on an ordinary day', async () => {
      const r = await req('GET', '/api/public/theme');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.json.festival, null, 'festival should be null today');
      assert.strictEqual(r.json.look.theme_mode, 'auto');
    });

    // Schedule a festival for today (re-uses a shipped preset theme)
    {
      const d = new Database(TMP_DB);
      d.prepare("INSERT INTO festival_schedules (festival_name, festival_date, theme_id, days_before, days_after, priority, recurring, enabled, region, cafe_id) VALUES ('Royal Diwali Celebration', ?, 3, 0, 0, 99, 0, 1, 'IN', 'townside')").run(todayIst());
      d.close();
    }

    await test('Live calendar: a festival scheduled for today becomes the auto theme', async () => {
      const r = await req('GET', '/api/public/theme?cafe=townside');
      assert(r.json.festival, 'festival missing');
      assert(/Diwali/i.test(r.json.festival.name));
      assert(r.json.festival.config.palette && r.json.festival.config.palette.gold, 'palette missing');
      assert(r.json.festival.config.announcement && r.json.festival.config.announcement.text);
    });

    await test('The festival shows to another business with ITS OWN name, never Townside\'s', async () => {
      const r = await req('GET', '/api/public/theme?cafe=cafe-beta');
      assert(r.json.festival, 'festival missing for Cafe Beta');
      const txt = JSON.stringify(r.json.festival);
      assert(txt.includes('Cafe Beta'), 'Cafe Beta name not used');
      assert(!/Townside/i.test(txt), 'Townside name leaked into Cafe Beta festival: ' + txt.match(/.{20}Townside.{20}/i));
    });

    await test('Owner look settings: style, brand colour, manual mode (validated)', async () => {
      assert.strictEqual((await req('POST', '/api/theme/look', { body: { app_style: 'ocean' } })).status, 401, 'public can change the look');
      assert.strictEqual((await req('POST', '/api/theme/look', { token: townTok, body: { app_style: 'neon-hack' } })).status, 400);
      assert.strictEqual((await req('POST', '/api/theme/look', { token: townTok, body: { brand_color: 'javascript:alert(1)' } })).status, 400);
      const ok = await req('POST', '/api/theme/look', { token: townTok, body: { app_style: 'ocean', brand_color: '#0ea5e9', theme_mode: 'manual' } });
      assert.strictEqual(ok.status, 200, ok.text);
      const r = await req('GET', '/api/public/theme?cafe=townside');
      assert.strictEqual(r.json.look.app_style, 'ocean');
      assert.strictEqual(r.json.look.theme_mode, 'manual');
      assert.strictEqual(r.json.look.brand_color, '#0ea5e9');
      assert.strictEqual(r.json.festival, null, 'manual mode must switch festival auto-theming off');
    });

    await test('One business changing its look never changes another business', async () => {
      const b = await req('GET', '/api/public/theme?cafe=cafe-beta');
      assert.strictEqual(b.json.look.app_style, 'classic');
      assert.strictEqual(b.json.look.theme_mode, 'auto');
      assert(b.json.festival, 'Cafe Beta should still follow the calendar');
      const r = await req('POST', '/api/theme/look?cafe=townside', { token: betaTok, body: { app_style: 'berry' } });
      assert([403, 200].includes(r.status));
      const t = await req('GET', '/api/public/theme?cafe=townside');
      assert.strictEqual(t.json.look.app_style, 'ocean', 'Cafe Beta changed Townside\'s look');
    });

    await test('Cashiers cannot change the menu look', async () => {
      const d = new Database(TMP_DB);
      d.prepare("INSERT INTO users (name, email, password, role, cafe_id) VALUES ('Cash Theme', 'cash.theme@townside.test', ?, 'cashier', 'townside')").run(security.hashSecret(CASHIER_PW));
      d.close();
      const l = await req('POST', '/api/auth/login', { body: { email: 'cash.theme@townside.test', password: CASHIER_PW } });
      assert.strictEqual(l.status, 200, l.text);
      assert.strictEqual((await req('POST', '/api/theme/look', { token: l.json.token, body: { app_style: 'rose' } })).status, 403);
    });

    await test('Email login locks the account after repeated wrong passwords', async () => {
      let last;
      for (let i = 0; i < 6; i++) last = await req('POST', '/api/auth/login', { body: { email: 'cash.theme@townside.test', password: 'wrong-' + i } });
      assert.strictEqual(last.status, 423, 'expected lockout, got ' + last.status);
      const good = await req('POST', '/api/auth/login', { body: { email: 'cash.theme@townside.test', password: CASHIER_PW } });
      assert.strictEqual(good.status, 423, 'locked account accepted the right password during lockout');
    });

    // reset Townside back to auto for the browser checks
    await req('POST', '/api/theme/look', { token: townTok, body: { theme_mode: 'auto', app_style: 'classic', brand_color: '' } });

    await test('Customer app renders the festival: dark palette, ribbon, particles', async () => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(`${BASE}/Menu/?cafe=townside`, { waitUntil: 'networkidle' });
      await p.evaluate(() => { if (window.skipOnboarding) window.skipOnboarding(); }); await p.waitForTimeout(600);
      await p.waitForTimeout(1800);
      const st = await p.evaluate(() => ({ dark: document.documentElement.classList.contains('ff-dark'), src: document.documentElement.getAttribute('data-ff-theme-src'), ribbon: !!document.querySelector('.ff-ribbon'), particles: document.querySelectorAll('.ff-particles span').length, brand: getComputedStyle(document.documentElement).getPropertyValue('--ff-brand').trim() }));
      assert.strictEqual(st.src, 'festival', JSON.stringify(st));
      assert(st.dark, 'festival palette should render dark');
      assert(st.ribbon, 'festival ribbon missing');
      assert(st.particles > 0, 'particles missing');
      await p.screenshot({ path: path.join(OUT, 'theme_festival_m.png') });
      assert.strictEqual(errs.length, 0, errs.join('\n'));
      await ctx.close();
    });

    await test('Customer app renders the owner\'s chosen style and brand colour (manual)', async () => {
      await req('POST', '/api/theme/look', { token: townTok, body: { theme_mode: 'manual', app_style: 'ocean', brand_color: '' } });
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const p = await ctx.newPage();
      await p.goto(`${BASE}/Menu/?cafe=townside`, { waitUntil: 'networkidle' });
      await p.evaluate(() => { if (window.skipOnboarding) window.skipOnboarding(); }); await p.waitForTimeout(600);
      await p.waitForTimeout(1800);
      const st = await p.evaluate(() => ({ dark: document.documentElement.classList.contains('ff-dark'), src: document.documentElement.getAttribute('data-ff-theme-src'), ribbon: !!document.querySelector('.ff-ribbon'), brand: getComputedStyle(document.documentElement).getPropertyValue('--ff-brand').trim() }));
      assert.strictEqual(st.src, 'style', JSON.stringify(st));
      assert.strictEqual(st.brand.toLowerCase(), '#0284c7');
      assert(!st.dark && !st.ribbon);
      await p.screenshot({ path: path.join(OUT, 'theme_ocean_m.png') });
      await req('POST', '/api/theme/look', { token: townTok, body: { app_style: 'midnight' } });
      await p.reload({ waitUntil: 'networkidle' });
      await p.evaluate(() => { if (window.skipOnboarding) window.skipOnboarding(); }); await p.waitForTimeout(600);
      await p.waitForTimeout(1500);
      assert(await p.evaluate(() => document.documentElement.classList.contains('ff-dark')), 'Midnight should be dark');
      await p.screenshot({ path: path.join(OUT, 'theme_midnight_m.png') });
      await ctx.close();
    });

    await test('Admin: owner changes style, festival toggle and creates an AI theme from a rough prompt', async () => {
      await req('POST', '/api/theme/look', { token: townTok, body: { theme_mode: 'auto', app_style: 'classic', brand_color: '', reset_theme: true } });
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 } });
      const p = await ctx.newPage();
      const errs = []; p.on('pageerror', e => errs.push(e.message));
      await p.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
      await p.click('#admin-tab-pin');
      await p.fill('#admin-input-phone-pin', '7696639192');
      await p.fill('#admin-input-passcode', TOWN_PIN);
      await p.click('#btn-admin-verify-pin');
      await p.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await p.waitForTimeout(2500);
      await p.evaluate(() => window.switchSection('visual-customizer'));
      await p.waitForSelector('#ff-look-panel .ff-sw', { timeout: 10000 });
      await p.click('#ff-look-panel [data-style="rose"]');
      await p.waitForFunction(() => /Style saved/.test(document.getElementById('ff-look-msg').textContent), null, { timeout: 8000 });
      assert.strictEqual((await req('GET', '/api/public/theme?cafe=townside')).json.look.app_style, 'rose');
      await p.evaluate(() => document.getElementById('ff-look-auto').click());
      await p.waitForFunction(() => /off/.test(document.getElementById('ff-look-msg').textContent), null, { timeout: 8000 });
      assert.strictEqual((await req('GET', '/api/public/theme?cafe=townside')).json.look.theme_mode, 'manual');
      await p.fill('#ff-ai-prompt', 'monsoon chai evenings');
      await p.click('#ff-ai-go');
      await p.waitForSelector('#ff-ai-apply', { timeout: 20000 });
      await p.screenshot({ path: path.join(OUT, 'admin_menu_look.png') });
      await p.click('#ff-ai-apply');
      await p.waitForFunction(() => /applied/i.test(document.getElementById('ff-look-msg').textContent), null, { timeout: 10000 });
      const t = (await req('GET', '/api/public/theme?cafe=townside')).json;
      assert.notStrictEqual(t.active_theme, 'classic', 'AI theme was not applied');
      assert(t.theme_config.palette && t.theme_config.palette.gold, 'AI theme has no palette');
      await p.click('#ff-look-reset');
      await p.waitForFunction(() => /automatic/i.test(document.getElementById('ff-look-msg').textContent), null, { timeout: 8000 });
      assert.strictEqual((await req('GET', '/api/public/theme?cafe=townside')).json.active_theme, 'classic');
      assert.strictEqual(errs.length, 0, errs.join('\n'));
      await ctx.close();
    });
  } finally {
    await browser.close(); child.kill();
    await new Promise(r => setTimeout(r, 800));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  if (failed) fs.writeFileSync(path.join(ROOT, 'test-results', 'server_themes.log'), logs);
  console.log(`\nThemes Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
