'use strict';
/**
 * Tenant branding defaults (Phase 4b).
 *
 * The platform used to fall back to Townside Cafe's own branding (logo.png,
 * "Sip · Bite · Vibe", "100% Pure Vegetarian") whenever a business had not filled
 * a field in. Every business except Townside now gets NEUTRAL defaults: an empty
 * tagline and food type, and no logo (the UI shows the business's initials instead).
 *
 * Townside keeps exactly what it showed before: its legacy values are used as its
 * own fallback, so nothing changes for the first business and nothing is written
 * to its database row.
 */

const PRIMARY_CAFE_ID = 'townside';

const LEGACY_PRIMARY_BRANDING = Object.freeze({
  tagline: 'Sip · Bite · Vibe',
  food_type: '100% Pure Vegetarian',
  logo: '/logo.png',
});

const NEUTRAL_BRANDING = Object.freeze({
  tagline: '',
  food_type: '',
  logo: '',
});

// Values that only ever came from the old Townside fallback. When another
// business has one of these stored (because it was created before Phase 4b),
// it is treated as "not set".
const LEGACY_LOGO_VALUES = new Set(['/logo.png', 'logo.png', './logo.png', '/app/images/logo.png', 'app/images/logo.png', 'images/logo.png']);
const LEGACY_TAGLINE_VALUES = new Set(['Sip · Bite · Vibe', 'Sip · Bite · Vibe | 100% Pure Vegetarian']);

function isPrimary(cafeId) {
  return String(cafeId || '') === PRIMARY_CAFE_ID;
}

function brandDefaults(cafeId) {
  return isPrimary(cafeId) ? LEGACY_PRIMARY_BRANDING : NEUTRAL_BRANDING;
}

function clean(v) {
  return typeof v === 'string' ? v.trim() : (v == null ? '' : String(v).trim());
}

/** First non-empty candidate that is not a leftover Townside default for this business. */
function pick(cafeId, field, candidates) {
  for (const c of candidates) {
    const v = clean(c);
    if (!v) continue;
    if (!isPrimary(cafeId)) {
      if (field === 'logo' && LEGACY_LOGO_VALUES.has(v)) continue;
      if (field === 'tagline' && LEGACY_TAGLINE_VALUES.has(v)) continue;
    }
    return v;
  }
  return brandDefaults(cafeId)[field];
}

const resolveLogo = (cafeId, ...candidates) => pick(cafeId, 'logo', candidates);
const resolveTagline = (cafeId, ...candidates) => pick(cafeId, 'tagline', candidates);
const resolveFoodType = (cafeId, ...candidates) => pick(cafeId, 'food_type', candidates);

function initials(name) {
  const words = clean(name).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const letters = words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[1][0];
  return letters.toUpperCase();
}

function safeColor(c) {
  const v = clean(c);
  return /^#[0-9a-fA-F]{3,8}$/.test(v) ? v : '#10b981';
}

/** A small SVG badge with the business's initials, as a data URI (no file, no network). */
function initialsLogoDataUri(name, color) {
  const text = initials(name).replace(/[<>&"']/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">` +
    `<circle cx="64" cy="64" r="64" fill="${safeColor(color)}"/>` +
    `<text x="64" y="64" dy=".35em" text-anchor="middle" font-family="Inter,Segoe UI,Arial,sans-serif" font-size="52" font-weight="700" fill="#ffffff">${text}</text>` +
    `</svg>`;
  return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}

/** True when the food type says the business serves only vegetarian food. */
function isPureVeg(foodType) {
  const f = clean(foodType).toLowerCase();
  return /(pure\s*veg|100%\s*veg|vegetarian only|only vegetarian)/.test(f) && !/non[-\s]?veg/.test(f);
}

module.exports = {
  PRIMARY_CAFE_ID,
  LEGACY_PRIMARY_BRANDING,
  NEUTRAL_BRANDING,
  isPrimary,
  brandDefaults,
  resolveLogo,
  resolveTagline,
  resolveFoodType,
  initials,
  initialsLogoDataUri,
  isPureVeg,
};
