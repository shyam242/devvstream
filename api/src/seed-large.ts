import { pool } from "./db.js";

export async function seedLarge() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existing = await client.query(`
      SELECT
        (SELECT count(*) FROM seats WHERE event_id='bulk-event' AND id LIKE 'bulk-seat-%')::int AS seats,
        (SELECT count(*) FROM bookings WHERE event_id='bulk-event' AND id LIKE 'bulk-booking-%')::int AS bookings,
        (SELECT count(*) FROM booking_seats bs JOIN bookings b ON b.id=bs.booking_id
          WHERE b.event_id='bulk-event' AND b.id LIKE 'bulk-booking-%')::int AS booking_seats,
        (SELECT count(*) FROM tickets t JOIN bookings b ON b.id=t.booking_id
          WHERE b.event_id='bulk-event' AND b.id LIKE 'bulk-booking-%')::int AS tickets
    `);
    if (Object.values(existing.rows[0]).every(value => Number(value) >= 200_000)) {
      await client.query("COMMIT");
      console.log("The 200,000-booking fixture already exists; no changes were needed.");
      return;
    }
    await client.query(`
      INSERT INTO users(id,email,name,role,password_hash)
      VALUES('customer-1','seed-customer@seed.invalid','Seed Customer','customer',NULL)
      ON CONFLICT(id) DO NOTHING
    `);
    await client.query(`
      INSERT INTO users(id,email,name,role,password_hash)
      VALUES('bulk-organizer','bulk@example.invalid','Bulk Organizer','organizer',NULL)
      ON CONFLICT(id) DO NOTHING
    `);
    await client.query(`
      INSERT INTO events(id,name,starts_at,organizer_id)
      VALUES('bulk-event','Large Test Event','2028-01-15T13:00:00Z','bulk-organizer')
      ON CONFLICT(id) DO NOTHING
    `);
    await client.query(`
      INSERT INTO sections(id,event_id,name,price_poisha,capacity,early_bird_rate_bps)
      VALUES('bulk-vip','bulk-event','VIP',350000,200000,0)
      ON CONFLICT(id) DO UPDATE SET capacity=EXCLUDED.capacity
    `);
    await client.query(`
      INSERT INTO seats(id,event_id,section_id,row_label,number,status)
      SELECT 'bulk-seat-'||n,'bulk-event','bulk-vip','A',n,'SOLD'
      FROM generate_series(1,200000) AS n
      ON CONFLICT(id) DO NOTHING
    `);
    await client.query(`
      INSERT INTO bookings(
        id,event_id,user_id,status,payment_ref,payable_poisha,gross_poisha,
        early_bird_poisha,subtotal_poisha,discount_poisha,discount_name,
        service_fee_poisha,vat_poisha,held_at,expires_at,paid_at,created_at
      )
      SELECT 'bulk-booking-'||n,'bulk-event','customer-1','PAID',
        'BULK-PAY-'||n,376700,350000,0,350000,0,NULL,8750,17938,
        TIMESTAMPTZ '2026-01-01 00:00:00+00' + (n % 365) * INTERVAL '1 day',
        TIMESTAMPTZ '2026-01-01 00:08:00+00' + (n % 365) * INTERVAL '1 day',
        TIMESTAMPTZ '2026-01-01 00:00:00+00' + (n % 365) * INTERVAL '1 day',
        TIMESTAMPTZ '2026-01-01 00:00:00+00' + (n % 365) * INTERVAL '1 day'
      FROM generate_series(1,200000) AS n
      ON CONFLICT(id) DO NOTHING
    `);
    await client.query(`
      INSERT INTO booking_seats(booking_id,seat_id,net_price_poisha)
      SELECT 'bulk-booking-'||n,'bulk-seat-'||n,350000
      FROM generate_series(1,200000) AS n
      ON CONFLICT(booking_id,seat_id) DO NOTHING
    `);
    await client.query(`
      INSERT INTO tickets(id,booking_id,seat_id)
      SELECT 'bulk-ticket-'||n,'bulk-booking-'||n,'bulk-seat-'||n
      FROM generate_series(1,200000) AS n
      ON CONFLICT(id) DO NOTHING
    `);
    await client.query("COMMIT");
    console.log("Created or verified the bulk event with 200,000 paid bookings and ticketed seats.");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
