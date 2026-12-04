/**
 * Townside Cafe Dynamic Festival Engine & Gemini AI Auto-Sync
 * Automatically detects current/upcoming Indian festivals, seasons, and celebrations.
 * Generates custom palettes, festive badges, 60fps particles, and banners.
 * Dynamically features cafe name (Townside Cafe) in all copy and AI prompts.
 */

const CALENDAR_FESTIVALS = [
  {
    id: 'diwali',
    name: 'Royal Diwali & Dhanteras Festival',
    badge: 'DIWALI DHAMAKA',
    tag: 'Diwali Special',
    match: (m, d) => (m === 10 && d >= 18) || (m === 11 && d <= 18),
    greetingGen: (name) => `Shubh Deepavali from ${name}! Celebrate with Fresh Pizzas, Sparkling Drinks & Festival Combos!`,
    preset: 'diwali',
    palette: { start: '#061a10', mid: '#0e2b1b', end: '#04120a', gold: '#f5c842', angle: '135deg' },
    border: { width: '3px', glow: '26px', color: '#f5c842' },
    particle_mode: 'golden_lanterns',
    animation: '@keyframes diyaWarmth { 0%, 100% { filter: drop-shadow(0 0 10px #f5c842); } 50% { filter: drop-shadow(0 0 24px #ea580c); } } .food-circle img { animation: diyaWarmth 3s ease-in-out infinite; }'
  },
  {
    id: 'winter_christmas',
    name: 'Winter Carnival & Christmas Celebration',
    badge: 'WINTER CARNIVAL',
    tag: 'Christmas Special',
    match: (m, d) => m === 12,
    greetingGen: (name) => `Merry Christmas & Happy Holidays from ${name}! Warm yourself with Signature Hot Coffee & Sizzlers!`,
    preset: 'winter',
    palette: { start: '#061a29', mid: '#0b3252', end: '#03101c', gold: '#7dd3fc', angle: '180deg' },
    border: { width: '2.5px', glow: '20px', color: '#7dd3fc' },
    particle_mode: 'snowfall',
    animation: '@keyframes winterFrostGlow { 0%, 100% { box-shadow: 0 0 15px rgba(125,211,252,0.4); } 50% { box-shadow: 0 0 30px rgba(125,211,252,0.85); } } .food-img-wrap { animation: winterFrostGlow 3s ease-in-out infinite; }'
  },
  {
    id: 'new_year',
    name: 'Grand New Year Gala 2027',
    badge: 'NEW YEAR BASH',
    tag: 'New Year Special',
    match: (m, d) => m === 1 && d <= 5,
    greetingGen: (name) => `Welcome 2027 from ${name}! New Year Celebrations live with Special Feast Combos & Drinks!`,
    preset: 'cyber',
    palette: { start: '#170b2e', mid: '#311463', end: '#0a0414', gold: '#c084fc', angle: '135deg' },
    border: { width: '3.5px', glow: '32px', color: '#c084fc' },
    particle_mode: 'fireworks',
    animation: '@keyframes newYearGala { 0% { filter: hue-rotate(0deg); } 100% { filter: hue-rotate(360deg); } } .nav-brand-img { animation: newYearGala 8s linear infinite; }'
  },
  {
    id: 'lohri_sankranti',
    name: 'Lohri Bonfire & Makar Sankranti',
    badge: 'LOHRI BONFIRE',
    tag: 'Lohri Special',
    match: (m, d) => m === 1 && d >= 10 && d <= 18,
    greetingGen: (name) => `Happy Lohri & Makar Sankranti from ${name}! Enjoy hot crispy toasties, garlic bread & kulhad chai!`,
    preset: 'diwali',
    palette: { start: '#331000', mid: '#5e1b00', end: '#1a0800', gold: '#fb923c', angle: '135deg' },
    border: { width: '3px', glow: '24px', color: '#fb923c' },
    particle_mode: 'bonfire_sparks',
    animation: '@keyframes sparkRise { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(1.3); } } .food-circle img { animation: sparkRise 2s ease-in-out infinite; }'
  },
  {
    id: 'republic_day',
    name: 'Republic Day Tricolor Pride',
    badge: 'REPUBLIC DAY',
    tag: 'Tricolor Special',
    match: (m, d) => m === 1 && d >= 22 && d <= 28,
    greetingGen: (name) => `Happy Republic Day from ${name}! Celebrate the spirit of India with Special Tricolor Combos!`,
    preset: 'classic',
    palette: { start: '#2b1000', mid: '#0b2915', end: '#05130b', gold: '#f59e0b', angle: '135deg' },
    border: { width: '3.5px', glow: '28px', color: '#f59e0b' },
    particle_mode: 'fireworks',
    animation: '@keyframes tricolorPulse { 0% { filter: drop-shadow(0 0 10px #f97316); } 50% { filter: drop-shadow(0 0 16px #ffffff); } 100% { filter: drop-shadow(0 0 10px #22c55e); } } .food-circle img { animation: tricolorPulse 4s ease-in-out infinite; }'
  },
  {
    id: 'valentine',
    name: 'Valentine Season of Love & Romance',
    badge: 'VALENTINE TREAT',
    tag: 'Couple Special',
    match: (m, d) => m === 2 && d >= 7 && d <= 16,
    greetingGen: (name) => `Season of Love at ${name}! Treat your special one with Strawberry Shakes, Pasta & Dessert Combos!`,
    preset: 'holi',
    palette: { start: '#2e0819', mid: '#5c092d', end: '#16020c', gold: '#f472b6', angle: '135deg' },
    border: { width: '2.5px', glow: '22px', color: '#f472b6' },
    particle_mode: 'rose_petals',
    animation: '@keyframes romanticPulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.03); } } .food-img-wrap { animation: romanticPulse 3s ease-in-out infinite; }'
  },
  {
    id: 'holi',
    name: 'Rangotsav Holi Festival of Colors',
    badge: 'RANGOTSAV HOLI',
    tag: 'Holi Dhamaka',
    match: (m, d) => m === 3,
    greetingGen: (name) => `Bura Na Mano Holi Hai at ${name}! Cool Thandai, Thick Shakes & Colorful Treats are live!`,
    preset: 'holi',
    palette: { start: '#2e0827', mid: '#5c093a', end: '#160213', gold: '#f472b6', angle: '135deg' },
    border: { width: '3px', glow: '26px', color: '#f472b6' },
    particle_mode: 'gulal',
    animation: '@keyframes holiSplash { 0%, 100% { filter: drop-shadow(0 0 10px #f472b6); } 50% { filter: drop-shadow(0 0 25px #38bdf8); } } .food-circle img { animation: holiSplash 3s ease-in-out infinite; }'
  },
  {
    id: 'summer_coolers',
    name: 'Summer Coolers & Mocktails Fest',
    badge: 'SUMMER CHILLERS',
    tag: 'Chillers Special',
    match: (m, d) => m === 5 || m === 6,
    greetingGen: (name) => `Beat the Heat at ${name}! Refreshing Mojitos, Thick Shakes & Chilled Cold Coffee at special prices!`,
    preset: 'winter',
    palette: { start: '#042426', mid: '#0a4247', end: '#021617', gold: '#2dd4bf', angle: '135deg' },
    border: { width: '2.5px', glow: '20px', color: '#2dd4bf' },
    particle_mode: 'bokeh',
    animation: '@keyframes chillWave { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(1.2); } } .nav-brand-img { animation: chillWave 4s ease-in-out infinite; }'
  },
  {
    id: 'monsoon_chai',
    name: 'Monsoon Rimjhim & Kulhad Chai',
    badge: 'RIMJHIM CHAI FEST',
    tag: 'Monsoon Special',
    match: (m, d) => m === 7 || (m === 8 && d < 10),
    greetingGen: (name) => `Monsoon Bliss at ${name}! Steaming Kulhad Chai, Hot Crispy Fries & Grilled Sandwiches!`,
    preset: 'classic',
    palette: { start: '#071a10', mid: '#113a23', end: '#05130b', gold: '#f5c842', angle: '135deg' },
    border: { width: '2.5px', glow: '20px', color: '#f5c842' },
    particle_mode: 'steam',
    animation: '@keyframes steamAroma { 0%, 100% { filter: drop-shadow(0 0 8px #f5c842); } 50% { filter: drop-shadow(0 0 22px #eab308); } } .food-circle img { animation: steamAroma 3s ease-in-out infinite; }'
  },
  {
    id: 'independence',
    name: 'Independence Day Tricolor Pride',
    badge: 'AZADI UTSAV',
    tag: 'Tricolor Special',
    match: (m, d) => m === 8 && d >= 10 && d <= 18,
    greetingGen: (name) => `Happy Independence Day from ${name}! Celebrate Azadi with 15% OFF on Special Tri-color combos!`,
    preset: 'classic',
    palette: { start: '#2b1000', mid: '#0b2915', end: '#05130b', gold: '#f59e0b', angle: '135deg' },
    border: { width: '3.5px', glow: '28px', color: '#f59e0b' },
    particle_mode: 'fireworks',
    animation: '@keyframes tricolorPulse { 0% { filter: drop-shadow(0 0 10px #f97316); } 50% { filter: drop-shadow(0 0 16px #ffffff); } 100% { filter: drop-shadow(0 0 10px #22c55e); } } .food-circle img { animation: tricolorPulse 4s ease-in-out infinite; }'
  },
  {
    id: 'navratri_dussehra',
    name: 'Navratri & Dussehra Festive Season',
    badge: 'SHUBH NAVRATRI',
    tag: 'Navratri Feast',
    match: (m, d) => m === 9 || (m === 10 && d < 18),
    greetingGen: (name, p = {}) => `Shubh Navratri from ${name}! ${p.pureVeg ? '100% Pure Vegetarian Feasts' : 'Festive Feasts'}, Combos & Shakes!`,
    preset: 'diwali',
    palette: { start: '#2e0827', mid: '#5c093a', end: '#160213', gold: '#fbbf24', angle: '135deg' },
    border: { width: '3px', glow: '24px', color: '#fbbf24' },
    particle_mode: 'golden_lanterns',
    animation: '@keyframes navratriGlow { 0%, 100% { filter: brightness(1); } 50% { filter: brightness(1.25); } } .food-circle img { animation: navratriGlow 3s ease-in-out infinite; }'
  },
  {
    id: 'classic_emerald',
    name: 'Signature Classic Emerald',
    badge: 'SIGNATURE DELIGHT',
    tag: '✦ Everyday Feast',
    match: () => true,
    greetingGen: (name, p = {}) => `✦ Welcome to ${name}! ${p.pureVeg ? '100% Pure Vegetarian Delights' : 'Fresh Food'} & Great Vibes! ✦`,
    preset: 'classic',
    palette: { start: '#071a10', mid: '#113a23', end: '#05130b', gold: '#f5c842', angle: '135deg' },
    border: { width: '2.5px', glow: '20px', color: '#f5c842' },
    particle_mode: 'bokeh',
    animation: '@keyframes classicShimmer { 0%, 100% { box-shadow: 0 0 15px rgba(245,200,66,0.35); } 50% { box-shadow: 0 0 28px rgba(245,200,66,0.7); } } .food-img-wrap { animation: classicShimmer 3.5s ease-in-out infinite; }'
  }
];

