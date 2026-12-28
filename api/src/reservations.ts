import type { PoolClient } from "pg";
import { serverNow } from "./time.js";

/** Every operation that mutates inventory must acquire this lock before reading or writing seats. */
export async function lockEvent(client: PoolClient, eventId: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [eventId]);
}

/** Caller holds the event lock. Expiry is event-scoped, uses the injectable clock,
 * and updates all dependent records in the same transaction. */
export async function expireHolds(client: PoolClient, eventId: string, now = serverNow()) {
  const expired = await client.query<{id: string}>(`
    UPDATE holds SET status='EXPIRED'
    WHERE event_id=$1 AND status='HELD' AND expires_at <= $2
    RETURNING id
  `, [eventId, now]);
  const ids = expired.rows.map(row => row.id);
  if (!ids.length) return;
  await client.query(`
    UPDATE seats s SET status='AVAILABLE'
    FROM hold_seats hs
    WHERE hs.seat_id=s.id AND hs.hold_id=ANY($1::text[]) AND s.status='HELD'
  `, [ids]);
  await client.query("UPDATE bookings SET status='EXPIRED' WHERE hold_id=ANY($1::text[]) AND status='PENDING'", [ids]);
  await client.query(`
    INSERT INTO notifications(id,user_id,kind,payload)
    SELECT 'waitlist-expired:'||id,user_id,'WAITLIST_EXPIRED',jsonb_build_object('waitlistId',id)
    FROM waitlist_entries WHERE hold_id=ANY($1::text[]) AND status='OFFERED'
    ON CONFLICT(id) DO NOTHING
  `, [ids]);
  await client.query("UPDATE waitlist_entries SET status='EXPIRED' WHERE hold_id=ANY($1::text[]) AND status='OFFERED'", [ids]);
  await client.query("DELETE FROM hold_seats WHERE hold_id=ANY($1::text[])", [ids]);
}
