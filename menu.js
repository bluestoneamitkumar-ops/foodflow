/* =====================================================
   TOWNSIDE CAFE — Multi-Tenant Interactive Menu JavaScript
   ===================================================== */

// ── Multi-Tenant Public Menu Slug Resolver (?cafe=<slug>) ──
window.PUBLIC_CAFE_SLUG = (() => {
  try {
    const params = new URLSearchParams(window.location.search);
    const slug = (params.get('cafe') || '').trim();
    return slug || 'townside';
  } catch (_) {
    return 'townside';
  }
})();

(function installPublicMenuTenantFetchInterceptor() {
  if (typeof window === 'undefined' || !window.fetch || window.__tsPublicFetchInstalled) return;
  window.__tsPublicFetchInstalled = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = function(input, init) {
    try {
      const slug = window.PUBLIC_CAFE_SLUG || 'townside';
      const url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
      const isApi = url.startsWith('/api/') || (url.startsWith('http') && url.includes('/api/'));
      if (isApi && slug && slug !== 'townside') {
        let nextUrl = url;
        if (!url.includes('cafe=')) {
          nextUrl += (url.includes('?') ? '&' : '?') + 'cafe=' + encodeURIComponent(slug);
        }
        const nextInit = init ? { ...init } : {};
        const headers = new Headers(nextInit.headers || (input && typeof input !== 'string' ? input.headers : undefined) || {});
        if (!headers.has('X-Cafe-Id')) headers.set('X-Cafe-Id', slug);
        nextInit.headers = headers;
        return origFetch(typeof input === 'string' ? nextUrl : new Request(nextUrl, input), nextInit);
      }
    } catch (_) {}
    return origFetch(input, init);
  };
})();

window.hideTownsideStaticSectionsIfTenant = function() {
  if ((window.PUBLIC_CAFE_SLUG || 'townside') === 'townside' || window.__staticSectionsHiddenForTenant) return;
  window.__staticSectionsHiddenForTenant = true;
  // Hide Townside hardcoded static sections so custom cafes render ONLY their own categories, dishes & offers
  document.querySelectorAll('#menu > section.menu-section:not(.dynamic-pos-category), #combos').forEach(sec => {
    sec.style.display = 'none';
  });
  document.querySelectorAll('.sticky-nav .nav-pill:not(.dynamic-nav-pill)').forEach(p => {
    const t = p.getAttribute('data-target') || '';
    if (t !== 'offers') p.style.display = 'none';
  });
  document.querySelectorAll('.h3-cat-strip .h3-cat-item:not(.dynamic-cat-item)').forEach(btn => {
    const oc = btn.getAttribute('onclick') || '';
    if (!oc.includes("'offers'")) btn.style.display = 'none';
  });
  const promoBar = document.getElementById('promo-bar');
  if (promoBar) promoBar.style.display = 'none';
};

window.applyPublicCafeBranding = function(info) {
  if (!info || typeof info !== 'object') return;
  const slug = window.PUBLIC_CAFE_SLUG || 'townside';
  if (slug !== 'townside') window.hideTownsideStaticSectionsIfTenant();

  const name = (info.cafe_name || info.name || '').trim();
  const tagline = (info.cafe_tagline || info.tagline || '').trim();
  const foodType = (info.cafe_food_type || info.food_type || '').trim();
  const address = (info.cafe_address || info.address || '').trim();
  const phone = (info.cafe_phone || info.phone || '').replace(/\D/g, '').slice(-10);

  if (name) {
    document.title = `${name} — Digital Menu & Super Combos`;
    const heroTitle = document.querySelector('.h3-hero-main-title');
    if (heroTitle) heroTitle.textContent = name;
    const footerBrand = document.querySelector('footer h3, .footer-brand-name');
    if (footerBrand) footerBrand.textContent = name;
  }
  if (tagline) {
    const tg = document.querySelector('.h3-tagline');
    if (tg) tg.textContent = tagline;
  }
  if (foodType) {
    const pill = document.querySelector('.h3-trust-pill.veg-pill');
    if (pill) pill.innerHTML = `<span class="veg-dot"></span> ${escapeHtml(foodType)}`;
  }
  if (address) {
    const addrEl = document.querySelector('.h3-trust-address span');
    if (addrEl) addrEl.textContent = address;
  }
  if (phone && phone.length >= 10) {
    document.querySelectorAll('a[href^="tel:"]').forEach(a => {
      a.setAttribute('href', `tel:${phone}`);
      const sp = a.querySelector('span');
      if (sp && /^\d{10}$/.test(sp.textContent.trim())) sp.textContent = phone;
      if (a.id === 'promo-call-btn' && sp) sp.textContent = `Call ${phone}`;
    });
    document.querySelectorAll('a[href*="wa.me/"]').forEach(a => {
      const txt = encodeURIComponent(`Hello ${name || 'Cafe'}, I would like to inquire about the menu`);
      a.setAttribute('href', `https://wa.me/91${phone}?text=${txt}`);
    });
  }
  let logoImg = info.cafe_logo || info.logo || info.theme_config?.logo?.image || info.theme_config?.logo;
  if (typeof logoImg !== 'string' || logoImg.startsWith('{{')) logoImg = '';
  // Another business without its own logo gets its initials badge, never the built-in Townside logo.
  if (!logoImg && slug !== 'townside') logoImg = info.cafe_logo_fallback || info.logo_fallback || '';
  if (logoImg) {
    const targets = new Set([document.getElementById('hero-logo-img'), ...document.querySelectorAll('.nav-brand-img')]);
    if (slug !== 'townside') document.querySelectorAll('img[src$="logo.png"]').forEach(img => targets.add(img));
    targets.forEach(el => { if (el) el.src = logoImg; });
  }
  if (slug !== 'townside') {
    const offersTitle = document.getElementById('offers-headline-title');
    const offersBadge = document.getElementById('offers-badge-top');
    const offersSub = document.getElementById('offers-headline-subtitle');
    if (offersTitle && !info.theme_config?.offers_title && name) {
      offersTitle.textContent = `${name} Special Offers & Deals`;
    }
    if (offersBadge && !info.theme_config?.offers_badge) {
      offersBadge.textContent = '★ EXCLUSIVE CAFE DEALS';
    }
    if (offersSub && !info.theme_config?.offers_subtitle) {
      offersSub.textContent = 'Handcrafted Combos & Signature Offers · Freshly Prepared';
    }
  }
};

// Fetch tenant settings immediately if viewing non-primary cafe
if (window.PUBLIC_CAFE_SLUG !== 'townside') {
  document.addEventListener('DOMContentLoaded', () => {
    window.hideTownsideStaticSectionsIfTenant();
    fetch('/api/settings').then(r => r.json()).then(s => {
      if (s && s.cafe_name) window.applyPublicCafeBranding(s);
    }).catch(() => {});
  });
}

// ── Global Safe HTML Escaper
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
window.escapeHtml = escapeHtml;

// ── Scroll-to-section helper (exposed to onclick in HTML)
function navScrollTo(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const navHeight = document.getElementById('sticky-nav')?.offsetHeight || 60;
  const top = el.getBoundingClientRect().top + window.scrollY - navHeight - 16;
  window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  setActiveNavPill(id);
}

function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ── Highlight active nav pill on scroll
function setActiveNavPill(id) {
  document.querySelectorAll('.nav-pill').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.target === id);
  });
  // Smoothly center active pill horizontally inside #nav-scroll without vertical window jumping
  const navScroll = document.getElementById('nav-scroll');
  const active = document.querySelector(`.nav-pill[data-target="${id}"]`);
  if (navScroll && active) {
    const navRect = navScroll.getBoundingClientRect();
    const pillRect = active.getBoundingClientRect();
    const offset = (pillRect.left - navRect.left) - (navRect.width / 2) + (pillRect.width / 2);
    navScroll.scrollBy({ left: offset, behavior: 'smooth' });
  }
}

// ── IntersectionObserver to auto-update active pill + animate cards
const sectionIds = ['offers', 'combos', 'burgers', 'pasta', 'pizza', 'sandwiches', 'garlic', 'wraps', 'maggi', 'sides', 'sweets', 'shakes', 'mojito', 'coffee', 'tea', 'kulhad'];

const sectionObserver = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      setActiveNavPill(entry.target.id);
    }
  });
}, { threshold: 0.15 });

sectionIds.forEach(id => {
  const el = document.getElementById(id);
  if (el) sectionObserver.observe(el);
});

// ── Animate item cards as they scroll into view (Zero invisibility guarantee)
const cardObserver = new IntersectionObserver((entries) => {
  entries.forEach((entry, i) => {
    if (entry.isIntersecting) {
      entry.target.style.opacity = '1';
      entry.target.style.transform = 'none';
      entry.target.classList.add('in-view');
      cardObserver.unobserve(entry.target);
    }
  });
}, { threshold: 0.04, rootMargin: '120px' });

document.querySelectorAll('.item-card, .pizza-card, .kulhad-card, .combo-card, .staff-pick-card, .bev-card').forEach(card => {
  card.style.opacity = '1';
  card.style.transform = 'none';
  card.classList.add('in-view');
  cardObserver.observe(card);
});

// Instant fail-safe: Ensure 100% of cards are visible on mobile and desktop
setTimeout(() => {
  document.querySelectorAll('.item-card, .pizza-card, .kulhad-card, .combo-card, .staff-pick-card, .bev-card').forEach(card => {
    card.style.opacity = '1';
    card.style.transform = 'none';
    card.classList.add('in-view');
  });
}, 300);

// ── Interactive Combos Filter
function filterCombos(category) {
  const pills = document.querySelectorAll('.combo-pill');
  pills.forEach(p => p.classList.remove('active'));

  const evtTarget = window.event ? window.event.currentTarget : null;
  if (evtTarget && evtTarget.classList.contains('combo-pill')) {
    evtTarget.classList.add('active');
  }

  const blocks = document.querySelectorAll('.combo-category-block');
  blocks.forEach(block => {
    if (category === 'all' || block.getAttribute('data-category') === category) {
      block.style.display = 'block';
      // Trigger subtle appearance animation
      block.style.opacity = '0';
      block.style.transform = 'translateY(10px)';
      setTimeout(() => {
        block.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
        block.style.opacity = '1';
        block.style.transform = 'translateY(0)';
      }, 20);
    } else {
      block.style.display = 'none';
    }
  });
}
window.filterCombos = filterCombos;

// ── Scroll-to-top button visibility
const scrollTopBtn = document.getElementById('scroll-top-btn');
window.addEventListener('scroll', () => {
  if (window.scrollY > 500) {
    scrollTopBtn?.classList.add('visible');
  } else {
    scrollTopBtn?.classList.remove('visible');
  }
}, { passive: true });

// ── CSS transition for cards when they enter view
const style = document.createElement('style');
style.textContent = `
  .item-card, .pizza-card, .kulhad-card, .combo-card, .staff-pick-card {
    transition: opacity 0.4s ease, transform 0.4s ease, background 0.25s ease,
                border-color 0.25s ease, box-shadow 0.25s ease !important;
  }
  .in-view {
    opacity: 1 !important;
    transform: translateY(0) !important;
  }
  .item-card.in-view:hover { transform: translateX(4px) !important; }
  .combo-card.in-view:hover { transform: translateX(4px) !important; }
  .staff-pick-card.in-view:hover { transform: translateY(-4px) !important; }
  .pizza-card.in-view:hover { transform: translateX(4px) !important; }
  .kulhad-card.in-view:hover { transform: translateY(-4px) !important; }
  .kulhad-card.bestseller-kulhad.in-view { transform: scale(1.05) !important; }
  .kulhad-card.bestseller-kulhad.in-view:hover { transform: scale(1.05) translateY(-4px) !important; }
`;
document.head.appendChild(style);

// ── Smooth hero CTA scroll
document.getElementById('explore-menu-btn')?.addEventListener('click', (e) => {
  e.preventDefault();
  navScrollTo('offers');
});

console.log('%c☕ Townside Cafe — Digital Menu & Super Combos Loaded!', 'color:#f5c842;font-size:14px;font-weight:bold;');

// ── FULLY DYNAMIC LIVE MENU & CATEGORY SYNC ENGINE ──
let liveMenuData = [];
let liveOffersData = [];
let liveCategoriesData = [];
let liveSectionsVisibilityMap = {};

function applySectionVisibility(visibilityMap) {
  if (!visibilityMap || typeof visibilityMap !== 'object') return;
  liveSectionsVisibilityMap = { ...liveSectionsVisibilityMap, ...visibilityMap };

  const sectionCircleMap = {
    pizza: 'fo-pizza',
    burgers: 'fo-burger',
    shakes: 'fo-shake',
    coffee: 'fo-coffee',
    sandwiches: 'fo-sandwich',
    pasta: 'fo-pasta'
  };

  for (const [secId, isVisible] of Object.entries(visibilityMap)) {
    const isHidden = (isVisible === 0 || isVisible === false);

    // 1. Hide/Show Main Section
    const secEl = document.getElementById(secId);
    if (secEl) {
      if (isHidden) {
        secEl.classList.add('section-hidden-by-admin');
      } else {
        secEl.classList.remove('section-hidden-by-admin');
      }
    }

    // 2. Hide/Show Sticky Nav Pill
    const navPill = document.querySelector(`.nav-pill[data-target="${secId}"], #nav-pill-${secId.replace('dyn-cat-', '')}`);
    if (navPill) {
      if (isHidden) {
        navPill.classList.add('nav-pill-hidden-by-admin');
      } else {
        navPill.classList.remove('nav-pill-hidden-by-admin');
      }
    }

    // 3. Hide/Show Bottom Category Strip Icon
    const catItem = document.querySelector(`.h3-cat-item[onclick*="'${secId}'"], .h3-cat-item[onclick*="\"${secId}\""]`);
    if (catItem) {
      if (isHidden) {
        catItem.classList.add('cat-item-hidden-by-admin');
      } else {
        catItem.classList.remove('cat-item-hidden-by-admin');
      }
    }

    // 4. Hide/Show Hero 3D Food Circle (if applicable)
    const circleId = sectionCircleMap[secId];
    if (circleId) {
      const circleEl = document.getElementById(circleId);
      if (circleEl) {
        if (isHidden) {
          circleEl.classList.add('hero-circle-hidden-by-admin');
        } else {
          circleEl.classList.remove('hero-circle-hidden-by-admin');
        }
      }
    }
  }
}

