import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool } from "./db.js";
import { serverNow } from "./time.js";
import { captureHoldPricing } from "./pricing-config.js";
import { expireHolds, lockEvent } from "./reservations.js";
import { findWaitlistSeats, type SeatState } from "./seat-rules.js";

const CLAIM_WINDOW_MS = 8 * 60 * 1000;

/** Caller holds the event lock. Give waiting customers first access before new holds. */
export async function offerWaitlist(client: PoolClient, eventId: string, now = serverNow()) {
  const queues = await client.query("SELECT DISTINCT section_id FROM waitlist_entries WHERE event_id=$1 AND status='WAITING' ORDER BY section_id", [eventId]);
  if (!queues.rowCount) return 0;
  const event = (await client.query("SELECT max_seats_per_booking FROM events WHERE id=$1", [eventId])).rows[0];
  if (!event) return 0;
  let offeredCount = 0;
  for (const queue of queues.rows) {
    const entry = (await client.query(`
      SELECT id,user_id,seat_count FROM waitlist_entries
      WHERE event_id=$1 AND section_id=$2 AND status='WAITING'
      ORDER BY created_at,id LIMIT 1 FOR UPDATE
    `, [eventId,queue.section_id])).rows[0];
    if (!entry) continue;
    const all = await client.query<SeatState & {section_id: string}>(
      "SELECT id,row_label,number,status,section_id FROM seats WHERE event_id=$1 ORDER BY row_label,number", [eventId]);
    const sectionIds = new Set(all.rows.filter(seat => seat.section_id === queue.section_id).map(seat => seat.id));
    const seatIds = findWaitlistSeats(all.rows, sectionIds, entry.seat_count, event.max_seats_per_booking);
    if (!seatIds) continue;
    const holdId = randomUUID();
    const snapshot = await captureHoldPricing(client,eventId,seatIds);
    const expiresAt = new Date(now.getTime() + CLAIM_WINDOW_MS);
    await client.query(
      "INSERT INTO holds(id,event_id,user_id,idempotency_key,created_at,expires_at,status,requested_seat_ids,pricing_snapshot) VALUES($1,$2,$3,$4,$5,$6,'HELD',$7,$8::jsonb)",
      [holdId, eventId, entry.user_id, `waitlist:${entry.id}`, now, expiresAt, [...seatIds].sort(), JSON.stringify(snapshot)]);
    await client.query("INSERT INTO hold_seats(hold_id,seat_id) SELECT $1,unnest($2::text[])", [holdId,seatIds]);
    await client.query("UPDATE seats SET status='HELD' WHERE id=ANY($1::text[])", [seatIds]);
    await client.query("UPDATE waitlist_entries SET status='OFFERED',offered_at=$2,offer_expires_at=$3,hold_id=$4 WHERE id=$1", [entry.id,now,expiresAt,holdId]);
    await client.query("INSERT INTO notifications(id,user_id,kind,payload) VALUES($1,$2,'WAITLIST_OFFER',$3::jsonb)",
      [randomUUID(),entry.user_id,JSON.stringify({waitlistId:entry.id,holdId,seats:seatIds,expiresAt:expiresAt.toISOString()})]);
    offeredCount++;
  }
  return offeredCount;
}

export async function sweepWaitlist() {
  const now = serverNow();
  await pool.query("DELETE FROM auth_sessions WHERE expires_at<=$1", [now]);
  const events = await pool.query<{event_id:string}>(`
    SELECT event_id FROM holds WHERE status='HELD' AND expires_at<=$1
    UNION SELECT event_id FROM waitlist_entries WHERE status='WAITING'
    ORDER BY event_id
  `, [now]);
  let offeredCount = 0;
  for (const {event_id} of events.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockEvent(client, event_id);
      await expireHolds(client, event_id, now);
      offeredCount += await offerWaitlist(client, event_id, now);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  return { offeredCount };
}
