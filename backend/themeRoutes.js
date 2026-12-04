/**
 * Townside Cafe - Advanced JSON + CSS Theme Importer API Routes
 * High-security presentation-only engine with validation, draft saving, 
 * version history, asset mapping and rollback.
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const { validateThemeJSON, validateCustomCSS, replaceAssetPlaceholders } = require('./themeValidator');
const { getCafeSettings, updateCafeSettings, getActiveCafeId } = require('./database');

function createThemeRouter(db, broadcast, auditLog) {
  const router = express.Router();

  // 1. VALIDATE THEME (JSON + CSS)
  router.post('/validate', (req, res) => {
    const { theme_json, custom_css } = req.body;

    let jsonResult = { valid: true, errors: [], warnings: [], placeholders: [] };
    let cssResult = { valid: true, errors: [], warnings: [] };

    if (theme_json !== undefined && theme_json !== null) {
      jsonResult = validateThemeJSON(theme_json);
    }

    if (custom_css !== undefined && custom_css !== null) {
      cssResult = validateCustomCSS(custom_css);
    }

    const allErrors = [
      ...jsonResult.errors.map(e => ({ type: 'json', ...e })),
      ...cssResult.errors.map(e => ({ type: 'css', ...e }))
    ];

    const allWarnings = [
      ...jsonResult.warnings.map(w => ({ type: 'json', ...w })),
      ...cssResult.warnings.map(w => ({ type: 'css', message: w }))
    ];

    const isValid = allErrors.length === 0;

    res.json({
      success: true,
      valid: isValid,
      json_valid: jsonResult.valid,
      css_valid: cssResult.valid,
      errors: allErrors,
      warnings: allWarnings,
      placeholders: jsonResult.placeholders || [],
      parsed_name: jsonResult.parsed?.name || null,
      parsed_version: jsonResult.parsed?.version || '2.0.0'
    });
  });

  // 2. LIST UPLOADED & AVAILABLE ASSETS FOR MAPPING
  router.get('/uploaded-assets', (req, res) => {
    try {
      const assets = [];
      const rootDir = path.join(__dirname, '..');
      const uploadsDir = path.join(rootDir, 'uploads');

      // Standard Cafe Root Assets (clean relative paths for 100% path safety)
      const standardAssets = [
        { id: 'hero_bg', filename: 'hero_bg.jpg', url: 'hero_bg.jpg', label: 'Default Hero Background (1920×1080)', category: 'hero' },
        { id: 'logo', filename: 'logo.png', url: 'logo.png', label: 'Townside Signature Logo (512×512)', category: 'logo' },
        { id: 'combos_bg', filename: 'combos_bg.jpg', url: 'combos_bg.jpg', label: 'Combos Stage Banner (1200×350)', category: 'banner' },
        { id: 'img_pizza', filename: 'img_pizza.jpg', url: 'img_pizza.jpg', label: '🍕 Fresh Pizza (300×300 Disc)', category: 'food' },
        { id: 'img_burgers', filename: 'img_burgers.jpg', url: 'img_burgers.jpg', label: '🍔 Classic Burger (300×300 Disc)', category: 'food' },
        { id: 'img_shakes', filename: 'img_shakes.jpg', url: 'img_shakes.jpg', label: '🥤 Thick Shake (300×300 Disc)', category: 'food' },
        { id: 'img_coffee', filename: 'img_coffee.jpg', url: 'img_coffee.jpg', label: '☕ Signature Coffee (300×300 Disc)', category: 'food' },
        { id: 'img_sandwiches', filename: 'img_sandwiches.jpg', url: 'img_sandwiches.jpg', label: '🥪 Grilled Sandwich (300×300 Disc)', category: 'food' },
        { id: 'img_pasta', filename: 'img_pasta.jpg', url: 'img_pasta.jpg', label: '🍝 Creamy Pasta (300×300 Disc)', category: 'food' },
        { id: 'img_kulhad', filename: 'img_kulhad.jpg', url: 'img_kulhad.jpg', label: '🪔 Kulhad Chai (300×300 Disc)', category: 'food' },
        { id: 'img_tea', filename: 'img_tea.jpg', url: 'img_tea.jpg', label: '🍵 Herbal Tea Tile', category: 'food' },
        { id: 'img_garlic', filename: 'img_garlic.jpg', url: 'img_garlic.jpg', label: '🧄 Garlic Bread Banner', category: 'food' },
        { id: 'img_wraps', filename: 'img_wraps.jpg', url: 'img_wraps.jpg', label: '🌯 Crispy Wraps Banner', category: 'food' },
        { id: 'img_maggi', filename: 'img_maggi.jpg', url: 'img_maggi.jpg', label: '🍜 Special Maggi Banner', category: 'food' },
        { id: 'img_sides', filename: 'img_sides.jpg', url: 'img_sides.jpg', label: '🍟 Sides & Fries Banner', category: 'food' },
        { id: 'img_sweets', filename: 'img_sweets.jpg', url: 'img_sweets.jpg', label: '🍰 Desserts & Sweets Banner', category: 'food' }
      ];

      standardAssets.forEach(a => {
        if (fs.existsSync(path.join(rootDir, a.filename))) {
          assets.push(a);
        }
      });

      // Include active cafe menu dish photos (tenant-scoped)
      try {
        const cafeId = req.cafeId || 'townside';
        const dishRows = db.prepare('SELECT id, name, image FROM menu_items WHERE cafe_id = ? AND image IS NOT NULL AND available = 1 LIMIT 50').all(cafeId);
        dishRows.forEach(d => {
          const imgClean = (d.image || '').replace(/^\.?\//, '').trim();
          if (imgClean && !assets.some(a => a.url === imgClean)) {
            assets.push({
              id: `dish_${d.id}`,
              filename: imgClean,
              url: imgClean,
              label: `Dish: ${d.name} (${imgClean})`,
              category: 'menu_dish'
            });
          }
        });
      } catch (_) { }

      // Uploads Directory Assets
      if (fs.existsSync(uploadsDir)) {
        const files = fs.readdirSync(uploadsDir);
        files.forEach(f => {
          if (/\.(jpg|jpeg|png|webp|svg|gif)$/i.test(f)) {
            assets.push({
              id: `upload_${f}`,
              filename: f,
              url: `/uploads/${f}`,
              label: `Uploaded: ${f}`,
              category: 'upload'
            });
          }
        });
      }

      res.json({ success: true, assets });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. GET DRAFT THEME
  router.get('/draft', (req, res) => {
    try {
      const row = db.prepare('SELECT * FROM theme_draft WHERE id = 1').get();
      if (!row) {
        return res.json({ success: true, draft: null });
      }

      let parsedJson = null;
      let parsedMappings = {};
      try { parsedJson = JSON.parse(row.theme_json); } catch (_) { }
      try { parsedMappings = JSON.parse(row.asset_mappings || '{}'); } catch (_) { }

      res.json({
        success: true,
        draft: {
          theme_name: row.theme_name,
          theme_json: parsedJson || row.theme_json,
          theme_json_raw: row.theme_json,
          custom_css: row.custom_css || '',
          css_enabled: row.css_enabled !== 0,
          asset_mappings: parsedMappings,
          updated_at: row.updated_at
        }
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 4. SAVE DRAFT THEME (DOES NOT TOUCH LIVE CUSTOMER MENU)
  router.post('/draft', (req, res) => {
    try {
      const { theme_name, theme_json, custom_css, css_enabled, asset_mappings } = req.body;

      const rawJson = typeof theme_json === 'object' ? JSON.stringify(theme_json, null, 2) : (theme_json || '');
      const rawMappings = typeof asset_mappings === 'object' ? JSON.stringify(asset_mappings) : (asset_mappings || '{}');
      const name = theme_name || (typeof theme_json === 'object' ? theme_json.name : 'Draft Theme');

      db.prepare(`
        INSERT INTO theme_draft (id, theme_name, theme_json, custom_css, css_enabled, asset_mappings, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(id) DO UPDATE SET
          theme_name = excluded.theme_name,
          theme_json = excluded.theme_json,
          custom_css = excluded.custom_css,
          css_enabled = excluded.css_enabled,
          asset_mappings = excluded.asset_mappings,
          updated_at = CURRENT_TIMESTAMP
      `).run(name, rawJson, custom_css || '', css_enabled !== false ? 1 : 0, rawMappings);

      res.json({ success: true, message: 'Theme draft saved successfully.' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. PUBLISH THEME LIVE TO DIGITAL MENU (WITH AUTO-BACKUP & STRICT DATA PROTECTION)
  router.post('/publish', (req, res) => {
    try {
      const { theme_json, custom_css, css_enabled = true, asset_mappings = {}, author_name = 'Admin' } = req.body;

      // 1. Strict Validation
      const jsonRes = validateThemeJSON(theme_json);
      const cssRes = validateCustomCSS(custom_css);

      if (!jsonRes.valid || !cssRes.valid) {
        return res.status(400).json({
          success: false,
          error: 'Theme validation failed. Please fix validation errors before publishing.',
          json_errors: jsonRes.errors,
          css_errors: cssRes.errors
        });
      }

      const parsedTheme = jsonRes.parsed;
      const themeName = parsedTheme.name || 'Custom Theme';
      const themeVersion = parsedTheme.version || '2.0.0';

      // 2. DATA PROTECTION GUARANTEE:
      // Verify we only update theme settings and audit. Never touch menu, recipes, prices, inventory, orders!

      // 3. Auto-Backup current active theme into theme_history before replacing
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const currentSetting = getCafeSettings(cafeId);
      if (currentSetting && currentSetting.theme_config) {
        try {
          const oldConfig = JSON.parse(currentSetting.theme_config);
          db.prepare(`
            INSERT INTO theme_history (theme_name, theme_version, author, theme_json, custom_css, css_enabled, action, status)
            VALUES (?, ?, ?, ?, ?, ?, 'backup', 'archived')
          `).run(
            currentSetting.active_theme || oldConfig.name || 'Previous Theme',
            oldConfig.version || '1.0.0',
            author_name,
            currentSetting.theme_config,
            oldConfig.custom_css || '',
            1
          );
        } catch (_) { }
      }

      // 4. Replace Asset Placeholders with mapped URLs
      const finalizedTheme = replaceAssetPlaceholders(parsedTheme, asset_mappings);

      // 5. Attach Scoped Custom CSS if enabled
      finalizedTheme.custom_css = css_enabled ? (custom_css || '') : '';
      finalizedTheme.css_enabled = !!css_enabled;

      const finalizedJsonStr = JSON.stringify(finalizedTheme);

      // 6. Update Per-Cafe Settings (ONLY changes presentation columns for this cafe!)
      updateCafeSettings(cafeId, {
        active_theme: themeName,
        theme_config: finalizedJsonStr,
        theme_greeting: finalizedTheme.hero?.tagline || `✦ Welcome to ${currentSetting.cafe_name || 'Our Cafe'} ✦`,
        theme_banner_text: finalizedTheme.header?.ticker_text || ''
      });

      // 7. Record to theme_history as ACTIVE publication
      // Mark older active records as archived
      db.prepare(`UPDATE theme_history SET status = 'archived' WHERE status = 'active'`).run();

      const histInfo = db.prepare(`
        INSERT INTO theme_history (theme_name, theme_version, author, theme_json, custom_css, css_enabled, asset_mappings, action, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'publish', 'active')
      `).run(
        themeName,
        themeVersion,
        author_name,
        finalizedJsonStr,
        custom_css || '',
        css_enabled ? 1 : 0,
        JSON.stringify(asset_mappings)
      );

      // 8. Record in audit_log
      if (typeof auditLog === 'function') {
        auditLog(
          null,
          author_name,
          'PUBLISH_THEME',
          'theme',
          histInfo.lastInsertRowid,
          { theme: currentSetting?.active_theme },
          { theme: themeName, version: themeVersion },
          `Theme "${themeName}" v${themeVersion} published live to digital menu`,
          themeName
        );
      }

      // 9. Real-time WebSocket Broadcast to all live digital menu clients
      if (typeof broadcast === 'function') {
        broadcast('theme_updated', {
          active_theme: themeName,
          theme_config: finalizedTheme,
          version: themeVersion
        });
      }

      res.json({
        success: true,
        message: `Theme "${themeName}" (v${themeVersion}) published live!`,
        theme_name: themeName,
        theme_version: themeVersion,
        history_id: histInfo.lastInsertRowid
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. GET THEME VERSION HISTORY
  router.get('/history', (req, res) => {
    try {
      const rows = db.prepare(`
        SELECT id, theme_name, theme_version, author, action, status, created_at,
               LENGTH(theme_json) as json_size,
               LENGTH(custom_css) as css_size,
               css_enabled
        FROM theme_history
        ORDER BY id DESC
        LIMIT 25
      `).all();

      res.json({ success: true, history: rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 7. ROLLBACK TO PREVIOUS THEME VERSION
  router.post('/rollback', (req, res) => {
    try {
      const { history_id, author_name = 'Admin' } = req.body;
      if (!history_id) {
        return res.status(400).json({ success: false, error: 'history_id is required for rollback.' });
      }

      const snapshot = db.prepare('SELECT * FROM theme_history WHERE id = ?').get(history_id);
      if (!snapshot) {
        return res.status(404).json({ success: false, error: `Theme version #${history_id} not found.` });
      }

      const cafeId = req.cafeId || getActiveCafeId('townside');
      // Take backup of current before rollback
      const current = getCafeSettings(cafeId);
      if (current && current.theme_config) {
        try {
          db.prepare(`
            INSERT INTO theme_history (theme_name, theme_version, author, theme_json, custom_css, css_enabled, action, status)
            VALUES (?, ?, ?, ?, ?, 1, 'backup_before_rollback', 'archived')
          `).run(current.active_theme || 'Previous', 'backup', author_name, current.theme_config, '');
        } catch (_) { }
      }

      // Update per-cafe settings to restored theme
      updateCafeSettings(cafeId, {
        active_theme: snapshot.theme_name,
        theme_config: snapshot.theme_json
      });

      // Record rollback in history
      db.prepare(`UPDATE theme_history SET status = 'archived' WHERE status = 'active'`).run();
      db.prepare(`
        INSERT INTO theme_history (theme_name, theme_version, author, theme_json, custom_css, css_enabled, asset_mappings, action, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'rollback', 'active')
      `).run(
        snapshot.theme_name,
        snapshot.theme_version,
        author_name,
        snapshot.theme_json,
        snapshot.custom_css,
        snapshot.css_enabled,
        snapshot.asset_mappings
      );

      let parsedConfig = null;
      try { parsedConfig = JSON.parse(snapshot.theme_json); } catch (_) { }

      // Broadcast live update
      if (typeof broadcast === 'function') {
        broadcast('theme_updated', {
          active_theme: snapshot.theme_name,
          theme_config: parsedConfig,
          version: snapshot.theme_version
        });
      }

      res.json({
        success: true,
        message: `Successfully rolled back to "${snapshot.theme_name}" (v${snapshot.theme_version})!`,
        theme_name: snapshot.theme_name,
        theme_version: snapshot.theme_version
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 8. THEME SCHEMA DEFINITION & MASTER AI PROMPT GENERATOR
  router.get('/schema', (req, res) => {
    const sampleSchemaJSON = {
      "$schema": "https://townsidecafe.in/schemas/theme-v2.json",
      "name": "Classic Emerald & 24K Gold",
      "version": "2.0.0",
      "author": "Townside Creative Studio",
      "description": "Luxury dark emerald and 24K gold cafe atmosphere with interactive floating food discs.",
      "palette": {
        "bg_dark": "#07170e",
        "bg_mid": "#0d2918",
        "bg_light": "#143a22",
        "accent": "#f5c842",
        "accent_glow": "rgba(245, 200, 66, 0.4)",
        "gold": "#fbbf24",
        "text_light": "#fdf8ee",
        "text_muted": "#a3b899",
        "card_bg": "rgba(10, 31, 19, 0.78)",
        "card_border": "rgba(245, 200, 66, 0.28)",
        "glass_blur": "12px",
        "success": "#22c55e",
        "danger": "#ef4444"
      },
      "typography": {
        "font_family_heading": "'Playfair Display', serif",
        "font_family_body": "'Plus Jakarta Sans', sans-serif",
        "h1_size_desktop": "2.8rem",
        "h1_size_mobile": "1.9rem",
        "body_size": "0.95rem",
        "price_weight": "800",
        "letter_spacing_heading": "0.5px"
      },
      "header": {
        "bg_color": "rgba(7, 23, 14, 0.94)",
        "backdrop_blur": "16px",
        "border_bottom": "1px solid rgba(245, 200, 66, 0.22)",
        "ticker_active": true,
        "ticker_text": "Diwali Festival Specials — Exclusive 1+1 Deals & Combos Live!",
        "ticker_bg": "linear-gradient(90deg, #b45309, #d97706, #b45309)",
        "ticker_color": "#ffffff"
      },
      "hero": {
        "background_image": "{{HERO_BG}}",
        "overlay_gradient": "radial-gradient(circle at 50% 45%, rgba(245,200,66,0.18) 0%, rgba(13,41,24,0.65) 60%, rgba(7,23,14,0.95) 100%)",
        "height_desktop": "540px",
        "height_mobile": "420px",
        "headline": "Townside Cafe",
        "tagline": "Sip · Bite · Vibe | 100% Pure Vegetarian",
        "address_badge": "Bhanguri Mor, Dalhousie Road, Nalloh",
        "call_phone": "7696639192",
        "insta_handle": "@townsidecafe"
      },
      "logo": {
        "image": "{{LOGO}}",
        "width": "140px",
        "height": "140px",
        "border_color": "#f5c842",
        "border_width": "3px",
        "border_style": "solid",
        "border_radius": "50%",
        "box_shadow": "0 0 28px rgba(245, 200, 66, 0.45)",
        "animation": "pulse 4s ease-in-out infinite"
      },
      "circle_foods": {
        "border_color": "#f5c842",
        "border_width": "3px",
        "glow_color": "rgba(245, 200, 66, 0.5)",
        "glow_blur": "22px",
        "shadow": "0 14px 28px rgba(0,0,0,0.6)",
        "hover_scale": 1.08,
        "items": [
          { "id": "pizza", "label": "PIZZA", "image": "{{CIRCLE_PIZZA}}", "width": "110px", "height": "110px", "pos_left_pct": 14, "pos_top_pct": 28, "rotation_deg": -6 },
          { "id": "burger", "label": "BURGER", "image": "{{CIRCLE_BURGER}}", "width": "110px", "height": "110px", "pos_left_pct": 18, "pos_top_pct": 68, "rotation_deg": 4 },
          { "id": "shake", "label": "SHAKE", "image": "{{CIRCLE_SHAKE}}", "width": "100px", "height": "100px", "pos_left_pct": 32, "pos_top_pct": 82, "rotation_deg": -3 },
          { "id": "coffee", "label": "COFFEE", "image": "{{CIRCLE_COFFEE}}", "width": "110px", "height": "110px", "pos_left_pct": 84, "pos_top_pct": 28, "rotation_deg": 6 },
          { "id": "sandwich", "label": "SANDWICH", "image": "{{CIRCLE_SANDWICH}}", "width": "110px", "height": "110px", "pos_left_pct": 80, "pos_top_pct": 68, "rotation_deg": -4 },
          { "id": "pasta", "label": "PASTA", "image": "{{CIRCLE_PASTA}}", "width": "100px", "height": "100px", "pos_left_pct": 66, "pos_top_pct": 82, "rotation_deg": 3 }
        ]
      },
      "menu_tiles": {
        "card_bg": "rgba(13, 41, 24, 0.72)",
        "card_border": "1px solid rgba(245, 200, 66, 0.22)",
        "card_border_radius": "14px",
        "card_padding": "14px",
        "card_shadow": "0 8px 24px rgba(0, 0, 0, 0.4)",
        "hover_lift": "-4px",
        "hover_glow": "0 12px 30px rgba(245, 200, 66, 0.22)",
        "image_width": "100%",
        "image_height": "150px",
        "image_fit": "cover",
        "image_position": "center",
        "image_border_radius": "10px",
        "title_color": "#fdf8ee",
        "title_size": "1.05rem",
        "price_color": "#f5c842",
        "price_size": "1.1rem",
        "desc_color": "#a3b899",
        "badge_veg_color": "#22c55e",
        "badge_offer_bg": "linear-gradient(135deg, #f59e0b, #d97706)"
      },
      "icons": {
        "ring_color": "#f5c842",
        "ring_width": "2px",
        "ring_glow": "0 0 12px rgba(245, 200, 66, 0.35)",
        "ring_size": "48px",
        "svg_fill": "none",
        "svg_stroke": "#f5c842",
        "svg_stroke_width": 2
      },
      "banners": {
        "aspect_ratio": "3.4:1",
        "height_desktop": "220px",
        "height_mobile": "140px",
        "border_radius": "16px",
        "overlay_darkness": 0.4,
        "border": "1px solid rgba(245, 200, 66, 0.3)"
      },
      "animations": {
        "enabled": true,
        "floating_food_motion": "floatSoft 6s ease-in-out infinite",
        "card_enter_transition": "all 0.3s cubic-bezier(0.16, 1, 0.3, 1)",
        "glow_pulse_duration": "3s",
        "particles_type": "stars",
        "particles_count": 45,
        "particles_color": "#f5c842"
      },
      "responsive": {
        "mobile_breakpoint": "768px",
        "tablet_breakpoint": "1024px",
        "desktop_max_width": "1280px",
        "mobile_grid_columns": 1,
        "desktop_grid_columns": 3,
        "mobile_compact_cards": true
      },
      "footer": {
        "bg_color": "#05110a",
        "border_top": "1px solid rgba(245, 200, 66, 0.18)",
        "text_color": "#a3b899",
        "social_accent": "#f5c842"
      }
    };

    const sampleCSS = `/* Scoped Custom CSS for Townside Cafe Digital Menu */
