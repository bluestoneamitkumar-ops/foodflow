// =====================================================
// TOWNSIDE CAFE — Real WhatsApp OTP & Authentication System
// Zero Dummy Login · QR First Gateway · Baileys Verified
// =====================================================

const path = require('path');
const crypto = require('crypto');
const security = require('./security');
const tenantDefaults = require('./tenantDefaults');
const lockout = require('./lockout');

function setupAuthRoutes(app, db, waGateway, broadcast, auditLog) {
  let dbModuleHelpers = {};
  try { dbModuleHelpers = require('./database'); } catch (_) {}

  function saveOtpRecord(phone, rec) {
    try {
      db.prepare(`
        INSERT OR REPLACE INTO wa_otp_codes
        (phone, otp, otp_hash, cafe_id, cafe_name, is_super_admin, staff_id, role, sent_at, expires_at, attempts)
        VALUES (?, '[HASHED]', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        phone,
        rec.otpHash,
        rec.cafeId || 'townside',
        rec.cafeName || 'Townside Cafe',
        rec.isSuperAdmin ? 1 : 0,
        rec.staffId || null,
        rec.role || 'owner',
        rec.sentAt,
        rec.expiresAt,
        rec.attempts || 0
      );
    } catch (_) { }
  }

  function getOtpRecord(phone) {
    try {
      const row = db.prepare('SELECT * FROM wa_otp_codes WHERE phone = ?').get(phone);
      if (row && row.otp_hash) {
        return {
          otpHash: row.otp_hash,
          cafeId: row.cafe_id,
          cafeName: row.cafe_name,
          isSuperAdmin: !!row.is_super_admin,
          staffId: row.staff_id,
          role: row.role,
          sentAt: row.sent_at,
          expiresAt: row.expires_at,
          attempts: row.attempts || 0
        };
      }
    } catch (_) { }
    return null;
  }

  function deleteOtpRecord(phone) {
    try { db.prepare('DELETE FROM wa_otp_codes WHERE phone = ?').run(phone); } catch (_) { }
  }

  function saveAuthSession(user, cafe, req, ttlMs = security.SESSION_TTL_MS) {
    return security.createSessionRecord(db, { user, cafe, ttlMs, req });
  }

  // Helper: Dispatch instant WhatsApp security notification on new login
  async function sendLoginSecurityAlert(toPhone, cafeName, userName, method) {
    if (!toPhone || typeof waGateway.sendTextMessage !== 'function') return;
    const clean = toPhone.toString().replace(/\D/g, '').slice(-10);
    const timeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    const alertMsg =
      `🛡️ * SECURITY NOTIFICATION — New Login Detected * ☕
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🏢 * Cafe:* ${ cafeName }
👤 * User:* ${ userName }
🔐 * Login Method:* ${ method }
🕒 * Time:* ${ timeStr }
🌐 * Status:* Active Authenticated Session
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Agar yeh login aapne nahi kiya, toh turant apna Passcode reset karein ya platform creator ko report karein.
_Antigravity Multi - Cafe SaaS Security Shield_`;

    try {
      await waGateway.sendTextMessage(clean, alertMsg);
      console.log(`[Security Alert] Login alert sent to + 91 ${ clean } (${ cafeName })`);
    } catch (err) {
      console.warn(`[Security Alert] Could not send alert to + 91 ${ clean }: `, err.message);
    }
  }

  // Clean expired OTPs & reset codes every 60s
  setInterval(() => {
    const now = Date.now();
    try { db.prepare('DELETE FROM wa_otp_codes WHERE expires_at < ?').run(now); } catch (_) { }
    try { db.prepare('DELETE FROM passcode_reset_codes WHERE expires_at < ?').run(now); } catch (_) { }
  }, 60 * 1000);

  // 1. Gateway Status for Login Screen
  app.get('/api/auth/gateway-status', (req, res) => {
    try {
      const gw = waGateway.getWhatsAppStatus();
      const isSuper = !!(req.authUser && req.authUser.is_super_admin);
      // Linking QR / pairing codes are only ever shown to a signed-in Super Admin.
      const allowBootstrapPairing = false;
      res.json({
        connected: !!gw.connected,
        status: gw.status || 'disconnected',
        phone: (req.authUser || !gw.phone) ? (gw.phone || null) : `******${String(gw.phone).slice(-4)}`,
        name: req.authUser ? (gw.name || null) : null,
        qr: (isSuper || allowBootstrapPairing) ? (gw.qr || null) : null,
        pairingCode: (isSuper || allowBootstrapPairing) ? (gw.pairingCode || null) : null,
        pairingPhone: isSuper ? (gw.pairingPhone || null) : null,
        pairing: !!gw.pairing,
        hasAuth: !!gw.hasAuth
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 1b. Verify Active Session Token (Used on admin load / welcome-to-admin redirect)
  app.get('/api/auth/session', (req, res) => {
    try {
      const token = security.extractBearerToken(req);
      if (!token) {
        return res.status(401).json({ valid: false, error: 'No token provided' });
      }
      const sess = security.verifySessionToken(db, token);
      if (!sess) {
        return res.status(401).json({ valid: false, error: 'Session expired or invalid' });
      }
      return res.json({
        valid: true,
        session_id: sess.sessionId,
        user: sess.user,
        cafe: sess.cafe
      });
    } catch (err) {
      console.error('[Auth Session Error]:', err);
      res.status(500).json({ valid: false, error: err.message });
    }
  });

  // 1c. Logout & Device Session Management
  app.post('/api/auth/logout', security.requireAuth, (req, res) => {
    const token = security.extractBearerToken(req);
    security.revokeSessionByToken(db, token);
    res.json({ success: true, message: 'Logged out successfully' });
  });

  app.post('/api/auth/logout-all', security.requireAuth, (req, res) => {
    try {
      db.prepare('UPDATE auth_sessions SET revoked_at = ? WHERE user_id = ? AND cafe_id = ? AND revoked_at IS NULL')
        .run(Date.now(), req.authUser.id, req.authUser.cafe_id);
      res.json({ success: true, message: 'All sessions revoked' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/auth/sessions', security.requireAuth, (req, res) => {
    try {
      const now = Date.now();
      const rows = req.authUser.is_super_admin
        ? db.prepare('SELECT id, user_id, cafe_id, role, user_agent, ip, created_at, expires_at, last_seen_at FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 50').all(now)
        : db.prepare('SELECT id, user_id, cafe_id, role, user_agent, ip, created_at, expires_at, last_seen_at FROM auth_sessions WHERE user_id = ? AND cafe_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC LIMIT 30').all(req.authUser.id, req.authUser.cafe_id, now);
      res.json({ success: true, current_session_id: req.authSession?.sessionId || null, sessions: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/auth/sessions/:id', security.requireAuth, (req, res) => {
    const ok = security.revokeSessionById(db, req.params.id, req.authUser);
    if (!ok) return res.status(404).json({ error: 'Session not found' });
    res.json({ success: true });
  });

  // 2. Request QR Code / Trigger Pairing
  app.post('/api/auth/request-qr', security.requireSuperAdmin, async (req, res) => {
    try {
      const gw = waGateway.getWhatsAppStatus();
      if (gw.connected) {
        return res.json({ success: true, connected: true, status: gw.status });
      }
      const isSuper = !!(req.authUser && req.authUser.is_super_admin);
      if (gw.hasAuth && !isSuper) {
        return res.status(403).json({ success: false, error: 'SuperAdmin auth required to re-pair linked gateway.' });
      }
      // Do NOT destroy an active pairing session or live QR socket!
      if (gw.pairingCode || gw.pairing || gw.status === 'qr_ready' || gw.status === 'connecting') {
        return res.json({
          success: true,
          connected: false,
          status: gw.status,
          qr: gw.qr,
          pairingCode: gw.pairingCode || null
        });
      }
      // Initialize gateway only when genuinely disconnected
      await waGateway.initWhatsAppGateway();
      const updated = waGateway.getWhatsAppStatus();
      res.json({
        success: true,
        connected: !!updated.connected,
        status: updated.status,
        qr: updated.qr
      });
    } catch (err) {
      console.error('[Auth] Error requesting QR:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 3. Send WhatsApp OTP
  app.post('/api/auth/send-whatsapp-otp', async (req, res) => {
    try {
      const rawPhone = (req.body.phone || '').toString();
      const cleanPhone = rawPhone.replace(/\D/g, '').slice(-10);

      if (!cleanPhone || cleanPhone.length !== 10) {
        return res.status(400).json({
          success: false,
          error: 'Kripya 10-digit mobile number enter karein (e.g. 98XXXXXXXX).'
        });
      }

      // Check if WhatsApp Gateway is online
      const gw = waGateway.getWhatsAppStatus();
      if (!gw.connected) {
        return res.status(503).json({
          success: false,
          needQR: true,
          error: 'WhatsApp Gateway abhi link nahi hai! Kripya pehle QR Code scan karke WhatsApp connect karein.'
        });
      }

      // Rate limit check: IP + phone sliding window + 15s cooldown between OTP requests
      const ipRl = security.consumeRateLimit(`otp_send_ip:${security.getClientIp(req)}`, 12, 10 * 60 * 1000);
      if (!ipRl.allowed) {
        return res.status(429).json({ success: false, error: `Bahut zyada OTP requests. ${ipRl.retryAfterSec}s baad try karein.` });
      }
      const existing = getOtpRecord(cleanPhone);
      const now = Date.now();
      if (existing && existing.sentAt && (now - existing.sentAt < security.OTP_COOLDOWN_MS)) {
        const remaining = Math.ceil((security.OTP_COOLDOWN_MS - (now - existing.sentAt)) / 1000);
        return res.status(429).json({
          success: false,
          error: `Kripya naye OTP ke liye ${ remaining } second intezar karein.`
        });
      }

      // Multi-Tenant Cafe Unique Identity Check:
      // Mobile number is the unique identity of each registered cafe!
      let matchedCafe = null;
      let staffMember = null;

      // 1. Look up cafe by registered owner phone in cafes table
      try {
        matchedCafe = db.prepare("SELECT * FROM cafes WHERE phone LIKE ? AND status = 'active'").get('%' + cleanPhone);
      } catch (err) {
        console.warn('Cafe lookup error:', err);
      }

      // 2. Check if registered staff in staff table
      if (!matchedCafe) {
        try {
          staffMember = db.prepare("SELECT * FROM staff WHERE phone LIKE ? AND status = 'active'").get('%' + cleanPhone);
          if (staffMember && staffMember.cafe_id) {
            matchedCafe = db.prepare("SELECT * FROM cafes WHERE id = ?").get(staffMember.cafe_id);
          }
        } catch (_) { }
      }

      // FoodFlow: a phone number never grants Super Admin. Platform admins sign in at
      // /api/platform/auth/login with email + password + MFA.

      // STRICT SECURITY REJECTION: If number does NOT belong to any cafe or staff, block and flag as unregistered!
      if (!matchedCafe) {
        let pendingCafe = null;
        try {
          pendingCafe = db.prepare("SELECT * FROM cafes WHERE phone LIKE ? AND (status = 'pending' OR status = 'pending_approval')").get('%' + cleanPhone);
        } catch (_) { }

        if (pendingCafe) {
          return res.status(403).json({
            success: false,
            not_registered: true,
            is_pending: true,
            phone: cleanPhone,
            error: `⏳ Portal Permission Pending: Aapka cafe(${ pendingCafe.name }) register ho chuka hai lekin Portal Owner(Amit Kumar) ke approval ke liye pending hai.Approval milte hi aap login kar sakenge.`
          });
        }

        return res.status(403).json({
          success: false,
          not_registered: true,
          phone: cleanPhone,
          error: `🔒 Access Restricted: Mobile number +91 ${cleanPhone} hamare portal par registered nahi hai. Kripya apne business owner ya FoodFlow support se sampark karein.`
        });
      }

      const targetCafe = matchedCafe;

      // Generate cryptographically random 6-digit OTP and store SHA-256 salted hash only
      const otp = String(crypto.randomInt(100000, 1000000));
      const { hash: otpHash } = security.hashOtp(otp);

      saveOtpRecord(cleanPhone, {
        otpHash,
        cafeId: targetCafe.id,
        cafeName: targetCafe.name,
        isSuperAdmin: false,
        staffId: staffMember ? staffMember.id : null,
        role: staffMember ? staffMember.role : 'owner',
        sentAt: now,
        expiresAt: now + security.OTP_TTL_MS,
        attempts: 0
      });

      // Dispatch WhatsApp message branded for THAT SPECIFIC CAFE
      const otpMsg =
        `🔐 * ${ targetCafe.name } — Security Verification * ☕\n\n` +
        `Namaste! Aapka ${ targetCafe.name } Management & POS Portal login verification code hai: \n\n` +
        `👉 * ${ otp }*\n\n` +
        `⏱️ * Valid for 5 minutes only.*\n` +
        `🛡️ Suraksha ke liye yeh OTP kisi ke sath share na karein.\n\n` +
        `📍 ${ targetCafe.address || targetCafe.city || 'Cafe POS Hub' } `;

      await waGateway.sendTextMessage(cleanPhone, otpMsg);

      if (typeof auditLog === 'function') {
        auditLog(1, 'System', 'AUTH_OTP_SENT', 'security', null, null, null, `WhatsApp OTP dispatched to + 91 ${ cleanPhone } `, 'WhatsApp Gateway');
      }

      console.log(`[Auth] WhatsApp OTP dispatched to +91 ${ cleanPhone }`);

      const gwClean = String(gw.phone || '').replace(/\D/g, '').slice(-10);
      const selfChatNotice = !!(gwClean && gwClean === cleanPhone);

      res.json({
        success: true,
        phone: cleanPhone,
        selfChatNotice,
        message: selfChatNotice
          ? `OTP aapke apne WhatsApp (+91 ${cleanPhone} → "Message Yourself") chat par bheja gaya hai! Self-chat par sound silent ho sakta hai.`
          : `OTP aapke WhatsApp(+91 ${ cleanPhone }) par bhej diya gaya hai! Check karein.`
      });
    } catch (err) {
      console.error('[Auth] Send OTP error:', err);
      res.status(500).json({
        success: false,
        error: 'WhatsApp message send nahi ho paya: ' + (err.message || 'Gateway error')
      });
    }
  });

  // 4. Verify WhatsApp OTP
  app.post('/api/auth/verify-whatsapp-otp', (req, res) => {
    try {
      const rawPhone = (req.body.phone || '').toString();
      const cleanPhone = rawPhone.replace(/\D/g, '').slice(-10);
      const userOtp = (req.body.otp || '').toString().trim();

      if (!cleanPhone || !userOtp) {
        return res.status(400).json({ success: false, error: 'Mobile number aur OTP dono enter karein.' });
      }

      const verifyRl = security.consumeRateLimit(`otp_verify:${security.getClientIp(req)}:${cleanPhone}`, 10, 10 * 60 * 1000);
      if (!verifyRl.allowed) {
        return res.status(429).json({ success: false, error: `Too many verification attempts. Retry in ${verifyRl.retryAfterSec}s.` });
      }

      const otpLockKey = `otp:${cleanPhone}`;
      const otpLock = lockout.getLockStatus(db, otpLockKey);
      if (otpLock.locked) {
        return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked after repeated failures. Retry in ${otpLock.retryAfterSec}s.` });
      }

      const record = getOtpRecord(cleanPhone);
      if (!record) {
        return res.status(400).json({
          success: false,
          error: 'OTP expire ho chuka hai ya request nahi mili. Kripya naya OTP mangwayein.'
        });
      }

      if (Date.now() > record.expiresAt) {
        deleteOtpRecord(cleanPhone);
        return res.status(400).json({
          success: false,
          error: 'OTP expire ho gaya hai (5 minute samapt). Kripya dobara OTP mangwayein.'
        });
      }

      if (!security.verifyOtpHash(userOtp, record.otpHash)) {
        lockout.recordFailure(db, otpLockKey);
        record.attempts = (record.attempts || 0) + 1;
        if (record.attempts >= security.OTP_MAX_ATTEMPTS) {
          deleteOtpRecord(cleanPhone);
          return res.status(403).json({
            success: false,
            error: 'Zyada galat OTP enter kiye gaye! Kripya dobara naya OTP generate karein.'
          });
        }
        saveOtpRecord(cleanPhone, record);
        return res.status(400).json({
          success: false,
          error: `Galat OTP enter kiya hai! WhatsApp par aaya 6-digit code check karein. (${ security.OTP_MAX_ATTEMPTS - record.attempts } attempts bache hain)`
        });
      }

      // Valid OTP! Remove OTP from store
      deleteOtpRecord(cleanPhone);
      lockout.clearFailures(db, otpLockKey);

      // Multi-Tenant Cafe Activation from Verified OTP:
      const cafeId = record.cafeId || 'townside';
      let targetCafe = null;
      try {
        targetCafe = db.prepare("SELECT * FROM cafes WHERE id = ?").get(cafeId);
      } catch (_) { }
      if (!targetCafe || targetCafe.status !== 'active') {
        return res.status(403).json({ success: false, error: 'This business account is not active.' });
      }

      const safeCafe = targetCafe;
      let user = null;

      if (record.staffId) {
        const sMember = db.prepare("SELECT * FROM staff WHERE id = ?").get(record.staffId);
        user = {
          id: sMember ? sMember.id + 1000 : 2,
          name: sMember ? sMember.name : 'Staff Member',
          email: sMember?.email || 'staff@cafe.in',
          role: record.role || 'staff',
          is_super_admin: false,
          phone: cleanPhone,
          cafe_id: safeCafe.id,
          cafe_name: safeCafe.name,
          food_type: safeCafe.food_type
        };
      } else {
        // Individual Cafe Owner
        user = {
          id: safeCafe.id,
          name: `${ safeCafe.name } Owner`,
          email: safeCafe.email || 'owner@cafe.in',
          role: 'owner',
          is_super_admin: false,
          phone: cleanPhone,
          cafe_id: safeCafe.id,
          cafe_name: safeCafe.name,
          food_type: safeCafe.food_type
        };
      }

      // Generate Cryptographically Random Opaque Session Token (hashed at rest)
      const createdSess = saveAuthSession(user, safeCafe, req);
      const safePublicCafe = security.sanitizeCafePublic(safeCafe);

      if (typeof auditLog === 'function') {
        auditLog(user.id, user.name, 'AUTH_LOGIN_SUCCESS', 'security', user.id, null, null, `${ user.name } logged into ${ safeCafe.name } via WhatsApp OTP(+91 ${ cleanPhone })`, 'WhatsApp Auth');
      }

      res.json({
        success: true,
        token: createdSess.token,
        session_id: createdSess.sessionId,
        user: createdSess.user,
        cafe: safePublicCafe,
        message: `Identity verified! Welcome to ${ safeCafe.name }.`
      });
    } catch (err) {
      console.error('[Auth] Verify OTP error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 5. Verify Owner Master Passcode / PIN Backup (Phone + Secret PIN Strictly Enforced)
  app.post('/api/auth/verify-master-passcode', (req, res) => {
    try {
      const rawPhone = (req.body.phone || '').toString();
      const cleanPhone = rawPhone.replace(/\D/g, '').slice(-10);
      const inputPasscode = (req.body.passcode || '').toString().trim();

      if (!cleanPhone || cleanPhone.length !== 10) {
        return res.status(400).json({
          success: false,
          error: 'Kripya registered 10-digit owner WhatsApp mobile number enter karein.'
        });
      }
      if (!inputPasscode) {
        return res.status(400).json({
          success: false,
          error: 'Kripya secret Master Passcode enter karein.'
        });
      }

      const pinRl = security.consumeRateLimit(`master_pin_ip:${security.getClientIp(req)}`, 30, 10 * 60 * 1000);
      if (!pinRl.allowed) {
        return res.status(429).json({
          success: false,
          error: `Bahut zyada passcode attempts! ${pinRl.retryAfterSec} seconds baad try karein.`
        });
      }

      // Account-level lockout (persists across restarts and IPs)
      const pinLockKey = `pin:${cleanPhone}`;
      const pinLock = lockout.getLockStatus(db, pinLockKey);
      if (pinLock.locked) {
        return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked after repeated wrong passcodes. Retry in ${pinLock.retryAfterSec}s or sign in with WhatsApp OTP.` });
      }

      // Check if phone belongs to a registered cafe or staff (never Super Admin)
      let matchedCafe = null;
      let staffMember = null;

      try {
        matchedCafe = db.prepare("SELECT * FROM cafes WHERE phone LIKE ? AND status = 'active'").get('%' + cleanPhone);
      } catch (_) { }

      if (!matchedCafe) {
        try {
          staffMember = db.prepare("SELECT * FROM staff WHERE phone LIKE ? AND status = 'active'").get('%' + cleanPhone);
          if (staffMember && staffMember.cafe_id) {
            matchedCafe = db.prepare("SELECT * FROM cafes WHERE id = ?").get(staffMember.cafe_id);
          }
        } catch (_) { }
      }

      // UNREGISTERED NUMBER: If number does NOT belong to any registered cafe
      if (!matchedCafe || matchedCafe.status !== 'active') {
        let pendingCafe = null;
        try {
          pendingCafe = db.prepare("SELECT * FROM cafes WHERE phone LIKE ? AND (status = 'pending' OR status = 'pending_approval')").get('%' + cleanPhone);
        } catch (_) { }

        if (pendingCafe) {
          return res.status(403).json({
            success: false,
            not_registered: true,
            is_pending: true,
            phone: cleanPhone,
            error: `⏳ Portal Permission Pending: Aapka cafe(${ pendingCafe.name }) register ho chuka hai lekin Portal Owner(Amit Kumar) ke approval ke liye pending hai.Approval milte hi aap passcode se login kar sakenge.`
          });
        }

        return res.status(403).json({
          success: false,
          not_registered: true,
          phone: cleanPhone,
          error: `🔒 Access Restricted: Mobile number +91 ${cleanPhone} hamare portal par registered nahi hai. Kripya apne business owner ya FoodFlow support se sampark karein.`
        });
      }

      const targetCafe = matchedCafe;
      const cafePassRef = targetCafe.manager_passcode_hash || (targetCafe.manager_passcode && targetCafe.manager_passcode !== '[HASHED]' ? targetCafe.manager_passcode : null);
      const staffPassRef = staffMember ? (staffMember.passcode_hash || (staffMember.passcode && staffMember.passcode !== '[HASHED]' ? staffMember.passcode : null)) : null;

      let isPasscodeValid = false;
      if (staffPassRef) {
        isPasscodeValid = security.verifySecret(inputPasscode, staffPassRef).valid || (cafePassRef ? security.verifySecret(inputPasscode, cafePassRef).valid : false);
      } else if (cafePassRef) {
        isPasscodeValid = security.verifySecret(inputPasscode, cafePassRef).valid;
      }

      if (!isPasscodeValid) {
        const f = lockout.recordFailure(db, pinLockKey);
        if (typeof auditLog === 'function') {
          auditLog(null, 'Unknown', 'AUTH_PASSCODE_FAILED', 'security', null, null, null, `Wrong passcode for +91 ${cleanPhone.slice(0, 2)}******${cleanPhone.slice(-2)}`, 'Master Passcode');
        }
        if (f.locked) {
          return res.status(423).json({ success: false, locked: true, error: `Account temporarily locked after repeated wrong passcodes. Retry in ${f.retryAfterSec}s.` });
        }
        return res.status(401).json({
          success: false,
          error: `Galat Master Passcode! Cafe "${targetCafe.name}" ke liye sahi passcode enter karein.`
        });
      }

      lockout.clearFailures(db, pinLockKey);
      // Phase 1 (1.4): a staff member's role comes from their membership ("Branch Manager" -> branch_manager)
      let staffMembership = null;
      if (staffMember) {
        const mems = require('./memberships').forDb(db);
        staffMembership = mems.forStaff(staffMember.cafe_id, staffMember.id) || mems.syncStaff(staffMember.id);
        if (staffMembership && staffMembership.status !== 'active') {
          return res.status(403).json({ success: false, error: 'Aapka access is business ne rok diya hai. Owner se sampark karein.' });
        }
      }
      const userRole = staffMember
        ? (staffMembership ? String(staffMembership.role_key) : (String(staffMember.role || 'staff').trim().toLowerCase().replace(/\s+/g, '_') || 'staff'))
        : 'owner';
      const userName = staffMember ? staffMember.name : `${ targetCafe.name } (Owner)`;

      const user = {
        id: staffMember ? staffMember.id : 2,
        name: userName,
        phone: cleanPhone,
        role: userRole,
        kind: staffMember ? 'staff' : 'owner_pin',
        ...(staffMember ? { staff_id: staffMember.id } : {}),
        ...(staffMembership ? { membership_id: staffMembership.id } : {}),
        is_super_admin: false,
        cafe_id: targetCafe.id,
        cafe_name: targetCafe.name,
        food_type: targetCafe.food_type
      };

      const createdSess = saveAuthSession(user, targetCafe, req);
      const safePublicCafe = security.sanitizeCafePublic(targetCafe);

      if (typeof auditLog === 'function') {
        auditLog(user.id, userName, 'AUTH_MASTER_PASSCODE_LOGIN', 'security', user.id, null, null, `Owner logged in to ${ targetCafe.name } via Master Passcode`, 'Master Passcode');
      }

      // Dispatch real-time WhatsApp security login alert to registered owner
      sendLoginSecurityAlert(cleanPhone, targetCafe.name, user.name, 'Secret Master Passcode');

      return res.json({
        success: true,
        token: createdSess.token,
        session_id: createdSess.sessionId,
        user: createdSess.user,
        cafe: safePublicCafe,
        message: `Passcode verified! Welcome to ${ targetCafe.name }.`
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // 6. Public SaaS lead capture / self-registration is disabled
  app.post('/api/auth/submit-lead', async (req, res) => {
    return res.status(403).json({
      success: false,
      error: 'Public demo registration is disabled. Please use the business registration page.'
    });
  });

  // ==========================================
  // 🔐 OWNER SECRET PASSCODE RESET ENGINE VIA REGISTERED WHATSAPP
  // ==========================================

  // 1. Request Passcode Reset OTP
  app.post('/api/auth/request-passcode-reset', async (req, res) => {
    try {
      const rawPhone = (req.body.phone || '').toString();
      const cleanPhone = rawPhone.replace(/\D/g, '').slice(-10);

      if (!cleanPhone || cleanPhone.length !== 10) {
        return res.status(400).json({ success: false, error: 'Kripya registered 10-digit WhatsApp number enter karein.' });
      }

      // Check WhatsApp Gateway status
      const gw = waGateway.getWhatsAppStatus();
      if (!gw.connected) {
        return res.status(503).json({ success: false, error: 'WhatsApp Gateway offline hai. Kripya pehle gateway link karein.' });
      }

      // Find registered cafe by phone
      let matchedCafe = null;
      try {
        matchedCafe = db.prepare("SELECT * FROM cafes WHERE phone LIKE ? AND status = 'active'").get('%' + cleanPhone);
      } catch (_) { }

      if (!matchedCafe) {
        return res.status(403).json({
          success: false,
          not_registered: true,
          phone: cleanPhone,
          error: `Mobile number + 91 ${ cleanPhone } kisi bhi registered cafe ke sath linked nahi hai!`
        });
      }

      const targetCafe = matchedCafe;
      const resetRl = security.consumeRateLimit(`reset_send:${security.getClientIp(req)}:${cleanPhone}`, 5, 15 * 60 * 1000);
      if (!resetRl.allowed) {
        return res.status(429).json({ success: false, error: `Bahut zyada reset requests. ${resetRl.retryAfterSec}s baad try karein.` });
      }
      const otp = String(crypto.randomInt(100000, 1000000));
      const { hash: otpHash } = security.hashOtp(otp);
      const now = Date.now();

      db.prepare(`
        INSERT OR REPLACE INTO passcode_reset_codes (phone, otp_hash, cafe_id, cafe_name, sent_at, expires_at, attempts)
        VALUES (?, ?, ?, ?, ?, ?, 0)
      `).run(cleanPhone, otpHash, targetCafe.id, targetCafe.name, now, now + security.OTP_TTL_MS);

      // Dispatch WhatsApp Reset OTP
  const msg =
    `🔐 *Antigravity SaaS — Secret Passcode Reset Code* ☕

Namaste! Cafe *"${targetCafe.name}"* ka Secret Master Passcode reset karne ka verification code hai:

👉 *${otp}*

⏱️ *Valid for 5 minutes only.*
🛡️ Suraksha ke liye yeh OTP kisi ke sath share na karein.
Agar yeh request aapne nahi ki, toh is message ko turant ignore karein.`;

  await waGateway.sendTextMessage(cleanPhone, msg);
  console.log(`[Passcode Reset] Reset OTP dispatched to +91 ${cleanPhone}`);

  res.json({
    success: true,
    phone: cleanPhone,
    cafe_name: targetCafe.name,
    message: `Reset verification code aapke registered WhatsApp (+91 ${cleanPhone}) par bhej diya gaya hai!`
  });
} catch (err) {
  console.error('Request passcode reset error:', err);
  res.status(500).json({ success: false, error: err.message });
}
  });

// 2. Confirm Passcode Reset & Update in Database
app.post('/api/auth/confirm-passcode-reset', async (req, res) => {
  try {
    const rawPhone = (req.body.phone || '').toString();
    const cleanPhone = rawPhone.replace(/\D/g, '').slice(-10);
    const userOtp = (req.body.otp || '').toString().trim();
    const newPasscode = (req.body.new_passcode || '').toString().trim();

    if (!cleanPhone || !userOtp || !newPasscode) {
      return res.status(400).json({ success: false, error: 'Mobile number, OTP, aur Naya Passcode teeno anivarya hain.' });
    }

    const pinProblem = security.validatePasscode(newPasscode);
    if (pinProblem) {
      return res.status(400).json({ success: false, error: pinProblem });
    }

    const verifyResetRl = security.consumeRateLimit(`reset_confirm:${security.getClientIp(req)}:${cleanPhone}`, 8, 15 * 60 * 1000);
    if (!verifyResetRl.allowed) {
      return res.status(429).json({ success: false, error: `Too many reset attempts. Retry in ${verifyResetRl.retryAfterSec}s.` });
    }

    const record = db.prepare('SELECT * FROM passcode_reset_codes WHERE phone = ?').get(cleanPhone);
    if (!record) {
      return res.status(400).json({ success: false, error: 'Reset request expire ho chuki hai ya nahi mili. Kripya naya reset code mangwayein.' });
    }

    if (Date.now() > record.expires_at) {
      db.prepare('DELETE FROM passcode_reset_codes WHERE phone = ?').run(cleanPhone);
      return res.status(400).json({ success: false, error: 'Reset code expire ho chuka hai (5 minutes samapt). Kripya dobara code mangwayein.' });
    }

    if (!security.verifyOtpHash(userOtp, record.otp_hash)) {
      const nextAttempts = (record.attempts || 0) + 1;
      if (nextAttempts >= security.OTP_MAX_ATTEMPTS) {
        db.prepare('DELETE FROM passcode_reset_codes WHERE phone = ?').run(cleanPhone);
        return res.status(403).json({ success: false, error: 'Zyada galat attempts! Naya reset code mangwayein.' });
      }
      db.prepare('UPDATE passcode_reset_codes SET attempts = ? WHERE phone = ?').run(nextAttempts, cleanPhone);
      return res.status(400).json({ success: false, error: 'Galat verification code enter kiya hai! WhatsApp par aaya 6-digit code check karein.' });
    }

    // Valid OTP! Hash new passcode & scrub plaintext from DB
    const cafeId = record.cafe_id;
    const cafeName = record.cafe_name || cafeId;
    const hashedPin = security.hashSecret(newPasscode);
    db.prepare("UPDATE cafes SET manager_passcode_hash = ?, manager_passcode = '[HASHED]', passcode_reset_required = 0 WHERE id = ?").run(hashedPin, cafeId);
    // Passcode changed: sign out every existing owner/staff session of this cafe
    try { security.revokeCafeSessions(db, cafeId); } catch (_) { }
    if (typeof dbModuleHelpers.updateCafeSettings === 'function') {
      dbModuleHelpers.updateCafeSettings(cafeId, { manager_passcode_hash: hashedPin, manager_passcode: '[HASHED]' });
    } else if (cafeId === 'townside') {
      db.prepare("UPDATE settings SET manager_passcode_hash = ?, manager_passcode = '[HASHED]' WHERE id = 1").run(hashedPin);
    }

    // Clear reset code
    db.prepare('DELETE FROM passcode_reset_codes WHERE phone = ?').run(cleanPhone);

    // Dispatch WhatsApp Confirmation Alert to Owner
    const timeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      const confirmMsg =
        `🛡️ * SECURITY ALERT — Passcode Successfully Updated * ☕
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🏢 * Cafe:* ${ cafeName }
🔑 * Status:* Secret Master Passcode has been changed.
⏰ * Time:* ${ timeStr }
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Aapka naya secret passcode successfully set ho gaya hai.Ab aap naye passcode se turant login kar sakte hain.
_Antigravity Multi - Cafe SaaS Platform_`;

      if (typeof waGateway.sendTextMessage === 'function') {
        try {
          await waGateway.sendTextMessage(cleanPhone, confirmMsg);
        } catch (_) { }
      }

      if (typeof auditLog === 'function') {
        auditLog(1, 'Owner', 'AUTH_PASSCODE_RESET', 'security', 1, null, null, `Passcode reset for cafe ${ cafeName }`, 'WhatsApp Reset');
      }

      res.json({
        success: true,
        cafe_name: cafeName,
        message: `🎉 Cafe "${cafeName}" ka naya Secret Passcode successfully update ho gaya hai!`
      });
    } catch (err) {
      console.error('Confirm passcode reset error:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ==========================================
  // MASTER SUPER ADMIN SAAS PLATFORM ENDPOINTS
  // (Exclusively for Platform Creator Amit Kumar)
  // ==========================================

  app.get('/api/master/overview', security.requireSuperAdmin, (req, res) => {
    try {
      const allCafes = db.prepare("SELECT * FROM cafes ORDER BY created_at DESC").all();
      const todayStr = new Date().toISOString().slice(0, 10);

      const orders = db.prepare("SELECT id, total, status, payment_status, created_at FROM orders").all();
      const totalVolume = orders.filter(o => o.payment_status === 'paid').reduce((s, o) => s + (Number(o.total) || 0), 0);
      const todayOrders = orders.filter(o => (o.created_at || '').startsWith(todayStr));
      const todayVolume = todayOrders.filter(o => o.payment_status === 'paid').reduce((s, o) => s + (Number(o.total) || 0), 0);

      const gw = waGateway.getWhatsAppStatus();
      const enrichedCafes = allCafes.map(c => {
        const ops = typeof waGateway.getCafeOpsStatus === 'function' ? waGateway.getCafeOpsStatus(c.id) : { connected: false };
        return Object.assign({}, security.sanitizeCafeAdmin(c), {
          cafe_whatsapp_connected: !!ops.connected,
          cafe_whatsapp_phone: ops.phone || null,
          cafe_whatsapp_fallback: !!ops.usingFallback,
          public_menu_url: c.id === 'townside'
            ? 'https://townsidecafe.in/Menu/'
            : `https://townsidecafe.in/Menu/?cafe=${encodeURIComponent(c.slug || c.id)}`
        });
      });

      res.json({
        success: true,
        platform_name: 'FoodFlow',
        stats: {
          total_cafes: allCafes.length,
          active_cafes: allCafes.filter(c => c.status === 'active').length,
          total_platform_volume: totalVolume,
          today_platform_volume: todayVolume,
          today_orders_count: todayOrders.length,
          gateway_connected: !!gw.connected
        },
        cafes: enrichedCafes
      });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/master/cafes', security.requireSuperAdmin, (req, res) => {
    try {
      const { name, tagline, food_type, phone, email, address, city, manager_passcode, theme_color, logo } = req.body;
      if (!name || !name.trim()) return res.status(400).json({ error: 'Cafe name is required' });
      if (!phone || !phone.trim()) return res.status(400).json({ error: 'Owner registered phone number is required (Unique Identity)' });

      const cleanPhone = phone.replace(/\D/g, '').slice(-10);
      if (cleanPhone.length !== 10) {
        return res.status(400).json({ error: 'Valid 10-digit owner phone number required' });
      }

      // Check if phone already registered with another cafe
      const existing = db.prepare("SELECT * FROM cafes WHERE phone LIKE ?").get('%' + cleanPhone);
      if (existing) {
        return res.status(400).json({ error: `Mobile number + 91 ${ cleanPhone } pehle se cafe "${existing.name}" ke sath registered hai!` });
      }

      const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'cafe';
      const id = baseSlug + '-' + Math.floor(1000 + Math.random() * 9000);
      const rawPin = manager_passcode && manager_passcode.trim() ? manager_passcode.trim() : String(crypto.randomInt(100000, 1000000));
      const pinProblem = manager_passcode && manager_passcode.trim() ? security.validatePasscode(rawPin) : null;
      if (pinProblem) return res.status(400).json({ error: pinProblem });
      const hashedPin = security.hashSecret(rawPin);

      db.prepare(`
        INSERT INTO cafes(id, slug, name, tagline, food_type, logo, currency, phone, email, address, city, manager_passcode, manager_passcode_hash, theme_color, status)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[HASHED]', ?, ?, 'active')
      `).run(
        id,
        id,
        name.trim(),
        tagline ? tagline.trim() : '',
        food_type ? food_type.trim() : '',
        tenantDefaults.resolveLogo(id, logo),
        '₹',
        cleanPhone,
        email ? email.trim() : '',
        address ? address.trim() : '',
        city ? city.trim() : '',
        hashedPin,
        theme_color || '#10b981'
      );

      const created = db.prepare('SELECT * FROM cafes WHERE id = ?').get(id);
      if (typeof dbModuleHelpers.provisionNewCafeData === 'function') {
        dbModuleHelpers.provisionNewCafeData(created);
      }
      res.json({ success: true, cafe: security.sanitizeCafeAdmin(created), message: `Cafe "${created.name}" successfully registered with Owner Mobile +91 ${ cleanPhone }!` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/master/cafes/:id', security.requireSuperAdmin, (req, res) => {
    try {
      const { name, tagline, food_type, phone, email, address, city, manager_passcode, theme_color, status, logo } = req.body;
      const cafeId = req.params.id;
      if (manager_passcode && String(manager_passcode).trim()) {
        const pinProblem = security.validatePasscode(String(manager_passcode).trim());
        if (pinProblem) return res.status(400).json({ error: pinProblem });
      }
      const hashedPin = manager_passcode && String(manager_passcode).trim() ? security.hashSecret(String(manager_passcode).trim()) : null;

      db.prepare(`
        UPDATE cafes SET
      name = COALESCE(?, name),
      tagline = COALESCE(?, tagline),
      food_type = COALESCE(?, food_type),
      phone = COALESCE(?, phone),
      email = COALESCE(?, email),
      address = COALESCE(?, address),
      city = COALESCE(?, city),
      manager_passcode = CASE WHEN ? IS NOT NULL THEN '[HASHED]' ELSE manager_passcode END,
      manager_passcode_hash = COALESCE(?, manager_passcode_hash),
      theme_color = COALESCE(?, theme_color),
      logo = COALESCE(?, logo),
      status = COALESCE(?, status)
        WHERE id = ?
      `).run(name, tagline, food_type, phone, email, address, city, hashedPin, hashedPin, theme_color, logo, status, cafeId);

      if (hashedPin) {
        try { db.prepare('UPDATE cafes SET passcode_reset_required = 0 WHERE id = ?').run(cafeId); } catch (_) { }
        if (typeof dbModuleHelpers.updateCafeSettings === 'function') {
          try { dbModuleHelpers.updateCafeSettings(cafeId, { manager_passcode_hash: hashedPin, manager_passcode: '[HASHED]' }); } catch (_) { }
        }
        security.revokeCafeSessions(db, cafeId);
      }
      if (status && status !== 'active') security.revokeCafeSessions(db, cafeId);
      const updated = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
      res.json({ success: true, cafe: security.sanitizeCafeAdmin(updated) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/master/switch-cafe/:id', security.requireSuperAdmin, (req, res) => {
    try {
      const cafe = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(req.params.id, req.params.id);
      if (!cafe) return res.status(404).json({ error: 'Cafe not found' });

      res.json({ success: true, cafe: security.sanitizeCafeAdmin(cafe), message: `Switched active cafe to ${ cafe.name } !` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/master/cafes/:id', security.requireSuperAdmin, (req, res) => {
    try {
      const cafeId = req.params.id;
      if (cafeId === 'townside') {
        return res.status(400).json({ error: 'Primary Townside Cafe cannot be deleted!' });
      }
      const targetCafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
      if (!targetCafe) return res.status(404).json({ error: 'Cafe not found' });

      // Never hard-delete a business: its orders, customers and accounts stay intact and can be restored.
      db.prepare("UPDATE cafes SET status = 'archived' WHERE id = ?").run(cafeId);
      security.revokeCafeSessions(db, cafeId);
      require('./platform_console').platformAudit(db, req, 'BUSINESS_ARCHIVED', cafeId, { via: 'DELETE /api/master/cafes', name: targetCafe.name });
      res.json({ success: true, archived: true, message: `Business "${targetCafe.name}" archived. Its data is kept and it can be reactivated.` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/master/broadcast', security.requireSuperAdmin, async (req, res) => {
    try {
      const { message } = req.body;
      if (!message || !message.trim()) return res.status(400).json({ error: 'Broadcast message text is required' });

      const allCafes = db.prepare("SELECT * FROM cafes WHERE status = 'active'").all();
      let sentCount = 0;
      for (const cafe of allCafes) {
        if (cafe.phone && typeof waGateway.sendTextMessage === 'function') {
          try {
            await waGateway.sendTextMessage(cafe.phone, `*FoodFlow update*

Dear owner of *${cafe.name}*,

${message.trim()}

— FoodFlow team`);
            sentCount++;
          } catch (e) {
            console.warn(`Broadcast failed for ${ cafe.name }: `, e.message);
          }
        }
      }

      res.json({ success: true, count: sentCount, message: `Broadcast successfully delivered to ${ sentCount } cafe owners via WhatsApp!` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

}

module.exports = { setupAuthRoutes };
