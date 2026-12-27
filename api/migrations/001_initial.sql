CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer','organizer')),
  name TEXT NOT NULL,
  password_hash TEXT
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
UPDATE users SET email='seed-customer@seed.invalid',name='Seed Customer'
  WHERE id='customer-1' AND password_hash IS NULL AND email<>'seed-customer@seed.invalid';
UPDATE users SET email='seed-organizer@seed.invalid',name='Seed Organizer'
  WHERE id='organizer-1' AND password_hash IS NULL AND email<>'seed-organizer@seed.invalid';

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  organizer_id TEXT NOT NULL REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS sections (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  name TEXT NOT NULL,
  price_poisha BIGINT NOT NULL,
  capacity INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS seats (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  section_id TEXT NOT NULL REFERENCES sections(id),
  row_label TEXT NOT NULL,
  number INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','HELD','SOLD')),
  UNIQUE(event_id,row_label,number)
);

CREATE INDEX IF NOT EXISTS seats_event_status ON seats(event_id,status,row_label,number);

CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'HELD',
  UNIQUE(event_id,user_id,idempotency_key)
);

CREATE TABLE IF NOT EXISTS hold_seats (
  hold_id TEXT NOT NULL REFERENCES holds(id) ON DELETE CASCADE,
  seat_id TEXT NOT NULL REFERENCES seats(id),
  PRIMARY KEY(hold_id,seat_id),
  UNIQUE(seat_id)
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  hold_id TEXT REFERENCES holds(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING','PAID','FAILED','EXPIRED','REFUND_DUE','REFUND_MARKED','CANCELLED')),
  payment_ref TEXT,
  payable_poisha BIGINT NOT NULL,
  gross_poisha BIGINT NOT NULL,
  early_bird_poisha BIGINT NOT NULL,
  subtotal_poisha BIGINT NOT NULL,
  discount_poisha BIGINT NOT NULL,
  discount_name TEXT,
  service_fee_poisha BIGINT NOT NULL,
  vat_poisha BIGINT NOT NULL,
  held_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS paypal_order_id TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS paypal_capture_id TEXT;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS paypal_approval_url TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_payment_ref ON bookings(payment_ref) WHERE payment_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_paypal_order_id ON bookings(paypal_order_id) WHERE paypal_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_paypal_capture_id ON bookings(paypal_capture_id) WHERE paypal_capture_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS booking_seats (
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  seat_id TEXT NOT NULL REFERENCES seats(id),
  net_price_poisha BIGINT NOT NULL,
  cancelled_at TIMESTAMPTZ,
  PRIMARY KEY(booking_id,seat_id),
  UNIQUE(seat_id)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  raw_body BYTEA NOT NULL,
  amount BIGINT,
  signature_valid BOOLEAN NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  seat_id TEXT NOT NULL REFERENCES seats(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(booking_id,seat_id)
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS auth_sessions_expiry ON auth_sessions(expires_at);

CREATE TABLE IF NOT EXISTS waitlist_entries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  section_id TEXT NOT NULL REFERENCES sections(id),
  seat_count INTEGER NOT NULL CHECK (seat_count BETWEEN 1 AND 6),
  status TEXT NOT NULL CHECK (status IN ('WAITING','OFFERED','CLAIMED','EXPIRED','CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  offered_at TIMESTAMPTZ,
  offer_expires_at TIMESTAMPTZ,
  hold_id TEXT REFERENCES holds(id)
);

CREATE INDEX IF NOT EXISTS waitlist_queue ON waitlist_entries(event_id,section_id,status,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_active_user
  ON waitlist_entries(event_id,user_id,section_id)
  WHERE status IN ('WAITING','OFFERED');

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS notifications_user_created ON notifications(user_id,created_at DESC);