async function syncLiveMenuFromAPI() {
  try {
    const [menuRes, offersRes, catRes, sectionsRes] = await Promise.all([
      fetch('/api/menu').catch(() => null),
      fetch('/api/public/offers').catch(() => fetch('/api/offers')).catch(() => null),
      fetch('/api/categories').catch(() => null),
      fetch('/api/menu/sections').catch(() => null)
    ]);

    if (sectionsRes && sectionsRes.ok) {
      const secData = await sectionsRes.json();
      if (secData && secData.visibility_map) {
        applySectionVisibility(secData.visibility_map);
      }
    }

    if (catRes && catRes.ok) {
      liveCategoriesData = await catRes.json();
    }

    if (menuRes && menuRes.ok) {
      try {
        liveMenuData = await menuRes.json();
        applyLiveMenuUpdates(liveMenuData, liveCategoriesData);
      } catch (e) {
        console.error('Error applying menu updates:', e);
      }
    }

    if (offersRes && offersRes.ok) {
      try {
        liveOffersData = await offersRes.json();
        applyLiveOffersUpdates(liveOffersData);
      } catch (e) {
        console.error('Error applying offers updates:', e);
      }
    }
  } catch (err) {
    console.debug('Live menu sync offline fallback active:', err);
  }
}

// ══════════════ STITCH GENERATED ITEM IMAGES ══════════════
const STITCH_ITEM_IMG = {
  'paneer tikka pizza': '/stitch_images/paneer_tikka_pizza.png',
  'makhni paneer pizza': '/stitch_images/paneer_tikka_pizza.png',
  'kadai paneer pizza': '/stitch_images/paneer_tikka_pizza.png',
  'paneer lababdar pizza': '/stitch_images/paneer_tikka_pizza.png',
  'classic veg burger': '/stitch_images/classic_veg_burger.png',
  'veggie burger': '/stitch_images/classic_veg_burger.png',
  'oreo thick shake': '/stitch_images/oreo_thick_shake.png',
  'oreo shake': '/stitch_images/oreo_thick_shake.png',
  'peri peri fries': '/stitch_images/peri_peri_fries.png',
  'saffron kulhad chai': '/stitch_images/saffron_kulhad_chai.png',
  'special masala kulhad': '/stitch_images/saffron_kulhad_chai.png',
  'kesar elaichi kulhad': '/stitch_images/saffron_kulhad_chai.png',
  'tandoori pizza': '/stitch_images/tandoori_pizza.png',
  'signature peri peri': '/stitch_images/tandoori_pizza.png',
  'peri peri pizza': '/stitch_images/tandoori_pizza.png'
};
function getStitchItemImage(name) {
  const n = String(name || '').toLowerCase().trim();
  if (!n) return '';
  const key = Object.keys(STITCH_ITEM_IMG).find(k => n.includes(k));
  return key ? STITCH_ITEM_IMG[key] : '';
}
window.getStitchItemImage = getStitchItemImage;

function getCategoryFallbackImage(slugOrSec) {
  const s = String(slugOrSec || '').toLowerCase();
  if (s.includes('burger')) return '/img_burgers.jpg';
  if (s.includes('pizza')) return '/img_pizza.jpg';
  if (s.includes('pasta')) return '/img_pasta.jpg';
  if (s.includes('sandwich')) return '/img_sandwiches.jpg';
  if (s.includes('garlic')) return '/img_garlic.jpg';
  if (s.includes('wrap')) return '/img_wraps.jpg';
  if (s.includes('maggi')) return '/img_maggi.jpg';
  if (s.includes('side')) return '/img_sides.jpg';
  if (s.includes('sweet') || s.includes('dessert') || s.includes('brownie')) return '/img_sweets.jpg';
  if (s.includes('shake')) return '/img_shakes.jpg';
  if (s.includes('mojito')) return '/mojito_virgin.jpg';
  if (s.includes('coffee')) return '/img_coffee.jpg';
  if (s.includes('tea')) return '/img_tea.jpg';
  if (s.includes('kulhad')) return '/img_kulhad.jpg';
  if (s.includes('combo') || s.includes('offer')) return '/combos_bg.jpg';
  return '/combos_bg.jpg';
}
window.getCategoryFallbackImage = getCategoryFallbackImage;

