/**
 * Townside Cafe - Advanced Theme & CSS Security Validator (Schema v2)
 * Strictly verifies Theme JSON and Scoped CSS before preview and publication.
 */

const COLOR_REGEX = /^(#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\([^)]+\)|hsla?\([^)]+\)|transparent)$/;
const DIMENSION_REGEX = /^(\d+(\.\d+)?(px|rem|em|%|vh|vw|s|ms|deg)?|cover|contain|auto|center|none|\d+:\d+|\d+\.\d+:\d+)$/;
const PLACEHOLDER_REGEX = /\{\{([A-Z0-9_-]+)\}\}/g;

const FORBIDDEN_CSS_PATTERNS = [
  { regex: /javascript\s*:/i, name: 'JavaScript Execution in CSS', msg: 'javascript: URI execution is strictly prohibited.' },
  { regex: /expression\s*\(/i, name: 'CSS Expression Execution', msg: 'CSS expression() is deprecated and prohibited for security.' },
  { regex: /-moz-binding/i, name: 'XBL Binding Execution', msg: '-moz-binding is unsafe and rejected.' },
  { regex: /behavior\s*:/i, name: 'IE HTC Behavior', msg: 'behavior: property is unsafe and rejected.' },
  { regex: /vbscript\s*:/i, name: 'VBScript Execution', msg: 'vbscript: URI is prohibited.' },
  { regex: /<script|<iframe|<link|<\/style|<style/i, name: 'HTML Tag Injection', msg: 'HTML tags are forbidden inside CSS stylesheets.' },
  { regex: /@import/i, name: '@import External Rule', msg: '@import statements are blocked to prevent token exfiltration.' },
  { regex: /url\s*\(\s*["']?\s*data:text\//i, name: 'Executable Data URI', msg: 'data:text/ URIs are prohibited in CSS.' }
];

const ADMIN_SELECTORS = [
  '#section-', '.sidebar', '.admin-', '#modal-', '#pos-', '.pos-item',
  '.pos-cart', '#receipt-print', '.nav-item', '#top-navbar', '#btn-pos-'
];

const KNOWN_TOP_LEVEL_KEYS = new Set([
  '$schema', 'name', 'version', 'author', 'description', 'category',
  'palette', 'colors', 'typography', 'layout', 'images', 'header',
  'hero', 'logo', 'circle_foods', 'menu_tiles', 'cards', 'buttons',
  'particles', 'festivalEffects', 'announcement', 'icons', 'banners',
  'animations', 'responsive', 'footer', 'custom_css', 'customCSS', 'css_enabled'
]);

function cleanAndExtractJSON(rawStr) {
  if (typeof rawStr !== 'string') return rawStr;
  let str = rawStr.trim();

  // 1. Strip markdown code fences: ```json ... ``` or ``` ... ```
  if (str.startsWith('```')) {
    str = str.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
  } else {
    const match = str.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (match && match[1]) {
      str = match[1].trim();
    }
  }

  // 2. Extract substring between first '{' and last '}'
  const firstBrace = str.indexOf('{');
  const lastBrace = str.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace >= firstBrace) {
    str = str.substring(firstBrace, lastBrace + 1);
  }

  // 3. Remove single-line and multi-line comments
  str = str.replace(/\/\/.*$/gm, '');
  str = str.replace(/\/\*[\s\S]*?\*\//g, '');

  // 4. Remove trailing commas before } or ]
  str = str.replace(/,\s*([}\]])/g, '$1');

  try {
    return JSON.parse(str);
  } catch (err) {
    return null;
  }
}

/**
 * Validates Theme JSON Structure against Townside Theme Schema v2
 */
function validateThemeJSON(input) {
  const errors = [];
  const warnings = [];
  const placeholders = new Set();
  let parsed = null;

  if (typeof input === 'string') {
    parsed = cleanAndExtractJSON(input);
    if (!parsed) {
      // Try direct parse to show detailed error
      try {
        parsed = JSON.parse(input);
      } catch (err) {
        return {
          valid: false,
          errors: [{ field: 'syntax', message: `Invalid JSON syntax: ${err.message}. (ChatGPT output paste karte waqt backticks hatayein ya format button dabayein)` }],
          warnings: [],
          placeholders: [],
          parsed: null
        };
      }
    }
  } else if (typeof input === 'object' && input !== null) {
    parsed = input;
  } else {
    return {
      valid: false,
      errors: [{ field: 'root', message: 'Theme JSON must be a valid JSON object.' }],
      warnings: [],
      placeholders: [],
      parsed: null
    };
  }

  // Normalize defaults
  if (!parsed.name || typeof parsed.name !== 'string' || !parsed.name.trim()) {
    parsed.name = 'Townside Custom Theme';
  }
  if (!parsed.version) {
    parsed.version = '2.0.0';
  }

  // Auto-normalize circle_foods if passed as key-value map
  if (parsed.circle_foods && !Array.isArray(parsed.circle_foods.items)) {
    if (typeof parsed.circle_foods === 'object') {
      const items = [];
      for (const [key, val] of Object.entries(parsed.circle_foods)) {
        if (key !== 'items' && typeof val === 'object' && val !== null) {
          items.push({
            id: key,
            label: val.label || key.toUpperCase(),
            image: val.image || '',
            pos_left_pct: parseFloat(val.left || val.pos_left_pct || 14),
            pos_top_pct: parseFloat(val.top || val.pos_top_pct || 28),
            rotation_deg: parseFloat(val.rot || val.rotation_deg || 0)
          });
        }
      }
      if (items.length > 0) parsed.circle_foods.items = items;
    }
  }

  if (!/^\d+\.\d+\.\d+$/.test(parsed.version)) {
    errors.push({ field: 'version', message: 'Theme "version" must follow semver format "x.y.z" (e.g. "2.0.0").' });
  }

  // Detect unknown top-level keys
  Object.keys(parsed).forEach(k => {
    if (!KNOWN_TOP_LEVEL_KEYS.has(k)) {
      warnings.push({ field: k, message: `Unsupported or non-standard property "${k}" detected in theme root.` });
    }
  });

  // 2. Palette Validation
  if (parsed.palette) {
    if (typeof parsed.palette !== 'object' || Array.isArray(parsed.palette)) {
      errors.push({ field: 'palette', message: '"palette" must be an object of color specifications.' });
    } else {
      const colorFields = ['bg_dark', 'bg_mid', 'bg_light', 'accent', 'gold', 'text_light', 'text_muted', 'card_bg', 'card_border', 'success', 'danger'];
      colorFields.forEach(f => {
        if (parsed.palette[f]) {
          const val = String(parsed.palette[f]).trim();
          if (!COLOR_REGEX.test(val) && !val.startsWith('linear-gradient') && !val.startsWith('radial-gradient')) {
            errors.push({ field: `palette.${f}`, message: `Invalid color or gradient value "${val}". Must be hex (#...), rgb(), rgba(), hsl() or valid gradient.` });
          }
        }
      });
    }
  }

  // 3. Scan All String Values for Placeholders and Path Injection
  function scanValues(obj, currentPath = '') {
    if (!obj || typeof obj !== 'object') return;
    Object.keys(obj).forEach(key => {
      const val = obj[key];
      const p = currentPath ? `${currentPath}.${key}` : key;
      if (typeof val === 'string') {
        // Collect placeholders
        let m;
        const re = new RegExp(PLACEHOLDER_REGEX);
        while ((m = re.exec(val)) !== null) {
          placeholders.add(m[1]);
        }
        // Disallow dangerous local system paths
        if (/^[a-zA-Z]:\\/i.test(val) || val.startsWith('/etc/') || val.startsWith('file://')) {
          errors.push({ field: p, message: `Dangerous local filesystem path "${val}" is forbidden.` });
        }
        if (/\.(exe|bat|sh|cmd|php|vbs)$/i.test(val)) {
          errors.push({ field: p, message: `Executable file reference "${val}" is forbidden.` });
        }
      } else if (typeof val === 'object') {
        scanValues(val, p);
      }
    });
  }
  scanValues(parsed);

  // 4. Circle Foods Validation
  if (parsed.circle_foods) {
    if (parsed.circle_foods.items && Array.isArray(parsed.circle_foods.items)) {
      parsed.circle_foods.items.forEach((dish, idx) => {
        const dPath = `circle_foods.items[${idx}]`;
        if (!dish.id) errors.push({ field: `${dPath}.id`, message: 'Food item ID is required (e.g. "pizza", "burger").' });
        if (dish.pos_left_pct !== undefined && (typeof dish.pos_left_pct !== 'number' || dish.pos_left_pct < 0 || dish.pos_left_pct > 100)) {
          errors.push({ field: `${dPath}.pos_left_pct`, message: 'pos_left_pct must be a number between 0 and 100.' });
        }
        if (dish.pos_top_pct !== undefined && (typeof dish.pos_top_pct !== 'number' || dish.pos_top_pct < 0 || dish.pos_top_pct > 100)) {
          errors.push({ field: `${dPath}.pos_top_pct`, message: 'pos_top_pct must be a number between 0 and 100.' });
        }
      });
    }
  }

  // 5. Responsive Breakpoint Validation
  if (parsed.responsive) {
    if (parsed.responsive.mobile_breakpoint && !DIMENSION_REGEX.test(parsed.responsive.mobile_breakpoint)) {
      errors.push({ field: 'responsive.mobile_breakpoint', message: 'Invalid mobile_breakpoint unit (e.g. "768px").' });
    }
    if (parsed.responsive.desktop_max_width && !DIMENSION_REGEX.test(parsed.responsive.desktop_max_width)) {
      errors.push({ field: 'responsive.desktop_max_width', message: 'Invalid desktop_max_width unit (e.g. "1280px").' });
    }
  }

  // 6. Announcement Ribbon Validation
  if (parsed.announcement) {
    if (typeof parsed.announcement !== 'object' || Array.isArray(parsed.announcement)) {
      errors.push({ field: 'announcement', message: '"announcement" must be an object with announcement settings.' });
    } else {
      const a = parsed.announcement;
      if (a.animation && !['marquee_shimmer', 'pulsing_badge', 'golden_glow', 'ticker_smooth'].includes(a.animation)) {
        warnings.push({ field: 'announcement.animation', message: `Unknown animation "${a.animation}". Recommended: "marquee_shimmer", "pulsing_badge", "golden_glow", or "ticker_smooth".` });
      }
      if (a.speed && !['slow', 'normal', 'fast'].includes(a.speed)) {
        warnings.push({ field: 'announcement.speed', message: `Unknown speed "${a.speed}". Recommended: "slow", "normal", or "fast".` });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    placeholders: Array.from(placeholders),
    parsed
  };
}

/**
 * Validates Custom Scoped CSS for security vulnerabilities and syntax balance
 */
function validateCustomCSS(cssText) {
  if (!cssText || !cssText.trim()) {
    return { valid: true, errors: [], warnings: [] };
  }

  let cleanCss = cssText.trim();
  if (cleanCss.startsWith('```')) {
    cleanCss = cleanCss.replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim();
  } else {
    const match = cleanCss.match(/```(?:css)?\s*([\s\S]*?)\s*```/i);
    if (match && match[1]) cleanCss = match[1].trim();
  }

  // Filter out UI headers and button labels accidentally pasted from the app
  const rawLines = cleanCss.split('\n');
  const filteredLines = rawLines.filter(line => {
    const t = line.trim();
    if (/^(?:Editor [AB]:|Safe presentation styling|Active|👁️|🚀|🪄|📋|🧹|Lines:\s*\d+|🛡️\s*Security Filter|Supports placeholders)/i.test(t)) return false;
    if (/^(?:Preview|Apply|Format|Paste|Clear|Sample FX|JSON Specification|Scoped Custom CSS)$/i.test(t)) return false;
    return true;
  });
  cleanCss = filteredLines.join('\n').trim();

  const errors = [];
  const warnings = [];
  const lines = cleanCss.split('\n');

  // Track multi-line comment state
  let inMultiLineComment = false;

  // 1. Check for forbidden security patterns and Admin Selectors (IGNORING comments)
  lines.forEach((line, idx) => {
    let trimmed = line.trim();

    if (inMultiLineComment) {
      if (trimmed.includes('*/')) {
        inMultiLineComment = false;
        trimmed = trimmed.substring(trimmed.indexOf('*/') + 2).trim();
      } else {
        return; // Inside multi-line comment
      }
    }

    if (trimmed.includes('/*') && !trimmed.includes('*/')) {
      inMultiLineComment = true;
      trimmed = trimmed.substring(0, trimmed.indexOf('/*')).trim();
    } else {
      trimmed = trimmed.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    }

    if (!trimmed) return;

    // Check forbidden security patterns
    FORBIDDEN_CSS_PATTERNS.forEach(pat => {
      if (pat.regex.test(trimmed)) {
        errors.push({
          line: idx + 1,
          rule: pat.name,
          message: `Line ${idx + 1}: ${pat.msg}`
        });
      }
    });

    // Check admin panel selectors
    ADMIN_SELECTORS.forEach(sel => {
      if (trimmed.includes(sel)) {
        errors.push({
          line: idx + 1,
          rule: 'Admin Interface Isolation Violation',
          message: `Line ${idx + 1}: CSS cannot target admin element selector "${sel}". Theme rules must only style customer-facing digital menu.`
        });
      }
    });
  });

  // 3. Brace Balance Check (ignoring comments)
  const cssCodeOnly = cleanCss.replace(/\/\*[\s\S]*?\*\//g, '');
  let openBraces = 0;
  let closeBraces = 0;
  for (let i = 0; i < cssCodeOnly.length; i++) {
    if (cssCodeOnly[i] === '{') openBraces++;
    if (cssCodeOnly[i] === '}') closeBraces++;
  }
  if (openBraces !== closeBraces) {
    errors.push({
      line: lines.length,
      rule: 'Brace Mismatch',
      message: `CSS brace syntax mismatch: found ${openBraces} opening "{" and ${closeBraces} closing "}". All blocks must be properly closed.`
    });
  }

  // 4. Warning for extremely large stylesheets
  if (cleanCss.length > 80000) {
    warnings.push(`Stylesheet is quite large (${Math.round(cleanCss.length / 1024)} KB). Large CSS may slow down mobile devices.`);
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

/**
 * Replaces {{PLACEHOLDERS}} in theme object with mapped asset paths
 */
function replaceAssetPlaceholders(themeObj, assetMappings = {}) {
  const serialized = JSON.stringify(themeObj);
  const replaced = serialized.replace(PLACEHOLDER_REGEX, (match, p1) => {
    if (assetMappings[p1]) {
      return assetMappings[p1];
    }
    // Return sensible fallback if not mapped
    const fallbacks = {
      HERO_BG: '/hero_bg.jpg',
      LOGO: '/logo.png',
      CIRCLE_PIZZA: '/img_pizza.jpg',
      CIRCLE_BURGER: '/img_burgers.jpg',
      CIRCLE_SHAKE: '/img_shakes.jpg',
      CIRCLE_COFFEE: '/img_coffee.jpg',
      CIRCLE_SANDWICH: '/img_sandwiches.jpg',
      CIRCLE_PASTA: '/img_pasta.jpg',
      BANNER_COMBOS: '/combos_bg.jpg'
    };
    return fallbacks[p1] || match;
  });
  return JSON.parse(replaced);
}

module.exports = {
  validateThemeJSON,
  validateCustomCSS,
  replaceAssetPlaceholders
};
