'use strict';

/**
 * FoodFlow — readable text and clear notifications.   node scripts/test_readable_ui.js
 *
 * Owner feedback (2026-12-05): "kahin kahin font nazar nahi aate, kahin dark hai, notification system sahi nahi".
 * - Light theme admin: POS, Offers, Dashboard, WhatsApp, Food costing, Visual studio have no text that is
 *   too faint to read (contrast below 2.2 against its real background)
 * - Dark theme admin and the QR menu (incl. the dish pop-up) have none either
 * - Light theme: the alert drawer and pop-up dialogs are light, not dark-green boxes
 * - Toasts: one stack, a colour per kind (success / error / warning / info), newest at the bottom,
 *   close on click, at most 4, the same message twice shows once
 * - Alert history is kept per business: another business on the same device never sees it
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
const PORT = 5119;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_readable_${Date.now()}.db`);
const PIN = 'Town#Readable-1';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
const get = (p) => new Promise((resolve, reject) => { http.get(BASE + p, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject); });

// In the page: visible text whose contrast with its real (solid) background is below `limit`
function faintText(limit) {
  const parse = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const bgOf = (el) => {
    const layers = []; let e = el;
    while (e && e.nodeType === 1) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') {
        if (/url\(/.test(cs.backgroundImage)) return null;
        const cols = (cs.backgroundImage.match(/rgba?\([^)]+\)/g) || []).map(parse).filter(Boolean);
        if (cols.length) { const n = cols.length; const a = cols.reduce((s, c) => ({ r: s.r + c.r / n, g: s.g + c.g / n, b: s.b + c.b / n, a: s.a + c.a / n }), { r: 0, g: 0, b: 0, a: 0 }); a.a = Math.min(1, a.a); layers.push(a); if (a.a >= 0.95) break; }
      }
      const c = parse(cs.backgroundColor); if (c && c.a > 0) { layers.push(c); if (c.a >= 0.99) break; }
      e = e.parentElement;
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 }; for (let i = layers.length - 1; i >= 0; i--) bg = blend(layers[i], bg); return bg;
  };
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue;
    if (![...el.childNodes].some(n => n.nodeType === 3 && /[A-Za-z0-9₹]/.test(n.textContent))) continue;
    const r = el.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.top > innerHeight * 3) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || /text/.test(cs.webkitBackgroundClip || '')) continue;
    let op = 1; for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity) || 1; if (op < 0.3) continue;
    const fg = parse(cs.color); if (!fg || fg.a < 0.15) continue;
    const bg = bgOf(el); if (!bg) continue;
    const f = blend(fg, bg), L1 = lum(f), L2 = lum(bg), ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    if (ratio < limit) out.push(`${ratio.toFixed(2)} "${el.textContent.trim().slice(0, 30)}" (${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${String(el.className).split(' ')[0]})`);
  }
  return out;
}

async function main() {
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB);
  src.close();
  const db = new Database(TMP_DB);
  db.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(PIN);
  db.close();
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
    browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
    const admin = async (theme) => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      await ctx.addInitScript((t) => { try { localStorage.setItem('townside_ui_theme', t); } catch (_) { } }, theme);
      const page = await ctx.newPage();
      const errs = []; page.on('pageerror', e => errs.push(e.message));
      await page.goto(`${BASE}/admin/?role=owner`, { waitUntil: 'networkidle' });
      await page.click('#admin-tab-pin');
      await page.fill('#admin-input-phone-pin', '7696639192');
      await page.fill('#admin-input-passcode', PIN);
      await page.click('#btn-admin-verify-pin');
      await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
      await page.waitForTimeout(2500);
      return { ctx, page, errs };
    };
    const SECTIONS = ['dashboard', 'pos', 'offers', 'whatsapp-gateway', 'food-costing', 'visual-customizer', 'tables', 'kds', 'settings'];

    for (const theme of ['light', 'dark']) {
      await test(`${theme} theme: no faint text on the main admin tabs`, async () => {
        const { ctx, page, errs } = await admin(theme);
        const bad = {};
        for (const s of SECTIONS) {
          await page.evaluate((x) => window.switchSection(x), s);
          await page.waitForTimeout(1400);
          let f = await page.evaluate(faintText, 2.2);
          if (f.length) { await page.waitForTimeout(1500); f = await page.evaluate(faintText, 2.2); }   // a list that was just redrawn
          if (f.length) bad[s] = f.slice(0, 4);
        }
        assert.deepStrictEqual(bad, {}, 'faint text: ' + JSON.stringify(bad));
        assert.deepStrictEqual(errs, []);
        await ctx.close();
      });
    }

    await test('Light theme: alert drawer and pop-up dialogs are light, with readable text', async () => {
      const { ctx, page } = await admin('light');
      await page.evaluate(() => { triggerCafeAlert({ type: 'order', title: 'New order', message: 'Table 4 ordered 2 items', sound: false }); toggleNotificationDrawer(true); });
      await page.waitForTimeout(700);
      const lumOf = (sel) => page.evaluate((s) => { const c = getComputedStyle(document.querySelector(s)).backgroundColor.match(/\d+(\.\d+)?/g).map(Number); return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255; }, sel);
      assert.ok(await lumOf('#notif-drawer') > 0.9, 'alert drawer is dark');
      assert.deepStrictEqual(await page.evaluate(faintText, 2.2), [], 'faint text with the drawer open');
      await page.evaluate(() => toggleNotificationDrawer(false));
      // a pop-up dialog (same component used by confirm/prompt)
      await page.evaluate(() => { document.getElementById('app-dialog-backdrop').classList.add('active'); document.getElementById('app-dialog-backdrop').style.display = 'flex'; });
      await page.waitForTimeout(500);
      assert.ok(await lumOf('#app-dialog-box') > 0.9, 'dialog box is dark');
      await ctx.close();
    });

    await test('Toasts: one stack, a colour per kind, newest at the bottom, click closes, max 4, no duplicates', async () => {
      const { ctx, page } = await admin('light');
      await page.evaluate(() => { document.querySelectorAll('#ff-toasts .toast-msg').forEach(t => t.remove()); });
      await page.evaluate(() => { notify('Saved ok', 'success'); notify('❌ Payment failed'); notify('⚠️ Low stock'); notify('Heads up', 'info'); notify('Heads up', 'info'); });
      const r = await page.evaluate(() => [...document.querySelectorAll('#ff-toasts .toast-msg')].map(t => ({ k: t.className, txt: t.querySelector('.ff-t-txt').textContent, top: t.getBoundingClientRect().top })));
      assert.deepStrictEqual(r.map(x => x.k.replace('toast-msg ', '')), ['ff-t-success', 'ff-t-error', 'ff-t-warning', 'ff-t-info'], JSON.stringify(r));
      assert.ok(r[0].top < r[3].top, 'newest is not at the bottom');
      const overlap = r.some((x, i) => i && Math.abs(x.top - r[i - 1].top) < 20);
      assert.ok(!overlap, 'toasts overlap');
      await page.evaluate(() => notify('fifth', 'info'));
      assert.strictEqual(await page.locator('#ff-toasts .toast-msg').count(), 4);
      await page.locator('#ff-toasts .toast-msg').first().click();
      await page.waitForTimeout(500);
      assert.strictEqual(await page.locator('#ff-toasts .toast-msg').count(), 3);
      await ctx.close();
    });

    await test('Alert history is kept per business', async () => {
      const { ctx, page } = await admin('light');
      const r = await page.evaluate(() => {
        triggerCafeAlert({ type: 'bill', title: 'Paid', message: 'Bill 12 settled', sound: false });
        const mine = getStoredNotifications().length;
        const realCafe = localStorage.getItem('townside_active_cafe');
        localStorage.setItem('townside_active_cafe', JSON.stringify({ id: 'other_business' }));
        const other = getStoredNotifications().length;
        localStorage.setItem('townside_active_cafe', realCafe);
        return { mine, other, oldKey: localStorage.getItem('townside_notifications_history') };
      });
      assert.ok(r.mine >= 1);
      assert.strictEqual(r.other, 0, 'another business sees these alerts');
      assert.strictEqual(r.oldKey, null, 'alerts still stored under the shared key');
      await ctx.close();
    });

    await test('QR menu and the dish pop-up have no faint text', async () => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      const page = await ctx.newPage();
      await page.goto(`${BASE}/Menu/`, { waitUntil: 'load' });
      await page.waitForSelector('#menu-cont .dc', { timeout: 15000 });
      await page.waitForTimeout(1500);
      assert.deepStrictEqual(await page.evaluate(faintText, 2.2), [], 'menu');
      await page.locator('#menu-cont .dc').first().click();
      await page.waitForTimeout(1500);
      assert.deepStrictEqual(await page.evaluate(faintText, 2.2), [], 'dish pop-up');
      await ctx.close();
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nReadable UI Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
