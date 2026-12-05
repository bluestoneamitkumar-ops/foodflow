/* =====================================================================
   FoodFlow — customer QR menu, "dishes first" (looks only).
   Regroups the home page into a short ink top (search and quick filters) and a
   light menu sheet: sticky category tabs, then the dishes (grouped under
   category headings by the app), then the featured dish, offers and the rest.
   The big category circles stay in the page (the tabs press them) but are
   hidden. Adds a gliding tab underline, scrolls to the dishes when a category
   is picked, and shows the order ETA as a big live number. It only moves
   existing elements (ids, handlers and data stay the same) and never calls the
   server. The business's own name, logo and photos come from the app.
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

    var search = $('.srch-row', home);
    var chips = $('.fchips', home);
    var cats = doc.getElementById('cats');
    var sub = doc.getElementById('subcat-bar');
    var catSh = shBefore(cats) || shOf('cat-cnt');
    [search, chips, catSh, cats].forEach(function (el, k) { if (el) { el.style.setProperty('--ffq-d', String(1 + k)); top.appendChild(el); } });
    if (catSh) catSh.classList.add('ffq-hide');
    if (cats) cats.classList.add('ffq-hide');

    var tabs = doc.createElement('div'); tabs.className = 'ffq-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Menu categories');
    sheet.appendChild(tabs);
    if (sub) sheet.appendChild(sub);   // sub-categories sit right under the tabs, next to the dishes
    var featured = $('.hero-wrap', home);
    var offerSh = shOf('offer-cnt'), offers = doc.getElementById('offer-strip');
    var menuSh = shOf('menu-title'), menu = doc.getElementById('menu-cont');
    var nearby = doc.getElementById('nearby-sec');
    var revSh = shBefore(doc.getElementById('reviews-strip')), rev = doc.getElementById('reviews-strip');
    var galSh = shBefore(doc.getElementById('gallery-strip')), gal = doc.getElementById('gallery-strip');
    var rest = [];
    // whatever is left on the page (collections and anything added later) keeps its order at the end
    Array.prototype.forEach.call(home.children, function (c) { rest.push(c); });
    // dishes first; the featured dish, offers and the rest follow
    [menuSh, menu, featured, offerSh, offers, nearby, revSh, rev, galSh, gal].forEach(function (el) { if (el) sheet.appendChild(el); });
    rest.forEach(function (el) { if (el.parentNode === home && el !== top && el !== sheet) sheet.appendChild(el); });
    home.insertBefore(top, home.firstChild);
    home.appendChild(sheet);
    sheet.style.setProperty('--ffq-d', '3');

    if (!calm) {
      home.classList.add('ffq-intro');
      setTimeout(function () { home.classList.remove('ffq-intro'); }, 2600);
    }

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
