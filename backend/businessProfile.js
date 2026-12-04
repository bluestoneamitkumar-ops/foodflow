'use strict';
/**
 * Business profile for WhatsApp auto-replies and AI prompts (Phase 4b).
 *
 * Everything here is read from the business's OWN settings and menu, so messages
 * and prompts never describe another business (they used to describe Townside's
 * pizzas, address and "Pure Vegetarian" rule for every business). A field the
 * business has not set up is left empty and the text built from it is skipped.
 */
const tenantDefaults = require('./tenantDefaults');

function safeAll(db, sql, ...args) {
  try { return db.prepare(sql).all(...args); } catch (_) { return []; }
}
function safeGet(db, sql, ...args) {
  try { return db.prepare(sql).get(...args); } catch (_) { return undefined; }
}

function moneyLabel(symbol, n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '';
  return `${symbol || '₹'}${Math.round(v)}`;
}

/**
 * @param {object} db better-sqlite3 handle
 * @param {string} cafeId
 * @param {object} settings result of getCafeSettings(cafeId)
 * @param {object} [opts] { menuUrl }
 */
function buildBusinessProfile(db, cafeId, settings = {}, opts = {}) {
  const cafe = safeGet(db, 'SELECT * FROM cafes WHERE id = ?', cafeId) || {};
  const name = String(settings.cafe_name || cafe.name || 'Our Cafe').trim();
  const foodType = String(settings.cafe_food_type || '').trim();
  const city = String(cafe.city || '').trim();
  const address = String(settings.cafe_address || cafe.address || '').trim();
  const currency = settings.currency_symbol || settings.cafe_currency || cafe.currency || '₹';

  // Categories that actually have available items, biggest first.
  const categories = safeAll(db, `
    SELECT c.name AS name, c.icon AS icon, COUNT(m.id) AS items
    FROM categories c JOIN menu_items m ON m.category_id = c.id AND m.cafe_id = c.cafe_id
    WHERE c.cafe_id = ? AND COALESCE(c.active, 1) = 1 AND COALESCE(m.available, 1) = 1
    GROUP BY c.id ORDER BY items DESC, c.sort_order ASC LIMIT 6`, cafeId)
    .map(r => ({ name: String(r.name || '').trim(), icon: String(r.icon || '').trim(), items: r.items }))
    .filter(r => r.name);

  // Featured items first, then best sellers of the last 30 days, then menu order.
  const topItems = safeAll(db, `
    SELECT m.name AS name, m.price AS price, m.veg AS veg,
           COALESCE((SELECT SUM(oi.qty) FROM order_items oi JOIN orders o ON o.id = oi.order_id
                     WHERE oi.menu_item_id = m.id AND o.cafe_id = m.cafe_id
                       AND o.created_at >= datetime('now', '-30 days')), 0) AS sold
    FROM menu_items m
    WHERE m.cafe_id = ? AND COALESCE(m.available, 1) = 1
    ORDER BY COALESCE(m.featured, 0) DESC, sold DESC, m.sort_order ASC, m.id ASC LIMIT 6`, cafeId);
  const items = (topItems.length ? topItems : safeAll(db,
    `SELECT name, price, veg FROM menu_items WHERE cafe_id = ? AND COALESCE(available, 1) = 1
     ORDER BY COALESCE(featured, 0) DESC, sort_order ASC, id ASC LIMIT 6`, cafeId))
    .map(r => ({ name: String(r.name || '').trim(), price: Number(r.price) || 0, veg: r.veg }))
    .filter(r => r.name);

  const offers = safeAll(db, `
    SELECT name, code, offer_price, COALESCE(customer_savings_pct, 0) AS pct
    FROM combo_offers WHERE cafe_id = ? AND is_active = 1 ORDER BY id DESC LIMIT 4`, cafeId)
    .map(o => ({ name: String(o.name || '').trim(), code: String(o.code || '').trim(), price: Number(o.offer_price) || 0, pct: Math.round(Number(o.pct) || 0) }))
    .filter(o => o.name);

  const menuCount = (safeGet(db, 'SELECT COUNT(*) AS c FROM menu_items WHERE cafe_id = ? AND COALESCE(available, 1) = 1', cafeId) || {}).c || 0;
  const nonVegCount = (safeGet(db, 'SELECT COUNT(*) AS c FROM menu_items WHERE cafe_id = ? AND COALESCE(available, 1) = 1 AND veg = 0', cafeId) || {}).c || 0;

  return {
    cafeId,
    name,
    foodType,
    // "Pure veg" only when the business says so AND its menu has no non-veg item.
    pureVeg: tenantDefaults.isPureVeg(foodType) && nonVegCount === 0,
    city,
    address,
    currency,
    menuUrl: String(opts.menuUrl || settings.whatsapp_menu_url || '').trim(),
    reviewUrl: String(settings.google_review_url || '').trim(),
    categories,
    items,
    offers,
    menuCount,
  };
}