@keyframes floatSoft {
  0%, 100% { transform: translateY(0px) rotate(0deg); }
  50% { transform: translateY(-10px) rotate(2deg); }
}

@keyframes pulseGoldGlow {
  0%, 100% { box-shadow: 0 0 16px rgba(245, 200, 66, 0.3); }
  50% { box-shadow: 0 0 32px rgba(245, 200, 66, 0.7); }
}

body[class*="theme-"] .food-orb {
  animation: floatSoft 5s ease-in-out infinite alternate;
}

body[class*="theme-"] .item-card:hover {
  border-color: rgba(245, 200, 66, 0.6) !important;
  transform: translateY(-5px);
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.6) !important;
}`;

    const masterPrompt = `You are the Lead Digital Brand Architect for Townside Cafe, a luxury pure-vegetarian cafe in Dalhousie Road known for stone-baked pizzas, burgers, freakshakes, and kulhad chai.

Generate a complete, production-ready Theme Bundle for Townside Cafe Digital Menu conforming 100% to Townside Theme Schema v2.

============================================================
TOWNSIDE THEME SCHEMA V2 SPECIFICATION & COMPLETE REFERENCE:
============================================================
Your output MUST contain these exact root-level sections:
- name: string (e.g. "Royal Diwali Emerald & Gold")
- version: "2.0.0"
- author: string (e.g. "Townside Creative Studio")
- description: string
- palette: {
    bg_dark, bg_mid, bg_light, accent, accent_glow, gold, text_light, text_muted,
    card_bg, card_border, glass_blur, success, danger
  }
