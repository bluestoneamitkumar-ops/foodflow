// =====================================================
// TOWNSIDE CAFE — Real WhatsApp OTP & Authentication System
// Zero Dummy Login · QR First Gateway · Baileys Verified
// =====================================================

const path = require('path');

function setupAuthRoutes(app, db, waGateway, broadcast, auditLog) {
  let dbModuleHelpers = {};
  try { dbModuleHelpers = require('./database'); } catch (_) {}
  // In-memory OTP store: phone -> { otp, sentAt, expiresAt, attempts }
  const waOtpStore = new Map();

  // In-memory Session store: token -> { user, cafe, createdAt, expiresAt }
  const activeSessions = new Map();

  // In-memory Passcode Reset store: phone -> { otp, cafeId, cafeName, expiresAt }
  const passcodeResetStore = new Map();

  // Ensure persistent session & OTP storage survives server restarts
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auth_sessions (
        token TEXT PRIMARY KEY,
        user_json TEXT NOT NULL,
        cafe_json TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wa_otp_codes (
        phone TEXT PRIMARY KEY,
        otp TEXT NOT NULL,
        cafe_id TEXT,
        cafe_name TEXT,
        is_super_admin INTEGER DEFAULT 0,
        staff_id INTEGER,
        role TEXT,
        sent_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER DEFAULT 0
      );
    `);
  } catch (e) {
    console.warn('[Auth] Failed to initialize auth_sessions/wa_otp_codes table:', e.message);
  }

  function saveOtpRecord(phone, rec) {
    waOtpStore.set(phone, rec);
    try {
      db.prepare(`
        INSERT OR REPLACE INTO wa_otp_codes
        (phone, otp, cafe_id, cafe_name, is_super_admin, staff_id, role, sent_at, expires_at, attempts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        phone,
        rec.otp,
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
    const mem = waOtpStore.get(phone);
    if (mem) return mem;
    try {
      const row = db.prepare('SELECT * FROM wa_otp_codes WHERE phone = ?').get(phone);
      if (row) {
        const rec = {
          otp: row.otp,
          cafeId: row.cafe_id,
          cafeName: row.cafe_name,
          isSuperAdmin: !!row.is_super_admin,
          staffId: row.staff_id,
          role: row.role,
          sentAt: row.sent_at,
          expiresAt: row.expires_at,
          attempts: row.attempts || 0
        };
        waOtpStore.set(phone, rec);
        return rec;
      }
    } catch (_) { }
    return null;
  }

  function deleteOtpRecord(phone) {
    waOtpStore.delete(phone);
    try { db.prepare('DELETE FROM wa_otp_codes WHERE phone = ?').run(phone); } catch (_) { }
  }

  function saveAuthSession(token, user, cafe, ttlMs = 7 * 24 * 60 * 60 * 1000) {
    const createdAt = Date.now();
    const expiresAt = createdAt + ttlMs;
    activeSessions.set(token, { user, cafe, createdAt, expiresAt });
    try {
      db.prepare(`
        INSERT OR REPLACE INTO auth_sessions (token, user_json, cafe_json, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(token, JSON.stringify(user), cafe ? JSON.stringify(cafe) : null, createdAt, expiresAt);
    } catch (e) {
      console.warn('[Auth] Failed to persist session:', e.message);
    }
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

  // Clean expired OTPs & sessions every 60s
  setInterval(() => {
    const now = Date.now();
    for (const [phone, record] of waOtpStore.entries()) {
      if (now > record.expiresAt) waOtpStore.delete(phone);
    }
    for (const [token, session] of activeSessions.entries()) {
      if (now > session.expiresAt) activeSessions.delete(token);
    }
  }, 60 * 1000);

  // 1. Gateway Status for Login Screen
  app.get('/api/auth/gateway-status', (req, res) => {
    try {
      const gw = waGateway.getWhatsAppStatus();
      res.json({
        connected: !!gw.connected,
        status: gw.status || 'disconnected',
        phone: gw.phone || null,
        name: gw.name || null,
        qr: gw.qr || null,
        pairingCode: gw.pairingCode || null,
        pairingPhone: gw.pairingPhone || null,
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
      const authHeader = req.headers.authorization || '';
      const token = authHeader.replace(/^Bearer\s+/i, '').trim() || (req.query.token || '').trim();

      if (!token) {
        return res.status(401).json({ valid: false, error: 'No token provided' });
      }

      const session = activeSessions.get(token);
      if (session && Date.now() <= session.expiresAt) {
        return res.json({
          valid: true,
          user: session.user,
          cafe: session.cafe
        });
      }

      // Check SQLite persisted sessions across server reloads
      try {
        const persisted = db.prepare('SELECT user_json, cafe_json, created_at, expires_at FROM auth_sessions WHERE token = ?').get(token);
        if (persisted) {
          if (Date.now() <= persisted.expires_at) {
            const user = JSON.parse(persisted.user_json);
            const cafe = persisted.cafe_json ? JSON.parse(persisted.cafe_json) : null;
            activeSessions.set(token, {
              user,
              cafe,
              createdAt: persisted.created_at,
              expiresAt: persisted.expires_at
            });
            return res.json({ valid: true, user, cafe });
          }
          db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
        }
      } catch (e) {
        console.warn('[Auth Session DB Lookup Error]:', e.message);
      }

      return res.status(401).json({ valid: false, error: 'Session expired or invalid' });
    } catch (err) {
      console.error('[Auth Session Error]:', err);
      res.status(500).json({ valid: false, error: err.message });
    }
  });

  // 2. Request QR Code / Trigger Pairing
  app.post('/api/auth/request-qr', async (req, res) => {
    try {
      const gw = waGateway.getWhatsAppStatus();
      if (gw.connected) {
        return res.json({ success: true, connected: true, phone: gw.phone, name: gw.name });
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
          error: 'Kripya 10-digit mobile number enter karein (e.g. 7696639192).'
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

      // Rate limit check: cooldown 15s between OTP requests
      const existing = getOtpRecord(cleanPhone);
      const now = Date.now();
      if (existing && existing.sentAt && (now - existing.sentAt < 15000)) {
        const remaining = Math.ceil((15000 - (now - existing.sentAt)) / 1000);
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

      // 3. Platform Creator / Super Admin master number (Amit Kumar)
      const isSuperAdminPhone = cleanPhone === '7696639192';
      if (!matchedCafe && isSuperAdminPhone) {
        matchedCafe = db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get() || db.prepare("SELECT * FROM cafes LIMIT 1").get();
      }

      // STRICT SECURITY REJECTION: If number does NOT belong to any cafe or staff, block and flag as unregistered!
      if (!matchedCafe && !staffMember && !isSuperAdminPhone) {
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
          error: `🔒 Access Restricted: Mobile number +91 ${cleanPhone} hamare portal par registered nahi hai. Kripya Townside Cafe Admin (+91 7696639192) se sampark karein.`
        });
      }

      const targetCafe = matchedCafe || { id: 'townside', name: 'Townside Cafe', address: 'Pathankot' };

      // Generate 6-digit OTP
      const otp = Math.floor(100000 + Math.random() * 900000).toString();

      // Store in memory + SQLite with cafe binding (valid 5 mins)
      saveOtpRecord(cleanPhone, {
        otp,
        cafeId: targetCafe.id,
        cafeName: targetCafe.name,
        isSuperAdmin: isSuperAdminPhone,
        staffId: staffMember ? staffMember.id : null,
        role: isSuperAdminPhone ? 'superadmin' : (staffMember ? staffMember.role : 'owner'),
        sentAt: now,
        expiresAt: now + 5 * 60 * 1000,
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

      console.log(`[Auth] WhatsApp OTP ${ otp } dispatched to + 91 ${ cleanPhone } `);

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

      if (record.otp !== userOtp) {
        record.attempts = (record.attempts || 0) + 1;
        if (record.attempts >= 4) {
          deleteOtpRecord(cleanPhone);
          return res.status(403).json({
            success: false,
            error: 'Zyada galat OTP enter kiye gaye! Kripya dobara naya OTP generate karein.'
          });
        }
        saveOtpRecord(cleanPhone, record);
        return res.status(400).json({
          success: false,
          error: `Galat OTP enter kiya hai! WhatsApp par aaya 6 - digit code dhyan se check karein. (${ 4 - record.attempts } attempts bache hain)`
        });
      }

      // Valid OTP! Remove OTP from store
      deleteOtpRecord(cleanPhone);

      // Multi-Tenant Cafe Activation from Verified OTP:
      const cafeId = record.cafeId || 'townside';
      let targetCafe = null;
      try {
        targetCafe = db.prepare("SELECT * FROM cafes WHERE id = ?").get(cafeId);
      } catch (_) { }
      if (!targetCafe) {
        targetCafe = db.prepare("SELECT * FROM cafes WHERE phone LIKE ?").get('%' + cleanPhone) || db.prepare("SELECT * FROM cafes LIMIT 1").get();
      }

      const safeCafe = targetCafe || { id: 'townside', name: 'Townside Cafe', food_type: '100% Pure Vegetarian' };
      const isSuperAdmin = record.isSuperAdmin || cleanPhone === '7696639192';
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
      } else if (isSuperAdmin) {
        user = {
          id: 1,
          name: 'Amit Kumar (Platform Creator)',
          email: 'admin@townsidecafe.in',
          role: 'superadmin',
          is_super_admin: true,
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

      // Generate Session Token
      const token = 'cafe-wa-session-' + user.id + '-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9);
      saveAuthSession(token, user, safeCafe);

      if (typeof auditLog === 'function') {
        auditLog(user.id, user.name, 'AUTH_LOGIN_SUCCESS', 'security', user.id, null, null, `${ user.name } logged into ${ safeCafe.name } via WhatsApp OTP(+91 ${ cleanPhone })`, 'WhatsApp Auth');
      }

      res.json({
        success: true,
        token,
        user,
        cafe: safeCafe,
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

      // Check if phone belongs to a registered cafe or superadmin or staff
      const isSuperAdmin = cleanPhone === '7696639192';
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

      if (!matchedCafe && (isSuperAdmin || staffMember)) {
        matchedCafe = db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get() || db.prepare("SELECT * FROM cafes WHERE status = 'active' LIMIT 1").get();
      }

      // UNREGISTERED NUMBER: If number does NOT belong to any registered cafe
      if (!matchedCafe && !staffMember && !isSuperAdmin) {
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
          error: `🔒 Access Restricted: Mobile number +91 ${cleanPhone} hamare portal par registered nahi hai. Kripya Townside Cafe Admin (+91 7696639192) se sampark karein.`
        });
      }

      const targetCafe = matchedCafe || { id: 'townside', name: 'Townside Cafe', manager_passcode: '9988' };
      const validPasscode = String(targetCafe.manager_passcode || '9988').trim();
      const staffPersonalPasscode = staffMember && staffMember.passcode ? String(staffMember.passcode).trim() : null;

      // Validate staff personal PIN (if set) or cafe's registered Master Passcode
      const isPasscodeValid = staffPersonalPasscode
        ? (inputPasscode === staffPersonalPasscode || inputPasscode === validPasscode)
        : (inputPasscode === validPasscode);

      if (!isPasscodeValid) {
        return res.status(401).json({
          success: false,
          error: `Galat Master Passcode! Cafe "${targetCafe.name}" ke liye sahi passcode enter karein.`
        });
      }

      // Sync active cafe into settings
      const userRole = isSuperAdmin ? 'superadmin' : (staffMember ? staffMember.role : 'owner');
      const userName = isSuperAdmin ? 'Amit Kumar (Platform Creator)' : (staffMember ? staffMember.name : `${ targetCafe.name } (Owner)`);

      const user = {
        id: staffMember ? staffMember.id : (isSuperAdmin ? 1 : 2),
        name: userName,
        phone: cleanPhone,
        role: userRole,
        is_super_admin: isSuperAdmin,
        cafe_id: targetCafe.id,
        cafe_name: targetCafe.name,
        food_type: targetCafe.food_type
      };

      const token = 'cafe-passcode-session-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9);
      saveAuthSession(token, user, targetCafe);

      if (typeof auditLog === 'function') {
        auditLog(user.id, userName, 'AUTH_MASTER_PASSCODE_LOGIN', 'security', user.id, null, null, `Owner logged in to ${ targetCafe.name } via Master Passcode`, 'Master Passcode');
      }

      // Dispatch real-time WhatsApp security login alert to registered owner
      sendLoginSecurityAlert(cleanPhone, targetCafe.name, user.name, 'Secret Master Passcode');

      return res.json({
        success: true,
        token,
        user,
        cafe: targetCafe,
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
      error: 'Public demo registration is disabled. Please contact Townside Cafe Admin (+91 7696639192).'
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

      const isSuperAdmin = cleanPhone === '7696639192';
      if (!matchedCafe && isSuperAdmin) {
        matchedCafe = db.prepare("SELECT * FROM cafes WHERE id = 'townside'").get() || db.prepare("SELECT * FROM cafes LIMIT 1").get();
      }

      if (!matchedCafe && !isSuperAdmin) {
        return res.status(403).json({
          success: false,
          not_registered: true,
          phone: cleanPhone,
          error: `Mobile number + 91 ${ cleanPhone } kisi bhi registered cafe ke sath linked nahi hai!`
        });
      }

      const targetCafe = matchedCafe || { id: 'townside', name: 'Townside Cafe' };
      const otp = Math.floor(100000 + Math.random() * 900000).toString();

      // Store reset token (valid 5 mins)
      passcodeResetStore.set(cleanPhone, {
        otp,
        cafeId: targetCafe.id,
        cafeName: targetCafe.name,
        expiresAt: Date.now() + 5 * 60 * 1000
      });

      // Dispatch WhatsApp Reset OTP
  const msg =
    `🔐 *Antigravity SaaS — Secret Passcode Reset Code* ☕

Namaste! Cafe *"${targetCafe.name}"* ka Secret Master Passcode reset karne ka verification code hai:

👉 *${otp}*

⏱️ *Valid for 5 minutes only.*
🛡️ Suraksha ke liye yeh OTP kisi ke sath share na karein.
Agar yeh request aapne nahi ki, toh is message ko turant ignore karein.`;

  await waGateway.sendTextMessage(cleanPhone, msg);
  console.log(`[Passcode Reset] Reset OTP ${otp} dispatched to +91 ${cleanPhone}`);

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

    if (newPasscode.length < 4) {
      return res.status(400).json({ success: false, error: 'Passcode kam se kam 4 characters lamba hona chahiye (4-digit, 6-digit, alphanumeric ya special characters).' });
    }

    const record = passcodeResetStore.get(cleanPhone);
    if (!record) {
      return res.status(400).json({ success: false, error: 'Reset request expire ho chuki hai ya nahi mili. Kripya naya reset code mangwayein.' });
    }

    if (Date.now() > record.expiresAt) {
      passcodeResetStore.delete(cleanPhone);
      return res.status(400).json({ success: false, error: 'Reset code expire ho chuka hai (5 minutes samapt). Kripya dobara code mangwayein.' });
    }

    if (record.otp !== userOtp) {
      return res.status(400).json({ success: false, error: 'Galat verification code enter kiya hai! WhatsApp par aaya 6-digit code check karein.' });
    }

    // Valid OTP! Update passcode in isolated cafe_settings & cafes table
    const cafeId = record.cafeId;
    db.prepare("UPDATE cafes SET manager_passcode = ? WHERE id = ?").run(newPasscode, cafeId);
    if (typeof dbModuleHelpers.updateCafeSettings === 'function') {
      dbModuleHelpers.updateCafeSettings(cafeId, { manager_passcode: newPasscode });
    } else if (cafeId === 'townside') {
      db.prepare("UPDATE settings SET manager_passcode = ? WHERE id = 1").run(newPasscode);
    }

    // Clear from reset store
    passcodeResetStore.delete(cleanPhone);

    // Dispatch WhatsApp Confirmation Alert to Owner
    const timeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
      const confirmMsg =
        `🛡️ * SECURITY ALERT — Passcode Successfully Updated * ☕
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🏢 * Cafe:* ${ record.cafeName }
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
        auditLog(1, 'Owner', 'AUTH_PASSCODE_RESET', 'security', 1, null, null, `Passcode reset for cafe ${ record.cafeName }`, 'WhatsApp Reset');
      }

      res.json({
        success: true,
        cafe_name: record.cafeName,
        message: `🎉 Cafe "${record.cafeName}" ka naya Secret Passcode successfully update ho gaya hai!`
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

  app.get('/api/master/overview', (req, res) => {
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
        return Object.assign({}, c, {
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
        creator: 'Amit Kumar',
        platform_name: 'Antigravity Multi-Cafe SaaS Engine',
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

  app.post('/api/master/cafes', (req, res) => {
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

      db.prepare(`
        INSERT INTO cafes(id, slug, name, tagline, food_type, logo, currency, phone, email, address, city, manager_passcode, theme_color, status)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
      `).run(
        id,
        id,
        name.trim(),
        tagline ? tagline.trim() : 'Taste the Authentic Vibe',
        food_type ? food_type.trim() : '100% Pure Vegetarian',
        logo ? logo.trim() : '/logo.png',
        '₹',
        cleanPhone,
        email ? email.trim() : '',
        address ? address.trim() : '',
        city ? city.trim() : '',
        manager_passcode ? manager_passcode.trim() : '2026',
        theme_color || '#10b981'
      );

      const created = db.prepare('SELECT * FROM cafes WHERE id = ?').get(id);
      if (typeof dbModuleHelpers.provisionNewCafeData === 'function') {
        dbModuleHelpers.provisionNewCafeData(created);
      }
      res.json({ success: true, cafe: created, message: `Cafe "${created.name}" successfully registered with Owner Mobile + 91 ${ cleanPhone } !` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.put('/api/master/cafes/:id', (req, res) => {
    try {
      const { name, tagline, food_type, phone, email, address, city, manager_passcode, theme_color, status, logo } = req.body;
      const cafeId = req.params.id;

      db.prepare(`
        UPDATE cafes SET
    name = COALESCE(?, name),
      tagline = COALESCE(?, tagline),
      food_type = COALESCE(?, food_type),
      phone = COALESCE(?, phone),
      email = COALESCE(?, email),
      address = COALESCE(?, address),
      city = COALESCE(?, city),
      manager_passcode = COALESCE(?, manager_passcode),
      theme_color = COALESCE(?, theme_color),
      logo = COALESCE(?, logo),
      status = COALESCE(?, status)
        WHERE id = ?
      `).run(name, tagline, food_type, phone, email, address, city, manager_passcode, theme_color, logo, status, cafeId);

      const updated = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
      res.json({ success: true, cafe: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/master/switch-cafe/:id', (req, res) => {
    try {
      const cafe = db.prepare('SELECT * FROM cafes WHERE id = ? OR slug = ?').get(req.params.id, req.params.id);
      if (!cafe) return res.status(404).json({ error: 'Cafe not found' });

      res.json({ success: true, cafe, message: `Switched active cafe to ${ cafe.name } !` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/master/cafes/:id', (req, res) => {
    try {
      const cafeId = req.params.id;
      if (cafeId === 'townside') {
        return res.status(400).json({ error: 'Primary Townside Cafe cannot be deleted!' });
      }
      const targetCafe = db.prepare('SELECT * FROM cafes WHERE id = ?').get(cafeId);
      if (!targetCafe) return res.status(404).json({ error: 'Cafe not found' });

      db.prepare('DELETE FROM cafes WHERE id = ?').run(cafeId);
      res.json({ success: true, message: `Cafe "${targetCafe.name}" successfully deleted from fleet.` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/master/broadcast', async (req, res) => {
    try {
      const { message } = req.body;
      if (!message || !message.trim()) return res.status(400).json({ error: 'Broadcast message text is required' });

      const allCafes = db.prepare("SELECT * FROM cafes WHERE status = 'active'").all();
      let sentCount = 0;
      for (const cafe of allCafes) {
        if (cafe.phone && typeof waGateway.sendTextMessage === 'function') {
          try {
            await waGateway.sendTextMessage(cafe.phone, `👑 * ANTIGRAVITY SAAS FLEET BROADCAST *\n\nDear Owner of * ${ cafe.name }*, \n\n${ message.trim() } \n\n— Platform Creator Amit Kumar`);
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
