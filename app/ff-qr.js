/* =====================================================================
   FoodFlow — customer QR menu, new look (looks only).
   Regroups the home page into an ink top (headline, search, categories) and a
   light menu sheet (sticky category tabs, featured dish, offers, dishes, more),
   adds a gliding tab underline, scrolls to the dishes when a category is
   picked, and shows the order ETA as a big live number. It only moves existing
   elements (ids, handlers and data stay the same) and never calls the server.
   Headline text is generic; the business's own name, logo and photos come
   from the app as before.
   ===================================================================== */
(function () {
  'use strict';
  var doc = document;
  var calm = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  function $(s, r) { return (r || doc).querySelector(s); }
  function shOf(id) { var el = doc.getElementById(id); return el && el.closest ? el.closest('.sh') : null; }
  function shBefore(el) { var p = el && el.previousElementSibling; return p && p.classList && p.classList.contains('sh') ? p : null; }

  function build() {
    var home = doc.getElementById('pg-home');
    if (!home || home.__ffq) return; home.__ffq = 1;
    doc.body.classList.add('ffq');

    var top = doc.createElement('div'); top.className = 'ffq-top';
    var sheet = doc.createElement('div'); sheet.className = 'ffq-sheet';

    var hero = doc.createElement('div'); hero.className = 'ffq-hero';
    hero.innerHTML =
      '<svg class="ffq-route" viewBox="0 0 70 40" aria-hidden="true"><path d="M6 34 C24 34 24 8 50 10 L64 8" stroke="currentColor" stroke-width="2.5" fill="none" style="color:var(--ffx-b2)"/><circle cx="6" cy="34" r="4.5" fill="#16a34a"/><circle cx="64" cy="8" r="5.5" fill="var(--ffx-b2)"/></svg>' +
      '<h1><span style="--ffq-d:1">Tonight,</span><span style="--ffq-d:2">let’s eat</span><span class="ffq-hl" style="--ffq-d:3">something</span><span class="ffq-hl" style="--ffq-d:4">amazing</span></h1>' +
      '<img class="ffq-dish" alt="" style="--ffq-d:3" hidden>';
    top.appendChild(hero);

    var search = $('.srch-row', home);
    var chips = $('.fchips', home);
    var cats = doc.getElementById('cats');
    var sub = doc.getElementById('subcat-bar');
    var catSh = shBefore(cats) || shOf('cat-cnt');
    [search, chips, catSh, cats, sub].forEach(function (el, k) { if (el) { el.style.setProperty('--ffq-d', String(5 + k)); top.appendChild(el); } });

    var tabs = doc.createElement('div'); tabs.className = 'ffq-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Menu categories');
    sheet.appendChild(tabs);
    var featured = $('.hero-wrap', home);
    var offerSh = shOf('offer-cnt'), offers = doc.getElementById('offer-strip');
    var menuSh = shOf('menu-title'), menu = doc.getElementById('menu-cont');
    var nearby = doc.getElementById('nearby-sec');
    var revSh = shBefore(doc.getElementById('reviews-strip')), rev = doc.getElementById('reviews-strip');
    var galSh = shBefore(doc.getElementById('gallery-strip')), gal = doc.getElementById('gallery-strip');
    var rest = [];
    // whatever is left on the page (collections and anything added later) keeps its order at the end
    Array.prototype.forEach.call(home.children, function (c) { rest.push(c); });
    [featured, offerSh, offers, menuSh, menu, nearby, revSh, rev, galSh, gal].forEach(function (el) { if (el) sheet.appendChild(el); });
    rest.forEach(function (el) { if (el.parentNode === home && el !== top && el !== sheet) sheet.appendChild(el); });
    home.insertBefore(top, home.firstChild);
    home.appendChild(sheet);
    sheet.style.setProperty('--ffq-d', '10');

    if (!calm) {
      home.classList.add('ffq-intro');
      setTimeout(function () { home.classList.remove('ffq-intro'); }, 2600);
    }

    // the floating dish follows the app's own featured dish photo
    var heroImg = doc.getElementById('hero-img'), dish = $('.ffq-dish', hero);
    function syncDish() {
      if (!heroImg || !dish) return;
      // only once the app has picked this business's own featured dish
      var picked = (typeof S !== 'undefined' && S && S.heroItem);
      var src = heroImg.currentSrc || heroImg.src;
      if (picked && src) { if (dish.src !== src) dish.src = src; dish.hidden = false; }
    }
    if (heroImg && window.MutationObserver) new MutationObserver(syncDish).observe(heroImg, { attributes: true, attributeFilter: ['src'] });
    if (heroImg) heroImg.addEventListener('load', syncDish);
    dish.addEventListener('click', function () { if (typeof window.openFeaturedDish === 'function') window.openFeaturedDish(); });
    setTimeout(syncDish, 1200);

    // sticky tabs mirror the category tiles; tapping one taps the real tile
    var ul = doc.createElement('i'); ul.className = 'ffq-ul';
    function moveUl() {
      var on = $('.ffq-tab.on', tabs);
      if (!on) { ul.style.width = '0'; return; }
      ul.style.left = (on.offsetLeft + 10) + 'px'; ul.style.width = Math.max(0, on.offsetWidth - 20) + 'px';
      var want = on.offsetLeft - (tabs.clientWidth - on.offsetWidth) / 2;
      if (tabs.scrollTo) tabs.scrollTo({ left: want, behavior: calm ? 'auto' : 'smooth' });
    }
    function syncTabs() {
      var items = cats ? cats.querySelectorAll('.cat-item') : [];
      var sig = Array.prototype.map.call(items, function (c) { return c.getAttribute('data-s') + (c.classList.contains('on') ? '*' : ''); }).join('|');
      if (sig === tabs.__sig) return; tabs.__sig = sig;
      tabs.innerHTML = Array.prototype.map.call(items, function (c) {
        var s = c.getAttribute('data-s') || '', lbl = ($('.cat-lbl', c) || c).textContent.trim();
        var on = c.classList.contains('on');
        return '<button type="button" role="tab" class="ffq-tab' + (on ? ' on' : '') + '" aria-selected="' + on + '" data-s="' + s.replace(/"/g, '') + '"></button>';
      }).join('');
      Array.prototype.forEach.call(tabs.querySelectorAll('.ffq-tab'), function (b, k) { b.textContent = ($('.cat-lbl', items[k]) || items[k]).textContent.trim(); });
      tabs.appendChild(ul);
      requestAnimationFrame(moveUl);
    }
    if (cats && window.MutationObserver) new MutationObserver(syncTabs).observe(cats, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    syncTabs();

    function toDishes() {
      var target = menuSh || menu;
      if (!target) return;
      var y = target.getBoundingClientRect().top - home.getBoundingClientRect().top + home.scrollTop - tabs.offsetHeight - 4;
      home.scrollTo({ top: Math.max(0, y), behavior: calm ? 'auto' : 'smooth' });
    }
    tabs.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('.ffq-tab'); if (!b || !cats) return;
      var tile = cats.querySelector('.cat-item[data-s="' + b.getAttribute('data-s') + '"]');
      if (tile) tile.click();
      setTimeout(toDishes, 30);
    });
    if (cats) cats.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('.cat-item')) setTimeout(toDishes, 30); });
  }

  // order tracking: "⏱ ETA ~14 min" becomes a big number that pops when it changes
  var lastEta = {};
  function bigEta(root) {
    Array.prototype.forEach.call((root || doc).querySelectorAll('.trk-eta'), function (el, k) {
      var m = /~\s*(\d+)\s*min/.exec(el.textContent || '');
      if (!m || el.querySelector('.ffq-eta')) return;
      el.innerHTML = '';
      var big = doc.createElement('span'); big.className = 'ffq-eta';
      big.appendChild(doc.createTextNode(m[1]));
      var s = doc.createElement('small'); s.textContent = 'min'; big.appendChild(s);
      el.appendChild(big);
      if (lastEta[k] != null && lastEta[k] !== m[1] && !calm) big.classList.add('ffq-tick');
      lastEta[k] = m[1];
    });
  }

  function start() {
    build();
    var orders = doc.getElementById('pg-orders');
    if (orders && window.MutationObserver) {
      var q = false;
      new MutationObserver(function () { if (q) return; q = true; requestAnimationFrame(function () { q = false; bigEta(orders); }); })
        .observe(orders, { childList: true, subtree: true });
      bigEta(orders);
    }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})();