- typography: {
    font_family_heading, font_family_body, h1_size_desktop, h1_size_mobile,
    body_size, price_weight, letter_spacing_heading
  }
- header: { bg_color, backdrop_blur, border_bottom, ticker_active, ticker_text, ticker_bg, ticker_color }
- hero: { background_image: "{{HERO_BG}}", overlay_gradient, height_desktop, height_mobile, headline, tagline, address_badge, call_phone, insta_handle }
- logo: { image: "{{LOGO}}", width, height, border_color, border_width, border_style, border_radius, box_shadow, animation }
- circle_foods: {
    border_color, border_width, glow_color, glow_blur, shadow, hover_scale,
    items: [
      { id: "pizza", label: "PIZZA", image: "{{CIRCLE_PIZZA}}", width: "110px", height: "110px", pos_left_pct: 4, pos_top_pct: 12, rotation_deg: -12 },
      { id: "burger", label: "BURGER", image: "{{CIRCLE_BURGER}}", width: "110px", height: "110px", pos_left_pct: 5, pos_top_pct: 31, rotation_deg: 8 },
      { id: "shake", label: "SHAKE", image: "{{CIRCLE_SHAKE}}", width: "100px", height: "100px", pos_left_pct: 5, pos_top_pct: 50, rotation_deg: -6 },
      { id: "coffee", label: "COFFEE", image: "{{CIRCLE_COFFEE}}", width: "110px", height: "110px", pos_left_pct: 92, pos_top_pct: 12, rotation_deg: 12 },
      { id: "sandwich", label: "SANDWICH", image: "{{CIRCLE_SANDWICH}}", width: "110px", height: "110px", pos_left_pct: 91, pos_top_pct: 31, rotation_deg: -10 },
      { id: "pasta", label: "PASTA", image: "{{CIRCLE_PASTA}}", width: "100px", height: "100px", pos_left_pct: 91, pos_top_pct: 50, rotation_deg: 7 }
    ]
  }