const { getCafeSettings, updateCafeSettings, getActiveCafeId } = require('./database');
const tenantDefaults = require('./tenantDefaults');

class FestivalEngine {
  constructor(db, geminiService) {
    this.db = db;
    this.geminiService = geminiService;
  }

  getCafeName() {
    try {
      const s = getCafeSettings(getActiveCafeId('townside'));
      return (s?.cafe_name || 'Our Cafe').trim();
    } catch (_) {
      return 'Our Cafe';
    }
  }

  /** Food type and city of the signed-in business, for greetings and AI prompts. */
  getCafeProfile() {
    try {
      const s = getCafeSettings(getActiveCafeId('townside')) || {};
      const foodType = String(s.cafe_food_type || '').trim();
      let city = '';
      try { city = (this.db.prepare('SELECT city FROM cafes WHERE id = ?').get(s.cafe_id) || {}).city || ''; } catch (_) {}
      return { foodType, pureVeg: tenantDefaults.isPureVeg(foodType), city: String(city).trim() };
    } catch (_) {
      return { foodType: '', pureVeg: false, city: '' };
    }
  }

  /**
   * Determine matching festival from calendar heuristic with dynamic Cafe Name
   */
  getCalendarFestival(date = new Date()) {
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const cafeName = this.getCafeName();

    let matched = CALENDAR_FESTIVALS[CALENDAR_FESTIVALS.length - 1];
    for (const fest of CALENDAR_FESTIVALS) {
      if (typeof fest.match === 'function') {
        if (fest.match(month, day)) {
          matched = fest;
          break;
        }
      }
    }

    const cloned = JSON.parse(JSON.stringify(matched));
    if (typeof matched.greetingGen === 'function') {
      cloned.greeting = matched.greetingGen(cafeName, this.getCafeProfile());
    } else {
      cloned.greeting = `✦ Welcome to ${cafeName}! ✦`;
    }
    return cloned;
  }

