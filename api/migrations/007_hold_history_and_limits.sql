ALTER TABLE holds ADD COLUMN IF NOT EXISTS requested_seat_ids TEXT[];
UPDATE holds h SET requested_seat_ids=COALESCE(
  (SELECT array_agg(hs.seat_id ORDER BY hs.seat_id) FROM hold_seats hs WHERE hs.hold_id=h.id),
  (SELECT array_agg(DISTINCT bs.seat_id ORDER BY bs.seat_id) FROM bookings b
   JOIN booking_seats bs ON bs.booking_id=b.id WHERE b.hold_id=h.id),
  ARRAY[]::text[]
) WHERE requested_seat_ids IS NULL;
ALTER TABLE holds ALTER COLUMN requested_seat_ids SET DEFAULT ARRAY[]::text[];
ALTER TABLE holds ALTER COLUMN requested_seat_ids SET NOT NULL;
ALTER TABLE waitlist_entries DROP CONSTRAINT IF EXISTS waitlist_entries_seat_count_check;
ALTER TABLE waitlist_entries ADD CONSTRAINT waitlist_entries_seat_count_check CHECK (seat_count BETWEEN 1 AND 100);
CREATE INDEX IF NOT EXISTS holds_event_expiry ON holds(event_id,expires_at) WHERE status='HELD';
CREATE INDEX IF NOT EXISTS booking_seats_seat_lookup ON booking_seats(seat_id) WHERE cancelled_at IS NULL;
ALTER TABLE holds ADD COLUMN IF NOT EXISTS pricing_snapshot JSONB;
