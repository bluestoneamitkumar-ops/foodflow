const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(path.join(__dirname, 'cafe.db'));

const greeting = 'Shubh Deepavali from Townside Cafe! Celebrate with Artisan Pizzas, Sparkling Drinks & Festival Combos!';
const festiveBadge = 'DIWALI SPECIAL';

const themeConfig = {
  themeName: 'Royal Diwali & Dhanteras Festival',
  active_festival: 'Royal Diwali & Dhanteras Festival',
  festive_badge: festiveBadge,
  badge_text: festiveBadge,
  palette: {
    bg_dark: '#061a10',
    bg_mid: '#0e2b1b',
    bg_light: '#143c26',
    gold: '#f5c842',
    accent: '#f5c842',
    card_bg: 'rgba(10, 31, 18, 0.85)',
    card_border: 'rgba(245, 200, 66, 0.28)',
    text: '#fdf6e3',
    bg_gradient: 'linear-gradient(180deg, #05140c 0%, #0a2416 35%, #05140c 100%)'
  },
  circle_style: {
    border_color: '#f5c842',
    border_width: '2.5px',
    glow: '24px',
    style_preset: 'golden_glow'
  },
  animation_mode: 'golden_lanterns',
  announcement: {
    text: greeting,
    active: true,
    badge: festiveBadge,
    tag: festiveBadge,
    animation: 'marquee_shimmer'
  }
};

db.prepare(`
  UPDATE settings SET
    active_theme = 'custom',
    theme_greeting = ?,
    theme_banner_active = 1,
    theme_banner_text = ?,
    theme_config = ?,
    updated_at = CURRENT_TIMESTAMP
  WHERE id = 1
`).run(greeting, greeting, JSON.stringify(themeConfig));

console.log('Successfully updated settings with pristine emerald & gold theme and clean greetings!');

