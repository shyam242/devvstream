ALTER TABLE holds ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
UPDATE holds
SET created_at = expires_at - INTERVAL '8 minutes'
WHERE created_at IS NULL;
ALTER TABLE holds ALTER COLUMN created_at SET DEFAULT NOW();
ALTER TABLE holds ALTER COLUMN created_at SET NOT NULL;

CREATE TABLE IF NOT EXISTS booking_status_history (
  id BIGSERIAL PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES bookings(id),
  from_status TEXT,
  to_status TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION enforce_booking_status_transition()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status IS NOT DISTINCT FROM NEW.status THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'PENDING' AND NEW.status IN ('PAID','FAILED','EXPIRED','REFUND_DUE'))
    OR (OLD.status = 'FAILED' AND NEW.status IN ('PAID','EXPIRED','REFUND_DUE'))
    OR (OLD.status = 'EXPIRED' AND NEW.status IN ('PAID','FAILED','REFUND_DUE'))
    OR (OLD.status = 'PAID' AND NEW.status = 'CANCELLED')
    OR (OLD.status = 'REFUND_DUE' AND NEW.status = 'REFUND_MARKED')
  ) THEN
    RAISE EXCEPTION 'Invalid booking status transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO booking_status_history(booking_id,from_status,to_status)
  VALUES(NEW.id,OLD.status,NEW.status);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION record_booking_initial_status()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO booking_status_history(booking_id,from_status,to_status)
  VALUES(NEW.id,NULL,NEW.status);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS bookings_status_transition ON bookings;
CREATE TRIGGER bookings_status_transition
  BEFORE UPDATE OF status ON bookings
  FOR EACH ROW EXECUTE FUNCTION enforce_booking_status_transition();

DROP TRIGGER IF EXISTS bookings_initial_status_history ON bookings;
CREATE TRIGGER bookings_initial_status_history
  AFTER INSERT ON bookings
  FOR EACH ROW EXECUTE FUNCTION record_booking_initial_status();

CREATE TABLE IF NOT EXISTS organizer_seat_changes (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events(id),
  seat_id TEXT NOT NULL REFERENCES seats(id),
  organizer_id TEXT NOT NULL REFERENCES users(id),
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION notify_seat_status_change()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM pg_notify(
      'seat_status_changed',
      json_build_object(
        'eventId', NEW.event_id,
        'changes', json_build_array(json_build_object('seatId', NEW.id, 'status', NEW.status))
      )::TEXT
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS seats_status_notify ON seats;
CREATE TRIGGER seats_status_notify
  AFTER UPDATE OF status ON seats
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION notify_seat_status_change();