function applyLiveMenuUpdates(items, categories) {
  if (!items || !Array.isArray(items)) return;

  // Clean up any previously injected rogue dynamic dish elements in static sections
  document.querySelectorAll('.dynamic-pos-dish').forEach(el => el.remove());

  const itemMap = new Map();
  const matchedItemIds = new Set();
  items.forEach(it => {
    itemMap.set(it.name.trim().toLowerCase(), it);
  });

  // 1. Sync Multi-Size Pizza Cards in #pizza section
  document.querySelectorAll('.pizza-card').forEach(card => {
    const titleEl = card.querySelector('.pizza-name, .pizza-title, h4');
    if (!titleEl) return;
    const baseName = titleEl.textContent.replace(/[🟢🔴🌱]/g, '').trim().toLowerCase();

    // Ensure pizza card has a cover image header (115px height like combos)
    let pizzaThumb = card.querySelector('.card-cover-img, .pizza-card-thumb, img.item-card-thumb');
    const nestedThumb = titleEl.querySelector('img');
    if (nestedThumb && nestedThumb !== pizzaThumb) {
      nestedThumb.remove();
    }
    if (!pizzaThumb) {
      const coverWrap = document.createElement('div');
      coverWrap.className = 'card-cover-wrap';
      coverWrap.innerHTML = `
        <img src="/img_pizza.jpg" alt="${baseName}" class="card-cover-img pizza-card-thumb" onerror="this.src='/combos_bg.jpg'" />
        <span class="pure-veg-tag">🟢 100% PURE VEG</span>
      `;
      card.insertBefore(coverWrap, card.firstChild);
    } else {
      pizzaThumb.removeAttribute('style');
    }
    const pizzaKeyName = baseName.replace(/\b(best|must try|new|special|hot|chef'?s choice)\b/gi, '').replace(/\s+/g, ' ').trim();
    const pizzaStitch = getStitchItemImage(pizzaKeyName + ' pizza') || getStitchItemImage(pizzaKeyName);
    if (pizzaStitch && pizzaThumb) pizzaThumb.src = pizzaStitch;

    card.querySelectorAll('.size-price').forEach(sp => {
      const label = sp.querySelector('span')?.textContent.toLowerCase() || '';
      const strong = sp.querySelector('strong');
      let sizeTag = '';
      if (label.includes('7') || label.includes('small')) sizeTag = '7';
      else if (label.includes('9') || label.includes('medium')) sizeTag = '9';
      else if (label.includes('12') || label.includes('large')) sizeTag = '12';

      for (const it of items) {
        const itName = it.name.toLowerCase();
        if (itName.includes(baseName) && (sizeTag ? itName.includes(sizeTag) : true)) {
          matchedItemIds.add(it.id);
          if (strong && it.price) strong.textContent = `₹${it.price}`;
          if (it.available === 0) {
            sp.style.opacity = '0.45';
            sp.title = 'Currently Sold Out';
          } else {
            sp.style.opacity = '1';
            sp.title = '';
          }
          break;
        }
      }
    });
  });

  // 2. Sync Existing Static Standard Dish Cards (Price, Availability, Image, Sold Out)
  document.querySelectorAll('.item-card:not(.dynamic-pos-dish), .kulhad-card, .bev-card').forEach(card => {
    const nameEl = card.querySelector('.item-name, .kulhad-name, h3, h4');
    if (!nameEl) return;
    const name = nameEl.textContent.replace(/[🟢🔴🌱]/g, '').trim().toLowerCase();

    let matched = itemMap.get(name);
    if (!matched) {
      for (const [key, val] of itemMap.entries()) {
        const cleanKey = key.replace(/\(.*?\)/g, '').trim();
        if (name === cleanKey || name.includes(cleanKey) || cleanKey.includes(name)) {
          matched = val;
          break;
        }
      }
    }

    const secId = card.closest('section')?.id || '';
    const fallbackImg = getCategoryFallbackImage(matched?.category_slug || secId);
    const dishImgUrl = matched?.image || getStitchItemImage(matched?.name || name) || fallbackImg;

    // Ensure cover image exists on every card (115px height like combos)
    let thumbEl = card.querySelector('.card-cover-img, .item-card-thumb, img.dish-img, img.item-thumb');
    if (!thumbEl) {
      const coverWrap = document.createElement('div');
      coverWrap.className = 'card-cover-wrap';
      coverWrap.innerHTML = `
        <img src="${dishImgUrl}" alt="${matched?.name || name}" class="card-cover-img item-card-thumb" onerror="this.src='/combos_bg.jpg'" />
        <span class="pure-veg-tag">🟢 100% PURE VEG</span>
      `;
      card.insertBefore(coverWrap, card.firstChild);
      thumbEl = coverWrap.querySelector('img');
    } else if (dishImgUrl && (!thumbEl.src || thumbEl.src.includes('default') || thumbEl.src.includes('placeholder'))) {
      thumbEl.src = dishImgUrl;
    }
    if (thumbEl) {
      thumbEl.removeAttribute('style');
      const stitchImg = !(matched?.image && matched.image.startsWith('/uploads/')) && getStitchItemImage(matched?.name || name);
      if (stitchImg) thumbEl.src = stitchImg;
    }

    if (matched) {
      matchedItemIds.add(matched.id);

      const priceEl = card.querySelector('.item-price, .kulhad-price strong, .price');
      if (priceEl && matched.price) {
        priceEl.textContent = `₹${matched.price}`;
      }

      if (matched.image && thumbEl && (matched.image.startsWith('/uploads/') || !thumbEl.getAttribute('src'))) {
        thumbEl.src = matched.image;
      }

      let soldBadge = card.querySelector('.sold-out-badge');
      if (matched.available === 0) {
        card.style.opacity = '0.45';
        card.style.filter = 'grayscale(0.6)';
        if (!soldBadge) {
          soldBadge = document.createElement('span');
          soldBadge.className = 'sold-out-badge';
          soldBadge.style.cssText = 'background:#ef4444; color:#fff; font-size:0.65rem; font-weight:800; padding:2px 7px; border-radius:10px; margin-left:6px; vertical-align:middle; text-transform:uppercase; letter-spacing:0.5px; box-shadow:0 0 6px rgba(239,68,68,0.5)';
          soldBadge.textContent = 'Sold Out';
          nameEl.appendChild(soldBadge);
        }
      } else {
        card.style.opacity = '1';
        card.style.filter = 'none';
        if (soldBadge) soldBadge.remove();
      }
    }
  });

  // 3. Handle Custom Dynamic Categories created via POS Admin
  const staticCategorySlugs = new Set([
    'combos', 'burgers', 'pasta', 'pizza', 'sandwiches', 'sandwich', 'garlic', 'wraps',
    'maggi', 'sides', 'sweets', 'shakes', 'coldcoffee', 'hotcoffee', 'mojito',
    'tea', 'kulhad', 'pancakes', 'drinks'
  ]);

  const isTenantCafe = (window.PUBLIC_CAFE_SLUG || 'townside') !== 'townside';
  if (isTenantCafe) window.hideTownsideStaticSectionsIfTenant();

  const cats = Array.isArray(categories) ? categories : [];
  cats.forEach(cat => {
    const slug = (cat.slug || cat.name.toLowerCase().replace(/[^a-z0-9]+/g, '')).trim();
    // For primary 'townside' menu, only create dynamic sections for custom categories (id > 17)
    // For other tenant cafes (?cafe=<slug>), render ALL categories dynamically
    if (!isTenantCafe && (staticCategorySlugs.has(slug) || cat.id <= 17)) return;

    // Strict visibility check: Only display if show_on_menu is not 0
    if (cat.show_on_menu === 0 || cat.show_on_menu === false) {
      const existing = document.getElementById(`dyn-cat-${cat.id}`);
      if (existing) existing.remove();
      const existingPill = document.getElementById(`nav-pill-${cat.id}`);
      if (existingPill) existingPill.remove();
      return;
    }

    const catDishes = items.filter(it => it.category_id === cat.id);
    if (catDishes.length === 0) return;

    let sectionEl = document.getElementById(`dyn-cat-${cat.id}`);
    if (!sectionEl) {
      sectionEl = document.createElement('section');
      sectionEl.className = 'menu-section dynamic-pos-category';
      sectionEl.id = `dyn-cat-${cat.id}`;
      sectionEl.style.cssText = 'padding:36px 20px; border-bottom:1px solid rgba(245,200,66,0.2); max-width:1200px; margin:0 auto';
      const catEmoji = cat.icon || '🍽️';
      const catImageHtml = `<div style="margin-bottom:10px">
             <span class="cat-premium-icon lg"><img class="cat-3d-img" src="icons3d/${slug}.png" alt="${cat.name}" onerror="this.parentNode.textContent='${catEmoji}'"></span>
           </div>`;

      sectionEl.innerHTML = `
        <div class="section-title-wrap" style="text-align:center; margin-bottom:24px">
          ${catImageHtml}
          <h2 style="font-family:'Playfair Display',serif; color:#f5c842; margin:6px 0; font-size:1.8rem">${cat.name}</h2>
          <p style="color:#c2dac5; font-size:0.85rem; margin:0">Special handcrafted cafe recipes</p>
        </div>
        <div class="menu-grid" id="grid-dyn-cat-${cat.id}" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(260px, 1fr)); gap:18px"></div>
      `;

      const menuWrap = document.getElementById('menu');
      if (isTenantCafe && menuWrap) {
        menuWrap.appendChild(sectionEl);
      } else {
        const footer = document.querySelector('footer') || document.body.lastElementChild;
        if (footer) {
          footer.parentNode.insertBefore(sectionEl, footer);
        } else {
          document.body.appendChild(sectionEl);
        }
      }

      // Add Nav Pill to Sticky Nav
      const navScroll = document.querySelector('.sticky-nav .nav-scroll');
      if (navScroll && !document.getElementById(`nav-pill-${cat.id}`)) {
        const pill = document.createElement('button');
        pill.className = 'nav-pill dynamic-nav-pill';
        pill.id = `nav-pill-${cat.id}`;
        const pillImg = `<span class="nav-pill-premium-icon"><img class="nav-3d-img" src="icons3d/${slug}.png" alt="" onerror="this.parentNode.textContent='${cat.icon || '🍽️'}'"></span> `;
        pill.innerHTML = `${pillImg}${cat.name}`;
        pill.onclick = () => navScrollTo(`dyn-cat-${cat.id}`);
        navScroll.appendChild(pill);
      }

      // Also add to header category strip if present
      const catStrip = document.querySelector('.h3-cat-strip');
      if (catStrip && !document.getElementById(`strip-cat-${cat.id}`)) {
        const stripBtn = document.createElement('button');
        stripBtn.className = 'h3-cat-item dynamic-cat-item';
        stripBtn.id = `strip-cat-${cat.id}`;
        stripBtn.onclick = () => navScrollTo(`dyn-cat-${cat.id}`);
        const stripEmoji = cat.icon || '🍽️';
        stripBtn.innerHTML = `
          <span class="cat-premium-icon"><img class="cat-3d-img" src="icons3d/${slug}.png" alt="${cat.name}" onerror="this.parentNode.textContent='${stripEmoji}'"></span>
          <span>${cat.name}</span>
        `;
        catStrip.appendChild(stripBtn);
      }
    }

    const grid = sectionEl.querySelector(`#grid-dyn-cat-${cat.id}`);
    if (!grid) return;

    grid.innerHTML = catDishes.map(dish => {
      const isSoldOut = dish.available === 0;
      return `
        <div class="item-card dynamic-pos-dish" style="background:rgba(13,38,22,0.85); border:1px solid rgba(245,200,66,0.25); border-radius:14px; padding:16px; display:flex; flex-direction:column; justify-content:space-between; box-shadow:0 8px 25px rgba(0,0,0,0.45); opacity:${isSoldOut ? '0.5' : '1'}">
          ${dish.image ? `<div style="height:140px; border-radius:8px; overflow:hidden; margin-bottom:12px"><img src="${dish.image}" alt="${dish.name}" style="width:100%; height:100%; object-fit:cover" /></div>` : ''}
          <div>
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px">
              <h4 style="margin:0; font-size:1.05rem; color:#fff; font-weight:700">
                ${dish.veg ? '<span style="color:#22c55e">🟢</span> ' : ''}${dish.name}
                ${isSoldOut ? '<span style="background:#ef4444; color:#fff; font-size:0.65rem; font-weight:800; padding:2px 6px; border-radius:6px; margin-left:6px">Sold Out</span>' : ''}
              </h4>
              <span style="color:#f5c842; font-weight:800; font-size:1.15rem; white-space:nowrap">₹${dish.price}</span>
            </div>
            ${dish.description ? `<p style="font-size:0.8rem; color:#c2dac5; margin:8px 0 0 0; line-height:1.4">${dish.description}</p>` : ''}
          </div>
        </div>
      `;
    }).join('');
  });
  try { applyPremiumCatIcons(); } catch (e) {}
}


async function syncLiveOffers() {
  try {
    const res = await fetch('/api/public/offers').catch(() => fetch('/api/offers')).catch(() => null);
    if (res && res.ok) {
      const data = await res.json();
      applyLiveOffersUpdates(data);
    }
  } catch (e) {
    console.error('syncLiveOffers error:', e);
  }
}
window.syncLiveOffers = syncLiveOffers;

function applyLiveOffersUpdates(offers) {
  if (!offers || !Array.isArray(offers)) return;

  // Strict filter: ONLY active items (is_active === 1)
  const activeItems = offers.filter(o => Number(o.is_active) === 1 || o.is_active === true);

  // 1. Featured Festival Offers for the top #offers section:
  // Strictly Festival specials, Diwali deals, BOGO 1+1, scratch cards, lucky draws & promotional gifts
  let activeOffers = activeItems.filter(o =>
    o.category === 'diwali' ||
    o.category === 'festival' ||
    o.category === 'bogo' ||
    (o.offer_type && o.offer_type !== 'combo') ||
    (o.festival_tag && (o.festival_tag.toLowerCase().includes('diwali') || o.festival_tag.includes('1+1'))) ||
    (o.banner_badge && (o.banner_badge.includes('1+1') || o.banner_badge.includes('BOGO') || o.banner_badge.includes('DIWALI')))
  );

  // If activeOffers is empty, fallback to first 6 items
  if (activeOffers.length === 0) {
    activeOffers = activeItems.slice(0, 6);
  }

  // Create a Set of offer IDs to guarantee ZERO DUPLICATION between #offers and #combos
  const offerIds = new Set(activeOffers.map(o => o.id));

  // 2. Combos showcase: All cafe permanent multi-dish combos (Excluding festival deals shown in #offers)
  let activeCombos = activeItems.filter(o => !offerIds.has(o.id));

  // Fallback if all items were caught in festival filter
  if (activeCombos.length === 0) {
    activeCombos = activeItems.filter(o => o.offer_type === 'combo');
  }

  const offersSection = document.getElementById('offers');
  const offersGrid = document.getElementById('public-offers-grid');
  const combosSection = document.getElementById('combos');
  const combosGrid = document.getElementById('public-combos-grid');

  function renderFoodCard(item, isCombo) {
    const name = escapeHtml((item.name || item.title || 'Special Deal').replace(/artisan\s*pizzas?/gi, 'Fresh Pizzas').replace(/artisan/gi, 'Special'));
    const offerPrice = Number(item.offer_price) || 0;

    // Calculate normal selling price from items if not provided or less than offerPrice
    let normalPrice = Number(item.normal_price || item.original_total_mrp) || 0;
    if ((!normalPrice || normalPrice <= offerPrice) && item.items && Array.isArray(item.items)) {
      normalPrice = item.items.reduce((s, it) => s + (Number(it.standard_price || it.price || 0) * (Number(it.qty) || 1)), 0);
    }
    if ((!normalPrice || normalPrice <= offerPrice) && item.items_json) {
      try {
        const arr = typeof item.items_json === 'string' ? JSON.parse(item.items_json) : item.items_json;
        if (Array.isArray(arr) && arr.length > 0) {
          normalPrice = arr.reduce((s, it) => s + (Number(it.standard_price || it.price || 0) * (Number(it.qty) || 1)), 0);
        }
      } catch (_) { }
    }
    if (!normalPrice || normalPrice <= offerPrice) {
      normalPrice = Math.round(offerPrice * 1.35);
    }

    const savings = Math.max(0, normalPrice - offerPrice);
    const savingsPct = normalPrice > 0 ? Math.round((savings / normalPrice) * 100) : (Number(item.customer_savings_pct) || 0);
    const badge = escapeHtml(item.banner_badge || (item.festival_tag ? `★ ${item.festival_tag}` : (isCombo ? '★ VALUE COMBO' : '★ SPECIAL OFFER')));

    let desc = (item.description || '').replace(/artisan\s*pizzas?/gi, 'Fresh Pizzas').replace(/artisan/gi, 'Special');
    if (!desc && item.items_json) {
      try {
        const arr = typeof item.items_json === 'string' ? JSON.parse(item.items_json) : item.items_json;
        if (Array.isArray(arr) && arr.length > 0) {
          desc = arr.map(i => `${i.qty > 1 ? i.qty + 'x ' : ''}${(i.name || '').replace(/artisan\s*pizzas?/gi, 'Fresh Pizzas').replace(/artisan/gi, 'Special')}`).join(' + ');
        }
      } catch (_) { }
    }
    if (!desc) desc = isCombo ? 'Curated combo meal with beverages & crispy snacks' : 'Exclusive festival limited-time deal';

    let img = item.image;
    if (!img) {
      img = getStitchItemImage(item.name || item.title || '');
    }
    if (!img) {
      const lower = (name + ' ' + (item.category || '')).toLowerCase();
      if (lower.includes('pizza')) img = 'img_pizza.jpg';
      else if (lower.includes('burger')) img = 'img_burgers.jpg';
      else if (lower.includes('shake')) img = 'img_shakes.jpg';
      else if (lower.includes('sandwich')) img = 'img_sandwiches.jpg';
      else if (lower.includes('pasta')) img = 'img_pasta.jpg';
      else if (lower.includes('chai') || lower.includes('tea')) img = 'img_tea.jpg';
      else img = 'combos_bg.jpg';
    }

    return `
      <div class="card menu-card product-card" style="border-radius:14px; overflow:hidden; display:flex; flex-direction:column; justify-content:space-between">
        <div class="card-cover-wrap" style="position:relative; width:100%; overflow:hidden; background:#07170e">
          <img src="${img}" alt="${name}" class="card-cover-img" onerror="this.src='combos_bg.jpg'" style="width:100%; height:100%; object-fit:cover" />
          <div class="combo-badges-top">
            <span class="badge combo-type-badge">${badge}</span>
          </div>
          ${savingsPct > 0 ? `
            <div class="combo-badge-right">
              <span class="badge combo-discount-badge">${savingsPct}% OFF</span>
            </div>
          ` : ''}
          <div class="pure-veg-tag">
            🟢 100% PURE VEG
          </div>
        </div>

        <div class="product-card-body">
          <div>
            <h3 class="product-title">${name}</h3>
            <p class="product-desc">${escapeHtml(desc)}</p>
          </div>

          <div class="product-card-footer">
            <div class="product-pricing">
              <span class="product-price-val">₹${offerPrice}</span>
              ${normalPrice > offerPrice ? `<span class="product-orig-price">₹${normalPrice}</span>` : ''}
            </div>
            <a href="tel:7696639192" class="btn-primary product-order-btn">
              <span>Order Now</span> ➔
            </a>
          </div>
        </div>
      </div>
    `;
  }

  // 1. Render Offers Grid (First)
  if (offersGrid) {
    if (activeOffers.length > 0) {
      if (offersSection) offersSection.style.display = 'block';
      offersGrid.innerHTML = activeOffers.map(o => renderFoodCard(o, false)).join('');
    } else {
      if (offersSection) offersSection.style.display = 'none';
      offersGrid.innerHTML = '';
    }
  }

  // 2. Render Combos Grid (Second)
  if (combosGrid) {
    if (activeCombos.length > 0) {
      if (combosSection) combosSection.style.display = 'block';
      combosGrid.innerHTML = activeCombos.map(c => renderFoodCard(c, true)).join('');
    } else {
      if (combosSection) combosSection.style.display = 'none';
      combosGrid.innerHTML = '';
    }
  }
}

// ── LUXURY ATMOSPHERE PARTICLE ENGINE (60FPS CANVAS 2D) ──
// Zero cheap emojis — 100% Vector Canvas Physics & Luxury Lighting
class AtmosphereParticleEngine {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    if (!this.canvas) return;
    this.ctx = this.canvas.getContext('2d');
    this.mode = 'golden_lanterns';
    this.particles = [];
    this.animId = null;
    this.running = false;
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.time = 0;
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    if (!this.canvas) return;
    this.width = this.canvas.width = window.innerWidth;
    this.height = this.canvas.height = window.innerHeight;
  }

  createParticle(randomY = true) {
    const p = {
      x: Math.random() * this.width,
      y: randomY ? Math.random() * this.height : this.height + 20,
      radius: 2 + Math.random() * 4,
      vy: -0.4 - Math.random() * 0.8,
      vx: (Math.random() - 0.5) * 0.4,
      alpha: 0.2 + Math.random() * 0.6,
      pulse: Math.random() * Math.PI,
      pulseSpeed: 0.02 + Math.random() * 0.03,
      swayOffset: Math.random() * Math.PI * 2,
      swaySpeed: 0.01 + Math.random() * 0.02,
      type: 'dot',
      color: '#f5c842'
    };
    return this.resetParticle(p, randomY);
  }

  resetParticle(p, randomY = false) {
    p.x = Math.random() * this.width;
    p.y = randomY ? Math.random() * this.height : this.height + 20;
    if (this.mode === 'golden_lanterns') {
      p.type = Math.random() > 0.6 ? 'lantern' : 'spark';
      p.radius = p.type === 'lantern' ? 6 + Math.random() * 8 : 1.5 + Math.random() * 2.5;
      p.vy = p.type === 'lantern' ? -0.3 - Math.random() * 0.5 : -0.6 - Math.random() * 0.8;
      p.alpha = p.type === 'lantern' ? 0.35 + Math.random() * 0.45 : 0.2 + Math.random() * 0.5;
      p.color = Math.random() > 0.4 ? '#f59e0b' : '#ea580c';
    } else if (this.mode === 'gulal') {
      const colors = ['rgba(236,72,153,', 'rgba(6,182,212,', 'rgba(245,158,11,', 'rgba(168,85,247,'];
      p.color = colors[Math.floor(Math.random() * colors.length)];
      p.radius = 25 + Math.random() * 55;
      p.alpha = 0.08 + Math.random() * 0.16;
      p.vx = 0.3 + Math.random() * 0.7;
      p.vy = (Math.random() - 0.5) * 0.3;
      p.y = randomY ? Math.random() * this.height : Math.random() * this.height;
      p.x = randomY ? Math.random() * this.width : -p.radius;
    } else if (this.mode === 'snowfall') {
      p.radius = 1.5 + Math.random() * 4;
      p.vy = 0.8 + Math.random() * 1.6;
      p.vx = (Math.random() - 0.5) * 0.5;
      p.color = '#ffffff';
      p.y = randomY ? Math.random() * this.height : -10;
    } else if (this.mode === 'fireworks') {
      p.radius = 1.5 + Math.random() * 3.5;
      p.vy = -0.5 - Math.random() * 1.2;
      p.vx = (Math.random() - 0.5) * 1.2;
      p.color = Math.random() > 0.5 ? '#fde047' : '#ffffff';
    } else if (this.mode === 'bonfire') {
      p.type = 'spark';
      p.radius = 1 + Math.random() * 2.5;
      p.vy = -1.0 - Math.random() * 2.0;
      p.vx = (Math.random() - 0.5) * 1.4;
      p.color = Math.random() > 0.4 ? '#f97316' : '#fbbf24';
    } else if (this.mode === 'rose_petals') {
      p.type = 'petal';
      p.radius = 3 + Math.random() * 6;
      p.vy = 0.5 + Math.random() * 0.9;
      p.vx = Math.sin(p.swayOffset) * 0.7;
      p.color = Math.random() > 0.5 ? 'rgba(244,63,94,0.7)' : 'rgba(251,113,133,0.65)';
      p.y = randomY ? Math.random() * this.height : -10;
    } else if (this.mode === 'tricolor') {
      const colors = ['#ff9933', '#ffffff', '#138808', '#f5c842'];
      p.color = colors[Math.floor(Math.random() * colors.length)];
      p.radius = 1.5 + Math.random() * 3.5;
      p.vy = -0.3 - Math.random() * 0.8;
      p.vx = (Math.random() - 0.5) * 0.6;
    } else if (this.mode === 'starlight') {
      p.radius = 1 + Math.random() * 2.5;
      p.color = Math.random() > 0.5 ? '#38bdf8' : '#fef08a';
      p.vy = -0.1 - Math.random() * 0.3;
      p.pulseSpeed = 0.05 + Math.random() * 0.05;
    } else { // bokeh
      p.radius = 12 + Math.random() * 30;
      p.alpha = 0.06 + Math.random() * 0.12;
      p.color = '#f5c842';
      p.vy = -0.15 - Math.random() * 0.3;
    }

    return p;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    if (this.animId) cancelAnimationFrame(this.animId);
    if (this.ctx) this.ctx.clearRect(0, 0, this.width, this.height);
  }

  loop() {
    if (!this.running || !this.ctx) return;
    this.time++;
    this.ctx.clearRect(0, 0, this.width, this.height);

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      p.pulse += p.pulseSpeed;
      const currentAlpha = Math.max(0.05, p.alpha + Math.sin(p.pulse) * 0.2);

      if (this.mode === 'golden_lanterns') {
        p.x += Math.sin(this.time * p.swaySpeed + p.swayOffset) * 0.6;
        p.y += p.vy;

        if (p.type === 'lantern') {
          // Molten amber core with radiant halo
          const grad = this.ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.radius * 2.8);
          grad.addColorStop(0, `rgba(255, 243, 168, ${currentAlpha})`);
          grad.addColorStop(0.35, `rgba(245, 158, 11, ${currentAlpha * 0.85})`);
          grad.addColorStop(0.7, `rgba(217, 119, 6, ${currentAlpha * 0.35})`);
          grad.addColorStop(1, 'rgba(217, 119, 6, 0)');
          this.ctx.fillStyle = grad;
          this.ctx.beginPath();
          this.ctx.arc(p.x, p.y, p.radius * 2.8, 0, Math.PI * 2);
          this.ctx.fill();
        } else {
          // Sharp gold stardust sparkle
          this.ctx.fillStyle = `rgba(254, 240, 138, ${currentAlpha})`;
          this.ctx.beginPath();
          this.ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          this.ctx.fill();
        }

        if (p.y < -30) this.particles[i] = this.createParticle(false);
      } else if (this.mode === 'gulal') {
        p.x += p.vx;
        p.y += Math.sin(this.time * 0.015 + p.swayOffset) * 0.4;
        const grad = this.ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.radius);
        grad.addColorStop(0, `${p.color}${currentAlpha})`);
        grad.addColorStop(0.6, `${p.color}${currentAlpha * 0.5})`);
        grad.addColorStop(1, `${p.color}0)`);
        this.ctx.fillStyle = grad;
        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        this.ctx.fill();

        if (p.x > this.width + p.radius) this.particles[i] = this.createParticle(false);
      } else if (this.mode === 'snowfall') {
        p.x += Math.sin(this.time * p.swaySpeed + p.swayOffset) * 0.5;
        p.y += p.vy;
        this.ctx.fillStyle = `rgba(255, 255, 255, ${currentAlpha * 0.85})`;
        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        this.ctx.fill();

        if (p.y > this.height + 15) this.particles[i] = this.createParticle(false);
      } else if (this.mode === 'fireworks') {
        p.x += p.vx;
        p.y += p.vy;
        this.ctx.fillStyle = p.color === '#ffffff' ? `rgba(255,255,255,${currentAlpha})` : `rgba(253,224,71,${currentAlpha})`;
        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        this.ctx.fill();

        if (p.y < -20) this.particles[i] = this.createParticle(false);
      } else { // bokeh
        p.y += p.vy;
        p.x += Math.sin(this.time * 0.01 + p.swayOffset) * 0.3;
        const grad = this.ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.radius);
        grad.addColorStop(0, `rgba(245, 200, 66, ${currentAlpha})`);
        grad.addColorStop(1, 'rgba(245, 200, 66, 0)');
        this.ctx.fillStyle = grad;
        this.ctx.beginPath();
        this.ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        this.ctx.fill();

        if (p.y < -p.radius * 2) this.particles[i] = this.createParticle(false);
      }
    }

    this.animId = requestAnimationFrame(this.loop);
  }
}

