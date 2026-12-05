'use strict';

/**
 * FoodFlow — QR menu "dishes first".   node scripts/test_qr_menu_dishes_first.js
 *
 * Owner's choice (2026-12-05): a guest who scans the QR should see dishes and prices straight away.
 * - First visit to /Menu/: no intro card, no sign-in sheet, dishes visible on the first screen
 * - No big headline banner; the big category circles are hidden (sticky tabs pick categories)
 * - "All" shows every dish under its category heading, in menu order; search shows a plain list
 * - Dish names and descriptions are shown as text (a name with HTML is not run)
 * - Bestseller label fits on the small photo
 * - On a laptop the menu uses more width than a phone column, with two columns of dishes
 * - The full app (/app/) still shows its intro on a first visit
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
const PORT = 5117;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_qr_dishes_${Date.now()}.db`);
const EVIL = '<img src=x onerror="window.__pwned=1">Evil Paneer';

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
  // a dish whose name and description contain HTML, in Townside's first category
  const cat = db.prepare("SELECT id FROM categories WHERE cafe_id = 'townside' AND active = 1 ORDER BY sort_order, id LIMIT 1").get();
  db.prepare("INSERT INTO menu_items (id, cafe_id, category_id, name, description, price, veg, available) VALUES (1999001, 'townside', ?, ?, ?, 123, 1, 1)")
    .run(cat.id, EVIL, '<b>bold</b> & spicy');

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
    // a fresh visitor: nothing in localStorage
    const open = async (url, viewport = { width: 390, height: 844 }) => {
      const ctx = await browser.newContext({ viewport });
      await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
      const page = await ctx.newPage();
      const errs = [];
      page.on('pageerror', e => errs.push(e.message));
      await page.goto(BASE + url, { waitUntil: 'load' });
      await page.waitForSelector('#menu-cont .dc', { timeout: 15000 });
      await page.waitForTimeout(2500);   // intro and sign-in used to open after a short delay
      return { ctx, page, errs };
    };

    await test('First QR visit: no intro card, no sign-in sheet, dishes on the first screen', async () => {
      const { ctx, page, errs } = await open('/Menu/');
      const r = await page.evaluate(() => {
        const first = document.querySelector('#menu-cont .dc');
        const rect = first.getBoundingClientRect();
        return {
          onb: !!document.querySelector('#onb.show'),
          auth: !!document.querySelector('#auth-screen.show'),
          firstTop: rect.top, firstBottom: rect.bottom, vh: innerHeight,
          hero: !!document.querySelector('.ffq-hero'),
          circles: (() => { const c = document.getElementById('cats'); return !!c && c.offsetParent !== null; })(),
          tabs: document.querySelectorAll('.ffq-tab').length
        };
      });
      assert.ok(!r.onb, 'intro card shown');
      assert.ok(!r.auth, 'sign-in sheet shown');
      assert.ok(r.firstBottom < r.vh, `first dish not on the first screen (top ${r.firstTop}, screen ${r.vh})`);
      assert.ok(!r.hero, 'big headline banner shown');
      assert.ok(!r.circles, 'big category circles still shown');
      assert.ok(r.tabs > 1, 'category tabs missing');
      assert.deepStrictEqual(errs, []);
      await ctx.close();
    });

    await test('"All" lists every dish under its category heading, in menu order; search shows a plain list', async () => {
      const { ctx, page } = await open('/Menu/');
      const r = await page.evaluate(() => {
        const heads = [...document.querySelectorAll('#menu-cont .dgrp-h')].map(h => h.dataset.s);
        const order = S.cats.map(c => c.slug).filter(s => heads.includes(s));
        return {
          heads, order,
          shown: document.querySelectorAll('#menu-cont .dc').length,
          expected: S.items.filter(i => i.available !== 0).length,
          counts: [...document.querySelectorAll('#menu-cont .dgrp-h')].every(h => Number(h.querySelector('small').textContent) === h.nextElementSibling.querySelectorAll('.dc').length)
        };
      });
      assert.ok(r.heads.length > 1, 'no category headings');
      assert.deepStrictEqual(r.heads.filter(h => h), r.order, 'headings not in menu order');
      assert.strictEqual(r.shown, r.expected, 'not every dish listed');
      assert.ok(r.counts, 'heading counts wrong');
      await page.fill('#sinp', 'pizza');
      await page.waitForTimeout(800);
      const s = await page.evaluate(() => ({ heads: document.querySelectorAll('#menu-cont .dgrp-h').length, shown: document.querySelectorAll('#menu-cont .dc').length }));
      assert.strictEqual(s.heads, 0, 'search results still grouped');
      assert.ok(s.shown > 0, 'search found nothing');
      await ctx.close();
    });

    await test('Dish names and descriptions are shown as text, never run as HTML', async () => {
      const { ctx, page } = await open('/Menu/');
      const r = await page.evaluate(() => {
        const card = [...document.querySelectorAll('#menu-cont .dc')].find(c => (c.querySelector('.dc-name') || {}).textContent?.includes('Evil Paneer'));
        return {
          found: !!card, pwned: !!window.__pwned,
          name: card && card.querySelector('.dc-name').textContent,
          injectedImg: card ? card.querySelectorAll('.dc-name img, .dc-desc b').length : -1,
          desc: card && card.querySelector('.dc-desc') && card.querySelector('.dc-desc').textContent
        };
      });
      assert.ok(r.found, 'test dish not listed');
      assert.ok(!r.pwned, 'HTML in a dish name ran');
      assert.strictEqual(r.injectedImg, 0, 'HTML inserted into the card');
      assert.ok(r.name.includes('<img'), 'name not shown as text');
      assert.strictEqual(r.desc, '<b>bold</b> & spicy');
      await ctx.close();
    });

    await test('Bestseller label fits on the small photo', async () => {
      const { ctx, page } = await open('/Menu/');
      const r = await page.evaluate(() => [...document.querySelectorAll('#menu-cont .dc-bestseller')].slice(0, 5).map(b => {
        const img = b.closest('.dc-imgw').getBoundingClientRect(), br = b.getBoundingClientRect();
        return { fits: br.right <= img.right - 24 && b.scrollWidth <= b.clientWidth + 1, label: getComputedStyle(b, '::before').content };
      }));
      assert.ok(r.length > 0, 'no bestseller labels in the fixture');
      assert.ok(r.every(x => x.fits), 'label overflows: ' + JSON.stringify(r));
      await ctx.close();
    });

    await test('On a laptop the menu is wider than a phone column, with two columns of dishes', async () => {
      const { ctx, page } = await open('/Menu/', { width: 1440, height: 900 });
      const r = await page.evaluate(() => ({
        app: document.getElementById('app').getBoundingClientRect().width,
        cols: getComputedStyle(document.querySelector('#menu-cont .dgrid')).gridTemplateColumns.split(' ').length
      }));
      assert.ok(r.app > 700, 'menu still a phone column: ' + r.app);
      assert.strictEqual(r.cols, 2);
      await ctx.close();
    });

    await test('The full app (/app/) still shows its intro on a first visit', async () => {
      const { ctx, page } = await open('/app/');
      assert.ok(await page.evaluate(() => !!document.querySelector('#onb.show')), 'app intro missing');
      await ctx.close();
    });
  } finally {
    if (browser) await browser.close().catch(() => { });
    child.kill();
    db.close();
    await new Promise(r => setTimeout(r, 600));
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) { try { fs.unlinkSync(f); } catch (_) { } }
  }
  console.log(`\nQR menu dishes first Result: ${passed} passed, ${failed} failed`);
  if (failed) { console.log(logs.slice(-1500)); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
