import { randomUUID } from "node:crypto";
import { pool } from "./db.js";
import { serverNow } from "./time.js";

const CLAIM_WINDOW_MS = 8 * 60 * 1000;

export async function sweepWaitlist() {
  const client = await pool.connect();
  let expiredCount = 0;
  let offeredCount = 0;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('waitlist-sweep'))");
    await client.query("DELETE FROM auth_sessions WHERE expires_at<=NOW()");

    const expiredOffers = await client.query(`
      SELECT w.id,w.user_id,w.hold_id
      FROM waitlist_entries w
      WHERE w.status='OFFERED' AND w.offer_expires_at<=NOW()
      FOR UPDATE SKIP LOCKED
    `);
    for (const entry of expiredOffers.rows) {
      if (entry.hold_id) {
        await client.query(`
          UPDATE seats SET status='AVAILABLE'
          WHERE id IN (SELECT seat_id FROM hold_seats WHERE hold_id=$1) AND status='HELD'
        `, [entry.hold_id]);
        await client.query("UPDATE holds SET status='EXPIRED' WHERE id=$1 AND status='HELD'", [entry.hold_id]);
        await client.query("DELETE FROM hold_seats WHERE hold_id=$1", [entry.hold_id]);
      }
      await client.query("UPDATE waitlist_entries SET status='EXPIRED' WHERE id=$1", [entry.id]);
      await client.query(
        "INSERT INTO notifications(id,user_id,kind,payload) VALUES($1,$2,'WAITLIST_EXPIRED',$3::jsonb)",
        [randomUUID(), entry.user_id, JSON.stringify({ waitlistId: entry.id })]
      );
      expiredCount++;
    }

    const expiredHolds = await client.query(`
      SELECT id FROM holds WHERE status='HELD' AND expires_at<=NOW()
      FOR UPDATE SKIP LOCKED
    `);
    for (const hold of expiredHolds.rows) {
      await client.query(`
        UPDATE seats SET status='AVAILABLE'
        WHERE id IN (SELECT seat_id FROM hold_seats WHERE hold_id=$1) AND status='HELD'
      `, [hold.id]);
      await client.query("UPDATE holds SET status='EXPIRED' WHERE id=$1", [hold.id]);
      await client.query("UPDATE bookings SET status='EXPIRED' WHERE hold_id=$1 AND status='PENDING'", [hold.id]);
      await client.query("UPDATE waitlist_entries SET status='EXPIRED' WHERE hold_id=$1 AND status='OFFERED'", [hold.id]);
      await client.query("DELETE FROM hold_seats WHERE hold_id=$1", [hold.id]);
    }

    const queues = await client.query(`
      SELECT DISTINCT event_id,section_id FROM waitlist_entries WHERE status='WAITING'
    `);
    for (const queue of queues.rows) {
      const next = await client.query(`
        SELECT id,user_id,seat_count FROM waitlist_entries
        WHERE event_id=$1 AND section_id=$2 AND status='WAITING'
        ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
      `, [queue.event_id, queue.section_id]);
      const entry = next.rows[0];
      if (!entry) continue;
      const available = await client.query(`
        SELECT id FROM seats
        WHERE event_id=$1 AND section_id=$2 AND status='AVAILABLE'
        ORDER BY row_label,number LIMIT $3 FOR UPDATE SKIP LOCKED
      `, [queue.event_id, queue.section_id, entry.seat_count]);
      if (available.rows.length < entry.seat_count) continue;

      const holdId = randomUUID();
      const createdAt = serverNow();
      const expiresAt = new Date(createdAt.getTime() + CLAIM_WINDOW_MS);
      await client.query(
        "INSERT INTO holds(id,event_id,user_id,idempotency_key,created_at,expires_at,status) VALUES($1,$2,$3,$4,$5,$6,'HELD')",
        [holdId, queue.event_id, entry.user_id, `waitlist:${entry.id}`, createdAt, expiresAt]
      );
      const seatIds = available.rows.map((seat: { id: string }) => seat.id);
      for (const seatId of seatIds) {
        await client.query("INSERT INTO hold_seats(hold_id,seat_id) VALUES($1,$2)", [holdId, seatId]);
      }
      await client.query("UPDATE seats SET status='HELD' WHERE id=ANY($1::text[])", [seatIds]);
      await client.query(
        "UPDATE waitlist_entries SET status='OFFERED',offered_at=$2,offer_expires_at=$3,hold_id=$4 WHERE id=$1",
        [entry.id, createdAt, expiresAt, holdId]
      );
      await client.query(
        "INSERT INTO notifications(id,user_id,kind,payload) VALUES($1,$2,'WAITLIST_OFFER',$3::jsonb)",
        [randomUUID(), entry.user_id, JSON.stringify({ waitlistId: entry.id, holdId, seats: seatIds, expiresAt: expiresAt.toISOString() })]
      );
      offeredCount++;
    }

    await client.query("COMMIT");
    return { expiredCount, offeredCount };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
