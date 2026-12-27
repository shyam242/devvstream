CREATE INDEX IF NOT EXISTS bookings_event_paid_report
  ON bookings(event_id, paid_at) INCLUDE (payable_poisha) WHERE paid_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS seats_section_status_report
  ON seats(section_id, status);