/** "🍕 Pizza\n🍔 Burgers" — the business's own biggest menu sections. */
function menuHighlights(profile, max = 4) {
  return profile.categories.slice(0, max).map(c => `${c.icon || '•'} ${c.name}`).join('\n');
}

function offersText(profile) {
  return profile.offers.map(o => {
    const bits = [`🎁 ${o.name}`];
    const price = moneyLabel(profile.currency, o.price);
    if (price) bits.push(`@ ${price}`);
    if (o.code) bits.push(`(Code: ${o.code})`);
    return bits.join(' ');
  }).join('\n');
}

/** Replace {name} {cafe} {menu} {address} {menu_highlights} {offers} {review_link} in a message. */
function renderPlaceholders(text, profile, extras = {}) {
  const map = {
    name: extras.keepName ? '{name}' : (extras.customerName || 'there'),
    cafe: profile.name,
    menu: profile.menuUrl,
    address: profile.address,
    menu_highlights: menuHighlights(profile),
    offers: offersText(profile),
    review_link: profile.reviewUrl,
  };
  const re = /\{(name|cafe|menu|address|menu_highlights|offers|review_link)\}/gi;
  return String(text || '')
    .split('\n')
    .map(line => {
      const keys = [...line.matchAll(re)].map(m => m[1].toLowerCase());
      if (!keys.length) return line;
      // A line whose placeholders are all empty (e.g. "📍 {address}" with no address) is left out.
      if (keys.every(k => !map[k])) return null;
      return line.replace(re, (_, k) => map[k.toLowerCase()] || '');
    })
    .filter(line => line !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Starter auto-replies for a NEW business. They hold placeholders, so each reply is
 * built from the business's live menu, offers and settings when it is sent.
 */
function defaultAutoReplies() {
  return [
    { keyword: 'hi', match_type: 'starts_with', response: '👋 Namaste! Welcome to *{cafe}*\n\nReply with:\n📋 *MENU* — our menu\n🎁 *OFFERS* — current offers\n\n📍 {address}' },
    { keyword: 'menu', match_type: 'contains', response: '📋 *{cafe} — Menu*\n\n{menu_highlights}\n\n👉 *View full menu:* {menu}' },
    { keyword: 'offer', match_type: 'contains', response: '🔥 *Offers at {cafe}*\n\n{offers}\n\n👉 *Order / view menu:* {menu}' },
  ];
}

/** Starter message templates for a NEW business (no invented discounts or codes). */
function defaultTemplates() {
  return [
    { name: 'Menu Share', category: 'menu', icon: '📋', body: '📋 *{cafe} — Menu*\n\nHi {name}! Here is what we serve:\n{menu_highlights}\n\n👉 {menu}' },
    { name: 'Current Offers', category: 'offer', icon: '🎁', body: '🎁 *Offers at {cafe}*\n\nHi {name}!\n{offers}\n\n👉 {menu}' },
    { name: 'Thank You', category: 'greeting', icon: '🙏', body: '🙏 Thank you for visiting *{cafe}*, {name}! We hope to see you again soon.\n\n👉 {menu}' },
    { name: 'Feedback Request', category: 'feedback', icon: '⭐', body: '⭐ Hi {name}, how was your experience at *{cafe}*?\nReply with 1–5 stars, or leave a review:\n{review_link}' },
  ];
}

/** One paragraph describing the business for an AI prompt. Only facts the business set. */
function describeForAI(profile) {
  const lines = [`- Name: ${profile.name}`];
  if (profile.foodType) lines.push(`- Food type: ${profile.foodType}`);
  if (profile.address || profile.city) lines.push(`- Location: ${[profile.address, profile.city].filter(Boolean).join(', ')}`);
  if (profile.categories.length) lines.push(`- Menu sections: ${profile.categories.map(c => c.name).join(', ')}`);
  if (profile.items.length) lines.push(`- Popular items: ${profile.items.map(i => i.name).join(', ')}`);
  if (profile.menuUrl) lines.push(`- Digital menu: ${profile.menuUrl}`);
  return lines.join('\n');
}

/** The dietary rule for AI combo/offer generation, from the business's own food type and menu. */
function dietRule(profile) {
  return profile.pureVeg
    ? 'Pure Vegetarian only: use only vegetarian items.'
    : 'Use only dishes that are on this business\'s menu above.';
}

module.exports = {
  buildBusinessProfile,
  menuHighlights,
  offersText,
  renderPlaceholders,
  defaultAutoReplies,
  defaultTemplates,
  describeForAI,
  dietRule,
};