- menu_tiles: { card_bg, card_border, card_border_radius, card_padding, card_shadow, hover_lift, hover_glow, image_width, image_height, image_fit, image_position, image_border_radius, title_color, title_size, price_color, price_size, desc_color, badge_veg_color, badge_offer_bg }
- icons: { ring_color, ring_width, ring_glow, ring_size, svg_fill, svg_stroke, svg_stroke_width }
- banners: { aspect_ratio, height_desktop, height_mobile, border_radius, overlay_darkness, border }
- animations: { enabled, floating_food_motion, card_enter_transition, glow_pulse_duration, particles_type, particles_count, particles_color }
- responsive: { mobile_breakpoint, tablet_breakpoint, desktop_max_width, mobile_grid_columns, desktop_grid_columns, mobile_compact_cards }
- footer: { bg_color, border_top, text_color, social_accent }

============================================================
ALL 9 MANDATORY IMAGE PLACEHOLDERS (DO NOT CHANGE THESE KEYS):
============================================================
1. {{HERO_BG}} -> Hero background photo
2. {{LOGO}} -> Official Cafe Logo
3. {{CIRCLE_PIZZA}} -> 3D Pizza circle disc
4. {{CIRCLE_BURGER}} -> 3D Burger circle disc
5. {{CIRCLE_SHAKE}} -> 3D Shake circle disc
6. {{CIRCLE_COFFEE}} -> 3D Coffee circle disc
7. {{CIRCLE_SANDWICH}} -> 3D Sandwich circle disc
8. {{CIRCLE_PASTA}} -> 3D Pasta circle disc
9. {{BANNER_COMBOS}} -> Section panoramic banner