  /**
   * Detect festival dynamically using Google Gemini AI, with fallback to Calendar Heuristic
   */
  async detectFestival(date = new Date()) {
    const fallback = this.getCalendarFestival(date);
    const dateStr = date.toISOString().split('T')[0];
    const cafeName = this.getCafeName();
    const profile = this.getCafeProfile();

    // Check if Gemini is configured
    const s = getCafeSettings(getActiveCafeId('townside'));
    if (!s || !s.gemini_api_key || !s.gemini_api_key.trim()) {
      return {
        source: 'calendar_heuristic',
        festival: fallback,
        cafe_name: cafeName,
        date: dateStr
      };
    }

    try {
      const prompt = `Today's date is ${dateStr}.
You are an expert Indian cafe festival, celebration and cultural marketing intelligence engine for '${cafeName}' (${[profile.foodType || 'food business', profile.city || 'India'].join(' in ')}).
Identify what active or upcoming festival, cultural occasion, national holiday, or seasonal event applies right now or in the next 3 days.

CRITICAL REQUIREMENT:
The cafe name is '${cafeName}'. You MUST prominently include the exact cafe name '${cafeName}' in the greeting announcement line (e.g. 'Shubh Deepavali from ${cafeName}! Celebrate with Fresh Pizzas, Sparkling Drinks & Festival Combos!').

Return ONLY a valid JSON object matching this schema:
{
  "name": "Festival Name",
  "badge": "EXACT SHORT BADGE (Max 20 chars, e.g. DIWALI DHAMAKA or WINTER SPECIAL)",
  "tag": "Short Tag e.g. Diwali Special",
  "greeting": "Energetic welcome banner message specifically featuring '${cafeName}', the festival, and signature cafe dishes (Max 120 chars)",
  "preset": "diwali" | "winter" | "holi" | "cyber" | "classic",
  "palette": {
    "start": "#hexColor (dark deep background)",
    "mid": "#hexColor (vibrant mid-tone)",
    "end": "#hexColor (deep shadow tone)",
    "gold": "#hexColor (metallic accent)",
    "angle": "135deg" | "180deg" | "90deg" | "radial"
  },
  "border": {
    "width": "2.5px" | "3.5px" | "5px",
    "glow": "15px" | "24px" | "32px",
    "color": "#hexColor"
  },
  "particle_mode": "golden_lanterns" | "bokeh" | "snowfall" | "rose_petals" | "steam" | "bonfire_sparks" | "fireworks" | "gulal",
  "custom_animation": "/* CSS Keyframe Animation snippet */"
}`;

      let timerId = null;
      const aiRes = await Promise.race([
        this.geminiService.generateJSON({
          prompt,
          systemInstruction: `You are an automated festival intelligence engine for '${cafeName}'. Output strictly pure JSON. Always include '${cafeName}' in greetings. STRICT RULE: NEVER output cartoon emojis or unicode pictographs. Use pure luxury text only.`,
          temperature: 0.2
        }),
        new Promise((_, reject) => {
          timerId = setTimeout(() => reject(new Error('Gemini festival detection timed out (2.8s)')), 2800);
        })
      ]).finally(() => {
        if (timerId) clearTimeout(timerId);
      });

      if (aiRes && aiRes.name && aiRes.badge) {
        let greeting = aiRes.greeting || fallback.greeting;
        if (!greeting.includes(cafeName)) {
          greeting = `${aiRes.name} at ${cafeName}! ${greeting}`;
        }
        return {
          source: 'gemini_ai',
          festival: {
            id: (aiRes.name || '').toLowerCase().replace(/[^a-z0-9]/g, '_').slice(0, 20),
            name: aiRes.name,
            badge: aiRes.badge || fallback.badge,
            tag: aiRes.tag || fallback.tag,
            greeting: greeting,
            preset: aiRes.preset || fallback.preset,
            palette: aiRes.palette || fallback.palette,
            border: aiRes.border || fallback.border,
            particle_mode: aiRes.particle_mode || fallback.particle_mode,
            animation: aiRes.custom_animation || fallback.animation
          },
          cafe_name: cafeName,
          date: dateStr
        };
      }
    } catch (err) {
      console.warn('Gemini detectFestival error, falling back to calendar:', err.message);
    }

    return {
      source: 'calendar_heuristic',
      festival: fallback,
      cafe_name: cafeName,
      date: dateStr
    };
  }

