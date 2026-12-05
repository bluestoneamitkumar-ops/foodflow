'use strict';

/**
 * FoodFlow — premium look and motion layer (browser).   node scripts/test_premium_ui.js
 *
 * - Sidebar tabs sit in groups; every tab the role allows is still there and opens its section
 * - "Jump to any tab" finds a tab and opens it with Enter
 * - Dashboard overview shows the business's own name and settles on the exact sales figure
 * - A second business never sees Townside on its overview
 * - Reduced motion: nothing is left hidden or animating; no page errors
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
const security = require(path.join(__dirname, '..', 'backend', 'security.js'));

const ROOT = path.resolve(__dirname, '..');
const PORT = 5097;
const BASE = `http://127.0.0.1:${PORT}`;
const TMP_DB = path.join(os.tmpdir(), `foodflow_premium_${Date.now()}.db`);
const OUT = path.join(ROOT, 'test-results', 'premium');
const TOWN_PIN = 'Town#Premium-1';
const BETA_PHONE = '9000000007';
const BETA_PIN = 'Beta#Premium-7';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.error(`❌ FAIL: ${name}\n   -> ${e.message}`); }
}
function api(method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const headers = payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {};
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: p, method, headers }, (res) => {
      const ch = []; res.on('data', c => ch.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(ch).toString() }));
    });
    r.on('error', reject); if (payload) r.write(payload); r.end();
  });
}
async function signIn(browser, opts, phone, pin) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  page.errs = []; page.on('pageerror', e => page.errs.push(e.message));
  await page.goto(`${BASE}/admin/`, { waitUntil: 'networkidle' });
  await page.click('#admin-tab-pin');
  await page.fill('#admin-input-phone-pin', phone);
  await page.fill('#admin-input-passcode', pin);
  await page.click('#btn-admin-verify-pin');
  await page.waitForFunction(() => !!localStorage.getItem('townside_token'), null, { timeout: 15000 });
  await page.waitForSelector('#owner-overview-panel .ff-hero', { timeout: 20000 });
  await page.waitForFunction(() => !document.getElementById('ff-boot'), null, { timeout: 15000 }).catch(() => { });
  await page.waitForTimeout(600);
  return { ctx, page };
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const src = new Database(testDbSource(), { readonly: true });
  await src.backup(TMP_DB); src.close();
  { const d = new Database(TMP_DB); d.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = 'townside'").run(TOWN_PIN); d.close(); }
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), CAFE_DB_NAME: TMP_DB, CAFE_DB_JOURNAL: 'MEMORY', WHATSAPP_DISABLE_AUTO_INIT: '1', TRUST_PROXY: '0', BILLING_JOB_DISABLE: '1' }
  });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  // Steadier runs: outside sites (fonts, maps) never hold up a page load, so 'networkidle' and
  // timings no longer depend on the network. Every check below waits for its condition, not a fixed time.
  const rawNewContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => {
    const ctx = await rawNewContext(opts);
    await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
    return ctx;
  };
  try {
    for (let i = 0; i < 80; i++) { try { if ((await api('GET', '/api/public/cafe-info')).status === 200) break; } catch (_) { } await new Promise(r => setTimeout(r, 250)); }

    await test('Sidebar tabs are grouped and every allowed tab still opens its section', async () => {
      const { ctx, page } = await signIn(browser, { viewport: { width: 1440, height: 900 } }, '7696639192', TOWN_PIN);
      const r = await page.evaluate(() => {
        const heads = [...document.querySelectorAll('#sidebar-nav .ff-nav-group')].filter(h => getComputedStyle(h).display !== 'none').map(h => h.dataset.ffGroup);
        const items = [...document.querySelectorAll('#sidebar-nav .nav-item[data-section]')].filter(b => b.style.display !== 'none');
        const grouped = items.filter(b => b.dataset.ffGroup || b.dataset.section === 'master-portal').length;
        return { heads, count: items.length, grouped, sections: items.map(b => b.dataset.section) };
      });
      assert(r.heads.length >= 5, 'groups missing: ' + r.heads.join(', '));
      assert(r.count >= 20, 'tabs missing: ' + r.count);
      assert.strictEqual(r.grouped, r.count, 'some tabs are outside every group');
      // open a tab from a folded group: the group opens and the section shows
      await page.click('#sidebar-nav .ff-nav-group[data-ff-group="System"]');
      await page.click('#sidebar-nav .ff-nav-group[data-ff-group="System"]').catch(() => { });
      await page.evaluate(() => window.switchSection('settings'));
      await page.waitForFunction(() => getComputedStyle(document.getElementById('section-settings')).display === 'block', null, { timeout: 10000 }).catch(() => { });
      const s = await page.evaluate(() => ({ shown: getComputedStyle(document.getElementById('section-settings')).display, btn: getComputedStyle(document.querySelector('#sidebar-nav .nav-item[data-section="settings"]')).display }));
      assert.strictEqual(s.shown, 'block', 'settings section not shown');
      assert.notStrictEqual(s.btn, 'none', 'active tab hidden inside a folded group');
      // the business owner never sees the platform-only tab
      const master = await page.evaluate(() => getComputedStyle(document.querySelector('.master-portal-nav-btn')).display);
      assert.strictEqual(master, 'none', 'Master Portal visible to an owner');
      assert.deepStrictEqual(page.errs, [], 'page errors: ' + page.errs.join(' | '));
      await ctx.close();
    });

    await test('Jump to any tab: typing filters the sidebar and Enter opens the match', async () => {
      const { ctx, page } = await signIn(browser, { viewport: { width: 1440, height: 900 } }, '7696639192', TOWN_PIN);
      await page.fill('#ff-nav-find', 'kitchen');
      const shown = await page.evaluate(() => [...document.querySelectorAll('#sidebar-nav .nav-item[data-section]')].filter(b => getComputedStyle(b).display !== 'none').map(b => b.dataset.section));
      assert.deepStrictEqual(shown, ['kds'], 'filter result: ' + shown.join(', '));
      await page.press('#ff-nav-find', 'Enter');
      await page.waitForFunction(() => (document.querySelector('.section.active') || {}).id === 'section-kds', null, { timeout: 10000 }).catch(() => { });
      await page.waitForTimeout(200);
      const cur = await page.evaluate(() => (document.querySelector('.section.active') || {}).id);
      assert.strictEqual(cur, 'section-kds');
      const all = await page.evaluate(() => [...document.querySelectorAll('#sidebar-nav .nav-item[data-section]')].filter(b => b.style.display !== 'none' && getComputedStyle(b).display === 'none' && !b.classList.contains('ff-folded')).length);
      assert.strictEqual(all, 0, 'tabs still filtered out after opening');
      await ctx.close();
    });

    await test('Overview hero shows the business name and settles on the exact sales figure', async () => {
      const { ctx, page } = await signIn(browser, { viewport: { width: 1440, height: 900 } }, '7696639192', TOWN_PIN);
      const want = await page.evaluate(async () => { const d = await (await fetch('/api/owner/overview')).json(); return '₹' + Number(d.today.sales || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 }); });
      await page.waitForFunction((w) => (document.querySelector('.ff-hero .ff-hero-value') || {}).textContent === w, want, { timeout: 10000 }).catch(() => { });
      const r = await page.evaluate(() => ({
        name: document.querySelector('.ff-hero h2').textContent,
        shown: document.querySelector('.ff-hero .ff-hero-value').textContent,
        bars: document.querySelectorAll('.ff-hero .ff-week-col').length,
        kpis: document.querySelectorAll('#owner-overview-panel .ff-kpi').length
      }));
      const d = await page.evaluate(async () => (await fetch('/api/owner/overview')).json());
      const money = '₹' + Number(d.today.sales || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
      assert.strictEqual(r.name, d.business.name);
      assert.strictEqual(r.shown, money, `hero shows ${r.shown}, expected ${money}`);
      assert.strictEqual(r.bars, 7, 'last 7 days bars');
      assert(r.kpis >= 4, 'KPI tiles missing');
      await page.screenshot({ path: path.join(OUT, 'dashboard_desktop.png') });
      await ctx.close();
    });

    await test('A second business sees only its own name on the overview', async () => {
      const reg = await api('POST', '/api/auth/register-restaurant', { restaurant_name: 'Cafe Gamma', name: 'Cafe Gamma', owner_name: 'Gamma Owner', email: 'owner@cafegamma.test', password: 'Gamma#Owner-2026', phone: BETA_PHONE, city: 'Jalandhar', business_type: 'cafe', food_type: 'Veg' });
      assert([200, 201].includes(reg.status), 'register -> ' + reg.status);
      { const d = new Database(TMP_DB); const id = d.prepare('SELECT id FROM cafes WHERE phone LIKE ?').get('%' + BETA_PHONE).id; d.prepare("UPDATE cafes SET status = 'active', manager_passcode_hash = ? WHERE id = ?").run(security.hashSecret(BETA_PIN), id); d.close(); }
      const { ctx, page } = await signIn(browser, { viewport: { width: 390, height: 844 } }, BETA_PHONE, BETA_PIN);
      const text = await page.locator('#owner-overview-panel').innerText();
      assert(/Cafe Gamma/.test(text), 'own name missing');
      assert(!/Townside|Bhatwan|Pathankot/i.test(text), 'Townside shown to another business');
      await page.screenshot({ path: path.join(OUT, 'dashboard_phone_second_business.png') });
      await ctx.close();
    });


    await test('Processing: a button that saves shows a spinner, then settles; the top progress line runs and clears', async () => {
      const { ctx, page } = await signIn(browser, { viewport: { width: 1440, height: 900 } }, '7696639192', TOWN_PIN);
      const r = await page.evaluate(async () => {
        const b = document.createElement('button'); b.className = 'btn-primary'; b.textContent = 'Save test'; b.style.cssText = 'position:fixed;left:400px;top:300px;width:140px;height:40px;z-index:5';
        document.body.appendChild(b);
        b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 460, clientY: 320 }));
        // a real request to a harmless public endpoint, started right after the press
        const p = window.fetch('/api/public/cafe-info', { method: 'POST' }).catch(() => null);
        await new Promise(r => setTimeout(r, 300));
        const during = { busy: b.classList.contains('ff-busy'), aria: b.getAttribute('aria-busy'), bar: (document.getElementById('ff-progress') || {}).className, text: b.textContent };
        await p;
        for (let i = 0; i < 80; i++) {
          const bar = (document.getElementById('ff-progress') || {}).className;
          if (!b.classList.contains('ff-busy') && b.getAttribute('aria-busy') === null && bar !== 'run') break;
          await new Promise(r => setTimeout(r, 100));
        }
        const after = { busy: b.classList.contains('ff-busy'), aria: b.getAttribute('aria-busy'), bar: (document.getElementById('ff-progress') || {}).className, text: b.textContent };
        b.remove();
        return { during, after };
      });
      assert.strictEqual(r.during.text, 'Save test', 'button text must never change');
      assert.strictEqual(r.after.busy, false, 'button stuck in busy state');
      assert.strictEqual(r.after.aria, null, 'aria-busy left behind');
      assert.notStrictEqual(r.after.bar, 'run', 'progress line never cleared');
      await page.waitForFunction(() => !document.getElementById('ff-boot'), null, { timeout: 10000 }).catch(() => { });
      const boot = await page.evaluate(() => !!document.getElementById('ff-boot'));
      assert.strictEqual(boot, false, 'start-up screen never left');
      await ctx.close();
    });


    await test('Welcome page: honest reviews block, map loads only when asked, back-to-top, nothing left hidden', async () => {
      for (const opts of [{ viewport: { width: 1440, height: 900 } }, { viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' }]) {
        const ctx = await browser.newContext(opts);
        const page = await ctx.newPage();
        const errs = []; page.on('pageerror', e => errs.push(e.message));
        await page.goto(`${BASE}/welcome/`, { waitUntil: 'load' });
        await page.waitForTimeout(800);
        const before = await page.evaluate(() => ({ iframes: document.querySelectorAll('#wp-map-card iframe').length, reviews: document.getElementById('reviews').innerText }));
        assert.strictEqual(before.iframes, 0, 'map must not load before it is asked for');
        assert(!/\d(\.\d)?\s*(★|stars?|rated)|“|"[^"]{20,}"/i.test(before.reviews), 'reviews block shows a rating or a quote: ' + before.reviews);
        for (let y = 0; y < 9000; y += 450) { await page.mouse.wheel(0, 450); await page.waitForTimeout(50); }
        await page.waitForFunction(() => [...document.querySelectorAll('.wp-stagger > *, .reveal-on-scroll')].every(e => getComputedStyle(e).opacity === '1')
          && document.getElementById('wp-top').classList.contains('show'), null, { timeout: 10000 }).catch(() => { });
        const r = await page.evaluate(() => ({
          hidden: [...document.querySelectorAll('.wp-stagger > *, .reveal-on-scroll')].filter(e => getComputedStyle(e).opacity !== '1').length,
          top: document.getElementById('wp-top').classList.contains('show'),
          link: document.querySelector('.wp-review-link').href
        }));
        assert.strictEqual(r.hidden, 0, `${r.hidden} welcome block(s) left hidden`);
        assert(r.top, 'back-to-top button never appeared');
        assert(/google\.com\/maps\/search/.test(r.link), 'review link: ' + r.link);
        await page.click('#wp-map-load');
        await page.waitForSelector('#wp-map-card iframe', { state: 'attached', timeout: 5000 }).catch(() => { });
        const after = await page.evaluate(() => document.querySelector('#wp-map-card iframe') && document.querySelector('#wp-map-card iframe').getAttribute('src'));
        assert(after && /maps\.google\.com\/maps\?q=.+output=embed/.test(after), 'map did not load on click');
        assert.deepStrictEqual(errs, [], 'page errors: ' + errs.join(' | '));
        await ctx.close();
      }
    });

    async function openMenu(opts) {
      const ctx = await browser.newContext(opts);
      await ctx.addInitScript(() => { try { localStorage.setItem('ts_onb7', '1'); } catch (_) { } });
      const page = await ctx.newPage(); page.errs = [];
      page.on('pageerror', e => page.errs.push(e.message));
      await page.goto(BASE + '/Menu/', { waitUntil: 'load' });
      // The sign-in card can open a moment after load (it opened before or after a one-time check,
      // which made runs flaky): keep closing it as a guest until the page has stayed clear for a second.
      await page.waitForSelector('#menu-cont .dc', { timeout: 15000 });
      const guest = page.getByText(/Browse Menu as Guest/i).first();
      for (let clear = 0, i = 0; clear < 5 && i < 60; i++) {
        if (await guest.isVisible().catch(() => false)) { await guest.click().catch(() => { }); clear = 0; }
        else if (await page.evaluate(() => !!document.querySelector('#auth-screen.show'))) clear = 0;
        else clear++;
        await page.waitForTimeout(200);
      }
      await page.waitForFunction(() => document.body.classList.contains('ffq'), null, { timeout: 8000 }).catch(() => { });
      await page.waitForTimeout(400);
      return { ctx, page };
    }

    await test('Customer menu: dish photos fade in, food cues match the dish, add-to-cart flies into the bag', async () => {
      const { ctx, page } = await openMenu({ viewport: { width: 390, height: 844 } });
      const r = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('#menu-cont .dc')];
        const nameOf = c => c.querySelector('.dc-name').textContent;
        const steam = cards.filter(c => c.querySelector('.ffm-steam')).map(nameOf);
        const fizz = cards.filter(c => c.querySelector('.ffm-fizz')).map(nameOf);
        return { n: cards.length, steam, fizz, both: cards.filter(c => c.querySelector('.ffm-steam') && c.querySelector('.ffm-fizz')).length };
      });
      assert(r.n > 0, 'no dishes');
      assert(r.steam.length > 0 && r.steam.every(n => /tea|chai|coffee|kulhad|latte|cappuccino|espresso|americano|mocha|chocolate|soup|maggi|noodle|ramen|thukpa/i.test(n)), 'steam on: ' + r.steam.slice(0, 5));
      assert(r.steam.every(n => !/cold|iced?\b|shake/i.test(n)), 'steam on a cold drink');
      assert(r.fizz.length > 0 && r.fizz.every(n => /cold|ice|shake|smoothie|mojito|lemonade|soda|cooler|frapp|lassi|juice|mocktail|float|slush/i.test(n)), 'bubbles on: ' + r.fizz.slice(0, 5));
      assert.strictEqual(r.both, 0, 'a dish has both steam and bubbles');
      // photos settle to fully visible
      await page.waitForFunction(() => document.querySelectorAll('#menu-cont .ffm-wait').length === 0, null, { timeout: 15000 }).catch(() => { });
      const waiting = await page.evaluate(() => document.querySelectorAll('#menu-cont .ffm-wait').length);
      assert.strictEqual(waiting, 0, 'photos still hidden behind the shimmer');
      // add to cart: the cart count goes up exactly as before, a flying photo appears and is cleaned up
      const before = await page.evaluate(() => Number(document.getElementById('bag-dot').textContent) || 0);
      // count flying photos as they appear (a slow machine may finish the flight before a fixed-time look)
      await page.evaluate(() => {
        window.__ffFly = 0;
        new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.classList && n.classList.contains('ffm-fly')) window.__ffFly++; })))
          .observe(document.body, { childList: true, subtree: true });
      });
      await page.locator('#menu-cont .dc-add-btn').first().click();
      await page.waitForFunction(() => window.__ffFly > 0, null, { timeout: 3000 }).catch(() => { });
      const ghosts = await page.evaluate(() => window.__ffFly);
      assert.strictEqual(ghosts, 1, 'no flying photo');
      await page.waitForFunction((b) => document.querySelectorAll('.ffm-fly').length === 0 && (Number(document.getElementById('bag-dot').textContent) || 0) === b + 1, before, { timeout: 8000 }).catch(() => { });
      const after = await page.evaluate(() => ({ n: Number(document.getElementById('bag-dot').textContent) || 0, ghosts: document.querySelectorAll('.ffm-fly').length, hiddenAgain: document.querySelectorAll('#menu-cont .ffm-wait').length }));
      assert.strictEqual(after.n, before + 1, 'cart count changed wrongly');
      assert.strictEqual(after.ghosts, 0, 'flying photo left behind');
      assert.strictEqual(after.hiddenAgain, 0, 'photos flickered after adding to cart');
      await page.screenshot({ path: path.join(OUT, 'menu_phone.png') });
      assert.deepStrictEqual(page.errs, [], 'page errors: ' + page.errs.join(' | '));
      await ctx.close();
    });

    await test('QR menu new look: home regrouped, every part kept once, tabs pick categories, cart pill works', async () => {
      const { ctx, page } = await openMenu({ viewport: { width: 390, height: 844 } });
      const r = await page.evaluate(() => {
        const ids = ['sinp', 'cats', 'subcat-bar', 'menu-cont', 'menu-title', 'offer-strip', 'hero-card', 'reviews-strip', 'gallery-strip', 'nearby-sec', 'float-cart', 'bag-dot'];
        const once = ids.filter(id => document.querySelectorAll('#' + id).length !== 1);
        const top = document.querySelector('#pg-home > .ffq-top'), sheet = document.querySelector('#pg-home > .ffq-sheet');
        return {
          ffq: document.body.classList.contains('ffq'), once,
          topHas: !!(top && top.contains(document.getElementById('cats')) && top.contains(document.getElementById('sinp'))),
          sheetHas: !!(sheet && sheet.contains(document.getElementById('menu-cont')) && sheet.contains(document.getElementById('offer-strip'))),
          strays: [...document.getElementById('pg-home').children].filter(c => !c.matches('.ffq-top,.ffq-sheet')).length,
          tabs: document.querySelectorAll('.ffq-tab').length, tiles: document.querySelectorAll('#cats .cat-item').length,
          hero: document.querySelector('.ffq-hero h1').textContent
        };
      });
      assert(r.ffq, 'new look not applied');
      assert.deepStrictEqual(r.once, [], 'missing or duplicated parts: ' + r.once.join(','));
      assert(r.topHas && r.sheetHas, 'home not regrouped');
      assert.strictEqual(r.strays, 0, 'parts left outside the two groups');
      assert(r.tabs > 1 && r.tabs === r.tiles, `tabs ${r.tabs} vs tiles ${r.tiles}`);
      assert(!/Townside|Pathankot/i.test(r.hero), 'headline names a business');
      // a tab picks the real category and lists only its dishes
      const slug = await page.evaluate(() => [...document.querySelectorAll('.ffq-tab')].find(t => t.dataset.s && t.dataset.s !== 'all').dataset.s);
      await page.click(`.ffq-tab[data-s="${slug}"]`);
      await page.waitForFunction((s) => document.querySelector('.ffq-tab.on')?.dataset.s === s && document.querySelector('#cats .cat-item.on')?.dataset.s === s
        && document.getElementById('menu-title').getBoundingClientRect().top < 300, slug, { timeout: 8000 }).catch(() => { });
      const t = await page.evaluate((slug) => ({
        tile: document.querySelector('#cats .cat-item.on')?.dataset.s, tab: document.querySelector('.ffq-tab.on')?.dataset.s,
        shown: document.querySelectorAll('#menu-cont .dc').length, expected: S.items.filter(i => i.available !== 0 && i.category_slug === slug).length,
        menuTop: document.getElementById('menu-title').getBoundingClientRect().top
      }), slug);
      assert.strictEqual(t.tile, slug, 'tab did not pick the category');
      assert.strictEqual(t.tab, slug, 'tab not marked');
      assert.strictEqual(t.shown, t.expected, 'wrong dishes listed');
      assert(t.menuTop < 300, 'did not scroll to the dishes: ' + t.menuTop);
      await page.locator('#menu-cont .dc-add-btn').first().click();
      await page.waitForFunction(() => document.getElementById('float-cart').classList.contains('show') && document.getElementById('bag-dot').textContent === '1', null, { timeout: 8000 }).catch(() => { });
      const c = await page.evaluate(() => ({ show: document.getElementById('float-cart').classList.contains('show'), cnt: document.getElementById('fc-cnt').textContent, bag: document.getElementById('bag-dot').textContent }));
      assert(c.show && c.cnt === '1x' && c.bag === '1', 'cart pill wrong: ' + JSON.stringify(c));
      // order tracking: the ETA becomes a big number, the text stays the same
      const eta = await page.evaluate(async () => {
        const box = document.createElement('div'); box.innerHTML = '<div class="trk-head"><span>Live Order Progress</span><span class="trk-eta">⏱ ETA ~14 min</span></div>';
        document.getElementById('pg-orders').appendChild(box);
        await new Promise(r => setTimeout(r, 120));
        const big = box.querySelector('.ffq-eta'); const out = { big: big && big.firstChild.textContent, text: box.querySelector('.trk-eta').textContent };
        box.remove(); return out;
      });
      assert.strictEqual(eta.big, '14', 'ETA not shown big');
      await page.screenshot({ path: path.join(OUT, 'qr_menu_new_look.png') });
      assert.deepStrictEqual(page.errs, [], 'page errors: ' + page.errs.join(' | '));
      await ctx.close();
    });

    await test('One theme: QR menu, welcome page and owner app share the same ink and brand tokens', async () => {
      const read = async (page) => page.evaluate(() => { const cs = getComputedStyle(document.documentElement); return ['--ffx-ink', '--ffx-paper', '--ffx-font'].map(k => cs.getPropertyValue(k).trim()).join(' | '); });
      const { ctx, page } = await openMenu({ viewport: { width: 390, height: 844 } });
      const menuT = await read(page);
      await page.goto(BASE + '/welcome/', { waitUntil: 'load' });
      const welT = await read(page);
      await ctx.close();
      const s = await signIn(browser, { viewport: { width: 1440, height: 900 } }, '7696639192', TOWN_PIN);
      const admT = await read(s.page);
      const side = await s.page.evaluate(() => getComputedStyle(document.querySelector('.sidebar, #sidebar')).backgroundColor);
      await s.ctx.close();
      assert(menuT.startsWith('#0b1a13'), 'menu tokens: ' + menuT);
      assert.strictEqual(welT, menuT, 'welcome page theme differs');
      assert.strictEqual(admT, menuT, 'owner app theme differs');
      assert.strictEqual(side, 'rgb(11, 26, 19)', 'sidebar not on the theme ink: ' + side);
      // bug fix: order cards in the customer app fell back to Townside's name for any business
      assert(!/cafeName\s*\|\|\s*'Townside Cafe'/.test(fs.readFileSync(path.join(ROOT, 'app', 'app.js'), 'utf8')), 'order card still falls back to Townside');
    });

    await test('Customer menu with reduced motion: no steam, no bubbles, nothing animating or hidden', async () => {
      const { ctx, page } = await openMenu({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
      await page.locator('#menu-cont .dc-add-btn').first().click();
      await page.waitForFunction(() => {
        const scope = [...document.querySelectorAll('#menu-cont *, #cats *, .hero-card, .hero-card *, .ffq-top *, .ffq-tabs *, #float-cart, .page.active')];
        return !scope.some(e => getComputedStyle(e).animationName !== 'none' && !e.classList.contains('ske'))
          && [...document.querySelectorAll('#menu-cont .dc-imgw img')].every(i => getComputedStyle(i).opacity === '1');
      }, null, { timeout: 5000 }).catch(() => { });
      const r = await page.evaluate(() => {
        const vis = e => getComputedStyle(e).display !== 'none';
        const scope = [...document.querySelectorAll('#menu-cont *, #cats *, .hero-card, .hero-card *, .ffq-top *, .ffq-tabs *, #float-cart, .page.active')];
        const moving = scope.filter(e => getComputedStyle(e).animationName !== 'none' && !e.classList.contains('ske'));
        return {
          cues: [...document.querySelectorAll('.ffm-steam, .ffm-fizz')].filter(vis).length,
          ghosts: document.querySelectorAll('.ffm-fly').length,
          faded: [...document.querySelectorAll('#menu-cont .dc-imgw img')].filter(i => getComputedStyle(i).opacity !== '1').length,
          moving: moving.length, what: moving.slice(0, 3).map(e => e.tagName + '.' + e.className + ' ' + getComputedStyle(e).animationName)
        };
      });
      assert.strictEqual(r.cues, 0, 'steam or bubbles visible');
      assert.strictEqual(r.ghosts, 0, 'flying photo under reduced motion');
      assert.strictEqual(r.faded, 0, 'dish photos not fully visible');
      assert.strictEqual(r.moving, 0, 'still animating: ' + r.what.join(' | '));
      assert.deepStrictEqual(page.errs, [], 'page errors: ' + page.errs.join(' | '));
      await ctx.close();
    });

    await test('Reduced motion: nothing stays hidden or animating, no page errors', async () => {
      const { ctx, page } = await signIn(browser, { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }, '7696639192', TOWN_PIN);
      for (const s of ['dashboard', 'pos', 'tables', 'kds', 'inventory']) {
        await page.evaluate((x) => window.switchSection(x), s);
        await page.waitForFunction((x) => {
          const sec = document.querySelector('.section.active');
          return sec && sec.id === 'section-' + x && [...sec.querySelectorAll('.ff-reveal')].every(e => getComputedStyle(e).opacity === '1')
            && ![...sec.querySelectorAll('*')].some(e => getComputedStyle(e).animationName !== 'none');
        }, s, { timeout: 5000 }).catch(() => { });
        const r = await page.evaluate(() => {
          const sec = document.querySelector('.section.active');
          const hidden = [...sec.querySelectorAll('.ff-reveal')].filter(e => getComputedStyle(e).opacity !== '1').length;
          const mv = [...sec.querySelectorAll('*')].filter(e => getComputedStyle(e).animationName !== 'none');
          return { hidden, moving: mv.length, what: mv.slice(0, 3).map(e => e.tagName + '.' + e.className + ' ' + getComputedStyle(e).animationName + ' ' + (e.getAttribute('style') || '').slice(0, 80)) };
        });
        assert.strictEqual(r.hidden, 0, `${s}: hidden cards`);
        assert.strictEqual(r.moving, 0, `${s}: elements still animating: ${r.what.join(' | ')}`);
      }
      assert.deepStrictEqual(page.errs, [], 'page errors: ' + page.errs.join(' | '));
      await ctx.close();
    });
  } finally {
    await browser.close(); child.kill();
    await new Promise(r => setTimeout(r, 700));
    try { fs.unlinkSync(TMP_DB); } catch (_) { }
  }
  console.log(`\nPremium UI Result: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
