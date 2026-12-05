/* =====================================================================
   FoodFlow — readable text everywhere (looks only).
   Many screens were written for a dark theme and later shown on light
   cards (or the other way round), so some text ended up light-on-light or
   dark-on-dark and could not be read. This guard looks at text that is on
   screen, works out the real background behind it, and when the contrast
   is too low it shifts the text to a darker (or lighter) shade of the SAME
   colour, so green stays green and red stays red, just readable.
   It never changes backgrounds, layout or data, skips text drawn over
   photos and gradient-filled text, and re-checks only what changed.
   Turn off for a page with: window.FF_CONTRAST_OFF = true
   ===================================================================== */
(function () {
  'use strict';
  if (window.__ffContrast) return;
  window.__ffContrast = true;
  var MIN = 4.5;          // target contrast ratio (WCAG AA for body text)
  var FIX_BELOW = 3;      // only touch text that is clearly hard to read
  var MARK = 'data-ff-c'; // elements we adjusted

  function parse(c) {
    var m = /rgba?\(([^)]+)\)/.exec(c || '');
    if (!m) return null;
    var p = m[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  function blend(t, b) { return { r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 }; }
  function lum(c) {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function toHsl(c) {
    var r = c.r / 255, g = c.g / 255, b = c.b / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) {
      var d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
    }
    return { h: h, s: s, l: l };
  }
  function fromHsl(h, s, l) {
    function k(p, q, t) { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; }
    var r, g, b;
    if (s === 0) { r = g = b = l; } else { var q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; r = k(p, q, h + 1 / 3); g = k(p, q, h); b = k(p, q, h - 1 / 3); }
    return { r: Math.round(r * 255), g: Math.round(g * 255), b: Math.round(b * 255), a: 1 };
  }

  // The solid colour behind an element; null when it sits on a photo (we can't know)
  function backgroundOf(el) {
    var layers = [], e = el;
    while (e && e.nodeType === 1) {
      var cs = getComputedStyle(e), img = cs.backgroundImage;
      if (img && img !== 'none') {
        if (/url\(/.test(img)) return null;
        var cols = (img.match(/rgba?\([^)]+\)/g) || []).map(parse).filter(Boolean);
        if (cols.length) {
          var n = cols.length, avg = cols.reduce(function (a, c) { return { r: a.r + c.r / n, g: a.g + c.g / n, b: a.b + c.b / n, a: a.a + c.a / n }; }, { r: 0, g: 0, b: 0, a: 0 });
          avg.a = Math.min(1, avg.a); layers.push(avg); if (avg.a >= 0.95) break;
        }
      }
      var bg = parse(cs.backgroundColor);
      if (bg && bg.a > 0) { layers.push(bg); if (bg.a >= 0.99) break; }
      e = e.parentElement;
    }
    var out = { r: 255, g: 255, b: 255, a: 1 };
    for (var i = layers.length - 1; i >= 0; i--) out = blend(layers[i], out);
    return out;
  }

  function hasOwnText(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /[A-Za-z0-9ऀ-ॿ₹]/.test(n.textContent)) return true;
    return false;
  }

  function fixOne(el) {
    // checked before: drop our colour and look again (its background may have changed)
    if (el.hasAttribute(MARK)) { el.style.removeProperty('color'); el.removeAttribute(MARK); }
    var cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return;
    if (/text/.test(cs.webkitBackgroundClip || cs.backgroundClip || '')) return; // gradient-filled text
    var fg = parse(cs.color); if (!fg || fg.a < 0.15) return;
    var bg = backgroundOf(el); if (!bg) return;
    var seen = blend(fg, bg);
    if (ratio(seen, bg) >= FIX_BELOW) return;
    var hsl = toHsl(seen), darker = lum(bg) > 0.4, l = hsl.l, best = null;
    for (var i = 0; i < 40; i++) {
      l = darker ? l - 0.025 : l + 0.025;
      if (l < 0 || l > 1) break;
      var c = fromHsl(hsl.h, Math.min(hsl.s, 0.85), l);
      if (ratio(c, bg) >= MIN) { best = c; break; }
    }
    if (!best) best = darker ? { r: 17, g: 24, b: 39 } : { r: 248, g: 250, b: 252 };
    el.style.setProperty('color', 'rgb(' + best.r + ',' + best.g + ',' + best.b + ')', 'important');
    el.setAttribute(MARK, '1');
  }

  function scan(root) {
    if (window.FF_CONTRAST_OFF || !root || root.nodeType !== 1) return;
    var list = root.querySelectorAll ? root.querySelectorAll('*') : [];
    var all = [root].concat(Array.prototype.slice.call(list, 0, 6000));
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (!hasOwnText(el)) continue;
      if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue; // not on screen
      try { fixOne(el); } catch (_) { }
    }
  }

  // A theme switch changes every background: forget earlier fixes and check again
  function reset() {
    Array.prototype.forEach.call(document.querySelectorAll('[' + MARK + ']'), function (el) { el.style.removeProperty('color'); el.removeAttribute(MARK); });
    queue(document.body);
  }

  var pending = new Set(), timer = null;
  function queue(node) {
    if (!node) return;
    pending.add(node.nodeType === 1 ? node : node.parentElement);
    if (timer) return;
    timer = setTimeout(function () {
      timer = null;
      var roots = Array.from(pending); pending.clear();
      if (roots.indexOf(document.body) >= 0) roots = [document.body];
      var run = function () { roots.forEach(scan); };
      if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 300 }); else run();
    }, 120);
  }

  function start() {
    queue(document.body);
    if (!window.MutationObserver) return;
    new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'childList') { for (var j = 0; j < m.addedNodes.length; j++) queue(m.addedNodes[j].nodeType === 1 ? m.addedNodes[j] : m.target); }
        else if (m.type === 'attributes' && m.target !== document.documentElement) {
          var t = m.target;
          if (t.hasAttribute && t.hasAttribute(MARK) && m.attributeName === 'style') continue; // our own change
          queue(t); // e.g. a popup or tab that just became visible
        }
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
    new MutationObserver(reset).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  }
  window.ffContrastScan = function (root) { scan(root || document.body); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