  /**
   * Generate custom theme from custom prompt using Gemini
   */
  async generateCustomFestivalTheme(festivalQuery) {
    const cafeName = this.getCafeName();
    const s = getCafeSettings(getActiveCafeId('townside'));
    if (!s || !s.gemini_api_key || !s.gemini_api_key.trim()) {
      const match = CALENDAR_FESTIVALS.find(f => f.name.toLowerCase().includes(festivalQuery.toLowerCase()) || f.id.includes(festivalQuery.toLowerCase())) || CALENDAR_FESTIVALS[0];
      const cloned = JSON.parse(JSON.stringify(match));
      if (typeof match.greetingGen === 'function') {
        cloned.greeting = match.greetingGen(cafeName);
      }
      return { source: 'calendar_match', festival: cloned, cafe_name: cafeName };
    }

    try {
      const prompt = `Design a high-end, luxury visual digital menu theme for '${cafeName}' for the festival/occasion: "${festivalQuery}".
Create a stunning festive atmosphere, 24K gold accents, glowing rings, announcement bar greeting, badge, and particle effects.

CRITICAL REQUIREMENT:
The cafe name is '${cafeName}'. You MUST prominently include the brand name '${cafeName}' in the greeting announcement line.

Return ONLY a valid JSON object matching this schema:
{
  "name": "${festivalQuery} Celebration",
  "badge": "FESTIVE BADGE",
  "tag": "Special Celebration Tag",
  "greeting": "Luxury festive announcement message for digital menu header ribbon prominently mentioning '${cafeName}'",
  "preset": "diwali" | "winter" | "holi" | "cyber" | "classic",
  "palette": {
    "start": "#hexColor (dark ambient)",
    "mid": "#hexColor (rich tone)",
    "end": "#hexColor (dark finish)",
    "gold": "#hexColor (accent)",
    "angle": "135deg"
  },
  "border": {
    "width": "3px",
    "glow": "24px",
    "color": "#hexColor"
  },
  "particle_mode": "golden_lanterns" | "bokeh" | "snowfall" | "rose_petals" | "steam" | "bonfire_sparks" | "fireworks" | "gulal",
  "custom_animation": "/* CSS Keyframe Animation */"
}`;

      const aiRes = await this.geminiService.generateJSON({
        prompt,
        systemInstruction: `You are an elite hospitality designer creating digital menu themes for '${cafeName}'. Output strictly valid JSON. STRICT RULE: NEVER output cartoon emojis or emoji symbols. Use pure luxury text.`,
        temperature: 0.3
      });

      if (aiRes && aiRes.name) {
        let greeting = aiRes.greeting || `✦ Celebration at ${cafeName}! ✦`;
        if (!greeting.includes(cafeName)) {
          greeting = `✦ Celebration at ${cafeName}! ${greeting}`;
        }
        aiRes.greeting = greeting;
        return { source: 'gemini_ai', festival: aiRes, cafe_name: cafeName };
      }
    } catch (err) {
      console.warn('Gemini generateCustomFestivalTheme error:', err.message);
    }

    const fallback = this.getCalendarFestival();
    return { source: 'calendar_fallback', festival: fallback, cafe_name: cafeName };
  }

