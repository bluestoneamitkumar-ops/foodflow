/**
 * Townside Viral Rewards — Versioned API Router (/api/v1/viral)
 * Production-grade Referral Attribution, Anti-Fraud Engine, Private Proof Storage,
 * Append-Only Integer Wallet Ledger, POS Redemption & OpenAPI 3.0 Spec.
 */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function genUuid() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function genRefCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) out += chars[bytes[i] % chars.length];
  return out;
}

function computeTier(earnedPoints) {
  if (earnedPoints >= 2000) return 'Platinum';
  if (earnedPoints >= 800) return 'Gold';
  if (earnedPoints >= 250) return 'Silver';
  return 'Bronze';
}

function setupViralRoutes(app, deps) {
  const { db, getActiveCafeId, broadcast, getPublicBaseUrl } = deps;
  const router = express.Router();
  const PRIVATE_PROOFS_DIR = path.join(__dirname, 'private_proofs');
  if (!fs.existsSync(PRIVATE_PROOFS_DIR)) fs.mkdirSync(PRIVATE_PROOFS_DIR, { recursive: true });

  // Lightweight per-IP rate limiter for viral write endpoints
  const rateBuckets = new Map();
  function rateLimit(maxHits = 40, windowMs = 60000) {
    return (req, res, next) => {
      const ip = String(req.headers['x-forwarded-for'] || req.ip || 'local').split(',')[0].trim();
      const key = `${ip}:${req.path}`;
      const now = Date.now();
      const entry = rateBuckets.get(key) || { count: 0, resetAt: now + windowMs };
      if (now > entry.resetAt) { entry.count = 0; entry.resetAt = now + windowMs; }
      entry.count += 1;
      rateBuckets.set(key, entry);
      if (entry.count > maxHits) {
        return res.status(429).json({ error: 'Too many requests, please try again shortly.' });
      }
      next();
    };
  }

  const security = require('./security');

  function resolveAdminSession(req) {
    if (req.authSession && req.authUser) {
      return { user: req.authUser, cafe: req.cafe || null, cafeId: req.cafeId, isSuperAdmin: req.authUser.is_super_admin };
    }
    const token = security.extractBearerToken(req);
    if (!token) return null;
    const sess = security.verifySessionToken(db, token);
    if (!sess) return null;
    if (!sess.isSuperAdmin && req.cafeId && String(sess.cafeId) !== String(req.cafeId)) {
      return null;
    }
    return { user: sess.user, cafe: sess.cafe, cafeId: sess.cafeId, isSuperAdmin: sess.isSuperAdmin };
  }

  function requireAdminRoles(allowedRoles) {
    return (req, res, next) => {
      const sess = resolveAdminSession(req);
      if (!sess || !sess.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const role = String(sess.user.role || '').toLowerCase();
      if (sess.user.is_super_admin || role === 'superadmin' || role === 'owner') {
        req.viralActor = sess.user;
        return next();
      }
      if (allowedRoles.includes(role)) {
        req.viralActor = sess.user;
        return next();
      }
      return res.status(403).json({ error: 'Insufficient role permissions' });
    };
  }

  function resolveOrCreateCustomer(req, bodyOverride = null) {
    const cafeId = req.cafeId || getActiveCafeId('townside');
    const src = bodyOverride || req.body || {};
    const custId = Number(src.customer_id || req.query?.customer_id || req.get('x-customer-id') || 0);
    const rawPhone = String(src.phone || src.customer_phone || req.query?.phone || req.get('x-customer-phone') || '').replace(/\D/g, '').slice(-10);
    const rawName = String(src.name || src.customer_name || 'Guest Promoter').trim();
    const rawEmail = String(src.email || src.customer_email || '').trim().toLowerCase() || null;

    let cust = null;
    if (custId > 0) {
      cust = db.prepare('SELECT * FROM customers WHERE id = ? AND cafe_id = ?').get(custId, cafeId);
    }
    if (!cust && rawPhone.length === 10) {
      cust = db.prepare('SELECT * FROM customers WHERE cafe_id = ? AND (phone = ? OR phone LIKE ?)').get(cafeId, rawPhone, `%${rawPhone}`);
      if (!cust) {
        const info = db.prepare(`
          INSERT INTO customers (cafe_id, name, phone, email, active)
          VALUES (?, ?, ?, ?, 1)
        `).run(cafeId, rawName || 'Guest', rawPhone, rawEmail);
        cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(info.lastInsertRowid);
      }
    }
    if (cust) {
      db.prepare(`
        INSERT OR IGNORE INTO reward_wallets (cafe_id, customer_id, available_points, reserved_points, earned_points, redeemed_points, tier_level)
        VALUES (?, ?, ?, 0, ?, 0, ?)
      `).run(cafeId, cust.id, Number(cust.loyalty_points || 0), Number(cust.loyalty_points || 0), computeTier(Number(cust.loyalty_points || 0)));
    }
    return cust;
  }

  function getOrCreateWallet(cafeId, customerId) {
    let w = db.prepare('SELECT * FROM reward_wallets WHERE cafe_id = ? AND customer_id = ?').get(cafeId, customerId);
    if (!w) {
      const cust = db.prepare('SELECT loyalty_points FROM customers WHERE id = ?').get(customerId);
      const initPts = Number(cust?.loyalty_points || 0);
      db.prepare(`
        INSERT INTO reward_wallets (cafe_id, customer_id, available_points, reserved_points, earned_points, redeemed_points, tier_level)
        VALUES (?, ?, ?, 0, ?, 0, ?)
      `).run(cafeId, customerId, initPts, initPts, computeTier(initPts));
      w = db.prepare('SELECT * FROM reward_wallets WHERE cafe_id = ? AND customer_id = ?').get(cafeId, customerId);
    }
    return w;
  }

  function logViralAudit(cafeId, actorId, actorRole, action, entityType, entityId, metadata) {
    try {
      db.prepare(`
        INSERT INTO audit_logs (cafe_id, actor_id, actor_role, action, entity_type, entity_id, metadata_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(cafeId, actorId || null, actorRole || 'system', action, entityType, String(entityId || ''), JSON.stringify(metadata || {}));
    } catch (_) {}
  }

  // ── 1. Auth Context & Profile ──
  router.post('/auth/context', rateLimit(30, 60000), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.body);
      if (!cust) return res.status(400).json({ error: 'Valid customer_id or 10-digit phone is required' });

      const wallet = getOrCreateWallet(cafeId, cust.id);
      let refLink = db.prepare('SELECT * FROM referral_links WHERE cafe_id = ? AND customer_id = ? AND campaign_id IS NULL').get(cafeId, cust.id);
      if (!refLink) {
        const code = genRefCode();
        db.prepare(`
          INSERT INTO referral_links (uuid, cafe_id, customer_id, campaign_id, ref_code, platform, target_url)
          VALUES (?, ?, ?, NULL, ?, 'instagram', 'https://townsidecafe.in/app/')
        `).run(genUuid(), cafeId, cust.id, code);
        refLink = db.prepare('SELECT * FROM referral_links WHERE ref_code = ?').get(code);
      }

      // Optional referral attribution on first registration/context
      const refBy = String(req.body?.referred_by_code || '').trim().toUpperCase();
      if (refBy) {
        const srcLink = db.prepare('SELECT * FROM referral_links WHERE ref_code = ? AND is_active = 1').get(refBy);
        if (srcLink && srcLink.customer_id !== cust.id) {
          const existingAttr = db.prepare('SELECT id FROM referral_attributions WHERE referred_customer_id = ? AND cafe_id = ?').get(cust.id, cafeId);
          if (!existingAttr) {
            const camp = srcLink.campaign_id ? db.prepare('SELECT attribution_days FROM campaigns WHERE id = ?').get(srcLink.campaign_id) : null;
            const days = Number(camp?.attribution_days || 7);
            db.prepare(`
              INSERT INTO referral_attributions (cafe_id, referral_link_id, referrer_customer_id, referred_customer_id, campaign_id, attribution_type, expires_at)
              VALUES (?, ?, ?, ?, ?, 'registration', datetime('now', '+' || ? || ' days'))
            `).run(cafeId, srcLink.id, srcLink.customer_id, cust.id, srcLink.campaign_id || null, days);
          }
        }
      }

      res.json({ success: true, customer: cust, wallet, referral_link: refLink });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/profile', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.query);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const wallet = getOrCreateWallet(cafeId, cust.id);
      const referralsCount = db.prepare('SELECT COUNT(*) as c FROM referral_attributions WHERE cafe_id = ? AND referrer_customer_id = ?').get(cafeId, cust.id)?.c || 0;
      const pendingSubs = db.prepare("SELECT COUNT(*) as c FROM share_submissions WHERE cafe_id = ? AND customer_id = ? AND status = 'pending'").get(cafeId, cust.id)?.c || 0;
      const recentTx = db.prepare('SELECT * FROM reward_transactions WHERE cafe_id = ? AND customer_id = ? ORDER BY id DESC LIMIT 10').all(cafeId, cust.id);
      const refLink = db.prepare('SELECT * FROM referral_links WHERE cafe_id = ? AND customer_id = ? ORDER BY id ASC LIMIT 1').get(cafeId, cust.id);
      res.json({ success: true, customer: cust, wallet, referrals_count: referralsCount, pending_submissions: pendingSubs, referral_link: refLink, recent_transactions: recentTx });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 2. Campaigns (Customer + Admin) ──
  router.get('/campaigns', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const includeAll = req.query.all === '1' && !!resolveAdminSession(req);
      const rows = includeAll
        ? db.prepare('SELECT c.*, ca.total_clicks, ca.unique_visitors, ca.approved_submissions, ca.conversions FROM campaigns c LEFT JOIN campaign_analytics ca ON ca.campaign_id = c.id WHERE c.cafe_id = ? ORDER BY c.id DESC').all(cafeId)
        : db.prepare("SELECT c.*, cl.require_proof, cl.per_customer_cap FROM campaigns c LEFT JOIN campaign_limits cl ON cl.campaign_id = c.id WHERE c.cafe_id = ? AND c.status = 'active' AND (c.ends_at IS NULL OR datetime(c.ends_at) >= datetime('now')) ORDER BY c.id DESC").all(cafeId);
      res.json({ success: true, campaigns: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/campaigns/:id', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const camp = db.prepare('SELECT * FROM campaigns WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
      if (!camp) return res.status(404).json({ error: 'Campaign not found' });
      const assets = db.prepare('SELECT * FROM campaign_assets WHERE campaign_id = ?').all(camp.id);
      const limits = db.prepare('SELECT * FROM campaign_limits WHERE campaign_id = ?').get(camp.id);
      res.json({ success: true, campaign: camp, assets, limits });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/campaigns', requireAdminRoles(['manager', 'campaign_manager']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const { title, description, platform, reward_points, budget_points, max_claims_per_customer, mention_handle, default_caption, default_hashtags, target_url, ends_at, status } = req.body || {};
      if (!title || !String(title).trim()) return res.status(400).json({ error: 'Campaign title is required' });
      const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Math.floor(100 + Math.random() * 900);
      const pts = Math.max(1, parseInt(reward_points, 10) || 50);
      const budget = Math.max(pts, parseInt(budget_points, 10) || 10000);
      const maxClaims = Math.max(1, parseInt(max_claims_per_customer, 10) || 2);

      const info = db.prepare(`
        INSERT INTO campaigns (uuid, cafe_id, title, slug, description, platform, reward_points, budget_points, max_claims_per_customer, mention_handle, default_caption, default_hashtags, target_url, status, starts_at, ends_at, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?)
      `).run(genUuid(), cafeId, title.trim(), slug, description || '', platform || 'instagram', pts, budget, maxClaims, mention_handle || '@townsidecafe', default_caption || '', default_hashtags || '#TownsideCafe', target_url || 'https://townsidecafe.in/app/', status || 'active', ends_at || null, req.viralActor?.id || null);

      db.prepare('INSERT OR IGNORE INTO campaign_limits (campaign_id, daily_cap, per_customer_cap, require_proof) VALUES (?, 100, ?, 1)').run(info.lastInsertRowid, maxClaims);
      db.prepare('INSERT OR IGNORE INTO campaign_analytics (campaign_id) VALUES (?)').run(info.lastInsertRowid);
      logViralAudit(cafeId, req.viralActor?.id, req.viralActor?.role, 'campaign_created', 'campaign', info.lastInsertRowid, { title, pts });
      res.status(201).json({ success: true, id: info.lastInsertRowid, slug });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.patch('/admin/campaigns/:id', requireAdminRoles(['manager', 'campaign_manager']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const camp = db.prepare('SELECT * FROM campaigns WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
      if (!camp) return res.status(404).json({ error: 'Campaign not found' });
      const { title, description, reward_points, budget_points, status, ends_at } = req.body || {};
      db.prepare(`
        UPDATE campaigns SET
          title = COALESCE(?, title),
          description = COALESCE(?, description),
          reward_points = COALESCE(?, reward_points),
          budget_points = COALESCE(?, budget_points),
          status = COALESCE(?, status),
          ends_at = COALESCE(?, ends_at),
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND cafe_id = ?
      `).run(title || null, description || null, reward_points ? parseInt(reward_points, 10) : null, budget_points ? parseInt(budget_points, 10) : null, status || null, ends_at || null, camp.id, cafeId);
      logViralAudit(cafeId, req.viralActor?.id, req.viralActor?.role, 'campaign_updated', 'campaign', camp.id, req.body);
      res.json({ success: true, campaign: db.prepare('SELECT * FROM campaigns WHERE id = ?').get(camp.id) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 3. Referral Links & Click/Visit Tracking ──
  router.post('/referrals', rateLimit(30, 60000), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.body);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const campaignId = req.body?.campaign_id ? Number(req.body.campaign_id) : null;
      const platform = String(req.body?.platform || 'instagram').toLowerCase();

      let link = campaignId
        ? db.prepare('SELECT * FROM referral_links WHERE cafe_id = ? AND customer_id = ? AND campaign_id = ?').get(cafeId, cust.id, campaignId)
        : db.prepare('SELECT * FROM referral_links WHERE cafe_id = ? AND customer_id = ? AND campaign_id IS NULL').get(cafeId, cust.id);

      if (!link) {
        let targetUrl = 'https://townsidecafe.in/app/';
        if (campaignId) {
          const camp = db.prepare('SELECT target_url FROM campaigns WHERE id = ?').get(campaignId);
          if (camp?.target_url) targetUrl = camp.target_url;
        }
        const refCode = genRefCode();
        db.prepare(`
          INSERT INTO referral_links (uuid, cafe_id, customer_id, campaign_id, ref_code, platform, target_url)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(genUuid(), cafeId, cust.id, campaignId, refCode, platform, targetUrl);
        link = db.prepare('SELECT * FROM referral_links WHERE ref_code = ?').get(refCode);
      }

      const base = getPublicBaseUrl(req);
      res.json({ success: true, referral_link: link, share_url: `${base}/r/${link.ref_code}` });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/referrals', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.query);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const links = db.prepare(`
        SELECT rl.*,
          (SELECT COUNT(*) FROM referral_clicks rc WHERE rc.referral_link_id = rl.id) as total_clicks,
          (SELECT COUNT(*) FROM referral_clicks rc WHERE rc.referral_link_id = rl.id AND rc.is_unique = 1 AND rc.is_suspicious = 0) as unique_visitors,
          (SELECT COUNT(*) FROM referral_conversions conv WHERE conv.referral_link_id = rl.id) as conversions
        FROM referral_links rl WHERE rl.cafe_id = ? AND rl.customer_id = ? ORDER BY rl.id DESC
      `).all(cafeId, cust.id);
      const base = getPublicBaseUrl(req);
      res.json({ success: true, referrals: links.map(l => ({ ...l, share_url: `${base}/r/${l.ref_code}` })) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 4. Submissions & Private Screenshot Proof Upload (SHA-256 + Anti-Fake Risk Scoring) ──
  router.post('/submissions', rateLimit(20, 60000), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.body);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const { campaign_id, platform, share_type, post_url, caption_used, referral_link_id } = req.body || {};
      const camp = db.prepare('SELECT * FROM campaigns WHERE id = ? AND cafe_id = ?').get(campaign_id, cafeId);
      if (!camp) return res.status(404).json({ error: 'Campaign not found' });
      if (camp.status !== 'active') return res.status(400).json({ error: 'Campaign is not active' });
      if (camp.ends_at && new Date(camp.ends_at).getTime() < Date.now()) {
        return res.status(400).json({ error: 'Campaign has expired' });
      }
      if (camp.spent_points + camp.reward_points > camp.budget_points) {
        return res.status(400).json({ error: 'Campaign reward budget exhausted' });
      }

      const existingCount = db.prepare("SELECT COUNT(*) as c FROM share_submissions WHERE cafe_id = ? AND customer_id = ? AND campaign_id = ? AND status != 'rejected'").get(cafeId, cust.id, camp.id)?.c || 0;
      if (existingCount >= camp.max_claims_per_customer) {
        return res.status(400).json({ error: `Limit reached: max ${camp.max_claims_per_customer} submissions per customer for this campaign` });
      }

      const info = db.prepare(`
        INSERT INTO share_submissions (uuid, cafe_id, customer_id, campaign_id, referral_link_id, platform, share_type, post_url, caption_used, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `).run(genUuid(), cafeId, cust.id, camp.id, referral_link_id || null, platform || camp.platform, share_type || 'story', post_url || null, caption_used || null);

      db.prepare('UPDATE campaign_analytics SET total_submissions = total_submissions + 1, updated_at = CURRENT_TIMESTAMP WHERE campaign_id = ?').run(camp.id);
      db.prepare("INSERT INTO verification_events (submission_id, actor_id, actor_role, action, note) VALUES (?, ?, 'customer', 'submitted', 'Initial submission created')").run(info.lastInsertRowid, cust.id);

      const sub = db.prepare('SELECT * FROM share_submissions WHERE id = ?').get(info.lastInsertRowid);
      res.status(201).json({ success: true, submission: sub });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/submissions/:id/proofs', rateLimit(15, 60000), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const sub = db.prepare('SELECT * FROM share_submissions WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });

      const { image_base64, ocr_text } = req.body || {};
      if (!image_base64 || typeof image_base64 !== 'string') {
        return res.status(400).json({ error: 'image_base64 proof is required' });
      }
      const match = image_base64.match(/^data:(image\/(jpeg|jpg|png|webp));base64,(.+)$/i);
      const mimeType = match ? match[1].toLowerCase() : 'image/jpeg';
      const rawB64 = match ? match[3] : image_base64;
      const buf = Buffer.from(rawB64, 'base64');
      if (!buf.length || buf.length > 5 * 1024 * 1024) {
        return res.status(400).json({ error: 'Invalid or oversized proof image (max 5 MB)' });
      }

      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const dupProof = db.prepare('SELECT id, submission_id, customer_id FROM submission_proofs WHERE sha256_hash = ?').get(sha256);
      if (dupProof) {
        db.prepare(`
          INSERT INTO fraud_flags (cafe_id, entity_type, entity_id, customer_id, flag_type, severity, risk_score, details)
          VALUES (?, 'submission', ?, ?, 'duplicate_screenshot', 'high', 80, ?)
        `).run(cafeId, sub.id, sub.customer_id, `Matches proof #${dupProof.id} from submission #${dupProof.submission_id}`);
        db.prepare('UPDATE share_submissions SET risk_score = MIN(100, risk_score + 80) WHERE id = ?').run(sub.id);
        return res.status(409).json({ error: 'Duplicate screenshot detected. Please upload a fresh, original screenshot.' });
      }

      const ext = mimeType.includes('png') ? 'png' : (mimeType.includes('webp') ? 'webp' : 'jpg');
      const fileName = `proof_${sub.id}_${Date.now()}_${sha256.slice(0, 8)}.${ext}`;
      const storagePath = path.join(PRIVATE_PROOFS_DIR, fileName);
      fs.writeFileSync(storagePath, buf);

      const proofInfo = db.prepare(`
        INSERT INTO submission_proofs (submission_id, customer_id, sha256_hash, storage_path, mime_type, file_size_bytes, ocr_extracted)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(sub.id, sub.customer_id, sha256, fileName, mimeType, buf.length, ocr_text || null);

      // Run Hybrid Verification & Anti-Fake Checks (no auto-ban on IP alone)
      const camp = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(sub.campaign_id);
      const ocrLower = String(ocr_text || sub.caption_used || '').toLowerCase();
      const mentionOk = !camp?.mention_handle || ocrLower.includes(camp.mention_handle.toLowerCase().replace('@', ''));
      let riskDelta = 0;
      if (!mentionOk) riskDelta += 20;

      const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
      const recentSameIp = db.prepare("SELECT COUNT(DISTINCT visitor_id) as c FROM referral_clicks WHERE ip_address = ? AND created_at >= datetime('now', '-24 hours')").get(ip)?.c || 0;
      if (recentSameIp > 5) {
        riskDelta += 25;
        db.prepare(`
          INSERT INTO fraud_flags (cafe_id, entity_type, entity_id, customer_id, flag_type, severity, risk_score, details)
          VALUES (?, 'submission', ?, ?, 'shared_ip_velocity', 'low', 25, ?)
        `).run(cafeId, sub.id, sub.customer_id, `Shared IP ${ip} observed across ${recentSameIp} visitors (review only, not auto-punished)`);
      }

      db.prepare('INSERT INTO verification_checks (submission_id, check_name, passed, score_delta, details) VALUES (?, ?, ?, ?, ?)').run(sub.id, 'sha256_unique', 1, 0, sha256);
      db.prepare('INSERT INTO verification_checks (submission_id, check_name, passed, score_delta, details) VALUES (?, ?, ?, ?, ?)').run(sub.id, 'campaign_mention_match', mentionOk ? 1 : 0, mentionOk ? 0 : 20, mentionOk ? 'Mention matched' : 'Mention not detected in OCR; requires manual check');
      db.prepare('UPDATE share_submissions SET ocr_text = COALESCE(?, ocr_text), risk_score = MIN(100, risk_score + ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(ocr_text || null, riskDelta, sub.id);

      res.status(201).json({ success: true, proof_id: proofInfo.lastInsertRowid, sha256_hash: sha256, status: 'pending_review' });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/submissions', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.query);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const rows = db.prepare(`
        SELECT s.*, c.title as campaign_title, c.reward_points as campaign_points,
          (SELECT COUNT(*) FROM submission_proofs sp WHERE sp.submission_id = s.id) as proof_count
        FROM share_submissions s
        JOIN campaigns c ON c.id = s.campaign_id
        WHERE s.cafe_id = ? AND s.customer_id = ?
        ORDER BY s.id DESC
      `).all(cafeId, cust.id);
      res.json({ success: true, submissions: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/submissions/:id/status', (req, res) => {
    try {
      const sub = db.prepare('SELECT id, status, risk_score, verification_reason, reward_points_awarded, reviewed_at FROM share_submissions WHERE id = ?').get(req.params.id);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      const checks = db.prepare('SELECT check_name, passed, details FROM verification_checks WHERE submission_id = ?').all(sub.id);
      res.json({ success: true, submission: sub, checks });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 5. Admin Verification Center (Idempotent + Transaction-Safe Wallet Credit) ──
  router.get('/admin/submissions', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff', 'analyst']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const status = req.query.status || null;
      const rows = status
        ? db.prepare(`
            SELECT s.*, c.title as campaign_title, c.reward_points as campaign_points, cust.name as customer_name, cust.phone as customer_phone,
              (SELECT id FROM submission_proofs sp WHERE sp.submission_id = s.id ORDER BY id DESC LIMIT 1) as proof_id
            FROM share_submissions s
            JOIN campaigns c ON c.id = s.campaign_id
            JOIN customers cust ON cust.id = s.customer_id
            WHERE s.cafe_id = ? AND s.status = ? ORDER BY s.id DESC LIMIT 100
          `).all(cafeId, status)
        : db.prepare(`
            SELECT s.*, c.title as campaign_title, c.reward_points as campaign_points, cust.name as customer_name, cust.phone as customer_phone,
              (SELECT id FROM submission_proofs sp WHERE sp.submission_id = s.id ORDER BY id DESC LIMIT 1) as proof_id
            FROM share_submissions s
            JOIN campaigns c ON c.id = s.campaign_id
            JOIN customers cust ON cust.id = s.customer_id
            WHERE s.cafe_id = ? ORDER BY s.id DESC LIMIT 100
          `).all(cafeId);
      res.json({ success: true, submissions: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/admin/proofs/:id/file', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff']), (req, res) => {
    try {
      const proof = db.prepare('SELECT * FROM submission_proofs WHERE id = ?').get(req.params.id);
      if (!proof) return res.status(404).json({ error: 'Proof not found' });
      const safeName = path.basename(proof.storage_path);
      const fullPath = path.join(PRIVATE_PROOFS_DIR, safeName);
      if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'Proof file missing' });
      res.setHeader('Content-Type', proof.mime_type || 'image/jpeg');
      res.sendFile(fullPath);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/submissions/:id/approve', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const idemKey = String(req.get('idempotency-key') || `approve-sub-${req.params.id}`);
      const prev = db.prepare('SELECT response_body FROM idempotency_keys WHERE idem_key = ?').get(idemKey);
      if (prev) return res.json(JSON.parse(prev.response_body));

      const approveTx = db.transaction(() => {
        const sub = db.prepare('SELECT * FROM share_submissions WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
        if (!sub) throw Object.assign(new Error('Submission not found'), { status: 404 });
        if (sub.status === 'approved') {
          return { success: true, already_approved: true, points_awarded: sub.reward_points_awarded };
        }
        const camp = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(sub.campaign_id);
        const pts = Math.max(0, parseInt(req.body?.points || camp?.reward_points || 0, 10));
        const wallet = getOrCreateWallet(cafeId, sub.customer_id);
        const newAvail = wallet.available_points + pts;
        const newEarned = wallet.earned_points + pts;
        const newTier = computeTier(newEarned);

        db.prepare(`
          UPDATE reward_wallets SET available_points = ?, earned_points = ?, tier_level = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(newAvail, newEarned, newTier, wallet.id);

        db.prepare('UPDATE customers SET loyalty_points = ? WHERE id = ?').run(newAvail, sub.customer_id);

        const txIdem = `credit-sub-${sub.id}`;
        db.prepare(`
          INSERT INTO reward_transactions (uuid, cafe_id, wallet_id, customer_id, tx_type, points_delta, balance_after, reference_type, reference_id, idempotency_key, note, actor_id)
          VALUES (?, ?, ?, ?, 'earn_share', ?, ?, 'submission', ?, ?, ?, ?)
        `).run(genUuid(), cafeId, wallet.id, sub.customer_id, pts, newAvail, String(sub.id), txIdem, `Approved ${camp?.title || 'Campaign'} submission`, req.viralActor?.id || null);

        const couponCode = `VIRAL-${genRefCode()}`;
        db.prepare(`
          INSERT INTO reward_coupons (cafe_id, customer_id, campaign_id, code, discount_type, discount_value, points_cost, status, expires_at)
          VALUES (?, ?, ?, ?, 'points_value', ?, 0, 'active', datetime('now', '+30 days'))
        `).run(cafeId, sub.customer_id, sub.campaign_id, couponCode, pts);

        db.prepare(`
          UPDATE share_submissions SET status = 'approved', verification_reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, reward_points_awarded = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(req.body?.reason || 'Verified by admin', req.viralActor?.id || null, pts, sub.id);

        db.prepare('UPDATE campaigns SET spent_points = spent_points + ? WHERE id = ?').run(pts, sub.campaign_id);
        db.prepare('UPDATE campaign_analytics SET approved_submissions = approved_submissions + 1, points_issued = points_issued + ?, updated_at = CURRENT_TIMESTAMP WHERE campaign_id = ?').run(pts, sub.campaign_id);
        db.prepare("INSERT INTO verification_events (submission_id, actor_id, actor_role, action, note) VALUES (?, ?, ?, 'approved', ?)").run(sub.id, req.viralActor?.id || null, req.viralActor?.role || 'admin', `Awarded ${pts} pts & coupon ${couponCode}`);

        const body = { success: true, submission_id: sub.id, points_awarded: pts, balance_after: newAvail, coupon_code: couponCode };
        db.prepare('INSERT OR IGNORE INTO idempotency_keys (idem_key, scope, response_status, response_body) VALUES (?, ?, 200, ?)').run(idemKey, 'viral_approve', JSON.stringify(body));
        return body;
      });

      const out = approveTx();
      logViralAudit(cafeId, req.viralActor?.id, req.viralActor?.role, 'submission_approved', 'share_submission', req.params.id, out);
      if (broadcast) broadcast('viral_submission_updated', { cafe_id: cafeId, id: req.params.id, status: 'approved' });
      res.json(out);
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.post('/admin/submissions/:id/reject', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const sub = db.prepare('SELECT * FROM share_submissions WHERE id = ? AND cafe_id = ?').get(req.params.id, cafeId);
      if (!sub) return res.status(404).json({ error: 'Submission not found' });
      if (sub.status === 'approved') return res.status(400).json({ error: 'Cannot reject an already approved submission' });
      const reason = String(req.body?.reason || 'Proof did not meet campaign requirements').trim();
      db.prepare("UPDATE share_submissions SET status = 'rejected', verification_reason = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(reason, req.viralActor?.id || null, sub.id);
      db.prepare('UPDATE campaign_analytics SET rejected_submissions = rejected_submissions + 1, updated_at = CURRENT_TIMESTAMP WHERE campaign_id = ?').run(sub.campaign_id);
      db.prepare("INSERT INTO verification_events (submission_id, actor_id, actor_role, action, note) VALUES (?, ?, ?, 'rejected', ?)").run(sub.id, req.viralActor?.id || null, req.viralActor?.role || 'admin', reason);
      logViralAudit(cafeId, req.viralActor?.id, req.viralActor?.role, 'submission_rejected', 'share_submission', sub.id, { reason });
      res.json({ success: true, status: 'rejected', reason });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post('/admin/submissions/:id/review', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const reason = String(req.body?.reason || 'Additional evidence requested').trim();
      db.prepare("UPDATE share_submissions SET status = 'needs_info', verification_reason = ?, reviewed_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND cafe_id = ?").run(reason, req.viralActor?.id || null, req.params.id, cafeId);
      db.prepare("INSERT INTO verification_events (submission_id, actor_id, actor_role, action, note) VALUES (?, ?, ?, 'review_requested', ?)").run(req.params.id, req.viralActor?.id || null, req.viralActor?.role || 'admin', reason);
      res.json({ success: true, status: 'needs_info', reason });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 6. Wallet, Transactions, Coupons & Leaderboard ──
  router.get('/wallet', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.query);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const wallet = getOrCreateWallet(cafeId, cust.id);
      res.json({ success: true, wallet });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/wallet/transactions', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.query);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const rows = db.prepare('SELECT * FROM reward_transactions WHERE cafe_id = ? AND customer_id = ? ORDER BY id DESC LIMIT 50').all(cafeId, cust.id);
      res.json({ success: true, transactions: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/coupons', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const cust = resolveOrCreateCustomer(req, req.query);
      if (!cust) return res.status(400).json({ error: 'customer_id or phone required' });
      const rows = db.prepare('SELECT * FROM reward_coupons WHERE cafe_id = ? AND customer_id = ? ORDER BY id DESC').all(cafeId, cust.id);
      res.json({ success: true, coupons: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/leaderboard', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const rows = db.prepare(`
        SELECT w.customer_id, c.name, w.earned_points, w.tier_level,
          (SELECT COUNT(*) FROM referral_attributions ra WHERE ra.referrer_customer_id = w.customer_id AND ra.cafe_id = w.cafe_id) as referrals
        FROM reward_wallets w
        JOIN customers c ON c.id = w.customer_id
        WHERE w.cafe_id = ?
        ORDER BY w.earned_points DESC, referrals DESC LIMIT 20
      `).all(cafeId);
      res.json({ success: true, leaderboard: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 7. POS Billing Redemption Lifecycle (Validate/Reserve -> Consume -> Reverse) ──
  router.post('/pos/validate-redemption', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const { customer_id, phone, points_to_redeem, coupon_code, idempotency_key, order_id } = req.body || {};
      const idemKey = String(req.get('idempotency-key') || idempotency_key || `res-${Date.now()}-${Math.random()}`);
      const prev = db.prepare('SELECT response_body FROM idempotency_keys WHERE idem_key = ?').get(idemKey);
      if (prev) return res.json(JSON.parse(prev.response_body));

      const reserveTx = db.transaction(() => {
        const cust = resolveOrCreateCustomer(req, { customer_id, phone });
        if (!cust) throw Object.assign(new Error('Customer not found'), { status: 404 });
        const wallet = getOrCreateWallet(cafeId, cust.id);

        let pts = Math.max(0, parseInt(points_to_redeem, 10) || 0);
        let discountPaise = pts * 100; // 1 Point = ₹1 (100 paise)
        let usedCoupon = null;

        if (coupon_code) {
          const c = db.prepare("SELECT * FROM reward_coupons WHERE cafe_id = ? AND code = ? AND status = 'active'").get(cafeId, String(coupon_code).trim().toUpperCase());
          if (!c) throw Object.assign(new Error('Invalid or already used coupon'), { status: 400 });
          if (c.customer_id !== cust.id) throw Object.assign(new Error('Coupon belongs to another customer'), { status: 403 });
          usedCoupon = c.code;
          discountPaise += Number(c.discount_value || 0) * 100;
          db.prepare("UPDATE reward_coupons SET status = 'reserved' WHERE id = ?").run(c.id);
        }

        if (pts > wallet.available_points) {
          throw Object.assign(new Error(`Insufficient points: available ${wallet.available_points}`), { status: 400 });
        }

        if (pts > 0) {
          db.prepare('UPDATE reward_wallets SET available_points = available_points - ?, reserved_points = reserved_points + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
            .run(pts, pts, wallet.id);
        }

        const redUuid = genUuid();
        db.prepare(`
          INSERT INTO reward_redemptions (uuid, cafe_id, customer_id, wallet_id, order_id, coupon_code, points_reserved, discount_paise, status, idempotency_key)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?)
        `).run(redUuid, cafeId, cust.id, wallet.id, order_id || null, usedCoupon, pts, discountPaise, idemKey);

        const body = { success: true, redemption_uuid: redUuid, points_reserved: pts, discount_rupees: Math.round(discountPaise / 100), discount_paise: discountPaise, coupon_code: usedCoupon, status: 'reserved' };
        db.prepare('INSERT OR IGNORE INTO idempotency_keys (idem_key, scope, response_status, response_body) VALUES (?, ?, 200, ?)').run(idemKey, 'pos_reserve', JSON.stringify(body));
        return body;
      });

      res.json(reserveTx());
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.post('/pos/consume-redemption', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const { redemption_uuid, order_id } = req.body || {};
      if (!redemption_uuid) return res.status(400).json({ error: 'redemption_uuid is required' });

      const consumeTx = db.transaction(() => {
        const red = db.prepare('SELECT * FROM reward_redemptions WHERE uuid = ? AND cafe_id = ?').get(redemption_uuid, cafeId);
        if (!red) throw Object.assign(new Error('Redemption not found'), { status: 404 });
        if (red.status === 'consumed') return { success: true, already_consumed: true, status: 'consumed' };
        if (red.status !== 'reserved') throw Object.assign(new Error(`Cannot consume redemption in state ${red.status}`), { status: 400 });

        const wallet = db.prepare('SELECT * FROM reward_wallets WHERE id = ?').get(red.wallet_id);
        if (red.points_reserved > 0) {
          db.prepare('UPDATE reward_wallets SET reserved_points = MAX(0, reserved_points - ?), redeemed_points = redeemed_points + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
            .run(red.points_reserved, red.points_reserved, wallet.id);
          db.prepare('UPDATE customers SET loyalty_points = ? WHERE id = ?').run(wallet.available_points, red.customer_id);
          db.prepare(`
            INSERT INTO reward_transactions (uuid, cafe_id, wallet_id, customer_id, tx_type, points_delta, balance_after, reference_type, reference_id, idempotency_key, note)
            VALUES (?, ?, ?, ?, 'redeem_pos', ?, ?, 'order', ?, ?, ?)
          `).run(genUuid(), cafeId, wallet.id, red.customer_id, -red.points_reserved, wallet.available_points, String(order_id || red.order_id || ''), `consume-${red.uuid}`, `Redeemed at POS Order #${order_id || red.order_id || ''}`);
        }
        if (red.coupon_code) {
          db.prepare("UPDATE reward_coupons SET status = 'redeemed' WHERE code = ? AND cafe_id = ?").run(red.coupon_code, cafeId);
        }
        db.prepare("UPDATE reward_redemptions SET status = 'consumed', order_id = COALESCE(?, order_id), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(order_id || null, red.id);
        return { success: true, status: 'consumed', points_consumed: red.points_reserved, discount_paise: red.discount_paise };
      });

      res.json(consumeTx());
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  router.post('/pos/reverse-redemption', (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const { redemption_uuid, order_id, reason } = req.body || {};
      const reverseTx = db.transaction(() => {
        const red = redemption_uuid
          ? db.prepare('SELECT * FROM reward_redemptions WHERE uuid = ? AND cafe_id = ?').get(redemption_uuid, cafeId)
          : db.prepare('SELECT * FROM reward_redemptions WHERE order_id = ? AND cafe_id = ? ORDER BY id DESC LIMIT 1').get(order_id, cafeId);
        if (!red) throw Object.assign(new Error('Redemption not found'), { status: 404 });
        if (red.status === 'released' || red.status === 'reversed') {
          return { success: true, already_reversed: true, status: red.status };
        }
        const wallet = db.prepare('SELECT * FROM reward_wallets WHERE id = ?').get(red.wallet_id);
        const wasConsumed = red.status === 'consumed';
        if (red.points_reserved > 0) {
          if (wasConsumed) {
            db.prepare('UPDATE reward_wallets SET available_points = available_points + ?, redeemed_points = MAX(0, redeemed_points - ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
              .run(red.points_reserved, red.points_reserved, wallet.id);
            const newBal = wallet.available_points + red.points_reserved;
            db.prepare('UPDATE customers SET loyalty_points = ? WHERE id = ?').run(newBal, red.customer_id);
            db.prepare(`
              INSERT INTO reward_transactions (uuid, cafe_id, wallet_id, customer_id, tx_type, points_delta, balance_after, reference_type, reference_id, idempotency_key, note)
              VALUES (?, ?, ?, ?, 'reverse_refund', ?, ?, 'redemption', ?, ?, ?)
            `).run(genUuid(), cafeId, wallet.id, red.customer_id, red.points_reserved, newBal, red.uuid, `reverse-${red.uuid}`, reason || 'Order cancelled/refunded');
          } else {
            db.prepare('UPDATE reward_wallets SET available_points = available_points + ?, reserved_points = MAX(0, reserved_points - ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
              .run(red.points_reserved, red.points_reserved, wallet.id);
          }
        }
        if (red.coupon_code) {
          db.prepare("UPDATE reward_coupons SET status = 'active' WHERE code = ? AND cafe_id = ?").run(red.coupon_code, cafeId);
        }
        const finalStatus = wasConsumed ? 'reversed' : 'released';
        db.prepare('UPDATE reward_redemptions SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(finalStatus, red.id);
        return { success: true, status: finalStatus, points_restored: red.points_reserved };
      });
      res.json(reverseTx());
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message });
    }
  });

  // ── 8. Admin Analytics ──
  router.get('/admin/analytics', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff', 'analyst']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const totalCampaigns = db.prepare('SELECT COUNT(*) as c FROM campaigns WHERE cafe_id = ?').get(cafeId)?.c || 0;
      const totalSubmissions = db.prepare('SELECT COUNT(*) as c FROM share_submissions WHERE cafe_id = ?').get(cafeId)?.c || 0;
      const approvedShares = db.prepare("SELECT COUNT(*) as c FROM share_submissions WHERE cafe_id = ? AND status = 'approved'").get(cafeId)?.c || 0;
      const pendingShares = db.prepare("SELECT COUNT(*) as c FROM share_submissions WHERE cafe_id = ? AND status = 'pending'").get(cafeId)?.c || 0;
      const clicks = db.prepare('SELECT COUNT(*) as total, SUM(CASE WHEN is_unique=1 AND is_suspicious=0 THEN 1 ELSE 0 END) as uniq FROM referral_clicks rc JOIN referral_links rl ON rl.id = rc.referral_link_id WHERE rl.cafe_id = ?').get(cafeId);
      const conversions = db.prepare('SELECT COUNT(*) as c, COALESCE(SUM(order_total_paise),0) as rev FROM referral_conversions WHERE cafe_id = ?').get(cafeId);
      const pointsIssued = db.prepare('SELECT COALESCE(SUM(points_issued),0) as p FROM campaign_analytics ca JOIN campaigns c ON c.id = ca.campaign_id WHERE c.cafe_id = ?').get(cafeId)?.p || 0;
      res.json({
        success: true,
        overview: {
          total_campaigns: totalCampaigns,
          total_submissions: totalSubmissions,
          approved_shares: approvedShares,
          pending_shares: pendingShares,
          referral_clicks: clicks?.total || 0,
          unique_visitors: clicks?.uniq || 0,
          verified_purchases: conversions?.c || 0,
          revenue_rupees: Math.round((conversions?.rev || 0) / 100),
          points_issued: pointsIssued
        }
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/admin/campaign-analytics', requireAdminRoles(['manager', 'campaign_manager', 'analyst']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const rows = db.prepare(`
        SELECT c.id, c.title, c.platform, c.status, c.reward_points, c.budget_points, c.spent_points, ca.total_clicks, ca.unique_visitors, ca.total_submissions, ca.approved_submissions, ca.rejected_submissions, ca.conversions, ca.revenue_paise, ca.points_issued
        FROM campaigns c LEFT JOIN campaign_analytics ca ON ca.campaign_id = c.id
        WHERE c.cafe_id = ? ORDER BY c.id DESC
      `).all(cafeId);
      res.json({ success: true, campaigns: rows });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  router.get('/admin/fraud-analytics', requireAdminRoles(['manager', 'campaign_manager', 'verification_staff', 'analyst']), (req, res) => {
    try {
      const cafeId = req.cafeId || getActiveCafeId('townside');
      const flags = db.prepare('SELECT * FROM fraud_flags WHERE cafe_id = ? ORDER BY id DESC LIMIT 100').all(cafeId);
      res.json({ success: true, fraud_flags: flags });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 9. OpenAPI 3.0 Documentation ──
  router.get('/openapi.json', (req, res) => {
    res.json({
      openapi: '3.0.3',
      info: { title: 'Townside Viral Rewards API', version: '1.0.0' },
      paths: {
        '/api/v1/viral/auth/context': { post: { summary: 'Resolve/create customer viral wallet & referral context' } },
        '/api/v1/viral/profile': { get: { summary: 'Get customer viral dashboard & wallet summary' } },
        '/api/v1/viral/campaigns': { get: { summary: 'List active viral campaigns' } },
        '/api/v1/viral/campaigns/{id}': { get: { summary: 'Get campaign details' } },
        '/api/v1/viral/admin/campaigns': { post: { summary: 'Create viral campaign (Admin)' } },
        '/api/v1/viral/admin/campaigns/{id}': { patch: { summary: 'Update viral campaign (Admin)' } },
        '/api/v1/viral/referrals': { post: { summary: 'Generate trackable referral link' }, get: { summary: 'List customer referral links & stats' } },
        '/api/v1/viral/submissions': { post: { summary: 'Create share submission' }, get: { summary: 'List customer submissions' } },
        '/api/v1/viral/submissions/{id}/proofs': { post: { summary: 'Upload private screenshot proof with SHA-256 anti-duplicate check' } },
        '/api/v1/viral/submissions/{id}/status': { get: { summary: 'Get submission verification checks & status' } },
        '/api/v1/viral/admin/submissions/{id}/approve': { post: { summary: 'Idempotent admin approval + atomic wallet credit' } },
        '/api/v1/viral/admin/submissions/{id}/reject': { post: { summary: 'Reject submission with reason' } },
        '/api/v1/viral/admin/submissions/{id}/review': { post: { summary: 'Request additional proof/info' } },
        '/api/v1/viral/wallet': { get: { summary: 'Get customer reward wallet' } },
        '/api/v1/viral/wallet/transactions': { get: { summary: 'Get append-only reward ledger transactions' } },
        '/api/v1/viral/coupons': { get: { summary: 'List customer reward coupons' } },
        '/api/v1/viral/leaderboard': { get: { summary: 'Monthly top promoters leaderboard' } },
        '/api/v1/viral/pos/validate-redemption': { post: { summary: 'Validate & reserve points/coupon at POS checkout' } },
        '/api/v1/viral/pos/consume-redemption': { post: { summary: 'Consume reserved points/coupon after payment' } },
        '/api/v1/viral/pos/reverse-redemption': { post: { summary: 'Release reservation or reverse on refund' } },
        '/api/v1/viral/admin/analytics': { get: { summary: 'Viral rewards overview analytics' } },
        '/api/v1/viral/admin/campaign-analytics': { get: { summary: 'Per-campaign performance analytics' } },
        '/api/v1/viral/admin/fraud-analytics': { get: { summary: 'Anti-fake fraud flags & risk events' } }
      }
    });
  });

  app.use('/api/v1/viral', router);

  // Return helper for /r/:code referral_links lookup
  function handleViralReferralRedirect(req, res) {
    const code = String(req.params.refCode || req.params.code || '').trim().toUpperCase();
    const link = db.prepare('SELECT * FROM referral_links WHERE ref_code = ? AND is_active = 1').get(code);
    if (!link) return false;

    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    const ua = String(req.headers['user-agent'] || '').slice(0, 240);
    const uaHash = crypto.createHash('sha256').update(ua).digest('hex').slice(0, 16);
    const visitorToken = crypto.createHash('sha256').update(`${ip}|${uaHash}`).digest('hex').slice(0, 24);

    let visitor = db.prepare('SELECT id FROM referral_visits WHERE visitor_token = ?').get(visitorToken);
    let isUnique = 0;
    if (!visitor) {
      isUnique = 1;
      const vInfo = db.prepare('INSERT INTO referral_visits (visitor_token, first_ip, user_agent_hash) VALUES (?, ?, ?)').run(visitorToken, ip, uaHash);
      visitor = { id: vInfo.lastInsertRowid };
    } else {
      db.prepare('UPDATE referral_visits SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').run(visitor.id);
    }

    const isBot = /bot|crawl|spider|headless|curl|wget|python/i.test(ua) ? 1 : 0;
    db.prepare(`
      INSERT INTO referral_clicks (referral_link_id, visitor_id, visitor_token, ip_address, user_agent, referer, is_unique, is_suspicious, fraud_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(link.id, visitor.id, visitorToken, ip, ua, String(req.headers['referer'] || '').slice(0, 200), isUnique, isBot, isBot ? 'bot_ua' : null);

    if (link.campaign_id) {
      db.prepare('UPDATE campaign_analytics SET total_clicks = total_clicks + 1, unique_visitors = unique_visitors + ?, updated_at = CURRENT_TIMESTAMP WHERE campaign_id = ?')
        .run(isUnique && !isBot ? 1 : 0, link.campaign_id);
    }

    const dest = new URL(link.target_url || 'https://townsidecafe.in/app/');
    dest.searchParams.set('ref', link.ref_code);
    res.redirect(dest.toString());
    return true;
  }

  function reverseOrderRedemption(cafeId, orderId, reason) {
    try {
      const red = db.prepare('SELECT * FROM reward_redemptions WHERE order_id = ? AND cafe_id = ? ORDER BY id DESC LIMIT 1').get(orderId, cafeId);
      if (!red || red.status === 'released' || red.status === 'reversed') return null;
      const reverseTx = db.transaction(() => {
        const wallet = db.prepare('SELECT * FROM reward_wallets WHERE id = ?').get(red.wallet_id);
        const wasConsumed = red.status === 'consumed';
        if (red.points_reserved > 0 && wallet) {
          if (wasConsumed) {
            db.prepare('UPDATE reward_wallets SET available_points = available_points + ?, redeemed_points = MAX(0, redeemed_points - ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
              .run(red.points_reserved, red.points_reserved, wallet.id);
            const newBal = wallet.available_points + red.points_reserved;
            db.prepare('UPDATE customers SET loyalty_points = ? WHERE id = ?').run(newBal, red.customer_id);
            db.prepare(`
              INSERT INTO reward_transactions (uuid, cafe_id, wallet_id, customer_id, tx_type, points_delta, balance_after, reference_type, reference_id, idempotency_key, note)
              VALUES (?, ?, ?, ?, 'reverse_refund', ?, ?, 'redemption', ?, ?, ?)
            `).run(genUuid(), cafeId, wallet.id, red.customer_id, red.points_reserved, newBal, red.uuid, `reverse-${red.uuid}`, reason || 'Order cancelled/refunded');
          } else {
            db.prepare('UPDATE reward_wallets SET available_points = available_points + ?, reserved_points = MAX(0, reserved_points - ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?')
              .run(red.points_reserved, red.points_reserved, wallet.id);
          }
        }
        if (red.coupon_code) {
          db.prepare("UPDATE reward_coupons SET status = 'active' WHERE code = ? AND cafe_id = ?").run(red.coupon_code, cafeId);
        }
        const finalStatus = wasConsumed ? 'reversed' : 'released';
        db.prepare('UPDATE reward_redemptions SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(finalStatus, red.id);
        return { status: finalStatus, points_restored: red.points_reserved };
      });
      return reverseTx();
    } catch (_) {
      return null;
    }
  }

  function recordOrderConversion(cafeId, orderId) {
    try {
      const order = db.prepare('SELECT id, customer_phone, total, payment_status FROM orders WHERE id = ? AND cafe_id = ?').get(orderId, cafeId);
      if (!order || order.payment_status !== 'paid' || !order.customer_phone) return null;
      const phone = String(order.customer_phone).replace(/\D/g, '').slice(-10);
      if (phone.length < 10) return null;
      const cust = db.prepare('SELECT id FROM customers WHERE phone = ?').get(phone);
      if (!cust) return null;
      const attr = db.prepare("SELECT * FROM referral_attributions WHERE referred_customer_id = ? AND cafe_id = ? AND (expires_at IS NULL OR expires_at >= datetime('now')) ORDER BY id DESC LIMIT 1").get(cust.id, cafeId);
      if (!attr || attr.referrer_customer_id === cust.id) return null;
      const existing = db.prepare('SELECT id FROM referral_conversions WHERE order_id = ?').get(orderId);
      if (existing) return null;

      const orderPaise = Math.round(Number(order.total || 0) * 100);
      db.prepare(`
        INSERT INTO referral_conversions (cafe_id, attribution_id, referral_link_id, referrer_customer_id, referred_customer_id, order_id, order_total_paise, reward_points, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'verified')
      `).run(cafeId, attr.id, attr.referral_link_id, attr.referrer_customer_id, cust.id, orderId, orderPaise);
      const link = db.prepare('SELECT campaign_id FROM referral_links WHERE id = ?').get(attr.referral_link_id);
      if (link && link.campaign_id) {
        db.prepare('UPDATE campaign_analytics SET verified_purchases = verified_purchases + 1, updated_at = CURRENT_TIMESTAMP WHERE campaign_id = ?').run(link.campaign_id);
      }
      return { converted: true, order_id: orderId };
    } catch (_) {
      return null;
    }
  }

  return { handleViralReferralRedirect, reverseOrderRedemption, recordOrderConversion };
}

module.exports = { setupViralRoutes };
