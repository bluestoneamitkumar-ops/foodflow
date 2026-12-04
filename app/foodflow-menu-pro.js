/* =====================================================================
   FoodFlow — customer menu, premium motion layer (looks only).
   Watches the menu the app already renders and adds: photo fade-in with a
   shimmer, card entrance, live food cues picked from the dish name (steam on
   hot drinks, bubbles on cold drinks, warm glow on oven dishes), and an
   add-to-cart photo that flies into the bag. It never changes the menu, the
   cart or any request. Every business's own photos are used as they are.
   ===================================================================== */
(function () {
  'use strict';
  var doc = document, root = doc.documentElement;
  root.classList.add('ffm-js');
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)');
  function calm() { return !!(still && still.matches); }

  var HOT = /\b(tea|chai|coffee|kulhad|latte|cappuccino|espresso|americano|mocha|hot chocolate|soup|maggi|noodles?|ramen|thukpa)\b/i;
  var COLD = /\b(cold|iced?|shake|smoothie|mojito|lemonade|soda|cooler|frapp\w*|lassi|juice|mocktail|float|slush\w*)\b/i;
  var OVEN = /\b(pizza|garlic bread|bread|burger|sandwich|grill\w*|tikka|tandoor\w*|bake\w*|fries)\b/i;

  /* photos: a photo seen once never fades again (the app redraws the grid on
     every cart change); a new one shimmers, then fades in when it has loaded */
  var seen = Object.create(null);
  function markLoaded(img) {
    if (img.src) seen[img.src] = 1;
    img.classList.add('ffm-ld');
    var w = img.parentNode;
    if (w && w.classList) w.classList.remove('ffm-wait');
  }
  function watchImg(img) {
    if (img.__ffm) return; img.__ffm = 1;
    if (seen[img.src] || (img.complete && img.naturalWidth)) { markLoaded(img); return; }
    if (img.parentNode && img.parentNode.classList) img.parentNode.classList.add('ffm-wait');
    img.addEventListener('load', function () { markLoaded(img); });
    img.addEventListener('error', function () { setTimeout(function () { markLoaded(img); }, 300); });
    setTimeout(function () { markLoaded(img); }, 3500);
  }

  function addCue(card) {
    if (card.__ffm) return; card.__ffm = 1;
    var name = (card.querySelector('.dc-name') || {}).textContent || '';
    var w = card.querySelector('.dc-imgw');
    if (!w) return;
    if (COLD.test(name)) {
      var f = doc.createElement('span'); f.className = 'ffm-fizz'; f.setAttribute('aria-hidden', 'true');
      f.innerHTML = '<i></i><i></i><i></i><i></i>'; w.appendChild(f);
    } else if (HOT.test(name)) {
      var s = doc.createElement('span'); s.className = 'ffm-steam'; s.setAttribute('aria-hidden', 'true');
      s.innerHTML = '<i></i><i></i><i></i>'; w.appendChild(s);
    } else if (OVEN.test(name)) {
      card.classList.add('ffm-oven');
    }
  }

  /* the app re-renders the whole grid after every cart change; only play the
     entrance when the list of dishes itself changed */
  var lastSig = '', lastQty = {};
  function decorate() {
    var cont = doc.getElementById('menu-cont');
    if (!cont) return;
    var cards = cont.querySelectorAll('.dc');
    var names = [], qty = {};
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i], n = (c.querySelector('.dc-name') || {}).textContent || '';
      names.push(n);
      c.style.setProperty('--ffm-i', String(Math.min(i, 12)));
      addCue(c);
      var img = c.querySelector('.dc-imgw img'); if (img) watchImg(img);
      var step = c.querySelector('.dc-step span');
      qty[n] = step ? step.textContent : '';
      if (step && lastQty[n] !== qty[n] && lastSig) {
        var box = c.querySelector('.dc-step'); if (box && !calm()) { box.classList.remove('ffm-pop'); void box.offsetWidth; box.classList.add('ffm-pop'); }
      }
    }
    var sig = names.join('|');
    if (sig !== lastSig && cards.length && !calm()) {
      cont.classList.remove('ffm-enter'); void cont.offsetWidth; cont.classList.add('ffm-enter');
      clearTimeout(decorate.t); decorate.t = setTimeout(function () { cont.classList.remove('ffm-enter'); }, 1400);
    }
    lastSig = sig; lastQty = qty;
  }

  /* add to cart: the dish photo flies into the bag */
  function shown(el) { if (!el) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
  function bagTarget() {
    var ids = ['bag-dot', 'cart-nb'];
    for (var i = 0; i < ids.length; i++) {
      var el = doc.getElementById(ids[i]);
      if (shown(el)) return el;
      if (el && shown(el.parentNode)) return el.parentNode;
    }
    return null;
  }
  function bump(el) { if (!el) return; el.classList.remove('ffm-bump'); void el.offsetWidth; el.classList.add('ffm-bump'); }
  function fly(fromImg) {
    var target = bagTarget();
    if (!target || !fromImg || !fromImg.src || calm() || !fromImg.animate) { bump(target); return; }
    var a = fromImg.getBoundingClientRect(), b = target.getBoundingClientRect();
    var size = Math.min(72, a.width * .5);
    var ghost = doc.createElement('img'); ghost.className = 'ffm-fly'; ghost.alt = ''; ghost.src = fromImg.currentSrc || fromImg.src;
    ghost.style.width = ghost.style.height = size + 'px';
    var x0 = a.left + a.width / 2 - size / 2, y0 = a.top + a.height / 2 - size / 2;
    var x1 = b.left + b.width / 2 - size / 2, y1 = b.top + b.height / 2 - size / 2;
    ghost.style.left = x0 + 'px'; ghost.style.top = y0 + 'px';
    doc.body.appendChild(ghost);
    var dx = x1 - x0, dy = y1 - y0;
    var anim = ghost.animate([
      { transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: 'translate(' + dx * .45 + 'px,' + (dy * .45 - 90) + 'px) scale(.8)', opacity: 1, offset: .5 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.2)', opacity: .4 }
    ], { duration: 720, easing: 'cubic-bezier(.5,0,.3,1)' });
    anim.onfinish = function () { ghost.remove(); bump(target); };
    setTimeout(function () { if (ghost.parentNode) ghost.remove(); }, 1500);
  }
  doc.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var add = t.closest('.dc-add-btn') || (t.closest('.dc-step') && /\+/.test(t.textContent || '') && t.tagName === 'BUTTON' ? t : null);
    if (!add) return;
    var card = add.closest('.dc');
    var img = card && card.querySelector('.dc-imgw img');
    fly(img);
  }, true);

  function start() {
    decorate();
    var cont = doc.getElementById('menu-cont');
    if (cont && window.MutationObserver) {
      var queued = false;
      new MutationObserver(function () {
        if (queued) return; queued = true;
        requestAnimationFrame(function () { queued = false; decorate(); });
      }).observe(cont, { childList: true, subtree: true });
    }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})();
