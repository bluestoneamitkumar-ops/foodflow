/**
 * Townside Viral Rewards — Additive SQLite Migrations
 * Preserves all existing POS tables, uses INTEGER PKs & INTEGER points/paise,
 * foreign keys, unique constraints, and append-only reward ledger.
 */

function runViralMigrations(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT UNIQUE NOT NULL,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      title TEXT NOT NULL,
      slug TEXT NOT NULL,
      description TEXT,
      platform TEXT NOT NULL DEFAULT 'instagram',
      reward_points INTEGER NOT NULL DEFAULT 50,
      budget_points INTEGER NOT NULL DEFAULT 10000,
      spent_points INTEGER NOT NULL DEFAULT 0,
      max_claims_per_customer INTEGER NOT NULL DEFAULT 2,
      attribution_days INTEGER NOT NULL DEFAULT 7,
      mention_handle TEXT DEFAULT '@townsidecafe',
      default_caption TEXT,
      default_hashtags TEXT DEFAULT '#TownsideCafe #PathankotFood #PureVeg',
      target_url TEXT DEFAULT 'https://townsidecafe.in/app/',
      status TEXT NOT NULL DEFAULT 'active',
      starts_at TEXT,
      ends_at TEXT,
      created_by INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(cafe_id, slug)
    );

    CREATE TABLE IF NOT EXISTS campaign_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL,
      asset_type TEXT NOT NULL DEFAULT 'poster',
      asset_url TEXT NOT NULL,
      caption TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS campaign_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL,
      rule_type TEXT NOT NULL,
      rule_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS campaign_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL,
      action_type TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 50,
      coupon_discount_pct INTEGER NOT NULL DEFAULT 0,
      coupon_flat_paise INTEGER NOT NULL DEFAULT 0,
      min_order_paise INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS campaign_limits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL UNIQUE,
      daily_cap INTEGER NOT NULL DEFAULT 50,
      per_customer_cap INTEGER NOT NULL DEFAULT 2,
      min_account_age_hours INTEGER NOT NULL DEFAULT 0,
      require_proof INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS referral_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT UNIQUE NOT NULL,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      customer_id INTEGER NOT NULL,
      campaign_id INTEGER,
      ref_code TEXT UNIQUE NOT NULL,
      platform TEXT NOT NULL DEFAULT 'instagram',
      target_url TEXT NOT NULL DEFAULT 'https://townsidecafe.in/app/',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS referral_visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visitor_token TEXT UNIQUE NOT NULL,
      first_ip TEXT,
      user_agent_hash TEXT,
      device_fingerprint TEXT,
      first_seen_at TEXT DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS referral_clicks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      referral_link_id INTEGER NOT NULL,
      visitor_id INTEGER,
      visitor_token TEXT,
      ip_address TEXT,
      user_agent TEXT,
      referer TEXT,
      is_unique INTEGER NOT NULL DEFAULT 1,
      is_suspicious INTEGER NOT NULL DEFAULT 0,
      fraud_reason TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (referral_link_id) REFERENCES referral_links(id) ON DELETE CASCADE,
      FOREIGN KEY (visitor_id) REFERENCES referral_visits(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS referral_attributions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      referral_link_id INTEGER NOT NULL,
      referrer_customer_id INTEGER NOT NULL,
      referred_customer_id INTEGER NOT NULL,
      campaign_id INTEGER,
      attribution_type TEXT NOT NULL DEFAULT 'registration',
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(referred_customer_id, cafe_id),
      FOREIGN KEY (referral_link_id) REFERENCES referral_links(id) ON DELETE CASCADE,
      FOREIGN KEY (referrer_customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      FOREIGN KEY (referred_customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS referral_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      attribution_id INTEGER NOT NULL,
      referral_link_id INTEGER NOT NULL,
      referrer_customer_id INTEGER NOT NULL,
      referred_customer_id INTEGER NOT NULL,
      order_id INTEGER,
      order_total_paise INTEGER NOT NULL DEFAULT 0,
      reward_points INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(order_id),
      FOREIGN KEY (attribution_id) REFERENCES referral_attributions(id) ON DELETE CASCADE,
      FOREIGN KEY (referral_link_id) REFERENCES referral_links(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS share_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT UNIQUE NOT NULL,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      customer_id INTEGER NOT NULL,
      campaign_id INTEGER NOT NULL,
      referral_link_id INTEGER,
      platform TEXT NOT NULL DEFAULT 'instagram',
      share_type TEXT NOT NULL DEFAULT 'story',
      post_url TEXT,
      caption_used TEXT,
      ocr_text TEXT,
      risk_score INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending',
      verification_reason TEXT,
      reviewed_by INTEGER,
      reviewed_at TEXT,
      reward_points_awarded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE,
      FOREIGN KEY (referral_link_id) REFERENCES referral_links(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS submission_proofs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
      file_size_bytes INTEGER NOT NULL DEFAULT 0,
      ocr_extracted TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(sha256_hash),
      FOREIGN KEY (submission_id) REFERENCES share_submissions(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS verification_checks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL,
      check_name TEXT NOT NULL,
      passed INTEGER NOT NULL DEFAULT 0,
      score_delta INTEGER NOT NULL DEFAULT 0,
      details TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (submission_id) REFERENCES share_submissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS verification_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      submission_id INTEGER NOT NULL,
      actor_id INTEGER,
      actor_role TEXT,
      action TEXT NOT NULL,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (submission_id) REFERENCES share_submissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS fraud_flags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      customer_id INTEGER,
      flag_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'medium',
      risk_score INTEGER NOT NULL DEFAULT 25,
      details TEXT,
      resolved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS reward_wallets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      customer_id INTEGER NOT NULL,
      available_points INTEGER NOT NULL DEFAULT 0 CHECK (available_points >= 0),
      reserved_points INTEGER NOT NULL DEFAULT 0 CHECK (reserved_points >= 0),
      earned_points INTEGER NOT NULL DEFAULT 0 CHECK (earned_points >= 0),
      redeemed_points INTEGER NOT NULL DEFAULT 0 CHECK (redeemed_points >= 0),
      tier_level TEXT NOT NULL DEFAULT 'Bronze',
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(cafe_id, customer_id),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reward_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT UNIQUE NOT NULL,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      wallet_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      tx_type TEXT NOT NULL,
      points_delta INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      reference_type TEXT,
      reference_id TEXT,
      idempotency_key TEXT UNIQUE,
      note TEXT,
      actor_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (wallet_id) REFERENCES reward_wallets(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reward_coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      customer_id INTEGER NOT NULL,
      campaign_id INTEGER,
      code TEXT UNIQUE NOT NULL,
      discount_type TEXT NOT NULL DEFAULT 'points_value',
      discount_value INTEGER NOT NULL DEFAULT 50,
      points_cost INTEGER NOT NULL DEFAULT 0,
      min_order_paise INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      expires_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reward_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT UNIQUE NOT NULL,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      customer_id INTEGER NOT NULL,
      wallet_id INTEGER NOT NULL,
      order_id INTEGER,
      coupon_code TEXT,
      points_reserved INTEGER NOT NULL DEFAULT 0,
      discount_paise INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'reserved',
      idempotency_key TEXT UNIQUE NOT NULL,
      cashier_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      FOREIGN KEY (wallet_id) REFERENCES reward_wallets(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS campaign_analytics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL UNIQUE,
      total_clicks INTEGER NOT NULL DEFAULT 0,
      unique_visitors INTEGER NOT NULL DEFAULT 0,
      total_submissions INTEGER NOT NULL DEFAULT 0,
      approved_submissions INTEGER NOT NULL DEFAULT 0,
      rejected_submissions INTEGER NOT NULL DEFAULT 0,
      conversions INTEGER NOT NULL DEFAULT 0,
      revenue_paise INTEGER NOT NULL DEFAULT 0,
      points_issued INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cafe_id TEXT NOT NULL DEFAULT 'townside',
      actor_id INTEGER,
      actor_role TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      metadata_json TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idem_key TEXT UNIQUE NOT NULL,
      scope TEXT NOT NULL,
      response_status INTEGER NOT NULL DEFAULT 200,
      response_body TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS outbox_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      event_id TEXT UNIQUE,
      signature_valid INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      processed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_campaigns_cafe_status ON campaigns(cafe_id, status);
    CREATE INDEX IF NOT EXISTS idx_ref_links_code ON referral_links(ref_code);
    CREATE INDEX IF NOT EXISTS idx_ref_links_cust ON referral_links(customer_id);
    CREATE INDEX IF NOT EXISTS idx_ref_clicks_link_ip ON referral_clicks(referral_link_id, ip_address);
    CREATE INDEX IF NOT EXISTS idx_submissions_cust_camp ON share_submissions(customer_id, campaign_id);
    CREATE INDEX IF NOT EXISTS idx_submissions_status ON share_submissions(cafe_id, status);
    CREATE INDEX IF NOT EXISTS idx_proofs_sha ON submission_proofs(sha256_hash);
    CREATE INDEX IF NOT EXISTS idx_wallet_cust ON reward_wallets(cafe_id, customer_id);
    CREATE INDEX IF NOT EXISTS idx_rtx_wallet ON reward_transactions(wallet_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_redemptions_order ON reward_redemptions(order_id);
  `);

  // Seed default active campaigns if none exist yet
  const count = db.prepare('SELECT COUNT(*) as c FROM campaigns').get()?.c || 0;
  if (count === 0) {
    const ins = db.prepare(`
      INSERT INTO campaigns (uuid, cafe_id, title, slug, description, platform, reward_points, budget_points, max_claims_per_customer, mention_handle, default_caption, default_hashtags, target_url, status, starts_at, ends_at)
      VALUES (?, 'townside', ?, ?, ?, ?, ?, ?, ?, '@townsidecafe', ?, ?, 'https://townsidecafe.in/app/', 'active', datetime('now','-1 day'), datetime('now','+60 days'))
    `);
    const c1 = ins.run(
      'camp-insta-story-01',
      'Instagram Story Shoutout',
      'insta-story-shoutout',
      'Post a story enjoying your Townside Cafe meal, tag @townsidecafe, and upload screenshot proof to earn 100 Reward Points (₹100 value).',
      'instagram',
      100,
      50000,
      2,
      'Chilling at @townsidecafe Pathankot! Best Pure Veg Pizza & Shakes in town!',
      '#TownsideCafe #PathankotFood #PureVeg #CafeVibes'
    );
    const c2 = ins.run(
      'camp-reel-referral-02',
      'Reel & Friend Referral Bonus',
      'reel-friend-referral',
      'Share our signature Reel with your unique referral link. Earn 150 Points when a friend places their first verified order!',
      'instagram',
      150,
      75000,
      5,
      'Try @townsidecafe — order with my link for instant perks!',
      '#TownsideEats #Pathankot #FoodReels'
    );
    db.prepare('INSERT OR IGNORE INTO campaign_limits (campaign_id, daily_cap, per_customer_cap, require_proof) VALUES (?, 100, 2, 1)').run(c1.lastInsertRowid);
    db.prepare('INSERT OR IGNORE INTO campaign_limits (campaign_id, daily_cap, per_customer_cap, require_proof) VALUES (?, 100, 5, 1)').run(c2.lastInsertRowid);
    db.prepare('INSERT OR IGNORE INTO campaign_analytics (campaign_id) VALUES (?)').run(c1.lastInsertRowid);
    db.prepare('INSERT OR IGNORE INTO campaign_analytics (campaign_id) VALUES (?)').run(c2.lastInsertRowid);
  }
}

function rollbackViralMigrations(db) {
  const tables = [
    'webhook_events', 'outbox_events', 'idempotency_keys', 'audit_logs',
    'campaign_analytics', 'reward_redemptions', 'reward_coupons',
    'reward_transactions', 'reward_wallets', 'fraud_flags',
    'verification_events', 'verification_checks', 'submission_proofs',
    'share_submissions', 'referral_conversions', 'referral_attributions',
    'referral_clicks', 'referral_visits', 'referral_links',
    'campaign_limits', 'campaign_rewards', 'campaign_rules',
    'campaign_assets', 'campaigns'
  ];
  for (const t of tables) {
    db.exec(`DROP TABLE IF EXISTS ${t};`);
  }
}

module.exports = { runViralMigrations, rollbackViralMigrations };
