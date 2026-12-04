/* ============================================================
   TOWNSIDE CAFE — CUSTOMER ACCOUNTS (Login / Registration / Session)
   PIN-based auth so it never depends on the WhatsApp gateway.
   Mounted under /api/customer/* after resolveCafeContext.
   ============================================================ */
'use strict';

const crypto = require('crypto');
const security = require('./security');

const SESSION_DAYS = 30;
const MAX_PIN_ATTEMPTS = 5;
const PIN_WINDOW_MS = 10 * 60 * 1000;

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

function makePinHash(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${hashPin(pin, salt)}`;
}

function verifyPin(pin, stored) {
  try {
    const [salt, expected] = String(stored || '').split(':');
    if (!salt || !expected) return false;
    const actual = hashPin(pin, salt);
    const a = Buffer.from(actual, 'hex');
    const b = Buffer.from(expected, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (_) {
    return false;
  }
}

function cleanPhone(raw) {
  return String(raw || '').replace(/\D/g, '').slice(-10);
}

function validPin(pin) {
  return /^\d{4,6}$/.test(String(pin || ''));
}

function publicCustomer(c) {
  return {
    id: c.id,
    name: c.name || '',
    phone: c.phone || '',
    address: c.address || '',
    email: c.email || '',
    total_orders: c.total_orders || 0,
    total_spent: c.total_spent || 0,
    loyalty_points: c.loyalty_points || 0
  };
}

function setupCustomerAuthRoutes(app, db, auditLog) {
  // Lazy migrations (safe to run on every boot).
  try { db.exec('ALTER TABLE customers ADD COLUMN pin_hash TEXT'); } catch (_) { }
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS customer_sessions (
      token TEXT PRIMARY KEY,
      customer_id INTEGER NOT NULL,
      cafe_id TEXT,
      expires_at INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )`);
  } catch (e) { console.error('[CustomerAuth] session table:', e.message); }

  const attempts = new Map();

  function attemptKey(phone) { return `p:${phone}`; }
  function tooManyAttempts(phone) {
    const rec = attempts.get(attemptKey(phone));
    if (!rec) return false;
    if (Date.now() - rec.first > PIN_WINDOW_MS) { attempts.delete(attemptKey(phone)); return false; }
    return rec.count >= MAX_PIN_ATTEMPTS;
  }
  function noteFailedAttempt(phone) {
    const key = attemptKey(phone);
    const rec = attempts.get(key);
    if (!rec || Date.now() - rec.first > PIN_WINDOW_MS) attempts.set(key, { count: 1, first: Date.now() });
    else rec.count += 1;
  }
  function clearAttempts(phone) { attempts.delete(attemptKey(phone)); }

  function createSession(customer, cafeId) {
    const token = security.generateOpaqueToken(32);
    const tokenHash = security.hashToken(token);
    const storageKey = `h:${tokenHash.slice(0, 32)}`;
    const expiresAt = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
    db.prepare('INSERT INTO customer_sessions (token, token_hash, customer_id, cafe_id, expires_at) VALUES (?,?,?,?,?)')
      .run(storageKey, tokenHash, customer.id, cafeId || customer.cafe_id || null, expiresAt);
    try {
      db.prepare('DELETE FROM customer_sessions WHERE expires_at < ? OR token_hash IS NULL').run(Date.now());
    } catch (_) { }
    return token;
  }

  function customerFromToken(req) {
    const header = req.get('authorization') || req.get('x-customer-token') || req.get('x-auth-token') || '';
    const token = header.replace(/^Bearer\s+/i, '').trim();
    if (!token || token.length < 16) return null;
    const tokenHash = security.hashToken(token);
    const sess = db.prepare('SELECT * FROM customer_sessions WHERE token_hash = ?').get(tokenHash);
    if (!sess) return null;
    const cafeId = req.cafeId || 'townside';
    if (sess.cafe_id && String(sess.cafe_id) !== String(cafeId)) return null;
    if (Number(sess.expires_at) < Date.now()) {
      try { db.prepare('DELETE FROM customer_sessions WHERE token_hash = ?').run(tokenHash); } catch (_) { }
      return null;
    }
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(sess.customer_id);
    if (!customer) return null;
    return { customer, token, tokenHash, session: sess };
  }

  function requireCustomer(req, res, next) {
    const auth = customerFromToken(req);
    if (!auth) return res.status(401).json({ success: false, error: 'Session expire ho gaya. Kripya dobara login karein.' });
    req.customer = auth.customer;
    req.customerToken = auth.token;
    next();
  }

  function customerOrders(customer, cafeId) {
    const rows = db.prepare(`SELECT * FROM orders
      WHERE cafe_id = ? AND (customer_id = ? OR customer_phone = ?)
      ORDER BY id DESC LIMIT 60`).all(cafeId, customer.id, customer.phone || '');
    for (const o of rows) {
      try {
        o.items = db.prepare(`SELECT id, menu_item_id, name, qty, unit_price, line_total, notes, kitchen_status
          FROM order_items WHERE order_id = ? ORDER BY id`).all(o.id);
      } catch (_) { o.items = []; }
    }
    return rows;
  }

  // ── Register (create account, or claim an existing customer row that has no PIN) ──
  app.post('/api/customer/register', (req, res) => {
    try {
      const cafeId = req.cafeId || 'townside';
      const name = String(req.body.name || '').trim();
      const phone = cleanPhone(req.body.phone);
      const pin = String(req.body.pin || '').trim();
      const address = String(req.body.address || '').trim();

      if (name.length < 2) return res.status(400).json({ success: false, error: 'Kripya apna naam enter karein.' });
      if (phone.length !== 10) return res.status(400).json({ success: false, error: 'Kripya 10-digit mobile number enter karein.' });
      if (!validPin(pin)) return res.status(400).json({ success: false, error: 'PIN 4 se 6 digit ka hona chahiye.' });

      const existing = db.prepare('SELECT * FROM customers WHERE phone = ? AND cafe_id = ?').get(phone, cafeId);
      if (existing && existing.pin_hash) {
        return res.status(409).json({
          success: false,
          code: 'already_registered',
          error: 'Yeh number pehle se registered hai. Kripya Login tab se login karein.'
        });
      }

      let customerId;
      if (existing) {
        db.prepare(`UPDATE customers
          SET name = ?, pin_hash = ?, cafe_id = COALESCE(cafe_id, ?), active = 1,
              address = CASE WHEN ? <> '' THEN ? ELSE address END
          WHERE id = ?`)
          .run(name, makePinHash(pin), cafeId, address, address, existing.id);
        customerId = existing.id;
      } else {
        const info = db.prepare(`INSERT INTO customers (cafe_id, name, phone, address, pin_hash, active)
          VALUES (?,?,?,?,?,1)`)
          .run(cafeId, name, phone, address || null, makePinHash(pin));
        customerId = info.lastInsertRowid;
      }

      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
      const token = createSession(customer, cafeId);
      clearAttempts(phone);

      if (typeof auditLog === 'function') {
        auditLog(customer.id, customer.name, 'CUSTOMER_REGISTERED', 'customer', customer.id, null, null,
          `Customer ${customer.name} (${phone}) registered on ${cafeId}`, 'Customer Auth');
      }

      res.json({
        success: true,
        token,
        customer: publicCustomer(customer),
        message: `Welcome ${customer.name}! Account ban gaya.`
      });
    } catch (e) {
      if (String(e.message || '').includes('UNIQUE')) {
        return res.status(409).json({ success: false, code: 'already_registered', error: 'Yeh number pehle se registered hai. Kripya login karein.' });
      }
      console.error('[CustomerAuth] register:', e);
      res.status(500).json({ success: false, error: 'Account create nahi ho paya. Kripya dobara try karein.' });
    }
  });

  // ── Login ──
  app.post('/api/customer/login', (req, res) => {
    try {
      const cafeId = req.cafeId || 'townside';
      const phone = cleanPhone(req.body.phone);
      const pin = String(req.body.pin || '').trim();

      if (phone.length !== 10) return res.status(400).json({ success: false, error: 'Kripya 10-digit mobile number enter karein.' });
      if (!pin) return res.status(400).json({ success: false, error: 'Kripya apna PIN enter karein.' });
      if (tooManyAttempts(phone)) {
        return res.status(429).json({ success: false, error: 'Bahut zyada galat attempts. 10 minute baad try karein.' });
      }

      const customer = db.prepare('SELECT * FROM customers WHERE phone = ? AND cafe_id = ?').get(phone, cafeId);
      if (!customer) {
        return res.status(404).json({ success: false, code: 'not_registered', error: 'Yeh number registered nahi hai. Kripya Create Account karein.' });
      }
      if (!customer.pin_hash) {
        return res.status(409).json({ success: false, code: 'pin_not_set', error: 'Is number par PIN set nahi hai. Kripya Create Account se PIN set karein.' });
      }
      if (!verifyPin(pin, customer.pin_hash)) {
        noteFailedAttempt(phone);
        return res.status(401).json({ success: false, error: 'Galat PIN. Kripya dobara try karein.' });
      }
      if (customer.active != null && Number(customer.active) === 0) {
        return res.status(403).json({ success: false, error: 'Yeh account block hai. Cafe se sampark karein.' });
      }

      const token = createSession(customer, cafeId);
      clearAttempts(phone);
      res.json({
        success: true,
        token,
        customer: publicCustomer(customer),
        orders: customerOrders(customer, cafeId),
        message: `Welcome back, ${customer.name || 'Foodie'}!`
      });
    } catch (e) {
      console.error('[CustomerAuth] login:', e);
      res.status(500).json({ success: false, error: 'Login nahi ho paya. Kripya dobara try karein.' });
    }
  });

  // ── Current profile ──
  app.get('/api/customer/me', requireCustomer, (req, res) => {
    const cafeId = req.cafeId || 'townside';
    res.json({
      success: true,
      customer: publicCustomer(req.customer),
      orders: customerOrders(req.customer, cafeId)
    });
  });

  // ── Update profile ──
  app.put('/api/customer/profile', requireCustomer, (req, res) => {
    try {
      const name = req.body.name !== undefined ? String(req.body.name).trim() : null;
      const address = req.body.address !== undefined ? String(req.body.address).trim() : null;
      const email = req.body.email !== undefined ? String(req.body.email).trim() : null;
      if (name !== null && name.length < 2) return res.status(400).json({ success: false, error: 'Naam kam se kam 2 letters ka ho.' });

      db.prepare(`UPDATE customers SET
        name = COALESCE(?, name),
        address = COALESCE(?, address),
        email = COALESCE(?, email)
        WHERE id = ?`).run(name, address, email, req.customer.id);

      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.customer.id);
      res.json({ success: true, customer: publicCustomer(customer) });
    } catch (e) {
      console.error('[CustomerAuth] profile:', e);
      res.status(500).json({ success: false, error: 'Profile update nahi ho paya.' });
    }
  });

  // ── Orders linked to this account / phone ──
  app.get('/api/customer/orders', requireCustomer, (req, res) => {
    const cafeId = req.cafeId || 'townside';
    res.json({ success: true, orders: customerOrders(req.customer, cafeId) });
  });

  // ── Logout ──
  app.post('/api/customer/logout', requireCustomer, (req, res) => {
    try {
      const th = security.hashToken(req.customerToken);
      db.prepare('DELETE FROM customer_sessions WHERE token_hash = ?').run(th);
    } catch (_) { }
    res.json({ success: true });
  });

  console.log('[CustomerAuth] /api/customer routes ready');
  return { customerFromToken, requireCustomer };
}

module.exports = { setupCustomerAuthRoutes, cleanPhone, validPin };
