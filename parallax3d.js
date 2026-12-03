/* =====================================================
   TOWNSIDE CAFE — Serene Cafe Scroll Parallax Engine
   parallax3d.js — Smooth 60fps Ambient Scroll Ambiance
   ===================================================== */

(function () {
  'use strict';

  // 1. Clean up unused floating discs and 3D elements
  try {
    document.querySelectorAll('.h3-leaf, .h3-leaves-layer, .food-obj, .h3-side-text, .h3-food-stage').forEach(el => {
      el.style.display = 'none';
    });
  } catch (e) {
    // Graceful fallback
  }

  const hero = document.getElementById('hero');
  if (!hero) return;

  const bgPhoto = document.getElementById('h3BgPhoto') || document.querySelector('.h3-bg-photo');
  const centerEl = document.getElementById('h3Center') || document.querySelector('.h3-center');

  // 2. Serene Scroll Parallax (Smooth, Jitter-Free, Natural)
  let ticking = false;

  function onScroll() {
    if (!ticking) {
      window.requestAnimationFrame(() => {
        const sy = window.scrollY || window.pageYOffset || 0;
        const heroH = hero.offsetHeight || window.innerHeight;

        if (sy <= heroH * 1.1) {
          const progress = Math.min(sy / heroH, 1);

          if (bgPhoto) {
            bgPhoto.style.transform = `scale(1.04) translateY(${(sy * 0.25).toFixed(1)}px)`;
          }

          if (centerEl) {
            centerEl.style.transform = `translateY(${(-sy * 0.16).toFixed(1)}px)`;
            centerEl.style.opacity = Math.max(0, 1 - progress * 1.5).toFixed(3);
          }
        }
        ticking = false;
      });
      ticking = true;
    }
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
})();