// Global Atmosphere Particle Instance
let globalParticleEngine = null;

// Clean Modern Vector SVGs (ZERO Cheap Emojis)
const THEME_VECTOR_ICONS = {
  diwali: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2c-1.6 2.6-3.8 5.2-3.8 8.2 0 2.2 1.7 4 3.8 4s3.8-1.8 3.8-4c0-3-2.2-5.6-3.8-8.2zm-6.5 13.5c0 3.3 2.9 6 6.5 6s6.5-2.7 6.5-6c0-.5-.1-1-.2-1.5H5.7c-.1.5-.2 1-.2 1.5z"/></svg>`,
  holi: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.4 6.9h7.1l-5.7 4.2 2.2 6.9-6-4.4-6 4.4 2.2-6.9-5.7-4.2h7.1z"/></svg>`,
  christmas: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 0l2 8 8 2-8 2-2 8-2-8-8-2 8-2z"/></svg>`,
  new_year: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 1L9 9l-8 3 8 3 3 8 3-8 8-3-8-3z"/></svg>`,
  classic: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 19h18v2H2zm2-4h14a1 1 0 001-1V5a1 1 0 00-1-1H4a1 1 0 00-1 1v9a1 1 0 001 1zm15-9h2a2 2 0 012 2v2a2 2 0 01-2 2h-2V6z"/></svg>`,
  custom: `<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l2.4 6.9h7.1l-5.7 4.2 2.2 6.9-6-4.4-6 4.4 2.2-6.9-5.7-4.2h7.1z"/></svg>`
};

function renderEnhancedAnnouncementBar(annEl, ann, themeData, theme) {
  if (!annEl) return;

  // Determine if announcement is enabled (strictly honors cafe owner's toggle)
  const rawText = (ann?.text || themeData?.theme_banner_text || themeData?.theme_greeting || '').trim();
  const hasText = !!rawText;
  const isBannerActive = (themeData?.theme_banner_active !== 0 && themeData?.theme_banner_active !== false && themeData?.theme_banner_active !== '0');
  const isAnnEnabled = (ann?.enabled !== false && ann?.active !== false);
  const isEnabled = isBannerActive && isAnnEnabled && hasText;

  if (!isEnabled) {
    annEl.style.display = 'none';
    annEl.innerHTML = '';
    return;
  }

  // Determine effective festival theme
  const combinedStr = `${theme || ''} ${rawText} ${themeData?.active_theme || ''}`.toLowerCase();
  let effectiveTheme = 'classic';
  if (combinedStr.includes('diwali') || combinedStr.includes('deepavali') || combinedStr.includes('dhanteras')) {
    effectiveTheme = 'diwali';
  } else if (combinedStr.includes('holi') || combinedStr.includes('rangotsav')) {
    effectiveTheme = 'holi';
  } else if (combinedStr.includes('christ') || combinedStr.includes('winter')) {
    effectiveTheme = 'christmas';
  } else if (combinedStr.includes('year')) {
    effectiveTheme = 'new_year';
  }

  // Strict emoji / cartoon icon stripper (eliminates all cartoon emojis)
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE00}-\u{FE0F}\u{1F900}-\u{1F9FF}\u{1F600}-\u{1F64F}\u{1F680}-\u{1F6FF}\u{200D}\u{20E3}★✨⭐✦]/gu;

  let text = rawText.replace(emojiRegex, '').trim();

  // Strictly eradicate "Artisan", "Artisanal", and "Gourmet" per user requirement
  text = text.replace(/artisan\s*pizzas?/gi, 'Fresh Pizzas')
    .replace(/artisan\s*delights?/gi, 'Pure Veg Delights')
    .replace(/artisan\s*feasts?/gi, 'Special Feasts')
    .replace(/artisanal/gi, 'Handcrafted')
    .replace(/artisan/gi, '')
    .replace(/gourmet\s*pizzas?/gi, 'Fresh Pizzas')
    .replace(/gourmet\s*delights?/gi, 'Pure Veg Delights')
    .replace(/gourmet\s*/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Fallback only if text is completely empty (never overwrite short custom user text)
  if (!text) text = 'Welcome to Townside Cafe! Celebrate with Fresh Pizzas, Sparkling Drinks & Delicious Treats!';

  const cfg = themeData?.theme_config || {};
  let badge = (cfg.festive_badge || cfg.badge_text || ann?.badge || ann?.tag || '').trim();
  if (!badge) {
    if (effectiveTheme === 'diwali') badge = 'DIWALI SPECIAL';
    else if (effectiveTheme === 'holi') badge = 'RANGOTSAV HOLI';
    else if (effectiveTheme === 'christmas') badge = 'WINTER CARNIVAL';
    else if (effectiveTheme === 'new_year') badge = 'NEW YEAR BASH';
    else badge = 'SPECIAL OFFER';
  }
  const cleanBadgeText = badge.replace(emojiRegex, '').trim() || 'SPECIAL OFFER';

  const animation = ann?.animation || 'marquee_shimmer';
  const speed = ann?.speed || 'normal';
  const ctaText = ann?.ctaText || cfg.announcement?.ctaText || 'Explore Combos ➔';
  const ctaTarget = ann?.ctaTarget || cfg.announcement?.ctaTarget || 'combos';

  // Apply custom styling overrides
  if (ann?.background) annEl.style.background = ann.background;
  if (ann?.textColor) annEl.style.color = ann.textColor;
  if (ann?.borderColor) {
    annEl.style.borderTop = '1px solid ' + ann.borderColor;
    annEl.style.borderBottom = '1.5px solid ' + ann.borderColor;
  }

  const svgIcon = THEME_VECTOR_ICONS[effectiveTheme] || THEME_VECTOR_ICONS.diwali || THEME_VECTOR_ICONS.custom;

  let animationClass = 'anim-marquee-shimmer';
  if (animation === 'pulsing_badge') animationClass = 'anim-pulsing-badge';
  else if (animation === 'golden_glow') animationClass = 'anim-golden-glow';
  else if (animation === 'ticker_smooth') animationClass = 'anim-ticker-smooth';

  annEl.className = `announcement announcement-ticker speed-${speed}`;
  annEl.style.display = 'block';

  // Luxury Gold Sparkle Vector Icon (Replaces all cheap cartoon emojis)
  const luxuryGoldSparkSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" style="display:inline-block; vertical-align:middle; margin-right:8px; color:#F5C842; filter:drop-shadow(0 0 4px rgba(245,200,66,0.6)); flex-shrink:0"><path d="M12 2l2.4 6.9h7.1l-5.7 4.2 2.2 6.9-6-4.4-6 4.4 2.2-6.9-5.7-4.2h7.1z"/></svg>`;

  annEl.innerHTML = `
    <div class="announcement-container">
      <div class="announcement-badge anim-badge-pulse" title="${cleanBadgeText}">
        <span style="width:13px; height:13px; display:inline-flex; align-items:center; color:#F5C842; filter:drop-shadow(0 0 4px rgba(245,200,66,0.5))">${svgIcon}</span>
        <span class="badge-label">${cleanBadgeText}</span>
      </div>
      <div class="announcement-content-wrap">
        <div class="announcement-text ${animationClass} speed-${speed}">
          ${luxuryGoldSparkSvg}
          <span>${text}</span>
        </div>
      </div>
      <div class="announcement-actions">
        <button class="announcement-cta" onclick="navScrollTo('${ctaTarget}')">${ctaText}</button>
      </div>
    </div>
  `;
}