============================================================
CRITICAL CONSTRAINTS:
============================================================
- NEVER output local system paths (C:\\... or /etc/...). Use placeholders or relative URLs.
- NO JavaScript or HTML code in CSS.
- NO @import rules in CSS.
- Scope ALL CSS to customer-facing elements only (body[class*="theme-"] or .digital-menu). NEVER target admin panels.
- Do NOT alter menu items, prices, recipes, inventory, or orders.

============================================================
PRODUCTION-READY SCHEMA V2 SAMPLE JSON (COPY THIS STRUCTURE):
============================================================
${JSON.stringify(sampleSchemaJSON, null, 2)}

============================================================
OUTPUT FORMAT:
Return exactly TWO code blocks:
\`\`\`json
{ ... valid Theme JSON ... }
\`\`\`
\`\`\`css
/* ... valid Scoped CSS ... */
\`\`\``;

    res.json({
      success: true,
      schema_version: '2.0.0',
      sample_json: sampleSchemaJSON,
      sample_css: sampleCSS,
      master_prompt: masterPrompt
    });
  });

  // ── SAVED THEMES LIBRARY ENDPOINTS ──

  // List all saved themes in library
  router.get('/saved', (req, res) => {
    try {
      const rows = db.prepare('SELECT * FROM saved_themes ORDER BY is_active DESC, updated_at DESC').all();
      res.json({ success: true, themes: rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Save current or new theme to library
  router.post('/saved', (req, res) => {
    try {
      const { name, theme_key, description, theme_config, custom_css, particle_type, occasion, author } = req.body;
      if (!name || !name.trim()) {
        return res.status(400).json({ success: false, error: 'Theme name is required' });
      }

      const cfgStr = typeof theme_config === 'object' ? JSON.stringify(theme_config) : (theme_config || '{}');
      const cssStr = custom_css || '';

      // Check if theme with same name exists
      const existing = db.prepare('SELECT id FROM saved_themes WHERE name = ?').get(name.trim());
      if (existing) {
        db.prepare(`
          UPDATE saved_themes SET
            theme_key = ?,
            description = ?,
            theme_config = ?,
            custom_css = ?,
            particle_type = ?,
            occasion = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(
          theme_key || 'custom',
          description || '',
          cfgStr,
          cssStr,
          particle_type || 'bokeh',
          occasion || 'general',
          existing.id
        );
        return res.json({ success: true, message: `Theme "${name.trim()}" updated successfully!`, id: existing.id });
      }

      const info = db.prepare(`
        INSERT INTO saved_themes (name, theme_key, description, author, theme_config, custom_css, particle_type, occasion, is_active)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
      `).run(
        name.trim(),
        theme_key || 'custom',
        description || '',
        author || 'Owner (Admin)',
        cfgStr,
        cssStr,
        particle_type || 'bokeh',
        occasion || 'general'
      );

      res.json({ success: true, message: `Theme "${name.trim()}" saved to library!`, id: info.lastInsertRowid });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Apply a saved theme from library live to digital menu
  router.post('/saved/:id/apply', (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const themeRow = db.prepare('SELECT * FROM saved_themes WHERE id = ?').get(id);
      if (!themeRow) {
        return res.status(404).json({ success: false, error: 'Saved theme not found' });
      }

      let parsedConfig = {};
      try { parsedConfig = JSON.parse(themeRow.theme_config); } catch (_) { }

      // Update per-cafe settings
      const cafeId = req.cafeId || getActiveCafeId('townside');
      updateCafeSettings(cafeId, {
        active_theme: themeRow.theme_key || 'custom',
        theme_config: themeRow.theme_config
      });

      // Update active flags in saved_themes
      db.prepare('UPDATE saved_themes SET is_active = 0').run();
      db.prepare('UPDATE saved_themes SET is_active = 1 WHERE id = ?').run(id);

      // Record in theme_history
      try {
        db.prepare(`
          INSERT INTO theme_history (theme_name, theme_version, author, theme_json, custom_css, css_enabled, action, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          themeRow.name,
          '2.0.0',
          themeRow.author || 'Admin',
          themeRow.theme_config,
          themeRow.custom_css || '',
          themeRow.css_enabled !== 0 ? 1 : 0,
          'applied_from_library',
          'active'
        );
      } catch (_) { }

      if (auditLog) {
        auditLog(null, 'Admin', 'apply_saved_theme', 'settings', 1, null, { theme_id: id, name: themeRow.name }, `Theme "${themeRow.name}" applied live to digital menu`);
      }

      if (broadcast) {
        broadcast('theme_updated', {
          active_theme: themeRow.theme_key || 'custom',
          theme_config: parsedConfig,
          custom_css: themeRow.custom_css || '',
          css_enabled: themeRow.css_enabled !== 0
        });
      }

      res.json({
        success: true,
        message: `Theme "${themeRow.name}" is now LIVE on customer digital menu!`,
        theme: themeRow
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Delete a saved theme from library (prevent deleting classic)
  router.delete('/saved/:id', (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const themeRow = db.prepare('SELECT * FROM saved_themes WHERE id = ?').get(id);
      if (!themeRow) {
        return res.status(404).json({ success: false, error: 'Theme not found' });
      }
      if (themeRow.theme_key === 'classic' || themeRow.name.includes('Classic Emerald')) {
        return res.status(400).json({ success: false, error: 'Cannot delete Townside Classic Heritage theme preset.' });
      }

      db.prepare('DELETE FROM saved_themes WHERE id = ?').run(id);
      res.json({ success: true, message: `Theme "${themeRow.name}" removed from library.` });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 1-Click Restore Townside Classic Emerald Theme
  router.post('/reset-classic', (req, res) => {
    try {
      const classicConfig = {
        hero_bg: 'hero_bg.jpg?v=6.0',
        logo: 'logo.png',
        circle_style: { border_color: '#f5c842', border_width: '2px', glow: '16px', style_preset: 'golden_glow' },
        icon_style: { border_color: '#f5c842', border_width: '2px', glow: '12px' },
        circle_foods: {
          pizza: { image: 'img_pizza.jpg', label: 'Pizza', left: '4%', right: '', top: '26%', rot: '-12' },
          burger: { image: 'img_burgers.jpg?v=6.0', label: 'Burger', left: '7%', right: '', top: '56%', rot: '8' },
          shake: { image: 'img_shakes.jpg', label: 'Shake', left: '21%', right: '', top: '76%', rot: '-6' },
          coffee: { image: 'img_coffee.jpg', label: 'Coffee', left: '', right: '4%', top: '26%', rot: '12' },
          sandwich: { image: 'img_sandwiches.jpg', label: 'Sandwich', left: '', right: '7%', top: '56%', rot: '-10' },
          pasta: { image: 'img_pasta.jpg?v=6.0', label: 'Pasta', left: '', right: '21%', top: '76%', rot: '7' }
        },
        category_icons: {
          combos: { image: 'cat_combos.png', svg: '' },
          pizza: { image: 'cat_pizza.png', svg: '' },
          burgers: { image: 'cat_burger.png', svg: '' },
          shakes: { image: 'cat_shake.png', svg: '' },
          coffee: { image: 'cat_coffee.png', svg: '' },
          tea: { image: 'cat_tea.png', svg: '' },
          mojito: { image: 'cat_mojito.png', svg: '' },
          sandwiches: { image: 'cat_sandwich.png', svg: '' },
          garlic: { image: 'cat_garlic.png', svg: '' },
          pasta: { image: 'cat_pasta.png', svg: '' }
        },
        section_banners: {
          combos: 'combos_bg.jpg',
          burgers: 'img_burgers.jpg',
          pasta: 'img_pasta.jpg',
          pizza: 'img_pizza.jpg',
          sandwiches: 'img_sandwiches.jpg',
          garlic: 'img_garlic.jpg',
          wraps: 'img_wraps.jpg',
          maggi: 'img_maggi.jpg',
          sides: 'img_sides.jpg',
          sweets: 'img_sweets.jpg',
          shakes: 'img_shakes.jpg',
          mojito: 'mojito_virgin.jpg',
          coffee: 'img_coffee.jpg',
          tea: 'img_tea.jpg'
        },
        palette: {
          bg_dark: '#0a2114',
          bg_mid: '#113620',
          gold: '#f5c842',
          card_bg: 'rgba(13, 38, 22, 0.82)',
          card_border: 'rgba(245, 200, 66, 0.22)'
        },
        particle_type: 'bokeh',
        custom_css: ''
      };

      const cfgStr = JSON.stringify(classicConfig);

      const cafeId = req.cafeId || getActiveCafeId('townside');
      updateCafeSettings(cafeId, {
        active_theme: 'classic',
        theme_config: cfgStr,
        theme_banner_active: 0,
        theme_greeting: (() => { const cs = getCafeSettings(cafeId); return `✦ Welcome to ${cs.cafe_name || 'our cafe'}${cs.cafe_tagline ? ' — ' + cs.cafe_tagline : ''} ✦`; })()
      });

      db.prepare('UPDATE saved_themes SET is_active = 0').run();
      db.prepare("UPDATE saved_themes SET is_active = 1 WHERE theme_key = 'classic'").run();

      if (broadcast) {
        broadcast('theme_updated', {
          active_theme: 'classic',
          theme_config: classicConfig,
          custom_css: '',
          css_enabled: false
        });
      }

      res.json({
        success: true,
        message: '🌲 Restored Townside Classic Emerald & Gold theme successfully!',
        config: classicConfig
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── UNIVERSAL FESTIVAL & BACKGROUND ANIMATION ENDPOINT ──
  router.post('/apply-animation', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const { animation_mode, custom_animation_code } = req.body;
      const s = getCafeSettings(cafeId);
      let currentConfig = {};
      try {
        if (s?.theme_config) currentConfig = JSON.parse(s.theme_config);
      } catch (_) { }

      if (animation_mode) {
        if (!currentConfig.particles) currentConfig.particles = {};
        currentConfig.particles.type = animation_mode;
        currentConfig.particles.enabled = animation_mode !== 'none';
        currentConfig.animation_mode = animation_mode;
      }
      if (custom_animation_code !== undefined) {
        currentConfig.custom_animation_code = custom_animation_code;
      }

      const updatedConfigStr = JSON.stringify(currentConfig);
      updateCafeSettings(cafeId, {
        theme_config: updatedConfigStr,
        theme_animation_code: custom_animation_code || ''
      });

      if (broadcast) {
        broadcast('theme_updated', {
          active_theme: s?.active_theme || 'classic',
          theme_config: currentConfig,
          animation_mode: animation_mode || currentConfig.animation_mode,
          theme_animation_code: custom_animation_code || ''
        });
      }

      res.json({
        success: true,
        message: 'Background animation applied successfully!',
        animation_mode,
        custom_animation_code
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  router.get('/animation', (req, res) => {
    try {
      const s = getCafeSettings(req.cafeId || getActiveCafeId('townside'));
      let cfg = {};
      try { if (s?.theme_config) cfg = JSON.parse(s.theme_config); } catch (_) { }
      res.json({
        success: true,
        animation_mode: cfg.animation_mode || cfg.particles?.type || 'golden_lanterns',
        custom_animation_code: s?.theme_animation_code || cfg.custom_animation_code || ''
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── CUSTOMER SHOUTOUTS & BIRTHDAY WISHES ENDPOINTS ──

  // List active shoutouts for customer menu
  router.get('/shoutouts', (req, res) => {
    try {
      const rows = db.prepare('SELECT * FROM customer_shoutouts WHERE is_active = 1 ORDER BY sort_order ASC, id DESC').all();
      res.json({ success: true, shoutouts: rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // List all shoutouts for admin management
  router.get('/shoutouts/all', (req, res) => {
    try {
      const rows = db.prepare('SELECT * FROM customer_shoutouts ORDER BY sort_order ASC, id DESC').all();
      res.json({ success: true, shoutouts: rows });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Add new shoutout (Review or Birthday wish)
  router.post('/shoutouts', (req, res) => {
    try {
      const { type, person_name, title, message, rating, avatar_url, date_active } = req.body;
      if (!person_name || !message) {
        return res.status(400).json({ success: false, error: 'Name and message are required' });
      }

      const info = db.prepare(`
        INSERT INTO customer_shoutouts (type, person_name, title, message, rating, avatar_url, date_active, is_active, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0)
      `).run(
        type || 'review',
        person_name.trim(),
        (title || '').trim(),
        message.trim(),
        parseInt(rating, 10) || 5,
        avatar_url || '',
        date_active || ''
      );

      if (broadcast) {
        broadcast('shoutouts_updated', { id: info.lastInsertRowid });
      }

      res.json({ success: true, message: 'Shoutout published to digital menu!', id: info.lastInsertRowid });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Toggle shoutout active status
  router.put('/shoutouts/:id/toggle', (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      const row = db.prepare('SELECT is_active FROM customer_shoutouts WHERE id = ?').get(id);
      if (!row) return res.status(404).json({ success: false, error: 'Not found' });

      const newStatus = row.is_active ? 0 : 1;
      db.prepare('UPDATE customer_shoutouts SET is_active = ? WHERE id = ?').run(newStatus, id);

      if (broadcast) broadcast('shoutouts_updated', { id });
      res.json({ success: true, is_active: newStatus });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Delete shoutout
  router.delete('/shoutouts/:id', (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      db.prepare('DELETE FROM customer_shoutouts WHERE id = ?').run(id);
      if (broadcast) broadcast('shoutouts_updated', { id });
      res.json({ success: true, message: 'Shoutout deleted.' });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  return router;
}

module.exports = createThemeRouter;