  /**
   * Auto-Sync check executed on schedule or trigger
   */
  async runAutoSync(broadcastFn, overrides = {}) {
    try {
      const cafeId = overrides.cafeId || getActiveCafeId('townside');
      const s = getCafeSettings(cafeId);
      if (!s) {
        return { synced: false, reason: 'Settings not found' };
      }

      // If auto_festival_sync is disabled by owner and not forced, respect owner's choice
      if (!overrides.force && s.auto_festival_sync === 0) {
        return { synced: false, reason: 'Auto festival sync is turned off by user' };
      }

      const detected = await this.detectFestival();
      const f = detected.festival;
      if (overrides.custom_badge && overrides.custom_badge.trim()) {
        f.badge = overrides.custom_badge.trim();
      }
      if (overrides.custom_greeting && overrides.custom_greeting.trim()) {
        f.greeting = overrides.custom_greeting.trim();
      }
      // Guarantee zero 'Artisan' per user requirement
      f.greeting = (f.greeting || `✦ Welcome to ${s.cafe_name || 'our cafe'}! ✦`)
        .replace(/artisan\s*pizzas?/gi, 'Fresh Pizzas')
        .replace(/artisan\s*/gi, '');

      let currentConfig = {};
      try {
        if (s.theme_config) currentConfig = JSON.parse(s.theme_config);
      } catch (_) { }

      const pal = f.palette || { start: '#071a10', mid: '#113a23', end: '#05130b', gold: '#f5c842', angle: '135deg' };
      let gradStr = '';
      if (pal.angle === 'radial') {
        gradStr = `radial-gradient(circle at center, ${pal.mid} 0%, ${pal.start} 55%, ${pal.end} 100%)`;
      } else {
        gradStr = `linear-gradient(${pal.angle || '135deg'}, ${pal.start} 0%, ${pal.mid} 50%, ${pal.end} 100%)`;
      }

      currentConfig.themeName = f.name;
      currentConfig.active_festival = f.name;
      currentConfig.festive_badge = f.badge;
      currentConfig.badge_text = f.badge;
      currentConfig.palette = {
        bg_dark: pal.start,
        bg_mid: pal.mid,
        bg_light: pal.end,
        gold: pal.gold,
        accent: pal.gold,
        bg_gradient: gradStr
      };
      currentConfig.circle_style = {
        border_color: f.border?.color || pal.gold,
        border_width: f.border?.width || '2.5px',
        glow: f.border?.glow || '20px'
      };
      currentConfig.animation_mode = f.particle_mode;
      currentConfig.custom_animation_code = f.animation || '';
      currentConfig.announcement = {
        text: f.greeting,
        active: true,
        tag: f.badge
      };
      currentConfig.offers_badge = f.badge;
      if (f.name) currentConfig.offers_title = `${f.name} Special Deals & Offers`;
      if (f.greeting) currentConfig.offers_subtitle = f.greeting;

      const updatedConfigStr = JSON.stringify(currentConfig);

      updateCafeSettings(cafeId, {
        active_theme: 'custom',
        theme_greeting: f.greeting,
        theme_banner_active: 1,
        theme_banner_text: f.greeting,
        theme_config: updatedConfigStr,
        theme_animation_code: f.animation || ''
      });

      if (typeof broadcastFn === 'function') {
        broadcastFn('theme_updated', {
          cafe_id: cafeId,
          active_theme: 'custom',
          theme_greeting: f.greeting,
          theme_banner_text: f.greeting,
          theme_banner_active: 1,
          theme_config: currentConfig,
          theme_animation_code: f.animation || '',
          animation_mode: f.particle_mode,
          version: Date.now()
        });
      }

      return {
        synced: true,
        festival: f.name,
        badge: f.badge,
        greeting: f.greeting,
        cafe_name: detected.cafe_name,
        source: detected.source
      };
    } catch (err) {
      console.error('FestivalEngine runAutoSync error:', err);
      return { synced: false, error: err.message };
    }
  }
}

module.exports = FestivalEngine;