// ── THEME & FESTIVAL ATMOSPHERE ENGINE ──
async function syncLiveTheme() {
  try {
    const res = await fetch('/api/public/theme');
    if (!res.ok) return;
    const themeData = await res.json();
    applyLiveTheme(themeData);
  } catch (e) { }
}

function applyLiveTheme(themeData) {
  if (typeof window.applyPublicCafeBranding === 'function' && themeData) {
    window.applyPublicCafeBranding(themeData);
  }

  // Ensure pristine Dark Forest Green & Gold Theme
  const dynCss = document.getElementById('dynamic-theme-css');
  if (dynCss) dynCss.textContent = '';
  document.body.classList.remove('theme-diwali', 'theme-holi', 'theme-christmas', 'theme-new_year', 'theme-custom');
  document.body.classList.add('theme-classic');

  if (!themeData || !themeData.active_theme) return;
  const theme = themeData.active_theme;
  const config = themeData.theme_config || {};

  // Ensure body always carries .digital-menu
  document.body.classList.add('digital-menu');

  // ── SMART NORMALIZATION: MAP CHATGPT SCHEMA TO TOWNSIDE ENGINE ──
  // A. Colors & Palette
  if (config.colors && typeof config.colors === 'object') {
    const c = config.colors;
    config.palette = config.palette || {};
    config.palette.bg_dark = config.palette.bg_dark || c.background || '#0A2114';
    config.palette.bg_mid = config.palette.bg_mid || c.backgroundMid || '#113620';
    config.palette.bg_light = config.palette.bg_light || c.backgroundLight || '#1B5032';
    config.palette.gold = config.palette.gold || c.accent || c.price || '#F5C842';
    config.palette.accent = config.palette.accent || c.accent || '#F5C842';
    config.palette.card_bg = config.palette.card_bg || c.cardFill || c.surface || 'rgba(253,246,227,0.075)';
    config.palette.card_border = config.palette.card_border || c.cardBorder || 'rgba(245,200,66,0.32)';
    config.palette.text = config.palette.text || c.text || '#FDF6E3';
  }

  // B. Images Mapping
  if (config.images && typeof config.images === 'object') {
    if (config.images.heroBackground && !config.hero_bg) config.hero_bg = config.images.heroBackground;
    if (config.images.logo && !config.logo) config.logo = config.images.logo;
    if (config.images.heroCircles && !config.circle_foods) {
      config.circle_foods = config.images.heroCircles;
    }
    if (config.images.sectionBanners && !config.section_banners) {
      config.section_banners = config.images.sectionBanners;
    }
  }

  // C. Custom CSS Property Fallback
  if (!config.custom_css && config.customCSS) {
    config.custom_css = config.customCSS;
  }

  // D. Festival Effects & Announcement Layer
  const fest = config.festivalEffects || {};
  const ann = config.announcement || {};

  // Announcement Bar (Enhanced Animated Ribbon with Shimmer, Pulse, and Golden Aura)
  const annEl = document.getElementById('theme-announcement-bar');
  renderEnhancedAnnouncementBar(annEl, ann, themeData, theme);

  const isBannerOn = (themeData?.theme_banner_active !== 0 && themeData?.theme_banner_active !== false && themeData?.theme_banner_active !== '0');
  const festActive = isBannerOn && fest.enabled !== false;

  // Fairy Lights
  const lightsEl = document.getElementById('theme-fairy-lights');
  if (lightsEl) {
    lightsEl.style.display = (festActive && (fest.fairyLights || fest.theme === 'royal-diwali' || theme === 'diwali')) ? 'block' : 'none';
  }

  // Floating Glowing Diyas
  const diyaStage = document.getElementById('theme-diya-stage');
  if (diyaStage) {
    diyaStage.style.display = (festActive && (fest.diyas || fest.theme === 'royal-diwali' || theme === 'diwali')) ? 'flex' : 'none';
  }

  // Firework Bursts in Hero Night Sky
  const fwLayer = document.getElementById('theme-fireworks-layer');
  if (fwLayer) {
    fwLayer.style.display = (festActive && (fest.fireworks || fest.theme === 'royal-diwali')) ? 'block' : 'none';
  }

  // Golden Ambient Bokeh Layer
  const bokehLayer = document.getElementById('theme-bokeh-layer');
  if (bokehLayer) {
    bokehLayer.style.display = (fest.enabled && (fest.goldenBokeh || fest.theme === 'royal-diwali')) ? 'block' : 'none';
  }

  // Particles Override
  if (config.particles && config.particles.enabled) {
    if (config.particles.type === 'golden-ambient-bokeh' || config.particles.type === 'diwali') {
      config.particle_type = 'golden_lanterns';
    }
  }

  // Clean body theme classes
  document.body.classList.remove('theme-diwali', 'theme-holi', 'theme-christmas', 'theme-new_year', 'theme-classic', 'theme-custom');
  document.body.classList.add(`theme-${theme}`);

  // Dynamic Custom CSS Injector for AI-generated Themes or Palette Overrides
  let customStyleEl = document.getElementById('dynamic-theme-css');
  if (!customStyleEl) {
    customStyleEl = document.createElement('style');
    customStyleEl.id = 'dynamic-theme-css';
    document.head.appendChild(customStyleEl);
  }

  // 1. Dynamic Hero Background & Logo (Schema v1 & Schema v2)
  const heroImgUrl = config.hero?.background_image || config.hero_bg || config.banner_image || config.images?.heroBackground;
  const heroBgEl = document.getElementById('h3BgPhoto');
  if (heroBgEl) {
    if (heroImgUrl && !heroImgUrl.includes('test') && !heroImgUrl.includes('hero_bg_1793802428344') && !heroImgUrl.startsWith('{{')) {
      heroBgEl.style.backgroundImage = 'url("' + heroImgUrl + '")';
    } else {
      heroBgEl.style.backgroundImage = 'url("hero_bg.jpg?v=6.0")';
    }
  }
  const logoUrl = config.logo?.image || config.logo || config.images?.logo;
  if (logoUrl && !logoUrl.startsWith('{{')) {
    const logoEl = document.getElementById('hero-logo-img');
    if (logoEl) logoEl.src = logoUrl;
    const navLogo = document.querySelector('.nav-brand-img');
    if (navLogo) navLogo.src = logoUrl;
  }
  if (config.logo?.width) {
    const logoEl = document.getElementById('hero-logo-img');
    if (logoEl) {
      logoEl.style.width = config.logo.width;
      if (config.logo.height) logoEl.style.height = config.logo.height;
      if (config.logo.box_shadow) logoEl.style.boxShadow = config.logo.box_shadow;
    }
  }

  // 1B. Dynamic Offers & Combos Headline, Subtitle, Badge & Banner
  const offersTitleEl = document.getElementById('offers-headline-title');
  const offersSubEl = document.getElementById('offers-headline-subtitle');
  const offersBadgeEl = document.getElementById('offers-badge-top');
  const offersHeroBanner = document.getElementById('offers-hero-banner') || document.querySelector('#offers .combos-hero-img');

  const liveOffersBadge = config.offers_badge || ann.badge || config.announcement?.badge || '🪔 DIWALI DHAMAKA OFFERS';
  if (offersBadgeEl) {
    offersBadgeEl.textContent = liveOffersBadge;
  }

  const liveOffersTitle = config.offers_title || (theme && theme !== 'classic' ? `${theme.charAt(0).toUpperCase() + theme.slice(1)} Special Offers & Deals` : null) || 'Diwali Special Offers & Deals';
  if (offersTitleEl) {
    offersTitleEl.textContent = liveOffersTitle;
  }

  const liveOffersSubtitle = config.offers_subtitle || ann.text || themeData.theme_banner_text || themeData.theme_greeting || 'BOGO Specials, Festive Rewards & Pure Vegetarian Flash Deals · Verified Zero-Wait Ordering';
  if (offersSubEl) {
    offersSubEl.textContent = liveOffersSubtitle;
  }

  const offersBanner = config.section_banners?.offers || config.section_banners?.['banner-offers'] || config.images?.offersBanner || '/uploads/banner-offers_1794038976964_z41t4.png';
  if (offersHeroBanner && offersBanner) {
    const cleanUrl = offersBanner.replace(/^url\(["']?/, '').replace(/["']?\)$/, '');
    const formattedUrl = `linear-gradient(rgba(8,29,17,0.70), rgba(8,29,17,0.88)), url("${cleanUrl}")`;
    offersHeroBanner.style.setProperty('background-image', formattedUrl, 'important');
  }

  // Combos Section Headline & Banner
  const combosTitleEl = document.getElementById('combos-headline-title');
  const combosSubEl = document.getElementById('combos-headline-subtitle');
  const combosBadgeEl = document.getElementById('combos-badge-top');
  const combosHeroBanner = document.getElementById('combos-hero-banner') || document.querySelector('#combos .combos-hero-img');

  if (combosTitleEl) combosTitleEl.textContent = config.combos_title || 'Townside Super Combos';
  if (combosSubEl) combosSubEl.textContent = config.combos_subtitle || 'Sip, Bite, Vibe · Curated Combos with Burgers, Pizza, Wraps, Pasta, Desserts & Chilled Drinks';
  if (combosBadgeEl) combosBadgeEl.textContent = config.combos_badge || 'Value Meal Deals · 100% Pure Vegetarian';

  const combosBanner = config.section_banners?.combos || config.section_banners?.['banner-combos'] || config.images?.combosBanner || '/combos_bg.jpg';
  if (combosHeroBanner && combosBanner) {
    const cleanUrl = combosBanner.replace(/^url\(["']?/, '').replace(/["']?\)$/, '');
    const formattedUrl = `linear-gradient(rgba(8,29,17,0.70), rgba(8,29,17,0.88)), url("${cleanUrl}")`;
    combosHeroBanner.style.setProperty('background-image', formattedUrl, 'important');
  }

  // 2. 6 Floating Circle Foods (Supports Array Items, Schema v1 Object & Schema v2 Images)
  const circleObjMap = {
    pizza: 'fo-pizza',
    burger: 'fo-burger',
    shake: 'fo-shake',
    coffee: 'fo-coffee',
    sandwich: 'fo-sandwich',
    pasta: 'fo-pasta'
  };

  if (config.images?.heroCircles) {
    for (const [key, imgUrl] of Object.entries(config.images.heroCircles)) {
      const objId = circleObjMap[key];
      if (!objId || !imgUrl || imgUrl.startsWith('{{')) continue;
      const foodObj = document.getElementById(objId);
      if (foodObj) {
        const img = foodObj.querySelector('img');
        if (img) img.src = imgUrl;
      }
    }
  }

  if (config.circle_foods) {
    const cf = config.circle_foods;

    if (Array.isArray(cf.items)) {
      cf.items.forEach(dish => {
        const objId = circleObjMap[dish.id];
        if (!objId) return;
        const foodObj = document.getElementById(objId);
        if (!foodObj) return;
        if (dish.image) {
          const img = foodObj.querySelector('img');
          if (img) img.src = dish.image;
        }
        if (dish.label) {
          const lbl = foodObj.querySelector('.food-label');
          if (lbl) lbl.textContent = dish.label;
        }
        if (dish.pos_left_pct !== undefined) foodObj.style.left = dish.pos_left_pct + '%';
        if (dish.pos_top_pct !== undefined) foodObj.style.top = dish.pos_top_pct + '%';
        if (dish.rotation_deg !== undefined) foodObj.style.transform = `rotate(${dish.rotation_deg}deg)`;
        if (dish.width) { foodObj.style.width = dish.width; foodObj.style.height = dish.height || dish.width; }
      });
    } else {
      for (const [key, objId] of Object.entries(circleObjMap)) {
        const foodObj = document.getElementById(objId);
        if (!foodObj) continue;
        const data = cf[key];
        if (!data) continue;
        if (data.image) {
          const img = foodObj.querySelector('img');
          if (img) img.src = data.image;
        }
        if (data.label) {
          const lbl = foodObj.querySelector('.food-label');
          if (lbl) lbl.textContent = data.label;
        }
        if (data.left) foodObj.style.left = data.left;
        if (data.right) foodObj.style.right = data.right;
        if (data.top) foodObj.style.top = data.top;
        if (data.rot) foodObj.style.transform = 'rotate(' + data.rot + 'deg)';
      }
    }
  }

  // Premium round emoji icons (no images)
  if (window.PREMIUM_CAT_ICONS === undefined) window.PREMIUM_CAT_ICONS = true;

  // 3. Category Icons (Upgrade cartoon doodles to real gourmet photography)
  const GOURMET_CATEGORY_PHOTOS = {
    combos: 'combos_bg.jpg',
    pizza: 'img_pizza.jpg',
    burgers: 'img_burgers.jpg?v=6.0',
    pasta: 'img_pasta.jpg?v=6.0',
    sandwiches: 'img_sandwiches.jpg',
    garlic: 'img_garlic.jpg',
    wraps: 'img_wraps.jpg',
    maggi: 'img_maggi.jpg',
    sides: 'img_sides.jpg',
    sweets: 'img_sweets.jpg',
    shakes: 'img_shakes.jpg',
    mojito: 'mojito_virgin.jpg',
    coffee: 'img_coffee.jpg',
    tea: 'img_tea.jpg',
    kulhad: 'img_kulhad.jpg'
  };

  if (!window.PREMIUM_CAT_ICONS) {
  document.querySelectorAll('.h3-cat-item').forEach(btn => {
    const oc = btn.getAttribute('onclick') || '';
    const img = btn.querySelector('.h3-cat-img');
    if (img) {
      for (const [slug, photo] of Object.entries(GOURMET_CATEGORY_PHOTOS)) {
        if (oc.includes(slug)) {
          if (!img.src || img.src.includes('cat_') || img.src.endsWith('.png')) {
            img.src = photo;
          }
          break;
        }
      }
    }
  });
  }

  const EXISTING_CAT_PNG_MAP = {
    offers: 'cat_combos.png',
    combos: 'cat_combos.png',
    pizza: 'cat_pizza.png',
    burgers: 'cat_burger.png',
    burger: 'cat_burger.png',
    sandwiches: 'cat_sandwich.png',
    sandwich: 'cat_sandwich.png',
    pasta: 'cat_pasta.png',
    garlic: 'cat_garlic.png',
    shakes: 'cat_shake.png',
    shake: 'cat_shake.png',
    mojito: 'cat_mojito.png',
    coffee: 'cat_coffee.png',
    hotcoffee: 'cat_coffee.png',
    coldcoffee: 'cat_coffee.png',
    tea: 'cat_tea.png',
    sweets: 'cat_dessert.png',
    dessert: 'cat_dessert.png',
    wraps: 'img_wraps.jpg',
    maggi: 'img_maggi.jpg',
    sides: 'img_sides.jpg',
    kulhad: 'img_kulhad.jpg',
    drinks: 'mojito_virgin.jpg'
  };

  function resolveSafeCategoryIcon(rawUrl, slug) {
    const cleanSlug = String(slug || '').toLowerCase().trim();
    const gourmet = GOURMET_CATEGORY_PHOTOS[cleanSlug] || EXISTING_CAT_PNG_MAP[cleanSlug] || 'combos_bg.jpg';
    if (!rawUrl || typeof rawUrl !== 'string') return gourmet;
    const u = rawUrl.trim();
    if (!u || u.startsWith('{{')) return gourmet;
    // Custom uploaded photos or external URLs are always respected
    if (u.startsWith('/uploads/') || u.startsWith('http://') || u.startsWith('https://') || u.startsWith('data:')) {
      return u;
    }
    // Fix legacy /cat_<slug>.png paths that were saved with plural/missing filenames
    if (u.includes('/cat_') || u.startsWith('cat_')) {
      return EXISTING_CAT_PNG_MAP[cleanSlug] || gourmet;
    }
    return u;
  }

  document.querySelectorAll('.h3-cat-img, .nav-pill-img').forEach(im => {
    const slugAttr = im.closest('[data-target]')?.getAttribute('data-target') || '';
    im.onerror = function() {
      if (this.dataset.fallbackApplied) return;
      this.dataset.fallbackApplied = '1';
      this.src = GOURMET_CATEGORY_PHOTOS[slugAttr] || EXISTING_CAT_PNG_MAP[slugAttr] || 'combos_bg.jpg';
    };
  });

  document.querySelectorAll('.nav-pill').forEach(pill => {
    const target = pill.getAttribute('data-target') || '';
    const img = pill.querySelector('.nav-pill-img');
    if (img && GOURMET_CATEGORY_PHOTOS[target]) {
      if (!img.src || img.src.includes('cat_') || img.src.endsWith('.png')) {
        img.src = GOURMET_CATEGORY_PHOTOS[target];
      }
    }
  });

  if (config.category_icons) {
    const ci = config.category_icons;
    for (const [slug, data] of Object.entries(ci)) {
      if (!data) continue;
      const safeImgUrl = data.image ? resolveSafeCategoryIcon(data.image, slug) : '';
      const catBtn = document.querySelector('.h3-cat-item[onclick*="' + slug + '"]');
      if (catBtn) {
        if (data.svg && data.svg.trim()) {
          let svgWrap = catBtn.querySelector('.custom-cat-svg-wrap');
          if (!svgWrap) {
            const oldImg = catBtn.querySelector('.h3-cat-img');
            if (oldImg) oldImg.style.display = 'none';
            const prem = catBtn.querySelector('.cat-premium-icon');
            if (prem) prem.style.display = 'none';
            svgWrap = document.createElement('div');
            svgWrap.className = 'custom-cat-svg-wrap';
            svgWrap.style.cssText = 'width:36px; height:36px; display:inline-flex; align-items:center; justify-content:center; color:#f5c842';
            catBtn.insertBefore(svgWrap, catBtn.firstElementChild);
          }
          svgWrap.innerHTML = data.svg;
        } else if (safeImgUrl) {
          const img = catBtn.querySelector('.h3-cat-img');
          if (img) {
            img.src = safeImgUrl;
            img.style.display = '';
          }
          const svgWrap = catBtn.querySelector('.custom-cat-svg-wrap');
          if (svgWrap) svgWrap.remove();
          const prem = catBtn.querySelector('.cat-premium-icon');
          if (prem) prem.style.display = '';
        }
      }

      // Nav pill icon
      const navPill = document.querySelector('.nav-pill[data-target="' + slug + '"]');
      if (navPill && safeImgUrl) {
        const pillImg = navPill.querySelector('.nav-pill-img');
        if (pillImg) {
          // Prefer crisp gourmet photo on nav pills when saved value was just a legacy /cat_ path
          const isLegacyCat = String(data.image || '').includes('/cat_') || String(data.image || '').startsWith('cat_');
          pillImg.src = (isLegacyCat && GOURMET_CATEGORY_PHOTOS[slug]) ? GOURMET_CATEGORY_PHOTOS[slug] : safeImgUrl;
        }
      }
    }
  }

  // 4. Section Panoramic Banners (All 16 Category & Offer Sections)
  if (config.section_banners) {
    const sb = config.section_banners;
    for (const [rawSecId, rawUrl] of Object.entries(sb)) {
      if (!rawUrl || typeof rawUrl !== 'string') continue;
      const bannerUrl = rawUrl.trim();
      if (!bannerUrl) continue;
      const cleanId = rawSecId.replace(/-hero$/, '').replace(/^banner-/, '').trim();
      const secEl = document.getElementById(rawSecId) || document.getElementById(cleanId);
      if (secEl) {
        const heroImg = secEl.querySelector('.section-hero-img, .combos-hero-img') || (secEl.classList.contains('section-hero-img') || secEl.classList.contains('combos-hero-img') ? secEl : null);
        if (heroImg) {
          const formattedUrl = bannerUrl.startsWith('url(') ? bannerUrl : `url("${bannerUrl}")`;
          heroImg.style.setProperty('background-image', formattedUrl, 'important');
        }
      }
    }
  }

  // 5. Circle & Icon Ring Styles + Palette CSS + ChatGPT Custom CSS
  let generatedCSS = '';
  if (config.circle_style) {
    const cs = config.circle_style;
    const preset = cs.style_preset || 'golden_glow';

    if (preset === 'golden_glow') {
      generatedCSS += `
        .food-img-wrap {
          border: ${cs.border_width || '3px'} solid ${cs.border_color || '#f5c842'} !important;
          box-shadow: 0 0 0 4px rgba(245,200,66,0.3), 0 14px 35px rgba(0,0,0,0.8), 0 0 ${cs.glow || '22px'} ${cs.border_color || '#f5c842'} !important;
        }
      `;
    } else if (preset === 'neon_pulse') {
      generatedCSS += `
        .food-img-wrap {
          border: ${cs.border_width || '3px'} solid ${cs.border_color || '#22c55e'} !important;
          box-shadow: 0 0 ${cs.glow || '20px'} ${cs.border_color || '#22c55e'}, 0 0 35px rgba(245,200,66,0.6) !important;
        }
      `;
    } else if (preset === 'minimal_glass') {
      generatedCSS += `
        .food-img-wrap {
          border: ${cs.border_width || '1.5px'} solid ${cs.border_color || 'rgba(255,255,255,0.45)'} !important;
          backdrop-filter: blur(10px) !important;
          box-shadow: 0 8px 32px rgba(0,0,0,0.5), inset 0 0 12px rgba(255,255,255,0.18) !important;
        }
      `;
    } else if (preset === 'dual_ring') {
      generatedCSS += `
        .food-img-wrap {
          border: ${cs.border_width || '2px'} solid ${cs.border_color || '#f5c842'} !important;
          box-shadow: 0 0 0 3px #06150c, 0 0 0 6px ${cs.border_color || '#f5c842'}, 0 16px 36px rgba(0,0,0,0.8) !important;
        }
      `;
    } else if (preset === 'floating_badge') {
      generatedCSS += `
        .food-img-wrap {
          border: ${cs.border_width || '3px'} solid ${cs.border_color || '#eab308'} !important;
          box-shadow: 0 18px 40px rgba(0,0,0,0.9), 0 4px 12px rgba(0,0,0,0.6) !important;
        }
      `;
    } else {
      generatedCSS += `
        .food-img-wrap, .food-circle {
          border: ${cs.border_width || '2px'} solid ${cs.border_color || '#f5c842'} !important;
          box-shadow: 0 0 ${cs.glow || '16px'} ${cs.border_color || '#f5c842'} !important;
        }
      `;
    }
  }
  if (config.icon_style) {
    const is = config.icon_style;
    generatedCSS += `
      .h3-cat-img, .custom-cat-svg-wrap {
        border-color: ${is.border_color || '#f5c842'} !important;
        box-shadow: 0 0 ${is.glow || '12px'} ${is.border_color || '#f5c842'} !important;
      }
    `;
  }

  if (config.palette || config.colors) {
    const p = config.palette || {};
    const c = config.colors || {};
    let bgDark = p.bg_dark || c.background || '#07190F';
    let bgMid = p.bg_mid || c.backgroundMid || '#0E2918';
    let accent = p.gold || p.accent || c.accent || '#F5C842';
    let cardFill = p.card_bg || c.cardFill || 'rgba(10, 31, 18, 0.85)';
    let cardBorder = p.card_border || c.cardBorder || 'rgba(245, 200, 66, 0.28)';
    let textColor = p.text || c.text || '#FDF6E3';

    // Normalize any unwanted navy/slate/purple clashes back to Townside luxury emerald & gold
    if (bgDark.startsWith('#0f') || bgDark.startsWith('#1e') || bgDark.startsWith('#001') || bgDark.startsWith('#170b') || bgDark.startsWith('#2b0d')) {
      bgDark = '#07190F';
    }
    if (bgMid.startsWith('#1e') || bgMid.startsWith('#3114') || bgMid.startsWith('#0b32') || bgMid.startsWith('#541a')) {
      bgMid = '#0E2918';
    }
    if (cardFill.includes('#1e293b') || cardFill.includes('rgba(0,0,0,0.1)')) {
      cardFill = 'rgba(10, 31, 18, 0.85)';
    }
    if (cardBorder.includes('#38bdf8') || cardBorder.includes('#a855f7')) {
      cardBorder = 'rgba(245, 200, 66, 0.28)';
    }

    const bgGrad = p.bg_gradient && !p.bg_gradient.includes('#0f172a') && !p.bg_gradient.includes('#2b0d00')
      ? p.bg_gradient
      : `linear-gradient(180deg, ${bgDark} 0%, ${bgMid} 35%, ${bgDark} 100%)`;

    generatedCSS += `
      body.theme-${theme}, body {
        --green-dark: ${bgDark} !important;
        --green-mid: ${bgMid} !important;
        --green-accent: ${accent} !important;
        --gold: ${accent} !important;
        --card-bg: ${cardFill} !important;
        --border: ${cardBorder} !important;
        --cream: ${textColor} !important;
        background: ${bgGrad} !important;
        background-attachment: fixed !important;
        color: ${textColor} !important;
      }
      body.theme-${theme} .item-card,
      body.theme-${theme} .pizza-card,
      body.theme-${theme} .combo-card,
      body .item-card,
      body .pizza-card,
      body .combo-card {
        background: ${cardFill} !important;
        border: 1px solid ${cardBorder} !important;
        box-shadow: 0 8px 30px rgba(0,0,0,0.6), inset 0 1px 0 rgba(245, 200, 66, 0.12) !important;
      }
      body.theme-${theme} .item-card:hover,
      body.theme-${theme} .pizza-card:hover,
      body.theme-${theme} .combo-card:hover {
        border-color: rgba(245, 200, 66, 0.6) !important;
        box-shadow: 0 12px 35px rgba(0,0,0,0.7), 0 0 20px rgba(245, 200, 66, 0.25) !important;
      }
    `;
  }

  // Schema v2 Typography & Menu Tiles Customization
  if (config.typography) {
    const t = config.typography;
    const bodyFont = t.bodyFont || t.font_family_body;
    const headingFont = t.headingFont || t.font_family_heading;
    generatedCSS += `
      body.theme-${theme} {
        ${bodyFont ? `font-family: ${bodyFont} !important;` : ''}
      }
      body.theme-${theme} h1, body.theme-${theme} h2, body.theme-${theme} h3, body.theme-${theme} .brand-name, body.theme-${theme} .section-title {
        ${headingFont ? `font-family: ${headingFont} !important;` : ''}
      }
    `;
  }

  if (config.cards || config.layout) {
    const cd = config.cards || {};
    const ly = config.layout || {};
    const radius = cd.radius || ly.borderRadius;
    const blur = cd.blur || ly.glassBlur;
    if (radius || blur) {
      generatedCSS += `
        body.theme-${theme} .item-card,
        body.theme-${theme} .pizza-card,
        body.theme-${theme} .combo-card,
        body.theme-${theme} .card {
          ${radius ? `border-radius: ${radius} !important;` : ''}
          ${blur ? `backdrop-filter: blur(${blur}) !important; -webkit-backdrop-filter: blur(${blur}) !important;` : ''}
        }
      `;
    }
  }

  if (config.menu_tiles) {
    const mt = config.menu_tiles;
    generatedCSS += `
      body.theme-${theme} .item-card,
      body.theme-${theme} .pizza-card,
      body.theme-${theme} .combo-card {
        ${mt.card_bg ? `background: ${mt.card_bg} !important;` : ''}
        ${mt.card_border ? `border: ${mt.card_border} !important;` : ''}
        ${mt.card_border_radius ? `border-radius: ${mt.card_border_radius} !important;` : ''}
        ${mt.card_padding ? `padding: ${mt.card_padding} !important;` : ''}
        ${mt.card_shadow ? `box-shadow: ${mt.card_shadow} !important;` : ''}
      }
    `;
  }

  // 6. User Custom Scoped CSS & Keyframes
  if (config.custom_css && config.css_enabled !== false) {
    generatedCSS += `\n/* ── User Scoped Custom CSS & Animations ── */\n${config.custom_css}\n`;
  }

  customStyleEl.textContent = generatedCSS;

  // 7. Dynamic User Background Animation Code Injector
  const animStyleEl = document.getElementById('custom-theme-animation-style');
  if (animStyleEl) {
    animStyleEl.textContent = config.custom_animation_code || themeData.theme_animation_code || '';
  }

  // Determine Particle Effect Mode
  let particleMode = 'golden_lanterns';
  const requestedMode = config.animation_mode || config.particles?.type || config.particle_type || config.particles?.engine;
  if (requestedMode) {
    particleMode = requestedMode;
  } else if (theme === 'diwali' || theme === 'dhanteras' || theme === 'karwa_chauth') {
    particleMode = 'golden_lanterns';
  } else if (theme === 'holi') {
    particleMode = 'gulal';
  } else if (theme === 'christmas' || theme === 'winter') {
    particleMode = 'snowfall';
  } else if (theme === 'new_year') {
    particleMode = 'fireworks';
  } else if (theme === 'lohri') {
    particleMode = 'bonfire';
  } else if (theme === 'valentines') {
    particleMode = 'rose_petals';
  } else if (theme === 'republic_day' || theme === 'independence_day') {
    particleMode = 'tricolor';
  } else if (theme === 'eid' || theme === 'shivratri' || theme === 'janmashtami') {
    particleMode = 'starlight';
  } else {
    particleMode = 'bokeh';
  }

  // Initialize or Switch Canvas Atmosphere Engine
  if (!globalParticleEngine) {
    globalParticleEngine = new AtmosphereParticleEngine('ambient-canvas');
  }
  if (globalParticleEngine) {
    globalParticleEngine.setMode(particleMode);
  }

  // Update Hero Festive Centerpiece Badge (Modern SVG, Zero Emojis)
  const heroBadge = document.getElementById('h3FestiveBadge');
  const heroBadgeTitle = document.getElementById('h3FestiveBadgeText');
  const heroBadgeIcon = document.getElementById('h3FestiveBadgeIcon');

  if (heroBadge && heroBadgeTitle && heroBadgeIcon) {
    const customBadge = config.festive_badge || config.badge_text;
    if (theme === 'classic' && !customBadge) {
      heroBadge.style.display = 'none';
    } else {
      let badgeText = customBadge || '';
      if (!badgeText) {
        if (theme === 'diwali') badgeText = '✦ ROYAL DIWALI CELEBRATION ✦';
        else if (theme === 'holi') badgeText = '✦ RANGOTSAV HOLI FIESTA ✦';
        else if (theme === 'christmas') badgeText = '✦ MERRY CHRISTMAS & WINTER FEST ✦';
        else if (theme === 'new_year') badgeText = '✦ NEW YEAR GALA 2026 ✦';
        else badgeText = '✦ FESTIVE CELEBRATION ✦';
      }

      // Clean any unwanted emojis from badge text
      badgeText = badgeText.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{26FF}]/gu, '').trim();
      if (!badgeText.startsWith('✦')) badgeText = '✦ ' + badgeText;
      if (!badgeText.endsWith('✦')) badgeText = badgeText + ' ✦';

      heroBadgeTitle.textContent = badgeText;
      heroBadgeIcon.innerHTML = THEME_VECTOR_ICONS[theme] || THEME_VECTOR_ICONS.custom;
      heroBadge.style.display = 'inline-flex';
    }
  }

  // Manage Modern Glassmorphic Announcement Ticker (Replacing cheap orange ribbon)
  // Clean any old separate tickers to prevent duplicate banners
  const oldRibbon = document.getElementById('live-festival-ribbon');
  if (oldRibbon) oldRibbon.remove();
  const oldTicker = document.getElementById('luxury-festive-ticker');
  if (oldTicker) oldTicker.remove();

  try { applyPremiumCatIcons(); } catch (e) { console.warn('premium icons', e); }
}

const PREMIUM_CAT_EMOJI = {
  offers:'🌟', combos:'🍽️', pizza:'🍕', burgers:'🍔', burger:'🍔',
  sandwiches:'🥪', sandwich:'🥪', pasta:'🍝', garlic:'🧄', wraps:'🌯',
  maggi:'🍜', sides:'🍟', sweets:'🍰', dessert:'🍰', shakes:'🥤', shake:'🥤',
  coldcoffee:'☕', hotcoffee:'☕', coffee:'☕', tea:'🍵', mojito:'🍹',
  kulhad:'☕', pancakes:'🥞', drinks:'🧃', bread:'🍞', soup:'🍲'
};
function premiumIconForSlug(slug) {
  const s = String(slug || '').toLowerCase().trim();
  return PREMIUM_CAT_EMOJI[s] || '🍽️';
}
function applyPremiumCatIcons() {
  if (!document.getElementById('premium-cat-icon-css')) {
    const st = document.createElement('style');
    st.id = 'premium-cat-icon-css';
    st.textContent = `
      .cat-premium-icon {
        width: 62px; height: 62px; border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 2.25rem; line-height: 1; margin: 0 auto 6px;
        background:
          linear-gradient(145deg, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0.06) 42%, rgba(8,29,17,0.35) 100%),
          radial-gradient(circle at 30% 25%, rgba(245,200,66,0.30), rgba(13,38,22,0.55) 70%);
        border: 1.5px solid rgba(255,255,255,0.35);
        box-shadow:
          0 6px 18px rgba(0,0,0,0.45),
          0 0 16px rgba(245,200,66,0.22),
          inset 0 1px 1px rgba(255,255,255,0.65),
          inset 0 -6px 12px rgba(0,0,0,0.25);
        -webkit-backdrop-filter: blur(10px) saturate(140%);
        backdrop-filter: blur(10px) saturate(140%);
        text-shadow: 0 1px 3px rgba(0,0,0,0.45);
        transition: transform .28s cubic-bezier(.2,.8,.2,1), box-shadow .28s ease, border-color .28s ease;
      }
      .h3-cat-item:hover .cat-premium-icon,
      .h3-cat-item.active .cat-premium-icon {
        transform: translateY(-3px) scale(1.08);
        border-color: rgba(245,200,66,0.85);
        box-shadow:
          0 10px 24px rgba(0,0,0,0.55),
          0 0 24px rgba(245,200,66,0.45),
          inset 0 1px 1px rgba(255,255,255,0.8),
          inset 0 -6px 12px rgba(0,0,0,0.25);
      }
      .cat-premium-icon.lg { width: 78px; height: 78px; font-size: 2.5rem; }
      .cat-3d-img {
        width: 82%; height: 82%; object-fit: contain;
        filter: drop-shadow(0 3px 5px rgba(0,0,0,0.5));
        pointer-events: none; user-select: none;
      }
      .nav-3d-img { width: 17px; height: 17px; object-fit: contain; display: block; }
      .nav-pill-premium-icon {
        width: 24px; height: 24px; border-radius: 50%;
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 0.95rem; margin-right: 6px; vertical-align: middle;
        background: linear-gradient(145deg, rgba(255,255,255,0.22), rgba(13,38,22,0.4));
        border: 1px solid rgba(255,255,255,0.32);
        box-shadow: 0 0 8px rgba(245,200,66,0.25), inset 0 1px 1px rgba(255,255,255,0.6);
        -webkit-backdrop-filter: blur(8px);
        backdrop-filter: blur(8px);
      }
      .h3-cat-item .h3-cat-img { display: none !important; }
      .nav-pill .nav-pill-img { display: none !important; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  document.querySelectorAll('.h3-cat-item').forEach(btn => {
    if (btn.querySelector('.custom-cat-svg-wrap')) return;
    if (btn.querySelector('.cat-premium-icon')) return;
    const oc = btn.getAttribute('onclick') || '';
    let slug = '';
    const m = oc.match(/navScrollTo\(['"]([^'"]+)['"]\)/);
    if (m) slug = m[1].toLowerCase().replace(/^dyn-cat-/, '');
    const img = btn.querySelector('.h3-cat-img');
    if (img) img.style.display = 'none';
    const span = document.createElement('span');
    span.className = 'cat-premium-icon';
    span.textContent = premiumIconForSlug(slug);
    btn.insertBefore(span, btn.firstChild);
  });

  document.querySelectorAll('.nav-pill').forEach(pill => {
    const img = pill.querySelector('.nav-pill-img');
    if (img) img.style.display = 'none';
    if (pill.querySelector('.nav-pill-premium-icon')) return;
    const target = (pill.getAttribute('data-target') || '').toLowerCase();
    const span = document.createElement('span');
    span.className = 'nav-pill-premium-icon';
    span.textContent = premiumIconForSlug(target) + ' ';
    pill.insertBefore(span, pill.firstChild);
  });
}

// WebSocket Live Listener for instant real-time updates from POS
function initLiveMenuWebSocket() {
  try {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (['menu_updated', 'menu_created', 'menu_deleted', 'offers_updated', 'categories_updated'].includes(msg.type)) {
          syncLiveMenuFromAPI();
        } else if (msg.type === 'menu_sections_updated') {
          if (msg.payload && msg.payload.visibility_map) {
            applySectionVisibility(msg.payload.visibility_map);
          } else {
            syncLiveMenuFromAPI();
          }
        } else if (msg.type === 'theme_updated') {
          applyLiveTheme(msg.payload || msg);
        } else if (msg.type === 'shoutouts_updated') {
          loadLiveShoutouts();
        }
      } catch (e) { }
    };

    ws.onclose = () => {
      setTimeout(initLiveMenuWebSocket, 5000);
    };
  } catch (err) { }
}

// ── LIVE CUSTOMER DISH SEARCH & INTERACTIVE FILTER ──
function handleLiveDishSearch(rawQuery) {
  const query = (rawQuery || '').trim().toLowerCase();
  const clearBtn = document.getElementById('clear-search-btn');
  const feedback = document.getElementById('search-results-feedback');

  if (clearBtn) clearBtn.style.display = query ? 'flex' : 'none';

  // Update active states on quick tags
  document.querySelectorAll('.quick-tag').forEach(tag => {
    const tagText = tag.textContent.toLowerCase();
    tag.classList.toggle('active', !!(query && tagText.includes(query)));
  });

  const allCards = document.querySelectorAll('.item-card, .pizza-card, .combo-card, .staff-pick-card, .kulhad-card, .bev-card, .dynamic-pos-dish');

  if (!query) {
    // Restore all cards and sections
    allCards.forEach(c => {
      c.style.display = '';
      c.style.borderColor = '';
      c.style.boxShadow = '';
    });
    document.querySelectorAll('.menu-section, .combos-section, .combo-category-block, .pizza-card-grid, .pizza-sub-title').forEach(s => {
      s.style.display = '';
    });
    if (feedback) {
      feedback.style.display = 'none';
      feedback.textContent = '';
    }
    return;
  }

  let matchCount = 0;
  let firstMatchEl = null;

  allCards.forEach(card => {
    const text = (card.textContent || '').toLowerCase();
    const isMatch = text.includes(query);
    if (isMatch) {
      card.style.display = '';
      card.style.borderColor = '#f5c842';
      card.style.boxShadow = '0 0 16px rgba(245, 200, 66, 0.45)';
      matchCount++;
      if (!firstMatchEl) firstMatchEl = card;
    } else {
      card.style.display = 'none';
      card.style.borderColor = '';
      card.style.boxShadow = '';
    }
  });

  // Manage visibility of parent blocks so headers only show if they have matching items
  document.querySelectorAll('.combo-category-block').forEach(block => {
    const hasVisible = Array.from(block.querySelectorAll('.combo-card')).some(c => c.style.display !== 'none');
    block.style.display = hasVisible ? 'block' : 'none';
  });

  document.querySelectorAll('.pizza-card-grid').forEach(grid => {
    const hasVisible = Array.from(grid.querySelectorAll('.pizza-card')).some(c => c.style.display !== 'none');
    grid.style.display = hasVisible ? 'flex' : 'none';
    const subTitle = grid.previousElementSibling;
    if (subTitle && subTitle.classList.contains('pizza-sub-title')) {
      subTitle.style.display = hasVisible ? 'block' : 'none';
    }
  });

  document.querySelectorAll('.menu-section').forEach(sec => {
    const hasVisible = Array.from(sec.querySelectorAll('.item-card, .pizza-card, .kulhad-card, .bev-card')).some(c => c.style.display !== 'none');
    sec.style.display = hasVisible ? 'block' : 'none';
  });

  const combosSec = document.getElementById('combos');
  if (combosSec) {
    const hasCombos = Array.from(combosSec.querySelectorAll('.combo-card, .staff-pick-card')).some(c => c.style.display !== 'none');
    combosSec.style.display = hasCombos ? 'block' : 'none';
  }

  if (feedback) {
    feedback.style.display = 'inline-flex';
    if (matchCount > 0) {
      feedback.innerHTML = `✨ Found <b>${matchCount}</b> pure-veg dishes for <span style="color:#f5c842">"${rawQuery}"</span>`;
      feedback.style.color = '#4ade80';
    } else {
      feedback.innerHTML = `🔍 No dishes found matching "${rawQuery}". Try typing <b>"Pizza"</b>, <b>"Burger"</b>, or <b>"Chai"</b>.`;
      feedback.style.color = '#f87171';
    }
  }

  // Smooth scroll to first match if not in viewport
  if (firstMatchEl) {
    const rect = firstMatchEl.getBoundingClientRect();
    if (rect.top < 0 || rect.top > window.innerHeight) {
      firstMatchEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
}

function quickTagSearch(tagName) {
  const input = document.getElementById('live-dish-search');
  if (!input) return;
  if (input.value.toLowerCase() === tagName.toLowerCase()) {
    clearLiveDishSearch();
  } else {
    input.value = tagName;
    handleLiveDishSearch(tagName);
    input.focus();
  }
}

function clearLiveDishSearch() {
  const input = document.getElementById('live-dish-search');
  if (input) {
    input.value = '';
    handleLiveDishSearch('');
  }
}

window.handleLiveDishSearch = handleLiveDishSearch;
window.quickTagSearch = quickTagSearch;
window.clearLiveDishSearch = clearLiveDishSearch;

// Real-time Theme Preview Bridge for Admin Multi-Device Studio
window.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'preview_theme_draft') {
    applyLiveTheme(event.data.payload);
  } else if (event.data && event.data.type === 'preview_theme_animation') {
    const payload = event.data.payload || {};
    if (payload.animation_mode) {
      if (!globalParticleEngine) {
        globalParticleEngine = new AtmosphereParticleEngine('ambient-canvas');
      }
      if (globalParticleEngine) {
        globalParticleEngine.setMode(payload.animation_mode);
      }
    }
    let animStyleEl = document.getElementById('custom-theme-animation-style');
    if (!animStyleEl) {
      animStyleEl = document.createElement('style');
      animStyleEl.id = 'custom-theme-animation-style';
      document.head.appendChild(animStyleEl);
    }
    animStyleEl.textContent = payload.custom_animation_code || '';
  }
});

// Auto-check for draft preview parameter ?theme_preview_draft=true
if (window.location.search.includes('theme_preview_draft=true')) {
  fetch('/api/theme/draft')
    .then(r => r.json())
    .then(data => {
      if (data && data.draft && data.draft.theme_json) {
        const config = typeof data.draft.theme_json === 'object' ? data.draft.theme_json : JSON.parse(data.draft.theme_json);
        if (data.draft.custom_css) {
          config.custom_css = data.draft.custom_css;
          config.css_enabled = data.draft.css_enabled !== false;
        }
        applyLiveTheme({ active_theme: 'custom', theme_config: config });
      }
    })
    .catch(() => { });
}

async function loadLiveShoutouts() {
  try {
    const res = await fetch('/api/theme/shoutouts');
    if (!res.ok) return;
    const data = await res.json();
    if (!data.success) return;

    const all = Array.isArray(data.shoutouts) ? data.shoutouts : [];
    const birthdays = all.filter(s => s.type === 'birthday' && s.is_active);
    const reviews = all.filter(s => s.type === 'review' && s.is_active);

    // 1. Birthday Spotlight Banner
    const birthdayBox = document.getElementById('live-birthday-spotlight');
    if (birthdayBox) {
      if (birthdays.length > 0) {
        const b = birthdays[0];
        birthdayBox.style.display = 'block';
        birthdayBox.innerHTML = `
          <div style="background:linear-gradient(135deg,rgba(236,72,153,0.18),rgba(245,200,66,0.14),rgba(14,41,24,0.92)); border:1.5px solid #f5c842; border-radius:14px; padding:12px 18px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px; box-shadow:0 8px 30px rgba(0,0,0,0.5)">
            <div style="display:flex; align-items:center; gap:12px">
              <span style="font-size:2rem">🎂</span>
              <div>
                <b style="color:#f5c842; font-size:1.05rem; display:block">🎉 Happy Birthday ${escapeHtml(b.person_name || 'Valued Guest')}!</b>
                <span style="color:#fdf8ee; font-size:0.82rem">${escapeHtml(b.message || 'Wishing you joyful celebrations & delicious sips at Townside Cafe!')}</span>
              </div>
            </div>
            <span class="badge" style="background:linear-gradient(135deg,#ec4899,#f59e0b); color:#fff; font-weight:800; font-size:0.75rem; padding:4px 12px; border-radius:20px">
              🎁 COMPLIMENTARY BIRTHDAY TREAT
            </span>
          </div>
        `;
      } else {
        birthdayBox.style.display = 'none';
      }
    }

    // 2. Customer Love Wall (Google 5-Star Reviews & Patron Testimonials)
    const loveSection = document.getElementById('customer-love-section');
    const loveGrid = document.getElementById('customer-love-grid');
    if (loveSection && loveGrid) {
      if (reviews.length > 0) {
        loveSection.style.display = 'block';
        loveGrid.innerHTML = reviews.map(t => {
          const ratingNum = Math.min(5, Math.max(1, parseInt(t.rating, 10) || 5));
          const stars = '★'.repeat(ratingNum) + '☆'.repeat(5 - ratingNum);
          const firstLetter = (t.person_name || 'G').trim().charAt(0).toUpperCase();
          const roleTitle = t.title || 'Verified Guest';
          return `
            <div class="card customer-review-card" style="background:linear-gradient(145deg, rgba(16,44,28,0.85), rgba(7,24,14,0.92)); border:1.2px solid rgba(245,200,66,0.3); border-radius:16px; padding:20px; display:flex; flex-direction:column; justify-content:space-between; box-shadow:0 12px 35px rgba(0,0,0,0.45); backdrop-filter:blur(8px); transition:transform 0.3s ease, border-color 0.3s ease">
              <div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px">
                  <span style="color:#f5c842; font-size:1.05rem; letter-spacing:2px">${stars}</span>
                  <span class="badge" style="background:rgba(245,200,66,0.14); border:1px solid rgba(245,200,66,0.3); color:#f5c842; font-size:0.68rem; padding:3px 9px; border-radius:20px; font-weight:700">★ Google 5-Star Review</span>
                </div>
                <p style="color:#fdf8ee; font-size:0.92rem; font-style:italic; line-height:1.6; margin:0 0 16px 0; font-family:'Georgia',serif">
                  "${escapeHtml(t.message || '')}"
                </p>
              </div>
              <div style="display:flex; align-items:center; gap:12px; border-top:1px solid rgba(245,200,66,0.15); padding-top:12px">
                <div style="width:40px; height:40px; border-radius:50%; background:linear-gradient(135deg,#f5c842,#1b5032); border:1.5px solid #f5c842; display:flex; align-items:center; justify-content:center; color:#0a2114; font-weight:800; font-size:1rem; flex-shrink:0; box-shadow:0 0 10px rgba(245,200,66,0.3)">
                  ${firstLetter}
                </div>
                <div style="overflow:hidden">
                  <b style="color:#f5c842; font-size:0.92rem; display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden">${escapeHtml(t.person_name)}</b>
                  <span style="color:#a3b899; font-size:0.75rem">${escapeHtml(roleTitle)} • Dalhousie Road</span>
                </div>
              </div>
            </div>
          `;
        }).join('');
      } else {
        loveSection.style.display = 'block';
      }
    }
  } catch (err) {
    console.debug('Shoutouts load note:', err);
  }
}

// ── CUSTOMER REVIEW & FEEDBACK MODAL LOGIC ──
let selectedReviewStar = 5;

function openCustomerReviewModal() {
  const modal = document.getElementById('modal-customer-review');
  if (modal) {
    modal.style.display = 'flex';
    setReviewStar(5);
    const feedback = document.getElementById('cr-feedback');
    if (feedback) feedback.style.display = 'none';
    document.getElementById('cr-name')?.focus();
  }
}

function closeCustomerReviewModal() {
  const modal = document.getElementById('modal-customer-review');
  if (modal) modal.style.display = 'none';
}

function setReviewStar(n) {
  selectedReviewStar = n;
  const ratingInput = document.getElementById('cr-rating');
  if (ratingInput) ratingInput.value = n;
  const stars = document.querySelectorAll('#cr-star-rating span');
  stars.forEach((s, idx) => {
    if (idx < n) {
      s.textContent = '★';
      s.style.color = '#f5c842';
    } else {
      s.textContent = '☆';
      s.style.color = '#718096';
    }
  });
}

async function submitCustomerReview(e) {
  e.preventDefault();
  const name = document.getElementById('cr-name')?.value.trim();
  const title = document.getElementById('cr-dish')?.value.trim() || 'Townside Guest';
  const rating = selectedReviewStar;
  const message = document.getElementById('cr-message')?.value.trim();
  const feedback = document.getElementById('cr-feedback');
  const btn = document.getElementById('btn-cr-submit');

  if (!name || !message) {
    if (feedback) {
      feedback.style.display = 'block';
      feedback.style.color = '#f87171';
      feedback.textContent = 'Please enter your name and review message.';
    }
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Publishing Your Review...';
  }

  try {
    const res = await fetch('/api/theme/shoutouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'review',
        person_name: name,
        title: title,
        message: message,
        rating: rating
      })
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Submission failed');

    if (feedback) {
      feedback.style.display = 'block';
      feedback.style.color = '#4ade80';
      feedback.innerHTML = '🎉 <b>Dhanyawad!</b> Aapka review submit ho gaya hai aur live display ho raha hai!';
    }

    // Refresh shoutouts wall
    await loadLiveShoutouts();

    setTimeout(() => {
      closeCustomerReviewModal();
      document.getElementById('form-customer-review')?.reset();
    }, 1800);
  } catch (err) {
    if (feedback) {
      feedback.style.display = 'block';
      feedback.style.color = '#f87171';
      feedback.textContent = 'Error: ' + err.message;
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '🌟 Publish Review & Win Treats';
    }
  }
}

// Window Exposures
window.openCustomerReviewModal = openCustomerReviewModal;
window.closeCustomerReviewModal = closeCustomerReviewModal;
window.setReviewStar = setReviewStar;
window.submitCustomerReview = submitCustomerReview;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    syncLiveOffers();
    syncLiveTheme();
    syncLiveMenuFromAPI();
    loadLiveShoutouts();
    initLiveMenuWebSocket();
  });
} else {
  syncLiveOffers();
  syncLiveTheme();
  syncLiveMenuFromAPI();
  loadLiveShoutouts();
  initLiveMenuWebSocket();
  try { applyPremiumCatIcons(); } catch (e) { console.warn(e); }
  setTimeout(() => { try { applyPremiumCatIcons(); } catch (e) {} }, 800);
}

// Universal tactile button click feedback & ripple animation
document.addEventListener('pointerdown', function (e) {
  const btn = e.target.closest('button, .nav-pill, .h3-cat-item, .food-obj, .btn-insta, .btn-location, .btn-share-review, .dock-btn, .scroll-top-btn, .add-btn, .cart-btn, .btn-checkout, .order-btn, .qty-btn, .btn-primary, .btn-outline, .search-chip, .tag-chip, [role="button"]');
  if (!btn) return;

  // Gentle haptic tick on touch devices
  if (navigator.vibrate) {
    try { navigator.vibrate(10); } catch (_) { }
  }

  // Create physical luminous ripple wave
  try {
    const rect = btn.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'btn-ripple';
    const diameter = Math.max(rect.width, rect.height) * 1.5;
    ripple.style.width = diameter + 'px';
    ripple.style.height = diameter + 'px';
    ripple.style.left = (e.clientX - rect.left - diameter / 2) + 'px';
    ripple.style.top = (e.clientY - rect.top - diameter / 2) + 'px';
    btn.appendChild(ripple);
    setTimeout(() => { ripple.remove(); }, 550);
  } catch (_) { }
}, { passive: true });

// Cross-tab media ducking listener (Townside Cafe Sound System)
try {
  if (typeof BroadcastChannel !== 'undefined') {
    const cafeDuckingBc = new BroadcastChannel('townside_media_ducking');
    cafeDuckingBc.onmessage = (ev) => {
      if (ev && ev.data) {
        const targetVol = Math.max(0, Math.min(1, (ev.data.volume || 10) / 100));
        document.querySelectorAll('audio, video').forEach(el => {
          try {
            if (ev.data.action === 'DUCK') {
              if (el._origVol === undefined) el._origVol = el.volume;
              el.volume = targetVol;
            } else if (ev.data.action === 'RESTORE') {
              el.volume = el._origVol !== undefined ? el._origVol : 1;
              delete el._origVol;
            }
          } catch (_) {}
        });
      }
    };
  }
} catch (_) {}
