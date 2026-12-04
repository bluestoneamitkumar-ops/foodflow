'use strict';
// Screenshot helper for design review: node scripts/shoot_ui.js [section ...]
// Runs the server on a temporary DB copy and saves screenshots to test-results/ui/
const fs = require('fs');
const { testDbSource } = require('./lib/testDb');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5088;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_ui_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'ui');
const PIN = 'Town#UiShots-1';
const sections = process.argv.slice(2).filter(a => !a.startsWith('--'));
const mobileOnly = process.argv.includes('--mobile');
const SECTIONS = sections.length ? sections : ['dashboard', 'pos', 'orders', 'tables', 'menu', 'inventory', 'customers', 'reports', 'settings'];

const get = (p) => new Promise((resolve, reject) => { http.get(BASE + p, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject); });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB); src.close();
  { const d = new Database(TMP_DB); d.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(PIN); d.close(); }
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' }
  });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (let i = 0; i < 80; i++) { try { if (await get('/api/public/cafe-info') === 200) break; } catch (_) { } await new Promise(r => setTimeout(r, 250)); }
    for (const vp of mobileOnly ? [{ n: 'm', width: 390, height: 844 }] : [{ n: 'd', width: 1440, height: 900 }, { n: 'm', width: 390, height: 844 }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      if (process.env.THEME) await page.addInitScript((t) => { try { localStorage.setItem('townside_ui_theme', t); } catch (_) { } }, process.env.THEME);
      page.on('pageerror', e => console.log('PAGEERROR', vp.n, e.message));
      await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
      await page.screenshot({ path: path.join(OUT, `${vp.n}_login.png`) });
      await page.click('#admin-tab-pin');
      await page.fill('#admin-input-phone-pin', '7696639192');
      await page.fill('#admin-input-passcode', PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await page.waitForTimeout(3500);
      for (const s of SECTIONS) {
        await page.evaluate((sec) => window.switchSection(sec), s);
        await page.waitForTimeout(1800);
        await page.screenshot({ path: path.join(OUT, `${process.env.THEME ? process.env.THEME + '_' : ''}${vp.n}_${s}.png`) });
      }
      await ctx.close();
    }
  } finally {
    await browser.close(); child.kill();
    await new Promise(r => setTimeout(r, 700));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  console.log('saved to', OUT);
})().catch(e => { console.error(e); process.exit(1); });
