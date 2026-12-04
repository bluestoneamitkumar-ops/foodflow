'use strict';
// Screenshot the customer QR-menu app (mobile + desktop): node scripts/shoot_app.js
const fs = require('fs');
const { testDbSource } = require('./lib/testDb');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const Database = require('better-sqlite3');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const PORT = 5087;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_app_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'ui');
const get = (p) => new Promise((resolve, reject) => { http.get(BASE + p, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject); });

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB); src.close();
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0' }
  });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  try {
    for (let i = 0; i < 80; i++) { try { if (await get('/api/public/cafe-info') === 200) break; } catch (_) { } await new Promise(r => setTimeout(r, 250)); }
    for (const vp of [{ n: 'm', width: 390, height: 844 }, { n: 'd', width: 1280, height: 860 }]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      page.on('pageerror', e => console.log('PAGEERROR', vp.n, e.message));
      await page.goto(`${BASE}/Menu/?cafe=townside`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(OUT, `app_${vp.n}_1_first.png`) });
      const skip = page.getByText('Skip', { exact: true });
      if (await skip.isVisible().catch(() => false)) { await skip.click(); await page.waitForTimeout(1200); }
      await page.screenshot({ path: path.join(OUT, `app_${vp.n}_2_home.png`) });
      await page.evaluate(() => window.scrollTo(0, 700));
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(OUT, `app_${vp.n}_3_scroll.png`) });
      // open the cart tab and the first dish
      await page.mouse.move(200, 500); await page.mouse.wheel(0, 1400); await page.waitForTimeout(700); await page.screenshot({ path: path.join(OUT, 'app_' + vp.n + '_3b_dishes.png') });
      const cart = page.locator('.ni').filter({ hasText: /cart/i }).first();
      if (await cart.isVisible().catch(() => false)) { await cart.click({ force: true, timeout: 4000 }).catch(() => {}); await page.waitForTimeout(800); await page.screenshot({ path: path.join(OUT, `app_${vp.n}_4_cart.png`) }); }
      await ctx.close();
    }
  } finally {
    await browser.close(); child.kill();
    await new Promise(r => setTimeout(r, 700));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  console.log('saved');
})().catch(e => { console.error(e); process.exit(1); });
