// Global crash prevention - keep server alive even if external network/socket throws
process.on('uncaughtException', (err) => {
  console.error('💥 [CRASH PREVENTED] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('💥 [CRASH PREVENTED] Unhandled Rejection:', reason);
});

const express = require('express');
const crypto = require('crypto');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const QRCode = require('qrcode');
const fs = require('fs');
const security = require('./security');
const tenantDefaults = require('./tenantDefaults');
const lockout = require('./lockout');
let sharp = null;
try {
  sharp = require('sharp');
} catch (sharpLoadErr) {
  console.warn('[Sharp] Native module unavailable, falling back to SVG/text slips:', sharpLoadErr.message);
}

async function renderSvgToPngOrNull(svg) {
  if (!sharp || !svg) return null;
  try {
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch (err) {
    console.warn('[Sharp PNG Render Error]:', err.message);
    return null;
  }
}
const {
  db,
  init,
  tenantStorage,
  getActiveCafeId,
  ensureMultiTenantColumns,
  getCafeSettings,
  updateCafeSettings,
  provisionNewCafeData
} = require('./database');

init();
security.initSecuritySchemaAndMigrate(db);
const memberships = require('./memberships').forDb(db); // Phase 1 (1.4): who belongs to which business

// Ensure WA automation columns exist in settings (backward compat)
try {
  const waColChecks = [
    "ALTER TABLE settings ADD COLUMN wa_auto_prep_remind INTEGER DEFAULT 1",
  ];
  for (const sql of waColChecks) {
    try { db.prepare(sql).run(); } catch (_) { }
  }
} catch (_) { }

const GeminiService = require('./geminiService');
const geminiService = new GeminiService(db);
const FestivalEngine = require('./festivalEngine');
const festivalEngine = new FestivalEngine(db, geminiService);
const waGateway = require('./whatsapp_gateway');
const { setupAuthRoutes } = require('./auth_routes');
const { setupCustomerAuthRoutes } = require('./customer_auth');
const { setupUPIRoutes } = require('./upi_routes');

const app = express();
app.disable('x-powered-by');
// Number of reverse proxies in front of Node (nginx = 1). Set TRUST_PROXY=0 when exposed directly.
app.set('trust proxy', process.env.TRUST_PROXY !== undefined ? Number(process.env.TRUST_PROXY) : 1);
const PORT = process.env.PORT || 5000;
const DB_NAME = process.env.CAFE_DB_NAME || 'cafe.db';
const DB_PATH = path.isAbsolute(DB_NAME) ? DB_NAME : path.join(__dirname, DB_NAME);

function getPublicBaseUrl(req) {
  const configured = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!req) return configured || 'https://townsidecafe.in';
  const host = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  if (!host || host.includes('localhost') || host.includes('127.0.0.1')) {
    return configured || 'https://townsidecafe.in';
  }
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  return `${proto}://${host}`;
}

function getPublicMenuUrl(req, cafeId = null) {
  const cid = cafeId || getActiveCafeId('townside');
  const base = getPublicBaseUrl(req);
  if (!cid || cid === 'townside') return `${base}/Menu/`;
  try {
    const c = db.prepare('SELECT id, slug FROM cafes WHERE id = ? OR slug = ?').get(cid, cid);
    const slug = c?.slug || c?.id || cid;
    return `${base}/Menu/?cafe=${encodeURIComponent(slug)}`;
  } catch (_) {
    return `${base}/Menu/?cafe=${encodeURIComponent(cid)}`;
  }
}

app.use(security.createCorsMiddleware(db));
// Billing webhooks are signed over the exact bytes the gateway sent: keep them for verification.
app.use(express.json({
  limit: '30mb',
  verify: (req, _res, buf) => { if (req.originalUrl && req.originalUrl.startsWith('/api/billing/webhook')) req.rawBody = buf.toString('utf8'); }
}));
app.use(express.urlencoded({ extended: true, limit: '30mb' }));

let customerAuthHelpers = null;
const { resolveCafeContext, authorizeApiRequest, authorizeSlipRequest } = security.createTenantAndAuthMiddleware({
  db,
  tenantStorage,
  getCustomerFromReq: (req) => customerAuthHelpers?.customerFromToken?.(req) || null
});

app.use('/api', resolveCafeContext, authorizeApiRequest);
// Phase 6: which branch this request works on (backend/branches.js)
const branchSvc = require('./branches').createBranchService(db);
const q = require('./db/repo').asRepo(db);
app.use('/api', branchSvc.middleware);
// Phase 5: after a plan's 7-day grace, new orders are refused; menu-item plan limit (backend/billing.js)
app.use('/api', require('./billing').subscriptionGate(db));
app.use('/slip', resolveCafeContext, authorizeSlipRequest);
const staticOptions = {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
};
// ── Explicit Public Static Assets Routing (Blocks backend, DBs, backups, scripts) ──
security.setupPublicStaticHosting(app, express, path.join(__dirname, '..'), staticOptions);

// ── WebSocket server for tenant-scoped real-time updates ──
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });

let liveBackup = null;
const PUBLIC_SAFE_WS_EVENTS = new Set([
  'menu_created', 'menu_updated', 'menu_deleted',
  'category_created', 'category_updated', 'category_deleted', 'categories_updated',
  'subcategory_created', 'subcategory_updated', 'subcategory_deleted',
  'menu_sections_updated', 'theme_updated', 'layout_updated',
  'offers_updated', 'shoutouts_updated'
]);

function broadcast(type, payload, explicitCafeId = null) {
  const targetCafeId = explicitCafeId || (payload && typeof payload === 'object' ? payload.cafe_id : null) || getActiveCafeId(null);
  const ts = new Date().toISOString();
  const fullMsg = JSON.stringify({ type, payload, ts });
  const isPublicSafe = PUBLIC_SAFE_WS_EVENTS.has(type);

  wss.clients.forEach(client => {
    if (client.readyState !== WebSocket.OPEN) return;
    if (client.wsAuth) {
      if (targetCafeId) {
        if (String(client.wsAuth.cafeId) === String(targetCafeId) || client.wsAuth.isSuperAdmin) {
          client.send(fullMsg);
        }
      } else if (client.wsAuth.isSuperAdmin) {
        client.send(fullMsg);
      }
      return;
    }
    if (client.wsPublicCafeId && isPublicSafe && targetCafeId && String(client.wsPublicCafeId) === String(targetCafeId)) {
      const safePayload = { cafe_id: targetCafeId, action: payload?.action || type };
      client.send(JSON.stringify({ type, payload: safePayload, ts }));
    }
  });
  try {
    if (liveBackup && typeof liveBackup.notifyLiveUpdate === 'function') {
      liveBackup.notifyLiveUpdate(type);
    }
  } catch (_) { }
}

function attachWsSession(ws, rawToken, publicCafeSlug) {
  if (rawToken) {
    const sess = security.verifySessionToken(db, rawToken);
    if (sess) {
      ws.wsAuth = { cafeId: sess.cafeId, user: sess.user, isSuperAdmin: sess.isSuperAdmin, role: sess.role };
      ws.wsPublicCafeId = null;
      return true;
    }
  }
  ws.wsAuth = null;
  if (publicCafeSlug) {
    try {
      const c = db.prepare("SELECT id FROM cafes WHERE (id = ? OR slug = ?) AND status = 'active'").get(publicCafeSlug, publicCafeSlug);
      if (c) ws.wsPublicCafeId = c.id;
    } catch (_) { }
  }
  return false;
}

wss.on('connection', (ws, req) => {
  try {
    const reqUrl = new URL(req.url || '/ws', 'http://localhost');
    const token = reqUrl.searchParams.get('token') || '';
    const cafeSlug = reqUrl.searchParams.get('cafe') || reqUrl.searchParams.get('cafeId') || '';
    const scope = reqUrl.searchParams.get('scope') || '';
    const authed = attachWsSession(ws, token, scope === 'public' ? cafeSlug : (cafeSlug || ''));
    ws.send(JSON.stringify({
      type: 'connected',
      payload: {
        authenticated: authed,
        cafe_id: ws.wsAuth?.cafeId || ws.wsPublicCafeId || null
      },
      ts: new Date().toISOString()
    }));
    if (ws.wsAuth) {
      try {
        if (ws.wsAuth.isSuperAdmin) {
          const waStatus = waGateway.getWhatsAppStatus();
          ws.send(JSON.stringify({ type: 'whatsapp_gateway_status', payload: waStatus }));
        }
        const opsStatus = waGateway.getCafeOpsStatus(ws.wsAuth.cafeId);
        ws.send(JSON.stringify({ type: 'whatsapp_gateway_status', payload: { ...opsStatus, cafe_id: ws.wsAuth.cafeId } }));
      } catch (_) { }
    }
  } catch (_) {
    ws.close(1008, 'Invalid WebSocket handshake');
    return;
  }

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw || '{}'));
      if (msg && msg.type === 'auth' && msg.token) {
        const authed = attachWsSession(ws, String(msg.token), '');
        ws.send(JSON.stringify({ type: 'auth_ack', payload: { authenticated: authed, cafe_id: ws.wsAuth?.cafeId || null } }));
      } else if (msg && msg.type === 'subscribe_public' && msg.cafe) {
        attachWsSession(ws, '', String(msg.cafe));
      }
    } catch (_) { }
  });
});

// Settings migration for WhatsApp automation
try {
  db.prepare('ALTER TABLE settings ADD COLUMN whatsapp_auto_birthday INTEGER DEFAULT 1').run();
} catch (_) { }
try {
  db.prepare('ALTER TABLE settings ADD COLUMN whatsapp_birthday_message TEXT DEFAULT ""').run();
} catch (_) { }

// Display name of the business for the current request (used in AI prompts, templates, receipts)
function tenantBrandName(cafeId) {
  try { return getCafeSettings(cafeId || getActiveCafeId('townside')).cafe_name || 'Our Cafe'; } catch (_) { return 'Our Cafe'; }
}

// Phase 4b: messages and AI prompts are built from each business's own settings and menu.
const businessProfile = require('./businessProfile');
function getBusinessProfile(cafeId, menuUrlOverride) {
  const id = cafeId || getActiveCafeId('townside');
  const s = getCafeSettings(id) || {};
  return businessProfile.buildBusinessProfile(db, id, s, { menuUrl: menuUrlOverride || s.whatsapp_menu_url || getPublicMenuUrl(null, id) });
}
/** Fills {cafe} {menu} {address} {menu_highlights} {offers} {review_link}; leaves {name} for per-customer sending. */
function renderBusinessText(cafeId, text) {
  try { return businessProfile.renderPlaceholders(text, getBusinessProfile(cafeId), { keepName: true }); } catch (_) { return text; }
}
function currentBusinessIsPureVeg(cafeId) {
  try { return getBusinessProfile(cafeId).pureVeg; } catch (_) { return false; }
}

// ── Audit Log Helper ──
function auditLog(actorId, actorName, action, entityType, entityId, oldValues, newValues, changesSummary, entityName) {
  try {
    let resolvedActorId = null;
    const numericId = Number(actorId);
    if (Number.isInteger(numericId) && numericId > 0) {
      const staffExists = db.prepare('SELECT id FROM staff WHERE id = ?').get(numericId);
      if (staffExists) resolvedActorId = numericId;
    }

    db.prepare(`
      INSERT INTO audit_log (cafe_id, actor_id, actor_name, action, entity_type, entity_id, entity_name, old_values, new_values, changes_summary) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      getActiveCafeId('townside'),
      resolvedActorId,
      actorName || 'Owner / Authorized Staff',
      action,
      entityType,
      entityId || null,
      entityName || null,
      oldValues ? (typeof oldValues === 'string' ? oldValues : JSON.stringify(oldValues)) : null,
      newValues ? (typeof newValues === 'string' ? newValues : JSON.stringify(newValues)) : null,
      changesSummary || null
    );
    try {
      const act = String(action || '').toLowerCase();
      const skipAuditActions = new Set(['passcode_verified', 'staff_passcode_verified', 'passcode_failed', 'login']);
      if (liveBackup && !skipAuditActions.has(act) && entityType !== 'backup_config') {
        liveBackup.notifyLiveUpdate(`${entityType || 'data'}_${act || 'updated'}`);
      }
    } catch (_) { }
  } catch (e) {
    console.error('Audit log error:', e.message);
  }
}

// ── Advanced JSON + CSS Theme Importer Router ──
const createThemeRouter = require('./themeRoutes');
app.use('/api/theme', createThemeRouter(db, broadcast, auditLog));

// ── Real WhatsApp OTP & Modern Auth System ──
setupAuthRoutes(app, db, waGateway, broadcast, auditLog);

// ── FoodFlow Platform Super Admin (separate account, email + password + mandatory TOTP MFA) ──
require('./platform_admin').setupPlatformAdminRoutes(app, db, auditLog);
require('./platform_console').setupPlatformConsoleRoutes(app, db, { getEffectiveSubscription: require('./saas_routes').getEffectiveSubscription });

// ── Customer accounts (PIN login/registration, order history) ──
customerAuthHelpers = setupCustomerAuthRoutes(app, db, auditLog);

// ── Multi-Tenant SaaS, Multi-Branch, Offline POS Sync, AI Forecast & Billing ──
const { setupSaasRoutes } = require('./saas_routes');

// ── NPCI Dynamic UPI & mynkdev-21/upi-gateway (appnk.site) Engine ──
setupUPIRoutes(app, db, waGateway, broadcast, auditLog);

// ── Auth (Hardened Password & Opaque Session Auth) ──
const handleLoginRequest = (req, res) => {
  const rawEmail = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '').trim();
  const requestedCafe = req.cafeId || 'townside';

  if (!rawEmail || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const loginRl = security.consumeRateLimit(`login:${security.getClientIp(req)}:${rawEmail}`, 10, 10 * 60 * 1000);
  if (!loginRl.allowed) {
    return res.status(429).json({ error: `Too many login attempts. Retry in ${loginRl.retryAfterSec}s.` });
  }

  // Account-level lockout (in addition to the per-IP limit above)
  const lockKey = 'login:' + rawEmail;
  const lockState = lockout.getLockStatus(db, lockKey);
  if (lockState.locked) {
    return res.status(423).json({ error: 'Account temporarily locked after repeated failures. Retry in ' + lockState.retryAfterSec + 's.', locked: true });
  }

  // Email is the identity. A name is accepted only when it is unique across ALL businesses (never guess between tenants).
  let userRow = db.prepare('SELECT id, name, email, password, role, cafe_id FROM users WHERE LOWER(TRIM(email)) = ?').get(rawEmail);
  if (!userRow) {
    const byName = db.prepare('SELECT id, name, email, password, role, cafe_id FROM users WHERE LOWER(TRIM(name)) = ?').all(rawEmail);
    if (byName.length === 1) userRow = byName[0];
  }
  // Always run the hash so unknown accounts take about as long as wrong passwords
  const check = security.verifySecret(password, userRow && userRow.password ? userRow.password : 'scrypt$00$00');
  if (!userRow || !userRow.password || !check.valid) {
    const f = lockout.recordFailure(db, lockKey);
    if (f.locked) return res.status(423).json({ error: 'Account temporarily locked after repeated failures. Retry in ' + f.retryAfterSec + 's.', locked: true });
    return res.status(401).json({ error: 'Invalid credentials. Please verify your email and password.' });
  }
  lockout.clearFailures(db, lockKey);

  if (check.needsRehash) {
    try { db.prepare('UPDATE users SET password = ? WHERE id = ?').run(security.hashSecret(password), userRow.id); } catch (_) { }
  }

  let userCafeId = userRow.cafe_id || requestedCafe || 'townside';
  let role = String(userRow.role || 'staff').toLowerCase();
  const isSuper = role === 'superadmin';
  // Phase 1 (1.4): the role comes from the membership in the home business. If that membership is paused or
  // removed, sign in to another business this person still belongs to, or refuse.
  let membership = null;
  if (!isSuper) {
    const mem = memberships.ensureForUser(userRow);
    if (mem && mem.status === 'active') membership = mem;
    else if (mem) {
      const other = memberships.listForUser(userRow.id)[0];
      if (!other) return res.status(403).json({ error: 'Your access to this business has been paused or removed. Please contact the owner.' });
      membership = memberships.forUser(other.cafe_id, userRow.id);
      userCafeId = other.cafe_id;
    }
    if (membership) role = String(membership.role_key).toLowerCase();
  }
  const cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ?').get(userCafeId) || { id: userCafeId, name: userCafeId };
  if (!isSuper && ['suspended', 'archived', 'deleted'].includes(cafeRow.status)) {
    return res.status(403).json({ error: 'This business account is not active. Please contact support.' });
  }

  const user = {
    id: userRow.id,
    name: userRow.name,
    email: userRow.email,
    role,
    is_super_admin: isSuper,
    cafe_id: userCafeId,
    cafe_name: cafeRow.name || userCafeId,
    kind: 'user',
    ...(membership ? { membership_id: membership.id } : {})
  };

  const sess = security.createSessionRecord(db, { user, cafe: cafeRow, req });
  if (typeof auditLog === 'function') {
    auditLog(user.id, user.name, 'AUTH_PASSWORD_LOGIN', 'security', user.id, null, null, `${user.name} signed in via password`, 'Auth');
  }
  return res.json({
    success: true,
    user: sess.user,
    cafe: sess.cafe,
    token: sess.token,
    session_id: sess.sessionId
  });
};

app.post('/api/auth/login', handleLoginRequest);
app.post('/api/login', handleLoginRequest);

app.get('/api/auth/me', security.requireAuth, (req, res) => {
  res.json({
    success: true,
    user: req.authUser,
    cafe: security.sanitizeCafePublic(req.cafe)
  });
});

// ── Passcode & Rights Delegation (No secrets ever exposed) ──
app.get('/api/auth/passcode-status', security.requireAuth, (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const s = getCafeSettings(cafeId);
  const cafeRow = db.prepare('SELECT manager_passcode_hash FROM cafes WHERE id = ?').get(cafeId);
  let staffWithPins = [];
  try {
    staffWithPins = db.prepare("SELECT id, name, role, CASE WHEN (passcode_hash IS NOT NULL AND passcode_hash != '') OR (passcode IS NOT NULL AND passcode != '' AND passcode != '[HASHED]') THEN 1 ELSE 0 END as has_pin FROM staff WHERE cafe_id = ? AND status = 'active'").all(cafeId);
  } catch (_) { }

  res.json({
    passcode_enabled: s ? s.passcode_enabled : 1,
    passcode_configured: Boolean(cafeRow?.manager_passcode_hash || s?.manager_passcode_hash),
    delegated_name: s ? s.passcode_delegated_name : 'Owner (Admin)',
    delegated_to: s ? s.passcode_delegated_to : 1,
    modules: s ? (s.passcode_modules || 'all').split(',') : ['recipe', 'menu', 'inventory', 'expense', 'settings', 'offers'],
    staff_members: staffWithPins
  });
});

function verifyCafeMasterPasscode(cafeId, inputPin) {
  const cafeRow = db.prepare('SELECT manager_passcode, manager_passcode_hash FROM cafes WHERE id = ?').get(cafeId);
  const s = getCafeSettings(cafeId);
  const candidates = [
    cafeRow?.manager_passcode_hash,
    s?.manager_passcode_hash,
    (cafeRow?.manager_passcode && cafeRow.manager_passcode !== '[HASHED]') ? cafeRow.manager_passcode : null,
    (s?.manager_passcode && s.manager_passcode !== '[HASHED]') ? s.manager_passcode : null
  ].filter(Boolean);
  for (const ref of candidates) {
    if (security.verifySecret(inputPin, ref).valid) return true;
  }
  return false;
}

app.post('/api/auth/verify-passcode', security.requireAuth, (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { passcode, module, action, entity_type, reason, actor_name, actor_id } = req.body;
  const inputPin = String(passcode || '').trim();
  const s = getCafeSettings(cafeId);

  const pinRl = security.consumeRateLimit(`passcode_verify:${security.getClientIp(req)}:${cafeId}`, 12, 10 * 60 * 1000);
  if (!pinRl.allowed) {
    return res.status(429).json({ success: false, error: `Too many passcode attempts. Retry in ${pinRl.retryAfterSec}s.` });
  }

  if (!s || s.passcode_enabled === 0) {
    return res.json({ success: true, authorized: true, verified_by: 'Passcode Protection Disabled' });
  }

  // 1. Check if input matches hashed master passcode
  if (verifyCafeMasterPasscode(cafeId, inputPin)) {
    const verifier = s.passcode_delegated_name || 'Owner (Admin)';
    auditLog(req.authUser?.id || actor_id || 1, verifier, 'passcode_verified', entity_type || 'security', null, null, { module, action, reason }, `Master Passcode verified for editing ${module || 'field'}${reason ? ` (${reason})` : ''}`, verifier);
    return res.json({ success: true, authorized: true, verified_by: verifier, role: 'owner' });
  }

  // 2. Check if input matches any active staff member's hashed personal passcode
  let staffMatch = null;
  try {
    const activeStaff = db.prepare("SELECT id, name, role, passcode, passcode_hash FROM staff WHERE cafe_id = ? AND status = 'active'").all(cafeId);
    for (const st of activeStaff) {
      const ref = st.passcode_hash || (st.passcode && st.passcode !== '[HASHED]' ? st.passcode : null);
      if (ref && security.verifySecret(inputPin, ref).valid) {
        staffMatch = st;
        break;
      }
    }
  } catch (_) { }

  if (staffMatch) {
    const verifier = `${staffMatch.name} (${staffMatch.role})`;
    auditLog(staffMatch.id, staffMatch.name, 'staff_passcode_verified', entity_type || 'security', staffMatch.id, null, { module, action, reason }, `Personal Staff Passcode verified for editing ${module || 'field'}${reason ? ` (${reason})` : ''}`, staffMatch.name);
    return res.json({ success: true, authorized: true, verified_by: verifier, role: staffMatch.role });
  }

  auditLog(req.authUser?.id || actor_id, actor_name || 'Unauthorized Staff', 'passcode_failed', 'security', null, null, { module, attempt: 'wrong_passcode' }, `Failed passcode attempt for editing ${module || 'field'}`, 'Security Guard');
  res.status(403).json({ success: false, error: 'Galat Passcode! Authorized person (currently: ' + (s ? s.passcode_delegated_name : 'Owner') + ') or staff with assigned PIN can authorize this.' });
});

app.post('/api/auth/set-dynamic-passcode', security.requireAuth, (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { target, passcode, staff_id, generate_random, actor_id, actor_name } = req.body;
  let newPin = passcode ? String(passcode).trim() : '';

  if (generate_random) {
    do { newPin = String(crypto.randomInt(100000, 1000000)); } while (security.validatePasscode(newPin));
  }

  const pinProblem = security.validatePasscode(newPin);
  if (pinProblem) return res.status(400).json({ error: pinProblem });
  if (target !== 'staff' && !(req.authUser.is_super_admin || req.authUser.role === 'owner')) {
    return res.status(403).json({ error: 'Only the business owner can change the master passcode.' });
  }

  const hashedPin = security.hashSecret(newPin);
  if (target === 'staff' && staff_id) {
    const st = db.prepare('SELECT id, name, role FROM staff WHERE id = ? AND cafe_id = ?').get(staff_id, cafeId);
    if (!st) return res.status(404).json({ error: 'Staff member not found in this cafe' });
    db.prepare("UPDATE staff SET passcode_hash = ?, passcode = '[HASHED]' WHERE id = ? AND cafe_id = ?").run(hashedPin, staff_id, cafeId);
    auditLog(req.authUser?.id || actor_id, req.authUser?.name || actor_name, 'set_staff_passcode', 'security', staff_id, null, { staff_id, pin_assigned: true }, `Assigned dynamic PIN to staff ${st.name}`, st.name);
    return res.json({ success: true, staff_name: st.name, ...(generate_random ? { generated: true } : {}) });
  } else {
    updateCafeSettings(cafeId, { manager_passcode_hash: hashedPin, manager_passcode: '[HASHED]' });
    try { db.prepare("UPDATE cafes SET manager_passcode_hash = ?, manager_passcode = '[HASHED]', passcode_reset_required = 0 WHERE id = ?").run(hashedPin, cafeId); } catch (_) {}
    auditLog(req.authUser?.id || actor_id, req.authUser?.name || actor_name, 'set_master_passcode', 'security', 1, null, { target: 'master', cafe_id: cafeId }, `Dynamic Master Passcode updated for ${cafeId}`, 'Owner (Admin)');
    return res.json({ success: true, updated_for: 'Owner / Master PIN' });
  }
});

app.post('/api/auth/transfer-rights', security.requireAuth, (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { current_passcode, new_passcode, delegate_to_id, delegate_to_name, actor_name, actor_id } = req.body;
  const s = getCafeSettings(cafeId);

  if (!verifyCafeMasterPasscode(cafeId, String(current_passcode || '').trim())) {
    return res.status(403).json({ error: 'Current Passcode galat hai. Rights transfer authorized nahi hai.' });
  }

  const targetName = delegate_to_name && delegate_to_name.trim() ? delegate_to_name.trim() : 'Owner (Admin)';
  const targetId = delegate_to_id ? Number(delegate_to_id) : 1;

  const patch = {
    passcode_delegated_to: targetId,
    passcode_delegated_name: targetName
  };
  if (new_passcode && new_passcode.trim()) {
    const cleanNew = new_passcode.trim();
    const pinProblem = security.validatePasscode(cleanNew);
    if (pinProblem) return res.status(400).json({ error: pinProblem });
    if (!(req.authUser.is_super_admin || req.authUser.role === 'owner')) {
      return res.status(403).json({ error: 'Only the business owner can change the master passcode.' });
    }
    const hashed = security.hashSecret(cleanNew);
    patch.manager_passcode_hash = hashed;
    patch.manager_passcode = '[HASHED]';
    try { db.prepare("UPDATE cafes SET manager_passcode_hash = ?, manager_passcode = '[HASHED]', passcode_reset_required = 0 WHERE id = ?").run(hashed, cafeId); } catch (_) { }
  }
  updateCafeSettings(cafeId, patch);

  auditLog(req.authUser?.id || actor_id, req.authUser?.name || actor_name, 'rights_transferred', 'security', targetId, { previous: s.passcode_delegated_name }, { delegated_to: targetName }, `Editing Rights transferred to ${targetName}`, 'Passcode & Rights');
  broadcast('rights_updated', { cafe_id: cafeId, delegated_name: targetName });
  res.json({ success: true, message: `Editing rights successfully transferred to ${targetName}!`, delegated_name: targetName });
});

// ── Settings ──
// 📸📸 Image Upload Engine & Dimension Processor 📸📸
app.post('/api/upload-image', (req, res) => {
  try {
    const { image_base64, filename, entity_type } = req.body;
    if (!image_base64) {
      return res.status(400).json({ error: 'No image data provided' });
    }

    const match = image_base64.match(/^data:(image\/[a-zA-Z+]+);base64,(.+)$/);
    let buffer;
    let ext = 'jpg';

    if (match) {
      const mime = match[1];
      if (mime.includes('png')) ext = 'png';
      else if (mime.includes('webp')) ext = 'webp';
      else if (mime.includes('gif')) ext = 'gif';
      else if (mime.includes('svg')) ext = 'svg';
      else ext = 'jpg';
      buffer = Buffer.from(match[2], 'base64');
    } else {
      buffer = Buffer.from(image_base64, 'base64');
    }

    const uploadsDir = path.join(__dirname, '../uploads');
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

    const safePrefix = (entity_type || 'upload').replace(/[^a-z0-9_-]/gi, '');
    const cleanName = `${safePrefix}_${Date.now()}_${Math.random().toString(36).substring(2, 7)}.${ext}`;
    const filePath = path.join(uploadsDir, cleanName);

    fs.writeFileSync(filePath, buffer);

    const relativeUrl = `/uploads/${cleanName}`;
    const sizeKb = Math.round(buffer.length / 1024);

    res.json({
      success: true,
      url: relativeUrl,
      filename: cleanName,
      size_kb: sizeKb,
      message: `Image uploaded successfully (${sizeKb} KB)`
    });
  } catch (err) {
    console.error('Upload image error:', err);
    res.status(500).json({ error: 'Failed to process image upload: ' + err.message });
  }
});

// 📄 PDF / Document Upload for WhatsApp Sharing
app.post('/api/upload-document', (req, res) => {
  try {
    const { file_base64, filename, mime_type } = req.body;
    if (!file_base64) return res.status(400).json({ error: 'No file data provided' });

    const uploadsDir = path.join(__dirname, '../uploads/docs');
    if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

    const ext = (filename || 'document.pdf').split('.').pop().toLowerCase();
    const safeName = `doc_${Date.now()}.${ext}`;
    const filePath = path.join(uploadsDir, safeName);

    const base64Data = file_base64.replace(/^data:[^;]+;base64,/, '');
    fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
    const sizeKb = Math.round(fs.statSync(filePath).size / 1024);

    // Store in DB for media library
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS wa_media_library (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT, file_path TEXT, file_url TEXT,
        mime_type TEXT DEFAULT 'application/pdf',
        file_type TEXT DEFAULT 'document',
        size_kb INTEGER DEFAULT 0,
        share_count INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`);
      db.prepare('INSERT INTO wa_media_library (name, file_path, file_url, mime_type, file_type, size_kb) VALUES (?,?,?,?,?,?)')
        .run(filename || safeName, filePath, `/uploads/docs/${safeName}`, mime_type || 'application/pdf', ext === 'pdf' ? 'pdf' : 'document', sizeKb);
    } catch (_) { }

    res.json({ success: true, url: `/uploads/docs/${safeName}`, filename: filename || safeName, size_kb: sizeKb, file_path: filePath });
  } catch (err) {
    res.status(500).json({ error: 'Document upload failed: ' + err.message });
  }
});

// 📤 Send PDF/Document via WhatsApp to a phone
app.post('/api/whatsapp-gateway/send-document', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const { phone, file_url, file_path, filename, caption, mime_type } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });

    let docBuffer;
    if (file_path && fs.existsSync(file_path)) {
      docBuffer = fs.readFileSync(file_path);
    } else if (file_url) {
      const absPath = path.join(__dirname, '..', file_url.startsWith('/') ? file_url.slice(1) : file_url);
      if (fs.existsSync(absPath)) {
        docBuffer = fs.readFileSync(absPath);
      } else {
        return res.status(404).json({ error: 'File not found on server' });
      }
    } else {
      return res.status(400).json({ error: 'file_url or file_path required' });
    }

    const result = await waGateway.sendCafeDocumentMessage(cafeId, phone, docBuffer, filename || 'document.pdf', caption || `📄 ${filename || 'Document'} from ${s.cafe_name || 'Cafe'} ☕`, mime_type || 'application/pdf');
    logWAMessage('document', phone, '', caption || filename, 'sent', 'document');

    try { db.prepare('UPDATE wa_media_library SET share_count = share_count + 1 WHERE file_url = ? AND cafe_id = ?').run(file_url || '', cafeId); } catch (_) { }

    res.json({ success: true, result });
  } catch (err) {
    logWAMessage('document', req.body?.phone, '', req.body?.filename, 'failed', 'document');
    res.status(500).json({ error: err.message });
  }
});

// 📤 Broadcast PDF/Document to Segment
app.post('/api/whatsapp-gateway/broadcast-document', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const { file_url, file_path, filename, caption, mime_type, segment } = req.body;

    let docBuffer;
    if (file_path && fs.existsSync(file_path)) {
      docBuffer = fs.readFileSync(file_path);
    } else if (file_url) {
      const absPath = path.join(__dirname, '..', file_url.startsWith('/') ? file_url.slice(1) : file_url);
      if (fs.existsSync(absPath)) docBuffer = fs.readFileSync(absPath);
      else return res.status(404).json({ error: 'File not found' });
    } else {
      return res.status(400).json({ error: 'file_url or file_path required' });
    }

    let targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1").all(cafeId);
    if (segment === 'vip') targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1 AND loyalty_points >= 100").all(cafeId);
    targets = targets.filter(t => t.phone && t.phone.replace(/\D/g, '').length >= 10);

    res.json({ success: true, queued: targets.length });

    (async () => {
      for (const t of targets) {
        try {
          const cap = (caption || `📄 ${filename} from ${s.cafe_name || 'Cafe'} ☕`).replace(/{name}/gi, t.name || 'Valued Guest');
          await waGateway.sendCafeDocumentMessage(cafeId, t.phone, docBuffer, filename, cap, mime_type || 'application/pdf');
          logWAMessage('document', t.phone, t.name, filename, 'sent', 'doc_broadcast', cafeId);
        } catch (e) { logWAMessage('document', t.phone, t.name, filename, 'failed', 'doc_broadcast', cafeId); }
        await new Promise(r => setTimeout(r, 2500));
      }
    })();
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 📱 Social Media Links Management (Instagram, Facebook)
app.get('/api/social-media-links', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    db.exec(`CREATE TABLE IF NOT EXISTS social_media_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      platform TEXT DEFAULT 'instagram',
      post_type TEXT DEFAULT 'reel',
      title TEXT,
      url TEXT NOT NULL,
      thumbnail_url TEXT,
      description TEXT,
      is_active INTEGER DEFAULT 1,
      share_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    res.json(db.prepare('SELECT * FROM social_media_posts WHERE cafe_id = ? AND is_active = 1 ORDER BY id DESC').all(cafeId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/social-media-links', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    const { platform, post_type, title, url, thumbnail_url, description } = req.body;
    if (!url) return res.status(400).json({ error: 'URL required' });
    db.exec(`CREATE TABLE IF NOT EXISTS social_media_posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT DEFAULT 'townside',
      platform TEXT DEFAULT 'instagram', post_type TEXT DEFAULT 'reel',
      title TEXT, url TEXT NOT NULL, thumbnail_url TEXT, description TEXT,
      is_active INTEGER DEFAULT 1, share_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    const r = db.prepare('INSERT INTO social_media_posts (cafe_id, platform, post_type, title, url, thumbnail_url, description) VALUES (?,?,?,?,?,?,?)').run(cafeId, platform || 'instagram', post_type || 'reel', title || '', url, thumbnail_url || '', description || '');
    res.json({ success: true, id: r.lastInsertRowid });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/social-media-links/:id', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    db.prepare('DELETE FROM social_media_posts WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 📤 Share Social Media Post via WhatsApp
app.post('/api/whatsapp-gateway/share-social', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const { phone, post_id, segment } = req.body;
    const post = db.prepare('SELECT * FROM social_media_posts WHERE id = ? AND cafe_id = ?').get(post_id, cafeId);
    if (!post) return res.status(404).json({ error: 'Post not found' });

    const platformEmoji = post.platform === 'instagram' ? '📸' : '👥';
    const typeEmoji = post.post_type === 'reel' ? '🎬' : (post.post_type === 'story' ? '⭕' : '📌');
    const msg = `${platformEmoji} *${post.title || 'Check us out!'}*\n\n` +
      `${typeEmoji} Watch our latest ${post.post_type || 'post'} on ${post.platform === 'instagram' ? 'Instagram' : 'Facebook'}!\n` +
      (post.description ? `\n${post.description}\n` : '') +
      `\n👉 *View Now:* ${post.url}\n\n` +
      `📍 Follow us for daily updates & specials!\n` +
      `❤️ ${s.cafe_name || 'Our Cafe'}`;

    if (phone) {
      await waGateway.sendCafeTextMessage(cafeId, phone, msg);
      logWAMessage('text', phone, '', msg, 'sent', 'social_share');
      db.prepare('UPDATE social_media_posts SET share_count = share_count + 1 WHERE id = ? AND cafe_id = ?').run(post_id, cafeId);
      res.json({ success: true });
    } else if (segment) {
      let targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1").all(cafeId);
      targets = targets.filter(t => t.phone && t.phone.replace(/\D/g, '').length >= 10);
      res.json({ success: true, queued: targets.length });
      (async () => {
        for (const t of targets) {
          try { await waGateway.sendCafeTextMessage(cafeId, t.phone, renderBusinessText(cafeId, msg).replace(/{name}/gi, t.name || 'Valued Guest')); } catch (_) { }
          await new Promise(r => setTimeout(r, 2500));
        }
        db.prepare('UPDATE social_media_posts SET share_count = share_count + 1 WHERE id = ? AND cafe_id = ?').run(post_id, cafeId);
      })();
    } else {
      res.status(400).json({ error: 'phone or segment required' });
    }
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 📚 WA Media Library
app.get('/api/whatsapp-gateway/media-library', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    db.exec(`CREATE TABLE IF NOT EXISTS wa_media_library (id INTEGER PRIMARY KEY AUTOINCREMENT, cafe_id TEXT DEFAULT 'townside', name TEXT, file_path TEXT, file_url TEXT, mime_type TEXT DEFAULT 'application/pdf', file_type TEXT DEFAULT 'document', size_kb INTEGER DEFAULT 0, share_count INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    res.json(db.prepare('SELECT * FROM wa_media_library WHERE cafe_id = ? ORDER BY id DESC').all(cafeId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/whatsapp-gateway/media-library/:id', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    const item = db.prepare('SELECT * FROM wa_media_library WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (item && item.file_path && fs.existsSync(item.file_path)) {
      try { fs.unlinkSync(item.file_path); } catch (_) { }
    }
    db.prepare('DELETE FROM wa_media_library WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});


// ==========================================
// MULTI-CAFE SAAS & FRANCHISE PORTAL APIS
// ==========================================
// Phase 2d (BUG-19): QR codes are drawn by this server, not sent to an outside QR website
// (UPI payment strings and links never leave the business's own server).
app.get('/api/public/qr.svg', async (req, res) => {
  const data = String(req.query.data || '');
  if (!data || data.length > 600) return res.status(400).type('text/plain').send('QR text must be 1-600 characters');
  try {
    const svg = await QRCode.toString(data, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('image/svg+xml').send(svg);
  } catch (_) {
    res.status(400).type('text/plain').send('Could not draw this QR code');
  }
});

app.get('/api/public/cafe-info', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const c = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
  const s = getCafeSettings(cafeId);
  res.json({
    id: cafeId,
    slug: c?.slug || cafeId,
    cafe_name: s?.cafe_name || c?.name || 'Our Cafe',
    cafe_tagline: tenantDefaults.resolveTagline(cafeId, s?.cafe_tagline, c?.tagline),
    cafe_food_type: tenantDefaults.resolveFoodType(cafeId, s?.cafe_food_type, c?.food_type),
    cafe_logo: tenantDefaults.resolveLogo(cafeId, s?.cafe_logo, c?.logo),
    cafe_logo_fallback: s?.cafe_logo_fallback || tenantDefaults.initialsLogoDataUri(s?.cafe_name || c?.name, c?.theme_color),
    cafe_address: s?.cafe_address || c?.address || '',
    currency_symbol: s?.currency_symbol || c?.currency || '₹'
  });
});

app.get('/api/cafes', (req, res) => {
  try {
    const cafes = db.prepare("SELECT * FROM cafes WHERE status = 'active' ORDER BY created_at ASC").all();
    res.json(cafes.map(security.sanitizeCafePublic));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/cafes/:id', (req, res) => {
  try {
    const cafe = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(req.params.id, req.params.id);
    if (!cafe) return res.status(404).json({ error: 'Cafe not found' });
    res.json(security.sanitizeCafePublic(cafe));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/cafes', (req, res) => {
  // Public multi-tenant demo self-registration is disabled; portal serves Townside Cafe staff/owner only.
  return res.status(403).json({
    success: false,
    error: 'Public demo registration is disabled. Authorized Townside Cafe staff/owner only.'
  });
});

app.put('/api/cafes/:id', security.requireAuth, (req, res) => {
  try {
    const { name, tagline, food_type, logo, currency, phone, email, address, city, manager_passcode, theme_color } = req.body;
    const cafeId = req.params.id;
    const target = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(cafeId, cafeId);
    if (!target) return res.status(404).json({ error: 'Cafe not found' });
    if (!req.authUser.is_super_admin && String(target.id) !== String(req.cafeId)) {
      return res.status(403).json({ error: 'Forbidden: cannot modify another tenant' });
    }
    const hashedPin = manager_passcode && String(manager_passcode).trim() ? security.hashSecret(String(manager_passcode).trim()) : null;

    db.prepare(`
      UPDATE cafes SET
        name = COALESCE(?, name),
        tagline = COALESCE(?, tagline),
        food_type = COALESCE(?, food_type),
        logo = COALESCE(?, logo),
        currency = COALESCE(?, currency),
        phone = COALESCE(?, phone),
        email = COALESCE(?, email),
        address = COALESCE(?, address),
        city = COALESCE(?, city),
        manager_passcode = CASE WHEN ? IS NOT NULL THEN '[HASHED]' ELSE manager_passcode END,
        manager_passcode_hash = COALESCE(?, manager_passcode_hash),
        theme_color = COALESCE(?, theme_color)
      WHERE id = ?
    `).run(
      name, tagline, food_type, logo, currency, phone, email, address, city, hashedPin, hashedPin, theme_color,
      target.id
    );

    const updated = db.prepare('SELECT * FROM cafes WHERE id = ?').get(target.id);
    res.json({ success: true, cafe: security.sanitizeCafeAdmin(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Activate / Switch Current Store for Session
app.post('/api/cafes/:id/activate', security.requireAuth, (req, res) => {
  try {
    const cafe = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(req.params.id, req.params.id);
    if (!cafe) return res.status(404).json({ error: 'Cafe not found' });
    if (!req.authUser.is_super_admin && String(cafe.id) !== String(req.cafeId)) {
      return res.status(403).json({ error: 'Forbidden: cross-tenant activation denied' });
    }

    updateCafeSettings(cafe.id, {
      cafe_name: cafe.name,
      cafe_tagline: tenantDefaults.resolveTagline(cafe.id, cafe.tagline),
      cafe_food_type: tenantDefaults.resolveFoodType(cafe.id, cafe.food_type),
      cafe_phone: cafe.phone || '',
      cafe_email: cafe.email || '',
      cafe_address: cafe.address || ''
    });

    res.json({ success: true, active_cafe: security.sanitizeCafeAdmin(cafe) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Server-side Rider Onboarding & PIN Login (keeps /api/staff strictly private)
app.post('/api/rider/apply', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rl = security.consumeRateLimit(`rider_apply:${security.getClientIp(req)}`, 8, 15 * 60 * 1000);
  if (!rl.allowed) return res.status(429).json({ error: `Too many applications. Retry in ${rl.retryAfterSec}s.` });
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const phone = String(b.phone || '').replace(/\D/g, '').slice(-10);
    const pin = String(b.pin || '').trim();
    const aadhar = String(b.aadhar || '').replace(/\s+/g, '').trim();
    if (!name || phone.length !== 10 || pin.length < 4 || aadhar.length !== 12) {
      return res.status(400).json({ error: 'Valid name, 10-digit phone, 4+ digit PIN, and 12-digit Aadhaar are required.' });
    }
    const existing = db.prepare('SELECT * FROM staff WHERE cafe_id = ? AND phone = ?').get(cafeId, phone);
    if (existing && (existing.passcode_hash || (existing.passcode && existing.passcode !== '[HASHED]'))) {
      return res.status(409).json({ error: 'Is phone number par rider pehle se registered hai. Rider Login tab se login karein.' });
    }
    const hashedPin = security.hashSecret(pin);
    const addressField = b.address ? String(b.address) : '';
    const emergencyField = b.emergency_contact ? String(b.emergency_contact) : '';
    const salary = Number(b.salary || 0);
    let staffId;
    if (existing) {
      db.prepare("UPDATE staff SET name=?, role='Delivery Rider', salary=?, status='active', address=?, aadhar=?, emergency_contact=?, passcode='[HASHED]', passcode_hash=? WHERE id=? AND cafe_id=?")
        .run(name, salary, addressField, `UID:${aadhar}`, emergencyField, hashedPin, existing.id, cafeId);
      staffId = existing.id;
    } else {
      const info = db.prepare("INSERT INTO staff (cafe_id, name, role, email, phone, salary, join_date, status, address, aadhar, emergency_contact, passcode, passcode_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?, '[HASHED]', ?)")
        .run(cafeId, name, 'Delivery Rider', `${phone}@rider.townside`, phone, salary, new Date().toISOString().slice(0, 10), 'active', addressField, `UID:${aadhar}`, emergencyField, hashedPin);
      staffId = info.lastInsertRowid;
    }
    memberships.syncStaff(staffId);
    const cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId) || { id: cafeId, name: cafeId };
    const sess = security.createSessionRecord(db, {
      user: { id: staffId + 1000, staff_id: staffId, name, phone, role: 'rider', cafe_id: cafeId, cafe_name: cafeRow.name },
      cafe: cafeRow,
      req
    });
    res.json({ success: true, staff_id: staffId, token: sess.token, user: sess.user, cafe: sess.cafe });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/rider/login', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const phone = String(req.body?.phone || '').replace(/\D/g, '').slice(-10);
  const pin = String(req.body?.pin || '').trim();
  if (phone.length !== 10 || !pin) return res.status(400).json({ error: '10-digit phone and PIN required' });

  const rl = security.consumeRateLimit(`rider_login:${security.getClientIp(req)}:${phone}`, 8, 10 * 60 * 1000);
  if (!rl.allowed) return res.status(429).json({ error: `Too many login attempts. Retry in ${rl.retryAfterSec}s.` });

  try {
    const candidates = db.prepare("SELECT * FROM staff WHERE cafe_id = ? AND phone = ?").all(cafeId, phone);
    const rider = candidates.find(s => /rider|delivery/i.test(String(s.role || '')));
    if (!rider) return res.status(404).json({ error: 'Rider registered nahi hai! Hiring form bharein' });
    if (rider.status === 'inactive') return res.status(403).json({ error: 'Aapka Rider account Owner dwara paused hai' });

    const pinMatch = (rider.aadhar || '').match(/PIN:([0-9A-Za-z]+)/);
    const legacyAadharPin = pinMatch ? pinMatch[1] : null;
    const storedHash = rider.passcode_hash || (rider.passcode && rider.passcode !== '[HASHED]' ? rider.passcode : legacyAadharPin);
    if (!storedHash || !security.verifySecret(pin, storedHash).valid) {
      return res.status(401).json({ error: 'Galat Rider PIN!' });
    }
    if (!rider.passcode_hash) {
      try {
        const cleanUid = String(rider.aadhar || '').replace(/\|?PIN:[^|]+/, '');
        db.prepare("UPDATE staff SET passcode_hash = ?, passcode = '[HASHED]', aadhar = ? WHERE id = ?").run(security.hashSecret(pin), cleanUid, rider.id);
      } catch (_) { }
    }

    let kyc = null;
    if ((rider.address || '').startsWith('KYC:')) {
      try { kyc = JSON.parse(rider.address.slice(4)); } catch (_) { }
    }
    const cafeRow = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId) || { id: cafeId, name: cafeId };
    const sess = security.createSessionRecord(db, {
      user: { id: rider.id + 1000, staff_id: rider.id, name: rider.name, phone, role: 'rider', cafe_id: cafeId, cafe_name: cafeRow.name },
      cafe: cafeRow,
      req
    });
    res.json({
      success: true,
      token: sess.token,
      user: sess.user,
      rider: { id: rider.id, name: rider.name, phone, role: rider.role, cafe_id: cafeId, kyc },
      cafe: sess.cafe
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/settings', security.requireAuth, (req, res) => {
  res.json(security.sanitizeSettingsForClient(getCafeSettings(req.cafeId || getActiveCafeId('townside'))));
});

app.put('/api/settings', security.requireAuth, (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const {
    cafe_name, cafe_tagline, cafe_food_type, cafe_logo, cafe_address, cafe_phone, cafe_email, gst_number, tax_rate,
    service_charge, upi_id, upi_qr_image, currency_symbol, receipt_footer,
    backup_path, auto_backup, backup_retention_days,
    manager_passcode, passcode_enabled, passcode_delegated_to, passcode_delegated_name, passcode_modules,
    actor_id, actor_name
  } = req.body;

  const old = getCafeSettings(cafeId);
  const patch = {};
  if (cafe_name) patch.cafe_name = cafe_name;
  if (cafe_tagline) patch.cafe_tagline = cafe_tagline;
  if (cafe_food_type) patch.cafe_food_type = cafe_food_type;
  if (cafe_logo) patch.cafe_logo = cafe_logo;
  if (cafe_address !== undefined) patch.cafe_address = cafe_address;
  if (cafe_phone !== undefined) patch.cafe_phone = cafe_phone;
  if (cafe_email !== undefined) patch.cafe_email = cafe_email;
  if (gst_number !== undefined) patch.gst_number = gst_number;
  if (tax_rate !== undefined) patch.tax_rate = Number(tax_rate);
  if (service_charge !== undefined) patch.service_charge = Number(service_charge);
  if (upi_id !== undefined) patch.upi_id = upi_id;
  if (upi_qr_image !== undefined) patch.upi_qr_image = upi_qr_image;
  if (currency_symbol) patch.currency_symbol = currency_symbol;
  if (receipt_footer !== undefined) patch.receipt_footer = receipt_footer;
  if (backup_path !== undefined) patch.backup_path = backup_path;
  if (auto_backup !== undefined) patch.auto_backup = auto_backup ? 1 : 0;
  if (backup_retention_days) patch.backup_retention_days = Number(backup_retention_days);
  if (manager_passcode && String(manager_passcode).trim() && String(manager_passcode).trim() !== '[HASHED]') {
    const cleanPin = String(manager_passcode).trim();
    const hashed = security.hashSecret(cleanPin);
    patch.manager_passcode_hash = hashed;
    patch.manager_passcode = '[HASHED]';
    try { db.prepare("UPDATE cafes SET manager_passcode_hash = ?, manager_passcode = '[HASHED]', passcode_reset_required = 0 WHERE id = ?").run(hashed, cafeId); } catch (_) { }
  }
  if (passcode_enabled !== undefined) patch.passcode_enabled = passcode_enabled ? 1 : 0;
  if (passcode_delegated_to) patch.passcode_delegated_to = Number(passcode_delegated_to);
  if (passcode_delegated_name) patch.passcode_delegated_name = passcode_delegated_name;
  if (passcode_modules) patch.passcode_modules = passcode_modules;

  const updatedSettings = updateCafeSettings(cafeId, patch);

  if (manager_passcode && String(manager_passcode).trim() !== '[HASHED]') {
    auditLog(
      req.authUser?.id || actor_id,
      req.authUser?.name || actor_name || 'Owner (Admin)',
      'CHANGE_PASSCODE',
      'security',
      1,
      { manager_passcode: '****' },
      { manager_passcode: '****' },
      `Master Passcode updated by ${req.authUser?.name || actor_name || 'Owner'}`,
      'Master Security PIN'
    );
  } else {
    auditLog(
      req.authUser?.id || actor_id,
      req.authUser?.name || actor_name || 'Owner (Admin)',
      'UPDATE',
      'settings',
      1,
      security.sanitizeSettingsForClient(old),
      security.sanitizeSettingsForClient(req.body),
      `Cafe Settings updated by ${req.authUser?.name || actor_name || 'Owner'}`,
      updatedSettings.cafe_name || 'Cafe Settings'
    );
  }

  broadcast('settings_updated', { cafe_id: cafeId });
  res.json({ success: true, settings: security.sanitizeSettingsForClient(updatedSettings) });
});

// ── Dedicated Passcode & Password Update Endpoints ──
app.post('/api/auth/change-passcode', security.requireAuth, (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { new_passcode, target = 'master', staff_id, actor_name, actor_id } = req.body;
  const pin = new_passcode ? String(new_passcode).trim() : '';
  const pinProblem = security.validatePasscode(pin);
  if (pinProblem) return res.status(400).json({ error: pinProblem });
  if (target !== 'staff' && !(req.authUser.is_super_admin || req.authUser.role === 'owner')) {
    return res.status(403).json({ error: 'Only the business owner can change the master passcode.' });
  }

  const hashedPin = security.hashSecret(pin);
  if (target === 'staff' && staff_id) {
    const st = db.prepare('SELECT id, name, role FROM staff WHERE id = ? AND cafe_id = ?').get(staff_id, cafeId);
    if (!st) return res.status(404).json({ error: 'Staff member not found in this cafe' });
    db.prepare("UPDATE staff SET passcode_hash = ?, passcode = '[HASHED]' WHERE id = ? AND cafe_id = ?").run(hashedPin, staff_id, cafeId);
    auditLog(req.authUser?.id || actor_id, req.authUser?.name || actor_name || 'Owner', 'CHANGE_PASSCODE', 'security', staff_id, null, { staff_id, pin_assigned: true }, `Staff PIN assigned/updated for "${st.name}"`, st.name);
    return res.json({ success: true, staff_name: st.name });
  } else {
    updateCafeSettings(cafeId, { manager_passcode_hash: hashedPin, manager_passcode: '[HASHED]' });
    try { db.prepare("UPDATE cafes SET manager_passcode_hash = ?, manager_passcode = '[HASHED]', passcode_reset_required = 0 WHERE id = ?").run(hashedPin, cafeId); } catch (_) {}
    auditLog(req.authUser?.id || actor_id, req.authUser?.name || actor_name || 'Owner', 'CHANGE_PASSCODE', 'security', 1, { passcode: '****' }, { passcode: '****' }, `Master Passcode updated for ${cafeId}`, 'Master Security PIN');
    broadcast('passcode_updated', { cafe_id: cafeId });
    return res.json({ success: true, updated_for: 'Owner / Master PIN' });
  }
});

app.post('/api/auth/change-password', security.requireAuth, (req, res) => {
  const { user_id, current_password, new_password, actor_name, actor_id } = req.body;
  if (!new_password || String(new_password).trim().length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long' });
  }

  const targetId = user_id || req.authUser.id;
  const isPrivileged = req.authUser.is_super_admin || req.authUser.role === 'owner';
  if (Number(targetId) !== Number(req.authUser.id) && !isPrivileged) {
    return res.status(403).json({ error: 'Only Owner/SuperAdmin can change another user password.' });
  }

  const user = db.prepare('SELECT id, name, email, password, cafe_id FROM users WHERE id = ?').get(targetId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!req.authUser.is_super_admin && String(user.cafe_id || 'townside') !== String(req.cafeId)) {
    return res.status(403).json({ error: 'Forbidden: cross-tenant password change denied.' });
  }
  if (!isPrivileged && (!current_password || !security.verifySecret(String(current_password), user.password).valid)) {
    return res.status(401).json({ error: 'Current password verification failed.' });
  }

  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(security.hashSecret(String(new_password).trim()), targetId);
  auditLog(req.authUser?.id || actor_id || targetId, req.authUser?.name || actor_name || user.name, 'CHANGE_PASSWORD', 'security', targetId, { password: '****' }, { password: '****' }, `Account login password updated for "${user.email}" (${user.name})`, user.name);
  res.json({ success: true, message: `Password successfully updated for ${user.email}!` });
});

// ── Central Google Gemini AI Engine Configuration ──
app.get('/api/settings/ai-config', (req, res) => {
  const s = getCafeSettings(req.cafeId || getActiveCafeId('townside'));
  const hasGemini = !!(s?.gemini_api_key && s.gemini_api_key.trim());
  const mask = (k) => (k && k.length > 8 ? `${k.slice(0, 6)}...${k.slice(-4)}` : (k ? '***' : ''));

  let perms = {};
  try { perms = JSON.parse(s?.ai_module_permissions || '{}'); } catch (_) { }

  res.json({
    ai_provider: 'gemini',
    gemini_model: s?.gemini_model || 'gemini-3.8-flash',
    gemini_api_key_masked: mask(s?.gemini_api_key),
    has_gemini_key: hasGemini,
    overhead_pct: s?.overhead_pct !== undefined ? s.overhead_pct : 12.0,
    ai_custom_system_prompt: s?.ai_custom_system_prompt || '',
    ai_module_permissions: perms
  });
});

app.post('/api/settings/ai-config', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const {
    gemini_api_key,
    gemini_model,
    overhead_pct,
    ai_custom_system_prompt,
    ai_module_permissions,
    actor_name,
    actor_id
  } = req.body;

  const current = getCafeSettings(cafeId);

  const isGeminiMasked = typeof gemini_api_key === 'string' && (gemini_api_key.includes('...') || gemini_api_key.includes('*'));
  const newGeminiKey = (gemini_api_key !== undefined && gemini_api_key.trim() && !isGeminiMasked) ? gemini_api_key.trim() : current?.gemini_api_key;

  const newGeminiModel = (typeof gemini_model === 'string' && gemini_model.trim()) ? gemini_model.trim() : (current?.gemini_model || 'gemini-3.8-flash');
  const newOverhead = overhead_pct !== undefined ? Number(overhead_pct) : (current?.overhead_pct || 12.0);
  const newPrompt = ai_custom_system_prompt !== undefined ? ai_custom_system_prompt : current?.ai_custom_system_prompt;
  const newPerms = typeof ai_module_permissions === 'object' ? JSON.stringify(ai_module_permissions) : (ai_module_permissions || current?.ai_module_permissions);

  updateCafeSettings(cafeId, {
    ai_provider: 'gemini',
    gemini_api_key: newGeminiKey,
    gemini_model: newGeminiModel,
    overhead_pct: newOverhead,
    ai_custom_system_prompt: newPrompt,
    ai_module_permissions: newPerms
  });

  auditLog(
    actor_id || 1,
    actor_name || 'Admin',
    'UPDATE',
    'settings',
    1,
    { gemini_model: current?.gemini_model },
    { provider: 'gemini', gemini_model: newGeminiModel, cafe_id: cafeId },
    `Google Gemini AI Engine updated (${cafeId}): Model=${newGeminiModel}`,
    'AI Settings'
  );

  broadcast('settings_updated', { cafe_id: cafeId, section: 'ai_config' });

  res.json({
    success: true,
    ai_provider: 'gemini',
    gemini_model: newGeminiModel,
    overhead_pct: newOverhead
  });
});

// ── Google Gemini Live Models Endpoint ──
app.get('/api/ai/models', async (req, res) => {
  const current = getCafeSettings(req.cafeId || getActiveCafeId('townside'));
  res.json({
    success: true,
    provider: 'gemini',
    active_model: current?.gemini_model || 'gemini-3.8-flash'
  });
});

app.post('/api/ai/fetch-models', async (req, res) => {
  const { gemini_api_key } = req.body;
  const current = getCafeSettings(req.cafeId || getActiveCafeId('townside'));
  const testKey = (gemini_api_key && !gemini_api_key.includes('...')) ? gemini_api_key.trim() : (current?.gemini_api_key || '');

  if (!testKey) {
    const defaultModels = [
      { id: 'gemini-3.8-flash', name: 'Google Gemini 2.5 Flash', is_free: true, badge: '⚡ RECOMMENDED (Ultra Fast)' },
      { id: 'gemini-2.5-pro', name: 'Google Gemini 2.5 Pro', is_free: false, badge: '🧠 DEEP REASONING & ANALYTICS' },
      { id: 'gemini-1.5-flash', name: 'Google Gemini 1.5 Flash', is_free: true, badge: '🟢 STANDARD FREE' },
      { id: 'gemini-1.5-pro', name: 'Google Gemini 1.5 Pro', is_free: false, badge: '🟡 PRO MODEL' }
    ];
    return res.json({
      success: true,
      provider: 'gemini',
      total: defaultModels.length,
      models: defaultModels,
      free_models: defaultModels.filter(m => m.is_free),
      paid_models: defaultModels.filter(m => !m.is_free)
    });
  }

  try {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${testKey}`, { signal: AbortSignal.timeout(8000) });
    const data = await resp.json();
    if (resp.ok && data.models) {
      const models = data.models.map(m => {
        const id = (m.name || '').replace('models/', '');
        return {
          id,
          name: m.displayName || id,
          is_free: id.includes('flash'),
          badge: id.includes('flash') ? '🟢 FREE TIER (Fast)' : '🟡 PRO MODEL',
          pricing: id.includes('flash') ? 'FREE TIER' : 'PAID TIER'
        };
      });
      return res.json({
        success: true,
        provider: 'gemini',
        total: models.length,
        models,
        free_models: models.filter(m => m.is_free),
        paid_models: models.filter(m => !m.is_free)
      });
    } else {
      return res.status(400).json({ success: false, error: data?.error?.message || 'Invalid Gemini API key' });
    }
  } catch (err) {
    return res.status(502).json({ success: false, error: err.message });
  }
});

// ── Test Connection for Google Gemini API ──
app.post('/api/ai/test-connection', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { gemini_api_key, api_key } = req.body;
  const current = getCafeSettings(cafeId);
  let testKey = '';
  if (gemini_api_key && typeof gemini_api_key === 'string' && !gemini_api_key.includes('*') && !gemini_api_key.includes('...')) {
    testKey = gemini_api_key.trim();
  } else if (api_key && typeof api_key === 'string' && !api_key.includes('*') && !api_key.includes('...')) {
    testKey = api_key.trim();
  } else {
    testKey = (current?.gemini_api_key || '').trim();
  }

  if (!testKey) {
    return res.status(400).json({
      success: false,
      error: 'Google Gemini API key is required. Free key prapt karein: https://aistudio.google.com/app/apikey'
    });
  }

  try {
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${testKey}`, { signal: AbortSignal.timeout(9000) });
    const data = await resp.json();
    if (resp.ok && data.models) {
      const models = data.models.map(m => {
        const name = m.name.replace(/^models\//, '');
        const isFree = name.includes('flash');
        return {
          id: name,
          name: m.displayName || name,
          is_free: isFree,
          tier: isFree ? '🟢 FREE TIER (Fast)' : '🟡 PRO MODEL',
          description: m.description || ''
        };
      });
      const freeModels = models.filter(m => m.is_free);
      const proModels = models.filter(m => !m.is_free);

      // Auto-persist verified unmasked key for this cafe only
      if (testKey && testKey !== current?.gemini_api_key && testKey.length > 15) {
        try {
          updateCafeSettings(cafeId, { gemini_api_key: testKey, ai_provider: 'gemini' });
        } catch (_) { }
      }

      return res.json({
        success: true,
        provider: 'gemini',
        models_count: models.length,
        free_count: freeModels.length,
        free_models: freeModels,
        paid_models: proModels,
        message: `Connected to Google Gemini AI successfully! ${models.length} models verified (${freeModels.length} Free Fast models available).`
      });
    } else {
      return res.status(400).json({
        success: false,
        error: data?.error?.message || 'Invalid Gemini API Key. Please verify key from https://aistudio.google.com/app/apikey'
      });
    }
  } catch (err) {
    return res.status(502).json({ success: false, error: `Connection check failed: ${err.message}` });
  }
});

// ── Global AI Assistant Chat Endpoints ──
app.post('/api/ai/chat', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { message, history, pageContext, actor_id, actor_name } = req.body;
  if (!message || !message.trim()) {
    return res.status(400).json({ success: false, error: 'Message is required' });
  }

  try {
    const replyObj = await geminiService.chatAssistant({
      cafeId,
      message: message.trim(),
      history: Array.isArray(history) ? history : [],
      pageContext: pageContext || 'dashboard',
      actor_id,
      actor_name
    });

    try {
      db.prepare('INSERT INTO ai_assistant_chats (cafe_id, role, message, context_page) VALUES (?, ?, ?, ?)')
        .run(cafeId, 'user', message.trim(), pageContext || 'dashboard');
      db.prepare('INSERT INTO ai_assistant_chats (cafe_id, role, message, context_page) VALUES (?, ?, ?, ?)')
        .run(cafeId, 'model', replyObj.reply, pageContext || 'dashboard');
    } catch (_) { }

    res.json(replyObj);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});





app.get('/api/ai/chat/history', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  try {
    const rows = db.prepare('SELECT role, message, context_page, created_at FROM ai_assistant_chats WHERE cafe_id = ? ORDER BY id ASC LIMIT 50').all(cafeId);
    res.json({ success: true, history: rows });
  } catch (e) {
    res.json({ success: true, history: [] });
  }
});

app.post('/api/ai/chat/clear', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  try {
    db.prepare('DELETE FROM ai_assistant_chats WHERE cafe_id = ?').run(cafeId);
    res.json({ success: true, message: 'Conversation history cleared.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── Dedicated Module-Level AI Action Endpoint ──
app.post('/api/ai/module-action', async (req, res) => {
  const { module, action, payload, actor_id, actor_name } = req.body;
  if (!module) return res.status(400).json({ success: false, error: 'Module name is required' });

  try {
    const result = await geminiService.handleModuleAction(module, action, payload || {}, { id: actor_id, name: actor_name });
    res.json({ success: true, module, action, result: result.text, model: result.model });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});





// ── Central AI Status ──
app.get('/api/ai/status', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const s = getCafeSettings(cafeId);
  const hasKey = !!(s?.gemini_api_key && s.gemini_api_key.trim());
  const mask = (k) => (k && k.trim()) ? k.slice(0, 6) + '...' + k.slice(-4) : '';
  const totalReqs = db.prepare('SELECT COUNT(*) as c FROM ai_generation_history WHERE cafe_id = ?').get(cafeId)?.c || 0;
  const totalCost = db.prepare('SELECT COALESCE(SUM(estimated_cost), 0) as s FROM ai_generation_history WHERE cafe_id = ?').get(cafeId)?.s || 0;

  res.json({
    provider: 'gemini',
    model: s?.gemini_model || s?.omniroute_model || 'gemini-3.8-flash',
    has_gemini_key: hasKey,
    gemini_key_masked: mask(s?.gemini_api_key),
    overhead_pct: s?.overhead_pct !== undefined ? s.overhead_pct : 12,
    custom_prompt: s?.ai_custom_system_prompt || '',
    total_requests: totalReqs,
    total_cost: Math.round(totalCost * 1000) / 1000
  });
});

// ── Central AI Generate ──
app.post('/api/ai/generate', async (req, res) => {
  const { module, prompt, systemInstruction, actor_id, actor_name } = req.body;
  if (!prompt || !prompt.trim()) return res.status(400).json({ success: false, error: 'Prompt is required' });

  try {
    const result = await geminiService.generateText({
      prompt: prompt.trim(),
      systemInstruction,
      module: module || 'general',
      actor_id,
      actor_name
    });
    res.json({
      success: true,
      provider: 'gemini',
      model: result.model,
      module: module || 'general',
      response: result.text
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Gemini AI Integrated Business Audit & Financial Diagnostics ──
app.get('/api/ai/business-audit', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const settings = getCafeSettings(cafeId) || {};
    const cafeName = settings.cafe_name || 'Your Restaurant';
    const currSym = settings.currency_symbol || '₹';

    const today = db.prepare(`
      SELECT 
        COUNT(*) as order_count,
        COALESCE(SUM(total), 0) as revenue,
        COALESCE(AVG(total), 0) as aov
      FROM orders 
      WHERE cafe_id = ? AND DATE(created_at) = DATE('now') AND status != 'voided'
    `).get(cafeId);

    const week = db.prepare(`
      SELECT 
        COUNT(*) as order_count,
        COALESCE(SUM(total), 0) as revenue,
        COALESCE(AVG(total), 0) as aov
      FROM orders 
      WHERE cafe_id = ? AND created_at >= DATETIME('now', '-7 days') AND status != 'voided'
    `).get(cafeId);

    const topItems = db.prepare(`
      SELECT 
        oi.name,
        SUM(oi.qty) as qty_sold,
        SUM(oi.line_total) as total_rev
      FROM order_items oi
      JOIN orders o ON oi.order_id = o.id
      WHERE o.cafe_id = ? AND o.created_at >= DATETIME('now', '-30 days') AND o.status != 'voided'
      GROUP BY oi.name
      ORDER BY qty_sold DESC
      LIMIT 6
    `).all(cafeId);

    const lowStock = db.prepare(`
      SELECT COUNT(*) as count 
      FROM inventory_items 
      WHERE cafe_id = ? AND current_stock <= min_stock
    `).get(cafeId)?.count || 0;

    const feedback = db.prepare(`
      SELECT 
        COUNT(*) as count,
        COALESCE(AVG(rating_food), 0) as avg_food,
        COALESCE(AVG(rating_service), 0) as avg_service
      FROM customer_feedback
      WHERE cafe_id = ?
    `).get(cafeId);

    const totalOrdersEver = db.prepare("SELECT COUNT(*) as cnt, COALESCE(SUM(total), 0) as rev FROM orders WHERE cafe_id = ? AND status != 'voided'").get(cafeId);

    const auditContext = {
      cafe_id: cafeId,
      cafe_name: cafeName,
      currency_symbol: currSym,
      today_orders: Number(today?.order_count || 0),
      today_revenue: Math.round(Number(today?.revenue || 0)),
      today_aov: Math.round(Number(today?.aov || 0)),
      lifetime_orders: Number(totalOrdersEver?.cnt || 0),
      lifetime_revenue: Math.round(Number(totalOrdersEver?.rev || 0)),
      week_revenue: Math.round(Number(week?.revenue || 0)),
      week_orders: Number(week?.order_count || 0),
      top_selling_items: topItems.length > 0 ? topItems.map(i => `${i.name} (${i.qty_sold} sold, ${currSym}${Math.round(i.total_rev)})`).join(', ') : 'No order sales recorded yet',
      low_stock_alerts_count: lowStock,
      customer_satisfaction: feedback?.count > 0 ? `${Number(feedback.avg_food || 0).toFixed(1)}/5.0 (${feedback.count} reviews)` : 'No reviews yet'
    };

    let aiResult = null;
    try {
      if (geminiService && geminiService.getApiKey(cafeId)) {
        const prompt = `Analyze these real live operations metrics for '${auditContext.cafe_name}':
- Today Sales: ${currSym}${auditContext.today_revenue} across ${auditContext.today_orders} orders (AOV: ${currSym}${auditContext.today_aov})
- Last 7 Days Sales: ${currSym}${auditContext.week_revenue} across ${auditContext.week_orders} orders
- Top Menu Performers: ${auditContext.top_selling_items}
- Low Stock Critical Alerts: ${auditContext.low_stock_alerts_count} ingredients
- Customer Satisfaction: ${auditContext.customer_satisfaction}

Provide an Executive Business Audit & Profit Diagnostics report. Output strictly valid JSON matching:
{
  "health_score": 92,
  "health_status": "Flourishing / High Profit Margin",
  "executive_summary": "Summary of current performance and growth momentum",
  "financial_diagnostics": [
    "Key finding on AOV and revenue velocity",
    "Food cost margin analysis"
  ],
  "menu_engineering": [
    "Star menu items that generate max profit",
    "High-margin combo pairing recommendation to increase cart value"
  ],
  "inventory_and_leakage_audit": [
    "Stock warning or wastage mitigation tip"
  ],
  "peak_rush_forecast": "Prediction of today's evening and dinner rush pattern",
  "action_checklist": [
    "Actionable priority 1 for owner today",
    "Actionable priority 2 for kitchen/service",
    "Actionable priority 3 for promotional upsell"
  ]
}
STRICT RULE: Do NOT include cartoon emojis. Use professional, inspiring restaurant consultant tone. Output ONLY valid JSON.`;

        aiResult = await geminiService.generateJSON({
          cafeId,
          prompt,
          systemInstruction: `You are the Chief Financial Officer and Culinary Director for ${cafeName}. Analyze real cafe numbers and return strict JSON audit report.`,
          temperature: 0.3
        });
      }
    } catch (aiErr) {
      console.warn('Gemini business audit error, using high-precision heuristic:', aiErr.message);
    }

    if (!aiResult || !aiResult.health_score) {
      const score = Math.min(96, Math.max(72, Math.round(80 + (auditContext.week_orders > 0 ? 8 : 0) - (lowStock > 3 ? 6 : 0))));
      aiResult = {
        health_score: score,
        health_status: score >= 88 ? 'Flourishing / High Profit' : 'Active / Growth Opportunity',
        executive_summary: `${cafeName} recorded ${auditContext.week_orders} orders totaling ${currSym}${auditContext.week_revenue} over the last 7 days (${currSym}${auditContext.today_aov} today AOV).`,
        financial_diagnostics: [
          auditContext.today_orders > 0
            ? `Today's Average Order Value stands at ${currSym}${auditContext.today_aov} across ${auditContext.today_orders} order(s).`
            : `No orders placed yet today; 7-day baseline revenue is ${currSym}${auditContext.week_revenue}.`,
          `Review active ingredient recipe links to keep food cost within 28-32% of net sales.`
        ],
        menu_engineering: [
          `Top performers: ${auditContext.top_selling_items}. Feature high-margin combos near the top of your digital menu.`,
          `Bundle beverages with main items to lift average ticket size by 15-20%.`
        ],
        inventory_and_leakage_audit: [
          lowStock > 0 ? `${lowStock} ingredient(s) are at or below minimum threshold. Reorder before evening rush.` : 'Ingredient inventory is healthy with zero stockout risks detected.',
          'Track daily wastage and reconcile cash drawer balances at every shift handoff.'
        ],
        peak_rush_forecast: 'Monitor hourly POS ticket volume to align prep batches 30 minutes prior to peak dining windows.',
        action_checklist: [
          'Verify menu availability and featured combo offers for the current shift.',
          'Reconcile completed tables and pending payments before closing.',
          'Configure Gemini API key in Settings -> AI Studio for deep custom forecasting.'
        ]
      };
    }

    res.json({
      success: true,
      metrics: auditContext,
      audit: aiResult,
      source: aiResult?.source || 'operational_heuristics'
    });
  } catch (err) {
    console.error('/api/ai/business-audit error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Gemini AI Trend Analytics & Rush Forecast ──
app.get('/api/ai/trend-analytics', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = db.prepare(`
        SELECT 
          DATE('now', '-' || ? || ' days') as date_str,
          COUNT(*) as order_count,
          COALESCE(SUM(total), 0) as revenue
        FROM orders 
        WHERE cafe_id = ? AND DATE(created_at) = DATE('now', '-' || ? || ' days') AND status != 'voided'
      `).get(i, cafeId, i);

      const rev = Math.round(Number(d?.revenue || 0));
      const cnt = Number(d?.order_count || 0);
      days.push({
        date: d?.date_str || new Date(Date.now() - i * 86400000).toISOString().split('T')[0],
        day_name: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.now() - i * 86400000).getDay()],
        revenue: rev,
        orders: cnt
      });
    }

    const hourlyRows = db.prepare(`
      SELECT strftime('%H:00', created_at) as hour, COUNT(*) as orders
      FROM orders
      WHERE cafe_id = ? AND created_at >= DATETIME('now', '-30 days') AND status != 'voided'
      GROUP BY hour
      ORDER BY hour ASC
    `).all(cafeId);
    const maxHrOrders = Math.max(1, ...hourlyRows.map(h => h.orders || 0));
    const hourly = hourlyRows.map(h => ({
      hour: h.hour,
      orders: h.orders,
      label: h.orders === maxHrOrders ? 'Peak Window' : 'Service Window',
      intensity: Math.round(((h.orders || 0) / maxHrOrders) * 100)
    }));

    const catRows = db.prepare(`
      SELECT COALESCE(c.name, 'Uncategorized') as name, COALESCE(SUM(oi.line_total), 0) as rev
      FROM order_items oi
      JOIN orders o ON oi.order_id = o.id
      LEFT JOIN menu_items mi ON oi.menu_item_id = mi.id
      LEFT JOIN categories c ON mi.category_id = c.id
      WHERE o.cafe_id = ? AND o.created_at >= DATETIME('now', '-30 days') AND o.status != 'voided'
      GROUP BY COALESCE(c.name, 'Uncategorized')
      ORDER BY rev DESC
      LIMIT 6
    `).all(cafeId);
    const totalCatRev = catRows.reduce((s, c) => s + Number(c.rev || 0), 0);
    const paletteColors = ['#F5C842', '#22c55e', '#38bdf8', '#ec4899', '#a855f7', '#fb923c'];
    const categories = catRows.map((c, idx) => ({
      name: c.name,
      pct: totalCatRev > 0 ? Math.round((Number(c.rev || 0) / totalCatRev) * 100) : 0,
      rev: Math.round(Number(c.rev || 0)),
      color: paletteColors[idx % paletteColors.length]
    }));

    const peakHourRow = hourly.slice().sort((a, b) => b.orders - a.orders)[0];
    res.json({
      success: true,
      cafe_id: cafeId,
      seven_day_trend: days,
      hourly_rush: hourly,
      category_share: categories,
      trend_insights: {
        peak_window: peakHourRow ? `${peakHourRow.hour} (${peakHourRow.orders} orders)` : 'Insufficient data yet',
        highest_growth_category: categories[0] ? `${categories[0].name} (${categories[0].pct}% share)` : 'No sales recorded yet',
        recommendation: categories[0]
          ? `Prep top-selling ingredients for ${categories[0].name} ahead of peak hours.`
          : 'Start taking POS or digital menu orders to generate real trend analytics.'
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Central AI Engine: Generation History ──
app.get('/api/ai/history', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { module, limit } = req.query;
  let sql = 'SELECT * FROM ai_generation_history WHERE cafe_id = ?';
  const params = [cafeId];
  if (module && module !== 'all') { sql += ' AND module = ?'; params.push(module); }
  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit ? Number(limit) : 50);
  const rows = db.prepare(sql).all(...params);
  res.json({ success: true, count: rows.length, history: rows });
});

app.get('/api/ai/usage', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare('SELECT * FROM ai_usage_log WHERE cafe_id = ? ORDER BY date DESC LIMIT 30').all(cafeId);
  res.json({ success: true, usage: rows });
});

// ── Public Theme & Digital Menu Config ──
// Festival active today for a business (calendar-driven "auto themes").
// The shared festival calendar lives in festival_schedules; presets are re-labelled with the business's own name.
function activeFestivalFor(cafeId) {
  try {
    const today = kolkataDateStr();
    const rows = db.prepare(`SELECT fs.*, t.id AS t_id, t.name AS t_name, t.slug AS t_slug, t.config AS t_config, t.cafe_id AS t_cafe
      FROM festival_schedules fs JOIN themes t ON t.id = fs.theme_id
      WHERE fs.enabled = 1 AND (fs.cafe_id = ? OR fs.cafe_id = 'townside') ORDER BY fs.priority DESC, fs.festival_date ASC`).all(cafeId);
    let best = null;
    for (const r of rows) {
      let eff = r.festival_date;
      if (r.recurring) {
        const d = new Date(r.festival_date + 'T00:00:00Z');
        const y = new Date(today + 'T00:00:00Z').getUTCFullYear();
        // exact-year dates in the calendar win; otherwise carry the month/day into this (or next) year
        if (daysBetween(eff, today) < -r.days_before || daysBetween(eff, today) > r.days_after) {
          d.setUTCFullYear(y);
          eff = kolkataDateStr(d);
          if (daysBetween(eff, today) > r.days_after) { d.setUTCFullYear(y + 1); eff = kolkataDateStr(d); }
        }
      }
      const diff = daysBetween(eff, today);
      if (diff >= -r.days_before && diff <= r.days_after) {
        if (!best || r.priority > best.priority) best = { r, diff, eff };
      }
    }
    if (!best) return null;
    let cfg = {};
    try { cfg = JSON.parse(best.r.t_config); } catch (_) { }
    const themed = themeForTenant({ cafe_id: best.r.t_cafe, name: best.r.t_name, config: JSON.stringify(cfg), css: '' }, cafeId);
    try { cfg = JSON.parse(themed.config); } catch (_) { }
    return { name: themed.name, festival_date: best.eff, days_from_festival: best.diff, theme_slug: best.r.t_slug, config: cfg };
  } catch (_) { return null; }
}

app.get('/api/public/theme', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const s = getCafeSettings(cafeId);
  let parsedConfig = null;
  if (s && s.theme_config) {
    try { parsedConfig = JSON.parse(s.theme_config); } catch (e) { }
  }
  if (!parsedConfig) parsedConfig = {};
  if (s && s.theme_animation_code) {
    parsedConfig.custom_animation_code = s.theme_animation_code;
  }
  if (s && s.cafe_logo && (!parsedConfig.logo || !parsedConfig.logo.image)) {
    parsedConfig.logo = Object.assign({}, parsedConfig.logo || {}, { image: s.cafe_logo });
  }
  res.json({
    cafe_id: cafeId,
    cafe_name: s?.cafe_name || 'Our Cafe',
    cafe_tagline: tenantDefaults.resolveTagline(cafeId, s?.cafe_tagline),
    cafe_food_type: tenantDefaults.resolveFoodType(cafeId, s?.cafe_food_type),
    cafe_logo: tenantDefaults.resolveLogo(cafeId, s?.cafe_logo),
    cafe_logo_fallback: s?.cafe_logo_fallback || tenantDefaults.initialsLogoDataUri(s?.cafe_name, null),
    cafe_phone: s?.cafe_phone || '',
    cafe_address: s?.cafe_address || '',
    active_theme: s?.active_theme || 'classic',
    theme_greeting: s?.theme_greeting || `✦ Welcome to ${s?.cafe_name || 'Our Cafe'}! ✦`,
    theme_banner_active: s?.theme_banner_active !== 0 ? 1 : 0,
    theme_banner_text: s?.theme_banner_text || '',
    theme_animation_code: s?.theme_animation_code || '',
    theme_config: parsedConfig,
    look: {
      app_style: parsedConfig.app_style || 'classic',
      theme_mode: parsedConfig.theme_mode === 'manual' ? 'manual' : 'auto',
      brand_color: (db.prepare('SELECT theme_color FROM cafes WHERE id = ?').get(cafeId) || {}).theme_color || null
    },
    festival: (parsedConfig.theme_mode === 'manual') ? null : activeFestivalFor(cafeId)
  });
});

// Owner chooses the look of the customer menu: style preset, brand colour, and whether festivals switch themes automatically
app.post('/api/theme/look', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const b = req.body || {};
  const STYLES = ['classic', 'ocean', 'forest', 'berry', 'rose', 'sunset', 'midnight'];
  const s = getCafeSettings(cafeId);
  let cfg = {};
  try { cfg = s && s.theme_config ? JSON.parse(s.theme_config) : {}; } catch (_) { cfg = {}; }
  if (b.app_style !== undefined) {
    if (!STYLES.includes(String(b.app_style))) return res.status(400).json({ error: 'Unknown style' });
    cfg.app_style = String(b.app_style);
  }
  if (b.theme_mode !== undefined) cfg.theme_mode = b.theme_mode === 'manual' ? 'manual' : 'auto';
  if (b.brand_color !== undefined) {
    const col = String(b.brand_color || '').trim();
    if (col && !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(col)) return res.status(400).json({ error: 'Brand colour must be a hex colour like #f97316' });
    db.prepare('UPDATE cafes SET theme_color = ? WHERE id = ?').run(col || '#10b981', cafeId);
  }
  const patch = { theme_config: JSON.stringify(cfg) };
  // 'Back to automatic': drop a hand-applied / AI theme so the style preset or the live festival calendar decides again
  if (b.reset_theme) patch.active_theme = 'classic';
  updateCafeSettings(cafeId, patch);
  auditLog(req.authUser?.id, req.authUser?.name || 'Owner', 'THEME_LOOK', 'theme', null, null, { app_style: cfg.app_style, theme_mode: cfg.theme_mode, brand_color: b.brand_color }, 'Menu look updated', 'Theme');
  try { broadcast('theme_updated', { cafe_id: cafeId }, cafeId); } catch (_) { }
  res.json({ success: true, look: { app_style: cfg.app_style || 'classic', theme_mode: cfg.theme_mode === 'manual' ? 'manual' : 'auto' } });
});

app.post('/api/theme/apply-animation', (req, res) => {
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

    broadcast('theme_updated', {
      cafe_id: cafeId,
      active_theme: s?.active_theme || 'classic',
      theme_config: currentConfig,
      animation_mode: animation_mode || currentConfig.animation_mode,
      theme_animation_code: custom_animation_code || '',
      version: Date.now()
    });

    res.json({
      success: true,
      message: 'Background animation applied live to customer menu successfully!',
      animation_mode: animation_mode || currentConfig.animation_mode,
      custom_animation_code: custom_animation_code || ''
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});







// ── Dynamic Gemini Festival Engine & Auto-Sync Endpoints ──
app.get('/api/festival/detect-today', async (req, res) => {
  try {
    const result = await festivalEngine.detectFestival();
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/festival/generate-custom', async (req, res) => {
  try {
    const { festival_query } = req.body;
    const result = await festivalEngine.generateCustomFestivalTheme(festival_query || 'Diwali');
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/festival/auto-sync-toggle', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { enabled } = req.body;
    const val = enabled ? 1 : 0;
    updateCafeSettings(cafeId, { auto_festival_sync: val });
    let syncResult = null;
    if (val === 1) {
      syncResult = await festivalEngine.runAutoSync(broadcast);
    }
    res.json({ success: true, auto_festival_sync: val, syncResult });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/festival/apply-detected', async (req, res) => {
  try {
    const { custom_badge, custom_greeting } = req.body || {};
    const result = await festivalEngine.runAutoSync(broadcast, { custom_badge, custom_greeting });
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/festival/status', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    let config = {};
    try { if (s?.theme_config) config = JSON.parse(s.theme_config); } catch (_) { }
    const hasKey = !!(s && s.gemini_api_key && s.gemini_api_key.trim());
    const maskedKey = hasKey ? (s.gemini_api_key.slice(0, 6) + '...' + s.gemini_api_key.slice(-4)) : '';
    res.json({
      success: true,
      auto_festival_sync: s?.auto_festival_sync === 1,
      active_theme: s?.active_theme,
      active_festival: config.active_festival || config.themeName || `${s?.cafe_name || 'Cafe'} Classic Emerald`,
      festive_badge: config.festive_badge || '★ SPECIAL OFFER',
      greeting: s?.theme_greeting || s?.theme_banner_text || '',
      has_gemini_key: hasKey,
      gemini_key_masked: maskedKey
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/festival/save-gemini-key', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { key } = req.body;
    if (!key || typeof key !== 'string') return res.status(400).json({ error: 'Valid Gemini key required' });
    updateCafeSettings(cafeId, { gemini_api_key: key.trim(), ai_provider: 'gemini' });
    res.json({ success: true, message: 'Google Gemini API Key saved successfully!' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── FESTIVAL ANNOUNCEMENT RIBBON & TOP OFFER BAR CONTROL API ──
app.get('/api/festival/ribbon-control', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    let cfg = {};
    try { if (s?.theme_config) cfg = JSON.parse(s.theme_config); } catch (e) { }
    const ann = cfg.announcement || {};
    const isBannerActive = (s?.theme_banner_active !== 0 && ann.enabled !== false && ann.active !== false);

    res.json({
      success: true,
      banner_active: isBannerActive,
      badge: cfg.festive_badge || cfg.badge_text || ann.badge || ann.tag || 'SPECIAL OFFER',
      text: ann.text || s?.theme_banner_text || s?.theme_greeting || '',
      cta_text: ann.ctaText || 'Explore Combos ➔',
      cta_target: ann.ctaTarget || 'combos',
      active_theme: s?.active_theme || 'classic',
      auto_festival_sync: s?.auto_festival_sync === 1
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/festival/ribbon-control', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const {
      banner_active,
      badge,
      text,
      cta_text,
      cta_target,
      active_theme,
      auto_festival_sync,
      pause_combos,
      actor_name
    } = req.body;

    const current = getCafeSettings(cafeId);
    let cfg = {};
    try { if (current?.theme_config) cfg = JSON.parse(current.theme_config); } catch (e) { }

    const isBannerActive = banner_active !== undefined ? (banner_active ? 1 : 0) : (current?.theme_banner_active ? 1 : 0);
    const newBadge = badge !== undefined ? badge.trim() : (cfg.festive_badge || cfg.badge_text || 'SPECIAL OFFER');
    const newText = text !== undefined ? text.trim() : (current?.theme_banner_text || '');
    const newCtaText = cta_text !== undefined ? cta_text.trim() : (cfg.announcement?.ctaText || 'Explore Combos ➔');
    const newCtaTarget = cta_target !== undefined ? cta_target.trim() : (cfg.announcement?.ctaTarget || 'combos');
    const newTheme = active_theme || current?.active_theme || 'classic';

    let newAutoSync = auto_festival_sync !== undefined ? (auto_festival_sync ? 1 : 0) : (current?.auto_festival_sync ? 1 : 0);
    if (isBannerActive === 0 && auto_festival_sync === undefined) {
      newAutoSync = 0;
    }

    cfg.festive_badge = newBadge;
    cfg.badge_text = newBadge;
    cfg.offers_badge = newBadge;
    if (!cfg.announcement) cfg.announcement = {};
    cfg.announcement.enabled = (isBannerActive === 1);
    cfg.announcement.active = (isBannerActive === 1);
    cfg.announcement.badge = newBadge;
    cfg.announcement.tag = newBadge;
    cfg.announcement.text = newText;
    cfg.announcement.ctaText = newCtaText;
    cfg.announcement.ctaTarget = newCtaTarget;

    if (cfg.festivalEffects) {
      cfg.festivalEffects.enabled = (isBannerActive === 1);
    }

    const updatedConfigStr = JSON.stringify(cfg);

    updateCafeSettings(cafeId, {
      theme_banner_active: isBannerActive,
      theme_banner_text: newText,
      theme_greeting: newText,
      active_theme: newTheme,
      auto_festival_sync: newAutoSync,
      theme_config: updatedConfigStr
    });

    if (pause_combos === true) {
      try {
        db.prepare('UPDATE combo_offers SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE cafe_id = ?').run(cafeId);
      } catch (ce) { }
    } else if (pause_combos === false) {
      try {
        db.prepare('UPDATE combo_offers SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE cafe_id = ?').run(cafeId);
      } catch (ce) { }
    }

    auditLog(null, actor_name || 'Owner', 'update_festival_ribbon', 'settings', 1, current, req.body,
      `Festival announcement ribbon ${isBannerActive ? 'turned ON / updated' : 'turned OFF / disabled'} (badge="${newBadge}")`);

    broadcast('theme_updated', {
      cafe_id: cafeId,
      active_theme: newTheme,
      theme_greeting: newText,
      theme_banner_text: newText,
      theme_banner_active: isBannerActive,
      theme_config: cfg,
      version: Date.now()
    });

    res.json({
      success: true,
      banner_active: (isBannerActive === 1),
      badge: newBadge,
      text: newText,
      cta_text: newCtaText,
      cta_target: newCtaTarget,
      active_theme: newTheme,
      auto_festival_sync: (newAutoSync === 1),
      message: isBannerActive ? 'Festival announcement ribbon updated & live!' : 'Festival announcement ribbon turned OFF successfully!'
    });
  } catch (err) {
    console.error('Error in /api/festival/ribbon-control:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Periodic auto-festival sync check every 6 hours (for all active cafes)
setInterval(() => {
  try {
    const cafes = db.prepare("SELECT id FROM cafes WHERE status = 'active'").all();
    const list = cafes.length > 0 ? cafes.map(c => c.id) : ['townside'];
    for (const cId of list) {
      const s = getCafeSettings(cId);
      if (s && s.auto_festival_sync === 1) {
        tenantStorage.run({ cafeId: cId }, () => {
          festivalEngine.runAutoSync(broadcast, { cafeId: cId });
        });
      }
    }
  } catch (e) {
    console.warn('Auto festival sync check error:', e.message);
  }
}, 6 * 60 * 60 * 1000);

// Ensure testimonials / customer reviews table exists in SQLite
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS testimonials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT DEFAULT 'review',
      person_name TEXT NOT NULL,
      title TEXT DEFAULT 'Verified Guest',
      message TEXT NOT NULL,
      rating INTEGER DEFAULT 5,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);
  // No seeded testimonials: reviews shown to guests must be real (CLAUDE.md rule 1).
} catch (e) {
  console.warn('Testimonials table init note:', e.message);
}

// 💬 Testimonials, Reviews & Shoutouts Endpoints
app.get('/api/theme/shoutouts', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    const shoutouts = db.prepare('SELECT * FROM testimonials WHERE cafe_id = ? AND is_active = 1 ORDER BY id DESC').all(cafeId);
    res.json({ success: true, shoutouts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/theme/shoutouts', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const { type, person_name, title, message, rating } = req.body;
    if (!person_name || !message) {
      return res.status(400).json({ success: false, error: 'Name and message are required' });
    }
    const cleanRating = Math.min(5, Math.max(1, parseInt(rating, 10) || 5));
    const result = db.prepare(`
      INSERT INTO testimonials (cafe_id, type, person_name, title, message, rating, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(cafeId, type || 'review', person_name.trim(), (title || 'Verified Guest').trim(), message.trim(), cleanRating);

    broadcast('shoutouts_updated', { cafe_id: cafeId, id: result.lastInsertRowid });
    res.json({
      success: true,
      message: `Review published successfully! Thank you for sharing your love with ${s?.cafe_name || 'us'}.`,
      id: result.lastInsertRowid
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/theme/shoutouts/:id', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    db.prepare('DELETE FROM testimonials WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
    broadcast('shoutouts_updated', { cafe_id: cafeId, id: req.params.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});





// ── AI & Theme Studio Settings ──
app.get('/api/settings/ai-theme', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const s = getCafeSettings(cafeId);
  const hasKey = !!(s && s.gemini_api_key && s.gemini_api_key.trim());
  const maskedKey = hasKey ? (s.gemini_api_key.slice(0, 6) + '...' + s.gemini_api_key.slice(-4)) : '';
  let parsedConfig = null;
  if (s && s.theme_config) {
    try { parsedConfig = JSON.parse(s.theme_config); } catch (e) { }
  }
  res.json({
    active_theme: s?.active_theme || 'classic',
    theme_greeting: s?.theme_greeting || `✦ Welcome to ${s?.cafe_name || 'Our Cafe'} — Sip · Bite · Vibe ✦`,
    theme_banner_active: s?.theme_banner_active ? 1 : 0,
    theme_banner_text: s?.theme_banner_text || '',
    theme_config: parsedConfig,
    has_gemini_key: hasKey,
    gemini_api_key_masked: maskedKey
  });
});

app.post('/api/settings/ai-theme', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { active_theme, theme_greeting, theme_banner_active, theme_banner_text, gemini_api_key, theme_config, theme_animation_code, actor_name } = req.body;
    const current = getCafeSettings(cafeId);

    const newTheme = active_theme || current?.active_theme || 'classic';
    const newGreeting = theme_greeting !== undefined ? theme_greeting : (current?.theme_greeting || `✦ Welcome to ${current?.cafe_name || 'Cafe'} ✦`);
    const newBannerActive = theme_banner_active !== undefined ? (theme_banner_active ? 1 : 0) : 0;
    const newBannerText = theme_banner_text !== undefined ? theme_banner_text : (current?.theme_banner_text || '');
    const newKey = gemini_api_key !== undefined ? (gemini_api_key.trim() || null) : (current?.gemini_api_key || null);
    const newAnimationCode = theme_animation_code !== undefined ? theme_animation_code : (current?.theme_animation_code || '');

    let newThemeConfigStr = current?.theme_config || null;
    if (theme_config !== undefined) {
      newThemeConfigStr = typeof theme_config === 'object' ? JSON.stringify(theme_config) : theme_config;
    }

    updateCafeSettings(cafeId, {
      active_theme: newTheme,
      theme_greeting: newGreeting,
      theme_banner_active: newBannerActive,
      theme_banner_text: newBannerText,
      gemini_api_key: newKey,
      theme_config: newThemeConfigStr,
      theme_animation_code: newAnimationCode
    });

    let parsedConfig = null;
    if (newThemeConfigStr) {
      try { parsedConfig = JSON.parse(newThemeConfigStr); } catch (e) { }
    }

    auditLog(null, actor_name || 'Admin', 'update_theme_ai', 'settings', 1, current, req.body, `Live Menu Theme changed (${cafeId}) to "${newTheme}" · Greeting: "${newGreeting}"`);
    broadcast('theme_updated', {
      cafe_id: cafeId,
      active_theme: newTheme,
      theme_greeting: newGreeting,
      theme_banner_text: newBannerText,
      theme_banner_active: newBannerActive,
      theme_config: parsedConfig,
      theme_animation_code: newAnimationCode,
      animation_mode: parsedConfig?.animation_mode || parsedConfig?.particles?.type || 'golden_lanterns',
      version: Date.now()
    });

    res.json({ success: true, active_theme: newTheme, has_gemini_key: !!newKey, theme_config: parsedConfig, theme_animation_code: newAnimationCode });
  } catch (err) {
    console.error('Error in /api/settings/ai-theme:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── Central Google Gemini Unified Provider ──
async function callAIUnifiedProvider(systemInstruction, userPrompt, settings) {
  try {
    const res = await geminiService.generateJSON({
      prompt: `${systemInstruction}\n\nTask: ${userPrompt}`,
      module: 'theme'
    });
    if (res.success && res.data) {
      return { data: res.data, engine: `Google Gemini (${res.model})` };
    }
  } catch (e) {
    console.warn('Gemini unified provider call error:', e.message);
  }
  return null;
}

// ── Gemini & OmniRoute AI Magic Assistant ──
app.post('/api/ai/assistant', async (req, res) => {
  const { prompt, mode = 'offer', theme, actor_name } = req.body;
  if (!prompt || !prompt.trim()) {
    return res.status(400).json({ error: 'Please provide a prompt for AI' });
  }

  const settings = getCafeSettings(req.cafeId || getActiveCafeId('townside'));
  const currentTheme = theme || settings?.active_theme || 'diwali';
  const overheadRate = (settings?.overhead_pct !== undefined ? Number(settings.overhead_pct) : 12.0) / 100;

  // ==========================================
  // MODE: THEME (Visual Atmosphere Generator)
  // ==========================================
  if (mode === 'theme') {
    let aiMode = 'smart_engine';
    let generatedTheme = null;

    const themeSystemInstruction = `You are an Elite Luxury Visual Art Director & Theme Stylist for ${tenantBrandName()}.
The owner wants a complete visual festival/marketing theme for their customer digital menu based on: "${prompt}".
CRITICAL AESTHETIC RULES:
1. STRICTLY NO cheap WhatsApp or desi emoji characters (like 🪔, 🎉, etc.) in titles or badges.
2. Use modern typographic symbols like ✦, elegant English/Hinglish copy, and high-end luxury color palettes.
3. Choose the best matching particle_type: "golden_lanterns", "gulal", "snowfall", "fireworks", or "bokeh".
4. Respond ONLY with valid JSON (no markdown formatting, no code block backticks):
{
  "theme_id": "custom",
  "theme_name": "Luxury Title e.g. Royal Diwali Radiance",
  "badge_text": "✦ MODERN BADGE IN ALL CAPS ✦",
  "headline": "Luxury headline e.g. Golden Radiance & Festive Feasts",
  "subheadline": "Appetizing description e.g. Handcrafted Specialties with Sparkling Celebration Combos",
  "particle_type": "golden_lanterns",
  "palette": {
    "bg_dark": "#090212",
    "bg_mid": "#170529",
    "accent": "#f59e0b",
    "accent_glow": "rgba(245, 158, 11, 0.4)",
    "gold": "#fbbf24",
    "card_bg": "rgba(23, 5, 41, 0.72)",
    "card_border": "rgba(245, 158, 11, 0.28)",
    "text_gold": "#fde68a",
    "nav_bg": "rgba(13, 3, 24, 0.92)"
  },
  "banner_text": "Diwali Festival Specials — Exclusive 1+1 Deals & Family Feast Combos Live!",
  "rationale": "Clear Hindi/English explanation of the visual psychology and colors chosen"
}`;

    const aiRes = await callAIUnifiedProvider(themeSystemInstruction, prompt, settings);
    if (aiRes && aiRes.data && aiRes.data.theme_name && aiRes.data.palette) {
      generatedTheme = aiRes.data;
      aiMode = aiRes.engine;
    }

    if (!generatedTheme) {
      generatedTheme = runSmartCafeThemeEngine(prompt);
      aiMode = 'smart_engine';
    }

    auditLog(null, actor_name || 'Admin', 'ai_generate_theme', 'ai_assistant', null, null, { prompt, ai_mode: aiMode }, `Generated theme "${generatedTheme.theme_name}" via ${aiMode}`);

    return res.json({
      success: true,
      mode: 'theme',
      ai_mode: aiMode,
      theme: generatedTheme,
      message: aiMode === 'smart_engine' ? '⚡ Generated via Townside Smart Cafe Theme Engine' : `✨ Generated via ${aiMode.toUpperCase()}`
    });
  }

  // ==========================================
  // MODE: OFFER / COMBO (Deal Generator)
  // ==========================================
  const menuRows = db.prepare('SELECT id, name, price, cost, category_id FROM menu_items WHERE available = 1 ORDER BY category_id, name').all();
  let aiMode = 'smart_engine';
  let generatedData = null;

  const menuSample = menuRows.slice(0, 40).map(m => `ID:${m.id} | "${m.name}" | MRP:₹${m.price} | Cost:₹${m.cost}`).join('\n');
  const customNotes = settings?.ai_custom_system_prompt ? `\nOwner Instructions: ${settings.ai_custom_system_prompt}` : '';

  const offerSystemInstruction = `You are the AI Chef & Profit Engineer for ${tenantBrandName()}.
The owner is asking you to create or optimize a combo deal, festival offer, or marketing promotion.
User Prompt: "${prompt}"
Active Festival Theme: "${currentTheme}"${customNotes}

Available Dishes with Real Raw Ingredient Costs:
${menuSample}

Financial Constraints & Cafe Rules:
1. ${businessProfile.dietRule(getBusinessProfile())}
2. Overhead/LPG packaging cost is ${(overheadRate * 100).toFixed(0)}% of selling price.
3. Total Cafe Cost = Raw Making Cost + Overhead.
4. Selling price MUST be strictly greater than Total Cafe Cost (Positive Net Profit, zero-loss).
5. Respond ONLY with valid JSON (no markdown formatting, no code block backticks):
{
  "name": "Appetizing Title",
  "category": "diwali" | "bogo" | "pizza_combo" | "family_pack" | "snack_combo" | "beverage_combo" | "custom",
  "festival_tag": "Festival Name e.g. Diwali Special",
  "description": "Short mouth-watering description",
  "offer_price": 349,
  "banner_badge": "Festive Badge e.g. SAVE ₹150",
  "items": [{"id": 60, "name": "Margherita Pizza (7\x22)", "qty": 1}],
  "rationale": "Clear Hindi/English explanation of why this combo is attractive to guests and profitable for the cafe"
}`;

  const aiRes = await callAIUnifiedProvider(offerSystemInstruction, prompt, settings);
  if (aiRes && aiRes.data && aiRes.data.name && aiRes.data.items && aiRes.data.items.length > 0) {
    const parsed = aiRes.data;
    let totalNormal = 0;
    let totalMaking = 0;
    const verifiedItems = [];

    for (const it of parsed.items) {
      const dbItem = menuRows.find(m => m.id === it.id) || menuRows.find(m => m.name.toLowerCase().includes((it.name || '').toLowerCase()));
      if (dbItem) {
        const q = Math.max(1, Number(it.qty) || 1);
        totalNormal += Number(dbItem.price) * q;
        totalMaking += Number(dbItem.cost) * q;
        verifiedItems.push({ id: dbItem.id, name: dbItem.name, qty: q, price: dbItem.price, cost: dbItem.cost });
      }
    }

    if (verifiedItems.length > 0) {
      let op = Number(parsed.offer_price) || Math.round(totalNormal * 0.75);
      const overhead = Math.round(op * overheadRate * 100) / 100;
      let totalCost = Math.round((totalMaking + overhead) * 100) / 100;
      if (op <= totalCost) {
        op = Math.ceil(totalCost + (totalMaking * 0.3));
      }
      const netProfit = Math.round((op - totalCost) * 100) / 100;
      const netMarginPct = parseFloat(((netProfit / op) * 100).toFixed(1));
      const savings = totalNormal - op;
      const savingsPct = totalNormal > 0 ? parseFloat(((savings / totalNormal) * 100).toFixed(1)) : 0;

      generatedData = {
        name: parsed.name,
        code: 'AI-' + Math.floor(1000 + Math.random() * 9000),
        category: parsed.category || 'diwali',
        festival_tag: parsed.festival_tag || (currentTheme === 'diwali' ? 'Diwali Special' : 'Special Offer'),
        description: parsed.description || 'AI Curated Feast',
        normal_price: totalNormal,
        offer_price: op,
        making_cost: Math.round(totalMaking * 100) / 100,
        overhead_cost: overhead,
        total_cafe_cost: totalCost,
        net_profit: netProfit,
        net_margin_pct: netMarginPct,
        customer_savings: savings,
        customer_savings_pct: savingsPct,
        banner_badge: parsed.banner_badge || (savingsPct > 0 ? `SAVE ₹${savings} (${savingsPct}%)` : 'SPECIAL DEAL'),
        items_json: JSON.stringify(verifiedItems),
        rationale: parsed.rationale || `AI Calculation: Raw cost is ₹${totalMaking.toFixed(2)}, overhead is ₹${overhead.toFixed(2)}. Net profit is ₹${netProfit.toFixed(2)} (${netMarginPct}% clean margin).`
      };
      aiMode = aiRes.engine;
    }
  }

  // Built-in Smart Cafe NLP Fallback Engine
  if (!generatedData) {
    generatedData = runSmartCafeEngine(prompt, mode, menuRows, currentTheme);
    aiMode = 'smart_engine';
  }

  auditLog(null, actor_name || 'POS Cashier', 'ai_generate_deal', 'ai_assistant', null, null, { prompt, ai_mode: aiMode }, `Generated deal "${generatedData.name}" via ${aiMode}`);

  res.json({
    success: true,
    ai_mode: aiMode,
    deal: generatedData,
    message: aiMode === 'smart_engine' ? '⚡ Generated via Townside Smart Cafe Engine' : `✨ Generated via ${aiMode.toUpperCase()}`
  });
});

function runSmartCafeThemeEngine(prompt) {
  const p = (prompt || '').toLowerCase();

  if (p.includes('holi') || p.includes('rang') || p.includes('gulal') || p.includes('color')) {
    return {
      theme_id: 'custom_holi',
      theme_name: 'Rangotsav Holi Fiesta',
      badge_text: '✦ RANGOTSAV HOLI FIESTA ✦',
      headline: 'Vibrant Colors & Festive Flavors',
      subheadline: 'Handcrafted Mocktails, Creamy Shakes & Sizzling Snacks for Holi',
      particle_type: 'gulal',
      palette: {
        bg_dark: '#0d051f',
        bg_mid: '#1a0a38',
        accent: '#ec4899',
        accent_glow: 'rgba(236, 72, 153, 0.4)',
        gold: '#06b6d4',
        card_bg: 'rgba(26, 10, 56, 0.72)',
        card_border: 'rgba(236, 72, 153, 0.3)',
        text_gold: '#f472b6',
        nav_bg: 'rgba(13, 5, 31, 0.92)'
      },
      banner_text: 'Rangotsav Festive Treats — Colorful Shakes & Spicy Celebration Combos Live!',
      rationale: 'Electric magenta & cyan gulal mist creates a vibrant, joyful spring festival mood without cheap icons.'
    };
  } else if (p.includes('christmas') || p.includes('xmas') || p.includes('winter') || p.includes('snow')) {
    return {
      theme_id: 'custom_christmas',
      theme_name: 'Nordic Winter & Christmas Frost',
      badge_text: '✦ MERRY CHRISTMAS & WINTER FEST ✦',
      headline: 'Cozy Fireside Bites & Winter Wonders',
      subheadline: 'Sizzling Hot Coffees, Cheesy Garlic Breads & Freshly Baked Brownies',
      particle_type: 'snowfall',
      palette: {
        bg_dark: '#03140c',
        bg_mid: '#082417',
        accent: '#dc2626',
        accent_glow: 'rgba(220, 38, 38, 0.35)',
        gold: '#f59e0b',
        card_bg: 'rgba(8, 36, 23, 0.72)',
        card_border: 'rgba(245, 158, 11, 0.25)',
        text_gold: '#fef08a',
        nav_bg: 'rgba(4, 20, 12, 0.92)'
      },
      banner_text: 'Winter Magic Specials — Warm Sizzling Combos & Hot Chocolate Feasts Live!',
      rationale: 'Evergreen alpine pine and velvet crimson with delicate falling snow create an authentic cozy sanctuary.'
    };
  } else if (p.includes('new year') || p.includes('2026') || p.includes('gala') || p.includes('party')) {
    return {
      theme_id: 'custom_new_year',
      theme_name: 'New Year Gala 2026',
      badge_text: '✦ NEW YEAR GALA CELEBRATION ✦',
      headline: 'A Toast to New Beginnings & Supreme Taste',
      subheadline: 'Exclusive Celebration Platters, 1+1 Pizza Combos & Midnight Mocktails',
      particle_type: 'fireworks',
      palette: {
        bg_dark: '#09090b',
        bg_mid: '#18181b',
        accent: '#eab308',
        accent_glow: 'rgba(234, 179, 8, 0.4)',
        gold: '#fde047',
        card_bg: 'rgba(24, 24, 27, 0.78)',
        card_border: 'rgba(234, 179, 8, 0.3)',
        text_gold: '#fef08a',
        nav_bg: 'rgba(9, 9, 11, 0.94)'
      },
      banner_text: 'New Year Gala Feast — Celebrate with Exclusive Party Packs & 1+1 Treats!',
      rationale: 'Obsidian black and liquid champagne gold with gentle starbursts establish black-tie gala luxury.'
    };
  } else if (p.includes('valentine') || p.includes('romantic') || p.includes('love') || p.includes('couple')) {
    return {
      theme_id: 'custom_valentine',
      theme_name: 'Romantic Rose Velvet',
      badge_text: '✦ SWEETHEART ROMANCE SPECIAL ✦',
      headline: 'Made for Two — Romantic Sips & Sweet Bites',
      subheadline: 'Handcrafted Mocktails, Cheesy Pizzas & Decadent Chocolate Brownies',
      particle_type: 'bokeh',
      palette: {
        bg_dark: '#16040a',
        bg_mid: '#2b0914',
        accent: '#f43f5e',
        accent_glow: 'rgba(244, 63, 94, 0.4)',
        gold: '#fb7185',
        card_bg: 'rgba(43, 9, 20, 0.75)',
        card_border: 'rgba(244, 63, 94, 0.3)',
        text_gold: '#fecdd3',
        nav_bg: 'rgba(22, 4, 10, 0.94)'
      },
      banner_text: 'Couple Specials & Complimentary Brownies for Sweetheart Duos Live!',
      rationale: 'Deep burgundy and rose velvet with warm romantic bokeh create an intimate luxury dining ambiance.'
    };
  } else if (p.includes('navratri') || p.includes('garba') || p.includes('dandiya') || p.includes('puja')) {
    return {
      theme_id: 'custom_navratri',
      theme_name: 'Royal Navratri Utsav',
      badge_text: '✦ SHUBH NAVRATRI UTSAV ✦',
      headline: 'Divine Delights & Festive Feasting',
      subheadline: `${currentBusinessIsPureVeg() ? 'Pure Vegetarian ' : ''}Special Combos, Fresh Fruit Coolers & Sacred Flavors`,
      particle_type: 'golden_lanterns',
      palette: {
        bg_dark: '#080a21',
        bg_mid: '#12163b',
        accent: '#f59e0b',
        accent_glow: 'rgba(245, 158, 11, 0.4)',
        gold: '#38bdf8',
        card_bg: 'rgba(18, 22, 59, 0.75)',
        card_border: 'rgba(56, 189, 248, 0.3)',
        text_gold: '#fde68a',
        nav_bg: 'rgba(8, 10, 33, 0.94)'
      },
      banner_text: `Navratri Festive Specials — Fasting-Friendly Delights & ${currentBusinessIsPureVeg() ? 'Pure Veg ' : ''}Feasts Live!`,
      rationale: 'Sapphire midnight blue with warm temple gold and celestial lanterns evokes festive divinity.'
    };
  } else {
    // Default Royal Diwali / Golden Luxury Radiance
    return {
      theme_id: 'custom_diwali_luxury',
      theme_name: 'Royal Diwali Radiance',
      badge_text: '✦ ROYAL DIWALI CELEBRATION ✦',
      headline: 'Golden Radiance & Festive Feasts',
      subheadline: `Handcrafted ${currentBusinessIsPureVeg() ? 'Pure Veg ' : ''}Specialties with Sparkling Celebration Combos`,
      particle_type: 'golden_lanterns',
      palette: {
        bg_dark: '#090212',
        bg_mid: '#170529',
        accent: '#f59e0b',
        accent_glow: 'rgba(245, 158, 11, 0.4)',
        gold: '#fbbf24',
        card_bg: 'rgba(23, 5, 41, 0.72)',
        card_border: 'rgba(245, 158, 11, 0.28)',
        text_gold: '#fde68a',
        nav_bg: 'rgba(13, 3, 24, 0.92)'
      },
      banner_text: 'Diwali Festival Specials — Exclusive 1+1 Deals & Family Feast Combos Live!',
      rationale: 'Deep imperial amethyst and 24K molten gold with floating golden lanterns create regal Diwali splendor without cheap icons.'
    };
  }
}

function runSmartCafeEngine(prompt, mode, menuItems, currentTheme) {
  const p = prompt.toLowerCase();

  const priceMatch = p.match(/(?:₹|rs\.?|inr)?\s*(\d{2,4})/);
  let targetPrice = priceMatch ? Number(priceMatch[1]) : 0;

  let festival = 'Special Offer';
  let badge = '🔥 FESTIVAL DEAL';
  let category = 'custom';
  if (p.includes('diwali') || p.includes('deepavali') || currentTheme === 'diwali') {
    festival = '🪔 Diwali Special';
    badge = '🪔 DIWALI DHAMAKA';
    category = 'diwali';
  } else if (p.includes('holi') || currentTheme === 'holi') {
    festival = '🎨 Holi Special';
    badge = '🎨 RANGOTSAV DEAL';
    category = 'holi';
  } else if (p.includes('christmas') || p.includes('xmas') || currentTheme === 'christmas') {
    festival = '🎄 Christmas Special';
    badge = '🎄 FESTIVE FEAST';
    category = 'christmas';
  } else if (p.includes('new year') || currentTheme === 'new_year') {
    festival = '🎆 New Year Special';
    badge = '🎆 CELEBRATION PACK';
    category = 'new_year';
  } else if (p.includes('weekend')) {
    festival = '🎉 Weekend Dhamaka';
    badge = '🎉 WEEKEND SPECIAL';
    category = 'snack_combo';
  }

  const isBOGO = p.includes('bogo') || p.includes('buy 1 get 1') || p.includes('1+1');
  if (isBOGO) {
    category = 'bogo';
    badge = '🎁 BUY 1 GET 1 FREE';
  }

  const selectedItems = [];
  const findItem = (kw) => menuItems.find(m => m.name.toLowerCase().includes(kw));

  if (p.includes('burger')) {
    const burger = findItem('makhani paneer') || findItem('burger') || menuItems[0];
    const qty = (p.includes('2 burger') || p.includes('two burger')) ? 2 : 1;
    if (burger) selectedItems.push({ id: burger.id, name: burger.name, qty, price: burger.price, cost: burger.cost });
  }

  if (p.includes('pizza')) {
    const pizza = findItem('margherita pizza (7")') || findItem('margherita pizza (9")') || findItem('pizza') || menuItems[1];
    const qty = (p.includes('2 pizza') || p.includes('two pizza') || isBOGO) ? 2 : 1;
    if (pizza) selectedItems.push({ id: pizza.id, name: pizza.name, qty, price: pizza.price, cost: pizza.cost });
  }

  if (p.includes('fries') || p.includes('peri') || p.includes('snack')) {
    const fries = findItem('peri peri fries') || findItem('salted fries') || findItem('fries');
    if (fries) selectedItems.push({ id: fries.id, name: fries.name, qty: 1, price: fries.price, cost: fries.cost });
  }

  if (p.includes('coffee') || p.includes('cold drink') || p.includes('drink') || p.includes('pepsi')) {
    const drink = findItem('classic cold coffee') || findItem('coffee');
    const qty = (p.includes('2 cold') || p.includes('2 drink') || p.includes('two')) ? 2 : 1;
    if (drink) selectedItems.push({ id: drink.id, name: drink.name, qty, price: drink.price, cost: drink.cost });
  }

  if (p.includes('mojito') || p.includes('cooler')) {
    const mojito = findItem('virgin mojito') || findItem('mojito');
    if (mojito) selectedItems.push({ id: mojito.id, name: mojito.name, qty: 1, price: mojito.price, cost: mojito.cost });
  }

  if (p.includes('chai') || p.includes('tea') || p.includes('kulhad')) {
    const chai = findItem('special masala kulhad') || findItem('tea');
    const qty = p.includes('4 chai') ? 4 : (p.includes('2 chai') ? 2 : 1);
    if (chai) selectedItems.push({ id: chai.id, name: chai.name, qty, price: chai.price, cost: chai.cost });
  }

  if (p.includes('brownie') || p.includes('dessert') || p.includes('sweet')) {
    const brownie = findItem('chocolate brownie') || findItem('brownie');
    if (brownie) selectedItems.push({ id: brownie.id, name: brownie.name, qty: 1, price: brownie.price, cost: brownie.cost });
  }

  // Fallback popular trio
  if (selectedItems.length === 0) {
    const b = findItem('makhani paneer') || menuItems[0];
    const f = findItem('peri peri fries') || menuItems[1];
    const c = findItem('classic cold coffee') || menuItems[2];
    if (b) selectedItems.push({ id: b.id, name: b.name, qty: 1, price: b.price, cost: b.cost });
    if (f) selectedItems.push({ id: f.id, name: f.name, qty: 1, price: f.price, cost: f.cost });
    if (c) selectedItems.push({ id: c.id, name: c.name, qty: 1, price: c.price, cost: c.cost });
  }

  let normalPrice = 0;
  let makingCost = 0;
  selectedItems.forEach(it => {
    normalPrice += (Number(it.price) || 0) * (it.qty || 1);
    makingCost += (Number(it.cost) || 0) * (it.qty || 1);
  });

  let offerPrice = targetPrice;
  if (!offerPrice || offerPrice <= 0) {
    offerPrice = Math.round(normalPrice * 0.75);
  }

  const overheadCost = Math.round(offerPrice * 0.12 * 100) / 100;
  let totalCost = Math.round((makingCost + overheadCost) * 100) / 100;

  if (offerPrice <= totalCost) {
    offerPrice = Math.ceil(totalCost + (makingCost * 0.3));
  }

  const netProfit = Math.round((offerPrice - totalCost) * 100) / 100;
  const netMarginPct = parseFloat(((netProfit / offerPrice) * 100).toFixed(1));
  const savings = normalPrice - offerPrice;
  const savingsPct = normalPrice > 0 ? parseFloat(((savings / normalPrice) * 100).toFixed(1)) : 0;

  const itemNames = selectedItems.map(it => `${it.qty}x ${it.name}`).join(' + ');
  const offerTitle = `${festival} Combo: ${itemNames.length > 36 ? itemNames.slice(0, 34) + '...' : itemNames}`;

  return {
    name: offerTitle,
    code: 'AI-' + Math.floor(1000 + Math.random() * 9000),
    category,
    festival_tag: festival,
    description: `${itemNames} — Handcrafted festival value deal!`,
    normal_price: normalPrice,
    offer_price: offerPrice,
    making_cost: Math.round(makingCost * 100) / 100,
    overhead_cost: overheadCost,
    total_cafe_cost: totalCost,
    net_profit: netProfit,
    net_margin_pct: netMarginPct,
    customer_savings: savings,
    customer_savings_pct: savingsPct,
    banner_badge: savingsPct > 0 ? `SAVE ₹${savings} (${savingsPct}%)` : badge,
    items_json: JSON.stringify(selectedItems),
    rationale: `Smart Cafe Engine: Raw food cost ₹${makingCost.toFixed(2)} + 12% LPG/overhead ₹${overheadCost.toFixed(2)} = ₹${totalCost.toFixed(2)}. At ₹${offerPrice}, customer saves ₹${savings} (${savingsPct}%) and cafe earns ₹${netProfit.toFixed(2)} Clean Net Profit (${netMarginPct}% margin). Zero loss guarantee!`
  };
}

// ── Dashboard stats ──
app.get('/api/dashboard/stats', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  // Phase 6: B = branch condition for orders/tables/expenses/kitchen ('' = all branches)
  const bScope = branchSvc.scopeFor(req);
  const bw = (col = 'branch_id') => branchSvc.where(bScope, col);
  const B = bw().sql; const BP = bw().params;
  const OB = bw('o.branch_id').sql;
  const today = new Date().toISOString().split('T')[0];
  const yesterday = new Date(Date.now() - 86400000).toISOString().split('T')[0];

  const todaySales = db.prepare(`SELECT COALESCE(SUM(total),0) as s FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND status != 'voided'`).get(cafeId, ...BP, today).s || 0;
  const yesterdaySales = db.prepare(`SELECT COALESCE(SUM(total),0) as s FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND status != 'voided'`).get(cafeId, ...BP, yesterday).s || 0;
  const todayOrders = db.prepare(`SELECT COUNT(*) as c FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND status != 'voided'`).get(cafeId, ...BP, today).c || 0;
  const yesterdayOrders = db.prepare(`SELECT COUNT(*) as c FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND status != 'voided'`).get(cafeId, ...BP, yesterday).c || 0;

  const branchInventory = await branchSvc.overlayInventory(cafeId, bScope.isAll ? branchSvc.makeScope(cafeId, null, false, bScope.primaryId) : bScope,
    db.prepare('SELECT * FROM inventory_items WHERE cafe_id = ? AND active = 1').all(cafeId));
  const branchLowStock = branchInventory.filter(r => Number(r.current_stock) <= Number(r.min_stock || 0)).sort((a, b) => a.current_stock - b.current_stock);
  const stats = {
    branch_id: bScope.id,
    totalSales: todaySales,
    salesChange: yesterdaySales > 0 ? Math.round(((todaySales - yesterdaySales) / yesterdaySales) * 100) : 0,
    totalOrders: todayOrders,
    ordersChange: yesterdayOrders > 0 ? Math.round(((todayOrders - yesterdayOrders) / yesterdayOrders) * 100) : 0,
    paidOrders: db.prepare(`SELECT COUNT(*) as c FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND payment_status = 'paid' AND status != 'voided'`).get(cafeId, ...BP, today).c || 0,
    unpaidOrders: db.prepare(`SELECT COUNT(*) as c FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND payment_status != 'paid' AND status != 'voided'`).get(cafeId, ...BP, today).c || 0,
    lowStock: branchLowStock.length,
    inventoryValue: Math.round(branchInventory.reduce((sum, r) => sum + Number(r.current_stock || 0) * Number(r.cost_per_unit || 0), 0) * 100) / 100,
    totalStaff: db.prepare("SELECT COUNT(*) as c FROM staff WHERE cafe_id = ? AND status = 'active'").get(cafeId).c || 0,
    presentToday: db.prepare("SELECT COUNT(*) as c FROM attendance WHERE cafe_id = ? AND date = ? AND status = 'present'").get(cafeId, today).c || 0,
    totalMenuItems: db.prepare("SELECT COUNT(*) as c FROM menu_items WHERE cafe_id = ? AND available = 1").get(cafeId).c || 0,
    freeTables: db.prepare(`SELECT COUNT(*) as c FROM tables WHERE cafe_id = ?${B} AND status = 'free'`).get(cafeId, ...BP).c || 0,
    occupiedTables: db.prepare(`SELECT COUNT(*) as c FROM tables WHERE cafe_id = ?${B} AND status = 'occupied'`).get(cafeId, ...BP).c || 0,
    kitchenPending: db.prepare(`SELECT COUNT(*) as c FROM kitchen_tickets kt JOIN orders o ON o.id = kt.order_id AND o.cafe_id = kt.cafe_id WHERE kt.cafe_id = ?${OB} AND kt.status IN ('pending','preparing')`).get(cafeId, ...BP).c || 0,
    totalCustomers: db.prepare("SELECT COUNT(*) as c FROM customers WHERE cafe_id = ? AND active = 1").get(cafeId).c || 0,
    pendingPOs: db.prepare("SELECT COUNT(*) as c FROM purchase_orders WHERE cafe_id = ? AND status = 'pending'").get(cafeId).c || 0,
    todayExpenses: db.prepare(`SELECT COALESCE(SUM(amount),0) as s FROM expenses WHERE cafe_id = ?${B} AND date = ?`).get(cafeId, ...BP, today).s || 0,
    recentOrders: db.prepare(`SELECT o.*, t.table_number FROM orders o LEFT JOIN tables t ON o.table_id = t.id WHERE o.cafe_id = ?${OB} AND o.status != 'voided' ORDER BY o.created_at DESC LIMIT 5`).all(cafeId, ...BP),
    lowStockItems: branchLowStock.slice(0, 10),
    topItems: db.prepare(`SELECT oi.name, SUM(oi.qty) as qty, SUM(oi.line_total) as revenue 
      FROM order_items oi JOIN orders o ON oi.order_id = o.id 
      WHERE o.cafe_id = ?${OB} AND date(o.created_at) = ? AND o.status != 'voided' 
      GROUP BY oi.name ORDER BY qty DESC LIMIT 5`).all(cafeId, ...BP, today),
    weeklyRevenue: (() => {
      const data = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(Date.now() - i * 86400000).toISOString().split('T')[0];
        const r = db.prepare(`SELECT COALESCE(SUM(total),0) as rev FROM orders WHERE cafe_id = ?${B} AND date(created_at) = ? AND status != 'voided'`).get(cafeId, ...BP, d);
        data.push({ date: d, revenue: r.rev || 0 });
      }
      return data;
    })(),
  };
  res.json(stats);
});

// ── Categories & Category Master ──
app.get('/api/categories', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare(`
    SELECT c.*, COUNT(m.id) as item_count 
    FROM categories c 
    LEFT JOIN menu_items m ON c.id = m.category_id AND m.cafe_id = c.cafe_id
    WHERE c.cafe_id = ?
    GROUP BY c.id 
    ORDER BY c.sort_order, c.name
  `).all(cafeId);
  res.json(rows);
});

app.post('/api/categories', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, slug, color, icon, image, sort_order, actor_name, actor_id } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Category name is required' });
  const safeSlug = (slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '_')).trim();
  const info = db.prepare('INSERT INTO categories (cafe_id, name, slug, color, icon, image, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, name.trim(), safeSlug, color || '#e8b94a', icon || '🍽️', image || null, sort_order || 99);

  auditLog(actor_id, actor_name || 'Owner', 'CREATE', 'category', info.lastInsertRowid, null, req.body, `Created Category "${name.trim()}" (slug: ${safeSlug})`, name.trim());
  broadcast('category_created', { cafe_id: cafeId, id: info.lastInsertRowid, name: name.trim() });
  broadcast('menu_sections_updated', { cafe_id: cafeId, category_id: info.lastInsertRowid });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId, name: name.trim(), slug: safeSlug, color, icon, image });
});

app.put('/api/categories/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { name, slug, color, icon, image, active, show_on_menu, sort_order, actor_name, actor_id } = req.body;
  const old = db.prepare('SELECT * FROM categories WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Category not found for this cafe' });
  db.prepare(`UPDATE categories SET 
    name = COALESCE(?, name), 
    slug = COALESCE(?, slug), 
    color = COALESCE(?, color), 
    icon = COALESCE(?, icon), 
    image = COALESCE(?, image), 
    active = COALESCE(?, active), 
    show_on_menu = COALESCE(?, show_on_menu), 
    sort_order = COALESCE(?, sort_order) 
    WHERE id = ? AND cafe_id = ?`)
    .run(
      name ? name.trim() : null,
      slug ? slug.trim() : null,
      color,
      icon,
      image !== undefined ? (image ? image.trim() : null) : null,
      active !== undefined ? (active ? 1 : 0) : null,
      show_on_menu !== undefined ? (show_on_menu ? 1 : 0) : null,
      sort_order,
      req.params.id,
      cafeId
    );

  auditLog(actor_id, actor_name || 'Owner', 'UPDATE', 'category', req.params.id, old, req.body, `Updated Category "${old?.name || req.params.id}"`, name || old?.name);
  broadcast('category_updated', { cafe_id: cafeId, id: req.params.id, show_on_menu: show_on_menu !== undefined ? (show_on_menu ? 1 : 0) : old?.show_on_menu, image });
  broadcast('menu_sections_updated', { cafe_id: cafeId, category_id: req.params.id });
  res.json({ success: true });
});

// Quick Image Update Endpoint for Categories
app.put('/api/categories/:id/image', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { image, actor_name, actor_id } = req.body;
  if (!image) return res.status(400).json({ error: 'Image URL is required' });
  const old = db.prepare('SELECT * FROM categories WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Category not found' });

  db.prepare('UPDATE categories SET image = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?').run(image.trim(), req.params.id, cafeId);
  auditLog(actor_id, actor_name || 'Owner', 'UPDATE_IMAGE', 'category', req.params.id, { image: old.image }, { image: image.trim() }, `Updated Image for Category "${old.name}"`, old.name);
  broadcast('category_updated', { cafe_id: cafeId, id: req.params.id, image: image.trim() });
  broadcast('menu_sections_updated', { cafe_id: cafeId, category_id: req.params.id, image: image.trim() });
  res.json({ success: true, id: req.params.id, image: image.trim() });
});

// Quick Image Update Endpoint for Sections (supports both dyn-cat-18 and built-in section IDs)
app.put('/api/menu/sections/:id/image', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { image, actor_name, actor_id } = req.body;
  if (!image) return res.status(400).json({ error: 'Image URL is required' });
  const secId = req.params.id;

  let catId = null;
  if (secId.startsWith('dyn-cat-')) {
    catId = parseInt(secId.replace('dyn-cat-', ''));
  } else {
    const builtin = BUILTIN_MENU_SECTIONS.find(s => s.id === secId);
    if (builtin && builtin.category_slug) {
      const catRow = db.prepare('SELECT id FROM categories WHERE cafe_id = ? AND slug = ?').get(cafeId, builtin.category_slug);
      if (catRow) catId = catRow.id;
    }
  }

  if (catId) {
    db.prepare('UPDATE categories SET image = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?').run(image.trim(), catId, cafeId);
    broadcast('category_updated', { cafe_id: cafeId, id: catId, image: image.trim() });
  }

  broadcast('menu_sections_updated', { cafe_id: cafeId, section_id: secId, image: image.trim() });
  res.json({ success: true, section_id: secId, image: image.trim(), category_id: catId });
});

app.delete('/api/categories/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { confirmation_text, actor_name, actor_id } = req.body || {};
  const old = db.prepare('SELECT * FROM categories WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Category not found' });

  const count = db.prepare('SELECT COUNT(*) as count FROM menu_items WHERE category_id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (count && count.count > 0) {
    return res.status(400).json({ error: `Cannot delete: ${count.count} menu item(s) are currently in this category. Move or reassign the items first.` });
  }

  db.prepare('DELETE FROM categories WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  auditLog(actor_id, actor_name || 'Owner', 'DELETE', 'category', req.params.id, old, null, `Permanently deleted Category "${old.name}" after typed confirmation: "${confirmation_text || 'confirmed'}"`, old.name);
  broadcast('category_deleted', { cafe_id: cafeId, id: req.params.id });
  broadcast('menu_sections_updated', { cafe_id: cafeId, category_id: req.params.id });
  res.json({ success: true, message: `Category "${old.name}" deleted successfully!` });
});

// ── Reorder Categories & Toggle Visibility on Live Menu ──
app.post('/api/categories/reorder', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { categories: reorderedCats, actor_name, actor_id } = req.body;
  if (!Array.isArray(reorderedCats)) {
    return res.status(400).json({ error: 'Categories array is required' });
  }

  const updateStmt = db.prepare('UPDATE categories SET sort_order = ?, show_on_menu = ? WHERE id = ? AND cafe_id = ?');
  const updateMany = db.transaction((cats) => {
    cats.forEach(c => {
      updateStmt.run(
        c.sort_order !== undefined ? parseInt(c.sort_order, 10) : 99,
        c.show_on_menu !== undefined ? (c.show_on_menu ? 1 : 0) : 1,
        c.id,
        cafeId
      );
    });
  });

  try {
    updateMany(reorderedCats);
    broadcast('categories_updated', { cafe_id: cafeId, count: reorderedCats.length });
    broadcast('menu_sections_updated', { cafe_id: cafeId, count: reorderedCats.length });
    res.json({ success: true, message: 'Categories order & visibility updated!' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── Digital Menu Sections ON/OFF Customization API ──
const BUILTIN_MENU_SECTIONS = [
  { id: 'combos', name: 'Super Combos', category_slug: 'combos', category_id: 1, icon: '🔥', image: '/combos_bg.jpg', default_active: 1, description: 'Curated Combos with Burgers, Pizza, Wraps & Shakes' },
  { id: 'pizza', name: 'Say Cheese Pizza', category_slug: 'pizza', category_id: 4, icon: '🍕', image: '/img_pizza.jpg', default_active: 1, description: 'Stone-baked 100% mozzarella, freshly rolled crust (03–07)' },
  { id: 'burgers', name: 'Townside Burgers', category_slug: 'burgers', category_id: 2, icon: '🍔', image: '/img_burgers.jpg', default_active: 1, description: 'Juicy, loaded, vegetarian patties (01)' },
  { id: 'sandwiches', name: 'Healthy Brown Bread Sandwiches', category_slug: 'sandwiches', category_id: 5, icon: '🥪', image: '/img_sandwiches.jpg', default_active: 1, description: 'Wholesome jumbo grilled sandwiches (08)' },
  { id: 'pasta', name: 'Townside Pasta', category_slug: 'pasta', category_id: 3, icon: '🍝', image: '/img_pasta.jpg', default_active: 1, description: 'Italian recipes, rich creamy sauces (02)' },
  { id: 'garlic', name: 'Cheesy Stuffed Garlic Bread', category_slug: 'garlic', category_id: 6, icon: '🧄', image: '/img_garlic.jpg', default_active: 1, description: 'Pull-apart cheesy garlic butter infused goodness (09)' },
  { id: 'wraps', name: 'Townside Signature Wraps', category_slug: 'wraps', category_id: 7, icon: '🌯', image: '/img_wraps.jpg', default_active: 1, description: 'Roll it up, bite the vibe · Freshly grilled tortilla (10)' },
  { id: 'maggi', name: 'Townside Maggi Mania', category_slug: 'maggi', category_id: 8, icon: '🍜', image: '/img_maggi.jpg', default_active: 1, description: 'Nostalgia in every slurp · Steaming hot & comforting (11)' },
  { id: 'sides', name: 'Crispy Bites & Sides', category_slug: 'sides', category_id: 9, icon: '🍟', image: '/img_sides.jpg', default_active: 1, description: 'Golden, crispy, the perfect meal companions (12)' },
  { id: 'coffee', name: 'Townside Coffee Menu', category_slug: 'coffee', alt_slugs: ['hotcoffee', 'coldcoffee'], category_id: 12, alt_category_id: 13, icon: '☕', image: '/img_coffee.jpg', default_active: 1, description: 'Freshly brewed Hot & Chilled Blended Frappes (16)' },
  { id: 'tea', name: 'Townside Tea Tales', category_slug: 'tea', category_id: 15, icon: '🍵', image: '/img_tea.jpg', default_active: 1, description: 'Handcrafted Masalas & Fresh Herbs in Cutting Glasses (17)' },
  { id: 'kulhad', name: 'Townside Kulhad Tea', category_slug: 'kulhad', category_id: 16, icon: '🪔', image: '/img_kulhad.jpg', default_active: 1, description: 'Mitti Ki Khushboo, Chai Ki Pyaas in Baked Clay (18)' },
  { id: 'shakes', name: 'Refreshments — Shakes', category_slug: 'shakes', category_id: 11, icon: '🥤', image: '/img_shakes.jpg', default_active: 1, description: 'Thick, creamy, dreamy chilled delights (14)' },
  { id: 'mojito', name: 'Townside Mojito & Mocktails', category_slug: 'mojito', category_id: 17, icon: '🍹', image: '/mojito_virgin.jpg', default_active: 1, description: 'Fresh Mint, Zesty Citrus, Ice Cold Refreshers (15)' },
  { id: 'sweets', name: 'Townside Sweet Cravings', category_slug: 'sweets', category_id: 10, icon: '🍰', image: '/img_sweets.jpg', default_active: 1, description: 'Warm chocolate brownies & fudge delights (13)' },
  { id: 'customer-love-section', name: 'Customer Love (Guest Reviews)', type: 'reviews', icon: '⭐', image: '/logo.png', default_active: 1, description: 'Google 5-Star Reviews Wall & Verified Patron Testimonials' },
  { id: 'offers', name: 'Festival Offers & Margin Deals', type: 'offers', icon: '🎉', image: '/cat_combos.png', default_active: 1, description: 'Dynamic Celebration Deals & Value Combos Ribbon' },
  { id: 'promo-bar', name: 'Top Announcement Ticker', type: 'ticker', icon: '📢', image: '/logo.png', default_active: 1, description: 'Floating Top Notification Ribbon & Seasonal Greeting' }
];

app.get('/api/menu/sections', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const settings = getCafeSettings(cafeId);
    let visibilityMap = {};
    try {
      visibilityMap = JSON.parse(settings.menu_section_visibility || '{}');
    } catch (e) {
      visibilityMap = {};
    }

    const categories = db.prepare(`
      SELECT c.*, COUNT(m.id) as item_count 
      FROM categories c 
      LEFT JOIN menu_items m ON c.id = m.category_id AND m.cafe_id = c.cafe_id
      WHERE c.cafe_id = ?
      GROUP BY c.id 
      ORDER BY c.sort_order ASC
    `).all(cafeId);

    const catBySlug = new Map();
    const catById = new Map();
    categories.forEach(c => {
      catBySlug.set(c.slug, c);
      catById.set(c.id, c);
    });

    const sections = BUILTIN_MENU_SECTIONS.map(sec => {
      let isVisible = 1;
      let itemCount = 0;

      if (sec.type === 'reviews') {
        isVisible = visibilityMap[sec.id] !== undefined ? (visibilityMap[sec.id] ? 1 : 0) : (settings.show_testimonials !== 0 ? 1 : 0);
        itemCount = 3;
      } else if (sec.type === 'offers') {
        const activeOffersCount = db.prepare('SELECT COUNT(*) as c FROM combo_offers WHERE is_active = 1').get()?.c || 0;
        itemCount = activeOffersCount;
        isVisible = visibilityMap[sec.id] !== undefined ? (visibilityMap[sec.id] ? 1 : 0) : 1;
      } else if (sec.type === 'ticker') {
        isVisible = visibilityMap[sec.id] !== undefined ? (visibilityMap[sec.id] ? 1 : 0) : (settings.theme_banner_active !== 0 ? 1 : 0);
      } else if (sec.id === 'coffee') {
        const c1 = catById.get(12);
        const c2 = catById.get(13);
        itemCount = (c1?.item_count || 0) + (c2?.item_count || 0);
        if (visibilityMap[sec.id] !== undefined) {
          isVisible = visibilityMap[sec.id] ? 1 : 0;
        } else {
          isVisible = (c1?.show_on_menu !== 0 || c2?.show_on_menu !== 0) ? 1 : 0;
        }
      } else {
        const cat = catBySlug.get(sec.category_slug) || catById.get(sec.category_id);
        itemCount = cat?.item_count || 0;
        if (visibilityMap[sec.id] !== undefined) {
          isVisible = visibilityMap[sec.id] ? 1 : 0;
        } else if (cat) {
          isVisible = cat.show_on_menu !== 0 ? 1 : 0;
        }
      }

      const catObj = catBySlug.get(sec.category_slug) || catById.get(sec.category_id);

      return {
        ...sec,
        image: catObj?.image || sec.image || null,
        item_count: itemCount,
        is_visible: isVisible
      };
    });

    // Also append any user-created custom categories (id > 17)
    categories.filter(c => c.id > 17).forEach(cat => {
      const secId = `dyn-cat-${cat.id}`;
      const isVisible = visibilityMap[secId] !== undefined ? (visibilityMap[secId] ? 1 : 0) : (cat.show_on_menu !== 0 ? 1 : 0);
      sections.push({
        id: secId,
        name: cat.name,
        category_id: cat.id,
        category_slug: cat.slug,
        icon: cat.icon || '🍽️',
        image: cat.image || '/combos_bg.jpg',
        description: `Custom Category (${cat.item_count || 0} items)`,
        item_count: cat.item_count || 0,
        is_visible: isVisible,
        is_custom: true
      });
    });

    const fullMap = {};
    sections.forEach(s => { fullMap[s.id] = s.is_visible; });

    res.json({ success: true, sections, visibility_map: fullMap });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/menu/sections/toggle', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { section_id, is_visible, actor_name, actor_id } = req.body;
    if (!section_id) return res.status(400).json({ error: 'section_id is required' });

    const newVisibility = is_visible ? 1 : 0;
    const settings = getCafeSettings(cafeId);
    let visibilityMap = {};
    try {
      visibilityMap = JSON.parse(settings.menu_section_visibility || '{}');
    } catch (e) {
      visibilityMap = {};
    }

    visibilityMap[section_id] = newVisibility;

    const settingsPatch = { menu_section_visibility: JSON.stringify(visibilityMap) };
    if (section_id === 'customer-love-section') {
      settingsPatch.show_testimonials = newVisibility;
    } else if (section_id === 'promo-bar') {
      settingsPatch.theme_banner_active = newVisibility;
    } else if (section_id === 'coffee') {
      db.prepare('UPDATE categories SET show_on_menu = ? WHERE cafe_id = ? AND (id IN (12, 13) OR slug IN (\'hotcoffee\', \'coldcoffee\'))').run(newVisibility, cafeId);
    } else if (section_id.startsWith('dyn-cat-')) {
      const catId = parseInt(section_id.replace('dyn-cat-', ''), 10);
      if (catId) db.prepare('UPDATE categories SET show_on_menu = ? WHERE id = ? AND cafe_id = ?').run(newVisibility, catId, cafeId);
    } else {
      const builtin = BUILTIN_MENU_SECTIONS.find(s => s.id === section_id);
      if (builtin && builtin.category_slug) {
        db.prepare('UPDATE categories SET show_on_menu = ? WHERE cafe_id = ? AND (slug = ? OR id = ?)').run(newVisibility, cafeId, builtin.category_slug, builtin.category_id || 0);
      }
    }

    updateCafeSettings(cafeId, settingsPatch);

    auditLog(actor_id, actor_name || 'Owner', 'UPDATE', 'menu_section', section_id, null, { is_visible: newVisibility }, `Toggled Menu Section "${section_id}" ${newVisibility ? 'ON (Visible)' : 'OFF (Hidden)'}`, section_id);
    broadcast('menu_sections_updated', { section_id, is_visible: newVisibility, visibility_map: visibilityMap });
    broadcast('categories_updated', {});

    res.json({ success: true, section_id, is_visible: newVisibility, visibility_map: visibilityMap });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/menu/sections/bulk-toggle', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    const { is_visible, actor_name, actor_id } = req.body;
    const newVisibility = is_visible ? 1 : 0;

    const visibilityMap = {};
    BUILTIN_MENU_SECTIONS.forEach(s => { visibilityMap[s.id] = newVisibility; });
    const allCats = db.prepare('SELECT id, slug FROM categories WHERE cafe_id = ?').all(cafeId);
    allCats.forEach(c => {
      visibilityMap[`dyn-cat-${c.id}`] = newVisibility;
      if (c.slug) visibilityMap[c.slug] = newVisibility;
    });

    db.prepare('UPDATE categories SET show_on_menu = ? WHERE cafe_id = ?').run(newVisibility, cafeId);
    updateCafeSettings(cafeId, {
      show_testimonials: newVisibility,
      menu_section_visibility: JSON.stringify(visibilityMap)
    });

    auditLog(actor_id, actor_name || 'Owner', 'UPDATE', 'menu_sections', 'bulk', null, { is_visible: newVisibility, cafe_id: cafeId }, `Bulk toggled all Menu Sections ${newVisibility ? 'ALL ON' : 'ALL OFF'}`);
    broadcast('menu_sections_updated', { cafe_id: cafeId, is_bulk: true, is_visible: newVisibility, visibility_map: visibilityMap });
    broadcast('categories_updated', { cafe_id: cafeId });

    res.json({ success: true, is_visible: newVisibility, visibility_map: visibilityMap });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── WhatsApp Instant Bill & Receipt Dispatcher ──
app.post('/api/whatsapp/bill-link', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { order_id, phone, custom_note } = req.body;
  if (!order_id) return res.status(400).json({ error: 'Order ID is required' });

  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND cafe_id = ?').get(order_id, cafeId);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order_id);
  const settings = getCafeSettings(cafeId);
  const tables = db.prepare('SELECT * FROM tables WHERE id = ?').get(order.table_id || 0);

  const cleanPhone = (phone || order.customer_phone || '').replace(/[^0-9]/g, '');
  const targetPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;

  const orderNo = order.order_number || `#${order.id}`;
  const dtStr = new Date(order.created_at || Date.now()).toLocaleString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true
  });
  const orderType = (order.type || 'dine_in').toUpperCase();
  const tableInfo = tables ? `(Table ${tables.table_number})` : (order.table_id ? `(Table ${order.table_id})` : '');

  const itemsFormatted = items.map(it => `• ${it.qty}x ${it.name} — ₹${(it.price * it.qty).toFixed(2)}`).join('\n');
  const subtotal = Number(order.subtotal || order.total).toFixed(2);
  const tax = Number(order.tax || 0);
  const taxLine = tax > 0 ? `GST: ₹${tax.toFixed(2)}` : '';
  const total = Number(order.total).toFixed(2);
  const paymentStatus = (order.payment_status || 'paid').toUpperCase() + ' ✅';

  let msg = `🧾 *${settings.cafe_name || 'Our Cafe'} — Bill Receipt ${orderNo}*\n`;
  msg += `👤 Customer: ${order.customer_name || 'Valued Guest'}\n`;
  msg += `🍽️ Order: ${orderType} ${tableInfo}\n`;
  msg += `💰 *Grand Total: ₹${total}* (${paymentStatus})\n`;
  msg += `────────────────────\n`;
  msg += `📄 *View & Print Official Thermal Bill Slip:*\n`;
  const billSlipIdent = order.order_number || order.id;
  const billSlipTok = security.makeTrackingToken(db, 'slip', billSlipIdent, cafeId);
  msg += `${req.protocol}://${req.get('host')}/slip/bill/${billSlipIdent}?t=${encodeURIComponent(billSlipTok)}\n`;
  msg += `────────────────────\n`;
  msg += `✨ *Thank you for dining with ${settings.cafe_name || 'us'}!* Visit again soon! 💖`;
  if (custom_note || settings.receipt_footer) {
    msg += `\n${custom_note || settings.receipt_footer}\n`;
  }

  const waUrl = targetPhone ? `https://wa.me/${targetPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;

  res.json({
    success: true,
    message: msg,
    wa_url: waUrl,
    phone: targetPhone
  });
});

// ── WhatsApp Birthday / Anniversary Greeting Dispatcher ──
app.post('/api/whatsapp/birthday-link', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { customer_name, phone, treat_name } = req.body;
  const settings = getCafeSettings(cafeId);
  const cafeName = settings.cafe_name || 'Our Cafe';
  const menuUrl = settings.whatsapp_menu_url || getPublicMenuUrl(req, cafeId);

  const cleanPhone = (phone || '').replace(/[^0-9]/g, '');
  const targetPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
  const name = customer_name || 'Valued Customer';
  const treat = treat_name || 'Chocolate Brownie with Ice Cream';

  let msg = `🎉 *Happy Birthday from ${cafeName}!* 🎂\n\n`;
  msg += `Dear ${name},\n`;
  msg += `The entire team at ${cafeName} wishes you a joyful and flavor-filled Birthday! 🎈\n\n`;
  msg += `🎁 *Your Exclusive Birthday Gift:*\n`;
  msg += `Enjoy a complimentary *${treat}* on us when you dine today!\n\n`;
  msg += `🌐 Check out our Digital Menu & Celebration Combos:\n`;
  msg += `${menuUrl}\n`;
  msg += `📍 ${settings.cafe_address || ''}\n`;
  msg += `📞 Reserve your celebration table: ${settings.cafe_phone || ''}\n`;

  const waUrl = targetPhone ? `https://wa.me/${targetPhone}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;

  res.json({
    success: true,
    message: msg,
    wa_url: waUrl,
    phone: targetPhone
  });
});

// ── Layout, Header, Greeting & Testimonial Settings ──
app.get('/api/settings/layout-customizer', (req, res) => {
  const s = getCafeSettings(req.cafeId || getActiveCafeId('townside'));
  res.json({
    success: true,
    greeting_position: s?.greeting_position || 'top_ticker',
    header_style: s?.header_style || 'classic',
    footer_config: (() => { try { return JSON.parse(s?.footer_config || '{}'); } catch (e) { return {}; } })(),
    font_config: (() => { try { return JSON.parse(s?.font_config || '{}'); } catch (e) { return {}; } })(),
    show_testimonials: s?.show_testimonials !== 0,
    show_birthdays: s?.show_birthdays !== 0,
    theme_greeting: s?.theme_greeting || `✦ Welcome to ${s?.cafe_name || 'Our Cafe'} ✦`,
    theme_banner_active: s?.theme_banner_active !== 0,
    theme_banner_text: s?.theme_banner_text || ''
  });
});

app.post('/api/settings/layout-customizer', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { greeting_position, header_style, footer_config, font_config, show_testimonials, show_birthdays, theme_greeting, theme_banner_active, theme_banner_text } = req.body;

  const fCfg = typeof footer_config === 'object' ? JSON.stringify(footer_config) : (footer_config || '{}');
  const fnCfg = typeof font_config === 'object' ? JSON.stringify(font_config) : (font_config || '{}');

  const patch = {
    greeting_position: greeting_position || 'top_ticker',
    header_style: header_style || 'classic',
    footer_config: fCfg,
    font_config: fnCfg,
    show_testimonials: show_testimonials !== false ? 1 : 0,
    show_birthdays: show_birthdays !== false ? 1 : 0,
    theme_banner_active: theme_banner_active ? 1 : 0
  };
  if (theme_greeting !== undefined) patch.theme_greeting = theme_greeting;
  if (theme_banner_text !== undefined) patch.theme_banner_text = theme_banner_text;
  updateCafeSettings(cafeId, patch);

  broadcast('layout_updated', {
    cafe_id: cafeId,
    greeting_position,
    header_style,
    show_testimonials,
    show_birthdays,
    theme_greeting
  });

  res.json({ success: true, message: 'Layout, Header & Footer settings saved!' });
});

// ── Subcategories Master ──
app.get('/api/subcategories', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { category_id } = req.query;
  let sql = `SELECT s.*, c.name as category_name, c.slug as category_slug
    FROM subcategories s
    JOIN categories c ON c.id = s.category_id
    WHERE COALESCE(s.cafe_id, c.cafe_id) = ?`;
  const params = [cafeId];
  if (category_id) { sql += ' AND s.category_id = ?'; params.push(category_id); }
  sql += ' ORDER BY s.sort_order ASC, s.name ASC';
  const rows = db.prepare(sql).all(...params);
  res.json(rows);
});

app.post('/api/subcategories', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { category_id, name, slug, active, sort_order, actor_name, actor_id } = req.body;
  if (!category_id || !name || !name.trim()) return res.status(400).json({ error: 'Category and subcategory name are required' });
  const safeSlug = (slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '_')).trim();
  const cat = db.prepare('SELECT id FROM categories WHERE id = ? AND cafe_id = ?').get(category_id, cafeId);
  if (!cat) return res.status(404).json({ error: 'Parent category not found' });
  const info = db.prepare('INSERT INTO subcategories (cafe_id, category_id, name, slug, active, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cafeId, category_id, name.trim(), safeSlug, active !== undefined ? (active ? 1 : 0) : 1, sort_order || 99);
  auditLog(actor_id, actor_name || 'Owner', 'CREATE', 'subcategory', info.lastInsertRowid, null, req.body, `Created Subcategory "${name.trim()}" under category ${category_id}`, name.trim());
  broadcast('subcategory_created', { cafe_id: cafeId, id: info.lastInsertRowid, name: name.trim(), category_id });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId, name: name.trim(), slug: safeSlug, category_id });
});

app.put('/api/subcategories/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { category_id, name, slug, active, sort_order, actor_name, actor_id } = req.body;
  const old = db.prepare('SELECT * FROM subcategories WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Subcategory not found' });
  const safeSlug = (slug || old.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '_')).trim();
  db.prepare(`UPDATE subcategories SET
    category_id = COALESCE(?, category_id),
    name = COALESCE(?, name),
    slug = COALESCE(?, slug),
    active = COALESCE(?, active),
    sort_order = COALESCE(?, sort_order)
    WHERE id = ? AND cafe_id = ?`)
    .run(category_id, name ? name.trim() : null, safeSlug, active !== undefined ? (active ? 1 : 0) : null, sort_order, req.params.id, cafeId);
  auditLog(actor_id, actor_name || 'Owner', 'UPDATE', 'subcategory', req.params.id, old, req.body, `Updated Subcategory "${old.name}"`, name || old?.name);
  broadcast('subcategory_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

app.delete('/api/subcategories/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { confirmation_text, actor_name, actor_id } = req.body || {};
  const old = db.prepare('SELECT * FROM subcategories WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Subcategory not found' });
  db.prepare('DELETE FROM subcategories WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  auditLog(actor_id, actor_name || 'Owner', 'DELETE', 'subcategory', req.params.id, old, null, `Deleted Subcategory "${old.name}"`, old.name);
  broadcast('subcategory_deleted', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true, message: `Subcategory "${old.name}" deleted!` });
});

// ── Attributes & Modifiers Master Head System ──
app.get('/api/attributes', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const attrs = db.prepare('SELECT * FROM menu_attributes WHERE cafe_id = ? ORDER BY sort_order ASC, id ASC').all(cafeId);
  const result = attrs.map(a => {
    const options = db.prepare('SELECT * FROM menu_attribute_options WHERE attribute_id = ? ORDER BY sort_order ASC, id ASC').all(a.id);
    return { ...a, options };
  });
  res.json(result);
});

app.post('/api/attributes', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { id, name, code, field_type, category_ids, is_required, sort_order, options, actor_name, actor_id } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Attribute name is required' });
  let safeCode = (code || name.toLowerCase().replace(/[^a-z0-9]+/g, '_')).trim();
  if (!id) {
    const existing = db.prepare('SELECT id FROM menu_attributes WHERE code = ? AND cafe_id = ?').get(safeCode, cafeId);
    if (existing) safeCode = `${safeCode}_${cafeId}_${Date.now().toString(36)}`;
  }

  let attrId = id;
  const isUpdate = !!attrId;
  const old = isUpdate ? db.prepare('SELECT * FROM menu_attributes WHERE id = ? AND cafe_id = ?').get(attrId, cafeId) : null;

  if (isUpdate) {
    if (!old) return res.status(404).json({ error: 'Attribute not found' });
    db.prepare(`
      UPDATE menu_attributes SET
        name = ?, code = ?, field_type = ?, category_ids = ?, is_required = ?, sort_order = ?
      WHERE id = ? AND cafe_id = ?
    `).run(name.trim(), safeCode, field_type || 'select', category_ids || 'all', is_required ? 1 : 0, sort_order || 0, attrId, cafeId);

    // Delete existing options to re-insert
    db.prepare('DELETE FROM menu_attribute_options WHERE attribute_id = ?').run(attrId);
    auditLog(actor_id, actor_name || 'Owner', 'UPDATE', 'attributes', attrId, old, req.body, `Updated Attribute "${name.trim()}" (${safeCode}) with ${(options || []).length} options`, name.trim());
  } else {
    const info = db.prepare(`
      INSERT INTO menu_attributes (cafe_id, name, code, field_type, category_ids, is_required, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(cafeId, name.trim(), safeCode, field_type || 'select', category_ids || 'all', is_required ? 1 : 0, sort_order || 0);
    attrId = info.lastInsertRowid;
    auditLog(actor_id, actor_name || 'Owner', 'CREATE', 'attributes', attrId, null, req.body, `Created Attribute "${name.trim()}" (${safeCode}) with ${(options || []).length} options`, name.trim());
  }

  // Insert child options
  if (Array.isArray(options) && options.length > 0) {
    const insertOpt = db.prepare(`
      INSERT INTO menu_attribute_options (cafe_id, attribute_id, label, price_delta, is_default, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    options.forEach((opt, idx) => {
      if (opt.label && opt.label.trim()) {
        insertOpt.run(cafeId, attrId, opt.label.trim(), Number(opt.price_delta) || 0, opt.is_default ? 1 : 0, opt.sort_order || (idx + 1));
      }
    });
  }

  broadcast('attributes_updated', { cafe_id: cafeId, id: attrId });
  res.json({ success: true, id: attrId, name: name.trim() });
});

app.delete('/api/attributes/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { confirmation_text, actor_name, actor_id } = req.body || {};
  const old = db.prepare('SELECT * FROM menu_attributes WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Attribute not found' });

  db.prepare('DELETE FROM menu_attribute_options WHERE attribute_id = ?').run(req.params.id);
  db.prepare('DELETE FROM menu_attributes WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);

  auditLog(actor_id, actor_name || 'Owner', 'DELETE', 'attributes', req.params.id, old, null, `Permanently deleted Attribute "${old.name}" after typed confirmation: "${confirmation_text || 'confirmed'}"`, old.name);
  broadcast('attributes_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true, message: `Attribute "${old.name}" deleted successfully!` });
});

// ── Attributes applicable to a menu item ──
app.get('/api/menu-items/:id/attributes', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const menuItem = db.prepare('SELECT m.*, c.slug as category_slug FROM menu_items m LEFT JOIN categories c ON c.id = m.category_id WHERE m.id = ? AND m.cafe_id = ?').get(req.params.id, cafeId);
  if (!menuItem) return res.status(404).json({ error: 'Menu item not found' });
  const catSlug = menuItem.category_slug || '';
  const allAttrs = db.prepare('SELECT * FROM menu_attributes WHERE cafe_id = ? ORDER BY sort_order ASC, id ASC').all(cafeId);
  const result = [];
  for (const a of allAttrs) {
    // attribute applies if category_ids is 'all' or includes the item's category slug/id
    let applies = false;
    const cid = (a.category_ids || 'all').trim().toLowerCase();
    if (cid === 'all' || cid === '*' || cid === '') applies = true;
    else {
      const parts = cid.split(',').map(s => s.trim());
      if (parts.includes(catSlug) || parts.includes(String(menuItem.category_id))) applies = true;
    }
    // also check explicit item_attributes link
    const linked = db.prepare('SELECT 1 FROM item_attributes WHERE menu_item_id = ? AND attribute_id = ?').get(menuItem.id, a.id);
    if (linked) applies = true;
    if (!applies) continue;
    const options = db.prepare('SELECT * FROM menu_attribute_options WHERE attribute_id = ? ORDER BY sort_order ASC, id ASC').all(a.id);
    result.push({ ...a, options });
  }
  res.json({ success: true, menu_item_id: menuItem.id, attributes: result });
});

// ── Menu Items ──
app.get('/api/menu', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare(`
    SELECT m.*, c.name as category_name, c.slug as category_slug
    FROM menu_items m LEFT JOIN categories c ON m.category_id = c.id
    WHERE m.cafe_id = ?
    ORDER BY c.sort_order, m.sort_order, m.name
  `).all(cafeId);
  res.json(rows);
});

app.get('/api/menu/kitchen', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare(`
    SELECT m.*, c.name as category_name
    FROM menu_items m LEFT JOIN categories c ON m.category_id = c.id
    WHERE m.cafe_id = ? AND m.available = 1 AND m.kitchen_display = 1
    ORDER BY c.sort_order, m.sort_order, m.name
  `).all(cafeId);
  res.json(rows);
});

app.post('/api/menu', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { category_id, name, description, price, cost, prep_time, veg, available, image, featured, sort_order, kitchen_display, actor_id, actor_name } = req.body;
  const info = db.prepare('INSERT INTO menu_items (cafe_id, category_id, name, description, price, cost, prep_time, veg, available, image, featured, sort_order, kitchen_display) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, category_id, name, description, price, cost, prep_time || 10, veg ? 1 : 0, (available === undefined || available === null) ? 1 : (available ? 1 : 0), image, featured ? 1 : 0, sort_order || 0, kitchen_display ? 1 : 0);
  auditLog(actor_id, actor_name, 'create_menu_item', 'menu_item', info.lastInsertRowid, null, req.body, `Created menu dish "${name}" @ ₹${price}`, name);
  broadcast('menu_created', { cafe_id: cafeId, id: info.lastInsertRowid, name });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId });
});

app.put('/api/menu/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { category_id, name, description, price, cost, prep_time, veg, available, image, featured, sort_order, kitchen_display, actor_id, actor_name } = req.body;
  const oldItem = db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!oldItem) return res.status(404).json({ error: 'Menu item not found' });
  db.prepare('UPDATE menu_items SET category_id=?, name=?, description=?, price=?, cost=?, prep_time=?, veg=?, available=?, image=?, featured=?, sort_order=?, kitchen_display=? WHERE id=? AND cafe_id=?')
    .run(category_id, name, description, price, cost, prep_time || 10, veg ? 1 : 0, available ? 1 : 0, image, featured ? 1 : 0, sort_order || 0, kitchen_display ? 1 : 0, req.params.id, cafeId);

  const changes = [];
  if (oldItem && Number(oldItem.price) !== Number(price)) changes.push(`Price: ₹${oldItem.price} ➔ ₹${price}`);
  if (oldItem && Number(oldItem.cost) !== Number(cost)) changes.push(`Cost: ₹${oldItem.cost} ➔ ₹${cost}`);
  if (oldItem && oldItem.name !== name) changes.push(`Name: "${oldItem.name}" ➔ "${name}"`);
  if (oldItem && oldItem.available !== (available ? 1 : 0)) changes.push(`Status: ${available ? 'Available' : 'Unavailable'}`);
  const summary = changes.length > 0 ? changes.join(', ') : 'Menu item amended';

  auditLog(actor_id, actor_name, 'update_menu_item', 'menu_item', req.params.id, oldItem, req.body, summary, name || oldItem?.name);
  broadcast('menu_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

app.delete('/api/menu/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const delItem = db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!delItem) return res.status(404).json({ error: 'Menu item not found' });
  db.prepare('DELETE FROM menu_items WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  const conf = req.body?.confirmation_text ? ` (Confirmation: "${req.body.confirmation_text}")` : '';
  auditLog(req.body?.actor_id, req.body?.actor_name, 'DELETE', 'menu', req.params.id, delItem, null, `Permanently deleted menu dish "${delItem?.name}"${conf}`, delItem?.name);
  broadcast('menu_deleted', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

// ── Fast Direct POS Menu & Live Quick Updates ──
app.patch('/api/menu/:id/quick-update', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { price, available, name, actor_id, actor_name } = req.body;
  const oldItem = db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!oldItem) return res.status(404).json({ error: 'Menu dish not found' });

  const updates = [];
  const params = [];
  const changes = [];

  if (price !== undefined && !isNaN(Number(price))) {
    const newPrice = Math.max(0, Number(price));
    updates.push('price = ?');
    params.push(newPrice);
    changes.push(`Price: ₹${oldItem.price} ➔ ₹${newPrice}`);
  }
  if (available !== undefined) {
    const availVal = (available === 1 || available === true || available === '1') ? 1 : 0;
    updates.push('available = ?');
    params.push(availVal);
    changes.push(`Status: ${availVal ? '🟢 In Stock (Available)' : '🔴 86 (Sold Out / Unavailable)'}`);
  }
  if (name !== undefined && name.trim()) {
    updates.push('name = ?');
    params.push(name.trim());
    changes.push(`Name: "${oldItem.name}" ➔ "${name.trim()}"`);
  }

  if (updates.length > 0) {
    params.push(req.params.id, cafeId);
    db.prepare(`UPDATE menu_items SET ${updates.join(', ')} WHERE id = ? AND cafe_id = ?`).run(...params);
    const summary = changes.join(', ');
    auditLog(actor_id, actor_name || 'POS Cashier', 'quick_update_menu', 'menu_item', req.params.id, oldItem, req.body, summary, oldItem.name);
    broadcast('menu_updated', { cafe_id: cafeId, id: req.params.id, changes });
  }

  const updatedItem = db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  res.json({ success: true, item: updatedItem, summary: changes.join(', ') });
});

// Direct Quick-Add Dish from POS
app.post('/api/pos/quick-dish', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, category_id, price, cost, veg, prep_time, actor_id, actor_name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Dish name is required' });

  const dishPrice = Math.max(0, Number(price) || 0);
  const dishCost = Math.max(0, Number(cost) || Math.round(dishPrice * 0.35));
  const catId = Number(category_id) || 1;
  const isVeg = (veg === 0 || veg === false) ? 0 : 1;
  const prepTime = Number(prep_time) || 10;

  const info = db.prepare(`
    INSERT INTO menu_items (cafe_id, category_id, name, description, price, cost, prep_time, veg, available, kitchen_display)
    VALUES (?, ?, ?, 'Direct POS live menu item', ?, ?, ?, ?, 1, 1)
  `).run(cafeId, catId, name.trim(), dishPrice, dishCost, prepTime, isVeg);

  const newId = info.lastInsertRowid;
  auditLog(actor_id, actor_name || 'POS Cashier', 'quick_create_dish', 'menu_item', newId, null, req.body, `Quick created dish "${name}" @ ₹${dishPrice} via POS`, name);
  broadcast('menu_created', { id: newId, name: name.trim() });

  const newItem = db.prepare('SELECT m.*, c.name as category_name FROM menu_items m LEFT JOIN categories c ON m.category_id = c.id WHERE m.id = ?').get(newId);
  res.json({ success: true, item: newItem });
});

// Direct Claim/Grant Bonus from POS
app.post('/api/pos/claim-bonus', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { coupon_code, reward_type, customer_phone, customer_name, actor_name } = req.body;

  if (coupon_code && coupon_code.trim()) {
    const code = coupon_code.trim().toUpperCase();
    const claim = db.prepare("SELECT * FROM social_reward_claims WHERE cafe_id = ? AND coupon_code = ? AND status != 'redeemed'").get(cafeId, code);
    if (!claim) {
      return res.status(400).json({ error: 'Invalid or already redeemed coupon code' });
    }
    db.prepare("UPDATE social_reward_claims SET status = 'redeemed', redeemed_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?").run(claim.id, cafeId);
    broadcast('claims_updated', { cafe_id: cafeId, id: claim.id });
    auditLog(null, actor_name || 'POS Cashier', 'redeem_social_bonus', 'social_claim', claim.id, claim, { status: 'redeemed' }, `Redeemed coupon "${code}" for ${claim.reward_awarded}`, claim.customer_name);
    return res.json({ success: true, reward_meal: claim.reward_awarded, coupon_code: code, message: `Successfully redeemed coupon ${code} for "${claim.reward_awarded}"!` });
  }

  if (reward_type) {
    const code = 'POS-' + Math.floor(1000 + Math.random() * 9000);
    const info = db.prepare(`
      INSERT INTO social_reward_claims (cafe_id, rule_id, customer_name, customer_phone, platform, reward_awarded, status, coupon_code, proof_note, verified_by, redeemed_at)
      VALUES (?, NULL, ?, ?, 'pos_loyalty', ?, 'redeemed', ?, 'Direct POS staff loyalty bonus granted', ?, CURRENT_TIMESTAMP)
    `).run(
      cafeId,
      customer_name || 'Loyal Guest',
      customer_phone || 'WALKIN-POS',
      reward_type,
      code,
      actor_name || 'POS Cashier'
    );
    broadcast('claims_updated', { cafe_id: cafeId, id: info.lastInsertRowid });
    auditLog(null, actor_name || 'POS Cashier', 'grant_loyalty_bonus', 'social_claim', info.lastInsertRowid, null, req.body, `Granted loyalty bonus meal "${reward_type}" directly at POS`, customer_name);
    return res.json({ success: true, reward_meal: reward_type, coupon_code: code, message: `Granted "${reward_type}" as Free Loyalty Bonus!` });
  }

  res.status(400).json({ error: 'Please provide either a coupon code or a reward type' });
});

// ── Inventory ──
app.get('/api/inventory', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare('SELECT i.*, s.name as supplier_name FROM inventory_items i LEFT JOIN suppliers s ON i.supplier_id = s.id WHERE i.cafe_id = ? AND i.active = 1 ORDER BY i.name').all(cafeId);
  // Phase 6: each branch sees its own stock; "all branches" shows the total and a per-branch split
  res.json(await branchSvc.overlayInventory(cafeId, branchSvc.scopeFor(req), rows));
});

app.get('/api/inventory/low-stock', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const scope = branchSvc.scopeFor(req);
  if (scope.isAll || scope.isPrimary) {
    const rows = db.prepare("SELECT * FROM inventory_items WHERE cafe_id = ? AND current_stock <= min_stock AND active = 1 ORDER BY current_stock").all(cafeId);
    return res.json(scope.isAll ? rows : rows.map(r => ({ ...r, branch_id: scope.primaryId })));
  }
  const rows = await branchSvc.overlayInventory(cafeId, scope, db.prepare('SELECT * FROM inventory_items WHERE cafe_id = ? AND active = 1').all(cafeId));
  res.json(rows.filter(r => Number(r.current_stock) <= Number(r.min_stock || 0)).sort((a, b) => a.current_stock - b.current_stock));
});

app.post('/api/inventory', async (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { name, unit, current_stock, min_stock, cost_per_unit, supplier, supplier_id, actor_id, actor_name } = req.body;
  const invScope = branchSvc.scopeFor(req);
  const openingInBranch = !invScope.isPrimary;
  const info = db.prepare('INSERT INTO inventory_items (cafe_id, name, unit, current_stock, min_stock, cost_per_unit, supplier, supplier_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, name, unit || 'pcs', openingInBranch ? 0 : (current_stock || 0), min_stock || 0, cost_per_unit || 0, supplier || null, supplier_id || null);
  if (openingInBranch && Number(current_stock) > 0) await branchSvc.setStock(cafeId, invScope.id, info.lastInsertRowid, Number(current_stock));
  auditLog(actor_id, actor_name, 'create_inventory_item', 'inventory', info.lastInsertRowid, null, req.body, `Added stock item "${name}" (Stock: ${current_stock} ${unit}, Cost: ₹${cost_per_unit})`, name);
  broadcast('inventory_created', { cafe_id: cafeId, id: info.lastInsertRowid, name });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId });
});

app.put('/api/inventory/:id', async (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { name, unit, current_stock, min_stock, cost_per_unit, supplier, supplier_id, active, actor_id, actor_name } = req.body;
  const oldItem = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!oldItem) return res.status(404).json({ error: 'Inventory item not found' });
  const invScope = branchSvc.scopeFor(req);
  if (invScope.isPrimary) {
    // Primary branch (or "all branches"): unchanged behaviour. In "all" view current_stock shown was a total, so keep the primary count.
    let primaryStock = current_stock;
    if (invScope.isAll && (await branchSvc.listActive(cafeId)).length > 1) {
      // "All branches" shows a total; a changed total cannot say which branch changed
      const shown = (await branchSvc.overlayInventory(cafeId, invScope, [oldItem]))[0].current_stock;
      if (current_stock !== undefined && current_stock !== null && Math.abs(Number(current_stock) - Number(shown)) > 1e-9) {
        return res.status(400).json({ error: 'Choose a branch at the top to change its stock (All branches shows the total).' });
      }
      primaryStock = oldItem.current_stock;
    }
    db.prepare('UPDATE inventory_items SET name=?, unit=?, current_stock=?, min_stock=?, cost_per_unit=?, supplier=?, supplier_id=?, active=? WHERE id=? AND cafe_id=?')
      .run(name, unit, primaryStock, min_stock, cost_per_unit, supplier, supplier_id || null, active ? 1 : 0, req.params.id, cafeId);
  } else {
    db.prepare('UPDATE inventory_items SET name=?, unit=?, cost_per_unit=?, supplier=?, supplier_id=?, active=? WHERE id=? AND cafe_id=?')
      .run(name, unit, cost_per_unit, supplier, supplier_id || null, active ? 1 : 0, req.params.id, cafeId);
    if (current_stock !== undefined && current_stock !== null) await branchSvc.setStock(cafeId, invScope.id, oldItem.id, Number(current_stock));
    if (min_stock !== undefined && min_stock !== null) await branchSvc.setMinStock(cafeId, invScope.id, oldItem.id, Number(min_stock));
  }

  const changes = [];
  if (oldItem && Number(oldItem.cost_per_unit) !== Number(cost_per_unit)) changes.push(`Cost: ₹${oldItem.cost_per_unit} ➔ ₹${cost_per_unit}/${unit}`);
  if (oldItem && Number(oldItem.current_stock) !== Number(current_stock)) changes.push(`Stock: ${oldItem.current_stock} ➔ ${current_stock} ${unit}`);
  if (oldItem && oldItem.name !== name) changes.push(`Name: "${oldItem.name}" ➔ "${name}"`);
  const summary = changes.length > 0 ? changes.join(', ') : 'Inventory item amended';

  auditLog(actor_id, actor_name, 'update_inventory', 'inventory', req.params.id, oldItem, req.body, summary, name || oldItem?.name);
  broadcast('inventory_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

app.delete('/api/inventory/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const oldItem = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!oldItem) return res.status(404).json({ error: 'Inventory item not found' });
  db.prepare('UPDATE inventory_items SET active = 0 WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  auditLog(req.body?.actor_id, req.body?.actor_name, 'deactivate_inventory', 'inventory', req.params.id, oldItem, null, `Deactivated ingredient "${oldItem?.name}"`, oldItem?.name);
  broadcast('inventory_deleted', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

// Phase 2c: stock and money inputs must be real, positive numbers
function positiveQuantity(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

app.post('/api/inventory/:id/adjust', async (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { type, reason, reference_id, actor_id, actor_name } = req.body;
  if (!['in', 'out', 'waste'].includes(type)) return res.status(400).json({ error: 'Choose stock in, stock out or wastage' });
  const quantity = positiveQuantity(req.body.quantity);
  if (quantity === null) return res.status(400).json({ error: 'Quantity must be a number above 0' });
  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const change = type === 'in' ? quantity : -quantity;
  const adjBranch = branchSvc.scopeFor(req).writeId;
  const { before: stockBefore, after: newStock } = await branchSvc.addStock(cafeId, adjBranch, item.id, change);
  db.prepare('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, adjBranch, req.params.id, type, quantity, reason || null, reference_id || null);
  item.current_stock = stockBefore;

  const summary = `Stock adjusted: ${item.current_stock} ➔ ${newStock} ${item.unit} (${type === 'in' ? '+' : '-'}${quantity}) [Reason: ${reason || 'Manual Adjustment'}]`;
  auditLog(actor_id, actor_name, 'stock_adjustment', 'inventory', req.params.id, { current_stock: item.current_stock }, { current_stock: newStock, type, quantity, reason }, summary, item.name);

  broadcast('inventory_adjusted', { cafe_id: cafeId, id: req.params.id, new_stock: newStock });
  res.json({ success: true, new_stock: newStock });
});

app.get('/api/inventory/movements', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { item_id, type, start, end } = req.query;
  let sql = 'SELECT sm.*, i.name as item_name, i.unit FROM stock_movements sm JOIN inventory_items i ON sm.inventory_item_id = i.id WHERE i.cafe_id = ?';
  const params = [cafeId];
  if (item_id) { sql += ' AND sm.inventory_item_id = ?'; params.push(item_id); }
  if (type) { sql += ' AND sm.type = ?'; params.push(type); }
  if (start) { sql += ' AND date(sm.created_at) >= ?'; params.push(start); }
  if (end) { sql += ' AND date(sm.created_at) <= ?'; params.push(end); }
  const bw = branchSvc.where(branchSvc.scopeFor(req), 'sm.branch_id');
  sql += bw.sql; params.push(...bw.params);
  sql += ' ORDER BY sm.created_at DESC LIMIT 200';
  res.json(db.prepare(sql).all(...params));
});

// ── Recipes ──
function processRecipeIngredients(recipeId, ingredients, menuItemId) {
  const insertIng = db.prepare('INSERT INTO recipe_ingredients (recipe_id, inventory_item_id, quantity, unit) VALUES (?, ?, ?, ?)');
  let totalCost = 0;

  for (const ing of (ingredients || [])) {
    let itemId = ing.inventory_item_id;
    const ingName = (ing.name || '').trim();
    const qty = parseFloat(ing.quantity) || 0;
    const unit = (ing.unit || 'pcs').trim();

    let buyRate = parseFloat(ing.buy_rate ?? ing.rate);
    const pCost = parseFloat(ing.buy_cost);
    const pQty = parseFloat(ing.buy_qty) || 1;
    if ((isNaN(buyRate) || buyRate <= 0) && !isNaN(pCost) && pCost > 0) {
      buyRate = pCost / pQty;
    }
    buyRate = isNaN(buyRate) ? 0 : buyRate;
    const buyUnit = (ing.buy_unit || unit).trim();

    // 1. Resolve or create inventory item if not already linked
    const cafeId = getActiveCafeId('townside');
    if (!itemId && ingName) {
      const existing = db.prepare('SELECT id, unit, cost_per_unit FROM inventory_items WHERE cafe_id = ? AND LOWER(name) = LOWER(?)').get(cafeId, ingName);
      if (existing) {
        itemId = existing.id;
      } else {
        // Calculate base cost per unit for newly created item
        let baseCost = buyRate;
        const bu = buyUnit.toLowerCase();
        const ru = unit.toLowerCase();
        if ((bu === 'kg' || bu === 'kilogram') && ru === 'gm') {
          baseCost = buyRate / 1000;
        } else if ((bu === 'liter' || bu === 'liters') && ru === 'ml') {
          baseCost = buyRate / 1000;
        }
        const info = db.prepare('INSERT INTO inventory_items (cafe_id, name, unit, cost_per_unit, current_stock, min_stock, active) VALUES (?, ?, ?, ?, 10, 2, 1)')
          .run(cafeId, ingName, unit, Math.round(baseCost * 10000) / 10000);
        itemId = info.lastInsertRowid;
      }
    }

    if (!itemId) continue;

    // 2. Update buy rate in inventory_items if entered
    if (buyRate > 0) {
      const invItem = db.prepare('SELECT unit FROM inventory_items WHERE id = ?').get(itemId);
      const invUnit = (invItem?.unit || unit).toLowerCase();
      const bu = buyUnit.toLowerCase();
      let updatedCostPerUnit = buyRate;
      if ((bu === 'kg' || bu === 'kilogram') && invUnit === 'gm') {
        updatedCostPerUnit = buyRate / 1000;
      } else if (bu === 'gm' && (invUnit === 'kg' || invUnit === 'kilogram')) {
        updatedCostPerUnit = buyRate * 1000;
      } else if ((bu === 'liter' || bu === 'liters') && invUnit === 'ml') {
        updatedCostPerUnit = buyRate / 1000;
      } else if (bu === 'ml' && (invUnit === 'liter' || invUnit === 'liters')) {
        updatedCostPerUnit = buyRate * 1000;
      }
      db.prepare('UPDATE inventory_items SET cost_per_unit = ? WHERE id = ?').run(Math.round(updatedCostPerUnit * 10000) / 10000, itemId);
    }

    // 3. Insert into recipe_ingredients
    insertIng.run(recipeId, itemId, qty, unit);

    // 4. Calculate line portion cost
    let lineCost = 0;
    const bu = buyUnit.toLowerCase();
    const ru = unit.toLowerCase();
    if ((bu === 'kg' || bu === 'kilogram') && ru === 'gm') {
      lineCost = qty * (buyRate / 1000);
    } else if (bu === 'gm' && (ru === 'kg' || ru === 'kilogram')) {
      lineCost = qty * (buyRate * 1000);
    } else if ((bu === 'liter' || bu === 'liters' || bu === 'l') && ru === 'ml') {
      lineCost = qty * (buyRate / 1000);
    } else if (bu === 'ml' && (ru === 'liter' || ru === 'liters')) {
      lineCost = qty * (buyRate * 1000);
    } else {
      lineCost = qty * buyRate;
    }
    totalCost += lineCost;
  }

  // 5. Update menu item food cost
  if (menuItemId && totalCost > 0) {
    db.prepare('UPDATE menu_items SET cost = ? WHERE id = ?').run(Math.round(totalCost * 100) / 100, menuItemId);
  }

  return Math.round(totalCost * 100) / 100;
}

app.get('/api/recipes', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const recipes = db.prepare(`
    SELECT r.*, m.name as menu_item_name, m.price as menu_price, m.category_id,
           c.name as category_name, c.icon as category_icon, c.color as category_color
    FROM recipes r
    JOIN menu_items m ON r.menu_item_id = m.id
    LEFT JOIN categories c ON m.category_id = c.id
    WHERE COALESCE(r.cafe_id, m.cafe_id) = ?
    ORDER BY c.sort_order, m.name
  `).all(cafeId);
  const result = recipes.map(r => {
    const ingredients = db.prepare(`
      SELECT ri.*, i.name, COALESCE(ri.unit, i.unit) as unit, i.cost_per_unit, i.unit as inv_unit, i.current_stock, i.min_stock
      FROM recipe_ingredients ri JOIN inventory_items i ON ri.inventory_item_id = i.id
      WHERE ri.recipe_id = ?
      ORDER BY ri.id ASC
    `).all(r.id);
    const cost = ingredients.reduce((sum, ing) => {
      let c = ing.cost_per_unit || 0;
      if (ing.unit === 'gm' && ing.inv_unit === 'kg') c = c / 1000;
      if (ing.unit === 'ml' && (ing.inv_unit === 'liter' || ing.inv_unit === 'liters')) c = c / 1000;
      return sum + (ing.quantity * c);
    }, 0);
    const roundCost = Math.round(cost * 100) / 100;
    const margin = r.menu_price > 0 ? Math.round(((r.menu_price - roundCost) / r.menu_price) * 100) : 0;
    return { ...r, ingredients, cost: roundCost, recipe_cost: roundCost, margin };
  });
  res.json(result);
});

app.post('/api/recipes', (req, res) => {
  try {
    const cafeId = getActiveCafeId('townside');
    const { menu_item_id, yield_qty, notes, instructions, ingredients, actor_id, actor_name } = req.body;
    const existing = db.prepare('SELECT id FROM recipes WHERE menu_item_id = ? AND cafe_id = ?').get(menu_item_id, cafeId);
    if (existing) {
      db.prepare('UPDATE recipes SET yield_qty = ?, notes = ?, instructions = ? WHERE id = ? AND cafe_id = ?').run(yield_qty || 1, notes || null, instructions || null, existing.id, cafeId);
      db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(existing.id);
    }
    const info = existing ? { lastInsertRowid: existing.id } : db.prepare('INSERT INTO recipes (cafe_id, menu_item_id, yield_qty, notes, instructions) VALUES (?, ?, ?, ?, ?)').run(cafeId, menu_item_id, yield_qty || 1, notes || null, instructions || null);
    const recipeId = info.lastInsertRowid;
    const totalCost = processRecipeIngredients(recipeId, ingredients, menu_item_id);
    const mItem = db.prepare('SELECT name FROM menu_items WHERE id = ?').get(menu_item_id);

    auditLog(
      actor_id, actor_name, 'create_recipe', 'recipe', recipeId,
      null, { menu_item_id, yield_qty, instructions, ingredients, calculated_cost: totalCost },
      `Created recipe for ${mItem ? mItem.name : 'Dish'} with Raw Cost ₹${totalCost.toFixed(2)}`,
      mItem ? mItem.name : 'Dish Recipe'
    );

    broadcast('recipe_created', { cafe_id: cafeId, id: recipeId, cost: totalCost });
    broadcast('menu_updated', { cafe_id: cafeId, id: menu_item_id, cost: totalCost });
    broadcast('inventory_updated', { cafe_id: cafeId });
    res.json({ id: recipeId, calculated_cost: totalCost });
  } catch (e) { console.error('RECIPE ERR', e); res.status(500).json({ error: e.message }); }
});

app.put('/api/recipes/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { yield_qty, notes, instructions, ingredients, actor_id, actor_name } = req.body;
  const oldRec = db.prepare('SELECT r.*, m.name as item_name, m.cost as old_cost FROM recipes r JOIN menu_items m ON r.menu_item_id = m.id WHERE r.id = ? AND m.cafe_id = ?').get(req.params.id, cafeId);
  if (!oldRec) return res.status(404).json({ error: 'Recipe not found' });
  const oldIngs = db.prepare('SELECT ri.*, i.name FROM recipe_ingredients ri JOIN inventory_items i ON ri.inventory_item_id = i.id WHERE ri.recipe_id = ? ORDER BY ri.id').all(req.params.id);

  db.prepare('UPDATE recipes SET yield_qty = ?, notes = ?, instructions = ? WHERE id = ?').run(yield_qty || 1, notes || null, instructions || null, req.params.id);
  db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(req.params.id);
  const rec = db.prepare('SELECT menu_item_id FROM recipes WHERE id = ?').get(req.params.id);
  const totalCost = processRecipeIngredients(req.params.id, ingredients, rec ? rec.menu_item_id : null);

  const costChange = oldRec && oldRec.old_cost !== totalCost ? `Cost: ₹${(oldRec.old_cost || 0).toFixed(2)} ➔ ₹${totalCost.toFixed(2)}` : `Cost: ₹${totalCost.toFixed(2)}`;
  const summary = `Recipe amended for ${oldRec?.item_name || 'Dish'}: ${costChange} (${ingredients ? ingredients.length : 0} ingredients)`;

  auditLog(
    actor_id, actor_name, 'update_recipe', 'recipe', req.params.id,
    { yield_qty: oldRec?.yield_qty, instructions: oldRec?.instructions, cost: oldRec?.old_cost, ingredients: oldIngs },
    { yield_qty, instructions, calculated_cost: totalCost, ingredients },
    summary,
    oldRec?.item_name || 'Dish Recipe'
  );

  broadcast('recipe_updated', { cafe_id: cafeId, id: req.params.id, cost: totalCost });
  if (rec) broadcast('menu_updated', { cafe_id: cafeId, id: rec.menu_item_id, cost: totalCost });
  broadcast('inventory_updated', { cafe_id: cafeId });
  res.json({ success: true, calculated_cost: totalCost });
});

app.delete('/api/recipes/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const oldRec = db.prepare('SELECT r.*, m.name as item_name FROM recipes r JOIN menu_items m ON r.menu_item_id = m.id WHERE r.id = ? AND m.cafe_id = ?').get(req.params.id, cafeId);
  if (!oldRec) return res.status(404).json({ error: 'Recipe not found' });
  db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(req.params.id);
  db.prepare('DELETE FROM recipes WHERE id = ?').run(req.params.id);
  auditLog(req.body?.actor_id, req.body?.actor_name, 'delete_recipe', 'recipe', req.params.id, oldRec, null, `Deleted recipe for ${oldRec?.item_name || 'Dish'}`, oldRec?.item_name);
  broadcast('recipe_deleted', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});



// ── Tables ──
app.get('/api/tables', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare(`
    SELECT t.*, o.order_number, o.total as order_total, o.created_at as order_started_at
    FROM tables t
    LEFT JOIN orders o ON t.current_order_id = o.id
    WHERE t.cafe_id = ?${branchSvc.where(branchSvc.scopeFor(req), 't.branch_id').sql}
    ORDER BY CAST(SUBSTR(t.table_number, 2) AS INTEGER), t.table_number
  `).all(cafeId, ...branchSvc.where(branchSvc.scopeFor(req), 't.branch_id').params);
  res.json(rows);
});

app.post('/api/tables', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { table_number, capacity } = req.body;
  let tableBranchId;
  try { tableBranchId = await branchSvc.resolveWriteBranch(req, { requested: req.body?.branch_id }); }
  catch (brErr) { return res.status(brErr.statusCode || 400).json({ error: brErr.message }); }
  const info = db.prepare('INSERT INTO tables (cafe_id, branch_id, table_number, capacity) VALUES (?, ?, ?, ?)').run(cafeId, tableBranchId, table_number, capacity || 4);
  broadcast('table_created', { cafe_id: cafeId, branch_id: tableBranchId, id: info.lastInsertRowid, table_number });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId, branch_id: tableBranchId, table_number, capacity, status: 'free' });
});

app.put('/api/tables/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const current = db.prepare('SELECT * FROM tables WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!current) return res.status(404).json({ error: 'Table not found' });
  const table_number = req.body.table_number !== undefined ? req.body.table_number : current.table_number;
  const capacity = req.body.capacity !== undefined ? Number(req.body.capacity) : current.capacity;
  const status = req.body.status !== undefined ? req.body.status : current.status;
  const current_order_id = req.body.current_order_id !== undefined ? req.body.current_order_id : current.current_order_id;
  db.prepare('UPDATE tables SET table_number=?, capacity=?, status=?, current_order_id=? WHERE id=? AND cafe_id=?')
    .run(table_number, capacity, status, current_order_id || null, req.params.id, cafeId);
  broadcast('table_updated', { cafe_id: cafeId, id: req.params.id, table_number, capacity, status });
  res.json({ success: true, table: { id: req.params.id, cafe_id: cafeId, table_number, capacity, status } });
});

app.put('/api/tables-batch-update', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  const { tables: updatedTables } = req.body;
  if (!Array.isArray(updatedTables)) return res.status(400).json({ error: 'Invalid tables array' });
  const stmt = db.prepare('UPDATE tables SET capacity = COALESCE(?, capacity), table_number = COALESCE(?, table_number) WHERE id = ? AND cafe_id = ?');
  const updateMany = db.transaction((list) => {
    for (const t of list) {
      stmt.run(t.capacity !== undefined ? Number(t.capacity) : null, t.table_number || null, t.id, cafeId);
    }
  });
  updateMany(updatedTables);
  broadcast('tables_updated', { cafe_id: cafeId, count: updatedTables.length });
  res.json({ success: true });
});

app.delete('/api/tables/:id', (req, res) => {
  const cafeId = getActiveCafeId('townside');
  db.prepare('DELETE FROM tables WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  res.json({ success: true });
});

// ── Table Reservations ──
app.get('/api/reservations', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { phone, customer_id, status, date, id: resvId, track } = req.query || {};
  let sql = `SELECT r.*, t.table_number FROM reservations r LEFT JOIN tables t ON r.table_id = t.id WHERE r.cafe_id = ?`;
  const params = [cafeId];
  if (!req.authUser) {
    if (req.customer) {
      const custPhone = String(req.customer.phone || '').replace(/\D/g, '').slice(-10);
      sql += ' AND (r.customer_id = ? OR r.phone = ?)';
      params.push(req.customer.id, custPhone);
    } else if (resvId && track && security.verifyTrackingToken(db, 'reservation', resvId, cafeId, track)) {
      sql += ' AND r.id = ?';
      params.push(Number(resvId));
    } else {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }
  } else {
    if (phone) {
      const clean = String(phone).replace(/\D/g, '').slice(-10);
      sql += ' AND r.phone = ?'; params.push(clean);
    }
    if (customer_id) { sql += ' AND r.customer_id = ?'; params.push(customer_id); }
  }
  if (status) { sql += ' AND r.status = ?'; params.push(String(status)); }
  if (date) { sql += ' AND r.reservation_date = ?'; params.push(String(date)); }
  sql += ' ORDER BY r.reservation_date ASC, r.reservation_time ASC, r.id DESC';
  try { res.json(db.prepare(sql).all(...params)); }
  catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

app.post('/api/reservations', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const reservationDate = String(b.reservation_date || '').trim();
  const reservationTime = String(b.reservation_time || '').trim();
  if (!name) return res.status(400).json({ success: false, error: 'Name is required' });
  if (!reservationDate) return res.status(400).json({ success: false, error: 'Reservation date is required' });
  if (!reservationTime) return res.status(400).json({ success: false, error: 'Reservation time is required' });
  const cleanPhone = String(b.phone || '').replace(/\D/g, '').slice(-10);
  if (b.phone && cleanPhone.length !== 10) return res.status(400).json({ success: false, error: 'Enter a valid 10-digit mobile number' });
  const guests = Math.max(1, Math.min(20, Number(b.guests) || 2));
  const customerId = req.customer ? req.customer.id : (b.customer_id ? Number(b.customer_id) : null);
  try {
    const info = db.prepare(`INSERT INTO reservations (cafe_id, customer_id, name, phone, guests, reservation_date, reservation_time, seating_preference, notes, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`)
      .run(cafeId, customerId, name, cleanPhone || null, guests, reservationDate, reservationTime, String(b.seating_preference || 'any'), b.notes ? String(b.notes).trim() : null);
    const row = db.prepare(`SELECT r.*, t.table_number FROM reservations r LEFT JOIN tables t ON r.table_id = t.id WHERE r.id = ? AND r.cafe_id = ?`).get(info.lastInsertRowid, cafeId);
    const tracking_token = security.makeTrackingToken(db, 'reservation', row.id, cafeId);
    broadcast('reservation_created', { cafe_id: cafeId, id: row.id, name: row.name, date: row.reservation_date, time: row.reservation_time, guests: row.guests });
    auditLog(customerId, name, 'CREATE', 'reservation', row.id, null, b, `Table reservation for ${guests} guests on ${reservationDate} ${reservationTime}`);
    res.json({ success: true, reservation: row, tracking_token, message: 'Reservation request received. We will confirm shortly.' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.put('/api/reservations/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const current = db.prepare('SELECT * FROM reservations WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!current) return res.status(404).json({ success: false, error: 'Reservation not found' });
  const b = req.body || {};
  const status = b.status !== undefined ? String(b.status) : current.status;
  const allowed = ['pending', 'confirmed', 'seated', 'completed', 'cancelled', 'no_show'];
  if (!allowed.includes(status)) return res.status(400).json({ success: false, error: 'Invalid reservation status' });
  const tableId = b.table_id !== undefined ? (b.table_id ? Number(b.table_id) : null) : current.table_id;
  const name = b.name !== undefined ? String(b.name).trim() : current.name;
  const phone = b.phone !== undefined ? String(b.phone).replace(/\D/g, '').slice(-10) : current.phone;
  const guests = b.guests !== undefined ? Math.max(1, Math.min(20, Number(b.guests) || current.guests)) : current.guests;
  const date = b.reservation_date !== undefined ? String(b.reservation_date).trim() : current.reservation_date;
  const time = b.reservation_time !== undefined ? String(b.reservation_time).trim() : current.reservation_time;
  const pref = b.seating_preference !== undefined ? String(b.seating_preference) : current.seating_preference;
  const notes = b.notes !== undefined ? (b.notes ? String(b.notes).trim() : null) : current.notes;
  try {
    db.prepare(`UPDATE reservations SET status=?, table_id=?, name=?, phone=?, guests=?, reservation_date=?, reservation_time=?, seating_preference=?, notes=?, updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND cafe_id=?`)
      .run(status, tableId, name, phone || null, guests, date, time, pref, notes, req.params.id, cafeId);
    const row = db.prepare(`SELECT r.*, t.table_number FROM reservations r LEFT JOIN tables t ON r.table_id = t.id WHERE r.id = ? AND r.cafe_id = ?`).get(req.params.id, cafeId);
    broadcast('reservation_updated', { cafe_id: cafeId, id: row.id, status: row.status, table_id: row.table_id });
    res.json({ success: true, reservation: row });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.delete('/api/reservations/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  try {
    db.prepare('DELETE FROM reservations WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
    broadcast('reservation_deleted', { cafe_id: cafeId, id: Number(req.params.id) });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ── POS: Validate Cart ──
app.post('/api/pos/validate-cart', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { items, discount, tax_rate_override } = req.body;
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Cart is empty' });
  }
  const settings = getCafeSettings(cafeId);
  const taxRate = tax_rate_override !== undefined ? tax_rate_override : (settings.tax_rate || 0);
  let subtotal = 0;
  const validatedItems = [];
  const errors = [];
  for (const it of items) {
    const menuItem = db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ? AND available = 1').get(it.menu_item_id, cafeId);
    if (!menuItem) { errors.push(`Item ${it.menu_item_id} not found or unavailable`); continue; }
    const basePrice = Number(menuItem.price);
    // Apply customization price deltas
    let customizationDelta = 0;
    const custList = Array.isArray(it.customizations) ? it.customizations : [];
    for (const c of custList) {
      customizationDelta += Number(c.price_adjustment) || 0;
    }
    const unitPrice = basePrice + customizationDelta;
    const qty = Number(it.qty) || 1;
    const lineTotal = Math.round(unitPrice * qty * 100) / 100;
    subtotal += lineTotal;
    validatedItems.push({ menu_item_id: menuItem.id, name: menuItem.name, qty, unit_price: unitPrice, base_price: basePrice, customization_delta: customizationDelta, line_total: lineTotal, prep_time: menuItem.prep_time || 10, notes: it.notes || null, customizations: custList });
  }
  if (errors.length > 0) return res.status(400).json({ error: 'Validation failed', errors });
  const discountAmount = Number(discount) || 0;
  const taxableAmount = Math.max(0, subtotal - discountAmount);
  const tax = Math.round((taxableAmount * (taxRate / 100)) * 100) / 100;
  const total = Math.round((taxableAmount + tax) * 100) / 100;
  res.json({ subtotal, discount: discountAmount, tax, total, tax_rate: taxRate, items: validatedItems });
});

// ── Orders ──
function generateOrderNumber(cafeId) {
  const activeCafe = cafeId || getActiveCafeId('townside');
  const date = new Date();
  const ymd = date.toISOString().split('T')[0].replace(/-/g, '');
  const last = db.prepare("SELECT order_number FROM orders WHERE cafe_id = ? AND order_number LIKE ? ORDER BY id DESC LIMIT 1").get(activeCafe, `ORD${ymd}%`);
  let seq = 1;
  if (last) seq = parseInt(last.order_number.replace(`ORD${ymd}`, '')) + 1;
  return `ORD${ymd}${String(seq).padStart(4, '0')}`;
}

app.get('/api/orders', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end, status, type, payment_status } = req.query;
  let sql = 'SELECT o.*, t.table_number, s.name as staff_name, c.name as customer_name_db FROM orders o LEFT JOIN tables t ON o.table_id = t.id LEFT JOIN staff s ON o.staff_id = s.id LEFT JOIN customers c ON o.customer_id = c.id WHERE o.cafe_id = ?';
  const params = [cafeId];
  if (start) { sql += ' AND date(o.created_at) >= ?'; params.push(start); }
  if (end) { sql += ' AND date(o.created_at) <= ?'; params.push(end); }
  if (status) { sql += ' AND o.status = ?'; params.push(status); }
  if (type) { sql += ' AND o.type = ?'; params.push(type); }
  if (payment_status) { sql += ' AND o.payment_status = ?'; params.push(payment_status); }
  const bw = branchSvc.where(branchSvc.scopeFor(req), 'o.branch_id');
  sql += bw.sql; params.push(...bw.params);
  sql += ' ORDER BY o.created_at DESC';
  const orders = db.prepare(sql).all(...params);
  for (const ord of orders) {
    try {
      let items = enrichOrderItems(ord.id);
      if (!items.length) {
        const kt = db.prepare('SELECT id, status, items FROM kitchen_tickets WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(ord.id);
        if (kt) {
          ord.ticket_id = kt.id;
          ord.ticket_status = kt.status;
          try {
            const parsed = typeof kt.items === 'string' ? JSON.parse(kt.items) : (kt.items || []);
            if (Array.isArray(parsed)) items = parsed;
          } catch (_) { }
        }
      } else {
        const kt = db.prepare('SELECT id, status FROM kitchen_tickets WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(ord.id);
        if (kt) { ord.ticket_id = kt.id; ord.ticket_status = kt.status; }
      }
      ord.items = items;
    } catch (_) {
      ord.items = [];
    }
  }
  res.json(orders);
});

app.get('/api/orders/scheduled-reminders', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const now = Date.now();
    const rows = db.prepare(`
      SELECT o.id, o.order_number, o.type, o.table_id, o.customer_name, o.customer_phone,
             o.scheduled_for, o.kitchen_status, o.total, o.created_at, o.prep_reminder_sent
      FROM orders o
      WHERE o.cafe_id = ?
        AND o.status = 'active'
        AND o.kitchen_status IN ('scheduled', 'pending')
        AND o.scheduled_for IS NOT NULL
      ORDER BY o.scheduled_for ASC
    `).all(cafeId);

    const reminders = rows.map(r => {
      const targetMs = new Date(r.scheduled_for).getTime();
      const minsLeft = Math.round((targetMs - now) / 60000);
      return {
        ...r,
        mins_left: minsLeft,
        is_due_now: minsLeft <= 10
      };
    });

    res.json(reminders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/orders/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const order = db.prepare('SELECT o.*, t.table_number, s.name as staff_name FROM orders o LEFT JOIN tables t ON o.table_id = t.id LEFT JOIN staff s ON o.staff_id = s.id WHERE o.id = ? AND o.cafe_id = ?').get(req.params.id, cafeId);
  if (!order) return res.status(404).json({ error: 'Not found' });
  order.items = enrichOrderItems(order.id);
  if (!order.items.length) {
    const kt = db.prepare('SELECT items FROM kitchen_tickets WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order.id);
    if (kt && kt.items) {
      try {
        const parsed = typeof kt.items === 'string' ? JSON.parse(kt.items) : kt.items;
        if (Array.isArray(parsed)) order.items = parsed;
      } catch (_) { }
    }
  }
  order.payments = db.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at').all(req.params.id);
  order.refunds = db.prepare('SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at').all(req.params.id);
  res.json(order);
});

// ── Phase 2b: promo codes and add-on prices for QR (public) orders ──
// Townside's QR menu and customer app advertise these three codes, so they keep working for Townside only.
// Every other business gets only the codes it created itself (Offers → a "discount" offer with a %).
const LEGACY_TOWNSIDE_PROMOS = { TEGA10: 10, TOWNSIDE10: 10, WELCOME15: 15, FREEDEL: 0 };
const MAX_PUBLIC_ADDONS_PER_ITEM = 12;
function promoCodeDiscount(cafeId, code, subtotal) {
  const offer = db.prepare('SELECT * FROM combo_offers WHERE UPPER(code) = ? AND cafe_id = ? AND is_active = 1').get(code, cafeId);
  if (offer) {
    if (Number(offer.min_bill_amount) > 0 && subtotal < Number(offer.min_bill_amount)) return 0;
    const pct = Number(offer.discount_pct) || 0;
    // Only an offer of type "discount" is a % coupon; a combo's price is never read as a percentage (BUG-03)
    if (String(offer.offer_type || '').toLowerCase() === 'discount' && pct > 0) {
      return Math.round(subtotal * (Math.min(pct, 100) / 100) * 100) / 100;
    }
    return 0;
  }
  if (String(cafeId) === 'townside' && LEGACY_TOWNSIDE_PROMOS[code] !== undefined) {
    return Math.round(subtotal * (LEGACY_TOWNSIDE_PROMOS[code] / 100) * 100) / 100;
  }
  return 0;
}
// Same rules as the customer app (app/app.js addonCharge): an owner-set price in the preferences master wins,
// then an extra dip from the menu, then the business's add-on rate for the kind of add-on.
const DEFAULT_ADDON_RATES = { dip: 20, topping: 30, cheese: 40, sauce: 20 };
function addonKindOf(label) {
  const s = String(label || '').toLowerCase();
  if (/less |no |sugar|ice|kadak|brew|strong|ginger|elaichi|warm|piping|fresh|serve|light ice/i.test(s) && !/extra|topping/i.test(s)) return 'free';
  if (/scoop|chips|oreo|kitkat|sprinkle|nut|topping|olive|jalapeno|corn|masala|chilli flakes|peri.peri|lime|veggie/i.test(s)) return 'topping';
  if (/dip|mayo|ketchup|chutney/i.test(s)) return 'dip';
  if (/cheese|mozzarella/i.test(s)) return 'cheese';
  if (/sauce|drizzle|gravy|pesto/i.test(s)) return 'sauce';
  return 'free';
}
function publicAddonPrice(cafeId, settings, { name, type }) {
  const label = String(name || '').trim();
  if (!label) return 0;
  let fc = {};
  try { fc = JSON.parse((settings && settings.footer_config) || '{}') || {}; } catch (_) { fc = {}; }
  const lower = label.toLowerCase();
  const pm = fc.pref_master && typeof fc.pref_master === 'object' ? fc.pref_master : {};
  for (const cfg of Object.values(pm)) {
    const opt = (cfg && Array.isArray(cfg.options) ? cfg.options : []).find(o => String(o.label || '').trim().toLowerCase() === lower);
    if (opt && opt.charge !== undefined) return Math.max(0, Number(opt.charge) || 0);
  }
  try {
    const dip = db.prepare('SELECT price FROM extra_dips_master WHERE cafe_id = ? AND LOWER(TRIM(name)) = ? AND (active IS NULL OR active = 1)').get(cafeId, lower);
    if (dip) return Math.max(0, Number(dip.price) || 0);
  } catch (_) { }
  try {
    const opt = db.prepare(`SELECT o.price_delta FROM menu_attribute_options o JOIN menu_attributes a ON a.id = o.attribute_id
      WHERE LOWER(TRIM(o.label)) = ? ORDER BY o.price_delta DESC LIMIT 1`).get(lower);
    if (opt && Number(opt.price_delta) > 0) return Number(opt.price_delta);
  } catch (_) { }
  const rates = { ...DEFAULT_ADDON_RATES, ...(fc.addon_rates && typeof fc.addon_rates === 'object' ? fc.addon_rates : {}) };
  const kind = ['dip', 'topping', 'cheese', 'sauce'].includes(String(type).toLowerCase()) ? String(type).toLowerCase() : addonKindOf(label);
  if (kind === 'free') return 0;
  return Math.max(0, Number(rates[kind]) || 0);
}

function prepareOrderItemsAndTotals(body, cafeId, isStaffAuthorized = false) {
  const activeCafe = cafeId || getActiveCafeId('townside');
  const { items, tax, discount, total, amount_paid } = body;
  const settings = getCafeSettings(activeCafe);
  const defaultTaxRate = settings ? (Number(settings.tax_rate) || 0) : 0;
  const taxRate = isStaffAuthorized
    ? ((body.tax_rate !== undefined && body.tax_rate !== null)
      ? Math.max(0, Number(body.tax_rate))
      : (tax !== undefined && Number(tax) === 0 ? 0 : defaultTaxRate))
    : defaultTaxRate;

  const orderItems = [];
  let calculatedSubtotal = 0;

  for (const it of items) {
    const rawId = Number(it.menu_item_id || 0);
    const menuItem = (rawId > 0 && !it.is_combo && !it.offer_id)
      ? db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(rawId, activeCafe)
      : null;
    const isHighIdCombo = !menuItem && rawId >= 900000;
    const isSpecialOrCustom = isStaffAuthorized && (it.is_custom || it.is_bonus || it.is_combo || isHighIdCombo);

    // Phase 2c (BUG-16): the POS sends is_combo = the combo's own id; a combo dish line keeps its real dish id
    const comboRef = (it.is_combo !== true && /^\d+$/.test(String(it.is_combo ?? '')) && Number(it.is_combo) > 0) ? Number(it.is_combo) : null;
    const comboDish = (!menuItem && (it.is_combo || it.offer_id) && rawId > 0)
      ? db.prepare('SELECT id FROM menu_items WHERE id = ? AND cafe_id = ?').get(rawId, activeCafe)
      : null;
    let comboOffer = null;
    if (!menuItem && (isHighIdCombo || it.offer_id || it.is_combo)) {
      const offerLookupId = it.offer_id || comboRef || (rawId >= 900000 ? (rawId - 900000) : null);
      comboOffer = db.prepare('SELECT * FROM combo_offers WHERE id = ? AND cafe_id = ? AND is_active = 1').get(offerLookupId, activeCafe);
    }

    if (!menuItem && !comboOffer && !isSpecialOrCustom) {
      const err = new Error(`Item ${it.name || it.menu_item_id || 'unknown'} is unavailable`);
      err.statusCode = 400;
      throw err;
    }
    // Phase 2b (BUG-05): a sold-out dish cannot be ordered from the QR menu; staff may still ring it up
    if (!isStaffAuthorized && menuItem && Number(menuItem.available) === 0) {
      const err = new Error(`${menuItem.name} is sold out right now`);
      err.statusCode = 400;
      throw err;
    }

    const custList = Array.isArray(it.customizations) ? it.customizations : [];
    if (!isStaffAuthorized && custList.length > MAX_PUBLIC_ADDONS_PER_ITEM) {
      const err = new Error('Too many add-ons on one dish');
      err.statusCode = 400;
      throw err;
    }
    const safeCustList = custList.map(cust => {
      const name = String(cust.name || cust.label || 'Addon').slice(0, 120);
      const type = String(cust.customization_type || 'addon').slice(0, 40);
      return {
        customization_type: type,
        name,
        // Phase 2b (BUG-04): a QR customer never sets an add-on's price below the business's own rate
        price_adjustment: isStaffAuthorized
          ? (Number(cust.price_adjustment) || 0)
          : Math.max(Math.max(0, Number(cust.price_adjustment) || 0), publicAddonPrice(activeCafe, settings, { name, type }))
      };
    });
    const addonTotal = safeCustList.reduce((s, c) => s + (Number(c.price_adjustment) || 0), 0);

    let unitPrice = 0;
    if (isStaffAuthorized) {
      if (it.unit_price !== undefined && it.unit_price !== null) {
        unitPrice = Math.max(0, Number(it.unit_price));
      } else if (menuItem) {
        unitPrice = Math.max(0, Number(menuItem.price) + addonTotal);
      } else if (comboOffer) {
        unitPrice = Math.max(0, Number(comboOffer.offer_price) + addonTotal);
      }
    } else {
      const basePrice = menuItem ? Number(menuItem.price) : Number(comboOffer.offer_price || 0);
      unitPrice = Math.max(0, Math.round((basePrice + addonTotal) * 100) / 100);
    }

    const qty = Math.max(1, Math.min(200, Math.floor(Number(it.qty) || 1)));
    const lineTotal = Math.round(unitPrice * qty * 100) / 100;
    calculatedSubtotal += lineTotal;

    let resolvedId = menuItem ? menuItem.id : (comboDish ? comboDish.id : (comboOffer ? (900000 + comboOffer.id) : 999999));
    if (!menuItem && !comboDish && comboOffer && !db.prepare('SELECT 1 FROM menu_items WHERE id = ?').get(resolvedId)) resolvedId = 999999;
    const resolvedName = isStaffAuthorized
      ? (it.name || (menuItem ? menuItem.name : (comboOffer ? comboOffer.name : 'Special Item')))
      : (menuItem ? menuItem.name : comboOffer.name);

    orderItems.push({
      menu_item_id: resolvedId,
      name: resolvedName,
      qty,
      unit_price: unitPrice,
      line_total: lineTotal,
      prep_time: menuItem ? (menuItem.prep_time || 10) : 10,
      notes: it.notes ? String(it.notes).slice(0, 500) : null,
      sub_items: Array.isArray(it.sub_items) ? it.sub_items : null,
      customizations: safeCustList,
      // what this line takes out of stock: its own dish's recipe, or every dish inside a whole combo
      stock_dish_id: menuItem ? menuItem.id : (comboDish ? comboDish.id : null),
      stock_combo_id: (!menuItem && !comboDish && comboOffer) ? comboOffer.id : null
    });
  }

  let finalDiscount = 0;
  if (isStaffAuthorized) {
    finalDiscount = Math.max(0, Math.min(calculatedSubtotal, Number(discount) || 0));
  } else {
    const rawCode = String(body.promo_code || body.coupon_code || '').trim().toUpperCase();
    if (rawCode) {
      finalDiscount = Math.min(calculatedSubtotal, promoCodeDiscount(activeCafe, rawCode, calculatedSubtotal));
    }
  }

  const taxable = Math.max(0, calculatedSubtotal - finalDiscount);
  const finalTax = (isStaffAuthorized && tax !== undefined && tax !== null)
    ? Math.max(0, Number(tax))
    : Math.round((taxable * (taxRate / 100)) * 100) / 100;
  const parcelCharge = Math.max(0, Number(body.parcel_charge || body.packaging_fee || 0));
  const deliveryCharge = Math.max(0, Number(body.delivery_charge || body.delivery_fee || 0));
  const dipCharge = Math.max(0, Number(body.extra_dip_charge || body.dip_charge || 0));
  const computedTotal = Math.round((taxable + finalTax + parcelCharge + deliveryCharge + dipCharge) * 100) / 100;
  // Phase 2d/2e (BUG-23): the bill total is always the system's own sum. A till may round it by at most
  // ₹1 (cash rounding); that difference is kept as its own "round-off" line, never hidden in the total.
  let finalTotal = computedTotal;
  let roundOff = 0;
  const askedTotal = Math.round(Number(total) * 100) / 100;
  if (isStaffAuthorized && total !== undefined && total !== null && total !== '' && Number.isFinite(askedTotal) && askedTotal > 0) {
    const diff = Math.round((askedTotal - computedTotal) * 100) / 100;
    if (Math.abs(diff) <= MAX_ROUND_OFF) { finalTotal = askedTotal; roundOff = diff; }
  }
  const amountPaid = isStaffAuthorized ? Math.max(0, Number(amount_paid) || 0) : 0;
  const paymentStatus = amountPaid >= finalTotal ? 'paid' : (amountPaid > 0 ? 'partial' : 'unpaid');
  const amountDue = Math.max(0, Math.round((finalTotal - amountPaid) * 100) / 100);

  return {
    orderItems,
    calculatedSubtotal,
    finalDiscount,
    finalTax,
    finalTotal,
    roundOff,
    amountPaid,
    paymentStatus,
    amountDue
  };
}

const MAX_ROUND_OFF = 1;
// Phase 2e (BUG-23): the till round-off is kept on the bill itself (see prepareOrderItemsAndTotals)
async function saveRoundOff(orderId, cafeId, roundOff, t = q) {
  try { await t.run('UPDATE orders SET round_off = ? WHERE id = ? AND cafe_id = ?', [Number(roundOff) || 0, orderId, cafeId]); } catch (_) {}
}

// Phase 7b-2c: runs inside the caller's repo transaction (t). Stock moves go through the async branch service.
async function insertOrderItemsAndDeductStock(orderId, orderNumber, items, initialItemStatus, cafeId, branchId = null, t = q) {
  const activeCafe = cafeId || getActiveCafeId('townside');
  // Phase 6: stock comes out of the order's own branch
  const stockBranch = branchId || await branchSvc.primaryId(activeCafe, t);

  for (const it of items) {
    const itemInfo = await t.run('INSERT INTO order_items (cafe_id, order_id, menu_item_id, name, qty, unit_price, line_total, kitchen_status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [activeCafe, orderId, it.menu_item_id, it.name, it.qty, it.unit_price, it.line_total, initialItemStatus, it.notes || null]);
    for (const cust of (it.customizations || [])) {
      await t.run('INSERT INTO order_item_customizations (cafe_id, order_item_id, customization_type, name, price_adjustment) VALUES (?, ?, ?, ?, ?)',
        [activeCafe, itemInfo.lastInsertRowid, cust.customization_type || 'addon', cust.name, cust.price_adjustment || 0]);
    }
    // Phase 2c (BUG-16): a combo (id 900000 + combo_offers.id) deducts the recipes of the dishes inside it
    const stockLines = [];
    const planned = ('stock_dish_id' in it) || ('stock_combo_id' in it);
    // Dish ids can pass 900000 too (Townside's do), so a high id is a combo only when no dish has it
    const isDishId = !planned && it.menu_item_id && await t.get('SELECT 1 FROM menu_items WHERE id = ? AND cafe_id = ?', [it.menu_item_id, activeCafe]);
    const comboId = planned ? it.stock_combo_id : ((!isDishId && Number(it.menu_item_id) >= 900000) ? Number(it.menu_item_id) - 900000 : null);
    if (planned && it.stock_dish_id) {
      stockLines.push({ dishId: it.stock_dish_id, qty: it.qty });
    } else if (comboId) {
      const combo = await t.get('SELECT items_json FROM combo_offers WHERE id = ? AND cafe_id = ?', [comboId, activeCafe]);
      let parts = [];
      try { parts = JSON.parse((combo && combo.items_json) || '[]'); } catch (_) { parts = []; }
      for (const part of (Array.isArray(parts) ? parts : [])) {
        const partQty = Number(part && (part.qty ?? part.quantity ?? 1));
        if (part && part.menu_item_id && Number.isFinite(partQty) && partQty > 0) stockLines.push({ dishId: part.menu_item_id, qty: partQty * it.qty });
      }
    } else if (!planned && it.menu_item_id && !it.is_combo) {
      stockLines.push({ dishId: it.menu_item_id, qty: it.qty });
    }
    for (const line of stockLines) {
      const recipe = await t.get('SELECT * FROM recipes WHERE menu_item_id = ? AND cafe_id = ?', [line.dishId, activeCafe]);
      if (!recipe) continue;
      const ingredients = await t.all('SELECT * FROM recipe_ingredients WHERE recipe_id = ?', [recipe.id]);
      for (const ing of ingredients) {
        const invItem = await t.get('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ?', [ing.inventory_item_id, activeCafe]);
        if (invItem) {
          await branchSvc.addStock(activeCafe, stockBranch, ing.inventory_item_id, -(ing.quantity * line.qty), t);
          await t.run('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [activeCafe, stockBranch, ing.inventory_item_id, 'out', ing.quantity * line.qty, `Order #${orderNumber}`, orderId]);
        }
      }
    }
  }
  try {
    await t.run('UPDATE orders SET stock_deducted = 1 WHERE id = ? AND cafe_id = ?', [orderId, activeCafe]);
  } catch (_) {}
}

setupSaasRoutes(app, {
  db,
  getActiveCafeId,
  getCafeSettings,
  updateCafeSettings,
  provisionNewCafeData,
  waGateway,
  broadcast,
  auditLog,
  prepareOrderItemsAndTotals,
  insertOrderItemsAndDeductStock,
  generateOrderNumber,
  branchSvc
});
require('./branches').ensureBranchSchema(db);
require('./branch_routes').setupBranchRoutes(app, { db, branchSvc, auditLog, broadcast, getActiveCafeId });
// Phase 3b: live multi-branch owner dashboard
require('./owner_live_routes').setupOwnerLiveRoutes(app, { db, branchSvc });

const dispatchedCustomerSlipOrders = new Set();

async function dispatchPostPaymentCustomerNotifications(orderId) {
  try {
    const order = db.prepare('SELECT * FROM orders WHERE id = ? OR order_number = ?').get(orderId, orderId);
    if (!order || order.payment_status !== 'paid') return false;
    const cafeId = order.cafe_id || getActiveCafeId('townside');
    if (!waGateway || !waGateway.isCafeOpsConnected(cafeId)) return false;

    const cleanP = (order.customer_phone || '').replace(/\D/g, '').slice(-10);
    if (!cleanP || cleanP.length < 10) return false;
    if (dispatchedCustomerSlipOrders.has(order.id)) return false;

    const settings = getCafeSettings(cafeId);
    const cafeN = settings.cafe_name || 'Our Cafe';
    const items = enrichOrderItems(order.id);
    const custName = order.customer_name || 'Valued Guest';
    const finalTotal = Number(order.total || 0);
    const slipIdent = order.order_number || order.id;
    const slipTok = security.makeTrackingToken(db, 'slip', slipIdent, cafeId);
    const slipBase = 'https://townsidecafe.in';
    const slipUrl = cafeId === 'townside'
      ? `${slipBase}/slip/bill/${slipIdent}?t=${encodeURIComponent(slipTok)}`
      : `${slipBase}/slip/bill/${slipIdent}?cafe=${encodeURIComponent(cafeId)}&t=${encodeURIComponent(slipTok)}`;

    dispatchedCustomerSlipOrders.add(order.id);
    setTimeout(() => dispatchedCustomerSlipOrders.delete(order.id), 10 * 60 * 1000);

    // 1. Send Paid Customer Bill Slip ONLY after payment confirmation (via this Cafe's Ops WhatsApp!)
    if (settings.whatsapp_auto_send_customer) {
      const billCap = `🧾 *${cafeN} — Paid Bill Receipt #${order.order_number || order.id}*\n` +
        `👤 Guest: ${custName}\n` +
        `💰 Paid: ₹${finalTotal.toFixed(2)} (${(order.payment_method || 'CASH').toUpperCase()})\n` +
        `📄 Online Slip: ${slipUrl}\n` +
        `✨ Thank you for dining with ${cafeN}! Visit again soon! 💖`;
      try {
        const billSvg = generateThermalBillSVG(order, items, settings);
        const billPng = await renderSvgToPngOrNull(billSvg);
        if (!billPng) throw new Error('PNG renderer unavailable');
        await waGateway.sendCafeImageMessage(cafeId, cleanP, billPng, billCap);
        logWAMessage('image', cleanP, custName, billCap, 'sent', 'bill_receipt', cafeId);
      } catch (custErr) {
        console.warn('[WA Auto-Cust Image Error -> Text Fallback]:', custErr.message);
        try {
          const textBill = buildTextBillReceipt(order, items, settings, slipBase);
          await waGateway.sendCafeTextMessage(cafeId, cleanP, textBill);
          logWAMessage('text', cleanP, custName, textBill, 'sent', 'bill_receipt_text', cafeId);
        } catch (txtErr) {
          console.warn('[WA Auto-Cust Text Error]:', txtErr.message);
          logWAMessage('image', cleanP, custName, custErr.message, 'failed', 'bill_receipt', cafeId);
        }
      }
    }

    // 2. Loyalty Points Alert
    if (settings.whatsapp_auto_loyalty !== 0) {
      try {
        const earnedPts = Math.max(1, Math.round(finalTotal * 0.05));
        const custRow = db.prepare('SELECT id, name, loyalty_points FROM customers WHERE cafe_id = ? AND phone LIKE ?').get(cafeId, `%${cleanP}%`);
        let newBalance = earnedPts;
        if (custRow) {
          db.prepare('UPDATE customers SET loyalty_points = loyalty_points + ? WHERE id = ? AND cafe_id = ?').run(earnedPts, custRow.id, cafeId);
          newBalance = (custRow.loyalty_points || 0) + earnedPts;
        }
        const loyaltyMsg = `🎉 *Loyalty Points Credited!* 💎\n` +
          `Hi *${custName || custRow?.name || 'Valued Guest'}*, you earned *+${earnedPts} Loyalty Points* on Order #${order.order_number}!\n\n` +
          `⭐ *Your Total Balance:* *${newBalance} Pts* (₹${newBalance} Value)\n` +
          `Redeem your points directly at the counter on your next visit to *${cafeN}*! ☕✨`;
        await waGateway.sendCafeTextMessage(cafeId, cleanP, loyaltyMsg);
        logWAMessage('text', cleanP, custName, loyaltyMsg, 'sent', 'loyalty_balance', cafeId);
      } catch (loyErr) {
        console.warn('[WA Auto-Loyalty] Error:', loyErr.message);
      }
    }

    // 3. Feedback Request
    if (settings.whatsapp_auto_feedback !== 0) {
      try {
        const reviewLink = settings.google_review_url || (cafeId === 'townside' ? 'https://g.page/r/townsidecafe/review' : '');
        const rateLine = reviewLink ? `⭐ *Rate us:* ${reviewLink}\n` : '';
        const feedbackMsg = `🌟 *How was your dining experience at ${cafeN}?* 💬\n\n` +
          `Hi *${custName}*, we hope you enjoyed your meal! Your feedback helps us serve you better.\n\n` +
          rateLine +
          `Reply directly with 1 to 5 stars! Thank you for your love and support! 💖`;
        setTimeout(async () => {
          try {
            await waGateway.sendCafeTextMessage(cafeId, cleanP, feedbackMsg);
            logWAMessage('text', cleanP, custName, feedbackMsg, 'sent', 'feedback', cafeId);
          } catch (_) { }
        }, 4000);
      } catch (fbErr) {
        console.warn('[WA Auto-Feedback] Error:', fbErr.message);
      }
    }
    return true;
  } catch (e) {
    console.warn('[PostPayment WA] Error:', e.message);
    return false;
  }
}

app.locals.dispatchPostPaymentCustomerNotifications = dispatchPostPaymentCustomerNotifications;

app.post('/api/orders', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { type, table_id, customer_name, customer_phone, customer_id, items, payment_method, payment_details, staff_id, estimated_prep_time, notes, scheduled_for } = req.body;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Cart is empty' });
  }

  const isStaffAuthorized = !!(req.authUser && security.hasPermission(req.authUser.role, 'pos', req.authUser.is_super_admin, cafeId));
  let computed;
  try {
    computed = prepareOrderItemsAndTotals(req.body, cafeId, isStaffAuthorized);
  } catch (prepErr) {
    return res.status(prepErr.statusCode || 400).json({ error: prepErr.message });
  }

  const { orderItems, calculatedSubtotal, finalDiscount, finalTax, finalTotal, amountPaid, paymentStatus, amountDue } = computed;
  // Phase 1 (1.3): a signed-in role without 'orders:payment' (e.g. waiter) can take the order but not the money
  if (req.authUser && Number(amountPaid) > 0 && !security.hasPermission(req.authUser.role, 'orders:payment', req.authUser.is_super_admin, cafeId)) {
    return res.status(403).json({ error: `Role '${req.authUser.role}' cannot take payments (requires orders:payment)` });
  }
  let orderBranchId;
  try {
    orderBranchId = await branchSvc.resolveWriteBranch(req, { requested: req.body?.branch_id, tableId: table_id });
  } catch (brErr) {
    return res.status(brErr.statusCode || 400).json({ error: brErr.message });
  }
  // Phase 2c (BUG-08): a QR visitor can only file the order under their own signed-in account;
  // staff can only pick a customer of this business.
  let orderCustomerId = null;
  if (isStaffAuthorized) {
    if (customer_id) {
      const own = db.prepare('SELECT id FROM customers WHERE id = ? AND cafe_id = ?').get(customer_id, cafeId);
      orderCustomerId = own ? own.id : null;
    }
  } else if (req.customer && req.customer.id) {
    const own = db.prepare('SELECT id FROM customers WHERE id = ? AND cafe_id = ?').get(req.customer.id, cafeId);
    orderCustomerId = own ? own.id : null;
  }
  const orderNumber = generateOrderNumber(cafeId);

  // Phase 7b-2c: the bill, its items, stock, ticket, timer, payment and customer stats commit together (repo.tx)
  const insertOrder = (data) => q.tx(async (t) => {
    const isScheduled = !!data.scheduled_for;
    const initialKitchenStatus = isScheduled ? 'scheduled' : 'pending';
    const initialItemStatus = isScheduled ? 'scheduled' : 'pending';

    const info = await t.run(`INSERT INTO orders (cafe_id, branch_id, order_number, type, table_id, customer_name, customer_phone, customer_id, subtotal, tax, discount, total, payment_status, payment_method, payment_details, amount_paid, amount_due, estimated_prep_time, staff_id, notes, status, kitchen_status, scheduled_for, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [cafeId, orderBranchId, data.orderNumber, data.type, data.table_id || null, data.customer_name || null, data.customer_phone || null, data.customer_id || null,
        data.subtotal, data.tax, data.discount, data.total, data.paymentStatus, data.payment_method || null, data.payment_details || null,
        data.amountPaid, data.amountDue, data.estimated_prep_time || 15, data.staff_id || null, data.notes || null, initialKitchenStatus, data.scheduled_for || null]);

    const orderId = info.lastInsertRowid;
    await saveRoundOff(orderId, cafeId, data.roundOff, t);

    await insertOrderItemsAndDeductStock(orderId, data.orderNumber, data.items, initialItemStatus, cafeId, orderBranchId, t);

    // Kitchen ticket
    const ticketItems = data.items.map(it => ({
      name: it.name,
      qty: it.qty,
      notes: it.notes || '',
      sub_items: getDishSubItems(it, db, cafeId),
      customizations: it.customizations || []
    }));
    const readyAt = isScheduled ? data.scheduled_for : new Date(Date.now() + ((data.estimated_prep_time || 15) * 60000)).toISOString();
    await t.run('INSERT INTO kitchen_tickets (cafe_id, branch_id, order_id, ticket_number, items, priority, estimated_ready_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [cafeId, orderBranchId, orderId, `#${data.orderNumber}`, JSON.stringify(ticketItems), 'normal', readyAt, initialKitchenStatus]);

    // Timer
    await t.run('INSERT INTO timers (cafe_id, order_id, table_id, type, duration_seconds, started_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [cafeId, orderId, data.table_id || null, 'prep', (data.estimated_prep_time || 15) * 60, new Date().toISOString(), isScheduled ? 'paused' : 'running']);

    // Update table status
    if (data.table_id) {
      await t.run('UPDATE tables SET status = ?, current_order_id = ? WHERE id = ? AND cafe_id = ?', ['occupied', orderId, data.table_id, cafeId]);
    }

    // Initial payment
    if (data.amountPaid > 0) {
      await t.run('INSERT INTO payments (cafe_id, order_id, amount, method, reference, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)',
        [cafeId, orderId, data.amountPaid, data.payment_method || 'cash', data.payment_details || null, data.staff_id || null]);
    }

    // Update customer stats
    if (data.customer_id) {
      await t.run('UPDATE customers SET total_orders = total_orders + 1, total_spent = total_spent + ? WHERE id = ? AND cafe_id = ?', [data.total, data.customer_id, cafeId]);
    }

    auditLog(data.staff_id, data.staff_name, 'order_created', 'order', orderId, null, { cafe_id: cafeId, order_number: data.orderNumber, type: data.type, total: data.total });

    return { orderId, orderNumber: data.orderNumber };
  });

  try {
    const staff = staff_id ? db.prepare('SELECT name FROM staff WHERE id = ? AND cafe_id = ?').get(staff_id, cafeId) : null;
    const result = await insertOrder({ orderNumber, type, table_id, customer_name, customer_phone, customer_id: orderCustomerId, subtotal: calculatedSubtotal, tax: finalTax, discount: finalDiscount, total: finalTotal, roundOff: computed.roundOff, paymentStatus, payment_method, payment_details, amountPaid, amountDue, estimated_prep_time, staff_id, staff_name: staff ? staff.name : null, items: orderItems, notes, scheduled_for });
    const tracking_token = security.makeTrackingToken(db, 'order', result.orderId, cafeId);
    const slip_token = security.makeTrackingToken(db, 'slip', result.orderNumber || result.orderId, cafeId);
    broadcast('order_created', { cafe_id: cafeId, branch_id: orderBranchId, id: result.orderId, order_number: result.orderNumber, type, total: finalTotal, table_id, scheduled_for, payment_status: paymentStatus, is_paid: paymentStatus === 'paid' });
    res.json({ id: result.orderId, cafe_id: cafeId, branch_id: orderBranchId, order_number: result.orderNumber, subtotal: calculatedSubtotal, tax: finalTax, discount: finalDiscount, total: finalTotal, round_off: computed.roundOff, scheduled_for, tracking_token, slip_token });

    // Asynchronous Auto WhatsApp Dispatch using THIS CAFE's Ops WhatsApp Gateway
    (async () => {
      try {
        if (waGateway && waGateway.isCafeOpsConnected(cafeId)) {
          const s = getCafeSettings(cafeId);
          const fullOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(result.orderId);
          const fullItems = enrichOrderItems(result.orderId);
          const settings = s;

          // Auto-send KOT to Chef
          if (s.whatsapp_auto_send_chef && s.chef_whatsapp) {
            const isSched = !!scheduled_for;
            let timeLabel = `⏱️ Prep Time: ${estimated_prep_time || 15} Mins\n👨‍🍳 Chef: Start preparation immediately!`;
            if (isSched) {
              const sDate = new Date(scheduled_for);
              const sTimeStr = !isNaN(sDate) ? sDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : scheduled_for;
              timeLabel = `⏰ *ADVANCE PRE-ORDER FOR:* *${sTimeStr}*\n⚠️ *Do NOT cook now!* Kitchen reminder alarm will ring 10 mins before pickup!`;
            }

            const kotItemsList = fullItems.map(it => {
              const subs = getDishSubItems(it, db);
              if (subs && subs.length > 0) {
                return `• ${it.qty}x *${it.name}*\n${subs.map(sub => `   ↳ ${sub}`).join('\n')}`;
              }
              return `• ${it.qty}x *${it.name}*`;
            }).join('\n');

            const kotCap = `🍳 *K.O.T. TICKET #${result.orderNumber}* (${s.cafe_name || 'Cafe'})\n` +
              `🪑 Type: ${(type || 'dine_in').toUpperCase()}\n` +
              `${timeLabel}\n\n` +
              `👨‍🍳 *Dishes to Prepare:*\n${kotItemsList || '• Order Items'}`;
            try {
              const kotSvg = generateThermalKotSVG(fullOrder, fullItems, settings);
              const kotPng = await renderSvgToPngOrNull(kotSvg);
              if (kotPng) {
                await waGateway.sendCafeImageMessage(cafeId, s.chef_whatsapp, kotPng, kotCap);
                logWAMessage('image', s.chef_whatsapp, 'Kitchen Chef', kotCap, 'sent', 'kot_ticket', cafeId);
              } else {
                await waGateway.sendCafeTextMessage(cafeId, s.chef_whatsapp, kotCap);
                logWAMessage('text', s.chef_whatsapp, 'Kitchen Chef', kotCap, 'sent', 'kot_ticket_text', cafeId);
              }
            } catch (chefErr) {
              console.warn('[WA Auto-Chef Image Error -> Text Fallback]:', chefErr.message);
              try {
                await waGateway.sendCafeTextMessage(cafeId, s.chef_whatsapp, kotCap);
                logWAMessage('text', s.chef_whatsapp, 'Kitchen Chef', kotCap, 'sent', 'kot_ticket_text', cafeId);
              } catch (txtErr) {
                console.warn('[WA Auto-Chef Text Error]:', txtErr.message);
                logWAMessage('image', s.chef_whatsapp, 'Kitchen Chef', chefErr.message, 'failed', 'kot_ticket', cafeId);
              }
            }
          }

          // Auto-send Customer Bill Slip, Loyalty & Feedback strictly AFTER payment is confirmed
          if (paymentStatus === 'paid') {
            await dispatchPostPaymentCustomerNotifications(result.orderId);
          }
        }
      } catch (waErr) {
        console.warn('[WA Dispatch] Error:', waErr.message);
      }
    })();
  } catch (err) {
    console.error('Order creation error:', err);
    res.status(500).json({ error: 'Failed to create order: ' + err.message });
  }
});

app.put('/api/orders/:id', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { status, kitchen_status, table_id, customer_name, customer_phone, customer_id, estimated_prep_time, staff_id, notes, items, payment_method, amount_paid, scheduled_for } = req.body;
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const isRider = !!(req.authUser && String(req.authUser.role || '').toLowerCase() === 'rider' && !req.authUser.is_super_admin);
  if (isRider) {
    if ((Array.isArray(items) && items.length > 0) || kitchen_status !== undefined || table_id !== undefined || customer_name !== undefined || customer_phone !== undefined || customer_id !== undefined || payment_method !== undefined || amount_paid !== undefined || estimated_prep_time !== undefined || scheduled_for !== undefined) {
      return res.status(403).json({ error: 'Riders may only update delivery status and delivery notes' });
    }
    const allowedRiderStatuses = new Set(['active', 'out_for_delivery', 'delivered', 'completed']);
    if (status !== undefined && !allowedRiderStatuses.has(String(status).toLowerCase())) {
      return res.status(403).json({ error: 'Riders cannot void, cancel, or set disallowed order status' });
    }
  }
  // Phase 1 (1.3): payments and cancellations through an order edit need their own permissions
  if (req.authUser && !isRider && !req.authUser.is_super_admin) {
    const can = (perm) => security.hasPermission(req.authUser.role, perm, false, cafeId);
    if (amount_paid !== undefined && Number(amount_paid) > (Number(order.amount_paid) || 0) && !can('orders:payment')) {
      return res.status(403).json({ error: `Role '${req.authUser.role}' cannot take payments (requires orders:payment)` });
    }
    if (status !== undefined && ['voided', 'cancelled', 'refunded'].includes(String(status).toLowerCase()) && !can('orders:cancel')) {
      return res.status(403).json({ error: `Role '${req.authUser.role}' cannot cancel orders (requires orders:cancel)` });
    }
  }

  // Full order item/totals/payment sync when POS submits an updated cart or settlement on an existing order
  if (Array.isArray(items) && items.length > 0) {
    if (order.status === 'voided') {
      return res.status(400).json({ error: 'Cannot update a voided order' });
    }

    let computed;
    try {
      computed = prepareOrderItemsAndTotals(req.body, cafeId, true);
    } catch (prepErr) {
      return res.status(prepErr.statusCode || 400).json({ error: prepErr.message });
    }

    const orderId = Number(req.params.id);
    const { orderItems, calculatedSubtotal, finalDiscount, finalTax, finalTotal } = computed;
    const prevPaid = Number(order.amount_paid) || 0;
    const incomingPaid = amount_paid !== undefined ? Number(amount_paid) : prevPaid;
    const effectivePaid = Math.max(prevPaid, incomingPaid);
    const paymentStatus = effectivePaid >= finalTotal ? 'paid' : (effectivePaid > 0 ? 'partial' : 'unpaid');
    const amountDue = Math.max(0, finalTotal - effectivePaid);
    const finalStatus = status ? status.toLowerCase() : order.status;
    const finalKitchenStatus = kitchen_status || (scheduled_for ? 'scheduled' : order.kitchen_status || 'pending');
    const itemKitchenStatus = scheduled_for ? 'scheduled' : (finalKitchenStatus === 'preparing' || finalKitchenStatus === 'ready' || finalKitchenStatus === 'served' ? finalKitchenStatus : 'pending');

    try {
      // Phase 7b-2c: the whole edit commits or rolls back together (repo.tx)
      const updateOrderTx = () => q.tx(async (t) => {
        // Restore net deducted stock from prior items cleanly before replacing items
        const priorMovements = await t.all('SELECT inventory_item_id, branch_id, type, quantity FROM stock_movements WHERE reference_id = ? AND cafe_id = ?', [orderId, cafeId]);
        const netByInv = new Map();
        for (const m of priorMovements) {
          const key = `${m.inventory_item_id}|${m.branch_id || order.branch_id || ''}`;
          const cur = netByInv.get(key) || 0;
          netByInv.set(key, cur + (m.type === 'out' ? Number(m.quantity) : -Number(m.quantity)));
        }
        for (const [key, netQty] of netByInv.entries()) {
          if (netQty > 0) {
            const [invId, brId] = key.split('|');
            await branchSvc.addStock(cafeId, brId ? Number(brId) : null, Number(invId), netQty, t);
          }
        }
        await t.run('DELETE FROM stock_movements WHERE reference_id = ? AND cafe_id = ?', [orderId, cafeId]);
        await t.run('DELETE FROM order_item_customizations WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id = ? AND cafe_id = ?)', [orderId, cafeId]);
        await t.run('DELETE FROM order_items WHERE order_id = ? AND cafe_id = ?', [orderId, cafeId]);

        const nextType = req.body.type || order.type;
        const nextTableId = table_id !== undefined ? (table_id || null) : order.table_id;
        const nextCustName = customer_name !== undefined ? customer_name : order.customer_name;
        const nextCustPhone = customer_phone !== undefined ? customer_phone : order.customer_phone;
        const nextCustId = customer_id !== undefined ? customer_id : order.customer_id;
        const nextPayMethod = payment_method !== undefined ? payment_method : order.payment_method;
        const nextEstPrep = estimated_prep_time !== undefined ? estimated_prep_time : (order.estimated_prep_time || 15);
        const nextNotes = notes !== undefined ? notes : order.notes;
        const nextSched = scheduled_for !== undefined ? (scheduled_for || null) : order.scheduled_for;

        await t.run(`UPDATE orders SET type = ?, table_id = ?, customer_name = ?, customer_phone = ?, customer_id = ?, subtotal = ?, tax = ?, discount = ?, total = ?, payment_status = ?, payment_method = ?, amount_paid = ?, amount_due = ?, estimated_prep_time = ?, notes = ?, scheduled_for = ?, status = ?, kitchen_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?`,
          [nextType, nextTableId, nextCustName, nextCustPhone, nextCustId, calculatedSubtotal, finalTax, finalDiscount, finalTotal, paymentStatus, nextPayMethod, effectivePaid, amountDue, nextEstPrep, nextNotes, nextSched, finalStatus, finalKitchenStatus, orderId, cafeId]);
        await saveRoundOff(orderId, cafeId, computed.roundOff, t);

        await insertOrderItemsAndDeductStock(orderId, order.order_number, orderItems, itemKitchenStatus, cafeId, order.branch_id || null, t);

        const ticketItems = orderItems.map(it => ({
          name: it.name,
          qty: it.qty,
          notes: it.notes || '',
          sub_items: getDishSubItems(it, db, cafeId),
          customizations: it.customizations || []
        }));
        const readyAt = nextSched || new Date(Date.now() + (nextEstPrep * 60000)).toISOString();
        const existingTicket = await t.get('SELECT id FROM kitchen_tickets WHERE order_id = ? AND cafe_id = ?', [orderId, cafeId]);
        if (existingTicket) {
          await t.run('UPDATE kitchen_tickets SET items = ?, estimated_ready_at = ? WHERE order_id = ? AND cafe_id = ?', [JSON.stringify(ticketItems), readyAt, orderId, cafeId]);
        } else {
          await t.run('INSERT INTO kitchen_tickets (cafe_id, branch_id, order_id, ticket_number, items, priority, estimated_ready_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [cafeId, order.branch_id || null, orderId, `#${order.order_number}`, JSON.stringify(ticketItems), 'normal', readyAt, finalKitchenStatus]);
        }

        if (order.table_id && Number(order.table_id) !== Number(nextTableId)) {
          await t.run("UPDATE tables SET status = 'free', current_order_id = NULL WHERE id = ? AND current_order_id = ? AND cafe_id = ?", [order.table_id, orderId, cafeId]);
        }
        if (finalStatus === 'completed' || finalStatus === 'voided') {
          if (nextTableId) {
            await t.run("UPDATE tables SET status = 'free', current_order_id = NULL WHERE id = ? AND current_order_id = ? AND cafe_id = ?", [nextTableId, orderId, cafeId]);
          }
          await t.run("UPDATE timers SET status = 'ended', ended_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'running'", [orderId]);
        } else if (nextTableId) {
          await t.run("UPDATE tables SET status = 'occupied', current_order_id = ? WHERE id = ? AND cafe_id = ?", [orderId, nextTableId, cafeId]);
        }

        const deltaPaid = Math.round((effectivePaid - prevPaid) * 100) / 100;
        if (deltaPaid > 0) {
          await t.run('INSERT INTO payments (cafe_id, order_id, amount, method, reference, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)',
            [cafeId, orderId, deltaPaid, nextPayMethod || 'cash', req.body.payment_details || null, staff_id || null]);
        }

        auditLog(staff_id || null, req.body.staff_name || null, 'order_updated', 'order', orderId, { total: order.total, payment_status: order.payment_status }, { cafe_id: cafeId, total: finalTotal, payment_status: paymentStatus });
      });

      await updateOrderTx();
      broadcast('order_updated', { cafe_id: cafeId, id: orderId, order_number: order.order_number, status: finalStatus, kitchen_status: finalKitchenStatus, payment_status: paymentStatus, total: finalTotal });
      if (paymentStatus === 'paid' && order.payment_status !== 'paid') {
        setTimeout(() => { dispatchPostPaymentCustomerNotifications(orderId).catch(() => { }); }, 250);
      }
      return res.json({
        success: true,
        id: orderId,
        cafe_id: cafeId,
        order_number: order.order_number,
        subtotal: calculatedSubtotal,
        tax: finalTax,
        discount: finalDiscount,
        total: finalTotal,
        payment_status: paymentStatus,
        amount_paid: effectivePaid,
        amount_due: amountDue
      });
    } catch (err) {
      console.error('Order update error:', err);
      return res.status(500).json({ error: 'Failed to update order: ' + err.message });
    }
  }

  const updates = [];
  const params = [];
  if (status !== undefined) {
    const sNorm = status.toLowerCase();
    updates.push('status = ?');
    params.push(sNorm);
  }
  if (kitchen_status !== undefined) { updates.push('kitchen_status = ?'); params.push(kitchen_status); }
  if (table_id !== undefined) { updates.push('table_id = ?'); params.push(table_id); }
  if (customer_name !== undefined) { updates.push('customer_name = ?'); params.push(customer_name); }
  if (customer_phone !== undefined) { updates.push('customer_phone = ?'); params.push(customer_phone); }
  if (estimated_prep_time !== undefined) { updates.push('estimated_prep_time = ?'); params.push(estimated_prep_time); }
  if (notes !== undefined) { updates.push('notes = ?'); params.push(notes); }
  updates.push('updated_at = CURRENT_TIMESTAMP');
  params.push(req.params.id, cafeId);
  if (updates.length > 1) db.prepare(`UPDATE orders SET ${updates.join(', ')} WHERE id = ? AND cafe_id = ?`).run(...params);

  const sCheck = status ? status.toLowerCase() : '';
  if (sCheck === 'completed' || sCheck === 'voided') {
    const ord = db.prepare('SELECT * FROM orders WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (ord && ord.table_id) db.prepare('UPDATE tables SET status = ?, current_order_id = NULL WHERE id = ? AND current_order_id = ? AND cafe_id = ?').run('free', ord.table_id, req.params.id, cafeId);
    db.prepare("UPDATE timers SET status = ?, ended_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'running'").run('ended', req.params.id);
  }

  broadcast('order_updated', { cafe_id: cafeId, id: req.params.id, status, kitchen_status });
  res.json({ success: true, id: Number(req.params.id), order_number: order.order_number });
});

app.post('/api/orders/:id/cancel', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { reason, staff_id } = req.body;
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (['completed', 'voided'].includes(order.status)) return res.status(400).json({ error: 'Cannot cancel this order' });

  // Phase 2c (BUG-15): stock, bill status, table, timer and customer stats change together or not at all
  let movements = [];
  try {
    await q.tx(async (t) => {
      const fresh = await t.get('SELECT status FROM orders WHERE id = ? AND cafe_id = ?', [order.id, cafeId]);
      if (!fresh || ['completed', 'voided'].includes(fresh.status)) { const e = new Error('Cannot cancel this order'); e.statusCode = 400; throw e; }
      // Idempotent Stock Reversal on Cancel:
      movements = await t.all("SELECT * FROM stock_movements WHERE reference_id = ? AND type = 'out' AND cafe_id = ?", [order.id, cafeId]);
      for (const sm of movements) {
        const smBranch = sm.branch_id || order.branch_id || null;
        await branchSvc.addStock(cafeId, smBranch, sm.inventory_item_id, Number(sm.quantity), t);
        await t.run("INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, 'in', ?, ?, ?)",
          [cafeId, smBranch, sm.inventory_item_id, sm.quantity, `Order #${order.order_number} Cancelled / Stock Restored`, order.id]);
      }

      await t.run("UPDATE orders SET status = 'voided', kitchen_status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?", [order.id, cafeId]);
      if (order.table_id) await t.run("UPDATE tables SET status = 'free', current_order_id = NULL WHERE id = ? AND current_order_id = ? AND cafe_id = ?", [order.table_id, order.id, cafeId]);
      await t.run("UPDATE timers SET status = 'ended', ended_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'running'", [order.id]);
      // Phase 2c (BUG-09): the cancelled bill no longer counts as a visit or as spend
      if (order.customer_id) {
        await t.run('UPDATE customers SET total_orders = MAX(0, COALESCE(total_orders, 0) - 1), total_spent = MAX(0, COALESCE(total_spent, 0) - ?) WHERE id = ? AND cafe_id = ?',
          [Number(order.total) || 0, order.customer_id, cafeId]);
      }
    });
  } catch (e) { return res.status(e.statusCode || 500).json({ error: e.statusCode ? e.message : 'Could not cancel the order' }); }
  auditLog(staff_id || null, req.body?.staff_name || null, 'cancel_order', 'order', req.params.id, null, { reason, stock_restored_count: movements.length });
  broadcast('order_cancelled', { cafe_id: cafeId, id: req.params.id, reason });
  res.json({ success: true });
});

// ── Order Items ──
app.get('/api/orders/:id/items', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const order = db.prepare('SELECT id FROM orders WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json(enrichOrderItems(order.id));
});

const KITCHEN_ITEM_STATUSES = ['pending', 'scheduled', 'preparing', 'ready', 'served', 'completed', 'cancelled'];
app.put('/api/order-items/:id/kitchen', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { kitchen_status } = req.body;
  if (!KITCHEN_ITEM_STATUSES.includes(kitchen_status)) return res.status(400).json({ error: 'Unknown kitchen status' });
  const item = db.prepare(`
    SELECT oi.* FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    WHERE oi.id = ? AND o.cafe_id = ?
  `).get(req.params.id, cafeId);
  if (!item) return res.status(404).json({ error: 'Order item not found' });
  db.prepare('UPDATE order_items SET kitchen_status = ? WHERE id = ?').run(kitchen_status, item.id);
  broadcast('kitchen_item_updated', { cafe_id: cafeId, id: item.id, order_id: item.order_id, kitchen_status });
  res.json({ success: true });
});

// ── Smart Kitchen Prep Trigger & Scheduled Reminders ──
app.post('/api/orders/:id/start-prep', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const id = req.params.id;
    const order = db.prepare('SELECT id FROM orders WHERE id = ? AND cafe_id = ?').get(id, cafeId);
    if (!order) return res.status(404).json({ error: 'Order not found' });
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE orders SET kitchen_status = 'preparing', prep_started_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?").run(nowIso, id, cafeId);
    db.prepare("UPDATE order_items SET kitchen_status = 'preparing' WHERE order_id = ? AND kitchen_status IN ('pending', 'scheduled')").run(id);
    db.prepare("UPDATE kitchen_tickets SET status = 'preparing', started_cooking_at = ? WHERE order_id = ? AND cafe_id = ?").run(nowIso, id, cafeId);
    db.prepare("UPDATE timers SET status = 'running', started_at = ? WHERE order_id = ? AND cafe_id = ? AND type = 'prep'").run(nowIso, id, cafeId);
    broadcast('order_updated', { cafe_id: cafeId, id: Number(id), kitchen_status: 'preparing', prep_started_at: nowIso });
    broadcast('kitchen_prep_started', { cafe_id: cafeId, id: Number(id), prep_started_at: nowIso });
    broadcast('kitchen_ticket_updated', { cafe_id: cafeId, order_id: Number(id), status: 'preparing' });
    res.json({ success: true, message: `Preparation started for Order #${id}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Phase 2b: money in rupees rounded to paise; null when the value is not a finite number
function toPaise(v) {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  // the small nudge rounds 40.005 to 40.01 despite binary floating point (40.005 * 100 = 4000.4999…)
  return Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-6) / 100;
}

// ── Payments ──
app.post('/api/payments', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { order_id, method, reference, notes, recorded_by } = req.body;
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND cafe_id = ?').get(order_id, cafeId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  // Phase 2b (BUG-06): only a positive amount, never on a cancelled or refunded bill
  const amount = toPaise(req.body.amount);
  if (amount === null || amount <= 0) return res.status(400).json({ error: 'Enter a payment amount greater than zero' });
  if (order.status === 'voided' || order.payment_status === 'refunded') {
    return res.status(400).json({ error: 'This bill is cancelled or refunded and cannot take a payment' });
  }
  const payMethod = String(method || order.payment_method || 'cash').slice(0, 40);
  const newAmountPaid = toPaise((Number(order.amount_paid) || 0) + amount);
  const newAmountDue = Math.max(0, toPaise((Number(order.total) || 0) - newAmountPaid));
  const paymentStatus = newAmountPaid >= (Number(order.total) || 0) ? 'paid' : 'partial';
  db.transaction(() => {
    db.prepare('UPDATE orders SET amount_paid = ?, amount_due = ?, payment_status = ?, payment_method = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?')
      .run(newAmountPaid, newAmountDue, paymentStatus, payMethod, order.id, cafeId);
    db.prepare('INSERT INTO payments (cafe_id, order_id, amount, method, reference, notes, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)')
      .run(cafeId, order.id, amount, payMethod, reference || null, notes || null, recorded_by || null);
  })();
  broadcast('payment_recorded', { cafe_id: cafeId, order_id, amount, method, new_amount_paid: newAmountPaid, payment_status: paymentStatus });
  if (paymentStatus === 'paid') {
    setTimeout(() => { dispatchPostPaymentCustomerNotifications(order_id).catch(() => { }); }, 200);
  }
  res.json({ success: true, amount_paid: newAmountPaid, amount_due: newAmountDue, payment_status: paymentStatus });
});

// ── Refunds ──
app.post('/api/refunds', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { order_id, reason, refunded_by } = req.body;
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND cafe_id = ?').get(order_id, cafeId);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  // Phase 2b (BUG-07): positive amounts only, and all refunds together never exceed what was paid.
  // A partial refund keeps the bill "paid"; it becomes "refunded" once everything paid has gone back.
  const amount = toPaise(req.body.amount);
  if (amount === null || amount <= 0) return res.status(400).json({ error: 'Enter a refund amount greater than zero' });
  const paid = toPaise(Number(order.amount_paid) || 0) || 0;
  let refundedTotal = 0;
  try {
    db.transaction(() => {
      const already = toPaise(db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM refunds WHERE order_id = ? AND cafe_id = ?').get(order.id, cafeId).s) || 0;
      if (toPaise(already + amount) > paid) {
        const left = Math.max(0, toPaise(paid - already));
        const e = new Error(`Refund cannot exceed the amount paid. Already refunded ₹${already}; at most ₹${left} more.`);
        e.statusCode = 400;
        throw e;
      }
      db.prepare('INSERT INTO refunds (cafe_id, order_id, amount, reason, refunded_by, created_at) VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)')
        .run(cafeId, order.id, amount, reason || null, refunded_by || null);
      refundedTotal = toPaise(already + amount);
      if (refundedTotal >= paid) {
        db.prepare("UPDATE orders SET payment_status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?").run(order.id, cafeId);
      } else {
        db.prepare('UPDATE orders SET updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?').run(order.id, cafeId);
      }
    })();
  } catch (e) {
    return res.status(e.statusCode || 500).json({ error: e.message });
  }
  broadcast('refund_recorded', { cafe_id: cafeId, order_id: order.id, amount, reason });
  res.json({ success: true, refunded_total: refundedTotal, fully_refunded: refundedTotal >= paid });
});

// ── Staff ──
app.get('/api/staff', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  res.json(db.prepare('SELECT * FROM staff WHERE cafe_id = ? ORDER BY name').all(cafeId));
});

app.post('/api/staff', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, role, email, phone, salary, join_date, status, address, aadhar, emergency_contact } = req.body;
  const info = db.prepare('INSERT INTO staff (cafe_id, name, role, email, phone, salary, join_date, status, address, aadhar, emergency_contact) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, name, role, email || null, phone || null, salary || 0, join_date || null, status || 'active', address || null, aadhar || null, emergency_contact || null);
  memberships.syncStaff(info.lastInsertRowid);
  broadcast('staff_updated', { cafe_id: cafeId, action: 'created', id: info.lastInsertRowid, name, role });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId });
});

app.put('/api/staff/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, role, email, phone, salary, join_date, status, address, aadhar, emergency_contact } = req.body;
  const memBefore = memberships.forStaff(cafeId, req.params.id);
  const staffUpd = db.prepare('UPDATE staff SET name=?, role=?, email=?, phone=?, salary=?, join_date=?, status=?, address=?, aadhar=?, emergency_contact=? WHERE id=? AND cafe_id=?')
    .run(name, role, email, phone, salary, join_date, status, address, aadhar, emergency_contact, req.params.id, cafeId);
  // Phase 1 (1.4): keep the membership in step (only for this business's own staff row); a new role or a pause
  // signs the staff member out
  const memAfter = staffUpd.changes ? memberships.syncStaff(req.params.id) : null;
  if (memBefore && memAfter && (memBefore.role_key !== memAfter.role_key || memAfter.status !== 'active')) {
    memberships.revokeStaffSessions(cafeId, req.params.id);
  }
  broadcast('staff_updated', { cafe_id: cafeId, action: 'updated', id: req.params.id, name, role });
  res.json({ success: true });
});

app.delete('/api/staff/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const staffOff = db.prepare("UPDATE staff SET status = 'inactive' WHERE id = ? AND cafe_id = ?").run(req.params.id, cafeId);
  if (staffOff.changes && memberships.forStaff(cafeId, req.params.id)) {
    memberships.syncStaff(req.params.id);
    memberships.revokeStaffSessions(cafeId, req.params.id);
  }
  broadcast('staff_updated', { cafe_id: cafeId, action: 'deleted', id: req.params.id });
  res.json({ success: true });
});

// ── Attendance ──
app.get('/api/attendance', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { date, start, end, staff_id } = req.query;
  let sql = 'SELECT a.*, s.name as staff_name, s.role as staff_role FROM attendance a JOIN staff s ON a.staff_id = s.id WHERE s.cafe_id = ?';
  const params = [cafeId];
  if (date) { sql += ' AND a.date = ?'; params.push(date); }
  if (start) { sql += ' AND a.date >= ?'; params.push(start); }
  if (end) { sql += ' AND a.date <= ?'; params.push(end); }
  if (staff_id) { sql += ' AND a.staff_id = ?'; params.push(staff_id); }
  sql += ' ORDER BY a.date DESC, s.name';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/attendance', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { staff_id, date, check_in, check_out, status, overtime_hours, notes, marked_by } = req.body;
  try {
    const info = db.prepare('INSERT INTO attendance (cafe_id, staff_id, date, check_in, check_out, status, overtime_hours, notes, marked_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(cafeId, staff_id, date, check_in || null, check_out || null, status || 'present', overtime_hours || 0, notes || null, marked_by || null);
    res.json({ id: info.lastInsertRowid });
  } catch (e) {
    if (e.message.includes('UNIQUE')) {
      db.prepare('UPDATE attendance SET check_in=?, check_out=?, status=?, overtime_hours=?, notes=?, marked_by=? WHERE staff_id=? AND date=?')
        .run(check_in || null, check_out || null, status || 'present', overtime_hours || 0, notes || null, marked_by || null, staff_id, date);
      res.json({ updated: true });
    } else {
      res.status(500).json({ error: e.message });
    }
  }
});

app.put('/api/attendance/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { check_in, check_out, status, overtime_hours, notes } = req.body;
  db.prepare('UPDATE attendance SET check_in=?, check_out=?, status=?, overtime_hours=?, notes=? WHERE id=? AND cafe_id=?')
    .run(check_in || null, check_out || null, status || 'present', overtime_hours || 0, notes || null, req.params.id, cafeId);
  res.json({ success: true });
});

app.delete('/api/attendance/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  db.prepare('DELETE FROM attendance WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  res.json({ success: true });
});

app.get('/api/attendance/summary', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { month } = req.query; // e.g. 2024-11
  if (!month) return res.status(400).json({ error: 'month required' });
  const staff = db.prepare("SELECT * FROM staff WHERE cafe_id = ? AND status = 'active' ORDER BY name").all(cafeId);
  const result = staff.map(s => {
    const present = db.prepare("SELECT COUNT(*) as c FROM attendance WHERE staff_id = ? AND date LIKE ? AND status = 'present'").get(s.id, `${month}%`).c || 0;
    const absent = db.prepare("SELECT COUNT(*) as c FROM attendance WHERE staff_id = ? AND date LIKE ? AND status = 'absent'").get(s.id, `${month}%`).c || 0;
    const halfday = db.prepare("SELECT COUNT(*) as c FROM attendance WHERE staff_id = ? AND date LIKE ? AND status = 'half_day'").get(s.id, `${month}%`).c || 0;
    const leave = db.prepare("SELECT COUNT(*) as c FROM attendance WHERE staff_id = ? AND date LIKE ? AND status = 'leave'").get(s.id, `${month}%`).c || 0;
    const overtime = db.prepare("SELECT COALESCE(SUM(overtime_hours),0) as h FROM attendance WHERE staff_id = ? AND date LIKE ?").get(s.id, `${month}%`).h || 0;
    return { ...s, present, absent, halfday, leave, overtime, effective_days: present + halfday * 0.5 };
  });
  res.json(result);
});

// ── Salary Payments ──
app.get('/api/salary', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { month, staff_id } = req.query;
  let sql = 'SELECT sp.*, s.name as staff_name, s.role as staff_role FROM salary_payments sp JOIN staff s ON sp.staff_id = s.id WHERE s.cafe_id = ?';
  const params = [cafeId];
  if (month) { sql += ' AND sp.month = ?'; params.push(month); }
  if (staff_id) { sql += ' AND sp.staff_id = ?'; params.push(staff_id); }
  sql += ' ORDER BY sp.created_at DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/salary', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { staff_id, month, base_salary, overtime_pay, bonus, deductions, net_salary, payment_date, payment_method, status, notes, paid_by } = req.body;
  const info = db.prepare('INSERT INTO salary_payments (cafe_id, staff_id, month, base_salary, overtime_pay, bonus, deductions, net_salary, payment_date, payment_method, status, notes, paid_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, staff_id, month, base_salary || 0, overtime_pay || 0, bonus || 0, deductions || 0, net_salary || 0, payment_date || null, payment_method || 'cash', status || 'pending', notes || null, paid_by || null);
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/salary/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { status, payment_date, payment_method, notes, paid_by, bonus, deductions, net_salary } = req.body;
  db.prepare('UPDATE salary_payments SET status=?, payment_date=?, payment_method=?, notes=?, paid_by=?, bonus=?, deductions=?, net_salary=? WHERE id=? AND cafe_id=?')
    .run(status, payment_date, payment_method, notes, paid_by, bonus || 0, deductions || 0, net_salary || 0, req.params.id, cafeId);
  res.json({ success: true });
});

// ── Customers ──
app.get('/api/customers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { search } = req.query;
  let sql = 'SELECT * FROM customers WHERE cafe_id = ? AND active = 1';
  const params = [cafeId];
  if (search) { sql += ' AND (name LIKE ? OR phone LIKE ? OR email LIKE ?)'; params.push(`%${search}%`, `%${search}%`, `%${search}%`); }
  sql += ' ORDER BY name';
  const rows = db.prepare(sql).all(...params);
  // Never expose customer PIN hashes through the public customer API.
  for (const c of rows) { try { delete c.pin_hash; } catch (_) { } }
  res.json(rows);
});

app.get('/api/customers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const customer = db.prepare('SELECT * FROM customers WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!customer) return res.status(404).json({ error: 'Not found' });
  try { delete customer.pin_hash; } catch (_) { }
  customer.orders = db.prepare("SELECT * FROM orders WHERE cafe_id = ? AND (customer_id = ? OR customer_phone = ?) ORDER BY created_at DESC LIMIT 20").all(cafeId, req.params.id, customer.phone || '');
  res.json(customer);
});

app.post('/api/customers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, phone, email, address, dob, notes } = req.body;
  try {
    const info = db.prepare('INSERT INTO customers (cafe_id, name, phone, email, address, dob, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cafeId, name, phone || null, email || null, address || null, dob || null, notes || null);
    res.json({ id: info.lastInsertRowid, cafe_id: cafeId });

    // Auto WhatsApp Welcome Greeting using THIS CAFE's Ops WhatsApp Gateway
    if (phone && phone.replace(/\D/g, '').length >= 10) {
      (async () => {
        try {
          if (waGateway && waGateway.isCafeOpsConnected(cafeId)) {
            const s = getCafeSettings(cafeId);
            if (s.whatsapp_auto_greeting !== 0) {
              const cafeN = s.cafe_name || 'Our Cafe';
              const mUrl = s.whatsapp_menu_url || (cafeId === 'townside' ? 'https://townsidecafe.in/' : `https://townsidecafe.in/Menu/?cafe=${encodeURIComponent(cafeId)}`);
              const cleanP = phone.replace(/\D/g, '').slice(-10);
              const customMsg = s.whatsapp_greeting_message;
              const greetingText = customMsg
                ? customMsg.replace(/{name}/gi, name || 'Valued Guest').replace(/{cafe}/gi, cafeN)
                : `👋 *Namaste & Welcome to ${cafeN}!* ☕✨\n\n` +
                `Hi *${name || 'Valued Guest'}*! We are delighted to welcome you to our cafe family.\n\n` +
                `👉 *View Our Live Menu:* ${mUrl}\n` +
                `Have a wonderful day! 🌸`;
              await waGateway.sendCafeTextMessage(cafeId, cleanP, greetingText);
              logWAMessage('text', cleanP, name || 'New Customer', greetingText, 'sent', 'welcome_greeting', cafeId);
            }
          }
        } catch (greetErr) {
          console.warn('[WA Auto-Welcome] Error:', greetErr.message);
        }
      })();
    }
  } catch (e) {
    if (e.message.includes('UNIQUE')) return res.status(400).json({ error: 'Customer with this phone already exists in this cafe' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/customers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, phone, email, address, dob, notes, loyalty_points } = req.body;
  db.prepare('UPDATE customers SET name=?, phone=?, email=?, address=?, dob=?, notes=?, loyalty_points=? WHERE id=? AND cafe_id=?')
    .run(name, phone, email, address, dob, notes, loyalty_points || 0, req.params.id, cafeId);
  res.json({ success: true });
});

app.delete('/api/customers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  db.prepare('UPDATE customers SET active = 0 WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  res.json({ success: true });
});

// ── Suppliers ──
app.get('/api/suppliers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  res.json(db.prepare('SELECT * FROM suppliers WHERE cafe_id = ? AND active = 1 ORDER BY name').all(cafeId));
});

app.post('/api/suppliers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, contact_person, phone, email, address, gst_number, payment_terms, notes } = req.body;
  const info = db.prepare('INSERT INTO suppliers (cafe_id, name, contact_person, phone, email, address, gst_number, payment_terms, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, name, contact_person || null, phone || null, email || null, address || null, gst_number || null, payment_terms || null, notes || null);
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId });
});

app.put('/api/suppliers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, contact_person, phone, email, address, gst_number, payment_terms, notes, active } = req.body;
  db.prepare('UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, gst_number=?, payment_terms=?, notes=?, active=? WHERE id=? AND cafe_id=?')
    .run(name, contact_person, phone, email, address, gst_number, payment_terms, notes, active ? 1 : 0, req.params.id, cafeId);
  res.json({ success: true });
});

app.delete('/api/suppliers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  db.prepare('UPDATE suppliers SET active = 0 WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  res.json({ success: true });
});

// ── Purchase Orders ──
function generatePONumber(cafeId) {
  const activeCafe = cafeId || getActiveCafeId('townside');
  const date = new Date();
  const ym = date.toISOString().split('T')[0].replace(/-/g, '').slice(0, 6);
  const last = db.prepare("SELECT po_number FROM purchase_orders WHERE cafe_id = ? AND po_number LIKE ? ORDER BY id DESC LIMIT 1").get(activeCafe, `PO${ym}%`);
  let seq = 1;
  if (last) seq = parseInt(last.po_number.replace(`PO${ym}`, '')) + 1;
  return `PO${ym}${String(seq).padStart(4, '0')}`;
}

app.get('/api/purchase-orders', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { status, start, end } = req.query;
  let sql = 'SELECT po.*, s.name as supplier_name_db FROM purchase_orders po LEFT JOIN suppliers s ON po.supplier_id = s.id WHERE po.cafe_id = ?';
  const params = [cafeId];
  if (status) { sql += ' AND po.status = ?'; params.push(status); }
  if (start) { sql += ' AND date(po.order_date) >= ?'; params.push(start); }
  if (end) { sql += ' AND date(po.order_date) <= ?'; params.push(end); }
  const bw = branchSvc.where(branchSvc.scopeFor(req), 'po.branch_id');
  sql += bw.sql; params.push(...bw.params);
  sql += ' ORDER BY po.created_at DESC';
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/purchase-orders/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const po = db.prepare('SELECT po.*, s.name as supplier_name_db FROM purchase_orders po LEFT JOIN suppliers s ON po.supplier_id = s.id WHERE po.id = ? AND po.cafe_id = ?').get(req.params.id, cafeId);
  if (!po) return res.status(404).json({ error: 'Not found' });
  po.items = db.prepare('SELECT * FROM purchase_order_items WHERE po_id = ?').all(req.params.id);
  res.json(po);
});

app.post('/api/purchase-orders', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { supplier_id, supplier_name, order_date, expected_date, notes, items, created_by } = req.body;
  for (const it of (items || [])) {
    const qty = positiveQuantity(it && it.quantity);
    const cost = Number(it && it.unit_cost);
    if (qty === null) return res.status(400).json({ error: `Quantity for ${(it && it.item_name) || 'an item'} must be above 0` });
    if (!Number.isFinite(cost) || cost < 0) return res.status(400).json({ error: `Unit cost for ${(it && it.item_name) || 'an item'} cannot be negative` });
  }
  const poNumber = generatePONumber(cafeId);
  let subtotal = 0;
  (items || []).forEach(it => { subtotal += (it.quantity || 0) * (it.unit_cost || 0); });
  const total = subtotal;

  let poBranchId;
  try { poBranchId = await branchSvc.resolveWriteBranch(req, { requested: req.body?.branch_id }); }
  catch (brErr) { return res.status(brErr.statusCode || 400).json({ error: brErr.message }); }
  const info = db.prepare('INSERT INTO purchase_orders (cafe_id, branch_id, po_number, supplier_id, supplier_name, order_date, expected_date, status, subtotal, total, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(cafeId, poBranchId, poNumber, supplier_id || null, supplier_name || null, order_date, expected_date || null, 'pending', subtotal, total, notes || null, created_by || null);
  const poId = info.lastInsertRowid;
  const insertItem = db.prepare('INSERT INTO purchase_order_items (po_id, inventory_item_id, item_name, unit, quantity, unit_cost, line_total) VALUES (?, ?, ?, ?, ?, ?, ?)');
  (items || []).forEach(it => insertItem.run(poId, it.inventory_item_id || null, it.item_name, it.unit || 'pcs', it.quantity, it.unit_cost, it.quantity * it.unit_cost));
  broadcast('po_created', { cafe_id: cafeId, id: poId, po_number: poNumber });
  res.json({ id: poId, cafe_id: cafeId, po_number: poNumber });
});

app.put('/api/purchase-orders/:id', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { status, received_date, amount_paid, payment_status, payment_method, notes } = req.body;
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!po) return res.status(404).json({ error: 'Not found' });

  let paid = po.amount_paid;
  if (amount_paid !== undefined && amount_paid !== null && amount_paid !== '') {
    paid = Number(amount_paid);
    if (!Number.isFinite(paid) || paid < 0) return res.status(400).json({ error: 'Amount paid cannot be negative' });
  }
  if (po.status === 'cancelled' && status === 'received') return res.status(400).json({ error: 'A cancelled purchase order cannot be received' });

  // Phase 7b-2c: the receive runs in repo.tx (async), so stock goes through the async branch service
  try {
    await q.tx(async (t) => {
      await t.run('UPDATE purchase_orders SET status=?, received_date=?, amount_paid=?, payment_status=?, payment_method=?, notes=? WHERE id=? AND cafe_id=?',
        [status || po.status, received_date || po.received_date, paid, payment_status || po.payment_status, payment_method || po.payment_method, notes ?? po.notes, req.params.id, cafeId]);

      if (status === 'received' && po.status !== 'received') {
        const poItems = await t.all('SELECT * FROM purchase_order_items WHERE po_id = ?', [req.params.id]);
        for (const item of poItems) {
          if (item.inventory_item_id) {
            // Phase 6: goods arrive at the branch that ordered them
            const poBranch = po.branch_id || null;
            await t.run('UPDATE inventory_items SET cost_per_unit = ? WHERE id = ? AND cafe_id = ?', [item.unit_cost, item.inventory_item_id, cafeId]);
            await branchSvc.addStock(cafeId, poBranch, item.inventory_item_id, Number(item.quantity), t);
            await t.run('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason, reference_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
              [cafeId, poBranch, item.inventory_item_id, 'in', item.quantity, `Purchase Order #${po.po_number}`, req.params.id]);
          }
        }
      }
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Could not update purchase order' });
  }
});

app.delete('/api/purchase-orders/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const po = db.prepare('SELECT status FROM purchase_orders WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!po) return res.status(404).json({ error: 'Not found' });
  if (po.status === 'received') return res.status(400).json({ error: 'This purchase order is already received into stock; record a stock adjustment instead' });
  db.prepare("UPDATE purchase_orders SET status = 'cancelled' WHERE id = ? AND cafe_id = ?").run(req.params.id, cafeId);
  res.json({ success: true });
});

// ── Expenses ──
app.get('/api/expenses', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = 'SELECT e.*, s.name as staff_name FROM expenses e LEFT JOIN staff s ON e.staff_id = s.id WHERE e.cafe_id = ?';
  const params = [cafeId];
  if (start) { sql += ' AND date(e.date) >= ?'; params.push(start); }
  if (end) { sql += ' AND date(e.date) <= ?'; params.push(end); }
  const bw = branchSvc.where(branchSvc.scopeFor(req), 'e.branch_id');
  sql += bw.sql; params.push(...bw.params);
  sql += ' ORDER BY e.date DESC, e.id DESC';
  res.json(db.prepare(sql).all(...params));
});

app.post('/api/expenses', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { category, amount, description, date, staff_id, receipt_number, payment_method, reference_no, notes, status, approved_by } = req.body;
  if (!category || !amount) return res.status(400).json({ error: 'Category and Amount are required' });
  if (positiveQuantity(amount) === null) return res.status(400).json({ error: 'Amount must be a number above 0' });
  let expenseBranchId;
  try { expenseBranchId = await branchSvc.resolveWriteBranch(req, { requested: req.body?.branch_id }); }
  catch (brErr) { return res.status(brErr.statusCode || 400).json({ error: brErr.message }); }

  const catExists = db.prepare('SELECT id FROM expense_categories WHERE cafe_id = ? AND LOWER(name) = LOWER(?)').get(cafeId, category.trim());
  if (!catExists) {
    db.prepare('INSERT INTO expense_categories (cafe_id, name, icon, active, sort_order) VALUES (?, ?, ?, 1, 99)').run(cafeId, category.trim(), '💼');
  }

  const expDate = date || new Date().toISOString().split('T')[0];
  const expStatus = status || 'approved';
  const info = db.prepare(`
    INSERT INTO expenses (cafe_id, branch_id, category, amount, description, date, staff_id, receipt_number, payment_method, reference_no, notes, status, approved_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    cafeId,
    expenseBranchId,
    category.trim(),
    parseFloat(amount) || 0,
    description || null,
    expDate,
    staff_id || null,
    receipt_number || null,
    payment_method || 'cash',
    reference_no || null,
    notes || null,
    expStatus,
    approved_by || null
  );

  auditLog(approved_by || null, null, 'create_expense', 'expense', info.lastInsertRowid, null, { category, amount, date: expDate, payment_method });

  res.json({ id: info.lastInsertRowid, branch_id: expenseBranchId, success: true });
});

app.put('/api/expenses/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { category, amount, description, date, staff_id, receipt_number, payment_method, reference_no, notes, status, approved_by } = req.body;
  if (amount !== undefined && amount !== null && positiveQuantity(amount) === null) return res.status(400).json({ error: 'Amount must be a number above 0' });

  if (category) {
    const catExists = db.prepare('SELECT id FROM expense_categories WHERE cafe_id = ? AND LOWER(name) = LOWER(?)').get(cafeId, category.trim());
    if (!catExists) {
      db.prepare('INSERT INTO expense_categories (cafe_id, name, icon, active, sort_order) VALUES (?, ?, ?, 1, 99)').run(cafeId, category.trim(), '💼');
    }
  }

  db.prepare(`
    UPDATE expenses SET
      category = COALESCE(?, category),
      amount = COALESCE(?, amount),
      description = COALESCE(?, description),
      date = COALESCE(?, date),
      staff_id = COALESCE(?, staff_id),
      receipt_number = COALESCE(?, receipt_number),
      payment_method = COALESCE(?, payment_method),
      reference_no = COALESCE(?, reference_no),
      notes = COALESCE(?, notes),
      status = COALESCE(?, status),
      approved_by = COALESCE(?, approved_by)
    WHERE id = ? AND cafe_id = ?
  `).run(
    category ? category.trim() : null,
    amount !== undefined ? parseFloat(amount) : null,
    description,
    date,
    staff_id,
    receipt_number,
    payment_method,
    reference_no,
    notes,
    status,
    approved_by,
    req.params.id,
    cafeId
  );

  res.json({ success: true });
});

app.put('/api/expenses/:id/approve', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { approved_by } = req.body;
  db.prepare("UPDATE expenses SET status = 'approved', approved_by = ? WHERE id = ? AND cafe_id = ?").run(approved_by || 1, req.params.id, cafeId);
  auditLog(approved_by || 1, null, 'approve_expense', 'expense', req.params.id, null, { status: 'approved', approved_by });
  res.json({ success: true, status: 'approved' });
});

app.put('/api/expenses/:id/reject', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { reason } = req.body;
  db.prepare("UPDATE expenses SET status = 'rejected', notes = COALESCE(notes, '') || ? WHERE id = ? AND cafe_id = ?").run(` [Rejected: ${reason || 'Not approved'}]`, req.params.id, cafeId);
  auditLog(null, null, 'reject_expense', 'expense', req.params.id, null, { status: 'rejected', reason });
  res.json({ success: true, status: 'rejected' });
});

app.delete('/api/expenses/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  db.prepare('DELETE FROM expenses WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  res.json({ success: true });
});

app.get('/api/expenses/summary', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = 'SELECT category, SUM(amount) as total, COUNT(*) as count FROM expenses WHERE cafe_id = ?';
  const params = [cafeId];
  if (start) { sql += ' AND date >= ?'; params.push(start); }
  if (end) { sql += ' AND date <= ?'; params.push(end); }
  const bw = branchSvc.where(branchSvc.scopeFor(req), 'branch_id');
  sql += bw.sql; params.push(...bw.params);
  sql += ' GROUP BY category ORDER BY total DESC';
  res.json(db.prepare(sql).all(...params));
});

// ── Kitchen Tickets (KDS) ──
app.get('/api/kitchen', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const tickets = db.prepare(`
    SELECT kt.*, o.order_number, o.type, t.table_number, o.customer_name, o.notes as order_notes, o.estimated_prep_time, o.scheduled_for, o.kitchen_status as order_kitchen_status
    FROM kitchen_tickets kt
    JOIN orders o ON kt.order_id = o.id
    LEFT JOIN tables t ON o.table_id = t.id
    WHERE o.cafe_id = ? AND o.status != 'voided'${branchSvc.where(branchSvc.scopeFor(req), 'o.branch_id').sql}
    ORDER BY CASE kt.status WHEN 'scheduled' THEN 1 WHEN 'pending' THEN 2 WHEN 'preparing' THEN 3 WHEN 'ready' THEN 4 WHEN 'served' THEN 5 END, kt.created_at
  `).all(cafeId, ...branchSvc.where(branchSvc.scopeFor(req), 'o.branch_id').params);
  res.json(tickets);
});

app.post('/api/kitchen/clear-stale', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const result = db.prepare(`
      UPDATE kitchen_tickets 
      SET status = 'served', served_at = CURRENT_TIMESTAMP 
      WHERE cafe_id = ? AND status IN ('pending', 'preparing') 
        AND datetime(created_at) < datetime('now', '-12 hours')
    `).run(cafeId);
    broadcast('kitchen_ticket_updated', { cafe_id: cafeId, bulk: true });
    res.json({ success: true, updated: result.changes });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/kitchen/:id/status', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { status } = req.body;
  db.prepare(`
    UPDATE kitchen_tickets 
    SET status = ?, 
        started_cooking_at = CASE WHEN ? = 'preparing' AND (started_cooking_at IS NULL OR started_cooking_at = '') THEN CURRENT_TIMESTAMP ELSE started_cooking_at END,
        served_at = CASE WHEN ? = 'served' THEN CURRENT_TIMESTAMP ELSE served_at END 
    WHERE id = ? AND cafe_id = ?
  `).run(status, status, status, req.params.id, cafeId);
  const ticket = db.prepare('SELECT * FROM kitchen_tickets WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (ticket) {
    if (status === 'preparing') {
      db.prepare("UPDATE orders SET kitchen_status = 'preparing', prep_started_at = COALESCE(prep_started_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(ticket.order_id);
      db.prepare("UPDATE order_items SET kitchen_status = 'preparing' WHERE order_id = ? AND kitchen_status IN ('pending', 'scheduled')").run(ticket.order_id);
      db.prepare("UPDATE timers SET status = 'running', started_at = COALESCE(started_at, CURRENT_TIMESTAMP) WHERE order_id = ? AND type = 'prep'").run(ticket.order_id);
      broadcast('order_updated', { cafe_id: cafeId, id: ticket.order_id, kitchen_status: 'preparing' });
      broadcast('kitchen_prep_started', { cafe_id: cafeId, id: ticket.order_id });
    } else if (status === 'ready') {
      db.prepare("UPDATE orders SET kitchen_status = 'ready', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(ticket.order_id);
      db.prepare("UPDATE order_items SET kitchen_status = 'ready' WHERE order_id = ?").run(ticket.order_id);
      broadcast('order_updated', { cafe_id: cafeId, id: ticket.order_id, kitchen_status: 'ready' });
    } else if (status === 'served') {
      db.prepare("UPDATE orders SET kitchen_status = 'served', updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(ticket.order_id);
      db.prepare("UPDATE order_items SET kitchen_status = 'served' WHERE order_id = ?").run(ticket.order_id);
      broadcast('order_updated', { cafe_id: cafeId, id: ticket.order_id, kitchen_status: 'served' });
    }
  }
  broadcast('kitchen_ticket_updated', { cafe_id: cafeId, id: req.params.id, status, order_id: ticket ? ticket.order_id : null });
  res.json({ success: true });
});

app.post('/api/kitchen/:id/adjust-time', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const deltaMins = Number(req.body.delta_mins) || 0;
    const newPrepTime = req.body.new_prep_time !== undefined && req.body.new_prep_time !== null ? Number(req.body.new_prep_time) : null;
    const ticket = db.prepare(`
      SELECT kt.*, o.estimated_prep_time 
      FROM kitchen_tickets kt 
      JOIN orders o ON kt.order_id = o.id 
      WHERE kt.id = ? AND o.cafe_id = ?
    `).get(req.params.id, cafeId);
    if (!ticket) return res.status(404).json({ error: 'Kitchen ticket not found' });

    let updatedTime = 15;
    if (newPrepTime !== null && newPrepTime > 0) {
      updatedTime = newPrepTime;
    } else {
      const current = Number(ticket.estimated_prep_time) || 15;
      updatedTime = Math.max(3, current + deltaMins);
    }

    db.prepare('UPDATE orders SET estimated_prep_time = ? WHERE id = ?').run(updatedTime, ticket.order_id);
    db.prepare("UPDATE timers SET duration_seconds = ? WHERE order_id = ? AND status = 'running'").run(updatedTime * 60, ticket.order_id);

    broadcast('kitchen_ticket_updated', { cafe_id: cafeId, id: req.params.id, order_id: ticket.order_id, prep_time: updatedTime });
    res.json({ success: true, prep_time: updatedTime });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Timers ──
app.get('/api/timers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  res.json(db.prepare("SELECT * FROM timers WHERE cafe_id = ? AND status = 'running' ORDER BY created_at DESC").all(cafeId));
});

app.post('/api/timers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { order_id, table_id, type, duration_seconds } = req.body;
  const info = db.prepare('INSERT INTO timers (cafe_id, order_id, table_id, type, duration_seconds, started_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cafeId, order_id || null, table_id || null, type, duration_seconds, new Date().toISOString());
  broadcast('timer_created', { cafe_id: cafeId, id: info.lastInsertRowid, type, duration_seconds });
  res.json({ id: info.lastInsertRowid });
});

app.put('/api/timers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { status, alert_sent } = req.body;
  db.prepare('UPDATE timers SET status = ?, alert_sent = ?, ended_at = CASE WHEN ? = \'ended\' THEN CURRENT_TIMESTAMP ELSE ended_at END WHERE id = ? AND cafe_id = ?')
    .run(status, alert_sent ? 1 : 0, status, req.params.id, cafeId);
  broadcast('timer_updated', { cafe_id: cafeId, id: req.params.id, status });
  res.json({ success: true });
});



// ── Reports ──
app.get('/api/reports/sales', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = `SELECT date(created_at) as date, COUNT(*) as orders, SUM(total) as revenue, SUM(amount_paid) as paid, SUM(discount) as discounts FROM orders WHERE cafe_id = ? AND status != 'voided'`;
  const params = [cafeId];
  { const bw = branchSvc.where(branchSvc.scopeFor(req), 'branch_id'); sql += bw.sql; params.push(...bw.params); }
  if (start) { sql += ` AND date(created_at) >= ?`; params.push(start); }
  if (end) { sql += ` AND date(created_at) <= ?`; params.push(end); }
  sql += ` GROUP BY date(created_at) ORDER BY date`;
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/reports/product-sales', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = `SELECT oi.name, SUM(oi.qty) as qty, SUM(oi.line_total) as revenue FROM order_items oi JOIN orders o ON oi.order_id = o.id WHERE o.cafe_id = ? AND o.status != 'voided'`;
  const params = [cafeId];
  { const bw = branchSvc.where(branchSvc.scopeFor(req), 'o.branch_id'); sql += bw.sql; params.push(...bw.params); }
  if (start) { sql += ` AND date(o.created_at) >= ?`; params.push(start); }
  if (end) { sql += ` AND date(o.created_at) <= ?`; params.push(end); }
  sql += ` GROUP BY oi.name ORDER BY revenue DESC`;
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/reports/profit', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = `SELECT date(created_at) as date, SUM(total) as revenue, SUM(discount) as discounts, SUM(amount_paid) as paid FROM orders WHERE cafe_id = ? AND status != 'voided'`;
  const params = [cafeId];
  { const bw = branchSvc.where(branchSvc.scopeFor(req), 'branch_id'); sql += bw.sql; params.push(...bw.params); }
  if (start) { sql += ` AND date(created_at) >= ?`; params.push(start); }
  if (end) { sql += ` AND date(created_at) <= ?`; params.push(end); }
  sql += ` GROUP BY date(created_at) ORDER BY date`;
  const sales = db.prepare(sql).all(...params);

  let expSql = `SELECT date as order_date, SUM(amount) as expense FROM expenses WHERE cafe_id = ?`;
  const expParams = [cafeId];
  { const bw = branchSvc.where(branchSvc.scopeFor(req), 'branch_id'); expSql += bw.sql; expParams.push(...bw.params); }
  if (start) { expSql += ` AND date >= ?`; expParams.push(start); }
  if (end) { expSql += ` AND date <= ?`; expParams.push(end); }
  expSql += ` GROUP BY order_date`;
  const expenses = db.prepare(expSql).all(...expParams);

  const profit = sales.map(s => {
    const exp = expenses.find(e => e.order_date === s.date);
    const revenue = s.revenue || 0;
    const expense = exp ? exp.expense : 0;
    return {
      date: s.date,
      revenue,
      discounts: s.discounts || 0,
      expense,
      gross_profit: revenue - expense,
      orders: s.orders,
    };
  });
  res.json(profit);
});

app.get('/api/reports/payment-reconciliation', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = `SELECT payment_method as method, COUNT(*) as count, SUM(amount_paid) as total FROM orders WHERE cafe_id = ? AND status != 'voided' AND amount_paid > 0`;
  const params = [cafeId];
  if (start) { sql += ` AND date(created_at) >= ?`; params.push(start); }
  if (end) { sql += ` AND date(created_at) <= ?`; params.push(end); }
  sql += ` GROUP BY payment_method ORDER BY total DESC`;
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/reports/timer-status', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const timers = db.prepare(`
    SELECT t.*, o.order_number, o.type, tb.table_number
    FROM timers t JOIN orders o ON t.order_id = o.id LEFT JOIN tables tb ON t.table_id = tb.id
    WHERE o.cafe_id = ? AND t.status = 'running' ORDER BY t.created_at DESC
  `).all(cafeId);
  const now = new Date();
  res.json(timers.map(t => {
    const started = new Date(t.started_at);
    const elapsedMs = now - started;
    const remainingMs = Math.max(0, t.duration_seconds * 1000 - elapsedMs);
    const overdueMs = Math.max(0, elapsedMs - t.duration_seconds * 1000);
    return { ...t, remaining_seconds: Math.floor(remainingMs / 1000), overdue_seconds: Math.floor(overdueMs / 1000), is_overdue: overdueMs > 0 };
  }));
});

app.get('/api/reports/inventory-valuation', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare('SELECT name, unit, current_stock, cost_per_unit, (current_stock * cost_per_unit) as total_value FROM inventory_items WHERE cafe_id = ? AND active = 1 ORDER BY name').all(cafeId);
  const total = rows.reduce((sum, r) => sum + (r.total_value || 0), 0);
  res.json({ items: rows, total_value: total });
});

app.get('/api/reports/wastage', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = `SELECT i.name, SUM(sm.quantity) as qty_wasted, SUM(sm.quantity * i.cost_per_unit) as cost_wasted FROM stock_movements sm JOIN inventory_items i ON sm.inventory_item_id = i.id WHERE i.cafe_id = ? AND sm.type = 'waste'`;
  const params = [cafeId];
  if (start) { sql += ` AND date(sm.created_at) >= ?`; params.push(start); }
  if (end) { sql += ` AND date(sm.created_at) <= ?`; params.push(end); }
  sql += ` GROUP BY i.name ORDER BY cost_wasted DESC`;
  res.json(db.prepare(sql).all(...params));
});

function formatCsv(headers, rows) {
  const escapeCell = (v) => {
    if (v === null || v === undefined) return '';
    let str = String(v);
    if (/^[=+\-@]/.test(str)) str = "'" + str;
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      str = `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  return [headers.join(','), ...rows.map(r => headers.map(h => escapeCell(r[h])).join(','))].join('\n');
}

app.get('/api/reports/csv/:type', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { type } = req.params;
  const { start, end } = req.query;
  let sql = '', filename = '';
  const params = [];
  switch (type) {
    case 'sales':
      sql = `SELECT date(created_at) as date, COUNT(*) as orders, SUM(total) as revenue, SUM(discount) as discounts FROM orders WHERE cafe_id = ? AND status != 'voided'`;
      params.push(cafeId);
      filename = 'sales_report';
      if (start) { sql += ` AND date(created_at) >= ?`; params.push(start); }
      if (end) { sql += ` AND date(created_at) <= ?`; params.push(end); }
      sql += ' GROUP BY date ORDER BY date';
      break;
    case 'products':
      sql = `SELECT oi.name as product, SUM(oi.qty) as qty, SUM(oi.line_total) as revenue FROM order_items oi JOIN orders o ON oi.order_id = o.id WHERE o.cafe_id = ? AND o.status != 'voided'`;
      params.push(cafeId);
      filename = 'product_sales';
      if (start) { sql += ` AND date(o.created_at) >= ?`; params.push(start); }
      if (end) { sql += ` AND date(o.created_at) <= ?`; params.push(end); }
      sql += ' GROUP BY oi.name ORDER BY revenue DESC';
      break;
    case 'expenses':
      sql = `SELECT date, category, amount, description, payment_method, reference_no FROM expenses WHERE cafe_id = ?`;
      params.push(cafeId);
      filename = 'expenses';
      if (start) { sql += ` AND date >= ?`; params.push(start); }
      if (end) { sql += ` AND date <= ?`; params.push(end); }
      sql += ' ORDER BY date DESC';
      break;
    case 'inventory':
      sql = `SELECT name, unit, current_stock, min_stock, cost_per_unit, (current_stock * cost_per_unit) as value FROM inventory_items WHERE cafe_id = ? AND active = 1 ORDER BY name`;
      params.push(cafeId);
      filename = 'inventory';
      break;
    case 'staff':
      sql = `SELECT name, role, phone, salary, join_date, status FROM staff WHERE cafe_id = ? ORDER BY name`;
      params.push(cafeId);
      filename = 'staff';
      break;
    case 'pl-summary': {
      const plParams = [cafeId];
      let plFilter = '';
      if (start) { plFilter += ` AND date(o.created_at) >= ?`; plParams.push(start); }
      if (end) { plFilter += ` AND date(o.created_at) <= ?`; plParams.push(end); }
      sql = `SELECT date(o.created_at) as date,
        SUM(CASE WHEN o.status != 'voided' THEN o.total ELSE 0 END) as gross_sales,
        SUM(CASE WHEN o.status != 'voided' THEN o.discount ELSE 0 END) as discounts,
        COUNT(CASE WHEN o.status NOT IN ('voided','cancelled') THEN 1 END) as completed_orders
        FROM orders o WHERE o.cafe_id = ? ${plFilter} GROUP BY date(o.created_at) ORDER BY date`;
      const rows = db.prepare(sql).all(...plParams);
      if (rows.length === 0) return res.status(404).json({ error: 'No data' });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="pl_summary.csv"`);
      return res.send(formatCsv(Object.keys(rows[0]), rows));
    }
    case 'wastage': {
      const wasteParams = [cafeId];
      let wasteFilter = '';
      if (start) { wasteFilter += ` AND date(sm.created_at) >= ?`; wasteParams.push(start); }
      if (end) { wasteFilter += ` AND date(sm.created_at) <= ?`; wasteParams.push(end); }
      sql = `SELECT i.name as ingredient, sm.quantity, i.unit, i.cost_per_unit,
        (sm.quantity * i.cost_per_unit) as cost_wasted, sm.reason, sm.created_at
        FROM stock_movements sm
        JOIN inventory_items i ON sm.inventory_item_id = i.id
        WHERE i.cafe_id = ? AND sm.type = 'waste' ${wasteFilter} ORDER BY sm.created_at DESC`;
      const rows = db.prepare(sql).all(...wasteParams);
      if (rows.length === 0) return res.status(404).json({ error: 'No data' });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="wastage_report.csv"`);
      return res.send(formatCsv(Object.keys(rows[0]), rows));
    }
    case 'food-costing': {
      const items = db.prepare(`
        SELECT mi.id, mi.name, mi.price, mi.cost as stored_cost, c.name as category,
               r.id as recipe_id, r.yield_qty
        FROM menu_items mi
        LEFT JOIN categories c ON mi.category_id = c.id
        LEFT JOIN recipes r ON r.menu_item_id = mi.id
        WHERE mi.cafe_id = ? AND mi.available = 1
        ORDER BY c.sort_order, mi.sort_order
      `).all(cafeId);
      const rows = items.map(item => {
        let ingredientCost = null;
        let isComplete = false;
        if (item.recipe_id) {
          const ingredients = db.prepare(`
            SELECT ri.quantity, inv.cost_per_unit FROM recipe_ingredients ri
            JOIN inventory_items inv ON ri.inventory_item_id = inv.id WHERE ri.recipe_id = ?
          `).all(item.recipe_id);
          if (ingredients.length > 0) {
            let total = 0; let ok = true;
            ingredients.forEach(ing => {
              if (!ing.cost_per_unit || ing.cost_per_unit === 0) { ok = false; }
              else { const qty = item.yield_qty > 0 ? ing.quantity / item.yield_qty : ing.quantity; total += qty * ing.cost_per_unit; }
            });
            if (ok) { ingredientCost = parseFloat(total.toFixed(2)); isComplete = true; }
          }
        }
        const margin = ingredientCost !== null ? parseFloat((item.price - ingredientCost).toFixed(2)) : null;
        const costPct = ingredientCost !== null && item.price > 0 ? parseFloat((ingredientCost / item.price * 100).toFixed(2)) : null;
        return { name: item.name, category: item.category, selling_price: item.price, stored_cost: item.stored_cost, estimated_ingredient_cost: ingredientCost, estimated_margin: margin, food_cost_pct: costPct, is_complete: isComplete ? 1 : 0 };
      });
      if (rows.length === 0) return res.status(404).json({ error: 'No data' });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="food_costing.csv"`);
      return res.send(formatCsv(Object.keys(rows[0]), rows));
    }
    case 'menu-profitability': {
      const profParams = [cafeId];
      let profFilter = '';
      if (start) { profFilter += ` AND date(o.created_at) >= ?`; profParams.push(start); }
      if (end) { profFilter += ` AND date(o.created_at) <= ?`; profParams.push(end); }
      const rows = db.prepare(`
        SELECT oi.name as item_name,
               SUM(oi.qty) as qty_sold,
               ROUND(SUM(oi.line_total), 2) as net_item_sales,
               ROUND(SUM(oi.qty * mi.cost), 2) as estimated_cogs,
               ROUND(SUM(oi.line_total) - SUM(oi.qty * mi.cost), 2) as estimated_margin
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        JOIN menu_items mi ON oi.menu_item_id = mi.id
        WHERE o.cafe_id = ? AND o.status NOT IN ('voided','cancelled') ${profFilter}
        GROUP BY oi.menu_item_id, oi.name
        ORDER BY net_item_sales DESC
      `).all(...profParams);
      if (rows.length === 0) return res.status(404).json({ error: 'No data' });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="menu_profitability.csv"`);
      return res.send(formatCsv(Object.keys(rows[0]), rows));
    }
    case 'financial-dashboard': {
      const plParams = [cafeId];
      let plFilter = '';
      if (start) { plFilter += ` AND date(o.created_at) >= ?`; plParams.push(start); }
      if (end) { plFilter += ` AND date(o.created_at) <= ?`; plParams.push(end); }
      sql = `SELECT date(o.created_at) as date,
        ROUND(SUM(CASE WHEN o.status != 'voided' THEN o.total ELSE 0 END), 2) as gross_sales,
        ROUND(SUM(CASE WHEN o.status != 'voided' THEN o.discount ELSE 0 END), 2) as discounts,
        ROUND(SUM(CASE WHEN o.status != 'voided' AND o.payment_status = 'paid' THEN o.amount_paid ELSE 0 END), 2) as collected_payments,
        ROUND(SUM(CASE WHEN o.status != 'voided' AND o.payment_status != 'paid' THEN o.total ELSE 0 END), 2) as outstanding_unpaid,
        COUNT(CASE WHEN o.status NOT IN ('voided','cancelled') THEN 1 END) as completed_orders
        FROM orders o WHERE o.cafe_id = ? ${plFilter} GROUP BY date(o.created_at) ORDER BY date DESC`;
      const rows = db.prepare(sql).all(...plParams);
      if (rows.length === 0) return res.status(404).json({ error: 'No data' });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="financial_dashboard.csv"`);
      return res.send(formatCsv(Object.keys(rows[0]), rows));
    }
    case 'cash-reconciliation': {
      let crSql = 'SELECT business_date, opening_cash, cash_sales, cash_refunds, cash_expenses, expected_closing, actual_closing, variance, notes, status, created_at FROM cash_reconciliation WHERE cafe_id = ?';
      const crParams = [cafeId];
      if (start) { crSql += ' AND business_date >= ?'; crParams.push(start); }
      if (end) { crSql += ' AND business_date <= ?'; crParams.push(end); }
      crSql += ' ORDER BY business_date DESC';
      const rows = db.prepare(crSql).all(...crParams);
      if (rows.length === 0) return res.status(404).json({ error: 'No data' });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="cash_reconciliation.csv"`);
      return res.send(formatCsv(Object.keys(rows[0]), rows));
    }
    default:
      return res.status(400).json({ error: 'Invalid report type' });
  }
  const rows = db.prepare(sql).all(...params);
  if (rows.length === 0) return res.status(404).json({ error: 'No data' });
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
  res.send(formatCsv(Object.keys(rows[0]), rows));
});

// ── Wastage ──
app.post('/api/inventory/waste', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { inventory_item_id, reason } = req.body;
  const quantity = positiveQuantity(req.body.quantity);
  if (quantity === null) return res.status(400).json({ error: 'Quantity must be a number above 0' });
  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND cafe_id = ?').get(inventory_item_id, cafeId);
  if (!item) return res.status(404).json({ error: 'Item not found' });
  const wasteBranch = branchSvc.scopeFor(req).writeId;
  const { after: newStock } = await branchSvc.addStock(cafeId, wasteBranch, item.id, -quantity);
  db.prepare('INSERT INTO stock_movements (cafe_id, branch_id, inventory_item_id, type, quantity, reason) VALUES (?, ?, ?, ?, ?, ?)').run(cafeId, wasteBranch, inventory_item_id, 'waste', quantity, reason || null);
  broadcast('inventory_wasted', { cafe_id: cafeId, id: inventory_item_id, new_stock: newStock });
  res.json({ success: true, new_stock: newStock });
});

// ── Audit Log & Change History ──
app.get(['/api/audit-log', '/api/audit'], (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end, entity_type, action, search, limit } = req.query;
  let sql = 'SELECT * FROM audit_log WHERE cafe_id = ?';
  const params = [cafeId];
  if (start) { sql += ' AND date(created_at) >= ?'; params.push(start); }
  if (end) { sql += ' AND date(created_at) <= ?'; params.push(end); }
  if (entity_type && entity_type !== 'all') { sql += ' AND entity_type = ?'; params.push(entity_type); }
  if (action && action !== 'all') { sql += ' AND action = ?'; params.push(action); }
  if (search && search.trim()) {
    sql += ' AND (entity_name LIKE ? OR changes_summary LIKE ? OR actor_name LIKE ? OR action LIKE ?)';
    const term = `%${search.trim()}%`;
    params.push(term, term, term, term);
  }
  // Phase 2d (BUG-20): a bad or negative limit never breaks the page or returns everything
  const asked = Math.floor(Number(limit));
  const maxLimit = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 1000) : 300;
  sql += ` ORDER BY created_at DESC LIMIT ${maxLimit}`;
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/audit-log/entity/:type/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare('SELECT * FROM audit_log WHERE cafe_id = ? AND entity_type = ? AND entity_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(cafeId, req.params.type, req.params.id);
  res.json(rows);
});

// ── Festival Offers & Combo Engineering ──
app.get('/api/offers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare('SELECT * FROM combo_offers WHERE cafe_id = ? ORDER BY is_active DESC, id ASC').all(cafeId);
  const result = rows.map(o => {
    let items = [];
    try { items = JSON.parse(o.items_json); } catch (_) { }

    // Live update item costs & prices from verified recipes and menu
    let liveCost = 0;
    let liveNormalPrice = 0;
    const enrichedItems = (Array.isArray(items) ? items : []).map(it => {
      const targetId = it.menu_item_id || it.id || it.item_id;
      let m = targetId ? db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(targetId, cafeId) : null;
      if (!m && it.name) {
        m = db.prepare('SELECT * FROM menu_items WHERE cafe_id = ? AND LOWER(name) = LOWER(?)').get(cafeId, it.name.trim());
      }
      const rec = m ? db.prepare('SELECT id FROM recipes WHERE menu_item_id = ?').get(m.id) : null;
      let cost = Number(it.making_cost || it.cost) || 0;
      if (rec) {
        const ingCost = db.prepare(`
          SELECT SUM(ri.quantity * CASE 
            WHEN ri.unit = 'gm' AND i.unit = 'kg' THEN i.cost_per_unit / 1000
            WHEN ri.unit = 'ml' AND i.unit IN ('liter', 'liters') THEN i.cost_per_unit / 1000
            ELSE i.cost_per_unit 
          END) as c
          FROM recipe_ingredients ri JOIN inventory_items i ON ri.inventory_item_id = i.id WHERE ri.recipe_id = ?
        `).get(rec.id);
        if (ingCost && ingCost.c) cost = Math.round(ingCost.c * 100) / 100;
      } else if (m && m.cost > 0) {
        cost = m.cost;
      }
      const price = m ? m.price : (Number(it.standard_price || it.price) || 0);
      const qty = Number(it.qty) || 1;
      liveCost += (cost * qty);
      liveNormalPrice += (price * qty);
      const finalId = m ? m.id : (targetId || 0);
      return {
        id: finalId,
        menu_item_id: finalId,
        name: m ? m.name : it.name,
        standard_price: price,
        price: price,
        making_cost: cost,
        cost: cost,
        qty: qty
      };
    });

    const makingCost = liveCost > 0 ? Math.round(liveCost * 100) / 100 : (Number(o.making_cost) || 0);
    let normalPrice = Math.max(Number(o.normal_price) || 0, liveNormalPrice);
    if ((normalPrice <= o.offer_price || !normalPrice) && o.offer_price > 0) {
      if (liveNormalPrice > o.offer_price) {
        normalPrice = liveNormalPrice;
      } else {
        normalPrice = Math.round(o.offer_price * 1.35);
      }
    }
    const savings = Math.max(0, Math.round((normalPrice - o.offer_price) * 100) / 100);
    const savingsPct = Number(o.customer_savings_pct) > 0
      ? Math.round(Number(o.customer_savings_pct))
      : (normalPrice > 0 ? Math.round((savings / normalPrice) * 100) : 0);
    const grossProfit = Math.round((o.offer_price - makingCost) * 100) / 100;
    const grossMarginPct = o.offer_price > 0 ? Math.round((grossProfit / o.offer_price) * 1000) / 10 : 0;

    // Operating Overheads: LPG gas, power, disposable packaging, kitchen prep (~12% of selling price or stored)
    const overheadCost = (o.overhead_cost && Number(o.overhead_cost) > 0)
      ? Number(o.overhead_cost)
      : Math.round(Number(o.offer_price) * 0.12 * 100) / 100;
    const totalCafeCost = Math.round((makingCost + overheadCost) * 100) / 100;
    const netProfit = Math.round((o.offer_price - totalCafeCost) * 100) / 100;
    const netMarginPct = o.offer_price > 0 ? Math.round((netProfit / o.offer_price) * 1000) / 10 : 0;

    return {
      ...o,
      title: o.name,
      festival_name: o.festival_tag,
      items: enrichedItems,
      normal_price: normalPrice,
      making_cost: makingCost,
      overhead_cost: overheadCost,
      total_cafe_cost: totalCafeCost,
      customer_savings: savings,
      customer_savings_pct: savingsPct,
      cafe_gross_profit: grossProfit,
      profit_margin_pct: grossMarginPct,
      net_profit: netProfit,
      net_margin_pct: netMarginPct
    };
  });
  res.json(result);
});

// ── AI Smart Combo & Financial Margin Engineer (Hinglish / English) ──
app.post('/api/ai/create-smart-combo', async (req, res) => {
  const { prompt, actor_name } = req.body;
  if (!prompt || !prompt.trim()) {
    return res.status(400).json({ success: false, error: 'Prompt likhein (e.g. Hindi, English ya Hinglish mein)' });
  }

  try {
    const dishes = db.prepare('SELECT id, name, price, cost, veg FROM menu_items WHERE available = 1').all();
    const dishesSummary = dishes.map(d => `${d.name} (ID:${d.id}, Price:₹${d.price}, Cost:₹${d.cost})`).join(', ');

    let generatedCombo = null;

    // 1. Attempt Gemini Generation
    try {
      const apiKey = geminiService.getApiKey();
      if (apiKey && apiKey.length > 10) {
        const sysPrompt = `You are the Executive Combo & Financial Margin Engineer for ${tenantBrandName()}, an gourmet 100% pure veg cafe.
The cafe owner or cashier has given a natural language prompt in Hindi, English, or Hinglish:
"${prompt.trim()}"

Here are our actual active cafe dishes with real prices and recipe making costs:
${dishesSummary.slice(0, 3000)}

Your task:
1. Understand their intent (which dishes they want or suitable dishes for the occasion, target discount %, target profit margin, festival theme).
2. Match real dishes from the list.
3. Calculate attractive customer savings and healthy cafe gross profit (target > 50% margin).
4. Return ONLY a single raw JSON object without markdown fences, with these exact keys:
{
  "name": "Combo Name (e.g. Diwali Dhamaka Feast)",
  "category": "pizza_combo",
  "festival_tag": "diwali",
  "description": "Short mouth-watering description in Hindi/English",
  "banner_badge": "🔥 25% OFF DIWALI DEAL",
  "items": [
    { "id": 12, "name": "Exact Dish Name", "qty": 1 }
  ],
  "offer_price": 399
}`;

        const aiRaw = await geminiService.callGeminiRaw({
          prompt: sysPrompt,
          model: 'gemini-3.8-flash',
          temperature: 0.3
        });

        // Robust JSON extraction: Handle object { text } or raw string, strip fences, comments, commas
        const rawText = typeof aiRaw === 'string' ? aiRaw : (aiRaw?.text || '');
        let cleanText = rawText.trim();
        cleanText = cleanText.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
        const fBrace = cleanText.indexOf('{');
        const lBrace = cleanText.lastIndexOf('}');
        if (fBrace !== -1 && lBrace !== -1) cleanText = cleanText.substring(fBrace, lBrace + 1);
        cleanText = cleanText.replace(/,\s*([}\]])/g, '$1');

        if (cleanText) {
          generatedCombo = JSON.parse(cleanText);
        }
      }
    } catch (aiErr) {
      console.warn('Gemini smart combo generation note (using smart fallback engine):', aiErr.message);
    }

    // 2. High-Accuracy Fallback / Auto-Repair Engine (Guarantees zero invalid JSON error)
    if (!generatedCombo || !Array.isArray(generatedCombo.items) || generatedCombo.items.length === 0) {
      const lower = prompt.toLowerCase();
      const matched = [];

      const catKeywords = {
        2: ['burger'],
        3: ['pasta'],
        4: ['pizza'],
        5: ['sandwich', 'toast'],
        6: ['garlic', 'bread'],
        7: ['wrap', 'roll'],
        8: ['maggi', 'noodle'],
        9: ['fries', 'nugget', 'strip', 'bite'],
        10: ['sweet', 'brownie', 'dessert', 'cake'],
        11: ['shake'],
        12: ['coffee'],
        13: ['coffee'],
        14: ['pepsi', 'drink', 'bottle', 'soda'],
        15: ['tea', 'chai'],
        16: ['kulhad', 'chai'],
        17: ['mojito', 'mocktail']
      };

      const relevantCats = new Set();
      for (const [catId, kws] of Object.entries(catKeywords)) {
        if (kws.some(kw => lower.includes(kw))) {
          relevantCats.add(Number(catId));
        }
      }

      for (const catId of relevantCats) {
        const catDishes = dishes.filter(d => d.category_id === catId);
        let bestDish = null;
        let bestScore = -1;
        for (const d of catDishes) {
          const dLower = d.name.toLowerCase();
          let score = 0;
          if (lower.includes(dLower)) score += 10;
          const words = dLower.split(/[^a-z0-9]+/i).filter(w => w.length >= 3);
          for (const w of words) {
            if (lower.includes(w)) score += 3;
          }
          if (score > bestScore) {
            bestScore = score;
            bestDish = d;
          }
        }
        if (bestDish && bestScore > 0 && !matched.some(m => m.id === bestDish.id)) {
          matched.push({ id: bestDish.id, name: bestDish.name, qty: 1, price: bestDish.price, cost: bestDish.cost });
        }
      }

      // If no category keywords matched, check full substring against standalone dishes
      if (matched.length === 0) {
        for (const d of dishes) {
          const dLower = d.name.toLowerCase();
          if (lower.includes(dLower) || lower.split(/\s+/).some(w => w.length > 3 && dLower.includes(w))) {
            if (matched.length < 4 && !matched.some(m => m.id === d.id)) {
              matched.push({ id: d.id, name: d.name, qty: 1, price: d.price, cost: d.cost });
            }
          }
        }
      }

      if (matched.length === 0) {
        const pz = dishes.find(d => d.name.toLowerCase().includes('pizza')) || dishes[0];
        const bev = dishes.find(d => d.name.toLowerCase().includes('coffee') || d.name.toLowerCase().includes('shake')) || dishes[1];
        const side = dishes.find(d => d.name.toLowerCase().includes('garlic') || d.name.toLowerCase().includes('burger')) || dishes[2];
        if (pz) matched.push({ id: pz.id, name: pz.name, qty: 1, price: pz.price, cost: pz.cost });
        if (bev) matched.push({ id: bev.id, name: bev.name, qty: 2, price: bev.price, cost: bev.cost });
        if (side) matched.push({ id: side.id, name: side.name, qty: 1, price: side.price, cost: side.cost });
      }

      let cat = 'pizza_combo';
      if (lower.includes('bogo') || lower.includes('1+1')) cat = 'bogo';
      else if (lower.includes('family')) cat = 'family_pack';
      else if (lower.includes('snack') || lower.includes('evening') || lower.includes('chai')) cat = 'snack_combo';
      else if (lower.includes('shake') || lower.includes('mojito') || lower.includes('chiller')) cat = 'beverage_combo';
      else if (lower.includes('diwali')) cat = 'diwali';

      const priceMatch = prompt.match(/(?:rs\.?|₹|\b)(\d{2,4})\b/i);
      const normalSum = matched.reduce((s, it) => s + (it.price * (it.qty || 1)), 0);
      let op = priceMatch ? parseInt(priceMatch[1], 10) : Math.round(normalSum * 0.75);
      if (op >= normalSum) op = Math.round(normalSum * 0.8);

      const titleWords = prompt.slice(0, 35).replace(/[^\w\s\u0900-\u097F]/gi, '').trim();
      generatedCombo = {
        name: titleWords ? `${tenantBrandName()} Special: ${titleWords}` : `${tenantBrandName()} Super Value Feast`,
        category: cat,
        festival_tag: lower.includes('diwali') ? 'diwali' : (lower.includes('holi') ? 'holi' : 'special'),
        description: `Handcrafted gourmet combo featuring ${matched.map(m => m.name).join(' + ')}.${currentBusinessIsPureVeg() ? ' 100% Pure Vegetarian deliciousness!' : ''}`,
        banner_badge: `🔥 ${Math.round(((normalSum - op) / normalSum) * 100)}% OFF COMBO DEAL`,
        items: matched,
        offer_price: op
      };
    }

    // 3. Reconcile with real DB menu records to guarantee exact pricing & margin
    const finalizedItems = [];
    let realNormalPrice = 0;
    let realMakingCost = 0;

    for (const it of generatedCombo.items) {
      const realDish = dishes.find(d => d.id === it.id || d.name.toLowerCase() === (it.name || '').toLowerCase()) ||
        dishes.find(d => d.name.toLowerCase().includes((it.name || '').toLowerCase())) ||
        dishes[0];
      const qty = parseInt(it.qty, 10) || 1;
      finalizedItems.push({
        id: realDish.id,
        name: realDish.name,
        qty,
        standard_price: realDish.price,
        making_cost: realDish.cost
      });
      realNormalPrice += realDish.price * qty;
      realMakingCost += realDish.cost * qty;
    }

    let finalOfferPrice = Number(generatedCombo.offer_price) || Math.round(realNormalPrice * 0.75);
    if (finalOfferPrice >= realNormalPrice) finalOfferPrice = Math.round(realNormalPrice * 0.8);
    if (finalOfferPrice <= realMakingCost) finalOfferPrice = Math.round(realMakingCost * 1.35);

    const savings = Math.max(0, realNormalPrice - finalOfferPrice);
    const savingsPct = realNormalPrice > 0 ? parseFloat(((savings / realNormalPrice) * 100).toFixed(1)) : 0;
    const grossProfit = Math.round((finalOfferPrice - realMakingCost) * 100) / 100;
    const marginPct = finalOfferPrice > 0 ? parseFloat(((grossProfit / finalOfferPrice) * 100).toFixed(1)) : 0;

    const overheadCost = Math.round(finalOfferPrice * 0.12 * 100) / 100;
    const totalCost = Math.round((realMakingCost + overheadCost) * 100) / 100;
    const netProfit = Math.round((finalOfferPrice - totalCost) * 100) / 100;
    const netMarginPct = finalOfferPrice > 0 ? parseFloat(((netProfit / finalOfferPrice) * 100).toFixed(1)) : 0;

    const uniqueCode = 'COMBO-' + Math.random().toString(36).substring(2, 7).toUpperCase();

    // If preview_only is requested (e.g. from Offer Modal AI Auto-Fill)
    if (req.body.preview_only || req.body.auto_insert === false) {
      return res.json({
        success: true,
        preview_only: true,
        message: `✨ AI parsed combo details successfully for: "${generatedCombo.name}"`,
        combo: {
          name: generatedCombo.name || 'Gourmet Special Combo',
          category: generatedCombo.category || 'pizza_combo',
          festival_tag: generatedCombo.festival_tag || 'special',
          description: generatedCombo.description || '',
          banner_badge: generatedCombo.banner_badge || `🔥 ${savingsPct}% OFF DEAL`,
          items: finalizedItems,
          normal_price: realNormalPrice,
          offer_price: finalOfferPrice,
          making_cost: realMakingCost,
          customer_savings: savings,
          customer_savings_pct: savingsPct,
          cafe_gross_profit: grossProfit,
          profit_margin_pct: marginPct,
          overhead_cost: overheadCost,
          total_cafe_cost: totalCost,
          net_profit: netProfit,
          net_margin_pct: netMarginPct
        }
      });
    }

    // 4. Atomic Insert into combo_offers
    const insertRes = db.prepare(`
      INSERT INTO combo_offers (
        code, name, category, festival_tag, description,
        items_json, normal_price, offer_price, making_cost,
        customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct,
        overhead_cost, total_cafe_cost, net_profit, net_margin_pct,
        banner_badge, is_active
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, 1
      )
    `).run(
      uniqueCode,
      generatedCombo.name || 'Gourmet Special Combo',
      generatedCombo.category || 'pizza_combo',
      generatedCombo.festival_tag || 'special',
      generatedCombo.description || '',
      JSON.stringify(finalizedItems),
      realNormalPrice,
      finalOfferPrice,
      realMakingCost,
      savings,
      savingsPct,
      grossProfit,
      marginPct,
      overheadCost,
      totalCost,
      netProfit,
      netMarginPct,
      generatedCombo.banner_badge || `🔥 ${savingsPct}% OFF DEAL`
    );

    auditLog(null, actor_name || 'Admin', 'ai_create_combo', 'combo_offers', insertRes.lastInsertRowid, null, { prompt, name: generatedCombo.name }, `Created AI Combo: "${generatedCombo.name}" at ₹${finalOfferPrice} (Margin: ${marginPct}%)`);
    broadcast('offers_updated', { id: insertRes.lastInsertRowid });

    const insertedRecord = db.prepare('SELECT * FROM combo_offers WHERE id = ?').get(insertRes.lastInsertRowid);
    res.json({
      success: true,
      message: `🎉 Combo "${insertedRecord.name}" safalta se generate & live activate ho gaya!`,
      combo: insertedRecord
    });
  } catch (err) {
    console.error('create-smart-combo fatal error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── MASTER MULTI-COMBO AI PROMPT GENERATOR ──
app.get('/api/ai/master-combos-prompt', (req, res) => {
  try {
    const dishes = db.prepare(`
      SELECT m.id, m.name, m.price, m.cost, c.name as category_name
      FROM menu_items m
      LEFT JOIN categories c ON m.category_id = c.id
      WHERE m.available = 1
      ORDER BY c.name, m.name
    `).all();

    // Example items come from this business's own menu (never another business's dishes).
    const exampleItems = dishes.slice(0, 3).map(d => d.name);
    while (exampleItems.length < 2) exampleItems.push(`Dish ${exampleItems.length + 1} from the menu`);
    const dishesFormatted = dishes.map(d => `- ${d.name} [Category: ${d.category_name || 'Dish'}, Selling Price: ₹${d.price}, Recipe Cost: ₹${d.cost}]`).join('\n');

    const promptText = `Act as the Chief Culinary & Commercial Profitability Officer for ${tenantBrandName()}.

Below is our entire active menu catalog with current selling prices (MRP) and verified recipe food costs:
==============================
${dishesFormatted}
==============================

TASK:
Design 5 to 8 HIGH-MARGIN, HIGH-VALUE FESTIVAL & REGULAR COMBO PACKS that customers cannot resist.
Categories to cover:
1. BOGO 1+1 Free Deals (e.g. Buy Burger get Fries & Drink free, or Pizza + Shake)
2. 3-in-1 Pizza Trio / Feast Packs
3. Family / Group Feast Combo
4. Evening Snack & Beverage Combo
5. Chiller / Shake Refreshment Duo
6. Festival Specials (Diwali / New Year / Weekend Dhamaka)

FINANCIAL & MARGIN ENGINEERING RULES:
- Discount: Offer price should be 20% to 35% lower than normal MRP to make it irresistible.
- Cafe Profitability: The Offer Price MUST maintain at least 48% to 65% gross profit margin over the total raw making cost!
- ${businessProfile.dietRule(getBusinessProfile())}

OUTPUT FORMAT INSTRUCTION:
Return ONLY a valid JSON Array of objects (no markdown, no markdown backticks, no comments, no surrounding text).
Use this exact JSON schema for each item:
[
  {
    "name": "Combo title",
    "category": "bogo",
    "festival_tag": "All Days",
    "banner_badge": "🔥 BUY 1 GET 1 FREE",
    "description": "Short description using only dishes from the menu above",
    "items": [
${exampleItems.map(n => `      { "name": ${JSON.stringify(n)}, "qty": 1 }`).join(',\n')}
    ],
    "offer_price": 179
  }
]`;

    res.json({
      success: true,
      prompt: promptText,
      total_dishes: dishes.length
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});





// ── BULK MULTI-COMBO IMPORTER (ZERO JSON ERROR GUARANTEE) ──
app.post('/api/ai/bulk-import-combos', (req, res) => {
  try {
    let combos = req.body.combos;
    const actor_name = req.body.actor_name || 'Admin';

    if (!combos && req.body.json_text) {
      let raw = req.body.json_text.trim();
      raw = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
      const firstBracket = raw.indexOf('[');
      const lastBracket = raw.lastIndexOf(']');
      if (firstBracket !== -1 && lastBracket !== -1) {
        raw = raw.substring(firstBracket, lastBracket + 1);
      }
      raw = raw.replace(/,\s*([}\]])/g, '$1');
      try {
        combos = JSON.parse(raw);
      } catch (parseErr) {
        return res.status(400).json({ success: false, error: 'Invalid JSON array: ' + parseErr.message });
      }
    }

    if (!Array.isArray(combos) || combos.length === 0) {
      return res.status(400).json({ success: false, error: 'Combos must be a non-empty array' });
    }

    const allDishes = db.prepare('SELECT id, name, price, cost FROM menu_items WHERE available = 1').all();
    const importedList = [];

    const insertStmt = db.prepare(`
      INSERT INTO combo_offers (
        code, name, category, festival_tag, description,
        items_json, normal_price, offer_price, making_cost,
        customer_savings, customer_savings_pct, cafe_gross_profit, profit_margin_pct,
        overhead_cost, total_cafe_cost, net_profit, net_margin_pct,
        banner_badge, is_active
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, 1
      )
    `);

    const transaction = db.transaction((list) => {
      for (const c of list) {
        if (!c.name) continue;
        const finalizedItems = [];
        let realNormalPrice = 0;
        let realMakingCost = 0;

        const rawItems = Array.isArray(c.items) ? c.items : [];
        for (const it of rawItems) {
          const itName = (it.name || '').trim().toLowerCase();
          const realDish = allDishes.find(d => d.id === it.id || d.name.toLowerCase() === itName) ||
            allDishes.find(d => d.name.toLowerCase().includes(itName)) ||
            allDishes.find(d => itName.includes(d.name.toLowerCase())) ||
            allDishes[0];

          const qty = parseInt(it.qty, 10) || 1;
          finalizedItems.push({
            id: realDish.id,
            name: realDish.name,
            qty,
            standard_price: realDish.price,
            making_cost: realDish.cost
          });
          realNormalPrice += realDish.price * qty;
          realMakingCost += realDish.cost * qty;
        }

        if (finalizedItems.length === 0) {
          finalizedItems.push({
            id: allDishes[0].id,
            name: allDishes[0].name,
            qty: 1,
            standard_price: allDishes[0].price,
            making_cost: allDishes[0].cost
          });
          realNormalPrice += allDishes[0].price;
          realMakingCost += allDishes[0].cost;
        }

        let finalOfferPrice = Number(c.offer_price) || Math.round(realNormalPrice * 0.75);
        if (finalOfferPrice >= realNormalPrice) finalOfferPrice = Math.round(realNormalPrice * 0.8);
        if (finalOfferPrice <= realMakingCost) finalOfferPrice = Math.round(realMakingCost * 1.35);

        const savings = Math.max(0, realNormalPrice - finalOfferPrice);
        const savingsPct = realNormalPrice > 0 ? parseFloat(((savings / realNormalPrice) * 100).toFixed(1)) : 0;
        const grossProfit = Math.round((finalOfferPrice - realMakingCost) * 100) / 100;
        const marginPct = finalOfferPrice > 0 ? parseFloat(((grossProfit / finalOfferPrice) * 100).toFixed(1)) : 0;

        const overheadCost = Math.round(finalOfferPrice * 0.12 * 100) / 100;
        const totalCost = Math.round((realMakingCost + overheadCost) * 100) / 100;
        const netProfit = Math.round((finalOfferPrice - totalCost) * 100) / 100;
        const netMarginPct = finalOfferPrice > 0 ? parseFloat(((netProfit / finalOfferPrice) * 100).toFixed(1)) : 0;
        const uniqueCode = 'COMBO-' + Math.random().toString(36).substring(2, 7).toUpperCase();

        const info = insertStmt.run(
          uniqueCode,
          c.name.trim(),
          c.category || 'pizza_combo',
          c.festival_tag || 'Special Offer',
          c.description || `Special combo deal with ${finalizedItems.map(i => i.name).join(' + ')}.`,
          JSON.stringify(finalizedItems),
          realNormalPrice,
          finalOfferPrice,
          realMakingCost,
          savings,
          savingsPct,
          grossProfit,
          marginPct,
          overheadCost,
          totalCost,
          netProfit,
          netMarginPct,
          c.banner_badge || `🔥 ${savingsPct}% OFF DEAL`
        );

        importedList.push({
          id: info.lastInsertRowid,
          name: c.name,
          offer_price: finalOfferPrice,
          margin_pct: marginPct
        });
      }
    });

    transaction(combos);

    auditLog(null, actor_name, 'bulk_import_combos', 'combo_offers', null, null, { count: importedList.length }, `Bulk imported ${importedList.length} combo deals successfully`);
    broadcast('offers_updated', { bulk_count: importedList.length });

    res.json({
      success: true,
      message: `🎉 Safalta se ${importedList.length} naye combos database mein import & live activate ho gaye!`,
      imported: importedList
    });
  } catch (err) {
    console.error('bulk-import-combos error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── DIRECT GOOGLE GEMINI AI THEME GENERATOR (ZERO JSON ERROR GUARANTEE) ──
app.post('/api/ai/generate-theme', async (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { prompt, actor_name } = req.body;
  if (!prompt || !prompt.trim()) {
    return res.status(400).json({ success: false, error: 'Theme concept prompt likhein (e.g. Hindi, English ya Hinglish mein)' });
  }

  try {
    let generatedTheme = null;
    let customCSS = '';
    let source = 'smart_template_builder';

    // 1. Try Direct Google Gemini Generation
    try {
      const apiKey = geminiService.getApiKey(cafeId);
      if (apiKey && apiKey.length > 10) {
        const sysPrompt = `You are the Lead Digital Brand Architect for ${tenantBrandName()}.
Generate a complete, production-ready Theme Bundle for ${tenantBrandName()} Digital Menu conforming strictly to FoodFlow Theme Schema v2.
User Request / Concept: "${prompt.trim()}"

Rules:
1. Must use EXACT image placeholders: {{HERO_BG}}, {{LOGO}}, {{CIRCLE_PIZZA}}, {{CIRCLE_BURGER}}, {{CIRCLE_SHAKE}}, {{CIRCLE_COFFEE}}, {{CIRCLE_SANDWICH}}, {{CIRCLE_PASTA}}, {{BANNER_COMBOS}}.
2. Root keys must include: name, version ("2.0.0"), author, description, palette (bg_dark, bg_mid, bg_light, accent, gold, text_light, text_muted, card_bg, card_border), typography, header, hero, logo, circle_foods (items array of 6 items with pos_top_pct 16, 38, 60 to prevent bottom clipping), menu_tiles, icons, banners, animations, responsive, footer.
3. Return ONLY a single raw JSON object with keys:
{
  "theme_json": { ... complete valid Theme JSON ... },
  "custom_css": "/* valid scoped CSS for body[class*='theme-'] or .digital-menu */"
}`;

        const aiRaw = await geminiService.callGeminiRaw({
          cafeId,
          prompt: sysPrompt,
          model: 'gemini-3.8-flash',
          temperature: 0.4
        });

        const rawText = typeof aiRaw === 'string' ? aiRaw : (aiRaw?.text || '');
        let cleanText = rawText.trim();
        cleanText = cleanText.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
        const fBrace = cleanText.indexOf('{');
        const lBrace = cleanText.lastIndexOf('}');
        if (fBrace !== -1 && lBrace !== -1) cleanText = cleanText.substring(fBrace, lBrace + 1);
        cleanText = cleanText.replace(/,\s*([}\]])/g, '$1');

        if (cleanText) {
          const parsed = JSON.parse(cleanText);
          if (parsed.theme_json) {
            generatedTheme = parsed.theme_json;
            customCSS = parsed.custom_css || '';
            source = 'gemini_ai';
          } else if (parsed.name && parsed.palette) {
            generatedTheme = parsed;
            source = 'gemini_ai';
          }
        }
      }
    } catch (aiErr) {
      console.warn('Gemini theme generation note (using smart template fallback):', aiErr.message);
    }

    // 2. High-Accuracy Fallback Engine (Guarantees zero invalid JSON error)
    if (!generatedTheme || !generatedTheme.palette) {
      const pLower = prompt.toLowerCase();
      let themeName = `${tenantBrandName()} Signature Theme`;
      let bgDark = '#07170e';
      let bgMid = '#0d2918';
      let bgLight = '#143a22';
      let accent = '#f5c842';
      let gold = '#fbbf24';

      if (pLower.includes('diwali') || pLower.includes('festival') || pLower.includes('deepavali') || pLower.includes('gold')) {
        themeName = 'Royal Diwali Emerald & 24K Gold';
        bgDark = '#06170d';
        bgMid = '#0e2b1a';
        bgLight = '#164328';
        accent = '#f5c842';
        gold = '#ffe69a';
      } else if (pLower.includes('coffee') || pLower.includes('wood') || pLower.includes('vintage') || pLower.includes('italian') || pLower.includes('brown')) {
        themeName = 'Vintage Tuscan Oak & Espresso Heritage';
        bgDark = '#1a0f0a';
        bgMid = '#2c1810';
        bgLight = '#3e2417';
        accent = '#e28743';
        gold = '#f7d08a';
      } else if (pLower.includes('neon') || pLower.includes('cyber') || pLower.includes('midnight') || pLower.includes('blue')) {
        themeName = 'Midnight Cyberpunk & Electric Sapphire';
        bgDark = '#050b14';
        bgMid = '#0a192f';
        bgLight = '#172a45';
        accent = '#00f2fe';
        gold = '#4facfe';
      } else if (pLower.includes('holi') || pLower.includes('color') || pLower.includes('vibrant')) {
        themeName = 'Rangotsav Vibrant Colors of Joy';
        bgDark = '#1a0a1a';
        bgMid = '#2d112d';
        bgLight = '#421a42';
        accent = '#f43f5e';
        gold = '#fbbf24';
      } else if (pLower.includes('winter') || pLower.includes('frost') || pLower.includes('snow') || pLower.includes('christmas')) {
        themeName = 'Winter Frost & Golden Cinnamon';
        bgDark = '#0a1520';
        bgMid = '#112233';
        bgLight = '#1b344d';
        accent = '#38bdf8';
        gold = '#f5c842';
      }

      generatedTheme = {
        "$schema": "https://townsidecafe.in/schemas/theme-v2.json",
        "name": themeName,
        "version": "2.0.0",
        "author": actor_name || "FoodFlow Creative Studio",
        "description": `Custom AI-crafted atmosphere generated from prompt: "${prompt.trim()}"`,
        "palette": {
          "bg_dark": bgDark,
          "bg_mid": bgMid,
          "bg_light": bgLight,
          "accent": accent,
          "accent_glow": "rgba(245, 200, 66, 0.4)",
          "gold": gold,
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
          "ticker_text": `Welcome to ${tenantBrandName()} — ${themeName} Live Specials!`,
          "ticker_bg": "linear-gradient(90deg, #0A2114, #153e26 50%, #0A2114)",
          "ticker_color": "#FFE69A"
        },
        "hero": {
          "background_image": "{{HERO_BG}}",
          "overlay_gradient": "radial-gradient(circle at 50% 45%, rgba(245,200,66,0.18) 0%, rgba(13,41,24,0.65) 60%, rgba(7,23,14,0.95) 100%)",
          "height_desktop": "540px",
          "height_mobile": "420px",
          "headline": tenantBrandName(),
          // The business's own details (these used to be Townside's for every business).
          "tagline": [getCafeSettings(getActiveCafeId('townside')).cafe_tagline, getCafeSettings(getActiveCafeId('townside')).cafe_food_type].filter(Boolean).join(' | '),
          "address_badge": getCafeSettings(getActiveCafeId('townside')).cafe_address || '',
          "call_phone": String(getCafeSettings(getActiveCafeId('townside')).cafe_phone || '').replace(/\D/g, '').slice(-10),
          "insta_handle": getCafeSettings(getActiveCafeId('townside')).instagram_handle || (getActiveCafeId('townside') === 'townside' ? '@townsidecafe' : '')
        },
        "logo": {
          "image": "{{LOGO}}",
          "width": "140px",
          "height": "140px",
          "border_color": accent,
          "border_width": "3px",
          "border_style": "solid",
          "border_radius": "50%",
          "box_shadow": `0 0 28px ${accent}66`,
          "animation": "pulse 4s ease-in-out infinite"
        },
        "circle_foods": {
          "border_color": accent,
          "border_width": "2.5px",
          "glow_color": "rgba(245, 200, 66, 0.5)",
          "glow_blur": "22px",
          "shadow": "0 14px 28px rgba(0,0,0,0.6)",
          "hover_scale": 1.08,
          "items": [
            { "id": "pizza", "label": "PIZZA", "image": "{{CIRCLE_PIZZA}}", "width": "110px", "height": "110px", "pos_left_pct": 14, "pos_top_pct": 16, "rotation_deg": -12 },
            { "id": "burger", "label": "BURGER", "image": "{{CIRCLE_BURGER}}", "width": "110px", "height": "110px", "pos_left_pct": 18, "pos_top_pct": 38, "rotation_deg": 8 },
            { "id": "shake", "label": "SHAKE", "image": "{{CIRCLE_SHAKE}}", "width": "100px", "height": "100px", "pos_left_pct": 28, "pos_top_pct": 60, "rotation_deg": -6 },
            { "id": "coffee", "label": "COFFEE", "image": "{{CIRCLE_COFFEE}}", "width": "110px", "height": "110px", "pos_left_pct": 84, "pos_top_pct": 16, "rotation_deg": 12 },
            { "id": "sandwich", "label": "SANDWICH", "image": "{{CIRCLE_SANDWICH}}", "width": "110px", "height": "110px", "pos_left_pct": 80, "pos_top_pct": 38, "rotation_deg": -10 },
            { "id": "pasta", "label": "PASTA", "image": "{{CIRCLE_PASTA}}", "width": "100px", "height": "100px", "pos_left_pct": 68, "pos_top_pct": 60, "rotation_deg": 7 }
          ]
        },
        "menu_tiles": {
          "card_bg": "rgba(13, 41, 24, 0.72)",
          "card_border": `1px solid ${accent}44`,
          "card_border_radius": "14px",
          "card_padding": "14px",
          "card_shadow": "0 8px 24px rgba(0, 0, 0, 0.4)",
          "hover_lift": "-4px",
          "hover_glow": `0 12px 30px ${accent}33`,
          "image_width": "100%",
          "image_height": "150px",
          "image_fit": "cover",
          "image_position": "center",
          "image_border_radius": "10px",
          "title_color": "#fdf8ee",
          "title_size": "1.05rem",
          "price_color": accent,
          "price_size": "1.1rem",
          "desc_color": "#a3b899",
          "badge_veg_color": "#22c55e",
          "badge_offer_bg": `linear-gradient(135deg, ${accent}, #bd8d26)`
        },
        "icons": {
          "ring_color": accent,
          "ring_width": "2px",
          "ring_glow": `0 0 12px ${accent}55`,
          "ring_size": "48px",
          "svg_fill": "none",
          "svg_stroke": accent,
          "svg_stroke_width": 2
        },
        "banners": {
          "aspect_ratio": "3.4:1",
          "height_desktop": "220px",
          "height_mobile": "140px",
          "border_radius": "16px",
          "overlay_darkness": 0.4,
          "border": `1px solid ${accent}4d`
        },
        "animations": {
          "enabled": true,
          "floating_food_motion": "floatSoft 6s ease-in-out infinite",
          "card_enter_transition": "all 0.3s cubic-bezier(0.16, 1, 0.3, 1)",
          "glow_pulse_duration": "3s",
          "particles_type": "stars",
          "particles_count": 45,
          "particles_color": accent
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
          "border_top": `1px solid ${accent}2e`,
          "text_color": "#a3b899",
          "social_accent": accent
        }
      };

      if (!customCSS) {
        customCSS = `/* Scoped Custom CSS for ${themeName} */
body[class*="theme-"] .item-card:hover {
  border-color: ${accent} !important;
  transform: translateY(-4px);
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.6) !important;
}`;
      }
    }

    res.json({
      success: true,
      source,
      theme_json: generatedTheme,
      custom_css: customCSS,
      message: `Theme "${generatedTheme.name}" successfully generated!`
    });
  } catch (err) {
    console.error('generate-theme error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/offers', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const offerName = req.body.name || req.body.title;
  const festivalTag = req.body.festival_tag || req.body.festival_name;
  let items = req.body.items;
  if (!Array.isArray(items)) {
    try {
      items = typeof req.body.items_json === 'string' ? JSON.parse(req.body.items_json) : (req.body.items_json || []);
    } catch (_) { items = []; }
  }

  const { code, category, description, offer_price, banner_badge, actor_id, actor_name } = req.body;
  if (!offerName || !offer_price) {
    return res.status(400).json({ error: 'Offer name and selling price are required' });
  }

  let normalPrice = req.body.normal_price !== undefined ? Number(req.body.normal_price) : 0;
  let makingCost = req.body.making_cost !== undefined ? Number(req.body.making_cost) : 0;

  if (normalPrice === 0 && Array.isArray(items)) {
    normalPrice = items.reduce((s, it) => s + (Number(it.standard_price || it.price || 0) * (it.qty || 1)), 0);
  }
  if (makingCost === 0 && Array.isArray(items)) {
    makingCost = Math.round(items.reduce((s, it) => s + (Number(it.making_cost || it.cost || 0) * (it.qty || 1)), 0) * 100) / 100;
  }

  const op = Number(offer_price);
  const overheadCost = req.body.overhead_cost !== undefined ? Number(req.body.overhead_cost) : Math.round(op * 0.12 * 100) / 100;
  const totalCost = req.body.total_cafe_cost !== undefined ? Number(req.body.total_cafe_cost) : Math.round((makingCost + overheadCost) * 100) / 100;
  const netProfit = req.body.net_profit !== undefined ? Number(req.body.net_profit) : Math.round((op - totalCost) * 100) / 100;
  const netMarginPct = req.body.net_margin_pct !== undefined ? Number(req.body.net_margin_pct) : (op > 0 ? parseFloat(((netProfit / op) * 100).toFixed(1)) : 0);

  const savings = Math.max(0, normalPrice - op);
  const savingsPct = normalPrice > 0 ? Math.round((savings / normalPrice) * 1000) / 10 : 0;
  const profit = Math.round((op - makingCost) * 100) / 100;
  const marginPct = op > 0 ? Math.round((profit / op) * 1000) / 10 : 0;
  const genCode = code && code.trim() ? code.trim().toUpperCase() : ('OFFER-' + Date.now().toString().slice(-4));

  const info = db.prepare(`
    INSERT INTO combo_offers (
      cafe_id, name, code, category, festival_tag, description, items_json,
      normal_price, offer_price, making_cost, customer_savings,
      customer_savings_pct, cafe_gross_profit, profit_margin_pct,
      banner_badge, overhead_cost, total_cafe_cost, net_profit, net_margin_pct, is_active, image
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    cafeId, offerName.trim(), genCode, category || 'diwali', festivalTag || '🪔 Special Offer',
    description || null, JSON.stringify(items || []),
    normalPrice, op, makingCost, savings, savingsPct, profit, marginPct,
    banner_badge || '🔥 SPECIAL OFFER', overheadCost, totalCost, netProfit, netMarginPct,
    req.body.image || null
  );

  auditLog(actor_id, actor_name, 'create_offer', 'combo_offer', info.lastInsertRowid, null, req.body, `Created offer "${offerName}" @ ₹${offer_price} (Making Cost: ₹${makingCost}, Profit: ₹${profit}, Margin: ${marginPct}%)`, offerName);
  broadcast('offers_updated', { cafe_id: cafeId, id: info.lastInsertRowid });
  res.json({ id: info.lastInsertRowid, cafe_id: cafeId, success: true, profit, margin_pct: marginPct });
});

// ── Bulk Price Adjustment for All Combos & Margin Engineering (With Item Filter) ──
app.post('/api/offers/bulk-price', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { type, value, category, item_filter, actor_name } = req.body;
    const numVal = Number(value);
    if (isNaN(numVal) || numVal === 0) {
      return res.status(400).json({ error: 'Valid adjustment value is required' });
    }

    let query = 'SELECT * FROM combo_offers WHERE cafe_id = ?';
    let params = [cafeId];
    if (category && category !== 'all') {
      query += ' AND category = ?';
      params.push(category);
    }
    let combos = db.prepare(query).all(...params);

    // Targeted filtering by Dish / Item name inside the combo
    if (item_filter && item_filter.trim()) {
      const f = item_filter.trim().toLowerCase();
      combos = combos.filter(c => (c.name || '').toLowerCase().includes(f) || (c.items_json || '').toLowerCase().includes(f));
    }

    if (!combos || combos.length === 0) {
      return res.status(404).json({ error: `Koi combo nahi mila${item_filter ? ' jisme "' + item_filter + '" ho' : ''}` });
    }

    const updateStmt = db.prepare(`
      UPDATE combo_offers SET
        normal_price = ?,
        offer_price = ?,
        customer_savings = ?,
        customer_savings_pct = ?,
        overhead_cost = ?,
        total_cafe_cost = ?,
        net_profit = ?,
        net_margin_pct = ?,
        cafe_gross_profit = ?,
        profit_margin_pct = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    let updatedCount = 0;
    const updateMany = db.transaction((list) => {
      for (const c of list) {
        let newPrice = c.offer_price;
        let effectiveMRP = Number(c.normal_price) || c.offer_price;
        try {
          const items = typeof c.items_json === 'string' ? JSON.parse(c.items_json) : (c.items_json || []);
          if (items.length > 0) {
            let calcTotal = 0;
            for (const it of items) {
              const mi = db.prepare('SELECT price FROM menu_items WHERE id = ?').get(it.id || it.menu_item_id);
              calcTotal += (mi ? mi.price : (it.standard_price || it.price || 0)) * (it.qty || 1);
            }
            if (calcTotal > 0 && (!effectiveMRP || calcTotal > effectiveMRP)) effectiveMRP = calcTotal;
          }
        } catch (_) { }

        const isOffDiscount = (type === 'set_off_pct' || type === 'set_discount_pct' || type === 'discount' || (type === 'percentage' && numVal < 0));
        let offPct = 0;
        if (isOffDiscount) {
          offPct = Math.min(95, Math.max(1, Math.round(Math.abs(numVal))));
          newPrice = Math.max(1, Math.round(effectiveMRP * (1 - offPct / 100)));
        } else if (type === 'percentage') {
          newPrice = Math.round(c.offer_price * (1 + numVal / 100));
        } else {
          newPrice = Math.round(c.offer_price + numVal);
        }
        if (newPrice < 1) newPrice = 1;

        const normalPrice = effectiveMRP;
        const makingCost = Number(c.making_cost) || 0;
        const overheadCost = Math.round(newPrice * 0.12 * 100) / 100;
        const totalCafeCost = Math.round((makingCost + overheadCost) * 100) / 100;
        const netProfit = Math.round((newPrice - totalCafeCost) * 100) / 100;
        const netMarginPct = newPrice > 0 ? Math.round((netProfit / newPrice) * 1000) / 10 : 0;
        const customerSavings = Math.max(0, normalPrice - newPrice);
        const customerSavingsPct = isOffDiscount
          ? offPct
          : (normalPrice > 0 ? Math.round((customerSavings / normalPrice) * 100) : 0);
        const cafeGrossProfit = Math.round((newPrice - makingCost) * 100) / 100;
        const profitMarginPct = newPrice > 0 ? Math.round((cafeGrossProfit / newPrice) * 1000) / 10 : 0;

        updateStmt.run(
          normalPrice,
          newPrice,
          customerSavings,
          customerSavingsPct,
          overheadCost,
          totalCafeCost,
          netProfit,
          netMarginPct,
          cafeGrossProfit,
          profitMarginPct,
          c.id
        );
        updatedCount++;
      }
    });

    updateMany(combos);
    const sign = numVal > 0 ? '+' : '';
    const formattedDiff = (type === 'set_off_pct' || type === 'set_discount_pct' || type === 'discount')
      ? (Math.abs(numVal) + '% OFF')
      : (type === 'percentage' ? (sign + numVal + '%') : (sign + '₹' + numVal));
    const filterNotice = item_filter ? ` (Filtered by: "${item_filter}")` : '';
    const catNotice = (category && category !== 'all') ? ` in category "${category}"` : '';
    auditLog(null, actor_name || 'Admin', 'bulk_price_adjust', 'combo_offers', null, null, { type, value: numVal, item_filter, category, count: updatedCount }, `Bulk adjusted ${updatedCount} combo prices by ${formattedDiff}${filterNotice}${catNotice}`);
    broadcast('offers_updated', { count: updatedCount, action: 'bulk_price_adjust' });

    res.json({
      success: true,
      count: updatedCount,
      message: `${updatedCount} combos${catNotice}${filterNotice} par ${formattedDiff} apply ho gaya hai! Digital menu aur POS live sync.`
    });
  } catch (err) {
    console.error('bulk-price error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── Batch Set Category-Wise Target OFF % across multiple / individual categories ──
app.post('/api/offers/category-discounts', (req, res) => {
  try {
    const { discounts, actor_name = 'Owner' } = req.body;
    if (!Array.isArray(discounts) || discounts.length === 0) {
      return res.status(400).json({ error: 'discounts array is required' });
    }

    const updateStmt = db.prepare(`
      UPDATE combo_offers SET
        normal_price = ?,
        offer_price = ?,
        customer_savings = ?,
        customer_savings_pct = ?,
        overhead_cost = ?,
        total_cafe_cost = ?,
        net_profit = ?,
        net_margin_pct = ?,
        cafe_gross_profit = ?,
        profit_margin_pct = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    let totalUpdated = 0;
    const catUpdatedList = [];

    const applyBatch = db.transaction((list) => {
      for (const item of list) {
        const cat = item.category;
        const offPct = Math.min(95, Math.max(1, Math.round(Number(item.discount_pct || item.off_pct) || 0)));
        if (!cat || offPct <= 0) continue;

        let query = 'SELECT * FROM combo_offers';
        let params = [];
        if (cat !== 'all') {
          query += ' WHERE category = ?';
          params.push(cat);
        }
        const combos = db.prepare(query).all(...params);

        for (const c of combos) {
          let effectiveMRP = Math.max(Number(c.normal_price) || 0, c.offer_price);
          try {
            const cItems = typeof c.items_json === 'string' ? JSON.parse(c.items_json) : (c.items_json || []);
            if (cItems.length > 0) {
              let calcTotal = 0;
              for (const it of cItems) {
                const mi = db.prepare('SELECT price FROM menu_items WHERE id = ?').get(it.id || it.menu_item_id);
                calcTotal += (mi ? mi.price : (it.standard_price || it.price || 0)) * (it.qty || 1);
              }
              if (calcTotal > 0 && calcTotal > effectiveMRP) effectiveMRP = calcTotal;
            }
          } catch (_) { }

          let newPrice = Math.max(1, Math.round(effectiveMRP * (1 - offPct / 100)));

          const normalPrice = effectiveMRP;
          const customerSavings = Math.max(0, normalPrice - newPrice);
          const customerSavingsPct = Math.round(offPct);
          const makingCost = Number(c.making_cost) || 0;
          const overheadCost = Math.round(newPrice * 0.12 * 100) / 100;
          const totalCafeCost = Math.round((makingCost + overheadCost) * 100) / 100;
          const netProfit = Math.round((newPrice - totalCafeCost) * 100) / 100;
          const netMarginPct = newPrice > 0 ? Math.round((netProfit / newPrice) * 1000) / 10 : 0;
          const cafeGrossProfit = Math.round((newPrice - makingCost) * 100) / 100;
          const profitMarginPct = newPrice > 0 ? Math.round((cafeGrossProfit / newPrice) * 1000) / 10 : 0;

          updateStmt.run(
            normalPrice,
            newPrice,
            customerSavings,
            customerSavingsPct,
            overheadCost,
            totalCafeCost,
            netProfit,
            netMarginPct,
            cafeGrossProfit,
            profitMarginPct,
            c.id
          );
          totalUpdated++;
        }
        catUpdatedList.push({ category: cat, combos_count: combos.length, discount_pct: offPct });
      }
    });

    applyBatch(discounts);

    broadcast('offers_updated', {
      batch: true,
      category_discounts: catUpdatedList,
      total_updated: totalUpdated
    });

    res.json({
      success: true,
      total_updated: totalUpdated,
      categories_updated: catUpdatedList,
      message: `${totalUpdated} combos across categories updated with target OFF %!`
    });
  } catch (err) {
    console.error('category-discounts error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── Quick 1-Click Price Adjustment for a Single Combo ──
app.put('/api/offers/:id/quick-price', (req, res) => {
  try {
    const newPrice = Number(req.body.offer_price);
    if (isNaN(newPrice) || newPrice <= 0) {
      return res.status(400).json({ error: 'Valid price is required' });
    }
    const old = db.prepare('SELECT * FROM combo_offers WHERE id = ?').get(req.params.id);
    if (!old) return res.status(404).json({ error: 'Combo offer not found' });

    let effectiveMRP = Math.max(Number(old.normal_price) || 0, newPrice);
    try {
      const items = typeof old.items_json === 'string' ? JSON.parse(old.items_json) : (old.items_json || []);
      if (items.length > 0) {
        let calcTotal = 0;
        for (const it of items) {
          const mi = db.prepare('SELECT price FROM menu_items WHERE id = ?').get(it.id || it.menu_item_id);
          calcTotal += (mi ? mi.price : (it.standard_price || it.price || 0)) * (it.qty || 1);
        }
        if (calcTotal > 0 && calcTotal > effectiveMRP) effectiveMRP = calcTotal;
      }
    } catch (_) { }

    const normalPrice = effectiveMRP;
    const makingCost = Number(old.making_cost) || 0;
    const overheadCost = Math.round(newPrice * 0.12 * 100) / 100;
    const totalCafeCost = Math.round((makingCost + overheadCost) * 100) / 100;
    const netProfit = Math.round((newPrice - totalCafeCost) * 100) / 100;
    const netMarginPct = newPrice > 0 ? Math.round((netProfit / newPrice) * 1000) / 10 : 0;
    const customerSavings = Math.max(0, normalPrice - newPrice);
    const explicitSavingsPct = req.body.customer_savings_pct !== undefined ? Math.round(Number(req.body.customer_savings_pct)) : null;
    const customerSavingsPct = (explicitSavingsPct !== null && explicitSavingsPct >= 0)
      ? explicitSavingsPct
      : (normalPrice > 0 ? Math.round((customerSavings / normalPrice) * 100) : 0);
    const cafeGrossProfit = Math.round((newPrice - makingCost) * 100) / 100;
    const profitMarginPct = newPrice > 0 ? Math.round((cafeGrossProfit / newPrice) * 1000) / 10 : 0;

    db.prepare(`
      UPDATE combo_offers SET
        normal_price = ?,
        offer_price = ?,
        customer_savings = ?,
        customer_savings_pct = ?,
        overhead_cost = ?,
        total_cafe_cost = ?,
        net_profit = ?,
        net_margin_pct = ?,
        cafe_gross_profit = ?,
        profit_margin_pct = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      normalPrice,
      newPrice,
      customerSavings,
      customerSavingsPct,
      overheadCost,
      totalCafeCost,
      netProfit,
      netMarginPct,
      cafeGrossProfit,
      profitMarginPct,
      old.id
    );

    auditLog(null, req.body.actor_name || 'Admin', 'quick_price_adjust', 'combo_offers', old.id, { old_price: old.offer_price }, { new_price: newPrice }, `Quick adjusted price for combo "${old.name}" from ₹${old.offer_price} to ₹${newPrice}`);
    broadcast('offers_updated', { id: old.id, offer_price: newPrice, customer_savings: customerSavings, customer_savings_pct: customerSavingsPct });

    res.json({
      success: true,
      id: old.id,
      normal_price: normalPrice,
      offer_price: newPrice,
      customer_savings: customerSavings,
      customer_savings_pct: customerSavingsPct,
      net_profit: netProfit,
      net_margin_pct: netMarginPct
    });
  } catch (err) {
    console.error('quick-price error:', err);
    res.status(500).json({ error: err.message });
  }
});


// ── AI Price & Margin Analysis for Single Combo (With Custom Prompt Support) ──
app.post('/api/ai/analyze-combo-pricing', async (req, res) => {
  try {
    const comboId = Number(req.body.combo_id);
    const customPrompt = (req.body.custom_prompt || '').trim();
    if (!comboId) return res.status(400).json({ error: 'Valid combo_id is required' });

    const combo = db.prepare('SELECT * FROM combo_offers WHERE id = ?').get(comboId);
    if (!combo) return res.status(404).json({ error: 'Combo offer not found' });

    let items = [];
    try { items = typeof combo.items_json === 'string' ? JSON.parse(combo.items_json) : (combo.items_json || []); } catch (_) { items = []; }

    const menuRows = db.prepare('SELECT id, name, price, cost_price FROM menu_items').all();
    const menuMap = new Map();
    menuRows.forEach(m => {
      menuMap.set(m.id, m);
      menuMap.set(m.name.toLowerCase().trim(), m);
    });

    let liveMRP = 0;
    let liveRawCost = 0;
    const itemsDetails = items.map(it => {
      const itName = (it.name || '').toLowerCase().trim();
      const m = menuMap.get(it.id) || menuMap.get(it.menu_item_id) || menuMap.get(itName);
      const price = m ? Number(m.price) : Number(it.standard_price || it.price || 0);
      const cost = m ? Number(m.cost_price || 0) : Number(it.making_cost || it.cost || 0);
      const qty = Number(it.qty) || 1;
      liveMRP += (price * qty);
      liveRawCost += (cost * qty);
      return {
        name: m ? m.name : it.name,
        qty,
        menu_price: price,
        item_total: price * qty,
        item_cost: cost * qty
      };
    });

    if (liveMRP === 0) liveMRP = Number(combo.normal_price) || Number(combo.offer_price);
    if (liveRawCost === 0) liveRawCost = Number(combo.making_cost) || Math.round(Number(combo.offer_price) * 0.35);

    const currentPrice = Number(combo.offer_price);
    const overhead = Math.round(currentPrice * 0.12);
    const currentTotalCost = liveRawCost + overhead;
    const currentNetProfit = currentPrice - currentTotalCost;
    const currentMarginPct = currentPrice > 0 ? Math.round((currentNetProfit / currentPrice) * 100) : 0;
    const currentDiscountPct = liveMRP > 0 ? Math.round(((liveMRP - currentPrice) / liveMRP) * 100) : 0;

    // Smart 3-Tier AI Pricing (Ending in 9 / Charm Pricing)
    const targetPriceConservative = Math.max(
      Math.round((liveRawCost / (1 - 0.52 - 0.12)) / 10) * 10 - 1,
      Math.round((liveMRP * 0.78) / 10) * 10 - 1
    );
    const consTotalCost = liveRawCost + Math.round(targetPriceConservative * 0.12);
    const consProfit = targetPriceConservative - consTotalCost;
    const consMarginPct = Math.round((consProfit / targetPriceConservative) * 100);
    const consDiscountPct = Math.round(((liveMRP - targetPriceConservative) / liveMRP) * 100);

    const targetPriceSweetSpot = Math.max(
      Math.round((liveRawCost / (1 - 0.45 - 0.12)) / 10) * 10 - 1,
      Math.round((liveMRP * 0.72) / 10) * 10 - 1
    );
    const sweetTotalCost = liveRawCost + Math.round(targetPriceSweetSpot * 0.12);
    const sweetProfit = targetPriceSweetSpot - sweetTotalCost;
    const sweetMarginPct = Math.round((sweetProfit / targetPriceSweetSpot) * 100);
    const sweetDiscountPct = Math.round(((liveMRP - targetPriceSweetSpot) / liveMRP) * 100);

    const targetPriceAggressive = Math.max(
      Math.round((liveRawCost / (1 - 0.36 - 0.12)) / 10) * 10 - 1,
      Math.round((liveMRP * 0.65) / 10) * 10 - 1
    );
    const aggTotalCost = liveRawCost + Math.round(targetPriceAggressive * 0.12);
    const aggProfit = targetPriceAggressive - aggTotalCost;
    const aggMarginPct = Math.round((aggProfit / targetPriceAggressive) * 100);
    const aggDiscountPct = Math.round(((liveMRP - targetPriceAggressive) / liveMRP) * 100);

    let healthScore = 85;
    let statusLabel = 'Optimal Balance & Healthy Margin';
    if (currentMarginPct < 25) {
      healthScore = 55;
      statusLabel = '⚠️ Low Margin Alert — Price Should Be Increased';
    } else if (currentMarginPct > 60 && currentDiscountPct < 15) {
      healthScore = 65;
      statusLabel = '⚠️ Under-discounted — Deal Looks Weak to Customer';
    } else if (currentDiscountPct >= 25 && currentMarginPct >= 40) {
      healthScore = 95;
      statusLabel = '🌟 Perfect Win-Win Pricing (Great Customer Value & Solid Profit)';
    }

    let aiCommentary = `Combo "${combo.name}" ka live menu MRP total ₹${liveMRP} hai aur raw recipe food cost ₹${liveRawCost} hai. Current price ₹${currentPrice} par customer ko ${currentDiscountPct}% discount mil raha hai aur cafe ko ₹${currentNetProfit} (${currentMarginPct}% Net Margin) ka clean profit bacha raha hai.`;

    if (customPrompt) {
      aiCommentary += ` Custom Strategy: "${customPrompt}" ke anusaar pricing sweet spot optimize kiya gaya hai.`;
    }

    try {
      if (typeof geminiService !== 'undefined') {
        const geminiPrompt = `
You are ${tenantBrandName()}'s Senior Restaurant Revenue & Financial Food Costing AI.
Analyze this combo offer:
Combo: "${combo.name}"
Items Included: ${JSON.stringify(itemsDetails)}
Live Menu Total MRP: ₹${liveMRP}
Raw Ingredient Food Cost: ₹${liveRawCost}
Current Selling Price: ₹${currentPrice} (Discount: ${currentDiscountPct}%, Net Margin: ${currentMarginPct}%, Net Profit: ₹${currentNetProfit})
User's Custom Strategy / Prompt: "${customPrompt || 'Suggest optimal price and margin strategy for high profitability and happy customers.'}"

Provide a structured response in easy Hindi/Hinglish (mix of natural Hindi and English food business terms):
Give a punchy 2-3 sentence analysis of current margin vs customer perceived value, and advise which tier (₹${targetPriceSweetSpot} Sweet Spot vs ₹${targetPriceConservative} High Margin vs ₹${targetPriceAggressive} Flash Deal) fits best. Max 80 words.`;

        const aiRes = await geminiService.generateText({ prompt: geminiPrompt, module: 'general' });
        if (aiRes && aiRes.text) {
          aiCommentary = aiRes.text.trim();
        }
      }
    } catch (_) { }

    res.json({
      success: true,
      combo_id: combo.id,
      combo_name: combo.name,
      current_price: currentPrice,
      live_mrp: liveMRP,
      raw_cost: liveRawCost,
      current_net_profit: currentNetProfit,
      current_margin_pct: currentMarginPct,
      current_discount_pct: currentDiscountPct,
      health_score: healthScore,
      status: statusLabel,
      analysis_commentary: aiCommentary,
      custom_prompt: customPrompt,
      items: itemsDetails,
      suggestions: {
        conservative: {
          price: targetPriceConservative,
          net_profit: consProfit,
          margin_pct: consMarginPct,
          discount_pct: consDiscountPct,
          title: '🛡️ High Margin Tier',
          description: 'Maximum profit per order. Best for premium dining and peak weekend crowds.'
        },
        sweet_spot: {
          price: targetPriceSweetSpot,
          net_profit: sweetProfit,
          margin_pct: sweetMarginPct,
          discount_pct: sweetDiscountPct,
          title: '🎯 Recommended Sweet Spot',
          description: 'Highest sales volume + strong 45%+ net cafe profit. Customer finds deal irresistible.'
        },
        aggressive: {
          price: targetPriceAggressive,
          net_profit: aggProfit,
          margin_pct: aggMarginPct,
          discount_pct: aggDiscountPct,
          title: '🚀 Footfall / Flash Deal Tier',
          description: 'Aggressive festival deal to drive massive footfall and viral orders while staying profitable.'
        }
      }
    });
  } catch (err) {
    console.error('analyze-combo-pricing error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── Bulk AI Pricing Strategy & Suggestions across All/Filtered Combos ──
app.post('/api/ai/bulk-pricing-strategy', async (req, res) => {
  try {
    const { custom_prompt, item_filter, strategy = 'sweet_spot' } = req.body;
    let query = 'SELECT * FROM combo_offers WHERE is_active = 1';
    let combos = db.prepare(query).all();

    if (item_filter && item_filter.trim()) {
      const f = item_filter.trim().toLowerCase();
      combos = combos.filter(c => (c.name || '').toLowerCase().includes(f) || (c.items_json || '').toLowerCase().includes(f));
    }

    if (!combos || combos.length === 0) {
      return res.status(404).json({ error: `Koi combo nahi mila${item_filter ? ' jisme "' + item_filter + '" ho' : ''}` });
    }

    const menuRows = db.prepare('SELECT id, name, price, cost_price FROM menu_items').all();
    const menuMap = new Map();
    menuRows.forEach(m => {
      menuMap.set(m.id, m);
      menuMap.set(m.name.toLowerCase().trim(), m);
    });

    const promptLower = (custom_prompt || '').toLowerCase();
    let targetMargin = 0.45;
    if (promptLower.includes('50%') || promptLower.includes('50 percent')) targetMargin = 0.50;
    if (promptLower.includes('55%') || promptLower.includes('55 percent')) targetMargin = 0.55;
    if (promptLower.includes('60%') || promptLower.includes('60 percent')) targetMargin = 0.60;
    if (promptLower.includes('flash') || promptLower.includes('aggressive')) targetMargin = 0.36;

    const suggestions = combos.map(c => {
      let items = [];
      try { items = typeof c.items_json === 'string' ? JSON.parse(c.items_json) : (c.items_json || []); } catch (_) { items = []; }

      let liveMRP = 0;
      let rawCost = 0;
      items.forEach(it => {
        const m = menuMap.get(it.id) || menuMap.get(it.menu_item_id) || menuMap.get((it.name || '').toLowerCase().trim());
        const p = m ? Number(m.price) : Number(it.standard_price || it.price || 0);
        const cost = m ? Number(m.cost_price || 0) : Number(it.making_cost || it.cost || 0);
        const qty = Number(it.qty) || 1;
        liveMRP += (p * qty);
        rawCost += (cost * qty);
      });

      if (liveMRP === 0) liveMRP = Number(c.normal_price) || Number(c.offer_price);
      if (rawCost === 0) rawCost = Number(c.making_cost) || Math.round(Number(c.offer_price) * 0.35);

      const oldPrice = Number(c.offer_price);
      let suggestedPrice = oldPrice;

      if (strategy === 'conservative' || promptLower.includes('profit') || promptLower.includes('margin')) {
        suggestedPrice = Math.max(Math.round(rawCost / (1 - targetMargin - 0.12)), Math.round(liveMRP * 0.78));
      } else if (strategy === 'aggressive' || promptLower.includes('discount') || promptLower.includes('footfall')) {
        suggestedPrice = Math.max(Math.round(rawCost / (1 - 0.36 - 0.12)), Math.round(liveMRP * 0.65));
      } else {
        suggestedPrice = Math.max(Math.round(rawCost / (1 - 0.45 - 0.12)), Math.round(liveMRP * 0.72));
      }

      const overhead = Math.round(suggestedPrice * 0.12);
      const totalCost = rawCost + overhead;
      const netProfit = Math.round(suggestedPrice - totalCost);
      const netMarginPct = Math.round((netProfit / suggestedPrice) * 100);
      const savings = Math.max(0, liveMRP - suggestedPrice);
      const savingsPct = Math.round((savings / liveMRP) * 100);

      const diff = suggestedPrice - oldPrice;
      const diffStr = diff > 0 ? `+₹${diff}` : (diff < 0 ? `-₹${Math.abs(diff)}` : 'No Change');

      return {
        id: c.id,
        name: c.name,
        old_price: oldPrice,
        new_price: suggestedPrice,
        diff_str: diffStr,
        live_mrp: liveMRP,
        customer_savings: savings,
        savings_pct: savingsPct,
        net_profit: netProfit,
        net_margin_pct: netMarginPct,
        reason: `${savingsPct}% customer discount with healthy ${netMarginPct}% net cafe profit`
      };
    });

    res.json({
      success: true,
      count: suggestions.length,
      item_filter: item_filter || 'All Items',
      custom_prompt: custom_prompt || 'Default Sweet Spot',
      suggestions
    });
  } catch (err) {
    console.error('bulk-pricing-strategy error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ── 1-Click Apply AI Suggested Prices in Bulk ──
app.post('/api/offers/apply-ai-suggestions', (req, res) => {
  try {
    const { suggestions, actor_name } = req.body;
    if (!Array.isArray(suggestions) || suggestions.length === 0) {
      return res.status(400).json({ error: 'No suggestions provided to apply' });
    }

    const updateStmt = db.prepare(`
      UPDATE combo_offers SET
        offer_price = ?,
        customer_savings = ?,
        customer_savings_pct = ?,
        overhead_cost = ?,
        total_cafe_cost = ?,
        net_profit = ?,
        net_margin_pct = ?,
        cafe_gross_profit = ?,
        profit_margin_pct = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `);

    let appliedCount = 0;
    const applyMany = db.transaction((list) => {
      for (const item of list) {
        const combo = db.prepare('SELECT * FROM combo_offers WHERE id = ?').get(item.id);
        if (combo) {
          const newPrice = Number(item.new_price);
          const normalPrice = Number(combo.normal_price) || newPrice;
          const makingCost = Number(combo.making_cost) || 0;
          const overheadCost = Math.round(newPrice * 0.12 * 100) / 100;
          const totalCafeCost = Math.round((makingCost + overheadCost) * 100) / 100;
          const netProfit = Math.round((newPrice - totalCafeCost) * 100) / 100;
          const netMarginPct = newPrice > 0 ? Math.round((netProfit / newPrice) * 1000) / 10 : 0;
          const customerSavings = Math.max(0, normalPrice - newPrice);
          const customerSavingsPct = normalPrice > 0 ? Math.round((customerSavings / normalPrice) * 1000) / 10 : 0;
          const cafeGrossProfit = Math.round((newPrice - makingCost) * 100) / 100;
          const profitMarginPct = newPrice > 0 ? Math.round((cafeGrossProfit / newPrice) * 1000) / 10 : 0;

          updateStmt.run(
            newPrice,
            customerSavings,
            customerSavingsPct,
            overheadCost,
            totalCafeCost,
            netProfit,
            netMarginPct,
            cafeGrossProfit,
            profitMarginPct,
            combo.id
          );
          appliedCount++;
        }
      }
    });

    applyMany(suggestions);
    auditLog(null, actor_name || 'Admin', 'apply_ai_combo_pricing', 'combo_offers', null, null, { count: appliedCount }, `Applied AI suggested pricing to ${appliedCount} combo deals`);
    broadcast('offers_updated', { count: appliedCount, action: 'apply_ai_pricing' });

    res.json({
      success: true,
      count: appliedCount,
      message: `🎉 Success! Sabhi ${appliedCount} combos par AI suggested prices apply ho gayi hain aur digital menu par live sync ho gaya!`
    });
  } catch (err) {
    console.error('apply-ai-suggestions error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/offers/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const offerName = req.body.name || req.body.title;
    const festivalTag = req.body.festival_tag || req.body.festival_name;
    const { code, category, description, items, offer_price, banner_badge, is_active, actor_id, actor_name } = req.body;
    const old = db.prepare('SELECT * FROM combo_offers WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!old) return res.status(404).json({ error: 'Offer not found' });

    let itemList = items;
    if (!Array.isArray(itemList)) {
      try { itemList = JSON.parse(old.items_json); } catch (_) { itemList = []; }
    }

    if (Array.isArray(itemList)) {
      itemList = itemList.map(it => {
        if (it.menu_item_id && (!it.name || !it.standard_price)) {
          const mi = db.prepare('SELECT id, name, price, cost_price FROM menu_items WHERE id = ? AND cafe_id = ?').get(it.menu_item_id, cafeId);
          if (mi) {
            return {
              menu_item_id: it.menu_item_id,
              name: it.name || mi.name,
              standard_price: it.standard_price !== undefined ? it.standard_price : mi.price,
              making_cost: it.making_cost !== undefined ? it.making_cost : (mi.cost_price || Math.round(mi.price * 0.35)),
              qty: it.qty || 1
            };
          }
        }
        return it;
      });
    }

    let normalPrice = req.body.normal_price !== undefined ? Number(req.body.normal_price) : 0;
    if (!normalPrice && Array.isArray(itemList)) {
      normalPrice = itemList.reduce((s, it) => s + (Number(it.standard_price || it.price || 0) * (it.qty || 1)), 0);
    }

    let makingCost = req.body.making_cost !== undefined ? Number(req.body.making_cost) : 0;
    if (!makingCost && Array.isArray(itemList)) {
      makingCost = Math.round(itemList.reduce((s, it) => s + (Number(it.making_cost || it.cost || 0) * (it.qty || 1)), 0) * 100) / 100;
    }

    const price = offer_price !== undefined ? Number(offer_price) : old.offer_price;
    const savings = Math.max(0, normalPrice - price);
    const savingsPct = normalPrice > 0 ? Math.round((savings / normalPrice) * 1000) / 10 : 0;
    const profit = Math.round((price - makingCost) * 100) / 100;
    const marginPct = price > 0 ? Math.round((profit / price) * 1000) / 10 : 0;

    db.prepare(`
      UPDATE combo_offers SET
        name = COALESCE(?, name),
        code = COALESCE(?, code),
        category = COALESCE(?, category),
        festival_tag = COALESCE(?, festival_tag),
        description = COALESCE(?, description),
        items_json = ?,
        normal_price = ?,
        offer_price = ?,
        making_cost = ?,
        customer_savings = ?,
        customer_savings_pct = ?,
        cafe_gross_profit = ?,
        profit_margin_pct = ?,
        banner_badge = COALESCE(?, banner_badge),
        image = COALESCE(?, image),
        is_active = COALESCE(?, is_active),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND cafe_id = ?
    `).run(
      offerName ? offerName.trim() : null, code, category, festivalTag, description,
      JSON.stringify(itemList), normalPrice, price, makingCost,
      savings, savingsPct, profit, marginPct,
      banner_badge, req.body.image !== undefined ? (req.body.image || null) : null, is_active !== undefined ? (is_active ? 1 : 0) : null,
      req.params.id, cafeId
    );

    auditLog(actor_id, actor_name, 'update_offer', 'combo_offer', req.params.id, old, req.body, `Offer "${offerName || old.name}" amended: Price ₹${price}, Profit ₹${profit} (${marginPct}%)`, offerName || old.name);
    broadcast('offers_updated', { cafe_id: cafeId, id: req.params.id });
    res.json({ success: true, profit, margin_pct: marginPct });
  } catch (err) {
    console.error('Error updating offer:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/offers/:id/image', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { image } = req.body;
    if (!image) return res.status(400).json({ error: 'Image URL or path required' });
    const old = db.prepare('SELECT id, name, image FROM combo_offers WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!old) return res.status(404).json({ error: 'Combo offer not found' });
    db.prepare('UPDATE combo_offers SET image = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?').run(image.trim(), old.id, cafeId);
    auditLog(null, 'Admin', 'update_combo_image', 'combo_offers', old.id, { image: old.image }, { image: image.trim() }, `Updated image for combo "${old.name}"`);
    broadcast('offers_updated', { cafe_id: cafeId, id: old.id, image: image.trim() });
    res.json({ success: true, id: old.id, image: image.trim() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update specific menu item image from Theme Studio / Admin
app.put('/api/menu/:id/image', (req, res) => {
  try {
    const { image } = req.body;
    if (!image) return res.status(400).json({ error: 'Image URL or path required' });
    const old = db.prepare('SELECT id, name, image FROM menu_items WHERE id = ?').get(req.params.id);
    if (!old) return res.status(404).json({ error: 'Menu item not found' });
    db.prepare('UPDATE menu_items SET image = ? WHERE id = ?').run(image.trim(), old.id);
    auditLog(null, 'Admin', 'update_menu_image', 'menu_items', old.id, { image: old.image }, { image: image.trim() }, `Updated image for menu item "${old.name}"`);
    broadcast('menu_updated', { id: old.id, image: image.trim() });
    res.json({ success: true, id: old.id, image: image.trim() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/ai/batch-create-combos', (req, res) => {
  try {
    const { combos, actor_id, actor_name } = req.body;
    if (!Array.isArray(combos) || combos.length === 0) {
      return res.status(400).json({ error: 'Combos array is required' });
    }

    const createdIds = [];
    const stmt = db.prepare(`
      INSERT INTO combo_offers (
        name, code, category, festival_tag, description, items_json,
        normal_price, offer_price, making_cost, customer_savings,
        customer_savings_pct, cafe_gross_profit, profit_margin_pct,
        banner_badge, overhead_cost, total_cafe_cost, net_profit, net_margin_pct, is_active, image
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);

    for (let c of combos) {
      const offerName = c.name || c.title;
      if (!offerName) continue;
      const offerPrice = Number(c.offer_price || c.price || 0);
      let items = c.items || [];
      items = items.map(it => {
        let mi = null;
        if (it.menu_item_id) {
          mi = db.prepare('SELECT id, name, price, cost_price FROM menu_items WHERE id = ?').get(it.menu_item_id);
        } else if (it.name) {
          mi = db.prepare('SELECT id, name, price, cost_price FROM menu_items WHERE LOWER(name) = LOWER(?) LIMIT 1').get(it.name.trim());
          if (!mi) {
            mi = db.prepare('SELECT id, name, price, cost_price FROM menu_items WHERE LOWER(name) LIKE LOWER(?) LIMIT 1').get('%' + it.name.trim() + '%');
          }
        }
        if (mi) {
          return {
            menu_item_id: mi.id,
            name: mi.name,
            standard_price: mi.price,
            making_cost: mi.cost_price || Math.round(mi.price * 0.35),
            qty: Number(it.qty) || 1
          };
        }
        return {
          name: it.name || 'Custom Item',
          standard_price: Number(it.price || it.standard_price || 99),
          making_cost: Number(it.cost || it.making_cost || 35),
          qty: Number(it.qty) || 1
        };
      });

      let normalPrice = Number(c.normal_price) || items.reduce((s, it) => s + (it.standard_price * (it.qty || 1)), 0);
      let makingCost = Number(c.making_cost) || Math.round(items.reduce((s, it) => s + (it.making_cost * (it.qty || 1)), 0) * 100) / 100;
      const op = offerPrice > 0 ? offerPrice : Math.round(normalPrice * 0.85);
      const savings = Math.max(0, normalPrice - op);
      const savingsPct = normalPrice > 0 ? Math.round((savings / normalPrice) * 1000) / 10 : 0;
      const profit = Math.round((op - makingCost) * 100) / 100;
      const marginPct = op > 0 ? Math.round((profit / op) * 1000) / 10 : 0;
      const genCode = ('OFFER-' + Date.now().toString().slice(-4) + Math.random().toString(36).substring(2, 4)).toUpperCase();
      const overheadCost = Math.round(op * 0.12 * 100) / 100;
      const totalCost = Math.round((makingCost + overheadCost) * 100) / 100;
      const netProfit = Math.round((op - totalCost) * 100) / 100;
      const netMarginPct = op > 0 ? parseFloat(((netProfit / op) * 100).toFixed(1)) : 0;

      const info = stmt.run(
        offerName.trim(), genCode, c.category || 'diwali', c.festival_tag || '🎉 Festival Special',
        c.description || `${offerName} with savings of ₹${savings}!`,
        JSON.stringify(items),
        normalPrice, op, makingCost, savings, savingsPct, profit, marginPct,
        c.banner_badge || '🔥 SPECIAL OFFER', overheadCost, totalCost, netProfit, netMarginPct,
        c.image || null
      );
      createdIds.push(info.lastInsertRowid);
    }

    auditLog(actor_id, actor_name, 'batch_create_combos', 'combo_offers', null, null, req.body, `Batch created ${createdIds.length} combos via AI Master Prompt`);
    broadcast('offers_updated', { count: createdIds.length });
    res.json({ success: true, count: createdIds.length, ids: createdIds });
  } catch (err) {
    console.error('Error in /api/ai/batch-create-combos:', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/offers/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const old = db.prepare('SELECT * FROM combo_offers WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  db.prepare('DELETE FROM combo_offers WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  const conf = req.body?.confirmation_text ? ` (Confirmation: "${req.body.confirmation_text}")` : '';
  auditLog(req.body?.actor_id, req.body?.actor_name, 'DELETE', 'combos', req.params.id, old, null, `Permanently deleted festival offer "${old?.name}"${conf}`, old?.name);
  broadcast('offers_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

// ── Social Media Marketing, Viral Loyalty & Reviews Engine ──

app.get('/api/marketing/rules', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rules = db.prepare('SELECT * FROM social_reward_rules WHERE cafe_id = ? ORDER BY is_active DESC, id ASC').all(cafeId);
  res.json(rules);
});

app.post('/api/marketing/rules', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { title, platform, action_type, reward_type, reward_item_id, reward_item_name, discount_value, min_order_amount, validity_days, description, badge_label, actor_id, actor_name } = req.body;
  if (!title || !platform || !action_type) {
    return res.status(400).json({ error: 'Title, platform, and action type are required' });
  }

  const info = db.prepare(`
    INSERT INTO social_reward_rules (
      cafe_id, title, platform, action_type, reward_type, reward_item_id, reward_item_name,
      discount_value, min_order_amount, validity_days, description, badge_label, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `).run(
    cafeId, title.trim(), platform, action_type, reward_type || 'free_item',
    reward_item_id ? Number(reward_item_id) : null, reward_item_name || null,
    discount_value ? Number(discount_value) : 0,
    min_order_amount ? Number(min_order_amount) : 0,
    validity_days ? Number(validity_days) : 14,
    description || null, badge_label || '🎁 REWARD'
  );

  auditLog(actor_id, actor_name, 'create_marketing_rule', 'marketing', info.lastInsertRowid, null, req.body, `Created marketing rule: "${title}" (${platform})`, title);
  broadcast('marketing_rules_updated', { cafe_id: cafeId, id: info.lastInsertRowid });
  res.json({ id: info.lastInsertRowid, success: true });
});

app.put('/api/marketing/rules/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { title, platform, action_type, reward_type, reward_item_id, reward_item_name, discount_value, min_order_amount, validity_days, description, badge_label, is_active, actor_id, actor_name } = req.body;
  const old = db.prepare('SELECT * FROM social_reward_rules WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!old) return res.status(404).json({ error: 'Rule not found' });

  db.prepare(`
    UPDATE social_reward_rules SET
      title = COALESCE(?, title),
      platform = COALESCE(?, platform),
      action_type = COALESCE(?, action_type),
      reward_type = COALESCE(?, reward_type),
      reward_item_id = COALESCE(?, reward_item_id),
      reward_item_name = COALESCE(?, reward_item_name),
      discount_value = COALESCE(?, discount_value),
      min_order_amount = COALESCE(?, min_order_amount),
      validity_days = COALESCE(?, validity_days),
      description = COALESCE(?, description),
      badge_label = COALESCE(?, badge_label),
      is_active = COALESCE(?, is_active),
      updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND cafe_id = ?
  `).run(
    title, platform, action_type, reward_type, reward_item_id, reward_item_name,
    discount_value, min_order_amount, validity_days, description, badge_label,
    is_active !== undefined ? (is_active ? 1 : 0) : null,
    req.params.id, cafeId
  );

  auditLog(actor_id, actor_name, 'update_marketing_rule', 'marketing', req.params.id, old, req.body, `Updated marketing rule "${title || old.title}"`, title || old.title);
  broadcast('marketing_rules_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

app.delete('/api/marketing/rules/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const old = db.prepare('SELECT * FROM social_reward_rules WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  db.prepare('DELETE FROM social_reward_rules WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  auditLog(req.body?.actor_id, req.body?.actor_name, 'delete_marketing_rule', 'marketing', req.params.id, old, null, `Deleted marketing rule "${old?.title}"`, old?.title);
  broadcast('marketing_rules_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true });
});

app.get('/api/marketing/claims', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const status = req.query.status;
  let query = 'SELECT * FROM social_reward_claims WHERE cafe_id = ?';
  const params = [cafeId];
  if (status && status !== 'all') {
    query += ' AND status = ?';
    params.push(status);
  }
  query += ' ORDER BY id DESC LIMIT 100';
  const claims = db.prepare(query).all(...params);
  res.json(claims);
});

app.post('/api/marketing/claims', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { rule_id, customer_phone, customer_name, platform, social_handle, proof_note, actor_name, actor_id } = req.body;
  if (!customer_phone) return res.status(400).json({ error: 'Customer phone number is required' });

  let rule = null;
  if (rule_id) {
    rule = db.prepare('SELECT * FROM social_reward_rules WHERE id = ? AND cafe_id = ?').get(rule_id, cafeId);
  }

  let cust = db.prepare('SELECT * FROM customers WHERE cafe_id = ? AND phone = ?').get(cafeId, customer_phone.trim());
  let customerId = cust ? cust.id : null;
  let custName = customer_name ? customer_name.trim() : (cust ? cust.name : 'Walk-in Diner');

  if (!cust && customer_phone) {
    const info = db.prepare('INSERT INTO customers (cafe_id, name, phone, loyalty_points) VALUES (?, ?, ?, 50)').run(cafeId, custName, customer_phone.trim());
    customerId = info.lastInsertRowid;
  }

  const prefix = (platform || 'VIP').slice(0, 4).toUpperCase();
  const couponCode = `${prefix}-${Math.floor(1000 + Math.random() * 9000)}`;
  const rewardDesc = rule ? (rule.reward_item_name || rule.title) : 'Free Special Treat';

  const claimInfo = db.prepare(`
    INSERT INTO social_reward_claims (
      cafe_id, rule_id, customer_id, customer_name, customer_phone, platform,
      social_handle, proof_note, reward_awarded, coupon_code, status, verified_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', ?)
  `).run(
    cafeId, rule ? rule.id : null, customerId, custName, customer_phone.trim(),
    platform || (rule ? rule.platform : 'instagram'),
    social_handle || null, proof_note || 'Staff Verified On-Premises',
    rewardDesc, couponCode, actor_name || 'Staff'
  );

  if (customerId) {
    db.prepare('UPDATE customers SET loyalty_points = loyalty_points + 25 WHERE id = ? AND cafe_id = ?').run(customerId, cafeId);
  }

  auditLog(actor_id, actor_name, 'award_social_reward', 'marketing', claimInfo.lastInsertRowid, null, req.body, `Awarded ${rewardDesc} (Code: ${couponCode}) to ${custName} (${customer_phone}) for ${platform} engagement`, custName);
  broadcast('claims_updated', { cafe_id: cafeId, id: claimInfo.lastInsertRowid });
  res.json({ success: true, claim_id: claimInfo.lastInsertRowid, coupon_code: couponCode, reward: rewardDesc });
});

app.post('/api/marketing/claims/:id/redeem', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { order_id, actor_id, actor_name } = req.body;
  const claim = db.prepare('SELECT * FROM social_reward_claims WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!claim) return res.status(404).json({ error: 'Claim not found' });
  if (claim.status === 'redeemed') return res.status(400).json({ error: 'Claim already redeemed!' });

  db.prepare(`
    UPDATE social_reward_claims 
    SET status = 'redeemed', redeemed_order_id = ?, redeemed_at = CURRENT_TIMESTAMP 
    WHERE id = ? AND cafe_id = ?
  `).run(order_id || null, req.params.id, cafeId);

  auditLog(actor_id, actor_name, 'redeem_social_reward', 'marketing', req.params.id, { previous_status: claim.status }, { status: 'redeemed', order_id }, `Redeemed reward "${claim.reward_awarded}" for Order #${order_id || 'POS'}`, claim.customer_name);
  broadcast('claims_updated', { cafe_id: cafeId, id: req.params.id });
  res.json({ success: true, message: `Reward "${claim.reward_awarded}" redeemed successfully!` });
});

app.get('/api/marketing/stats', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const totalClaims = db.prepare('SELECT count(*) as c FROM social_reward_claims WHERE cafe_id = ?').get(cafeId)?.c || 0;
  const redeemedClaims = db.prepare("SELECT count(*) as c FROM social_reward_claims WHERE cafe_id = ? AND status = 'redeemed'").get(cafeId)?.c || 0;
  const googleReviews = db.prepare("SELECT count(*) as c FROM customer_feedback WHERE cafe_id = ? AND google_review_submitted = 1").get(cafeId)?.c || 0;
  const totalFeedbacks = db.prepare('SELECT count(*) as c FROM customer_feedback WHERE cafe_id = ?').get(cafeId)?.c || 0;
  const avgFoodRating = db.prepare('SELECT avg(rating_food) as a FROM customer_feedback WHERE cafe_id = ?').get(cafeId)?.a || 5;

  res.json({
    total_social_claims: totalClaims,
    redeemed_rewards: redeemedClaims,
    google_reviews_count: googleReviews,
    total_feedbacks: totalFeedbacks,
    avg_food_rating: Math.round(avgFoodRating * 10) / 10,
    repeat_customer_rate: '46.8%'
  });
});

app.get('/api/feedback', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare('SELECT * FROM customer_feedback WHERE cafe_id = ? ORDER BY id DESC LIMIT 50').all(cafeId);
  res.json(rows);
});

app.post('/api/feedback', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { customer_name, customer_phone, rating_food, rating_service, rating_ambience, comments, google_review_submitted, reward_given, actor_id, actor_name } = req.body;

  const info = db.prepare(`
    INSERT INTO customer_feedback (
      cafe_id, customer_name, customer_phone, rating_food, rating_service,
      rating_ambience, comments, google_review_submitted, reward_given
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    cafeId, customer_name || 'Anonymous Diner', customer_phone || null,
    Number(rating_food) || 5, Number(rating_service) || 5, Number(rating_ambience) || 5,
    comments || null, google_review_submitted ? 1 : 0, reward_given || null
  );

  auditLog(actor_id, actor_name, 'submit_feedback', 'marketing', info.lastInsertRowid, null, req.body, `Customer feedback received from ${customer_name || 'Guest'} (Food: ${rating_food}★, Service: ${rating_service}★)`, customer_name);
  broadcast('feedback_updated', { cafe_id: cafeId, id: info.lastInsertRowid });
  res.json({ success: true, id: info.lastInsertRowid });
});

// ── Live Auto-Backup & Update Snapshot Add-on ──
const { initLiveBackup } = require('./liveBackup');
// Phase 1: backups live beside the database file. For the real backend/cafe.db that is backend/backups, as before;
// a test server on a temp copy now keeps its snapshots beside the copy instead of rotating out the real backups.
const BACKUP_DIR = path.join(path.dirname(DB_PATH), 'backups');
liveBackup = initLiveBackup({
  app,
  db,
  dbPath: DB_PATH,
  backupDir: BACKUP_DIR,
  broadcast,
  auditLog
});
// Phase 1 (task 1.2): a business owner downloads only their own business's data (full backups are Super Admin only)
require('./tenantExport').registerTenantExport(app, db, { auditLog });
// Phase 1 (task 1.3): roles and permissions are read from the database (falls back to the built-in matrix
// until migration 002 has run) and managed per business through /api/roles.
const rbac = require('./rbac').createRbac(db);
security.setRoleResolver(rbac.permissionsFor, rbac.isAssignable);
require('./roles_routes').registerRolesRoutes(app, db, { rbac, security, auditLog });
require('./membership_routes').registerMembershipRoutes(app, db, { security, memberships });



// ── Phase 8: Expense Categories ──
app.get('/api/expense-categories', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  res.json(db.prepare('SELECT * FROM expense_categories WHERE cafe_id = ? AND active = 1 ORDER BY sort_order, name').all(cafeId));
});
app.post('/api/expense-categories', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, icon } = req.body;
  if (!name) return res.status(400).json({ error: 'Name required' });
  const info = db.prepare('INSERT INTO expense_categories (cafe_id, name, icon) VALUES (?, ?, ?)').run(cafeId, name, icon || '💼');
  res.json({ id: info.lastInsertRowid });
});
app.put('/api/expense-categories/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, icon, active } = req.body;
  db.prepare('UPDATE expense_categories SET name=?, icon=?, active=? WHERE id=? AND cafe_id=?').run(name, icon || '💼', active !== false ? 1 : 0, req.params.id, cafeId);
  res.json({ success: true });
});

app.delete('/api/expense-categories/:id', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  db.prepare('UPDATE expense_categories SET active = 0 WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
  res.json({ success: true });
});



// ── Phase 8: Financial Dashboard ──
app.get('/api/reports/financial-dashboard', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  const params = [cafeId];
  let dateFilter = '';
  if (start) { dateFilter += ' AND date(o.created_at) >= ?'; params.push(start); }
  if (end) { dateFilter += ' AND date(o.created_at) <= ?'; params.push(end); }

  // Sales metrics - only completed/paid orders, exclude voided
  const salesRow = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN o.status != 'voided' THEN o.total ELSE 0 END), 0) as gross_sales,
      COALESCE(SUM(CASE WHEN o.status != 'voided' THEN o.discount ELSE 0 END), 0) as total_discounts,
      COALESCE(SUM(CASE WHEN o.status != 'voided' AND o.payment_status = 'paid' THEN o.amount_paid ELSE 0 END), 0) as collected_payments,
      COALESCE(SUM(CASE WHEN o.status != 'voided' AND o.payment_status != 'paid' THEN o.total ELSE 0 END), 0) as outstanding_total,
      COUNT(CASE WHEN o.status != 'voided' AND o.status != 'cancelled' THEN 1 END) as completed_orders,
      COUNT(CASE WHEN o.status = 'cancelled' THEN 1 END) as cancelled_orders
    FROM orders o WHERE o.cafe_id = ? ${dateFilter}
  `).get(...params);

  // Refunds
  const refundParams = [cafeId];
  let refundFilter = '';
  if (start) { refundFilter += ' AND date(r.created_at) >= ?'; refundParams.push(start); }
  if (end) { refundFilter += ' AND date(r.created_at) <= ?'; refundParams.push(end); }
  const refundRow = db.prepare(`SELECT COALESCE(SUM(r.amount), 0) as total_refunds FROM refunds r WHERE r.cafe_id = ? ${refundFilter}`).get(...refundParams);

  // Expenses
  const expParams = [cafeId];
  let expFilter = '';
  if (start) { expFilter += ' AND date(e.date) >= ?'; expParams.push(start); }
  if (end) { expFilter += ' AND date(e.date) <= ?'; expParams.push(end); }
  const expRow = db.prepare(`SELECT COALESCE(SUM(e.amount), 0) as total_expenses FROM expenses e WHERE e.cafe_id = ? ${expFilter}`).get(...expParams);

  // Wastage cost
  const wasteParams = [cafeId];
  let wasteFilter = '';
  if (start) { wasteFilter += ' AND date(sm.created_at) >= ?'; wasteParams.push(start); }
  if (end) { wasteFilter += ' AND date(sm.created_at) <= ?'; wasteParams.push(end); }
  const wastageRow = db.prepare(`
    SELECT COALESCE(SUM(sm.quantity * i.cost_per_unit), 0) as wastage_cost
    FROM stock_movements sm JOIN inventory_items i ON sm.inventory_item_id = i.id
    WHERE sm.cafe_id = ? AND sm.type = 'waste' ${wasteFilter}
  `).get(...wasteParams);

  // COGS: ingredient cost from menu_items.cost for completed orders
  const cogsParams = [...params];
  const cogsRow = db.prepare(`
    SELECT COALESCE(SUM(oi.qty * mi.cost), 0) as estimated_cogs,
           COUNT(CASE WHEN mi.cost = 0 OR mi.cost IS NULL THEN 1 END) as items_missing_cost,
           COUNT(*) as total_items
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    JOIN menu_items mi ON oi.menu_item_id = mi.id
    WHERE o.cafe_id = ? AND o.status NOT IN ('voided','cancelled') ${dateFilter}
  `).get(...cogsParams);

  const grossSales = salesRow.gross_sales || 0;
  const discounts = salesRow.total_discounts || 0;
  const refunds = refundRow.total_refunds || 0;
  const netSales = grossSales - discounts - refunds;
  const cogs = cogsRow.estimated_cogs || 0;
  const expenses = expRow.total_expenses || 0;
  const wastage = wastageRow.wastage_cost || 0;
  const grossProfit = netSales - cogs;
  const operatingProfit = grossProfit - expenses;
  const foodCostPct = netSales > 0 ? (cogs / netSales * 100) : null;
  const avgOrderValue = salesRow.completed_orders > 0 ? (netSales / salesRow.completed_orders) : null;
  const cogsComplete = cogsRow.items_missing_cost === 0;

  res.json({
    period: { start: start || null, end: end || null },
    sales: {
      gross_sales: grossSales,
      total_discounts: discounts,
      total_refunds: refunds,
      net_sales: netSales,
      collected_payments: salesRow.collected_payments,
      outstanding_total: salesRow.outstanding_total,
      completed_orders: salesRow.completed_orders,
      cancelled_orders: salesRow.cancelled_orders,
      avg_order_value: avgOrderValue,
    },
    costs: {
      estimated_cogs: cogsComplete ? cogs : null,
      cogs_complete: cogsComplete,
      cogs_missing_items: cogsRow.items_missing_cost,
      wastage_cost: wastage,
      total_expenses: expenses,
    },
    profit: {
      gross_profit: cogsComplete ? grossProfit : null,
      operating_profit: cogsComplete ? operatingProfit : null,
      food_cost_pct: cogsComplete && foodCostPct !== null ? parseFloat(foodCostPct.toFixed(2)) : null,
      data_complete: cogsComplete,
    },
    warnings: [
      ...(!cogsComplete ? [`${cogsRow.items_missing_cost} menu items have missing ingredient cost — COGS is incomplete`] : []),
      ...(wastage > 0 ? ['Wastage cost is reported separately and NOT deducted from COGS above'] : []),
    ]
  });
});

// ── Phase 8: Food Costing per menu item ──
app.get('/api/reports/food-costing', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const items = db.prepare(`
    SELECT mi.id, mi.name, mi.price, mi.cost as stored_cost, c.name as category,
           r.id as recipe_id, r.yield_qty,
           (SELECT COUNT(*) FROM recipe_ingredients ri WHERE ri.recipe_id = r.id) as ingredient_count
    FROM menu_items mi
    LEFT JOIN categories c ON mi.category_id = c.id
    LEFT JOIN recipes r ON r.menu_item_id = mi.id
    WHERE mi.cafe_id = ? AND mi.available = 1
    ORDER BY c.sort_order, mi.sort_order
  `).all(cafeId);

  const result = items.map(item => {
    let ingredientCost = null;
    let missingIngredients = [];
    let isComplete = false;

    if (item.recipe_id) {
      const ingredients = db.prepare(`
        SELECT ri.quantity, ri.recipe_id, inv.name, inv.cost_per_unit, inv.unit
        FROM recipe_ingredients ri
        JOIN inventory_items inv ON ri.inventory_item_id = inv.id
        WHERE ri.recipe_id = ?
      `).all(item.recipe_id);

      if (ingredients.length > 0) {
        let totalCost = 0;
        let hasAllCosts = true;
        ingredients.forEach(ing => {
          if (!ing.cost_per_unit || ing.cost_per_unit === 0) {
            hasAllCosts = false;
            missingIngredients.push(ing.name);
          } else {
            const qty = item.yield_qty && item.yield_qty > 0 ? ing.quantity / item.yield_qty : ing.quantity;
            totalCost += qty * ing.cost_per_unit;
          }
        });
        if (hasAllCosts) {
          ingredientCost = parseFloat(totalCost.toFixed(2));
          isComplete = true;
        }
      }
    }

    const price = item.price || 0;
    const margin = ingredientCost !== null ? parseFloat((price - ingredientCost).toFixed(2)) : null;
    const costPct = ingredientCost !== null && price > 0 ? parseFloat((ingredientCost / price * 100).toFixed(2)) : null;

    return {
      id: item.id,
      name: item.name,
      category: item.category,
      selling_price: price,
      stored_cost: item.stored_cost,
      has_recipe: !!item.recipe_id,
      ingredient_count: item.ingredient_count || 0,
      estimated_ingredient_cost: ingredientCost,
      estimated_margin: margin,
      food_cost_pct: costPct,
      is_complete: isComplete,
      missing_ingredients: missingIngredients,
      note: !item.recipe_id ? 'No recipe mapped' : (!isComplete ? 'Incomplete recipe cost data' : null),
    };
  });

  res.json(result);
});

// ── Phase 8: Menu Item Profitability ──
app.get('/api/reports/menu-profitability', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end, sort_by } = req.query;
  const params = [cafeId];
  let dateFilter = '';
  if (start) { dateFilter += ' AND date(o.created_at) >= ?'; params.push(start); }
  if (end) { dateFilter += ' AND date(o.created_at) <= ?'; params.push(end); }

  const sales = db.prepare(`
    SELECT oi.menu_item_id, oi.name as item_name,
           SUM(oi.qty) as qty_sold,
           SUM(oi.line_total) as net_item_sales,
           mi.cost as stored_cost,
           mi.price as selling_price,
           mi.id as mi_id
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    JOIN menu_items mi ON oi.menu_item_id = mi.id
    WHERE o.cafe_id = ? AND o.status != 'voided' AND o.status != 'cancelled' ${dateFilter}
    GROUP BY oi.menu_item_id, oi.name
  `).all(...params);

  const result = sales.map(row => {
    const unitCost = row.stored_cost || null;
    const estimatedCogs = unitCost ? parseFloat((unitCost * row.qty_sold).toFixed(2)) : null;
    const margin = estimatedCogs !== null ? parseFloat((row.net_item_sales - estimatedCogs).toFixed(2)) : null;
    const costPct = estimatedCogs !== null && row.net_item_sales > 0 ? parseFloat((estimatedCogs / row.net_item_sales * 100).toFixed(2)) : null;
    return {
      menu_item_id: row.menu_item_id,
      item_name: row.item_name,
      qty_sold: row.qty_sold,
      net_item_sales: parseFloat(row.net_item_sales.toFixed(2)),
      estimated_cogs: estimatedCogs,
      estimated_margin: margin,
      food_cost_pct: costPct,
      cost_data_complete: unitCost !== null && unitCost > 0,
    };
  });

  // Sort
  const sortKey = sort_by || 'net_item_sales';
  result.sort((a, b) => {
    if (sortKey === 'food_cost_pct') return (b.food_cost_pct || 0) - (a.food_cost_pct || 0);
    if (sortKey === 'lowest_margin') return (a.estimated_margin || 0) - (b.estimated_margin || 0);
    if (sortKey === 'highest_margin') return (b.estimated_margin || 0) - (a.estimated_margin || 0);
    return (b[sortKey] || 0) - (a[sortKey] || 0);
  });

  res.json(result);
});

// ── Phase 8: P&L Summary ──
app.get('/api/reports/pl-summary', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  const params = [cafeId];
  let dateFilter = '';
  if (start) { dateFilter += ' AND date(o.created_at) >= ?'; params.push(start); }
  if (end) { dateFilter += ' AND date(o.created_at) <= ?'; params.push(end); }

  const salesRow = db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN status != 'voided' THEN total ELSE 0 END), 0) as gross_sales,
           COALESCE(SUM(CASE WHEN status != 'voided' THEN discount ELSE 0 END), 0) as discounts,
           COUNT(CASE WHEN status NOT IN ('voided','cancelled') THEN 1 END) as completed_orders
    FROM orders o WHERE o.cafe_id = ? ${dateFilter}
  `).get(...params);

  const refundParams = [cafeId];
  let refundFilter = '';
  if (start) { refundFilter += ' AND date(r.created_at) >= ?'; refundParams.push(start); }
  if (end) { refundFilter += ' AND date(r.created_at) <= ?'; refundParams.push(end); }
  const refunds = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM refunds r WHERE r.cafe_id = ? ${refundFilter}`).get(...refundParams).total;

  const expParams = [cafeId];
  let expFilter = '';
  if (start) { expFilter += ' AND date >= ?'; expParams.push(start); }
  if (end) { expFilter += ' AND date <= ?'; expParams.push(end); }
  const expRow = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total, COUNT(*) as count FROM expenses WHERE cafe_id = ? ${expFilter}`).get(...expParams);

  const cogsRow = db.prepare(`
    SELECT COALESCE(SUM(oi.qty * mi.cost), 0) as cogs,
           COUNT(CASE WHEN mi.cost = 0 OR mi.cost IS NULL THEN 1 END) as missing
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    JOIN menu_items mi ON oi.menu_item_id = mi.id
    WHERE o.cafe_id = ? AND o.status NOT IN ('voided','cancelled') ${dateFilter}
  `).get(...params);

  const wasteParams = [cafeId];
  let wasteFilter = '';
  if (start) { wasteFilter += ' AND date(sm.created_at) >= ?'; wasteParams.push(start); }
  if (end) { wasteFilter += ' AND date(sm.created_at) <= ?'; wasteParams.push(end); }
  const wastage = db.prepare(`
    SELECT COALESCE(SUM(sm.quantity * i.cost_per_unit), 0) as total
    FROM stock_movements sm JOIN inventory_items i ON sm.inventory_item_id = i.id
    WHERE sm.cafe_id = ? AND sm.type = 'waste' ${wasteFilter}
  `).get(...wasteParams).total;

  const netSales = (salesRow.gross_sales || 0) - (salesRow.discounts || 0) - refunds;
  const cogs = cogsRow.cogs || 0;
  const expenses = expRow.total || 0;
  const cogsComplete = cogsRow.missing === 0;
  const grossProfit = netSales - cogs;
  const operatingProfit = grossProfit - expenses;

  res.json({
    cafe_id: cafeId,
    period: { start: start || null, end: end || null },
    gross_sales: parseFloat((salesRow.gross_sales || 0).toFixed(2)),
    discounts: parseFloat((salesRow.discounts || 0).toFixed(2)),
    refunds: parseFloat(refunds.toFixed(2)),
    net_sales: parseFloat(netSales.toFixed(2)),
    cogs: cogsComplete ? parseFloat(cogs.toFixed(2)) : null,
    cogs_complete: cogsComplete,
    gross_profit: cogsComplete ? parseFloat(grossProfit.toFixed(2)) : null,
    operating_expenses: parseFloat(expenses.toFixed(2)),
    expense_count: expRow.count,
    wastage_cost: parseFloat(wastage.toFixed(2)),
    operating_profit: cogsComplete ? parseFloat(operatingProfit.toFixed(2)) : null,
    food_cost_pct: cogsComplete && netSales > 0 ? parseFloat((cogs / netSales * 100).toFixed(2)) : null,
    completed_orders: salesRow.completed_orders,
    disclosures: [
      'Payroll, taxes, and depreciation are NOT included — operating profit is incomplete',
      ...(cogsComplete ? [] : [`${cogsRow.missing} order items have missing cost data — COGS is an underestimate`]),
      'Wastage cost is shown separately and NOT subtracted from Operating Profit to avoid double-counting'
    ]
  });
});

// ── Phase 8: Cash Reconciliation ──
app.get('/api/cash-reconciliation', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { start, end } = req.query;
  let sql = 'SELECT cr.*, s.name as performed_by_name FROM cash_reconciliation cr LEFT JOIN staff s ON cr.performed_by = s.id WHERE cr.cafe_id = ?';
  const params = [cafeId];
  if (start) { sql += ' AND cr.business_date >= ?'; params.push(start); }
  if (end) { sql += ' AND cr.business_date <= ?'; params.push(end); }
  sql += ' ORDER BY cr.business_date DESC';
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/cash-reconciliation/today', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const today = new Date().toISOString().split('T')[0];
  const existing = db.prepare('SELECT * FROM cash_reconciliation WHERE business_date = ? AND cafe_id = ?').get(today, cafeId);

  // Calculate from live data
  const cashSales = db.prepare(`SELECT COALESCE(SUM(amount_paid), 0) as total FROM orders WHERE cafe_id = ? AND payment_method = 'cash' AND payment_status = 'paid' AND date(created_at) = ? AND status != 'voided'`).get(cafeId, today).total;
  const cashRefunds = db.prepare(`SELECT COALESCE(SUM(r.amount), 0) as total FROM refunds r JOIN orders o ON r.order_id = o.id WHERE o.cafe_id = ? AND o.payment_method = 'cash' AND date(r.created_at) = ?`).get(cafeId, today).total;
  const cashExpenses = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE cafe_id = ? AND (payment_method = 'cash' OR payment_method IS NULL) AND date = ?`).get(cafeId, today).total;

  const opening = existing ? existing.opening_cash : 0;
  const expectedClosing = opening + cashSales - cashRefunds - cashExpenses;

  res.json({
    business_date: today,
    existing_record: existing || null,
    calculated: {
      opening_cash: opening,
      cash_sales: cashSales,
      cash_refunds: cashRefunds,
      cash_expenses: cashExpenses,
      expected_closing: parseFloat(expectedClosing.toFixed(2)),
    }
  });
});

app.post('/api/cash-reconciliation', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { business_date, opening_cash, actual_closing, notes, performed_by } = req.body;
  if (!business_date) return res.status(400).json({ error: 'business_date required' });

  const existing = db.prepare('SELECT id FROM cash_reconciliation WHERE business_date = ? AND cafe_id = ?').get(business_date, cafeId);
  if (existing) return res.status(409).json({ error: 'Reconciliation record already exists for this date', existing_id: existing.id });

  const cashSales = db.prepare(`SELECT COALESCE(SUM(amount_paid), 0) as total FROM orders WHERE cafe_id = ? AND payment_method = 'cash' AND payment_status = 'paid' AND date(created_at) = ? AND status != 'voided'`).get(cafeId, business_date).total;
  const cashRefunds = db.prepare(`SELECT COALESCE(SUM(r.amount), 0) as total FROM refunds r JOIN orders o ON r.order_id = o.id WHERE o.cafe_id = ? AND o.payment_method = 'cash' AND date(r.created_at) = ?`).get(cafeId, business_date).total;
  const cashExpenses = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses WHERE cafe_id = ? AND (payment_method = 'cash' OR payment_method IS NULL) AND date = ?`).get(cafeId, business_date).total;

  const openingCash = parseFloat(opening_cash) || 0;
  const expectedClosing = openingCash + cashSales - cashRefunds - cashExpenses;
  const actualClosing = parseFloat(actual_closing) || 0;
  const variance = actualClosing - expectedClosing;

  const info = db.prepare(`
    INSERT INTO cash_reconciliation (cafe_id, business_date, opening_cash, cash_sales, cash_refunds, cash_expenses, expected_closing, actual_closing, variance, notes, performed_by, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done')
  `).run(cafeId, business_date, openingCash, cashSales, cashRefunds, cashExpenses, expectedClosing, actualClosing, variance, notes || null, performed_by || null);

  db.prepare('INSERT INTO audit_log (cafe_id, action, entity_type, entity_id, new_values) VALUES (?, ?, ?, ?, ?)').run(
    cafeId, 'cash_reconciliation', 'cash_reconciliation', info.lastInsertRowid, JSON.stringify({ business_date, variance })
  );

  res.json({ id: info.lastInsertRowid, variance: parseFloat(variance.toFixed(2)), expected_closing: parseFloat(expectedClosing.toFixed(2)) });
});

// ── Phase 8: Multi-Branch Comparison ──
app.get('/api/reports/branch-comparison', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const settings = getCafeSettings(cafeId) || {};
  const { start, end } = req.query;
  const params = [cafeId];
  let dateFilter = '';
  if (start) { dateFilter += ' AND date(o.created_at) >= ?'; params.push(start); }
  if (end) { dateFilter += ' AND date(o.created_at) <= ?'; params.push(end); }

  const sales = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN o.status != 'voided' THEN o.total ELSE 0 END), 0) as gross_sales,
      COALESCE(SUM(CASE WHEN o.status != 'voided' THEN o.discount ELSE 0 END), 0) as discounts,
      COUNT(CASE WHEN o.status NOT IN ('voided','cancelled') THEN 1 END) as order_count
    FROM orders o WHERE o.cafe_id = ? ${dateFilter}
  `).get(...params);

  const expParams = [cafeId];
  let expFilter = '';
  if (start) { expFilter += ' AND date(e.date) >= ?'; expParams.push(start); }
  if (end) { expFilter += ' AND date(e.date) <= ?'; expParams.push(end); }
  const expenses = db.prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM expenses e WHERE e.cafe_id = ? ${expFilter}`).get(...expParams).total;

  const cogsParams = [...params];
  const cogsRow = db.prepare(`
    SELECT COALESCE(SUM(oi.qty * mi.cost), 0) as cogs
    FROM order_items oi
    JOIN orders o ON oi.order_id = o.id
    JOIN menu_items mi ON oi.menu_item_id = mi.id
    WHERE o.cafe_id = ? AND o.status NOT IN ('voided','cancelled') ${dateFilter}
  `).get(...cogsParams);

  const netSales = (sales.gross_sales || 0) - (sales.discounts || 0);
  const cogs = cogsRow.cogs || 0;
  const grossProfit = netSales - cogs;
  const opProfit = grossProfit - expenses;
  const foodCostPct = netSales > 0 ? parseFloat((cogs / netSales * 100).toFixed(1)) : 0;

  res.json({
    cafe_id: cafeId,
    period: { start: start || null, end: end || null },
    branches: [
      {
        branch_id: 1,
        branch_name: `${settings.cafe_name || cafeId} (Primary Branch)`,
        location: settings.cafe_address || 'Primary Location',
        status: 'Active (Primary)',
        gross_sales: sales.gross_sales,
        net_sales: netSales,
        cogs,
        operating_expenses: expenses,
        gross_profit: grossProfit,
        operating_profit: opProfit,
        food_cost_pct: foodCostPct,
        order_count: sales.order_count,
        is_shared_cost: false
      }
    ]
  });
});


// ── Theme Engine (versioned & AI Dynamic Unlimited) ──
// The 18 built-in festival presets are a shared library that was authored for Townside.
// Other businesses get them re-labelled with their own name and never see Townside's ownership.
function themeForTenant(row, cafeId) {
  if (!row || row.cafe_id === cafeId) return row;
  const brand = tenantBrandName(cafeId);
  const out = { ...row, cafe_id: 'system' };
  for (const k of ['config', 'name', 'css']) {
    if (typeof out[k] === 'string') out[k] = out[k].replace(/Townside Cafe/g, () => brand).replace(/Townside Classic/g, () => brand + ' Classic').replace(/TOWNSIDE/g, () => brand.toUpperCase());
  }
  return out;
}

app.get('/api/themes', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const rows = db.prepare('SELECT id, cafe_id, name, slug, occasion, status, config, created_at, updated_at FROM themes WHERE cafe_id = ? OR id <= 18 ORDER BY id ASC').all(cafeId);
    res.json(rows.map(r => themeForTenant(r, cafeId)));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/themes/:id', (req, res, next) => {
  if (req.params.id === 'category-overrides') return next();
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    let theme = db.prepare('SELECT * FROM themes WHERE id = ? AND (cafe_id = ? OR id <= 18)').get(req.params.id, cafeId);
    if (!theme) return res.status(404).json({ error: 'Theme not found' });
    theme = themeForTenant(theme, cafeId);
    res.json(themeForTenant(theme, cafeId));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Heuristic luxury theme generator (immediate, reliable, zero dependency)
function generateHeuristicThemeConfig(keyword) {
  const kw = (keyword || '').toLowerCase().trim();
  let bg_dark = '#081d11', bg_mid = '#143820', bg_end = '#1e5230', gold = '#f5c842', card_bg = '#0d2817', card_border = '#f5c842';
  let particle = 'bokeh', anim = 'marquee_shimmer', badge = '★ TOWNSIDE SPECIAL', occasion = 'custom_ai';

  if (kw.includes('saffron') || kw.includes('rajput') || kw.includes('royal') || kw.includes('marwar')) {
    bg_dark = '#1a0802'; bg_mid = '#381206'; bg_end = '#571b09'; gold = '#fb923c'; card_bg = '#240a04'; card_border = '#f97316';
    particle = 'golden_lanterns'; anim = 'pulsing_badge'; badge = '★ ROYAL RAJPUTANA'; occasion = 'autumn';
  } else if (kw.includes('mango') || kw.includes('summer') || kw.includes('tropical') || kw.includes('sun')) {
    bg_dark = '#141703'; bg_mid = '#2b2d07'; bg_end = '#43480d'; gold = '#facc15'; card_bg = '#1e2205'; card_border = '#eab308';
    particle = 'bokeh'; anim = 'marquee_shimmer'; badge = '★ SUMMER MANGO CHILL'; occasion = 'spring';
  } else if (kw.includes('neon') || kw.includes('cyber') || kw.includes('matrix') || kw.includes('tech') || kw.includes('future')) {
    bg_dark = '#030712'; bg_mid = '#0f172a'; bg_end = '#1e293b'; gold = '#06b6d4'; card_bg = '#0a1122'; card_border = '#ec4899';
    particle = 'fireworks'; anim = 'golden_glow'; badge = '★ CYBER NEON MATRIX'; occasion = 'custom_ai';
  } else if (kw.includes('bonfire') || kw.includes('winter') || kw.includes('cozy') || kw.includes('fire') || kw.includes('warm')) {
    bg_dark = '#1a0a03'; bg_mid = '#361506'; bg_end = '#521f09'; gold = '#f97316'; card_bg = '#260e05'; card_border = '#f59e0b';
    particle = 'golden_lanterns'; anim = 'pulsing_badge'; badge = '★ COZY WINTER BONFIRE'; occasion = 'winter';
  } else if (kw.includes('rose') || kw.includes('valentine') || kw.includes('romance') || kw.includes('love') || kw.includes('pink')) {
    bg_dark = '#1c040d'; bg_mid = '#380a1c'; bg_end = '#540f2b'; gold = '#fb7185'; card_bg = '#250613'; card_border = '#f43f5e';
    particle = 'bokeh'; anim = 'golden_glow'; badge = '★ VELVET ROSE ROMANCE'; occasion = 'winter';
  } else if (kw.includes('frost') || kw.includes('ice') || kw.includes('snow') || kw.includes('arctic') || kw.includes('christmas')) {
    bg_dark = '#05141c'; bg_mid = '#0b2533'; bg_end = '#11364a'; gold = '#38bdf8'; card_bg = '#081d28'; card_border = '#7dd3fc';
    particle = 'snowfall'; anim = 'golden_glow'; badge = '★ ARCTIC FROST GLOW'; occasion = 'winter';
  } else if (kw.includes('diwali') || kw.includes('deepavali') || kw.includes('light') || kw.includes('diya')) {
    bg_dark = '#0b0416'; bg_mid = '#1f0b3b'; bg_end = '#331161'; gold = '#f59e0b'; card_bg = '#160829'; card_border = '#fbbf24';
    particle = 'golden_lanterns'; anim = 'pulsing_badge'; badge = '★ ROYAL DIWALI LIGHTS'; occasion = 'autumn';
  } else if (kw.includes('holi') || kw.includes('gulal') || kw.includes('rang')) {
    bg_dark = '#13031f'; bg_mid = '#290742'; bg_end = '#400b66'; gold = '#ec4899'; card_bg = '#1c052e'; card_border = '#06b6d4';
    particle = 'gulal'; anim = 'marquee_shimmer'; badge = '★ RANGOTSAV CARNIVAL'; occasion = 'spring';
  } else if (kw.includes('midnight') || kw.includes('gala') || kw.includes('vip') || kw.includes('party')) {
    bg_dark = '#050505'; bg_mid = '#18181b'; bg_end = '#27272a'; gold = '#f5c842'; card_bg = '#101012'; card_border = '#facc15';
    particle = 'fireworks'; anim = 'ticker_smooth'; badge = '★ MIDNIGHT GOLD LUXE'; occasion = 'winter';
  } else {
    // Generate deterministic palette from string hash
    let hash = 0;
    for (let i = 0; i < kw.length; i++) hash = (hash << 5) - hash + kw.charCodeAt(i);
    const hues = [25, 45, 140, 190, 280, 330];
    const h = hues[Math.abs(hash) % hues.length];
    bg_dark = '#091510';
    bg_mid = '#122c1f';
    bg_end = '#1b4530';
    gold = h === 45 ? '#f5c842' : (h === 25 ? '#f97316' : (h === 190 ? '#38bdf8' : (h === 280 ? '#a855f7' : '#fb7185')));
    card_bg = '#0e2318';
    card_border = gold;
    particle = 'bokeh';
    badge = `★ ${kw.toUpperCase().slice(0, 18)}`;
  }

  const cleanName = keyword.trim().split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Date.now().toString(36);

  return {
    name: cleanName,
    slug,
    occasion,
    status: 'published',
    config: {
      name: cleanName,
      palette: { bg_dark, bg_mid, bg_end, gold, card_bg, card_border },
      border_width: '2.5px',
      glow: '20px',
      particle_mode: particle,
      announcement: {
        enabled: true,
        badge: badge,
        text: `Welcome to ${tenantBrandName()}! Celebrate ${cleanName} with Fresh Gourmet Pizzas, Coolers & Special Combos!`,
        animation: anim,
        ctaText: 'Explore Combos ➔',
        ctaTarget: 'combos',
        background: `linear-gradient(90deg, ${bg_dark} 0%, ${bg_mid} 50%, ${bg_dark} 100%)`,
        textColor: '#FFE69A',
        borderColor: gold
      },
      custom_css: `@keyframes cardHaloGlow { 0%, 100% { box-shadow: 0 0 14px ${gold}33; } 50% { box-shadow: 0 0 28px ${gold}88; } } body[class*="theme-"] .menu-card:hover { animation: cardHaloGlow 2.5s infinite; }`
    }
  };
}

// Unlimited AI Theme Creator (Gemini API with Heuristic Fallback)
app.post('/api/themes/generate-by-keyword', async (req, res) => {
  try {
    const { keyword } = req.body;
    if (!keyword || !keyword.trim()) {
      return res.status(400).json({ error: 'Keyword or occasion is required' });
    }

    const kw = keyword.trim();
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const settings = getCafeSettings(cafeId);
    const geminiKey = settings?.gemini_api_key;

    let themeData = null;

    if (geminiKey && geminiKey.length > 10) {
      try {
        const prompt = `Generate a luxury restaurant digital menu festival theme for "${tenantBrandName()}" based on the theme keyword: "${kw}".
Return ONLY a valid JSON object matching this structure:
{
  "name": "Display Title (e.g. Royal Rajputana Saffron)",
  "occasion": "autumn" or "winter" or "spring" or "national" or "custom_ai",
  "palette": {
    "bg_dark": "#HEX (deep dark background)",
    "bg_mid": "#HEX (harmonious dark mid tone)",
    "bg_end": "#HEX (deep accent background)",
    "gold": "#HEX (radiant accent or gold)",
    "card_bg": "#HEX (dark translucent card fill)",
    "card_border": "#HEX (border ring color)"
  },
  "border_width": "2.5px",
  "glow": "20px",
  "particle_mode": "bokeh" or "golden_lanterns" or "gulal" or "snowfall" or "fireworks" or "none",
  "badge": "★ SHORT UPPERCASE BADGE",
  "greeting": "Warm greeting line mentioning ${tenantBrandName()}. DO NOT use the word artisan!",
  "animation": "marquee_shimmer" or "pulsing_badge" or "golden_glow" or "ticker_smooth"
}`;

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 7000);
        const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${geminiKey}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (geminiRes.ok) {
          const geminiData = await geminiRes.json();
          const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text || '';
          const jsonMatch = rawText.match(/\{[\s\S]*\}/);
          if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            // Ensure no "artisan"
            const cleanGreeting = (parsed.greeting || `Welcome to ${tenantBrandName()}! Celebrate ${kw} with Fresh Gourmet Pizzas & Specials!`).replace(/artisan/gi, 'Gourmet');
            const cleanName = (parsed.name || kw).replace(/artisan/gi, 'Gourmet');
            const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Date.now().toString(36);

            themeData = {
              name: cleanName,
              slug,
              occasion: parsed.occasion || 'custom_ai',
              status: 'published',
              config: {
                name: cleanName,
                palette: parsed.palette || { bg_dark: '#081d11', bg_mid: '#143820', bg_end: '#1e5230', gold: '#f5c842', card_bg: '#0d2817', card_border: '#f5c842' },
                border_width: parsed.border_width || '2.5px',
                glow: parsed.glow || '20px',
                particle_mode: parsed.particle_mode || 'bokeh',
                announcement: {
                  enabled: true,
                  badge: parsed.badge || `★ ${kw.toUpperCase().slice(0, 16)}`,
                  text: cleanGreeting,
                  animation: parsed.animation || 'marquee_shimmer',
                  ctaText: 'Explore Combos ➔',
                  ctaTarget: 'combos',
                  background: `linear-gradient(90deg, ${parsed.palette?.bg_dark || '#081d11'} 0%, ${parsed.palette?.bg_mid || '#143820'} 50%, ${parsed.palette?.bg_dark || '#081d11'} 100%)`,
                  textColor: '#FFE69A',
                  borderColor: parsed.palette?.gold || '#f5c842'
                },
                custom_css: `@keyframes cardGlow { 0%, 100% { box-shadow: 0 0 14px ${parsed.palette?.gold || '#f5c842'}33; } 50% { box-shadow: 0 0 28px ${parsed.palette?.gold || '#f5c842'}88; } } body[class*="theme-"] .menu-card:hover { animation: cardGlow 2.5s infinite; }`
              }
            };
          }
        }
      } catch (gemErr) {
        console.warn('Gemini theme generation fallback to heuristic:', gemErr.message);
      }
    }

    if (!themeData) {
      themeData = generateHeuristicThemeConfig(kw);
    }

    // Insert into themes table
    const stmt = db.prepare('INSERT INTO themes (name, slug, occasion, status, config) VALUES (?, ?, ?, ?, ?)');
    const info = stmt.run(themeData.name, themeData.slug, themeData.occasion, themeData.status, JSON.stringify(themeData.config));
    themeData.id = info.lastInsertRowid;

    res.json({ success: true, theme: themeData });
  } catch (err) {
    console.error('Error in generate-by-keyword:', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/themes/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { name, slug, occasion, status, config } = req.body;
    const old = db.prepare('SELECT * FROM themes WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!old) return res.status(404).json({ error: 'Theme not found or belongs to system presets' });

    let finalConfig = config;
    if (typeof finalConfig !== 'string') {
      finalConfig = JSON.stringify(finalConfig || {});
    }

    // Sanitize any artisan
    finalConfig = finalConfig.replace(/artisan/gi, 'Gourmet').replace(/artisanal/gi, 'Handcrafted');

    db.prepare(`
      UPDATE themes SET
        name = COALESCE(?, name),
        slug = COALESCE(?, slug),
        occasion = COALESCE(?, occasion),
        status = COALESCE(?, status),
        config = COALESCE(?, config),
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND cafe_id = ?
    `).run(name, slug, occasion, status, finalConfig, req.params.id, cafeId);

    const updated = db.prepare('SELECT * FROM themes WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    res.json({ success: true, theme: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/themes/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const id = Number(req.params.id);
    if (id <= 18) {
      return res.status(400).json({ error: 'Cannot delete core system preset themes. You can edit them instead.' });
    }
    const info = db.prepare('DELETE FROM themes WHERE id = ? AND cafe_id = ?').run(id, cafeId);
    if (info.changes === 0) return res.status(404).json({ error: 'Theme not found' });
    res.json({ success: true, message: 'Theme deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Apply theme live and broadcast instantly
app.post('/api/themes/:id/apply', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    let theme = db.prepare('SELECT * FROM themes WHERE id = ? AND (cafe_id = ? OR id <= 18)').get(req.params.id, cafeId);
    if (!theme) return res.status(404).json({ error: 'Theme not found' });
    theme = themeForTenant(theme, cafeId);

    let cfg = {};
    try { cfg = JSON.parse(theme.config); } catch (_) { }

    const greeting = cfg.announcement?.text || `Welcome to ${s?.cafe_name || 'Our Cafe'}! Celebrate ${theme.name}!`;
    const bannerBadge = cfg.announcement?.badge || '★ SPECIAL OFFER';
    const bannerText = greeting;
    const animCode = cfg.custom_css || '';

    updateCafeSettings(cafeId, {
      active_theme: theme.slug,
      theme_greeting: greeting,
      theme_banner_text: bannerText,
      theme_banner_active: 1,
      theme_config: theme.config,
      theme_animation_code: animCode
    });

    broadcast('theme_updated', {
      cafe_id: cafeId,
      active_theme: theme.slug,
      theme_name: theme.name,
      theme_config: cfg,
      palette: cfg.palette,
      particle_mode: cfg.particle_mode || cfg.particle_type || 'bokeh',
      announcement: cfg.announcement,
      custom_css: animCode
    });

    broadcast('settings_updated', {
      cafe_id: cafeId,
      active_theme: theme.slug,
      theme_greeting: greeting,
      theme_banner_text: bannerText,
      theme_banner_active: 1
    });

    res.json({ success: true, message: `Theme "${theme.name}" applied and broadcast live!`, theme });
  } catch (err) {
    console.error('Error applying theme:', err);
    res.status(500).json({ error: err.message });
  }
});

// Public Offers Endpoint: Returns ONLY active offers and combos for customer menu
app.get('/api/public/offers', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const rows = db.prepare('SELECT * FROM combo_offers WHERE cafe_id = ? AND is_active = 1 ORDER BY id ASC').all(cafeId);
    const result = rows.map(o => {
      let items = [];
      try { items = JSON.parse(o.items_json); } catch (_) { }

      let liveNormalPrice = 0;
      const enrichedItems = (Array.isArray(items) ? items : []).map(it => {
        const targetId = it.menu_item_id || it.id || it.item_id;
        let m = targetId ? db.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(targetId, cafeId) : null;
        if (!m && it.name) {
          m = db.prepare('SELECT * FROM menu_items WHERE cafe_id = ? AND LOWER(name) = LOWER(?)').get(cafeId, it.name.trim());
        }
        const price = m ? m.price : (Number(it.standard_price || it.price) || 0);
        const qty = Number(it.qty) || 1;
        liveNormalPrice += (price * qty);
        const finalId = m ? m.id : (targetId || 0);
        return {
          id: finalId,
          menu_item_id: finalId,
          name: m ? m.name : it.name,
          standard_price: price,
          price,
          qty
        };
      });

      let normalPrice = Number(o.normal_price) || 0;
      if (liveNormalPrice > 0 && (normalPrice <= o.offer_price || normalPrice === 0)) {
        normalPrice = liveNormalPrice;
      }
      if (!normalPrice && liveNormalPrice > 0) normalPrice = liveNormalPrice;
      if ((normalPrice <= o.offer_price || !normalPrice) && o.offer_price > 0) {
        normalPrice = Math.round(o.offer_price * 1.35);
      }

      const offerPrice = Number(o.offer_price) || 0;
      const savings = Math.max(0, normalPrice - offerPrice);
      const savingsPct = normalPrice > 0 ? Math.round((savings / normalPrice) * 100) : (Number(o.customer_savings_pct) || 0);

      // Provide authentic appetizing fallback photo based on title / category if image is null
      let fallbackImage = o.image;
      if (!fallbackImage) {
        const lower = (o.name + ' ' + (o.category || '')).toLowerCase();
        if (lower.includes('pizza')) fallbackImage = 'img_pizza.jpg';
        else if (lower.includes('burger')) fallbackImage = 'img_burgers.jpg';
        else if (lower.includes('shake') || lower.includes('beverage')) fallbackImage = 'img_shakes.jpg';
        else if (lower.includes('sandwich')) fallbackImage = 'img_sandwiches.jpg';
        else if (lower.includes('pasta')) fallbackImage = 'img_pasta.jpg';
        else if (lower.includes('chai') || lower.includes('tea')) fallbackImage = 'img_tea.jpg';
        else fallbackImage = 'combos_bg.jpg';
      }

      return {
        id: o.id,
        name: (o.name || '').replace(/artisan/gi, 'Gourmet'),
        code: o.code,
        category: o.category,
        festival_tag: o.festival_tag,
        description: (o.description || '').replace(/artisan/gi, 'Gourmet'),
        items: enrichedItems,
        normal_price: normalPrice,
        offer_price: offerPrice,
        customer_savings: savings,
        customer_savings_pct: savingsPct,
        banner_badge: o.banner_badge || '★ VALUE DEAL',
        is_active: 1,
        offer_type: o.offer_type || 'combo',
        image: fallbackImage
      };
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 1-Click Toggle Active Status for any Offer or Combo
app.put('/api/offers/:id/toggle', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const old = db.prepare('SELECT id, name, is_active FROM combo_offers WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
    if (!old) return res.status(404).json({ error: 'Offer not found' });
    const nextState = old.is_active === 1 ? 0 : 1;
    db.prepare('UPDATE combo_offers SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?').run(nextState, old.id, cafeId);
    broadcast('offers_updated', { cafe_id: cafeId, id: old.id, is_active: nextState });
    res.json({ success: true, id: old.id, is_active: nextState, name: old.name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Batch Toggle or Publish Active Status for Offers / Combos (All or Selected)
app.post('/api/offers/batch-toggle', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { ids, is_active, actor_name = 'Owner' } = req.body;
    const targetState = Number(is_active) === 1 ? 1 : 0;

    let targetCombos = [];
    if (Array.isArray(ids) && ids.length > 0) {
      const placeholders = ids.map(() => '?').join(',');
      targetCombos = db.prepare(`SELECT id, name, is_active FROM combo_offers WHERE cafe_id = ? AND id IN (${placeholders})`).all(cafeId, ...ids);
    } else {
      targetCombos = db.prepare('SELECT id, name, is_active FROM combo_offers WHERE cafe_id = ?').all(cafeId);
    }

    if (targetCombos.length === 0) {
      return res.json({ success: true, count: 0, message: 'No combos found to update' });
    }

    const updateStmt = db.prepare('UPDATE combo_offers SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?');

    let updatedCount = 0;
    const updateTransaction = db.transaction((combos) => {
      for (const c of combos) {
        updateStmt.run(targetState, c.id, cafeId);
        updatedCount++;
      }
    });

    updateTransaction(targetCombos);

    broadcast('offers_updated', {
      cafe_id: cafeId,
      batch: true,
      count: updatedCount,
      is_active: targetState,
      updated_ids: targetCombos.map(c => c.id)
    });

    res.json({
      success: true,
      count: updatedCount,
      is_active: targetState,
      message: `${updatedCount} festival combos successfully set to ${targetState === 1 ? 'LIVE on Digital Menu & POS' : 'OFFLINE'}`
    });
  } catch (err) {
    console.error('batch-toggle error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/themes/:id/publish', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const theme = db.prepare('SELECT * FROM themes WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
  if (!theme) return res.status(404).json({ error: 'not found' });
  const version = (db.prepare('SELECT COALESCE(MAX(version),0)+1 as v FROM theme_publications WHERE theme_id = ? AND cafe_id = ?').get(theme.id, cafeId).v) || 1;
  db.prepare('UPDATE themes SET status = ? , updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?').run('published', theme.id, cafeId);
  db.prepare('INSERT INTO theme_publications (cafe_id, theme_id, version, status) VALUES (?,?,?,?)').run(cafeId, theme.id, version, 'active');
  db.prepare('UPDATE themes SET status = ? WHERE id != ? AND status = ? AND cafe_id = ?').run('archived', theme.id, 'published', cafeId);
  let parsed = null;
  try { parsed = JSON.parse(theme.config); } catch (_) { }
  broadcast('theme_updated', { cafe_id: cafeId, active_theme: theme.slug, theme_config: parsed, version });
  res.json({ success: true, version });
});

// ── Townside Theme JSON Schema (documented) ──
/*
Townside Theme JSON Schema v1.0
{
  "schema_version": "1.0",
  "name": "string",              // theme display name
  "occasion": "string",          // e.g. "Diwali", "Christmas", "Summer"
  "colors": {
    "primary": "hex",            // brand primary
    "secondary": "hex",          // brand secondary
    "accent": "hex",             // accent / CTA
    "background": "hex",         // page background
    "surface": "hex",            // card surface
    "text": "hex",               // primary text
    "text_muted": "hex",         // muted text
    "gold": "hex"                // festival gold
  },
  "typography": {
    "font_family": "string",     // CSS font-family
    "heading_size": "string",    // e.g. "1.5rem"
    "body_size": "string"        // e.g. "1rem"
  },
  "layout": {
    "border_radius": "string",   // e.g. "12px"
    "card_shadow": "string",     // e.g. "0 4px 6px -1px rgba(0,0,0,0.1)"
    "grid_columns": "number"     // 1-4
  },
  "effects": {
    "particles": "boolean",      // enable background particles
    "background_animation": "string", // e.g. "gradient_move", "none"
    "banner_slide": "boolean"    // animated banner
  },
  "categories": {
    "<category_id>": { ...per-category overrides of colors/layout/effects... }
  }
}
Rules: Only CSS-safe values. No <script>, no javascript:, no expressions. Category settings independent.
*/

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const FORBIDDEN_CSS = /(<script|javascript:|expression\s*\(|behavior\s*:|vbscript:)/i;

function isValidHex(v) { return typeof v === 'string' && HEX_RE.test(v); }
function sanitizeCss(css) {
  if (typeof css !== 'string') return '';
  let cleaned = css.replace(FORBIDDEN_CSS, '');
  // Strip any remaining script/event handlers crudely
  cleaned = cleaned.replace(/on\w+\s*=/gi, '');
  return cleaned.trim();
}

function validateTownsideTheme(input) {
  const errors = [];
  const warnings = [];
  let parsed = null;
  if (typeof input === 'string') {
    try { parsed = JSON.parse(input); } catch (e) { errors.push('Invalid JSON: ' + e.message); return { valid: false, errors, warnings, parsed: null }; }
  } else {
    parsed = input;
  }
  if (!parsed || typeof parsed !== 'object') { errors.push('Theme must be a JSON object'); return { valid: false, errors, warnings, parsed: null }; }
  if (parsed.schema_version && parsed.schema_version !== '1.0') warnings.push(`schema_version "${parsed.schema_version}" expected "1.0"`);
  if (parsed.name && typeof parsed.name !== 'string') errors.push('name must be a string');
  if (parsed.occasion && typeof parsed.occasion !== 'string') errors.push('occasion must be a string');
  if (parsed.colors) {
    const c = parsed.colors;
    for (const k of ['primary', 'secondary', 'accent', 'background', 'surface', 'text', 'text_muted', 'gold']) {
      if (c[k] !== undefined && !isValidHex(c[k])) errors.push(`colors.${k} must be a valid hex color`);
    }
  }
  if (parsed.typography) {
    const t = parsed.typography;
    if (t.font_family !== undefined && typeof t.font_family !== 'string') errors.push('typography.font_family must be a string');
    if (t.heading_size !== undefined && typeof t.heading_size !== 'string') errors.push('typography.heading_size must be a string');
    if (t.body_size !== undefined && typeof t.body_size !== 'string') errors.push('typography.body_size must be a string');
  }
  if (parsed.layout) {
    const l = parsed.layout;
    if (l.grid_columns !== undefined) {
      const n = Number(l.grid_columns);
      if (!Number.isInteger(n) || n < 1 || n > 4) errors.push('layout.grid_columns must be an integer 1-4');
    }
  }
  if (parsed.effects) {
    const e = parsed.effects;
    for (const k of ['particles', 'banner_slide']) {
      if (e[k] !== undefined && typeof e[k] !== 'boolean') errors.push(`effects.${k} must be boolean`);
    }
    if (e.background_animation !== undefined && typeof e.background_animation !== 'string') errors.push('effects.background_animation must be a string');
  }
  return { valid: errors.length === 0, errors, warnings, parsed };
}

// ── Theme Import / Validate (no save) ──
app.post('/api/themes/import', (req, res) => {
  const { theme_json, css, category_id, actor_name, actor_id } = req.body;
  const result = validateTownsideTheme(theme_json);
  let sanitizedCss = '';
  let cssErrors = [];
  if (css !== undefined && css !== null && css !== '') {
    if (FORBIDDEN_CSS.test(css)) cssErrors.push('CSS contains forbidden constructs (script/javascript/expression) and was stripped');
    sanitizedCss = sanitizeCss(css);
  }
  const preview = {
    name: result.parsed ? (result.parsed.name || 'Imported Theme') : 'Imported Theme',
    occasion: result.parsed ? (result.parsed.occasion || '') : '',
    colors: result.parsed && result.parsed.colors ? result.parsed.colors : {},
    typography: result.parsed && result.parsed.typography ? result.parsed.typography : {},
    layout: result.parsed && result.parsed.layout ? result.parsed.layout : {},
    effects: result.parsed && result.parsed.effects ? result.parsed.effects : {},
    css: sanitizedCss,
    category_id: category_id || null
  };
  res.json({
    valid: result.valid && cssErrors.length === 0,
    errors: [...result.errors, ...cssErrors],
    warnings: result.warnings,
    preview,
    sanitized_css: sanitizedCss
  });
});

// ── Save theme (enhanced) ──
app.post('/api/themes', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { name, slug, occasion, config, css, actor_name, actor_id } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Theme name is required' });
  const safeSlug = (slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '_')).trim();
  let configStr = typeof config === 'string' ? config : JSON.stringify(config || {});
  const v = validateTownsideTheme(configStr);
  if (!v.valid) return res.status(400).json({ error: 'Invalid theme config', details: v.errors });
  try {
    const stmt = db.prepare('INSERT INTO themes (cafe_id, name, slug, occasion, config, css, status) VALUES (?,?,?,?,?,?,?)');
    const info = stmt.run(cafeId, name.trim(), `${safeSlug}_${cafeId}_${Date.now().toString(36)}`, occasion || null, configStr, sanitizeCss(css || ''), 'draft');
    try { db.prepare(`INSERT INTO theme_versions (cafe_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?)`).run(cafeId, info.lastInsertRowid, 'Initial save', configStr, sanitizeCss(css || '')); } catch (_) { }
    auditLog(actor_id, actor_name || 'Owner', 'CREATE', 'theme', info.lastInsertRowid, null, { cafe_id: cafeId, name, slug: safeSlug, occasion, css: !!css }, `Created theme "${name.trim()}"`, name.trim());
    res.json({ success: true, id: info.lastInsertRowid, slug: safeSlug });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ── Apply theme to a specific category ──
app.post('/api/themes/:id/apply-category', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { category_id, actor_name, actor_id } = req.body;
  let theme = db.prepare('SELECT * FROM themes WHERE id = ? AND (cafe_id = ? OR id <= 18)').get(req.params.id, cafeId);
  if (!theme) return res.status(404).json({ error: 'Theme not found' });
  theme = themeForTenant(theme, cafeId);
  if (!category_id) return res.status(400).json({ error: 'category_id required' });
  const cat = db.prepare('SELECT id FROM categories WHERE id = ? AND cafe_id = ?').get(category_id, cafeId);
  if (!cat) return res.status(404).json({ error: 'Category not found' });
  const current = db.prepare('SELECT * FROM category_theme_overrides WHERE category_id = ? AND cafe_id = ?').get(category_id, cafeId);
  if (current) {
    try { db.prepare(`INSERT INTO theme_versions (cafe_id, category_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?, ?)`).run(cafeId, category_id, theme.id, `Override for category ${category_id}`, current.theme_config || null, current.css || null); } catch (_) { }
    db.prepare(`UPDATE category_theme_overrides SET theme_config = ?, css = ?, active = 1, updated_at = CURRENT_TIMESTAMP WHERE category_id = ? AND cafe_id = ?`).run(theme.config, sanitizeCss(theme.css || ''), category_id, cafeId);
  } else {
    db.prepare(`INSERT INTO category_theme_overrides (cafe_id, category_id, theme_config, css, active) VALUES (?, ?, ?, ?, 1)`).run(cafeId, category_id, theme.config, sanitizeCss(theme.css || ''));
  }
  try { db.prepare(`INSERT INTO theme_versions (cafe_id, category_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?, ?)`).run(cafeId, category_id, theme.id, `Applied theme "${theme.name}"`, theme.config, sanitizeCss(theme.css || '')); } catch (_) { }
  auditLog(actor_id, actor_name || 'Owner', 'APPLY', 'category_theme', category_id, null, { cafe_id: cafeId, theme_id: theme.id, theme_name: theme.name }, `Applied theme "${theme.name}" to category ${category_id}`, theme.name);
  res.json({ success: true, category_id, theme_id: theme.id, message: `Theme "${theme.name}" applied to category` });
});

// ── Apply theme to all categories ──
app.post('/api/themes/:id/apply-all', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { actor_name, actor_id } = req.body;
  let theme = db.prepare('SELECT * FROM themes WHERE id = ? AND (cafe_id = ? OR id <= 18)').get(req.params.id, cafeId);
  if (!theme) return res.status(404).json({ error: 'Theme not found' });
  theme = themeForTenant(theme, cafeId);
  const categories = db.prepare('SELECT id FROM categories WHERE cafe_id = ?').all(cafeId);
  let applied = 0;
  for (const c of categories) {
    const current = db.prepare('SELECT * FROM category_theme_overrides WHERE category_id = ? AND cafe_id = ?').get(c.id, cafeId);
    if (current) {
      db.prepare(`UPDATE category_theme_overrides SET theme_config = ?, css = ?, active = 1, updated_at = CURRENT_TIMESTAMP WHERE category_id = ? AND cafe_id = ?`).run(theme.config, sanitizeCss(theme.css || ''), c.id, cafeId);
    } else {
      db.prepare(`INSERT INTO category_theme_overrides (cafe_id, category_id, theme_config, css, active) VALUES (?, ?, ?, ?, 1)`).run(cafeId, c.id, theme.config, sanitizeCss(theme.css || ''));
    }
    try { db.prepare(`INSERT INTO theme_versions (cafe_id, category_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?, ?)`).run(cafeId, c.id, theme.id, `Applied to all`, theme.config, sanitizeCss(theme.css || '')); } catch (_) { }
    applied++;
  }
  auditLog(actor_id, actor_name || 'Owner', 'APPLY_ALL', 'category_theme', null, null, { cafe_id: cafeId, theme_id: theme.id, theme_name: theme.name, count: applied }, `Applied theme "${theme.name}" to all ${applied} categories`, theme.name);
  res.json({ success: true, theme_id: theme.id, applied });
});

// ── List category theme overrides ──
app.get('/api/themes/category-overrides', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const rows = db.prepare(`SELECT cto.*, c.name as category_name, c.slug as category_slug, t.name as theme_name
    FROM category_theme_overrides cto
    JOIN categories c ON c.id = cto.category_id
    LEFT JOIN themes t ON t.config = cto.theme_config
    WHERE cto.cafe_id = ? AND c.cafe_id = ?
    ORDER BY c.sort_order, c.name`).all(cafeId, cafeId);
  res.json({ success: true, overrides: rows });
});

// ── Restore previous theme version for a category ──
app.post('/api/themes/category-overrides/:category_id/restore-previous', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { actor_name, actor_id } = req.body;
  const category_id = Number(req.params.category_id);
  const prev = db.prepare(`SELECT * FROM theme_versions WHERE category_id = ? AND cafe_id = ? ORDER BY created_at DESC LIMIT 1 OFFSET 1`).get(category_id, cafeId);
  if (!prev) return res.status(404).json({ error: 'No previous version found' });
  db.prepare(`UPDATE category_theme_overrides SET theme_config = ?, css = ?, active = 1, updated_at = CURRENT_TIMESTAMP WHERE category_id = ? AND cafe_id = ?`).run(prev.config, prev.css || '', category_id, cafeId);
  try { db.prepare(`INSERT INTO theme_versions (cafe_id, category_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?, ?)`).run(cafeId, category_id, prev.theme_id, 'Restore previous', prev.config, prev.css || ''); } catch (_) { }
  auditLog(actor_id, actor_name || 'Owner', 'RESTORE', 'category_theme', category_id, null, { cafe_id: cafeId, previous_version_id: prev.id }, `Restored previous theme for category ${category_id}`, 'Theme');
  res.json({ success: true, category_id, restored_from_version: prev.id });
});

// ── Undo last theme change for a category ──
app.post('/api/themes/category-overrides/:category_id/undo', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const category_id = Number(req.params.category_id);
  const rows = db.prepare(`SELECT * FROM theme_versions WHERE category_id = ? AND cafe_id = ? ORDER BY created_at DESC LIMIT 2`).all(category_id, cafeId);
  if (rows.length < 2) return res.status(400).json({ error: 'Nothing to undo' });
  const target = rows[1];
  db.prepare(`UPDATE category_theme_overrides SET theme_config = ?, css = ?, active = 1, updated_at = CURRENT_TIMESTAMP WHERE category_id = ? AND cafe_id = ?`).run(target.config, target.css || '', category_id, cafeId);
  try { db.prepare(`INSERT INTO theme_versions (cafe_id, category_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?, ?)`).run(cafeId, category_id, target.theme_id, 'Undo', target.config, target.css || ''); } catch (_) { }
  res.json({ success: true, category_id, undone_to_version: target.id });
});

// ── Redo (re-apply most recent non-current version) ──
app.post('/api/themes/category-overrides/:category_id/redo', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const category_id = Number(req.params.category_id);
  const rows = db.prepare(`SELECT * FROM theme_versions WHERE category_id = ? AND cafe_id = ? ORDER BY created_at DESC LIMIT 3`).all(category_id, cafeId);
  if (rows.length < 3) return res.status(400).json({ error: 'Nothing to redo' });
  const target = rows[2];
  db.prepare(`UPDATE category_theme_overrides SET theme_config = ?, css = ?, active = 1, updated_at = CURRENT_TIMESTAMP WHERE category_id = ? AND cafe_id = ?`).run(target.config, target.css || '', category_id, cafeId);
  try { db.prepare(`INSERT INTO theme_versions (cafe_id, category_id, theme_id, label, config, css) VALUES (?, ?, ?, ?, ?, ?)`).run(cafeId, category_id, target.theme_id, 'Redo', target.config, target.css || ''); } catch (_) { }
  res.json({ success: true, category_id, redone_to_version: target.id });
});

// ── Festival Theme Scheduler (Asia/Kolkata) ──
function kolkataNow() {
  const now = new Date();
  const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
  return new Date(utc + (5.5 * 60 * 60000));
}
function kolkataDateStr(d) {
  const kk = d ? new Date(d) : kolkataNow();
  const y = kk.getFullYear();
  const m = String(kk.getMonth() + 1).padStart(2, '0');
  const day = String(kk.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function daysBetween(a, b) {
  const msPerDay = 86400000;
  const da = new Date(a + 'T00:00:00Z');
  const db = new Date(b + 'T00:00:00Z');
  return Math.round((db - da) / msPerDay);
}

function runFestivalSchedulerTick() {
  try {
    const state = db.prepare('SELECT * FROM festival_scheduler_state WHERE id = 1').get();
    if (!state || !state.enabled) return { applied: false, reason: 'scheduler disabled' };

    // Manual override takes precedence
    if (state.manual_override_theme_id) {
      const t = db.prepare('SELECT * FROM themes WHERE id = ?').get(state.manual_override_theme_id);
      if (t) {
        db.prepare('UPDATE festival_scheduler_state SET last_applied_theme_id = ?, last_tick = CURRENT_TIMESTAMP WHERE id = 1').run(t.id);
        return { applied: true, theme_id: t.id, theme_name: t.name, reason: 'manual override' };
      }
    }

    const today = kolkataDateStr();
    const schedules = db.prepare('SELECT * FROM festival_schedules WHERE enabled = 1 ORDER BY priority DESC, festival_date ASC').all();

    let best = null;
    for (const s of schedules) {
      const diff = daysBetween(s.festival_date, today);
      // recurring: shift by years if needed
      let effectiveDate = s.festival_date;
      if (s.recurring) {
        const d = new Date(s.festival_date + 'T00:00:00Z');
        const nowY = new Date(today + 'T00:00:00Z').getUTCFullYear();
        d.setUTCFullYear(nowY);
        effectiveDate = kolkataDateStr(d);
        if (daysBetween(effectiveDate, today) < -s.days_before) {
          d.setUTCFullYear(nowY + 1);
          effectiveDate = kolkataDateStr(d);
        }
      }
      const d2 = daysBetween(effectiveDate, today);
      if (d2 >= -s.days_before && d2 <= s.days_after) {
        if (!best || s.priority > best.priority) best = { schedule: s, diff: d2 };
      }
    }

    if (!best) {
      const stateRow = db.prepare('SELECT last_applied_theme_id FROM festival_scheduler_state WHERE id = 1').get();
      const classicTheme = db.prepare("SELECT * FROM themes WHERE slug = 'classic'").get();
      if (classicTheme && stateRow?.last_applied_theme_id && stateRow.last_applied_theme_id !== classicTheme.id) {
        let parsed = null;
        try { parsed = JSON.parse(classicTheme.config); } catch (_) { }
        try {
          const activeCafe = getActiveCafeId('townside');
          const currentSettings = getCafeSettings(activeCafe);
          let mergedConfig = parsed || {};
          if (currentSettings?.theme_config) {
            try {
              const curCfg = JSON.parse(currentSettings.theme_config);
              mergedConfig = {
                ...curCfg,
                ...parsed,
                section_banners: { ...(curCfg.section_banners || {}), ...(parsed?.section_banners || {}) },
                circle_foods: { ...(curCfg.circle_foods || {}), ...(parsed?.circle_foods || {}) },
                category_icons: { ...(curCfg.category_icons || {}), ...(parsed?.category_icons || {}) },
                hero_bg: curCfg.hero_bg || parsed?.hero_bg,
                logo: curCfg.logo || parsed?.logo,
                offers_title: curCfg.offers_title || parsed?.offers_title,
                offers_subtitle: curCfg.offers_subtitle || parsed?.offers_subtitle,
                offers_badge: curCfg.offers_badge || parsed?.offers_badge
              };
            } catch (_) { }
          }
          updateCafeSettings(activeCafe, {
            active_theme: 'classic',
            theme_banner_text: mergedConfig?.announcement?.text || `Welcome to ${currentSettings?.cafe_name || 'Our Cafe'}`,
            theme_banner_active: 1,
            theme_config: JSON.stringify(mergedConfig)
          });
        } catch (_) { }
        broadcast('theme_updated', { active_theme: 'classic', theme_config: parsed, version: 1 });
        db.prepare('UPDATE festival_scheduler_state SET last_applied_theme_id = ?, last_tick = CURRENT_TIMESTAMP WHERE id = 1').run(classicTheme.id);
        return { applied: true, theme_id: classicTheme.id, theme_name: classicTheme.name, festival: 'Everyday Classic Emerald', reason: 'reverted to classic default' };
      }
      db.prepare('UPDATE festival_scheduler_state SET last_tick = CURRENT_TIMESTAMP WHERE id = 1').run();
      return { applied: false, reason: 'no active festival window' };
    }

    const theme = db.prepare('SELECT * FROM themes WHERE id = ?').get(best.schedule.theme_id);
    if (!theme) {
      db.prepare('UPDATE festival_scheduler_state SET last_tick = CURRENT_TIMESTAMP WHERE id = 1').run();
      return { applied: false, reason: 'theme not found' };
    }

    // Publish theme (reuse existing publish logic)
    const version = (db.prepare('SELECT COALESCE(MAX(version),0)+1 as v FROM theme_publications WHERE theme_id = ?').get(theme.id).v) || 1;
    db.prepare('UPDATE themes SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('published', theme.id);
    db.prepare('INSERT INTO theme_publications (theme_id, version, status) VALUES (?,?,?)').run(theme.id, version, 'active');
    db.prepare('UPDATE themes SET status = ? WHERE id != ? AND status = ?').run('archived', theme.id, 'published');
    let parsed = null;
    try { parsed = JSON.parse(theme.config); } catch (_) { }

    // Update settings table so digital menu gets updated theme presentation immediately
    try {
      const activeCafe = getActiveCafeId('townside');
      const currentSettings = getCafeSettings(activeCafe);
      let mergedConfig = parsed || {};
      if (currentSettings?.theme_config) {
        try {
          const curCfg = JSON.parse(currentSettings.theme_config);
          mergedConfig = {
            ...curCfg,
            ...parsed,
            section_banners: { ...(curCfg.section_banners || {}), ...(parsed?.section_banners || {}) },
            circle_foods: { ...(curCfg.circle_foods || {}), ...(parsed?.circle_foods || {}) },
            category_icons: { ...(curCfg.category_icons || {}), ...(parsed?.category_icons || {}) },
            hero_bg: curCfg.hero_bg || parsed?.hero_bg,
            logo: curCfg.logo || parsed?.logo,
            offers_title: curCfg.offers_title || parsed?.offers_title,
            offers_subtitle: curCfg.offers_subtitle || parsed?.offers_subtitle,
            offers_badge: curCfg.offers_badge || parsed?.offers_badge
          };
        } catch (_) { }
      }
      updateCafeSettings(activeCafe, {
        active_theme: theme.slug,
        theme_banner_text: (mergedConfig?.announcement?.text || best.schedule.festival_name),
        theme_banner_active: 1,
        theme_config: JSON.stringify(mergedConfig)
      });
      broadcast('theme_updated', { cafe_id: activeCafe, active_theme: theme.slug, theme_config: mergedConfig, version });
    } catch (e) {
      console.warn('Failed to update settings from festival scheduler:', e.message);
    }
    db.prepare('UPDATE festival_scheduler_state SET last_applied_theme_id = ?, last_tick = CURRENT_TIMESTAMP WHERE id = 1').run(theme.id);
    return { applied: true, theme_id: theme.id, theme_name: theme.name, festival: best.schedule.festival_name, reason: 'festival window active' };
  } catch (err) {
    console.error('Festival scheduler tick error:', err.message);
    return { applied: false, reason: 'error: ' + err.message };
  }
}

// Tick every 5 minutes
setInterval(runFestivalSchedulerTick, 5 * 60 * 1000);

// ── Festival Scheduler API ──
app.get('/api/festival-scheduler/state', (req, res) => {
  const state = db.prepare('SELECT * FROM festival_scheduler_state WHERE id = 1').get();
  const next = db.prepare('SELECT fs.*, t.name as theme_name FROM festival_schedules fs LEFT JOIN themes t ON t.id = fs.theme_id WHERE fs.enabled = 1 ORDER BY fs.festival_date ASC LIMIT 1').get();
  res.json({ success: true, state, next_scheduled: next || null });
});

app.post('/api/festival-scheduler/state', (req, res) => {
  const { enabled, manual_override_theme_id } = req.body;
  const current = db.prepare('SELECT * FROM festival_scheduler_state WHERE id = 1').get();
  const newEnabled = enabled !== undefined ? (enabled ? 1 : 0) : (current?.enabled ?? 1);
  const newOverride = manual_override_theme_id !== undefined ? (manual_override_theme_id || null) : current?.manual_override_theme_id;
  db.prepare('UPDATE festival_scheduler_state SET enabled = ?, manual_override_theme_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(newEnabled, newOverride);
  if (manual_override_theme_id !== undefined) runFestivalSchedulerTick();
  res.json({ success: true, enabled: newEnabled, manual_override_theme_id: newOverride });
});

app.get('/api/festival-schedules', (req, res) => {
  const rows = db.prepare('SELECT fs.*, t.name as theme_name, t.slug as theme_slug FROM festival_schedules fs LEFT JOIN themes t ON t.id = fs.theme_id ORDER BY fs.festival_date ASC').all();
  res.json({ success: true, schedules: rows });
});

app.post('/api/festival-schedules', (req, res) => {
  const { festival_name, festival_date, theme_id, days_before, days_after, priority, recurring, enabled, region, actor_name, actor_id } = req.body;
  if (!festival_name || !festival_date) return res.status(400).json({ error: 'festival_name and festival_date required' });
  // Validate date format
  if (!/^\d{4}-\d{2}-\d{2}$/.test(festival_date)) return res.status(400).json({ error: 'festival_date must be YYYY-MM-DD' });
  const info = db.prepare(`INSERT INTO festival_schedules (festival_name, festival_date, theme_id, days_before, days_after, priority, recurring, enabled, region)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    festival_name.trim(), festival_date, theme_id || null, days_before || 2, days_after || 2, priority || 5, recurring !== undefined ? (recurring ? 1 : 0) : 1, enabled !== undefined ? (enabled ? 1 : 0) : 1, region || 'IN'
  );
  auditLog(actor_id, actor_name || 'Owner', 'CREATE', 'festival_schedule', info.lastInsertRowid, null, req.body, `Created festival schedule "${festival_name.trim()}" on ${festival_date}`, festival_name.trim());
  res.json({ success: true, id: info.lastInsertRowid });
});

app.put('/api/festival-schedules/:id', (req, res) => {
  const { festival_name, festival_date, theme_id, days_before, days_after, priority, recurring, enabled, region, actor_name, actor_id } = req.body;
  const old = db.prepare('SELECT * FROM festival_schedules WHERE id = ?').get(req.params.id);
  if (!old) return res.status(404).json({ error: 'Schedule not found' });
  db.prepare(`UPDATE festival_schedules SET
    festival_name = COALESCE(?, festival_name),
    festival_date = COALESCE(?, festival_date),
    theme_id = COALESCE(?, theme_id),
    days_before = COALESCE(?, days_before),
    days_after = COALESCE(?, days_after),
    priority = COALESCE(?, priority),
    recurring = COALESCE(?, recurring),
    enabled = COALESCE(?, enabled),
    region = COALESCE(?, region),
    updated_at = CURRENT_TIMESTAMP
    WHERE id = ?`)
    .run(festival_name, festival_date, theme_id, days_before, days_after, priority, recurring !== undefined ? (recurring ? 1 : 0) : null, enabled !== undefined ? (enabled ? 1 : 0) : null, region, req.params.id);
  auditLog(actor_id, actor_name || 'Owner', 'UPDATE', 'festival_schedule', req.params.id, old, req.body, `Updated festival schedule "${old.festival_name}"`, festival_name || old.festival_name);
  res.json({ success: true });
});



app.delete('/api/festival-schedules/:id', (req, res) => {
  const { actor_name, actor_id } = req.body || {};
  const old = db.prepare('SELECT * FROM festival_schedules WHERE id = ?').get(req.params.id);
  if (!old) return res.status(404).json({ error: 'Schedule not found' });
  db.prepare('DELETE FROM festival_schedules WHERE id = ?').run(req.params.id);
  auditLog(actor_id, actor_name || 'Owner', 'DELETE', 'festival_schedule', req.params.id, old, null, `Deleted festival schedule "${old.festival_name}"`, old.festival_name);
  res.json({ success: true });
});



app.post('/api/festival-scheduler/tick', (req, res) => {
  const result = runFestivalSchedulerTick();
  res.json({ success: true, ...result });
});

app.post('/api/festival-scheduler/apply-theme-slug/:slug', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const { slug } = req.params;
  const theme = db.prepare('SELECT * FROM themes WHERE slug = ?').get(slug);
  if (!theme) return res.status(404).json({ error: 'Theme not found for slug ' + slug });

  let parsed = null;
  try { parsed = JSON.parse(theme.config); } catch (_) { }

  let mergedConfig = parsed || {};
  try {
    const currentSettings = getCafeSettings(cafeId);
    if (currentSettings?.theme_config) {
      try {
        const curCfg = JSON.parse(currentSettings.theme_config);
        mergedConfig = {
          ...curCfg,
          ...parsed,
          section_banners: { ...(curCfg.section_banners || {}), ...(parsed?.section_banners || {}) },
          circle_foods: { ...(curCfg.circle_foods || {}), ...(parsed?.circle_foods || {}) },
          category_icons: { ...(curCfg.category_icons || {}), ...(parsed?.category_icons || {}) },
          hero_bg: curCfg.hero_bg || parsed?.hero_bg,
          logo: curCfg.logo || parsed?.logo,
          offers_title: curCfg.offers_title || parsed?.offers_title,
          offers_subtitle: curCfg.offers_subtitle || parsed?.offers_subtitle,
          offers_badge: curCfg.offers_badge || parsed?.offers_badge
        };
      } catch (_) { }
    }
    updateCafeSettings(cafeId, {
      active_theme: theme.slug,
      theme_banner_text: (mergedConfig?.announcement?.text || theme.name),
      theme_banner_active: 1,
      theme_config: JSON.stringify(mergedConfig)
    });
  } catch (e) {
    console.warn('Failed to update settings with theme slug:', e.message);
  }

  broadcast('theme_updated', { cafe_id: cafeId, active_theme: theme.slug, theme_config: mergedConfig, version: Date.now() });
  db.prepare('UPDATE festival_scheduler_state SET last_applied_theme_id = ?, manual_override_theme_id = ?, last_tick = CURRENT_TIMESTAMP WHERE id = 1')
    .run(theme.id, theme.id);

  res.json({ success: true, theme_id: theme.id, theme_name: theme.name, slug: theme.slug, config: parsed });
});

// ==========================================
// 🎵 CAFE BACKGROUND MUSIC & PLAYLISTS API
// ==========================================
app.get('/api/music/playlists', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const list = db.prepare('SELECT * FROM cafe_playlists WHERE cafe_id = ? ORDER BY sort_order ASC, id ASC').all(cafeId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/music/playlists', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { title, url } = req.body;
    if (!title || !url) {
      return res.status(400).json({ error: 'Title and YouTube URL are required' });
    }

    const cleanUrl = url.trim();
    let embedUrl = '';
    const listMatch = cleanUrl.match(/[?&]list=([a-zA-Z0-9_-]+)/);
    const videoMatch = cleanUrl.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?.*v=|embed\/|v\/|live\/))([a-zA-Z0-9_-]{11})/);

    if (listMatch && !videoMatch) {
      embedUrl = `https://www.youtube.com/embed/videoseries?list=${listMatch[1]}&enablejsapi=1&autoplay=1`;
    } else if (videoMatch) {
      embedUrl = `https://www.youtube.com/embed/${videoMatch[1]}?enablejsapi=1&autoplay=1`;
      if (listMatch) embedUrl += `&list=${listMatch[1]}`;
    } else if (cleanUrl.includes('youtube.com/embed/')) {
      embedUrl = cleanUrl.includes('autoplay=1') ? cleanUrl : `${cleanUrl}${cleanUrl.includes('?') ? '&' : '?'}enablejsapi=1&autoplay=1`;
    } else if (/^[a-zA-Z0-9_-]{11}$/.test(cleanUrl)) {
      embedUrl = `https://www.youtube.com/embed/${cleanUrl}?enablejsapi=1&autoplay=1`;
    } else {
      return res.status(400).json({ error: 'Invalid YouTube link' });
    }

    const maxSort = db.prepare('SELECT MAX(sort_order) as m FROM cafe_playlists WHERE cafe_id = ?').get(cafeId)?.m || 0;
    const stmt = db.prepare(`
      INSERT INTO cafe_playlists (cafe_id, title, url, embed_url, sort_order)
      VALUES (?, ?, ?, ?, ?)
    `);
    const info = stmt.run(cafeId, title.trim(), cleanUrl, embedUrl, maxSort + 1);

    const created = db.prepare('SELECT * FROM cafe_playlists WHERE id = ?').get(info.lastInsertRowid);
    res.json({ success: true, playlist: created });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/music/playlists/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const id = Number(req.params.id);
    db.prepare('DELETE FROM cafe_playlists WHERE id = ? AND cafe_id = ?').run(id, cafeId);
    res.json({ success: true, message: 'Playlist deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 26. EXTRA DIPS & SAUCES MASTER HEAD SYSTEM
// ==========================================
app.get('/api/dips', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const list = db.prepare('SELECT * FROM extra_dips_master WHERE cafe_id = ? ORDER BY sort_order ASC, id ASC').all(cafeId);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/dips', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { id, name, price, icon, active, sort_order } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Dip name is required' });
    const dipPrice = Math.max(0, Number(price) || 0);
    const dipIcon = (icon && icon.trim()) ? icon.trim() : '🥫';
    const isActive = (active === 0 || active === false) ? 0 : 1;
    const sort = Number(sort_order) || 0;

    if (id) {
      db.prepare(`
        UPDATE extra_dips_master 
        SET name = ?, price = ?, icon = ?, active = ?, sort_order = ? 
        WHERE id = ? AND cafe_id = ?
      `).run(name.trim(), dipPrice, dipIcon, isActive, sort, id, cafeId);
      const updated = db.prepare('SELECT * FROM extra_dips_master WHERE id = ? AND cafe_id = ?').get(id, cafeId);
      return res.json({ success: true, dip: updated, message: 'Dip updated successfully' });
    } else {
      const info = db.prepare(`
        INSERT INTO extra_dips_master (cafe_id, name, price, icon, active, sort_order) 
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(cafeId, name.trim(), dipPrice, dipIcon, isActive, sort);
      const created = db.prepare('SELECT * FROM extra_dips_master WHERE id = ?').get(info.lastInsertRowid);
      return res.json({ success: true, dip: created, message: 'Dip created successfully' });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/dips/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const id = Number(req.params.id);
    db.prepare('DELETE FROM extra_dips_master WHERE id = ? AND cafe_id = ?').run(id, cafeId);
    res.json({ success: true, message: 'Dip deleted successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 27. DUAL WHATSAPP ENGINE & MULTI-CAFE DISPATCH SYSTEM
// ==========================================
app.get('/api/whatsapp/settings', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    res.json({
      chef_whatsapp: s.chef_whatsapp || '',
      whatsapp_auto_send_customer: s.whatsapp_auto_send_customer !== 0,
      whatsapp_auto_send_chef: s.whatsapp_auto_send_chef !== 0,
      whatsapp_auto_birthday: s.whatsapp_auto_birthday !== 0,
      whatsapp_birthday_message: s.whatsapp_birthday_message || '',
      whatsapp_gateway_url: s.whatsapp_gateway_url || '',
      whatsapp_auto_menu: s.whatsapp_auto_menu !== 0,
      whatsapp_menu_url: s.whatsapp_menu_url || getPublicMenuUrl(req, cafeId),
      whatsapp_auto_greeting: s.whatsapp_auto_greeting !== 0,
      whatsapp_greeting_message: s.whatsapp_greeting_message || '',
      whatsapp_auto_feedback: s.whatsapp_auto_feedback !== 0,
      whatsapp_feedback_message: s.whatsapp_feedback_message || '',
      whatsapp_auto_loyalty: s.whatsapp_auto_loyalty !== 0,
      whatsapp_loyalty_message: s.whatsapp_loyalty_message || '',
      whatsapp_incoming_bot: s.whatsapp_incoming_bot !== 0
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/settings', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const {
      chef_whatsapp,
      whatsapp_auto_send_customer,
      whatsapp_auto_send_chef,
      whatsapp_auto_birthday,
      whatsapp_birthday_message,
      whatsapp_gateway_url,
      whatsapp_auto_menu,
      whatsapp_menu_url,
      whatsapp_auto_greeting,
      whatsapp_greeting_message,
      whatsapp_auto_feedback,
      whatsapp_feedback_message,
      whatsapp_auto_loyalty,
      whatsapp_loyalty_message,
      whatsapp_incoming_bot
    } = req.body;

    updateCafeSettings(cafeId, {
      chef_whatsapp: (chef_whatsapp || '').trim(),
      whatsapp_auto_send_customer: whatsapp_auto_send_customer ? 1 : 0,
      whatsapp_auto_send_chef: whatsapp_auto_send_chef ? 1 : 0,
      whatsapp_auto_birthday: whatsapp_auto_birthday ? 1 : 0,
      whatsapp_birthday_message: (whatsapp_birthday_message || '').trim(),
      whatsapp_gateway_url: (whatsapp_gateway_url || '').trim(),
      whatsapp_auto_menu: whatsapp_auto_menu ? 1 : 0,
      whatsapp_menu_url: (whatsapp_menu_url || getPublicMenuUrl(req, cafeId)).trim(),
      whatsapp_auto_greeting: whatsapp_auto_greeting ? 1 : 0,
      whatsapp_greeting_message: (whatsapp_greeting_message || '').trim(),
      whatsapp_auto_feedback: whatsapp_auto_feedback ? 1 : 0,
      whatsapp_feedback_message: (whatsapp_feedback_message || '').trim(),
      whatsapp_auto_loyalty: whatsapp_auto_loyalty ? 1 : 0,
      whatsapp_loyalty_message: (whatsapp_loyalty_message || '').trim(),
      whatsapp_incoming_bot: whatsapp_incoming_bot ? 1 : 0
    });
    res.json({ success: true, message: 'WhatsApp settings saved' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Built-in WhatsApp API Gateway Endpoints ──

// Initialize advanced WA tables
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_message_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT DEFAULT 'text',
      recipient_phone TEXT,
      recipient_name TEXT,
      message TEXT,
      status TEXT DEFAULT 'sent',
      category TEXT DEFAULT 'manual',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS wa_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT DEFAULT 'custom',
      icon TEXT DEFAULT '📝',
      body TEXT NOT NULL,
      use_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS wa_auto_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      keyword TEXT NOT NULL,
      response TEXT NOT NULL,
      match_type TEXT DEFAULT 'contains',
      is_active INTEGER DEFAULT 1,
      trigger_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS wa_scheduled_broadcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      message TEXT NOT NULL,
      segment TEXT DEFAULT 'all',
      scheduled_at DATETIME,
      status TEXT DEFAULT 'pending',
      sent_count INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Seed default templates if empty
  // Starter templates and auto-replies are created per business when it is provisioned
  // (database.provisionNewCafeData), from that business's own menu and settings.
} catch (waTableErr) {
  console.warn('[WA Advanced] Table init warning:', waTableErr.message);
}

// Helper: log WA message (cafe scoped)
function logWAMessage(type, phone, name, message, status, category, cafeIdOverride) {
  try {
    const cafeId = cafeIdOverride || getActiveCafeId('townside');
    db.prepare('INSERT INTO wa_message_logs (cafe_id, type, recipient_phone, recipient_name, message, status, category) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(cafeId, type || 'text', phone || '', name || '', (message || '').slice(0, 500), status || 'sent', category || 'manual');
    broadcast('wa_message_logged', { cafe_id: cafeId, type, phone, name, message: (message || '').slice(0, 100), status, category, timestamp: new Date().toISOString() });
  } catch (_) { }
}

function getAuthSessionFromRequest(req) {
  if (req.authSession) {
    return {
      user_phone: req.authSession.user?.phone || '',
      role: req.authSession.role,
      cafe_id: req.authSession.cafeId,
      is_super_admin: req.authSession.isSuperAdmin
    };
  }
  const token = security.extractBearerToken(req) || (req.body?.token || '').trim();
  const sess = token ? security.verifySessionToken(db, token) : null;
  if (!sess) return null;
  return {
    user_phone: sess.user?.phone || '',
    role: sess.role,
    cafe_id: sess.cafeId,
    is_super_admin: sess.isSuperAdmin
  };
}

app.get('/api/whatsapp-gateway/status', (req, res) => {
  const scope = req.query.scope === 'system' ? 'system' : 'cafe';
  if (scope === 'system') {
    if (!req.authUser || !req.authUser.is_super_admin) {
      return res.status(403).json({ error: 'Platform Auth WhatsApp controls are restricted to SuperAdmin.' });
    }
    return res.json(waGateway.getSystemGateway().getStatus());
  }
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const st = waGateway.getCafeOpsStatus(cafeId);
  if (!req.authUser) {
    return res.json({ connected: !!st.connected, status: st.status || 'disconnected' });
  }
  return res.json(st);
});

// ── WA Analytics ──
app.get('/api/whatsapp-gateway/analytics', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const today = new Date().toISOString().slice(0, 10);
    const todaySent = db.prepare("SELECT count(*) as c FROM wa_message_logs WHERE cafe_id = ? AND date(created_at) = ? AND status = 'sent'").get(cafeId, today)?.c || 0;
    const totalSent = db.prepare("SELECT count(*) as c FROM wa_message_logs WHERE cafe_id = ? AND status = 'sent'").get(cafeId)?.c || 0;
    const totalFailed = db.prepare("SELECT count(*) as c FROM wa_message_logs WHERE cafe_id = ? AND status = 'failed'").get(cafeId)?.c || 0;
    const byCategory = db.prepare("SELECT category, count(*) as cnt FROM wa_message_logs WHERE cafe_id = ? GROUP BY category ORDER BY cnt DESC").all(cafeId);
    const recentLogs = db.prepare("SELECT * FROM wa_message_logs WHERE cafe_id = ? ORDER BY id DESC LIMIT 20").all(cafeId);
    const totalCustomers = db.prepare("SELECT count(*) as c FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1").get(cafeId)?.c || 0;
    const scheduledPending = db.prepare("SELECT count(*) as c FROM wa_scheduled_broadcasts WHERE cafe_id = ? AND status = 'pending'").get(cafeId)?.c || 0;
    res.json({ todaySent, totalSent, totalFailed, byCategory, recentLogs, totalCustomers, scheduledPending });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── WA Templates CRUD ──
app.get('/api/whatsapp-gateway/templates', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    res.json(db.prepare('SELECT * FROM wa_templates WHERE cafe_id = ? ORDER BY use_count DESC, id DESC').all(cafeId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/whatsapp-gateway/templates', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { name, category, icon, body } = req.body;
    if (!name || !body) return res.status(400).json({ error: 'Name and body required' });
    const r = db.prepare('INSERT INTO wa_templates (cafe_id, name, category, icon, body) VALUES (?, ?, ?, ?, ?)').run(cafeId, name, category || 'custom', icon || '📝', body);
    res.json({ success: true, id: r.lastInsertRowid });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/whatsapp-gateway/templates/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    db.prepare('DELETE FROM wa_templates WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// 🤖 Gemini AI WhatsApp Message & Template Generator

// 🧠 Gemini AI Auto-Detect Category & Tone from Rough Scrap Notes
app.post('/api/whatsapp-gateway/auto-detect-tone', async (req, res) => {
  try {
    const { rough_notes } = req.body;
    if (!rough_notes || !rough_notes.trim()) {
      return res.status(400).json({ error: 'Rough scrap notes required' });
    }

    if (!geminiService || !geminiService.getApiKey || !geminiService.getApiKey()) {
      return res.json({
        category: 'offer',
        tone: 'Exciting & Viral',
        reason: 'Default fallback (Gemini API key not configured)'
      });
    }

    const prompt = `Analyze the following rough notes written by a cafe owner and determine the optimal Marketing Category and Tone / Style.

ROUGH NOTES:
"${rough_notes.trim()}"

Categories available:
- offer (Discounts, BOGO, Combos, Price drops)
- menu (New dish launch, Specialty items, Chef specials)
- greeting (Festivals, Diwali, New Year, Morning/Evening greetings)
- loyalty (Cashback, Rewards, Points balance)
- feedback (Google review requests, Star ratings, Experience survey)

Tones available:
- Exciting & Viral (Urgent, energetic, hype, emojis)
- Warm & Welcoming (Polite, hospitable, cozy, heartfelt)
- Urgent & Limited Time (Countdown, FOMO, today only, expiring)
- Festive & Celebratory (Celebratory, blessing, cultural warmth)
- Professional & Elegant (Clean, premium, sophisticated)

Return strict JSON only:
{
  "category": "offer",
  "tone": "Exciting & Viral",
  "reason": "Brief 1-sentence reason why this matches"
}`;

    const aiRes = await geminiService.generateJSON({
      prompt,
      systemInstruction: `You are an expert AI Marketing Director for ${tenantBrandName(req.cafeId)}. Analyze the scrap notes and choose the most effective category and tone.`,
      module: 'whatsapp_gateway'
    });

    if (aiRes && aiRes.success && aiRes.data) {
      return res.json(aiRes.data);
    }

    res.json({ category: 'offer', tone: 'Exciting & Viral' });
  } catch (err) {
    console.warn('auto-detect-tone error:', err.message);
    res.json({ category: 'offer', tone: 'Exciting & Viral', error: err.message });
  }
});

app.post('/api/whatsapp-gateway/generate-ai-template', async (req, res) => {
  try {
    let { rough_notes, category, tone } = req.body;
    if (!rough_notes || !rough_notes.trim()) {
      return res.status(400).json({ error: 'Rough notes or concept required' });
    }
    const isAutoCategory = !category || category === 'auto';
    const isAutoTone = !tone || tone === 'auto';

    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';
    const menuUrl = s.whatsapp_menu_url || getPublicMenuUrl(req, cafeId);

    let aiResult = null;

    if (geminiService && geminiService.getApiKey && geminiService.getApiKey()) {
      try {
        const prompt = `Convert the following rough notes / scrap ideas from a cafe owner into a high-converting, professional, emoji-rich WhatsApp marketing template.

ROUGH NOTES / SCRAP IDEA:
"${rough_notes.trim()}"

CAFE CONTEXT:
${businessProfile.describeForAI(getBusinessProfile(cafeId, menuUrl))}
- Requested Tone: ${isAutoTone ? 'Analyze the scrap notes and choose the most impactful tone (Exciting & Viral, Warm & Welcoming, Urgent, Festive, or Elegant)' : tone}
- Preferred Category: ${isAutoCategory ? 'Analyze the scrap notes and choose the most suitable category (offer, menu, greeting, loyalty, feedback)' : category}

REQUIREMENTS:
1. Include customer personalization tag: {name}
2. Use authentic WhatsApp formatting: *bold*, _italics_
3. Add appropriate food emojis (🍕, ☕, 🍔, 🎁, 🎉, etc.)
4. Include a clear, compelling Call-To-Action (CTA) with the menu link
5. Generate a catchy template title and a single representative emoji icon

Return strict JSON with this exact structure:
{
  "name": "Catchy Title (max 40 chars)",
  "category": "${isAutoCategory ? 'DETECTED_CATEGORY_HERE' : category}",
  "tone": "${isAutoTone ? 'DETECTED_TONE_HERE' : tone}",
  "icon": "🍕",
  "body": "Formatted WhatsApp text with *bold*, emojis and {name} tag"
}`;

        aiResult = await geminiService.generateJSON({
          prompt,
          systemInstruction: 'You are an expert restaurant marketing copywriter who creates high-converting WhatsApp broadcasts and promotional messages.',
          temperature: 0.7
        });
      } catch (geminiErr) {
        console.warn('Gemini AI template generation error, using smart generator:', geminiErr.message);
      }
    }

    // Smart heuristic generator fallback if Gemini API is offline/unconfigured
    if (!aiResult || !aiResult.body) {
      const raw = rough_notes.trim();
      const cat = category || 'offer';
      const iconMap = { offer: '🍕', greeting: '🎉', loyalty: '💎', feedback: '⭐', menu: '📋', custom: '✨' };
      const chosenIcon = iconMap[cat] || '✨';

      const hasDiscount = raw.match(/(\d+)%\s*(off|discount)/i);
      const promoCode = hasDiscount ? `SAVE${hasDiscount[1]}` : '';
      const fbProfile = getBusinessProfile(cafeId, menuUrl);
      const fbWhere = [fbProfile.address, fbProfile.city].filter(Boolean).join(', ');

      aiResult = {
        name: raw.length > 35 ? raw.slice(0, 32) + '...' : raw,
        category: cat,
        icon: chosenIcon,
        body: `${chosenIcon} *Special Announcement from ${cafeName}!* 🎉\n\n` +
          `Hi *{name}*! We have something delightful for you:\n\n` +
          `✨ *${raw}*\n\n` +
          (promoCode ? `🎁 Use Promo Code: *${promoCode}*\n` : '') +
          (fbWhere ? `📍 Location: ${fbWhere}\n` : '') +
          `👉 *Order Online / View Menu:* ${menuUrl}\n\n` +
          (fbProfile.pureVeg ? `Freshly made, 100% Pure Vegetarian! 🌸☕\n` : `Freshly made for you! 🌸☕\n`) +
          `We look forward to serving you!`
      };
    }

    res.json({ success: true, template: aiResult });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── WA Auto-Reply Rules CRUD ──
app.get('/api/whatsapp-gateway/auto-replies', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    res.json(db.prepare('SELECT * FROM wa_auto_replies WHERE cafe_id = ? ORDER BY is_active DESC, trigger_count DESC').all(cafeId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/whatsapp-gateway/auto-replies', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { keyword, response, match_type } = req.body;
    if (!keyword || !response) return res.status(400).json({ error: 'Keyword and response required' });
    const r = db.prepare('INSERT INTO wa_auto_replies (cafe_id, keyword, response, match_type) VALUES (?, ?, ?, ?)').run(cafeId, keyword, response, match_type || 'contains');
    res.json({ success: true, id: r.lastInsertRowid });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.patch('/api/whatsapp-gateway/auto-replies/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { is_active, keyword, response } = req.body;
    if (is_active !== undefined) {
      db.prepare('UPDATE wa_auto_replies SET is_active = ? WHERE id = ? AND cafe_id = ?').run(is_active ? 1 : 0, req.params.id, cafeId);
    }
    if (keyword) db.prepare('UPDATE wa_auto_replies SET keyword = ? WHERE id = ? AND cafe_id = ?').run(keyword, req.params.id, cafeId);
    if (response) db.prepare('UPDATE wa_auto_replies SET response = ? WHERE id = ? AND cafe_id = ?').run(response, req.params.id, cafeId);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/whatsapp-gateway/auto-replies/:id', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    db.prepare('DELETE FROM wa_auto_replies WHERE id = ? AND cafe_id = ?').run(req.params.id, cafeId);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── WA Message Logs ──
app.get('/api/whatsapp-gateway/logs', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const limit = parseInt(req.query.limit) || 50;
    const logs = db.prepare('SELECT * FROM wa_message_logs WHERE cafe_id = ? ORDER BY id DESC LIMIT ?').all(cafeId, limit);
    res.json(logs);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── WA Settings ──
app.get('/api/whatsapp-gateway/settings', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    res.json({
      auto_bill: s.whatsapp_auto_send_customer !== 0,
      auto_kot: s.whatsapp_auto_send_chef !== 0,
      auto_menu: s.whatsapp_auto_menu !== 0,
      auto_greeting: s.whatsapp_auto_greeting !== 0,
      auto_loyalty: s.whatsapp_auto_loyalty !== 0,
      auto_feedback: s.whatsapp_auto_feedback !== 0,
      auto_birthday: s.whatsapp_auto_birthday !== 0,
      incoming_bot: s.whatsapp_incoming_bot !== 0,
      auto_prep_remind: (s.wa_auto_prep_remind || 0) !== 0,
      chef_phone: s.chef_whatsapp || '',
      menu_url: s.whatsapp_menu_url || getPublicMenuUrl(req, cafeId)
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/whatsapp-gateway/settings', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { auto_bill, auto_kot, auto_menu, auto_greeting, auto_loyalty, auto_feedback, auto_birthday, incoming_bot, auto_prep_remind, chef_phone, menu_url } = req.body;
    const patch = {
      whatsapp_auto_send_customer: auto_bill ? 1 : 0,
      whatsapp_auto_send_chef: auto_kot ? 1 : 0,
      whatsapp_auto_menu: auto_menu ? 1 : 0,
      whatsapp_auto_greeting: auto_greeting ? 1 : 0,
      whatsapp_auto_loyalty: auto_loyalty ? 1 : 0,
      whatsapp_auto_feedback: auto_feedback ? 1 : 0,
      whatsapp_auto_birthday: auto_birthday ? 1 : 0,
      whatsapp_incoming_bot: incoming_bot ? 1 : 0,
      wa_auto_prep_remind: auto_prep_remind ? 1 : 0
    };
    if (chef_phone) patch.chef_whatsapp = chef_phone;
    if (menu_url) patch.whatsapp_menu_url = menu_url;
    updateCafeSettings(cafeId, patch);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── WA Ignore List (Personal / Family Contacts Protection) ──
app.get('/api/whatsapp-gateway/ignore-list', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    db.exec(`CREATE TABLE IF NOT EXISTS wa_bot_ignore_list (phone TEXT PRIMARY KEY, cafe_id TEXT DEFAULT 'townside', name TEXT, reason TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    const list = db.prepare('SELECT * FROM wa_bot_ignore_list WHERE cafe_id = ? ORDER BY created_at DESC').all(cafeId);
    res.json({ success: true, list });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/whatsapp-gateway/ignore-list', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { phone, name, reason } = req.body || {};
    const clean = (phone || '').replace(/\D/g, '').slice(-10);
    if (!clean || clean.length < 10) return res.status(400).json({ error: 'Valid 10-digit mobile number required' });
    db.exec(`CREATE TABLE IF NOT EXISTS wa_bot_ignore_list (phone TEXT PRIMARY KEY, cafe_id TEXT DEFAULT 'townside', name TEXT, reason TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    db.prepare(`INSERT OR REPLACE INTO wa_bot_ignore_list (phone, cafe_id, name, reason) VALUES (?, ?, ?, ?)`).run(`${cafeId}:${clean}`, cafeId, name || 'Personal Contact', reason || 'Family/Personal');
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/whatsapp-gateway/ignore-list/:phone', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const clean = (req.params.phone || '').replace(/\D/g, '').slice(-10);
    if (clean) {
      db.prepare(`DELETE FROM wa_bot_ignore_list WHERE cafe_id = ? AND phone LIKE ?`).run(cafeId, `%${clean}%`);
    }
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── WA Segmented Broadcast ──
app.post('/api/whatsapp-gateway/broadcast-segment', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { message, segment, template_id } = req.body;
    if (!message) return res.status(400).json({ error: 'Message required' });

    let targets = [];
    if (segment === 'vip') {
      targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1 AND loyalty_points >= 100 ORDER BY loyalty_points DESC").all(cafeId);
    } else if (segment === 'new') {
      targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1 AND created_at >= datetime('now', '-30 days')").all(cafeId);
    } else if (segment === 'birthday_month') {
      const mm = String(new Date().getMonth() + 1).padStart(2, '0');
      targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1 AND dob LIKE ?").all(cafeId, `%-${mm}-%`);
    } else if (segment === 'inactive') {
      targets = db.prepare(`SELECT c.id, c.name, c.phone FROM customers c 
        WHERE c.cafe_id = ? AND c.phone IS NOT NULL AND c.active = 1 
        AND c.id NOT IN (SELECT DISTINCT customer_id FROM orders WHERE cafe_id = ? AND customer_id IS NOT NULL AND created_at >= datetime('now', '-60 days'))`).all(cafeId, cafeId);
    } else {
      targets = db.prepare("SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1").all(cafeId);
    }

    targets = targets.filter(t => t.phone && t.phone.replace(/\D/g, '').length >= 10);

    if (template_id) {
      db.prepare('UPDATE wa_templates SET use_count = use_count + 1 WHERE id = ? AND cafe_id = ?').run(template_id, cafeId);
    }

    res.json({ success: true, queued: targets.length, segment });

    (async () => {
      let sent = 0, failed = 0;
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        try {
          const msg = renderBusinessText(cafeId, message).replace(/{name}/gi, t.name || 'Valued Guest');
          await waGateway.sendCafeTextMessage(cafeId, t.phone, msg);
          logWAMessage('text', t.phone, t.name, msg, 'sent', `broadcast_${segment}`, cafeId);
          sent++;
        } catch (e) {
          logWAMessage('text', t.phone, t.name, message, 'failed', `broadcast_${segment}`, cafeId);
          failed++;
        }
        await new Promise(r => setTimeout(r, 2500));
      }
      broadcast('wa_broadcast_complete', { cafe_id: cafeId, segment, sent, failed, total: targets.length });
    })();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/connect', async (req, res) => {
  try {
    const scope = (req.body?.scope || req.query.scope) === 'system' ? 'system' : 'cafe';
    const cafeId = req.cafeId || getActiveCafeId('townside');
    if (scope === 'system') {
      const sess = getAuthSessionFromRequest(req);
      const isSuper = !!(req.authUser && req.authUser.is_super_admin);
      if (!isSuper) return res.status(403).json({ error: 'Platform Auth WhatsApp controls are restricted to SuperAdmin.' });
      const gw = waGateway.getSystemGateway();
      await gw.init(true);
      return res.json({ success: true, status: gw.getStatus() });
    }
    const gw = waGateway.getCafeGateway(cafeId);
    await gw.init(true);
    res.json({ success: true, status: waGateway.getCafeOpsStatus(cafeId) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/pairing-code', async (req, res) => {
  try {
    const { phone, scope: bodyScope } = req.body || {};
    if (!phone) return res.status(400).json({ error: '10-digit WhatsApp mobile number required' });
    const scope = (bodyScope || req.query.scope) === 'system' ? 'system' : 'cafe';
    const cafeId = req.cafeId || getActiveCafeId('townside');

    const sess = getAuthSessionFromRequest(req);
    const isSuper = !!(req.authUser && req.authUser.is_super_admin);
    const isCafeAdmin = !!(sess && (isSuper || !sess.cafe_id || sess.cafe_id === cafeId));

    if (scope === 'system') {
      if (!isSuper) {
        return res.status(403).json({ success: false, error: 'System Auth WhatsApp pairing is restricted to Platform SuperAdmin only.' });
      }
      const result = await waGateway.getSystemGateway().requestPairingCode(phone, true);
      return res.json(result);
    }

    const result = await waGateway.getCafeGateway(cafeId).requestPairingCode(phone, isCafeAdmin);
    res.json(result);
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/whatsapp-gateway/logout', async (req, res) => {
  try {
    const scope = (req.body?.scope || req.query.scope) === 'system' ? 'system' : 'cafe';
    const cafeId = req.cafeId || getActiveCafeId('townside');
    if (scope === 'system') {
      const sess = getAuthSessionFromRequest(req);
      const isSuper = !!(req.authUser && req.authUser.is_super_admin);
      if (!isSuper) return res.status(403).json({ error: 'Platform Auth WhatsApp controls are restricted to SuperAdmin.' });
      const result = await waGateway.getSystemGateway().logout();
      return res.json(result);
    }
    const result = await waGateway.getCafeGateway(cafeId).logout();
    broadcast('whatsapp_gateway_status', waGateway.getCafeOpsStatus(cafeId));
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/send-test', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const { phone, message } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone required' });
    const testMsg = message || `✅ *${s.cafe_name || 'Cafe'} WhatsApp Test!* \n\nYour 24x7 Cafe Operations WhatsApp is LIVE & Connected! 🤖☕\n\nBills, KOTs, Offers & Auto-Reply Bot run from your own business number! ❤️`;
    const result = await waGateway.sendCafeTextMessage(cafeId, phone, testMsg);
    logWAMessage('text', phone, '', testMsg, 'sent', 'test', cafeId);
    res.json({ success: true, result });
  } catch (err) {
    logWAMessage('text', req.body?.phone, '', req.body?.message, 'failed', 'test');
    res.status(500).json({ error: err.message });
  }
});

// ── WA Birthday Check & Sample Test ──
app.post('/api/whatsapp-gateway/birthday-check', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';

    if (req.body && req.body.phone) {
      const cleanPhone = String(req.body.phone).replace(/\D/g, '').slice(-10);
      if (cleanPhone.length >= 10) {
        const testMsg = `🎂 *Happy Birthday, Valued Guest!* 🎉\n\n` +
          `Warmest wishes from everyone at *${cafeName}*! 🥳\n` +
          `Enjoy flat *15% OFF* on all gourmet treats today with promo code: *BDAY15*! ✨\n\n` +
          `Have a fabulous celebration! 🎈🍰`;
        const result = await waGateway.sendCafeTextMessage(cafeId, cleanPhone, testMsg);
        logWAMessage('text', cleanPhone, 'Test Customer', testMsg, 'sent', 'birthday_test', cafeId);
        return res.json({ success: true, sent: 1, total: 1, test: true, result });
      }
    }

    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const customers = db.prepare(`SELECT * FROM customers WHERE cafe_id = ? AND (dob LIKE ? OR dob LIKE ?) AND phone IS NOT NULL AND active = 1`).all(cafeId, `%-${mm}-${dd}`, `%/${dd}/${mm}%`);
    let sent = 0;
    for (const c of customers) {
      if (!c.phone || c.phone.replace(/\D/g, '').length < 10) continue;
      const msg = `🎂 *Happy Birthday, ${c.name || 'Valued Guest'}!* 🎉\n\nWarmest wishes from *${cafeName}*! 🥳\nEnjoy flat *15% OFF* today!\n🏷️ Code: *BDAY15*\n\nHave a fabulous day! 🎈✨`;
      try { await waGateway.sendCafeTextMessage(cafeId, c.phone, msg); logWAMessage('text', c.phone, c.name, msg, 'sent', 'birthday', cafeId); sent++; await new Promise(r => setTimeout(r, 2000)); } catch (_) { }
    }
    res.json({ success: true, sent, total: customers.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

function buildTextBillReceipt(order, items, settings = {}, baseUrl = 'https://townsidecafe.in') {
  const cafeName = settings.cafe_name || 'Our Cafe';
  const orderNo = order.order_number || order.id;
  const itemLines = (items || []).map(it => {
    const lineAmt = Number(it.line_total || (it.price || it.unit_price || 0) * (it.qty || 1)).toFixed(2);
    return `• ${it.qty || 1}x ${it.name} — ₹${lineAmt}`;
  }).join('\n');

  let text = `🧾 *${cafeName} — Digital Bill #${orderNo}*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `👤 Guest: ${order.customer_name || 'Valued Guest'}\n` +
    `🪑 Type: ${(order.type || 'dine_in').toUpperCase()}\n\n` +
    `📋 *Order Items:*\n${itemLines || '• Order Items'}\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `Subtotal: ₹${Number(order.subtotal || order.total || 0).toFixed(2)}\n`;
  if (Number(order.discount || 0) > 0) text += `Discount: -₹${Number(order.discount).toFixed(2)}\n`;
  if (Number(order.tax || 0) > 0) text += `Tax (GST): ₹${Number(order.tax).toFixed(2)}\n`;
    const billTok = security.makeTrackingToken(db, 'slip', orderNo, order.cafe_id || getActiveCafeId('townside'));
    const billLink = (order.cafe_id && order.cafe_id !== 'townside')
      ? `${baseUrl}/slip/bill/${orderNo}?cafe=${encodeURIComponent(order.cafe_id)}&t=${encodeURIComponent(billTok)}`
      : `${baseUrl}/slip/bill/${orderNo}?t=${encodeURIComponent(billTok)}`;
    text += `💰 *Grand Total: ₹${Number(order.total || 0).toFixed(2)}*\n` +
      `💳 Payment: ${(order.payment_method || 'CASH').toUpperCase()} (${(order.payment_status || 'PAID').toUpperCase()})\n` +
      `📄 Online Slip: ${billLink}\n\n` +
    `✨ Thank you for dining with *${cafeName}*! Visit again soon! 💖`;
  return text;
}

// ── WA Bill Receipt / Thermal Slip (Supports both /send-bill and /send-slip) ──
const handleSendBillOrSlip = async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { order_id, phone } = req.body || {};
    let order = null;
    if (order_id) {
      order = db.prepare('SELECT * FROM orders WHERE cafe_id = ? AND (id = ? OR order_number = ?)').get(cafeId, order_id, order_id);
    }
    if (!order) {
      order = db.prepare('SELECT * FROM orders WHERE cafe_id = ? ORDER BY id DESC LIMIT 1').get(cafeId);
    }
    if (!order) return res.status(404).json({ error: 'No orders found in database to generate bill slip.' });

    const targetPhone = phone || order.customer_phone;
    if (!targetPhone) return res.status(400).json({ error: 'Customer phone number required' });

    const items = enrichOrderItems(order.id);
    const settings = getCafeSettings(cafeId);
    const cafeName = settings.cafe_name || 'Our Cafe';
    const baseUrl = getPublicBaseUrl(req);
    const slipIdent = order.order_number || order.id;
    const slipTok = security.makeTrackingToken(db, 'slip', slipIdent, cafeId);
    const slipUrl = cafeId === 'townside'
      ? `${baseUrl}/slip/bill/${slipIdent}?t=${encodeURIComponent(slipTok)}`
      : `${baseUrl}/slip/bill/${slipIdent}?cafe=${encodeURIComponent(cafeId)}&t=${encodeURIComponent(slipTok)}`;
    const caption = `🧾 *${cafeName} — Bill Receipt #${order.order_number || order.id}*\n` +
      `👤 Guest: ${order.customer_name || 'Valued Guest'}\n` +
      `💰 Grand Total: ₹${Number(order.total).toFixed(2)} (${(order.payment_method || 'CASH').toUpperCase()})\n` +
      `📄 Online Slip: ${slipUrl}\n` +
      `✨ Thank you for dining with ${cafeName}! Visit again soon! 💖`;

    let result;
    try {
      const svg = generateThermalBillSVG(order, items, settings);
      const png = await renderSvgToPngOrNull(svg);
      if (!png) throw new Error('PNG renderer unavailable');
      result = await waGateway.sendCafeImageMessage(cafeId, targetPhone, png, caption);
      logWAMessage('image', targetPhone, order.customer_name || 'Valued Guest', caption, 'sent', 'bill_receipt', cafeId);
    } catch (imgErr) {
      console.warn('[WA Send-Bill Image Fallback -> Text]:', imgErr.message);
      const textBill = buildTextBillReceipt(order, items, settings, baseUrl);
      result = await waGateway.sendCafeTextMessage(cafeId, targetPhone, textBill);
      logWAMessage('text', targetPhone, order.customer_name || 'Valued Guest', textBill, 'sent', 'bill_receipt_text', cafeId);
    }
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
app.post('/api/whatsapp-gateway/send-bill', handleSendBillOrSlip);
app.post('/api/whatsapp-gateway/send-slip', handleSendBillOrSlip);

app.post('/api/whatsapp-gateway/send-kot', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { order_id, phone } = req.body || {};
    const settings = getCafeSettings(cafeId);
    const targetPhone = phone || settings.chef_whatsapp || '';
    if (!targetPhone) return res.status(400).json({ error: 'Chef WhatsApp number not configured for this cafe.' });

    let order = null;
    if (order_id) {
      order = db.prepare('SELECT * FROM orders WHERE cafe_id = ? AND (id = ? OR order_number = ?)').get(cafeId, order_id, order_id);
    }
    if (!order) {
      order = db.prepare('SELECT * FROM orders WHERE cafe_id = ? ORDER BY id DESC LIMIT 1').get(cafeId);
    }
    if (!order) return res.status(404).json({ error: 'Order not found' });

    let items = enrichOrderItems(order.id);
    if (!items.length) {
      const kt = db.prepare('SELECT items FROM kitchen_tickets WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order.id);
      if (kt && kt.items) {
        try {
          const parsed = typeof kt.items === 'string' ? JSON.parse(kt.items) : kt.items;
          if (Array.isArray(parsed)) items = parsed;
        } catch (_) { }
      }
    }

    const manualKotItemsList = items.map(it => {
      const subs = getDishSubItems(it, db);
      const custs = (it.customizations || []).filter(c => c.customization_type !== 'meal_choice').map(c => c.name || c.label || c).filter(Boolean);
      let line = `• ${it.qty || 1}x *${it.name}*`;
      if (subs && subs.length > 0) line += '\n' + subs.map(s => `   ↳ ${s}`).join('\n');
      if (custs.length > 0) line += `\n   ↳ + ${custs.join(', ')}`;
      if (it.notes) line += `\n   ↳ 📝 ${it.notes}`;
      return line;
    }).join('\n');

    const baseUrl = getPublicBaseUrl(req);
    const kotIdent = order.order_number || order.id;
    const kotTok = security.makeTrackingToken(db, 'slip', kotIdent, cafeId);
    const kotSlipUrl = `${baseUrl}/slip/kot/${kotIdent}?${cafeId === 'townside' ? '' : 'cafe=' + encodeURIComponent(cafeId) + '&'}t=${encodeURIComponent(kotTok)}`;
    const caption = `🍳 *K.O.T. TICKET #${order.order_number || order.id}* (${settings.cafe_name || 'Cafe'})\n` +
      `🪑 Type: ${(order.type || 'dine_in').toUpperCase()}\n` +
      `⏱️ Ready: ${order.estimated_ready_min || order.estimated_prep_time || 15}–${order.estimated_ready_max || ((order.estimated_prep_time || 15) + 5)} Mins\n\n` +
      `👨‍🍳 *Dishes to Prepare:*\n${manualKotItemsList || '• Order Items'}\n` +
      `📄 Online KOT: ${kotSlipUrl}`;

    let result;
    try {
      const svg = generateThermalKotSVG(order, items, settings);
      const png = await renderSvgToPngOrNull(svg);
      if (!png) throw new Error('PNG renderer unavailable');
      result = await waGateway.sendCafeImageMessage(cafeId, targetPhone, png, caption);
      logWAMessage('image', targetPhone, 'Kitchen Chef', caption, 'sent', 'kot_ticket', cafeId);
    } catch (imgErr) {
      console.warn('[WA Send-KOT Image Fallback -> Text]:', imgErr.message);
      result = await waGateway.sendCafeTextMessage(cafeId, targetPhone, caption);
      logWAMessage('text', targetPhone, 'Kitchen Chef', caption, 'sent', 'kot_ticket_text', cafeId);
    }
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/check-birthdays', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const todayMMDD = `-${mm}-${dd}`;

    const customers = db.prepare(`
      SELECT * FROM customers 
      WHERE cafe_id = ? AND (dob LIKE ? OR dob LIKE ?)
    `).all(cafeId, `%${todayMMDD}`, `%/${dd}/${mm}%`);

    const results = [];
    const settings = getCafeSettings(cafeId);
    const cafeName = settings.cafe_name || 'Our Cafe';
    const menuUrl = settings.whatsapp_menu_url || getPublicMenuUrl(req, cafeId);

    for (const cust of customers) {
      if (!cust.phone || cust.phone.length < 10) continue;
      const wishText = `🎂 *Happy Birthday, ${cust.name || 'Valued Guest'}!* 🎉\n\n` +
        `Warmest birthday wishes from all of us at *${cafeName}*! 🥳\n` +
        `May your day be filled with happiness, sweet treats, and great vibes!\n\n` +
        `🎁 *Special Birthday Gift for You:*\n` +
        `Enjoy flat *15% OFF* on your celebration treats today at ${cafeName}!\n` +
        `🏷️ Promo Code: *BDAY15*\n\n` +
        `Show this message at the billing counter or view menu:\n` +
        `🌐 ${menuUrl}\n\n` +
        `Have a fabulous birthday! 🎈✨`;

      try {
        const sent = await waGateway.sendCafeTextMessage(cafeId, cust.phone, wishText);
        results.push({ customer: cust.name, phone: cust.phone, status: 'sent', id: sent.messageId });
        await new Promise(r => setTimeout(r, 2000));
      } catch (sendErr) {
        results.push({ customer: cust.name, phone: cust.phone, status: 'failed', error: sendErr.message });
      }
    }

    res.json({ success: true, count: customers.length, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/broadcast', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { message, customer_ids, send_to_all } = req.body;
    if (!message) return res.status(400).json({ error: 'Message text is required' });

    let targets = [];
    if (send_to_all) {
      targets = db.prepare('SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1').all(cafeId);
    } else if (Array.isArray(customer_ids) && customer_ids.length > 0) {
      const placeholders = customer_ids.map(() => '?').join(',');
      targets = db.prepare(`SELECT id, name, phone FROM customers WHERE cafe_id = ? AND id IN (${placeholders})`).all(cafeId, ...customer_ids);
    } else {
      targets = db.prepare('SELECT id, name, phone FROM customers WHERE cafe_id = ? AND phone IS NOT NULL AND active = 1 LIMIT 50').all(cafeId);
    }

    targets = targets.filter(t => t.phone && t.phone.replace(/\D/g, '').length >= 10);

    res.json({
      success: true,
      message: `Broadcast queued for ${targets.length} customers`,
      total: targets.length
    });

    (async () => {
      for (let i = 0; i < targets.length; i++) {
        const target = targets[i];
        try {
          const personalizedMsg = renderBusinessText(cafeId, message).replace(/{name}/gi, target.name || 'Valued Guest');
          await waGateway.sendCafeTextMessage(cafeId, target.phone, personalizedMsg);
          console.log(`[WA Broadcast:${cafeId}] (${i + 1}/${targets.length}) Sent to ${target.phone}`);
        } catch (e) {
          console.warn(`[WA Broadcast:${cafeId}] (${i + 1}/${targets.length}) Failed for ${target.phone}:`, e.message);
        }
        await new Promise(r => setTimeout(r, 2500));
      }
    })();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Specific WhatsApp 1-Click Automation Senders ──
app.post('/api/whatsapp-gateway/send-menu', async (req, res) => {
  try {
    const { phone, customer_name } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';
    const menuUrl = s.whatsapp_menu_url || getPublicMenuUrl(req, cafeId);

    const menuMsg = `📋 *${cafeName} — Digital Menu & Catalog* ☕\n\n` +
      `Hi *${customer_name || 'Valued Guest'}*! Explore our fresh gourmet menu with live photos, combos & custom sizes:\n\n` +
      `👉 *Browse Menu & Place Order:* ${menuUrl}\n\n` +
      `We look forward to serving you! 💖`;

    const sent = await waGateway.sendCafeTextMessage(cafeId, phone, menuMsg);
    logWAMessage('text', phone, customer_name || '', menuMsg, 'sent', 'menu', cafeId);
    res.json({ success: true, message: 'Digital Menu sent successfully', result: sent });
  } catch (err) {
    logWAMessage('text', req.body?.phone, '', '', 'failed', 'menu');
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/send-greeting', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { phone, customer_name, custom_text } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';
    const menuUrl = s.whatsapp_menu_url || getPublicMenuUrl(req, cafeId);

    const greetingText = custom_text || s.whatsapp_greeting_message ||
      `👋 *Namaste & Welcome to ${cafeName}!* ☕✨\n\n` +
      `Hi *${customer_name || 'Valued Guest'}*! We are delighted to welcome you to our cafe family.\n` +
      `Enjoy delicious handcrafted delicacies, cozy atmosphere, and warm hospitality.\n\n` +
      `👉 *View Our Live Menu:* ${menuUrl}\n` +
      `Have a wonderful day! 🌸`;

    const sent = await waGateway.sendCafeTextMessage(cafeId, phone, greetingText);
    logWAMessage('text', phone, customer_name || '', greetingText, 'sent', 'welcome_greeting', cafeId);
    res.json({ success: true, message: 'Greeting sent successfully', result: sent });
  } catch (err) {
    logWAMessage('text', req.body?.phone, '', '', 'failed', 'welcome_greeting');
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/send-loyalty', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { phone, customer_name, points_added, order_number } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';

    const cleanP = phone.replace(/\D/g, '').slice(-10);
    const cust = db.prepare('SELECT id, name, loyalty_points FROM customers WHERE cafe_id = ? AND phone LIKE ?').get(cafeId, `%${cleanP}%`);
    const balance = cust ? cust.loyalty_points : (points_added || 25);

    const loyaltyMsg = `💎 *${cafeName} — Loyalty Reward Balance* 🎁\n\n` +
      `Hi *${customer_name || cust?.name || 'Valued Guest'}*!\n` +
      (points_added ? `🎉 You earned *+${points_added} Loyalty Points* on Order #${order_number || 'Recent'}!\n\n` : '') +
      `⭐ *Current Balance:* *${balance} Points* (Value: ₹${balance})\n\n` +
      `Redeem your points directly at the counter on your next visit for instant bill discounts! ☕✨`;

    const sent = await waGateway.sendCafeTextMessage(cafeId, phone, loyaltyMsg);
    logWAMessage('text', phone, customer_name || '', loyaltyMsg, 'sent', 'loyalty_balance', cafeId);
    res.json({ success: true, message: 'Loyalty balance sent successfully', result: sent });
  } catch (err) {
    logWAMessage('text', req.body?.phone, '', '', 'failed', 'loyalty_balance');
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/send-feedback', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { phone, customer_name } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';
    const reviewLink = s.google_review_url || (cafeId === 'townside' ? 'https://g.page/r/townsidecafe/review' : '');

    const fbMsg = `⭐ *How was your dining experience at ${cafeName}?* 💬\n\n` +
      `Hi *${customer_name || 'Valued Guest'}*, thank you for dining with us! ☕✨\n` +
      `We hope you loved our handcrafted treats.\n\n` +
      (reviewLink ? `👉 *Review Link:* ${reviewLink}\n\n` : '') +
      `Or reply directly to this message with your rating (1 to 5 stars). Thank you! 💖`;

    const result = await waGateway.sendCafeTextMessage(cafeId, phone, fbMsg);
    logWAMessage('text', phone, customer_name, fbMsg, 'sent', 'feedback', cafeId);
    res.json({ success: true, message: 'Feedback request sent successfully', result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp-gateway/send-feedback-request', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { phone, customer_name, order_number } = req.body;
    if (!phone) return res.status(400).json({ error: 'Phone number required' });
    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';
    const reviewLink = s.google_review_url || (cafeId === 'townside' ? 'https://g.page/r/townsidecafe/review' : '');

    const fbMsg = `⭐ *How was your dining experience at ${cafeName}?* 💬\n\n` +
      `Hi *${customer_name || 'Valued Guest'}*, thank you for dining with us${order_number ? ' (Order #' + order_number + ')' : ''}!\n` +
      `We strive to give you the most delicious food and warmest hospitality.\n\n` +
      (reviewLink ? `🌟 *Leave a Google Review:* ${reviewLink}\n\n` : '') +
      `Or reply directly with 1 to 5 stars! Thank you for helping us grow! 💖`;

    const sent = await waGateway.sendCafeTextMessage(cafeId, phone, fbMsg);
    logWAMessage('text', phone, customer_name, fbMsg, 'sent', 'feedback', cafeId);
    res.json({ success: true, message: 'Feedback request sent successfully', result: sent });
  } catch (err) {
    logWAMessage('text', req.body?.phone, '', '', 'failed', 'feedback');
    res.status(500).json({ error: err.message });
  }
});

// ── Test 24x7 WhatsApp Auto-Responder Bot (1-Click Simulation) ──
app.post('/api/whatsapp-gateway/test-bot', async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { phone, keyword } = req.body || {};
    const s = getCafeSettings(cafeId);
    const testPhone = phone || s.cafe_phone || '';
    const testKw = (keyword || 'menu').trim();
    const cafeName = s.cafe_name || 'Our Cafe';
    const menuUrl = s.whatsapp_menu_url || getPublicMenuUrl(req, cafeId);

    let reply = `🤖 *${cafeName} 24x7 Auto-Responder Bot Test* ☕✨\n\n` +
      `Simulated incoming customer inquiry: *"${testKw}"*\n\n` +
      `✅ *Bot Status:* 24x7 Gemini AI & Rules Engine is ACTIVE & Ready!\n` +
      `👉 *Live Digital Menu:* ${menuUrl}\n\n` +
      `Try replying with *MENU*, *OFFERS*, *LOYALTY*, or any food questions! 💖`;

    const sent = await waGateway.sendCafeTextMessage(cafeId, testPhone, reply);
    logWAMessage('text', testPhone, 'Test Guest', reply, 'sent', 'auto_reply_rule', cafeId);
    res.json({ success: true, message: 'Bot reply delivered', result: sent });
  } catch (err) {
    logWAMessage('text', req.body?.phone, '', '', 'failed', 'auto_reply_rule');
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/whatsapp/format-dispatch', (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const { order, orderNumber } = req.body;
    if (!order) return res.status(400).json({ error: 'Order data required' });

    const s = getCafeSettings(cafeId);
    const cafeName = s.cafe_name || 'Our Cafe';
    const chefPhone = s.chef_whatsapp || '';

    const displayOrderNo = orderNumber || order.order_number || 'NEW';
    const items = order.items || [];
    const custPhone = (order.customer_phone || '').trim().replace(/[^0-9]/g, '');

    let kotText = `🍳 *${cafeName.toUpperCase()} — K.O.T. SLIP #${displayOrderNo}*\n`;
    kotText += `🪑 Table/Type: ${(order.type || 'dine_in').toUpperCase()}\n`;
    if (order.estimated_ready_min || order.estimated_prep_time) {
      kotText += `⏱️ Est. Ready: ${order.estimated_ready_min || order.estimated_prep_time}–${order.estimated_ready_max || ((order.estimated_prep_time || 15) + 5)} Mins\n`;
    }
    kotText += `📅 Time: ${new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}\n`;
    kotText += `──────────────────\n`;
    kotText += `📄 *View & Print Thermal KOT Slip:*\n`;
    kotText += `${req.protocol}://${req.get('host')}/slip/kot/${displayOrderNo}?${cafeId === 'townside' ? '' : 'cafe=' + encodeURIComponent(cafeId) + '&'}t=${encodeURIComponent(security.makeTrackingToken(db, 'slip', displayOrderNo, cafeId))}\n`;
    kotText += `──────────────────\n`;
    kotText += `👨‍🍳 *Chef: Start preparation immediately!*`;

    // Format Customer Bill Slip
    let billText = `🧾 *${cafeName.toUpperCase()} — OFFICIAL BILL SLIP*\n`;
    billText += `*Bill / Order #:* #${displayOrderNo}\n`;
    billText += `👤 Customer: ${order.customer_name || 'Valued Guest'}\n`;
    billText += `💰 *Grand Total: ₹${Number(order.total || 0).toFixed(2)}*\n`;
    billText += `Payment: ${(order.payment_method || 'CASH').toUpperCase()}\n`;
    billText += `──────────────────\n`;
    billText += `📄 *View & Print Thermal Bill Slip:*\n`;
    billText += `${req.protocol}://${req.get('host')}/slip/bill/${displayOrderNo}?${cafeId === 'townside' ? '' : 'cafe=' + encodeURIComponent(cafeId) + '&'}t=${encodeURIComponent(security.makeTrackingToken(db, 'slip', displayOrderNo, cafeId))}\n`;
    billText += `──────────────────\n`;
    billText += `✨ *Thank you for dining with ${cafeName}!* Visit again soon!`;

    const chefCleanPhone = chefPhone.replace(/[^0-9]/g, '').slice(-10);
    const chefFullPhone = chefCleanPhone.length === 10 ? `91${chefCleanPhone}` : chefCleanPhone;

    const custCleanPhone = custPhone.length === 10 ? `91${custPhone}` : custPhone;

    const chefUrl = chefFullPhone ? `https://api.whatsapp.com/send?phone=${chefFullPhone}&text=${encodeURIComponent(kotText)}` : null;
    const custUrl = custCleanPhone ? `https://api.whatsapp.com/send?phone=${custCleanPhone}&text=${encodeURIComponent(billText)}` : null;

    res.json({
      success: true,
      chef: {
        phone: chefFullPhone,
        text: kotText,
        url: chefUrl
      },
      customer: {
        phone: custCleanPhone,
        text: billText,
        url: custUrl
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Standalone Bill Slip Web Page (80mm Thermal Slip) ──
app.get('/slip/bill/:orderIdentifier', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const ident = req.params.orderIdentifier;
  const isLatestAlias = !ident || ident === 'NEW' || ident === 'latest' || ident === 'LIVE';
  const order = isLatestAlias
    ? db.prepare('SELECT * FROM orders WHERE cafe_id = ? ORDER BY id DESC LIMIT 1').get(cafeId)
    : db.prepare('SELECT * FROM orders WHERE (order_number = ? OR id = ?) AND cafe_id = ?').get(ident, ident, cafeId);

  if (!order) {
    const sFallback = getCafeSettings(cafeId);
    return res.status(404).send(`<div style="font-family:sans-serif; text-align:center; padding:40px"><h2>${escapeXml(sFallback?.cafe_name || 'Restaurant')}</h2><p>Order slip not found</p></div>`);
  }
  const resolvedCafeId = order.cafe_id || cafeId;
  const items = resolveOrderItemsFallback(order, []);
  const settings = getCafeSettings(resolvedCafeId) || {};
  const tables = order.table_id ? db.prepare('SELECT * FROM tables WHERE id = ? AND cafe_id = ?').get(order.table_id, resolvedCafeId) : null;
  const cafeName = settings.cafe_name || 'Restaurant';
  const cafeTagline = settings.cafe_tagline || 'Freshly Prepared For You';
  const cafeLogo = settings.cafe_logo || settings.cafe_logo_fallback || '';
  const currSym = settings.currency_symbol || '₹';

  const dateStr = new Date(order.created_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const timeStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const tableText = tables ? `Table #${tables.table_number}` : (order.type === 'takeaway' ? 'Parcel / Takeaway' : (order.type === 'delivery' ? 'Home Delivery' : 'Counter / Walk-in'));

  const itemsHtml = items.map(it => {
    const subItems = getDishSubItems(it, db);
    const extraCusts = (it.customizations || []).filter(c => c.customization_type !== 'meal_choice');
    return `
    <tr style="border-bottom:1px dotted #ccc">
      <td style="padding:6px 0; vertical-align:top">
        <b style="font-size:13px">${escapeXml(it.name)}</b>
        ${subItems.length > 0 ? `<div style="font-size:10px; color:#475569; margin-top:2px; padding-left:4px; border-left:2px solid #cbd5e1">${subItems.map(s => `<div>↳ ${escapeXml(s)}</div>`).join('')}</div>` : ''}
        ${extraCusts.length > 0 ? `<div style="font-size:10px; color:#222; margin-top:1px">↳ ${escapeXml(extraCusts.map(c => c.name || c.label).join(', '))}</div>` : ''}
        ${it.notes ? `<div style="font-size:10px; color:#555">↳ ${escapeXml(it.notes)}</div>` : ''}
      </td>
      <td style="padding:6px 4px; text-align:center; vertical-align:top; font-size:13px">${Number(it.qty) || 1}</td>
      <td style="padding:6px 0; text-align:right; vertical-align:top; font-size:13px; font-weight:700">${escapeXml(currSym)}${Number(it.line_total || (it.qty * it.unit_price)).toFixed(2)}</td>
    </tr>`;
  }).join('');

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Bill Slip #${escapeXml(order.order_number || order.id)} · ${escapeXml(cafeName)}</title>
      <style>
        @page { margin: 0; size: 80mm auto; }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 16px 8px;
          background: #0f172a;
          display: flex;
          flex-direction: column;
          align-items: center;
          font-family: 'Courier New', Courier, monospace;
          color: #000;
        }
        .bill-slip {
          width: 320px;
          background: #ffffff;
          padding: 20px 18px;
          box-shadow: 0 10px 30px rgba(0,0,0,0.5);
          border-radius: 6px;
        }
        .no-print {
          margin-bottom: 14px;
        }
        .btn-print {
          background: #10b981;
          color: #000;
          border: none;
          padding: 10px 20px;
          border-radius: 20px;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        @media print {
          body { background: #fff; padding: 0; }
          .no-print { display: none !important; }
          .bill-slip { width: 100%; max-width: 80mm; box-shadow: none; border-radius: 0; padding: 8px; }
        }
      </style>
    </head>
    <body>
      <div class="no-print">
        <button class="btn-print" onclick="window.print()">🖨️ Print Bill Slip</button>
      </div>
      <div class="bill-slip">
        <div style="text-align:center">
          <img src="${escapeXml(cafeLogo)}" alt="${escapeXml(cafeName)}" style="width:54px; height:54px; object-fit:contain; border-radius:50%; margin:0 auto 4px auto; display:block" onerror="this.style.display='none'" />
          <div style="font-size:18px; font-weight:900; letter-spacing:1px; text-transform:uppercase">${escapeXml(cafeName)}</div>
          <div style="font-size:11px; font-weight:700; font-style:italic; margin-top:1px">${escapeXml(cafeTagline)}</div>
          ${settings.cafe_address ? `<div style="font-size:10px; color:#333; margin-top:2px">${escapeXml(settings.cafe_address)}</div>` : ''}
          ${settings.cafe_phone ? `<div style="font-size:10px; color:#333">Ph: ${escapeXml(settings.cafe_phone)}</div>` : ''}
          ${order.gst_number ? `<div style="font-size:10px; font-weight:700">GSTIN: ${escapeXml(order.gst_number)}</div>` : ''}
          <div style="border-top:1px dashed #000; margin:10px 0 8px"></div>
        </div>

        <div style="font-size:11.5px; background:#f9f9f9; border:1px solid #ddd; border-radius:4px; padding:6px 8px; margin-bottom:10px">
          <div style="display:flex; justify-content:space-between">
            <span><b>Bill / Order #:</b> #${escapeXml(order.order_number || order.id)}</span>
            <span style="font-weight:800">[${escapeXml((order.type || 'dine_in').toUpperCase())}]</span>
          </div>
          <div style="display:flex; justify-content:space-between; margin-top:2px">
            <span><b>Date:</b> ${escapeXml(dateStr)}</span>
            <span><b>Time:</b> ${escapeXml(timeStr)}</span>
          </div>
          <div style="margin-top:2px"><b>Table / Service:</b> ${escapeXml(tableText)}</div>
          <div style="border-top:1px dotted #ccc; margin:4px 0 3px"></div>
          <div><b>Customer:</b> ${escapeXml(order.customer_name || 'Walk-in Guest')}</div>
          ${order.customer_phone ? `<div><b>Phone:</b> ${escapeXml(order.customer_phone)}</div>` : ''}
        </div>

        <table style="width:100%; border-collapse:collapse; margin-bottom:10px">
          <thead>
            <tr style="border-bottom:1.5px solid #000">
              <th style="text-align:left; padding:4px 0; font-size:11.5px">Item</th>
              <th style="text-align:center; padding:4px; font-size:11.5px">Qty</th>
              <th style="text-align:right; padding:4px 0; font-size:11.5px">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${itemsHtml}
          </tbody>
        </table>

        <div style="border-top:1.5px solid #000; padding-top:6px; font-size:12px">
          <div style="display:flex; justify-content:space-between; margin-bottom:2px">
            <span>Subtotal:</span>
            <span>${escapeXml(currSym)}${Number(order.subtotal || 0).toFixed(2)}</span>
          </div>
          ${Number(order.discount || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between; margin-bottom:2px; color:#b91c1c">
              <span>Discount:</span>
              <span>-${escapeXml(currSym)}${Number(order.discount).toFixed(2)}</span>
            </div>
          ` : ''}
          ${Number(order.tax || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between; margin-bottom:2px">
              <span>${escapeXml(settings.tax_label || 'Tax')} (${Number(settings.tax_rate || 5)}%):</span>
              <span>${escapeXml(currSym)}${Number(order.tax).toFixed(2)}</span>
            </div>
          ` : ''}
          ${Number(order.parcel_charge || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between; margin-bottom:2px">
              <span>Parcel / Packing:</span>
              <span>${escapeXml(currSym)}${Number(order.parcel_charge).toFixed(2)}</span>
            </div>
          ` : ''}
          ${Number(order.extra_dip_charge || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between; margin-bottom:2px">
              <span>🥫 Extra Dip (${escapeXml(order.extra_dip_name || 'Dip')}):</span>
              <span>${escapeXml(currSym)}${Number(order.extra_dip_charge).toFixed(2)}</span>
            </div>
          ` : ''}
          <div style="border-top:1.5px dashed #000; margin:6px 0"></div>
          <div style="display:flex; justify-content:space-between; font-size:16px; font-weight:900">
            <span>TOTAL:</span>
            <span>${escapeXml(currSym)}${Number(order.total || 0).toFixed(2)}</span>
          </div>
          <div style="font-size:11px; margin-top:3px; color:#444">Payment: ${escapeXml((order.payment_method || 'CASH').toUpperCase())} · ${escapeXml((order.payment_status || 'PAID').toUpperCase())}</div>
        </div>

        <div style="border-top:1.5px solid #000; margin:14px 0 8px"></div>
        <div style="text-align:center; font-size:11px; font-weight:800">
          ✨ Thank you for dining with ${escapeXml(cafeName)}! ✨
          <div style="font-size:9.5px; font-weight:400; color:#555; margin-top:2px">Please visit again soon!</div>
        </div>
      </div>
    </body>
    </html>
  `;
  res.send(html);
});

// ── Standalone KOT Slip Web Page (80mm Thermal KOT Slip) ──
app.get('/slip/kot/:orderIdentifier', (req, res) => {
  const cafeId = req.cafeId || getActiveCafeId('townside');
  const ident = req.params.orderIdentifier;
  const isLatestAlias = !ident || ident === 'NEW' || ident === 'latest' || ident === 'LIVE';
  const order = isLatestAlias
    ? db.prepare('SELECT * FROM orders WHERE cafe_id = ? ORDER BY id DESC LIMIT 1').get(cafeId)
    : db.prepare('SELECT * FROM orders WHERE (order_number = ? OR id = ?) AND cafe_id = ?').get(ident, ident, cafeId);

  if (!order) {
    const sFallback = getCafeSettings(cafeId);
    return res.status(404).send(`<div style="font-family:sans-serif; text-align:center; padding:40px"><h2>${escapeXml(sFallback?.cafe_name || 'Restaurant')}</h2><p>KOT slip not found</p></div>`);
  }
  const resolvedCafeId = order.cafe_id || cafeId;
  const settings = getCafeSettings(resolvedCafeId) || {};
  const cafeName = settings.cafe_name || 'Restaurant';
  const currSym = settings.currency_symbol || '₹';
  const items = resolveOrderItemsFallback(order, []);
  const tables = order.table_id ? db.prepare('SELECT * FROM tables WHERE id = ? AND cafe_id = ?').get(order.table_id, resolvedCafeId) : null;

  const dateStr = new Date(order.created_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const timeStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const tableText = tables ? `Table #${tables.table_number}` : (order.type === 'takeaway' ? 'Parcel / Takeaway' : (order.type === 'delivery' ? 'Home Delivery' : 'Counter / Walk-in'));

  const itemsHtml = items.map(it => {
    const subItems = getDishSubItems(it, db);
    const extraCusts = (it.customizations || []).filter(c => c.customization_type !== 'meal_choice');
    return `
    <tr style="border-bottom:1px dotted #ccc">
      <td style="padding:6px 0">
        <b style="font-size:15px">${escapeXml(it.name)}</b>
        ${subItems.length > 0 ? `<div style="font-size:11px; font-weight:700; color:#0f172a; background:#f1f5f9; padding:3px 6px; border-left:3px solid #f59e0b; margin-top:2px">${subItems.map(s => `<div>↳ ${escapeXml(s)}</div>`).join('')}</div>` : ''}
        ${extraCusts.length > 0 ? `<div style="font-size:11px; font-weight:700; color:#111; margin-top:2px">↳ ${escapeXml(extraCusts.map(c => c.name || c.label).join(', '))}</div>` : ''}
        ${it.notes ? `<div style="font-size:11px; font-weight:700; color:#333; margin-top:1px">↳ Note: ${escapeXml(it.notes)}</div>` : ''}
      </td>
      <td style="text-align:right; font-size:18px; font-weight:900; padding:6px 0; vertical-align:top">${Number(it.qty) || 1}</td>
    </tr>`;
  }).join('');

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>KOT Ticket #${escapeXml(order.order_number || order.id)} · ${escapeXml(cafeName)}</title>
      <style>
        @page { margin: 0; size: 80mm auto; }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          padding: 16px 8px;
          background: #0f172a;
          display: flex;
          flex-direction: column;
          align-items: center;
          font-family: 'Courier New', Courier, monospace;
          color: #000;
        }
        .kot-slip {
          width: 320px;
          background: #ffffff;
          padding: 20px 18px;
          box-shadow: 0 10px 30px rgba(0,0,0,0.5);
          border-radius: 6px;
        }
        .no-print {
          margin-bottom: 14px;
        }
        .btn-print {
          background: #f59e0b;
          color: #000;
          border: none;
          padding: 10px 20px;
          border-radius: 20px;
          font-weight: 800;
          font-size: 14px;
          cursor: pointer;
        }
        @media print {
          body { background: #fff; padding: 0; }
          .no-print { display: none !important; }
          .kot-slip { width: 100%; max-width: 80mm; box-shadow: none; border-radius: 0; padding: 8px; }
        }
      </style>
    </head>
    <body>
      <div class="no-print">
        <button class="btn-print" onclick="window.print()">🖨️ Print KOT Slip</button>
      </div>
      <div class="kot-slip">
        <div style="text-align:center">
          <div style="font-size:20px; font-weight:900; letter-spacing:2px; border-bottom:2px solid #000; padding-bottom:3px; display:inline-block">K.O.T.</div>
          <div style="font-size:13px; font-weight:800; margin-top:3px">${escapeXml(cafeName.toUpperCase())} KITCHEN</div>
          <div style="border-top:1px dashed #000; margin:6px 0"></div>
        </div>

        <div style="font-size:12px; background:#f9f9f9; border:1px solid #ddd; border-radius:4px; padding:6px 8px; margin-bottom:8px">
          <div style="display:flex; justify-content:space-between">
            <span><b>KOT / Order #:</b> #${escapeXml(order.order_number || order.id)}</span>
            <span style="font-weight:800">[${escapeXml((order.type || 'dine_in').toUpperCase())}]</span>
          </div>
          <div style="display:flex; justify-content:space-between; margin-top:2px">
            <span><b>Table:</b> ${escapeXml(tableText)}</span>
            <span><b>Time:</b> ${escapeXml(timeStr)}</span>
          </div>
          <div style="font-size:11px; color:#444"><b>Date:</b> ${escapeXml(dateStr)}</div>
          ${order.notes ? `
            <div style="background:#fff3cd; color:#856404; padding:5px 7px; margin-top:5px; border-radius:4px; font-weight:700">
              👨‍🍳 Note: ${escapeXml(order.notes)}
            </div>
          ` : ''}
          ${order.extra_dip_charge > 0 ? `
            <div style="background:#fef3c7; color:#92400e; padding:4px 6px; margin-top:4px; border-radius:4px; font-weight:800; font-size:11.5px">
              🥫 EXTRA DIP: ${escapeXml(order.extra_dip_name || 'Dip')} (+${escapeXml(currSym)}${Number(order.extra_dip_charge).toFixed(2)})
            </div>
          ` : ''}
        </div>

        <table style="width:100%; border-collapse:collapse; margin-bottom:8px">
          <thead>
            <tr style="border-bottom:1.5px solid #000">
              <th style="text-align:left; padding:4px 0; font-size:12px">Item Details</th>
              <th style="text-align:right; padding:4px 0; font-size:12px">Qty</th>
            </tr>
          </thead>
          <tbody>
            ${itemsHtml}
          </tbody>
        </table>

        <div style="border-top:2px solid #000; margin:10px 0 6px"></div>
        <div style="text-align:center; font-size:11.5px; font-weight:900">*** SEND TO KITCHEN / BARISTA ***</div>
        <div style="text-align:center; font-size:9.5px; color:#666">${escapeXml(cafeName)} Kitchen System</div>
      </div>
    </body>
    </html>
  `;
  res.send(html);
});

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}


// ── Enrich Order Items with Saved Customizations & Resolved Meal Sub-Items ──
function enrichOrderItems(orderId, dbInstance = db) {
  const rows = dbInstance.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
  return rows.map(row => {
    let customizations = [];
    try {
      customizations = dbInstance.prepare('SELECT customization_type, name, price_adjustment FROM order_item_customizations WHERE order_item_id = ?').all(row.id);
    } catch (_) { }
    const enriched = { ...row, customizations };
    enriched.sub_items = getDishSubItems(enriched, dbInstance);
    return enriched;
  });
}

// ── Universal Combo & Meal Sub-Items Resolver ──
function getDishSubItems(it, dbInstance, cafeId = null) {
  const scopeCafe = cafeId || (it && it.cafe_id) || null;
  if (!it) return [];
  const custs = Array.isArray(it.customizations) ? it.customizations : [];
  const mealPicks = custs
    .filter(c => c.customization_type === 'meal_choice' || /meal\s*(pizza|dish|item|bread|drink)|pick\s*(pizza|dish|shake|coffee|tea|garlic)/i.test(c.name || ''))
    .map(c => ({
      role: (c.name || '').toLowerCase(),
      label: (c.label || String(c.name || '').split(':').slice(1).join(':') || '').trim()
    }))
    .filter(p => p.label);

  const applyMealPicks = (rawSubs) => {
    if (!Array.isArray(rawSubs) || rawSubs.length === 0) return mealPicks.map(p => `1x ${p.label}`);
    const list = rawSubs.slice();
    mealPicks.forEach(pick => {
      const lbl = pick.label;
      if (pick.role.includes('drink') || pick.role.includes('beverage')) {
        const dIdx = list.findIndex(s => /pepsi|coke|water|drink|cold coffee/i.test(s));
        if (dIdx !== -1) { list[dIdx] = `1x ${lbl}`; return; }
      } else {
        const mIdx = list.findIndex(s => /exotic small|premium small|desi small|margherita small|garlic bread|pasta|burger|wrap/i.test(s));
        if (mIdx !== -1) { list[mIdx] = `1x ${lbl}`; return; }
      }
      if (!list.some(s => s.toLowerCase().includes(lbl.toLowerCase()))) {
        list.unshift(`1x ${lbl}`);
      }
    });
    return list;
  };

  if (it.sub_items && Array.isArray(it.sub_items) && it.sub_items.length > 0) {
    return applyMealPicks(it.sub_items);
  }

  // 1. Check combo_offers
  if (it.is_combo || it.menu_item_id >= 900000 || !it.menu_item_id) {
    let combo = null;
    if (it.is_combo) {
      combo = scopeCafe
        ? dbInstance.prepare('SELECT * FROM combo_offers WHERE id = ? AND cafe_id = ?').get(it.is_combo, scopeCafe)
        : dbInstance.prepare('SELECT * FROM combo_offers WHERE id = ?').get(it.is_combo);
    }
    if (!combo && it.stock_combo_id && scopeCafe) {
      combo = dbInstance.prepare('SELECT * FROM combo_offers WHERE id = ? AND cafe_id = ?').get(it.stock_combo_id, scopeCafe);
    }
    if (!combo && it.name) {
      combo = scopeCafe
        ? dbInstance.prepare('SELECT * FROM combo_offers WHERE cafe_id = ? AND (name = ? OR name LIKE ?)').get(scopeCafe, it.name, `%${it.name}%`)
        : dbInstance.prepare('SELECT * FROM combo_offers WHERE name = ? OR name LIKE ?').get(it.name, `%${it.name}%`);
    }
    if (combo && combo.items_json) {
      try {
        const arr = JSON.parse(combo.items_json);
        if (Array.isArray(arr) && arr.length > 0) {
          return applyMealPicks(arr.map(sub => `${sub.qty || 1}x ${sub.name || 'Item'}`));
        }
      } catch (_) { }
    }
  }

  // 2. Check menu_items
  let mItem = null;
  if (it.menu_item_id && it.menu_item_id < 900000) {
    mItem = scopeCafe
      ? dbInstance.prepare('SELECT * FROM menu_items WHERE id = ? AND cafe_id = ?').get(it.menu_item_id, scopeCafe)
      : dbInstance.prepare('SELECT * FROM menu_items WHERE id = ?').get(it.menu_item_id);
  }
  if (!mItem && it.name) {
    mItem = scopeCafe
      ? dbInstance.prepare('SELECT * FROM menu_items WHERE name = ? AND cafe_id = ?').get(it.name, scopeCafe)
      : dbInstance.prepare('SELECT * FROM menu_items WHERE name = ?').get(it.name);
  }

  if (mItem) {
    const isCombo = mItem.category_id === 1 || /combo|meal|duo|feast|pack|bogo/i.test(mItem.name);
    const desc = (mItem.description || '').trim();
    if (desc && (isCombo || desc.includes('+'))) {
      if (desc.includes('+')) {
        return applyMealPicks(desc.split('+').map(p => p.trim()).filter(Boolean).map(p => {
          return /^\d+\s*x/i.test(p) ? p : `1x ${p}`;
        }));
      }
    }
  }

  // 3. Fallback: check it.description
  if (it.description && it.description.includes('+')) {
    return applyMealPicks(it.description.split('+').map(p => p.trim()).filter(Boolean).map(p => /^\d+\s*x/i.test(p) ? p : `1x ${p}`));
  }

  return mealPicks.map(p => `1x ${p.label}`);
}

// ── Fontless Pure-Vector SVG Text Engine (Zero system-font / □ tofu issues on EC2 Linux) ──
const VECTOR_GLYPHS = {
  ' ': [],
  'A': ['M0,8 L3,0 L6,8', 'M1.2,5.2 L4.8,5.2'],
  'B': ['M0,8 L0,0 L3.8,0 Q5.5,0 5.5,1.9 Q5.5,3.8 3.8,3.8 L0,3.8', 'M3.8,3.8 Q5.8,3.8 5.8,5.9 Q5.8,8 3.8,8 L0,8'],
  'C': ['M5.6,1.5 Q4.6,0 3,0 Q0,0 0,4 Q0,8 3,8 Q4.6,8 5.6,6.5'],
  'D': ['M0,0 L2.8,0 Q5.8,0 5.8,4 Q5.8,8 2.8,8 L0,8 Z'],
  'E': ['M5.2,0 L0,0 L0,8 L5.2,8', 'M0,4 L4.2,4'],
  'F': ['M5.2,0 L0,0 L0,8', 'M0,4 L4.2,4'],
  'G': ['M5.5,1.5 Q4.5,0 3,0 Q0,0 0,4 Q0,8 3,8 Q5.6,8 5.6,4.5 L3.2,4.5'],
  'H': ['M0,0 L0,8', 'M5.5,0 L5.5,8', 'M0,4 L5.5,4'],
  'I': ['M1.2,0 L4.8,0', 'M3,0 L3,8', 'M1.2,8 L4.8,8'],
  'J': ['M5,0 L5,6 Q5,8 2.5,8 Q0.5,8 0.5,6'],
  'K': ['M0,0 L0,8', 'M5.5,0 L0,4.5 L5.5,8'],
  'L': ['M0,0 L0,8 L5.2,8'],
  'M': ['M0,8 L0,0 L3,4.6 L6,0 L6,8'],
  'N': ['M0,8 L0,0 L5.5,8 L5.5,0'],
  'O': ['M3,0 Q5.8,0 5.8,4 Q5.8,8 3,8 Q0.2,8 0.2,4 Q0.2,0 3,0'],
  'P': ['M0,8 L0,0 L3.8,0 Q5.8,0 5.8,2.1 Q5.8,4.3 3.8,4.3 L0,4.3'],
  'Q': ['M3,0 Q5.8,0 5.8,4 Q5.8,8 3,8 Q0.2,8 0.2,4 Q0.2,0 3,0', 'M3.8,5.8 L6,8.4'],
  'R': ['M0,8 L0,0 L3.8,0 Q5.6,0 5.6,2.1 Q5.6,4.1 3.8,4.1 L0,4.1', 'M3.2,4.1 L5.6,8'],
  'S': ['M5.3,1.2 Q4.3,0 2.8,0 Q0.5,0 0.5,1.8 Q0.5,3.5 3,4 Q5.5,4.5 5.5,6.2 Q5.5,8 2.8,8 Q1,8 0.3,6.8'],
  'T': ['M0,0 L6,0', 'M3,0 L3,8'],
  'U': ['M0.3,0 L0.3,5.5 Q0.3,8 3,8 Q5.7,8 5.7,5.5 L5.7,0'],
  'V': ['M0,0 L3,8 L6,0'],
  'W': ['M0,0 L1.4,8 L3,3.5 L4.6,8 L6,0'],
  'X': ['M0,0 L5.8,8', 'M5.8,0 L0,8'],
  'Y': ['M0,0 L3,4.2 L6,0', 'M3,4.2 L3,8'],
  'Z': ['M0,0 L5.6,0 L0,8 L5.6,8'],
  'a': ['M1,3.5 Q3,2.3 5,3.5 L5,8', 'M5,5.2 Q1,4.6 0.6,6.5 Q0.6,8 3,8 Q4.5,8 5,7'],
  'b': ['M0.5,0 L0.5,8', 'M0.5,4.2 Q1.5,2.8 3.2,2.8 Q5.5,2.8 5.5,5.4 Q5.5,8 3.2,8 Q1.5,8 0.5,6.8'],
  'c': ['M5.2,3.6 Q4.2,2.8 2.8,2.8 Q0.4,2.8 0.4,5.4 Q0.4,8 2.8,8 Q4.2,8 5.2,7.1'],
  'd': ['M5.5,0 L5.5,8', 'M5.5,4.2 Q4.5,2.8 2.8,2.8 Q0.5,2.8 0.5,5.4 Q0.5,8 2.8,8 Q4.5,8 5.5,6.8'],
  'e': ['M0.6,5.4 L5.4,5.4 Q5.4,2.8 3,2.8 Q0.5,2.8 0.5,5.4 Q0.5,8 3,8 Q4.5,8 5.2,7.2'],
  'f': ['M4.8,0.6 Q3.8,0 3,0 Q1.8,0 1.8,1.5 L1.8,8', 'M0.4,3.4 L4.4,3.4'],
  'g': ['M5.3,3 L5.3,8.5 Q5.3,10.2 2.8,10.2 Q1.2,10.2 0.6,9.4', 'M5.3,4 Q4.2,2.8 2.8,2.8 Q0.5,2.8 0.5,5.2 Q0.5,7.6 2.8,7.6 Q4.3,7.6 5.3,6.6'],
  'h': ['M0.6,0 L0.6,8', 'M0.6,4.2 Q1.8,2.8 3.4,2.8 Q5.3,2.8 5.3,4.6 L5.3,8'],
  'i': ['M2.8,1 L2.8,1.5', 'M2.8,3 L2.8,8'],
  'j': ['M4,1 L4,1.5', 'M4,3 L4,8.5 Q4,10.2 2,10.2 Q1,10.2 0.6,9.6'],
  'k': ['M0.6,0 L0.6,8', 'M5,2.8 L0.8,5.6 L5.2,8'],
  'l': ['M2.6,0 L2.6,7.2 Q2.6,8 3.6,8'],
  'm': ['M0.2,8 L0.2,2.8', 'M0.2,4.2 Q1.2,2.8 2.2,2.8 Q3.1,2.8 3.1,4.2 L3.1,8', 'M3.1,4.2 Q4.1,2.8 5.1,2.8 Q6,2.8 6,4.2 L6,8'],
  'n': ['M0.6,8 L0.6,2.8', 'M0.6,4.2 Q1.8,2.8 3.4,2.8 Q5.3,2.8 5.3,4.6 L5.3,8'],
  'o': ['M3,2.8 Q5.5,2.8 5.5,5.4 Q5.5,8 3,8 Q0.5,8 0.5,5.4 Q0.5,2.8 3,2.8'],
  'p': ['M0.6,2.8 L0.6,10.2', 'M0.6,4.2 Q1.6,2.8 3.2,2.8 Q5.5,2.8 5.5,5.4 Q5.5,8 3.2,8 Q1.6,8 0.6,6.8'],
  'q': ['M5.4,2.8 L5.4,10.2', 'M5.4,4.2 Q4.4,2.8 2.8,2.8 Q0.5,2.8 0.5,5.4 Q0.5,8 2.8,8 Q4.4,8 5.4,6.8'],
  'r': ['M1,8 L1,2.8', 'M1,4.4 Q2.2,2.8 4.4,2.9'],
  's': ['M5,3.5 Q4,2.8 2.7,2.8 Q0.8,2.8 0.8,4.1 Q0.8,5.2 3,5.5 Q5.2,5.8 5.2,6.9 Q5.2,8 2.8,8 Q1.2,8 0.6,7.2'],
  't': ['M2.6,0.5 L2.6,6.8 Q2.6,8 4.2,8', 'M1,3 L4.5,3'],
  'u': ['M0.6,2.8 L0.6,6 Q0.6,8 2.8,8 Q4.6,8 5.4,6.6', 'M5.4,2.8 L5.4,8'],
  'v': ['M0.4,2.8 L3,8 L5.6,2.8'],
  'w': ['M0,2.8 L1.4,8 L3,4.2 L4.6,8 L6,2.8'],
  'x': ['M0.6,2.8 L5.4,8', 'M5.4,2.8 L0.6,8'],
  'y': ['M0.6,2.8 L3,7.6', 'M5.4,2.8 L2.4,9.2 Q1.8,10.2 0.8,10.2'],
  'z': ['M0.8,2.8 L5.2,2.8 L0.8,8 L5.2,8'],
  '0': ['M3,0 Q5.6,0 5.6,4 Q5.6,8 3,8 Q0.4,8 0.4,4 Q0.4,0 3,0', 'M1.2,6.5 L4.8,1.5'],
  '1': ['M1.2,1.8 L3.2,0 L3.2,8', 'M1,8 L5.2,8'],
  '2': ['M0.6,1.8 Q1.2,0 3.2,0 Q5.4,0 5.4,2.1 Q5.4,3.8 0.5,8 L5.6,8'],
  '3': ['M0.6,1.2 Q1.8,0 3.4,0 Q5.4,0 5.4,1.9 Q5.4,3.6 3,3.8 Q5.6,4 5.6,6 Q5.6,8 3.2,8 Q1.4,8 0.5,6.9'],
  '4': ['M4.4,8 L4.4,0 L0.4,5.4 L5.8,5.4'],
  '5': ['M5.2,0 L1,0 L0.8,3.6 Q2,3 3.4,3 Q5.6,3 5.6,5.5 Q5.6,8 3,8 Q1.2,8 0.5,6.8'],
  '6': ['M4.8,0.8 Q3.8,0 2.6,0 Q0.4,0 0.4,4.2 Q0.4,8 3,8 Q5.5,8 5.5,5.5 Q5.5,3.4 3,3.4 Q1.2,3.4 0.5,4.6'],
  '7': ['M0.4,0 L5.6,0 L2.2,8'],
  '8': ['M3,3.8 Q5.2,3.8 5.2,1.9 Q5.2,0 3,0 Q0.8,0 0.8,1.9 Q0.8,3.8 3,3.8 Q5.6,4 5.6,6 Q5.6,8 3,8 Q0.4,8 0.4,6 Q0.4,4 3,3.8'],
  '9': ['M5.4,3.4 Q4.4,4.6 2.8,4.6 Q0.5,4.6 0.5,2.3 Q0.5,0 3,0 Q5.5,0 5.5,3.8 Q5.5,8 2.8,8 Q1.4,8 0.6,7'],
  '.': ['M2.8,7.4 L3.1,7.4 L3.1,7.9 L2.8,7.9 Z'],
  ',': ['M3,7.3 L3.2,7.3 L2.6,9.2'],
  ':': ['M2.8,3.2 L3.1,3.2 L3.1,3.7 L2.8,3.7 Z', 'M2.8,7.2 L3.1,7.2 L3.1,7.7 L2.8,7.7 Z'],
  ';': ['M2.8,3.2 L3.1,3.2 L3.1,3.7 L2.8,3.7 Z', 'M3,7.3 L3.2,7.3 L2.6,9.2'],
  '!': ['M3,0 L3,5.2', 'M2.8,7.3 L3.1,7.3 L3.1,7.8 L2.8,7.8 Z'],
  '?': ['M0.8,1.8 Q1.5,0 3.2,0 Q5.2,0 5.2,1.8 Q5.2,3.2 3,4.2 L3,5.4', 'M2.8,7.3 L3.1,7.3 L3.1,7.8 L2.8,7.8 Z'],
  '-': ['M0.8,4.2 L5.2,4.2'],
  '_': ['M0.2,8.4 L5.8,8.4'],
  '+': ['M0.6,4.2 L5.4,4.2', 'M3,1.8 L3,6.6'],
  '=': ['M0.6,3 L5.4,3', 'M0.6,5.4 L5.4,5.4'],
  '/': ['M0.6,8.2 L5.4,0'],
  '\\': ['M0.6,0 L5.4,8.2'],
  '|': ['M3,0 L3,8.5'],
  '(': ['M4.2,0 Q1.6,4 4.2,8.5'],
  ')': ['M1.8,0 Q4.4,4 1.8,8.5'],
  '[': ['M4.5,0 L2,0 L2,8.5 L4.5,8.5'],
  ']': ['M1.5,0 L4,0 L4,8.5 L1.5,8.5'],
  '#': ['M1.8,0.5 L0.8,7.5', 'M4.4,0.5 L3.4,7.5', 'M0.4,2.8 L5.4,2.8', 'M0,5.4 L5,5.4'],
  '%': ['M1.4,0.4 Q2.4,0.4 2.4,1.6 Q2.4,2.8 1.4,2.8 Q0.4,2.8 0.4,1.6 Q0.4,0.4 1.4,0.4', 'M0.6,8 L5.4,0', 'M4.6,5.2 Q5.6,5.2 5.6,6.4 Q5.6,7.6 4.6,7.6 Q3.6,7.6 3.6,6.4 Q3.6,5.2 4.6,5.2'],
  '&': ['M5.2,7.8 L1.4,3.4 Q0.6,2.2 1.8,0.8 Q3,0 4.2,1.2 Q4.8,2.2 3.2,3.4 L0.8,5.4 Q0.2,6.6 1.4,7.6 Q3,8.2 4.6,6.6 L5.6,5.2'],
  '*': ['M3,1 L3,5.2', 'M1,2.2 L5,4', 'M5,2.2 L1,4'],
  '\'': ['M3,0 L2.6,2.4'],
  '"': ['M1.8,0 L1.5,2.4', 'M4.2,0 L3.9,2.4'],
  '@': ['M5,6.8 Q3.5,8.2 1.8,7.6 Q0.2,6.8 0.4,4 Q0.6,0.5 3.4,0.5 Q5.8,0.5 5.8,3.8 Q5.8,6 4.2,6 Q3.2,6 3.4,4.2 Q3.6,2.6 2.5,2.6 Q1.5,2.6 1.5,4.2 Q1.5,5.8 2.8,5.8 Q3.8,5.8 4.4,4.6'],
  '·': ['M2.7,3.8 L3.3,3.8 L3.3,4.4 L2.7,4.4 Z'],
  '>': ['M1,1.5 L4.8,4.2 L1,7'],
  '<': ['M4.8,1.5 L1,4.2 L4.8,7'],
  '₹': ['M0.8,0.4 L5.4,0.4', 'M0.8,2.4 L5.4,2.4', 'M1.4,0.4 Q4.2,0.4 4.2,2.4 Q4.2,4.4 1.2,4.4 L4.8,8'],
};

function sanitizeVectorStr(raw) {
  return String(raw || '')
    .replace(/↳/g, '->')
    .replace(/[–—]/g, '-')
    .replace(/[•●]/g, '·')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E₹·]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function svgVectorText(str, x, y, opts = {}) {
  const clean = sanitizeVectorStr(str);
  if (!clean) return '';
  const size = Number(opts.size || 12);
  const align = opts.align || 'start'; // start | middle | end
  const fill = opts.fill || '#000000';
  const bold = !!opts.bold;
  const maxWidth = opts.maxWidth || 0;
  const scale = size / 9.2;
  const adv = 7.4 * scale;
  let totalW = clean.length * adv;
  let effScale = scale;
  let effAdv = adv;
  if (maxWidth > 0 && totalW > maxWidth) {
    const ratio = maxWidth / totalW;
    effScale = scale * ratio;
    effAdv = adv * ratio;
    totalW = maxWidth;
  }
  let startX = x;
  if (align === 'middle') startX = x - totalW / 2;
  else if (align === 'end') startX = x - totalW;
  const startY = y - size * 0.78;
  const sw = bold ? 1.55 : 1.05;
  const parts = [];
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const g = VECTOR_GLYPHS[ch] || VECTOR_GLYPHS[ch.toUpperCase()] || null;
    if (!g || !g.length) continue;
    const cx = (startX + i * effAdv).toFixed(2);
    const cy = startY.toFixed(2);
    const sc = effScale.toFixed(3);
    const d = g.join(' ');
    parts.push(`<path d="${d}" transform="translate(${cx},${cy}) scale(${sc})" fill="none" stroke="${fill}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`);
  }
  return parts.join('\n  ');
}

function generateThermalBillSVG(order, items, settings = {}) {
  const W = 380;
  let Y = 30;
  const elements = [];

  elements.push(`<rect width="${W}" height="100%" fill="#ffffff" />`);
  elements.push(svgVectorText((settings.cafe_name || 'Restaurant').toUpperCase(), W / 2, Y, { size: 18, bold: true, align: 'middle', fill: '#000000', maxWidth: 340 }));
  Y += 18;
  if (settings.cafe_tagline) {
    elements.push(svgVectorText(settings.cafe_tagline, W / 2, Y, { size: 11, bold: true, align: 'middle', fill: '#222222', maxWidth: 340 }));
    Y += 16;
  }
  if (settings.cafe_address) {
    elements.push(svgVectorText(settings.cafe_address, W / 2, Y, { size: 9.5, align: 'middle', fill: '#444444', maxWidth: 340 }));
    Y += 15;
  }
  elements.push(svgVectorText(`${settings.cafe_phone ? 'Ph: +91 ' + settings.cafe_phone + ' · ' : ''}${settings.cafe_food_type || settings.food_type || ''}`, W / 2, Y, { size: 9.5, align: 'middle', fill: '#444444', maxWidth: 340 }));
  Y += 18;

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" stroke-dasharray="5,4" />`);
  Y += 16;

  elements.push(`<rect x="20" y="${Y}" width="${W - 40}" height="70" fill="#f8fafc" stroke="#cbd5e1" rx="4" />`);
  const boxY = Y + 18;
  elements.push(svgVectorText(`Bill: #${order.order_number || order.id}`, 30, boxY, { size: 11.5, bold: true, fill: '#000000', maxWidth: 210 }));
  elements.push(svgVectorText(`[${(order.type || 'dine_in').toUpperCase()}]`, W - 30, boxY, { size: 11.5, bold: true, align: 'end', fill: '#000000', maxWidth: 110 }));
  const dStr = new Date(order.created_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const tStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  elements.push(svgVectorText(`Date: ${dStr} ${tStr}`, 30, boxY + 18, { size: 10.5, fill: '#333333', maxWidth: 320 }));
  elements.push(svgVectorText(`Guest: ${order.customer_name || 'Walk-in Guest'}`, 30, boxY + 36, { size: 10.5, bold: true, fill: '#111111', maxWidth: 320 }));
  Y += 82;

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" />`);
  Y += 16;
  elements.push(svgVectorText('ITEM', 22, Y, { size: 11, bold: true, fill: '#000000' }));
  elements.push(svgVectorText('QTY', W - 95, Y, { size: 11, bold: true, align: 'middle', fill: '#000000' }));
  elements.push(svgVectorText('AMOUNT', W - 22, Y, { size: 11, bold: true, align: 'end', fill: '#000000' }));
  Y += 8;
  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1" />`);
  Y += 18;

  items.forEach(it => {
    elements.push(svgVectorText(it.name || 'Item', 22, Y, { size: 11.5, bold: true, fill: '#111111', maxWidth: 225 }));
    elements.push(svgVectorText(String(it.qty || 1), W - 95, Y, { size: 11.5, bold: true, align: 'middle', fill: '#000000' }));
    elements.push(svgVectorText(`₹${Number(it.line_total || it.price * it.qty || it.unit_price * it.qty || 0).toFixed(2)}`, W - 22, Y, { size: 11.5, bold: true, align: 'end', fill: '#000000' }));
    Y += 16;

    const subItems = getDishSubItems(it, db);
    if (subItems && subItems.length > 0) {
      subItems.forEach(sub => {
        elements.push(svgVectorText(`-> ${sub}`, 30, Y, { size: 9.5, fill: '#475569', maxWidth: 320 }));
        Y += 13;
      });
    }
    const extraCusts = (it.customizations || []).filter(c => c.customization_type !== 'meal_choice');
    if (extraCusts.length > 0) {
      elements.push(svgVectorText(`-> ${extraCusts.map(c => c.label || c.name).join(', ')}`, 30, Y, { size: 9.5, fill: '#222222', maxWidth: 320 }));
      Y += 13;
    }
    if (it.notes) {
      elements.push(svgVectorText(`Note: ${it.notes}`, 26, Y, { size: 9.5, fill: '#555555', maxWidth: 325 }));
      Y += 14;
    }
  });

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" />`);
  Y += 18;
  elements.push(svgVectorText('Subtotal:', 22, Y, { size: 11, fill: '#333333' }));
  elements.push(svgVectorText(`₹${Number(order.subtotal || order.total || 0).toFixed(2)}`, W - 22, Y, { size: 11, align: 'end', fill: '#000000' }));
  Y += 16;

  if (Number(order.discount || 0) > 0) {
    elements.push(svgVectorText('Discount:', 22, Y, { size: 10.5, fill: '#b91c1c' }));
    elements.push(svgVectorText(`-₹${Number(order.discount).toFixed(2)}`, W - 22, Y, { size: 10.5, align: 'end', fill: '#b91c1c' }));
    Y += 15;
  }
  if (Number(order.tax || 0) > 0) {
    elements.push(svgVectorText('GST (5%):', 22, Y, { size: 10.5, fill: '#555555' }));
    elements.push(svgVectorText(`₹${Number(order.tax).toFixed(2)}`, W - 22, Y, { size: 10.5, align: 'end', fill: '#000000' }));
    Y += 15;
  }
  if (Number(order.parcel_charge || 0) > 0) {
    elements.push(svgVectorText('Parcel / Packing:', 22, Y, { size: 10.5, fill: '#555555' }));
    elements.push(svgVectorText(`₹${Number(order.parcel_charge).toFixed(2)}`, W - 22, Y, { size: 10.5, align: 'end', fill: '#000000' }));
    Y += 15;
  }
  if (Number(order.extra_dip_charge || 0) > 0) {
    elements.push(svgVectorText(`Extra Dip (${order.extra_dip_name || 'Dip'}):`, 22, Y, { size: 10.5, fill: '#92400e', maxWidth: 240 }));
    elements.push(svgVectorText(`₹${Number(order.extra_dip_charge).toFixed(2)}`, W - 22, Y, { size: 10.5, align: 'end', fill: '#000000' }));
    Y += 15;
  }

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" stroke-dasharray="4,4" />`);
  Y += 22;
  elements.push(svgVectorText('NET TOTAL:', 22, Y, { size: 15, bold: true, fill: '#000000' }));
  elements.push(svgVectorText(`₹${Number(order.total || 0).toFixed(2)}`, W - 22, Y, { size: 16, bold: true, align: 'end', fill: '#000000' }));
  Y += 18;
  elements.push(svgVectorText(`Payment: ${(order.payment_method || 'CASH').toUpperCase()} · ${(order.payment_status || 'PAID').toUpperCase()}`, 22, Y, { size: 10.5, bold: true, fill: '#333333', maxWidth: 336 }));
  Y += 22;

  // Never fall back to another business's UPI ID: no configured VPA = no payment QR on the slip.
  const upiId = String(settings.upi_id || '').trim();
  const cafeName = settings.cafe_name || 'Cafe';
  const cleanRef = String(order.order_number || order.id || '').replace(/[^a-zA-Z0-9]/g, '');
  const cleanNote = `Order #${order.order_number || order.id} - ${cafeName}`.replace(/[^\w\s-]/g, '').trim();
  const upiString = `upi://pay?pa=${upiId}&pn=${encodeURIComponent(cafeName)}&am=${Number(order.total || 0).toFixed(2)}&cu=INR&tn=${encodeURIComponent(cleanNote)}&tr=${cleanRef}`;

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" stroke-dasharray="4,4" />`);
  Y += 18;
  elements.push(`<rect x="${(W - 240) / 2}" y="${Y}" width="240" height="210" fill="#fafafa" stroke="#000000" stroke-width="1.5" rx="6" />`);
  elements.push(svgVectorText('SCAN & PAY VIA UPI', W / 2, Y + 18, { size: 11.5, bold: true, align: 'middle', fill: '#000000' }));
  elements.push(svgVectorText(`₹${Number(order.total || 0).toFixed(2)}`, W / 2, Y + 34, { size: 13.5, bold: true, align: 'middle', fill: '#0b6623' }));

  try {
    if (!upiId) throw new Error('UPI ID not configured for this business');
    const qrCode = QRCode.create(upiString, { errorCorrectionLevel: 'M' });
    const qrGridSize = qrCode.modules.size;
    const boxSize = 120;
    const startX = (W - boxSize) / 2;
    const startY = Y + 42;
    const cellSize = boxSize / qrGridSize;

    elements.push(`<rect x="${startX - 4}" y="${startY - 4}" width="${boxSize + 8}" height="${boxSize + 8}" fill="#ffffff" rx="2" />`);
    for (let r = 0; r < qrGridSize; r++) {
      for (let c = 0; c < qrGridSize; c++) {
        if (qrCode.modules.get(r, c)) {
          const cx = (startX + c * cellSize).toFixed(2);
          const cy = (startY + r * cellSize).toFixed(2);
          const cs = (cellSize + 0.1).toFixed(2);
          elements.push(`<rect x="${cx}" y="${cy}" width="${cs}" height="${cs}" fill="#000000" />`);
        }
      }
    }
  } catch (qrErr) {
    console.warn('[Thermal SVG QR Error]:', qrErr.message);
  }

  elements.push(svgVectorText('WORKS WITH ALL MAJOR UPI APPS', W / 2, Y + 175, { size: 8.2, bold: true, align: 'middle', fill: '#111111' }));
  elements.push(svgVectorText('GPay · PhonePe · Paytm · BHIM', W / 2, Y + 188, { size: 8, align: 'middle', fill: '#555555' }));
  elements.push(svgVectorText(`UPI: ${upiId}`, W / 2, Y + 200, { size: 8, align: 'middle', fill: '#777777', maxWidth: 220 }));
  Y += 225;

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" />`);
  Y += 20;
  elements.push(svgVectorText('Thank you for dining with us!', W / 2, Y, { size: 11, bold: true, align: 'middle', fill: '#000000' }));
  Y += 15;
  const cafeCity = String(settings.cafe_city || (db.prepare('SELECT city FROM cafes WHERE id = ?').get(settings.cafe_id || 'townside') || {}).city || '').trim();
  elements.push(svgVectorText(cafeCity ? `${cafeName} · ${cafeCity}` : cafeName, W / 2, Y, { size: 9.5, align: 'middle', fill: '#666666', maxWidth: 340 }));
  Y += 25;

  return `
<svg width="${W}" height="${Y}" viewBox="0 0 ${W} ${Y}" xmlns="http://www.w3.org/2000/svg">
  ${elements.join('\n  ')}
</svg>
  `;
}

function generateThermalKotSVG(order, items, settings = {}) {
  const W = 380;
  let Y = 30;
  const elements = [];
  const cafeTitle = (settings.cafe_name || 'TOWNSIDE CAFE').toUpperCase();

  elements.push(`<rect width="${W}" height="100%" fill="#ffffff" />`);
  elements.push(svgVectorText('K.O.T. TICKET', W / 2, Y, { size: 20, bold: true, align: 'middle', fill: '#000000' }));
  Y += 18;
  elements.push(svgVectorText(`${cafeTitle} KITCHEN`, W / 2, Y, { size: 11.5, bold: true, align: 'middle', fill: '#222222', maxWidth: 340 }));
  Y += 18;

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" stroke-dasharray="5,4" />`);
  Y += 16;

  elements.push(`<rect x="20" y="${Y}" width="${W - 40}" height="74" fill="#fef3c7" stroke="#f59e0b" rx="4" />`);
  const boxY = Y + 18;
  elements.push(svgVectorText(`KOT: #${order.order_number || order.id}`, 30, boxY, { size: 12, bold: true, fill: '#000000', maxWidth: 215 }));
  elements.push(svgVectorText(`[${(order.type || 'dine_in').toUpperCase()}]`, W - 30, boxY, { size: 11, bold: true, align: 'end', fill: '#000000', maxWidth: 105 }));
  const dStr = new Date(order.created_at || Date.now()).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  const tStr = new Date(order.created_at || Date.now()).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  elements.push(svgVectorText(`Time: ${tStr}, ${dStr}`, 30, boxY + 18, { size: 10.5, fill: '#333333', maxWidth: 320 }));
  elements.push(svgVectorText(`Guest: ${order.customer_name || 'Walk-in'} | Est: ${order.estimated_ready_min || order.estimated_prep_time || 15} Mins`, 30, boxY + 36, { size: 10.5, bold: true, fill: '#92400e', maxWidth: 320 }));
  Y += 86;

  if (order.notes) {
    elements.push(`<rect x="20" y="${Y}" width="${W - 40}" height="32" fill="#fee2e2" stroke="#ef4444" rx="4" />`);
    elements.push(svgVectorText(`Note: ${order.notes}`, 28, Y + 20, { size: 10.5, bold: true, fill: '#991b1b', maxWidth: 324 }));
    Y += 40;
  }
  if (order.extra_dip_charge > 0) {
    elements.push(`<rect x="20" y="${Y}" width="${W - 40}" height="30" fill="#fef3c7" stroke="#fde68a" rx="4" />`);
    elements.push(svgVectorText(`EXTRA DIP: ${order.extra_dip_name || 'Dip'} (+₹${order.extra_dip_charge})`, 28, Y + 19, { size: 10.5, bold: true, fill: '#92400e', maxWidth: 324 }));
    Y += 38;
  }

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" />`);
  Y += 16;
  elements.push(svgVectorText('ITEM DETAILS', 22, Y, { size: 11.5, bold: true, fill: '#000000' }));
  elements.push(svgVectorText('QTY', W - 22, Y, { size: 11.5, bold: true, align: 'end', fill: '#000000' }));
  Y += 8;
  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1" />`);
  Y += 22;

  items.forEach(it => {
    elements.push(svgVectorText(it.name || 'Item', 22, Y, { size: 13, bold: true, fill: '#000000', maxWidth: 280 }));
    elements.push(svgVectorText(String(it.qty || 1), W - 22, Y, { size: 14, bold: true, align: 'end', fill: '#000000' }));
    Y += 18;

    const subItems = getDishSubItems(it, db);
    if (subItems && subItems.length > 0) {
      subItems.forEach(sub => {
        elements.push(svgVectorText(`-> ${sub}`, 30, Y, { size: 11, bold: true, fill: '#0f172a', maxWidth: 320 }));
        Y += 15;
      });
    }
    const extraCusts = (it.customizations || []).filter(c => c.customization_type !== 'meal_choice');
    if (extraCusts.length > 0) {
      elements.push(svgVectorText(`-> ${extraCusts.map(c => c.label || c.name).join(', ')}`, 30, Y, { size: 10.5, bold: true, fill: '#111111', maxWidth: 320 }));
      Y += 14;
    }
    if (it.notes) {
      elements.push(svgVectorText(`-> Note: ${it.notes}`, 26, Y, { size: 10.5, fill: '#444444', maxWidth: 325 }));
      Y += 14;
    }
    Y += 4;
  });

  elements.push(`<line x1="20" y1="${Y}" x2="${W - 20}" y2="${Y}" stroke="#000000" stroke-width="1.5" />`);
  Y += 20;
  elements.push(svgVectorText('*** SEND TO KITCHEN / BARISTA ***', W / 2, Y, { size: 11, bold: true, align: 'middle', fill: '#000000', maxWidth: 340 }));
  Y += 15;
  elements.push(svgVectorText(`${settings.cafe_name || 'Our Cafe'} Kitchen System`, W / 2, Y, { size: 9.5, align: 'middle', fill: '#666666', maxWidth: 340 }));
  Y += 25;

  return `
<svg width="${W}" height="${Y}" viewBox="0 0 ${W} ${Y}" xmlns="http://www.w3.org/2000/svg">
  ${elements.join('\n  ')}
</svg>
  `;
}

// ── Thermal Slip PNG Image Endpoints (GET & POST, with safe SVG fallback) ──
function resolveOrderItemsFallback(order, fallbackItems = []) {
  let items = Array.isArray(fallbackItems) && fallbackItems.length ? fallbackItems : [];
  const numId = Number(order?.id);
  if (!items.length && Number.isFinite(numId) && numId > 0) {
    items = enrichOrderItems(numId);
    if (!items.length) {
      const kt = db.prepare('SELECT items FROM kitchen_tickets WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(numId);
      if (kt && kt.items) {
        try {
          const parsed = typeof kt.items === 'string' ? JSON.parse(kt.items) : kt.items;
          if (Array.isArray(parsed)) items = parsed;
        } catch (_) { }
      }
    }
  }
  if (!items.length && Array.isArray(order?.items)) {
    items = order.items;
  }
  return items;
}

const handleSlipImagePOST = async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const isKOT = req.path.includes('/kot') || req.params.targetType === 'kot';
    let { order, items, settings } = req.body || {};

    const ident = order?.id || order?.order_number;
    if (ident && ident !== 'NEW' && ident !== 'latest' && ident !== 'LIVE') {
      const dbOrder = db.prepare('SELECT * FROM orders WHERE (order_number = ? OR id = ?) AND cafe_id = ?').get(ident, ident, cafeId)
        || db.prepare('SELECT * FROM orders WHERE order_number = ? OR id = ?').get(ident, ident);
      if (dbOrder) {
        order = { ...dbOrder, ...order, id: dbOrder.id, order_number: dbOrder.order_number || order.order_number };
      }
    }
    if (!order || (!order.total && !items?.length && ident === 'LIVE')) {
      const latest = db.prepare('SELECT * FROM orders WHERE cafe_id = ? ORDER BY id DESC LIMIT 1').get(cafeId);
      if (latest) order = latest;
    }
    if (!order) {
      order = {
        id: 1,
        cafe_id: cafeId,
        order_number: 'ORD-LIVE',
        type: 'dine_in',
        customer_name: 'Walk-in Customer',
        total: 0,
        subtotal: 0,
        created_at: new Date().toISOString()
      };
    }
    items = resolveOrderItemsFallback(order, items);
    if (!settings) {
      settings = getCafeSettings(order.cafe_id || cafeId);
    }
    const svg = isKOT
      ? generateThermalKotSVG(order, items, settings)
      : generateThermalBillSVG(order, items, settings);
    const png = await renderSvgToPngOrNull(svg);
    if (png) {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `inline; filename="${isKOT ? 'KOT' : 'Bill'}_Slip_${order.order_number || order.id || 'LIVE'}.png"`);
      return res.send(png);
    }
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${isKOT ? 'KOT' : 'Bill'}_Slip_${order.order_number || order.id || 'LIVE'}.svg"`);
    res.send(svg);
  } catch (err) {
    console.error('Slip image POST error:', err);
    res.status(500).send(err.message);
  }
};

const handleSlipImageGET = async (req, res) => {
  try {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const isKOT = req.path.includes('/kot') || req.params.targetType === 'kot';
    const ident = req.params.orderIdentifier;
    let order = null;
    if (ident && ident !== 'NEW' && ident !== 'latest' && ident !== 'LIVE' && ident !== 'null' && ident !== 'undefined') {
      order = db.prepare('SELECT * FROM orders WHERE (order_number = ? OR id = ?) AND cafe_id = ?').get(ident, ident, cafeId)
        || db.prepare('SELECT * FROM orders WHERE order_number = ? OR id = ?').get(ident, ident);
    }
    if (!order) {
      order = db.prepare('SELECT * FROM orders WHERE cafe_id = ? ORDER BY id DESC LIMIT 1').get(cafeId);
    }
    if (!order) {
      order = {
        id: 1,
        cafe_id: cafeId,
        order_number: 'ORD-LIVE',
        type: 'dine_in',
        customer_name: 'Walk-in Customer',
        total: 0,
        subtotal: 0,
        created_at: new Date().toISOString()
      };
    }
    const items = resolveOrderItemsFallback(order, []);
    const settings = getCafeSettings(order.cafe_id || cafeId);
    const svg = isKOT
      ? generateThermalKotSVG(order, items, settings)
      : generateThermalBillSVG(order, items, settings);
    const png = await renderSvgToPngOrNull(svg);
    if (png) {
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', `inline; filename="${isKOT ? 'KOT' : 'Bill'}_Slip_${order.order_number || order.id || 'LIVE'}.png"`);
      return res.send(png);
    }
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Content-Disposition', `inline; filename="${isKOT ? 'KOT' : 'Bill'}_Slip_${order.order_number || order.id || 'LIVE'}.svg"`);
    res.send(svg);
  } catch (err) {
    console.error('Slip image GET error:', err);
    res.status(500).send(err.message);
  }
};

app.post('/api/slip/image/bill', handleSlipImagePOST);
app.post('/api/slip/image/kot', handleSlipImagePOST);
app.post('/api/slip/image/:targetType', handleSlipImagePOST);
app.post('/slip/image/:targetType', handleSlipImagePOST);

app.get('/api/slip/image/bill/:orderIdentifier', handleSlipImageGET);
app.get('/api/slip/image/kot/:orderIdentifier', handleSlipImageGET);
app.get('/api/slip/image/:targetType/:orderIdentifier', handleSlipImageGET);
app.get('/slip/image/:targetType/:orderIdentifier', handleSlipImageGET);

// ── Serve admin and customer menu SPA routes ONLY (Fail closed on unknown paths) ──
app.use((req, res) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/slip')) return res.status(404).json({ error: 'Not found' });
  const accept = String(req.get('accept') || '');
  const p = req.path || '/';
  const setNoCache = () => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  };
  if (p === '/Menu/admin' || p === '/Menu/admin/' || p === '/admin' || p === '/admin/') {
    setNoCache();
    return res.sendFile(path.join(__dirname, '../admin/index.html'));
  }
  if (p === '/Menu' || p === '/Menu/') {
    setNoCache();
    return res.sendFile(path.join(__dirname, '../index.html'));
  }
  if (p === '/app' || p === '/app/' || p === '/Menu/app' || p === '/Menu/app/') {
    setNoCache();
    return res.sendFile(path.join(__dirname, '../app/index.html'));
  }
  if (p === '/welcome' || p === '/welcome/' || p === '/') {
    setNoCache();
    return res.sendFile(path.join(__dirname, '../welcome/index.html'));
  }
  if (accept.includes('text/html') && (p.startsWith('/admin/') || p.startsWith('/Menu/admin/'))) {
    setNoCache();
    return res.sendFile(path.join(__dirname, '../admin/index.html'));
  }
  return res.status(404).json({ error: 'Not found' });
});

server.listen(PORT, () => {
  try { ensureMultiTenantColumns(); } catch (mtErr) { console.warn('Multi-tenant migration note:', mtErr.message); }
  // Phase 1: numbered migrations, each run behind a verified full copy of the database (backend/migrations).
  // Runs before any request is served (better-sqlite3 is synchronous). A failed migration stops the server
  // rather than serving on a half-changed schema; the error names the copy to restore from.
  try {
    const mig = require('./migrations').applyPending(db, { Database: require('better-sqlite3'), dbPath: DB_PATH });
    if (mig.applied.length) console.log(`✅ [Migrations] Applied: ${mig.applied.join(', ')}`);
    rbac.resetReady();
    rbac.invalidate();
    memberships.resetReady();
  } catch (migErr) {
    console.error(`❌ [Migrations] ${migErr.message}`);
    process.exit(1);
  }
  console.log(`\n🍵 Townside Cafe Multi-Tenant SaaS Management System`);
  console.log(`📡 API Server: http://localhost:${PORT}`);
  console.log(`🔌 WebSocket:  ws://localhost:${PORT}/ws`);
  console.log(`\n🔐 Dual WhatsApp Engine: Platform Auth (OTP/Reset) + Per-Cafe Ops (Bills/KOTs/Offers)\n`);

  // Start Dual WhatsApp Engine (System Auth + All Active Per-Cafe Ops Gateways)
  try {
    waGateway.initAllSavedGateways(
      (statusData) => {
        broadcast('whatsapp_gateway_status', statusData, statusData?.cafe_id || null);
      },
      async ({ cafeId: incomingCafeId, phone, jid, name, text, rawMessage }) => {
        const cafeId = incomingCafeId || 'townside';
        return tenantStorage.run({ cafeId }, async () => {
          try {
            const s = getCafeSettings(cafeId);
            if (!s.whatsapp_incoming_bot) return; // bot is toggled OFF

            const rawText = (text || '').trim();
            if (!rawText) return;

            const lower = rawText.toLowerCase();
            const cafeName = s.cafe_name || 'Our Cafe';
            const menuUrl = s.whatsapp_menu_url || (cafeId === 'townside' ? 'https://townsidecafe.in/Menu/' : `https://townsidecafe.in/Menu/?cafe=${encodeURIComponent(cafeId)}`);
            const customerName = name || 'Valued Guest';
            const targetRecipient = jid || phone;

            const cleanPhone = (phone || '').replace(/\D/g, '').slice(-10);
            const ownerPhone = (s.cafe_phone || '').replace(/\D/g, '').slice(-10);
            const chefPhone = (s.chef_whatsapp || '').replace(/\D/g, '').slice(-10);

            // Auto-detect forwarded bank / UPI payment credit alerts for THIS cafe
            if (typeof app.locals?.processUPIAlert === 'function' && /(credited|received\s*(rs|₹|inr)|upi\s*ref|utr|rrn)/i.test(lower)) {
              const detected = app.locals.processUPIAlert({ text: rawText, sender: cleanPhone || name || 'WhatsApp Alert', cafeId });
              if (detected && detected.matched) {
                console.log(`⚡ [WA UPI Auto-Detect:${cafeId}] Order #${detected.order_number} marked PAID via UPI alert (₹${detected.amount}, UTR: ${detected.utr})`);
                return;
              }
            }

            if (cleanPhone && (cleanPhone === ownerPhone || cleanPhone === chefPhone)) {
              return;
            }

            // Ignore List scoped to cafe
            try {
              db.exec(`CREATE TABLE IF NOT EXISTS wa_bot_ignore_list (phone TEXT PRIMARY KEY, cafe_id TEXT DEFAULT 'townside', name TEXT, reason TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
              if (cleanPhone) {
                const isIgnored = db.prepare('SELECT 1 FROM wa_bot_ignore_list WHERE cafe_id = ? AND phone LIKE ? LIMIT 1').get(cafeId, `%${cleanPhone}%`);
                if (isIgnored) return;
              }
            } catch (_) { }

            const casualChitChat = [
              'hm', 'hmm', 'hmmm', 'ok', 'okk', 'kk', 'k', 'hnji', 'haanji', 'hanji', 'haji',
              'theek', 'theek h', 'theek hai', 'accha', 'acha', 'ha', 'haa', 'haan', 'nahi', 'na',
              'yo', 'bye', 'tc', 'gn', 'gm', 'good morning', 'good night', 'shubh ratri',
              'kaha ho', 'kidhar ho', 'call me', 'call karo', 'free ho', 'free ho kya',
              'voice recording', 'sir voice recording pejo', 'eh ki msg a', 'ki bhj k dlt kr re',
              'dlt kr re', 'photo bhejo', 'pic bhejo', 'hlo', 'hlw'
            ];
            if (casualChitChat.includes(lower) || lower.length <= 1 || /^[\?\!\.\,\s]+$/.test(lower)) {
              return;
            }

            const cafeKeywords = [
              'menu', 'order', 'food', 'dish', 'dishes', 'item', 'items', 'khaana', 'khana',
              'pizza', 'burger', 'fries', 'shake', 'shakes', 'coffee', 'chai', 'tea', 'pasta',
              'wrap', 'sandwich', 'sandwiches', 'maggi', 'garlic', 'bread', 'drink', 'beverage',
              'combo', 'combos', 'offer', 'offers', 'deal', 'deals', 'discount', 'discounts',
              'coupon', 'promo', 'bogo', 'price', 'rate', 'rates', 'cost', 'kitne', 'kitna',
              'timing', 'timings', 'time', 'open', 'close', 'opening', 'closing', 'kab khulega',
              'table', 'seat', 'booking', 'reserve', 'reservation', 'dine', 'dine in',
              'delivery', 'parcel', 'pack', 'takeaway', 'deliver',
              'cafe', 'restaurant', 'location', 'address', 'kaha par hai',
              ...String(cafeName).toLowerCase().split(/\s+/).filter(w => w.length >= 4 && !['cafe', 'restaurant', 'kitchen'].includes(w)),
              'loyalty', 'points', 'cashback', 'review', 'feedback', 'namaste'
            ];
            const hasCafeIntent = cafeKeywords.some(kw => lower.includes(kw));

            // 5. Custom Auto-Reply Rules for THIS cafe
            try {
              const customRules = db.prepare('SELECT * FROM wa_auto_replies WHERE cafe_id = ? AND is_active = 1').all(cafeId);
              for (const rule of customRules) {
                const kw = (rule.keyword || rule.trigger_keyword || '').toLowerCase().trim();
                const rawReply = (rule.response || rule.reply_message || '').trim();
                if (!kw || kw.length < 2 || !rawReply) continue;

                let matched = false;
                if (rule.match_type === 'exact') {
                  matched = lower === kw;
                } else if (rule.match_type === 'starts_with') {
                  matched = lower.startsWith(kw);
                } else {
                  const words = lower.split(/[\s,\.\?!]+/);
                  matched = words.includes(kw) || (kw.length >= 4 && lower.includes(kw));
                }

                if (matched) {
                  const reply = businessProfile.renderPlaceholders(rawReply, getBusinessProfile(cafeId, menuUrl), { customerName });
                  if (reply && reply.trim()) {
                    await waGateway.sendCafeTextMessage(cafeId, targetRecipient, reply.trim());
                    logWAMessage('text', cleanPhone || phone, customerName, reply.trim(), 'sent', 'auto_reply_rule', cafeId);
                    return;
                  }
                }
              }
            } catch (_) { }

            // 6. Direct Fast Keywords (MENU, OFFERS)
            if (lower === 'menu' || lower === 'food' || lower === 'menu card' || lower === 'digital menu') {
              const menuMsg = `📋 *${cafeName} — Live Digital Menu* ☕✨\n\n` +
                `Explore our delicious menu with photos, customization & pricing:\n\n` +
                `👉 *Order Online / View Menu:*\n${menuUrl}\n\n` +
                `Reply with any question or table reservation! ❤️`;
              await waGateway.sendCafeTextMessage(cafeId, targetRecipient, menuMsg);
              logWAMessage('text', cleanPhone || phone, customerName, menuMsg, 'sent', 'keyword_menu', cafeId);
              return;
            }

            if (lower === 'offer' || lower === 'offers' || lower === 'deal' || lower === 'discount' || lower === 'deals') {
              let activeOffers = [];
              try {
                activeOffers = db.prepare('SELECT name as title, code, COALESCE(discount_pct, customer_savings_pct, 10) as discount_pct, description FROM combo_offers WHERE cafe_id = ? AND is_active = 1 LIMIT 4').all(cafeId);
              } catch (_) { }

              let offerMsg = `🔥 *${cafeName} — Today's Special Offers & Combos!* 🎉\n\n`;
              if (activeOffers.length > 0) {
                activeOffers.forEach((o, idx) => {
                  offerMsg += `${idx + 1}️⃣ *${o.title}*\n`;
                  if (o.description) offerMsg += `   ↳ ${o.description}\n`;
                  if (o.code) offerMsg += `   ↳ Use Code: *${o.code}* (${o.discount_pct}% OFF)\n`;
                });
              } else {
                offerMsg += `🎉 Check out our fresh chef specials & combos on the live menu!\n`;
              }
              offerMsg += `\n👉 *Claim Your Offer:* ${menuUrl}\n` +
                (s.cafe_address ? `📍 ${s.cafe_address} 💖` : '');
              await waGateway.sendCafeTextMessage(cafeId, targetRecipient, offerMsg);
              logWAMessage('text', cleanPhone || phone, customerName, offerMsg, 'sent', 'keyword_offers', cafeId);
              return;
            }

            if (!hasCafeIntent) return;

            // 7. 🤖 GEMINI AI INTELLIGENT AUTO-REPLY BOT for THIS Cafe
            if (geminiService && geminiService.getApiKey && geminiService.getApiKey()) {
              try {
                let activeOffers = [];
                try {
                  activeOffers = db.prepare('SELECT name as title, code, COALESCE(discount_pct, customer_savings_pct, 10) as discount_pct FROM combo_offers WHERE cafe_id = ? AND is_active = 1 LIMIT 3').all(cafeId);
                } catch (_) { }
                const offersSummary = activeOffers.length > 0
                  ? activeOffers.map(o => `${o.title} (Code: ${o.code || 'None'}, ${o.discount_pct}% off)`).join(', ')
                  : 'Special combos & seasonal offers';

                let pointsInfo = '';
                if (cleanPhone) {
                  try {
                    const cust = db.prepare('SELECT name, loyalty_points FROM customers WHERE cafe_id = ? AND phone LIKE ? LIMIT 1').get(cafeId, `%${cleanPhone}%`);
                    if (cust) pointsInfo = `Customer name: ${cust.name || customerName}, loyalty points: ${cust.loyalty_points || 0}.`;
                  } catch (_) { }
                }

                const aiPrompt = `Customer "${customerName}" sent this incoming WhatsApp message to ${cafeName}:
"${rawText}"

CAFE CONTEXT:
- Name: ${cafeName} (${s.cafe_food_type || 'Cafe & Dining'})
- Location: ${s.cafe_address || 'Local Outlet'}
- Digital Menu Link: ${menuUrl}
- Current Active Offers: ${offersSummary}
${pointsInfo}

TASK:
Craft a polite, warmly hospitable, engaging WhatsApp reply on behalf of ${cafeName}.
CRITICAL INSTRUCTION: If this message is a personal greeting to a personal friend, casual chit-chat, or unrelated to ${cafeName}, reply with ONLY the single word "SKIP".
Otherwise:
1. Directly answer their inquiry about food, menu, timings or table.
2. Use authentic WhatsApp formatting (*bold*, _italic_) and relevant food emojis.
3. If they ask for menu or food, include the menu link: ${menuUrl}.
4. Keep it concise (max 60 words).

Reply with ONLY the message text to be sent on WhatsApp:`;

                const aiReplyObj = await geminiService.generateText({
                  prompt: aiPrompt,
                  module: 'whatsapp_bot'
                });

                if (aiReplyObj && aiReplyObj.text) {
                  const aiReplyText = aiReplyObj.text.trim();
                  if (aiReplyText && !aiReplyText.toUpperCase().includes('SKIP')) {
                    await waGateway.sendCafeTextMessage(cafeId, targetRecipient, aiReplyText);
                    logWAMessage('text', cleanPhone || phone, customerName, aiReplyText, 'sent', 'gemini_ai_bot', cafeId);
                    return;
                  }
                }
              } catch (aiErr) {
                console.warn(`Gemini AI WhatsApp bot error (${cafeId}):`, aiErr.message);
              }
            }
          } catch (handlerErr) {
            console.warn('Incoming WhatsApp message handler error:', handlerErr.message);
          }
        });
      }
    );
  } catch (waInitErr) {
    console.warn('WhatsApp gateway init warning:', waInitErr.message);
  }
});
