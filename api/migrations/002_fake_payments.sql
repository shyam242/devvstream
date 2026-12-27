ALTER TABLE bookings ADD COLUMN IF NOT EXISTS payment_error TEXT;

ALTER TABLE booking_seats DROP CONSTRAINT IF EXISTS booking_seats_seat_id_key;

CREATE TABLE IF NOT EXISTS fake_payment_submissions (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id),
  event_id TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL CHECK (action IN ('succeed','fail','duplicate','late')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payment_delivery_outbox (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  amount_bdt BIGINT NOT NULL,
  available_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','DELIVERING','DELIVERED','FAILED')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 5),
  lease_until TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  delivered_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS payment_delivery_outbox_due
  ON payment_delivery_outbox(status,available_at,id);

CREATE TABLE IF NOT EXISTS payment_webhook_receipts (
  id BIGSERIAL PRIMARY KEY,
  event_id TEXT,
  event_type TEXT,
  payment_ref TEXT,
  raw_body BYTEA NOT NULL,
  amount_bdt NUMERIC(20,2),
  timestamp_header TEXT,
  signature_valid BOOLEAN NOT NULL,
  result TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS payment_webhook_receipts_event
  ON payment_webhook_receipts(event_id,received_at);

CREATE TABLE IF NOT EXISTS processed_payment_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  payment_ref TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  result TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ticket_outbox (
  booking_id TEXT PRIMARY KEY REFERENCES bookings(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ticket_outbox_pending
  ON ticket_outbox(created_at) WHERE completed_at IS NULL;

CREATE TABLE IF NOT EXISTS fake_refunds (
  id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  amount_poisha BIGINT NOT NULL CHECK (amount_poisha >= 0),
  seats TEXT[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
