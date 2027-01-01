CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO app_meta(key,value) VALUES ('branch_city','Bengaluru') ON CONFLICT (key) DO NOTHING;
INSERT INTO app_meta(key,value) VALUES ('branch_name','Franchise Branch') ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS employees (
  id BIGSERIAL PRIMARY KEY,
  employee_code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_email ON employees(lower(email)) WHERE email <> '';

CREATE TABLE IF NOT EXISTS shipments (
  id BIGSERIAL PRIMARY KEY,
  tracking_id TEXT UNIQUE NOT NULL,
  sender TEXT NOT NULL,
  sender_phone TEXT NOT NULL,
  recipient TEXT NOT NULL,
  recipient_phone TEXT NOT NULL,
  destination TEXT NOT NULL,
  weight DOUBLE PRECISION NOT NULL,
  service TEXT NOT NULL,
  amount DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('Booked','In transit','Out for delivery','Delivered','Delivery failed','Returned to origin','Exception')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'Outgoing' CHECK(direction IN ('Incoming','Outgoing')),
  origin TEXT NOT NULL DEFAULT 'Bengaluru',
  destination_pincode TEXT NOT NULL DEFAULT '',
  assigned_employee_id BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  delivery_attempts INTEGER NOT NULL DEFAULT 0,
  delivery_note TEXT NOT NULL DEFAULT '',
  delivered_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_shipments_created ON shipments(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_assigned ON shipments(assigned_employee_id);

CREATE TABLE IF NOT EXISTS shipment_events (
  id BIGSERIAL PRIMARY KEY,
  tracking_id TEXT NOT NULL REFERENCES shipments(tracking_id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  event_type TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  employee_id BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  occurred_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_tracking ON shipment_events(tracking_id,occurred_at,id);

CREATE TABLE IF NOT EXISTS complaints (
  id BIGSERIAL PRIMARY KEY,
  tracking_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  contact TEXT NOT NULL,
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open','In review','Resolved')),
  assigned_employee_id BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  internal_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status,created_at);

CREATE TABLE IF NOT EXISTS owner_notifications (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  employee_id BIGINT REFERENCES employees(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  read_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('owner','employee')),
  username TEXT NOT NULL,
  employee_id BIGINT REFERENCES employees(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON auth_sessions(expires_at);
