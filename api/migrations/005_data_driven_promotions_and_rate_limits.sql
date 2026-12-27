ALTER TABLE sections
  ADD COLUMN IF NOT EXISTS early_bird_rate_bps INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sections_early_bird_rate_bps_range'
  ) THEN
    ALTER TABLE sections
      ADD CONSTRAINT sections_early_bird_rate_bps_range
      CHECK (early_bird_rate_bps BETWEEN 0 AND 10000);
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS event_promotions (
  event_id TEXT NOT NULL REFERENCES events(id),
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('EARLY_BIRD', 'GROUP', 'COUPON')),
  rate_bps INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  minimum_seats INTEGER NOT NULL DEFAULT 1 CHECK (minimum_seats >= 1),
  minimum_subtotal_poisha BIGINT NOT NULL DEFAULT 0 CHECK (minimum_subtotal_poisha >= 0),
  cap_poisha BIGINT CHECK (cap_poisha IS NULL OR cap_poisha >= 0),
  discount_name TEXT,
  PRIMARY KEY (event_id, code)
);

CREATE TABLE IF NOT EXISTS hold_rate_limits (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0)
);

CREATE INDEX IF NOT EXISTS bookings_event_created_cursor
  ON bookings(event_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS bookings_event_status_created_cursor
  ON bookings(event_id, status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS bookings_event_paid_cursor
  ON bookings(event_id, paid_at, id) WHERE paid_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS bookings_event_paid_report
  ON bookings(event_id, paid_at) INCLUDE (payable_poisha) WHERE paid_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS seats_section_status_report
  ON seats(section_id, status);
CREATE INDEX IF NOT EXISTS fake_refunds_booking_created
  ON fake_refunds(booking_id, created_at);

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS users_email_trigram
  ON users USING GIN (email gin_trgm_ops);
