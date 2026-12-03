-- =====================================================================
-- TOWNSIDE CAFE GLOBAL SAAS — 001 INITIAL POSTGRESQL SCHEMA + RLS
-- Target Engine: PostgreSQL 15+
-- Multi-Tenant Defense-in-Depth: cafe_id Foreign Keys + Row-Level Security
-- =====================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 1. Platform Tenants (Organizations / Restaurants) & Branches ──
CREATE TABLE IF NOT EXISTS cafes (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  tagline TEXT DEFAULT 'Crafted Dining Experience',
  food_type TEXT DEFAULT 'Multi-Cuisine',
  logo TEXT DEFAULT '/logo.png',
  currency TEXT DEFAULT '₹',
  currency_code TEXT DEFAULT 'INR',
  country_code TEXT DEFAULT 'IN',
  timezone TEXT DEFAULT 'Asia/Kolkata',
  locale TEXT DEFAULT 'en-IN',
  date_format TEXT DEFAULT 'DD/MM/YYYY',
  tax_system TEXT DEFAULT 'GST',
  tax_label TEXT DEFAULT 'GST',
  default_tax_rate NUMERIC(5,2) DEFAULT 5.00,
  language TEXT DEFAULT 'en',
  phone_country_code TEXT DEFAULT '+91',
  phone TEXT,
  email TEXT,
  address TEXT,
  city TEXT,
  custom_domain TEXT UNIQUE,
  manager_passcode TEXT DEFAULT '[HASHED]',
  manager_passcode_hash TEXT,
  theme_color TEXT DEFAULT '#10b981',
  status TEXT DEFAULT 'active',
  upi_id TEXT,
  upi_merchant_name TEXT,
  onboarding_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS branches (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  address TEXT DEFAULT '',
  city TEXT DEFAULT '',
  country TEXT DEFAULT 'IN',
  phone TEXT DEFAULT '',
  timezone TEXT DEFAULT 'Asia/Kolkata',
  currency_code TEXT DEFAULT 'INR',
  currency_symbol TEXT DEFAULT '₹',
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(cafe_id, name)
);
CREATE INDEX IF NOT EXISTS idx_pg_branches_cafe ON branches(cafe_id);

-- ── 2. Users, Sessions, Email Verification, Invites ──
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  phone TEXT,
  password TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  locale TEXT DEFAULT 'en-US',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_users_cafe ON users(cafe_id);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  id TEXT UNIQUE NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  user_id BIGINT,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  user_json JSONB NOT NULL,
  cafe_json JSONB,
  user_agent TEXT,
  ip TEXT,
  revoked_at BIGINT,
  last_seen_at BIGINT,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pg_auth_sessions_hash ON auth_sessions(token_hash);

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff_invitations (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'staff',
  token_hash TEXT UNIQUE NOT NULL,
  invited_by BIGINT,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at BIGINT NOT NULL,
  accepted_at BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 3. Commercial SaaS Plans, Subscriptions & Invoices ──
CREATE TABLE IF NOT EXISTS saas_plans (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  price_usd_monthly NUMERIC(10,2) NOT NULL DEFAULT 0,
  price_usd_annual NUMERIC(10,2) NOT NULL DEFAULT 0,
  price_inr_monthly NUMERIC(10,2) NOT NULL DEFAULT 0,
  price_inr_annual NUMERIC(10,2) NOT NULL DEFAULT 0,
  max_branches INT NOT NULL DEFAULT 1,
  max_staff INT NOT NULL DEFAULT 5,
  max_menu_items INT NOT NULL DEFAULT 100,
  features_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS tenant_subscriptions (
  cafe_id TEXT PRIMARY KEY REFERENCES cafes(id) ON DELETE CASCADE,
  plan_code TEXT NOT NULL REFERENCES saas_plans(code),
  status TEXT NOT NULL DEFAULT 'trialing',
  billing_cycle TEXT DEFAULT 'monthly',
  currency TEXT DEFAULT 'USD',
  trial_ends_at BIGINT,
  current_period_start BIGINT,
  current_period_end BIGINT,
  gateway_provider TEXT,
  gateway_customer_id TEXT,
  gateway_subscription_id TEXT,
  cancel_at_period_end BOOLEAN DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS billing_invoices (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  invoice_number TEXT UNIQUE NOT NULL,
  plan_code TEXT NOT NULL,
  billing_cycle TEXT DEFAULT 'monthly',
  amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  currency TEXT DEFAULT 'USD',
  status TEXT DEFAULT 'paid',
  provider TEXT,
  provider_ref TEXT,
  period_start TIMESTAMPTZ,
  period_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── 4. Tenant-Scoped Menu, Inventory, Orders, KDS, CRM, Expenses & Audit ──
CREATE TABLE IF NOT EXISTS categories (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  color TEXT DEFAULT '#f5c842',
  icon TEXT DEFAULT '🍽️',
  active INT DEFAULT 1,
  sort_order INT DEFAULT 0,
  show_on_menu INT DEFAULT 1,
  image TEXT,
  UNIQUE(cafe_id, slug)
);

CREATE TABLE IF NOT EXISTS subcategories (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  category_id BIGINT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  sort_order INT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS menu_items (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  category_id BIGINT REFERENCES categories(id) ON DELETE SET NULL,
  subcategory_id BIGINT REFERENCES subcategories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  description TEXT,
  price NUMERIC(10,2) NOT NULL DEFAULT 0,
  cost NUMERIC(10,2) NOT NULL DEFAULT 0,
  prep_time INT DEFAULT 10,
  veg INT DEFAULT 1,
  available INT DEFAULT 1,
  image TEXT,
  featured INT DEFAULT 0,
  sort_order INT DEFAULT 0,
  kitchen_display INT DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_items (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  unit TEXT DEFAULT 'pcs',
  current_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
  min_stock NUMERIC(12,3) NOT NULL DEFAULT 0,
  cost_per_unit NUMERIC(12,3) NOT NULL DEFAULT 0,
  supplier TEXT,
  supplier_id BIGINT,
  next_expiry_date DATE,
  active INT DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory_batches (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  inventory_item_id BIGINT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  batch_number TEXT NOT NULL,
  quantity NUMERIC(12,3) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(12,3) NOT NULL DEFAULT 0,
  expiry_date DATE,
  received_date DATE DEFAULT CURRENT_DATE,
  notes TEXT,
  status TEXT DEFAULT 'active',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS customers (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  pin_hash TEXT,
  loyalty_points NUMERIC(10,2) DEFAULT 0,
  total_orders INT DEFAULT 0,
  total_spent NUMERIC(12,2) DEFAULT 0,
  active INT DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cafe_id, phone)
);

CREATE TABLE IF NOT EXISTS tables (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  table_number TEXT NOT NULL,
  capacity INT DEFAULT 4,
  status TEXT DEFAULT 'free',
  current_order_id BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cafe_id, table_number)
);

CREATE TABLE IF NOT EXISTS staff (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  salary NUMERIC(10,2) DEFAULT 0,
  join_date TEXT,
  status TEXT DEFAULT 'active',
  address TEXT,
  aadhar TEXT,
  emergency_contact TEXT,
  passcode TEXT DEFAULT '[HASHED]',
  passcode_hash TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  client_order_uuid TEXT,
  order_number TEXT NOT NULL,
  type TEXT DEFAULT 'dine_in',
  table_id BIGINT REFERENCES tables(id) ON DELETE SET NULL,
  customer_name TEXT,
  customer_phone TEXT,
  customer_id BIGINT REFERENCES customers(id) ON DELETE SET NULL,
  subtotal NUMERIC(10,2) DEFAULT 0,
  tax NUMERIC(10,2) DEFAULT 0,
  discount NUMERIC(10,2) DEFAULT 0,
  total NUMERIC(10,2) DEFAULT 0,
  payment_status TEXT DEFAULT 'unpaid',
  payment_method TEXT,
  payment_details TEXT,
  amount_paid NUMERIC(10,2) DEFAULT 0,
  amount_due NUMERIC(10,2) DEFAULT 0,
  kitchen_status TEXT DEFAULT 'pending',
  estimated_prep_time INT DEFAULT 15,
  status TEXT DEFAULT 'active',
  staff_id BIGINT,
  notes TEXT,
  scheduled_for TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cafe_id, order_number),
  UNIQUE(cafe_id, client_order_uuid)
);
CREATE INDEX IF NOT EXISTS idx_pg_orders_cafe_created ON orders(cafe_id, created_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id BIGINT,
  name TEXT NOT NULL,
  qty NUMERIC(10,2) NOT NULL DEFAULT 1,
  unit_price NUMERIC(10,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(10,2) NOT NULL DEFAULT 0,
  kitchen_status TEXT DEFAULT 'pending',
  notes TEXT
);

CREATE TABLE IF NOT EXISTS payments (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  method TEXT NOT NULL,
  reference TEXT,
  notes TEXT,
  recorded_by BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS expenses (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  branch_id BIGINT REFERENCES branches(id) ON DELETE SET NULL,
  category_id BIGINT,
  title TEXT NOT NULL,
  amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  date TEXT NOT NULL,
  notes TEXT,
  status TEXT DEFAULT 'approved',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  actor_id TEXT,
  actor_name TEXT,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id TEXT,
  entity_name TEXT,
  old_values TEXT,
  new_values TEXT,
  changes_summary TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_audit_cafe ON audit_log(cafe_id, id DESC);

CREATE TABLE IF NOT EXISTS outbox_events (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS notification_logs (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  recipient TEXT NOT NULL,
  subject TEXT,
  body_preview TEXT,
  status TEXT NOT NULL,
  provider TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS daily_business_reports (
  id BIGSERIAL PRIMARY KEY,
  cafe_id TEXT NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  report_date DATE NOT NULL,
  summary_json JSONB NOT NULL,
  dispatched_channels TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cafe_id, report_date)
);

-- ── 5. Defense-in-Depth Row-Level Security (RLS) on Multi-Tenant Tables ──
DO $$
DECLARE tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'branches', 'users', 'categories', 'subcategories', 'menu_items',
    'inventory_items', 'inventory_batches', 'customers', 'tables', 'staff',
    'orders', 'order_items', 'payments', 'expenses', 'audit_log',
    'outbox_events', 'notification_logs', 'daily_business_reports', 'billing_invoices'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (current_setting(''app.current_cafe_id'', true) IS NULL OR current_setting(''app.current_cafe_id'', true) = '''' OR cafe_id = current_setting(''app.current_cafe_id'', true))',
      tbl
    );
  END LOOP;
END $$;

COMMIT;
