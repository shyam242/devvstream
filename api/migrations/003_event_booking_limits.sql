ALTER TABLE events
  ADD COLUMN IF NOT EXISTS max_seats_per_booking INTEGER NOT NULL DEFAULT 6;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='events_max_seats_per_booking_positive'
  ) THEN
    ALTER TABLE events
      ADD CONSTRAINT events_max_seats_per_booking_positive
      CHECK (max_seats_per_booking BETWEEN 1 AND 100);
  END IF;
END
$$;
