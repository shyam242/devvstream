import { randomUUID } from "node:crypto";
import { pool } from "./db.js";
import { signPaymentWebhook } from "./fake-payment.js";
import { serverNow } from "./time.js";

type Delivery = {
  id: string;
  event_id: string;
  event_type: string;
  payment_ref: string;
  amount_bdt: string;
  attempt_count: number;
};

export async function deliverPaymentWebhooks() {
  const client = await pool.connect();
  const now = serverNow();
  let deliveries: Delivery[];
  try {
    await client.query("BEGIN");
    await client.query(`
      UPDATE payment_delivery_outbox
      SET status=CASE WHEN attempt_count>=5 THEN 'FAILED' ELSE 'QUEUED' END,
          lease_until=NULL,
          last_error=COALESCE(last_error,'Delivery worker lease expired')
      WHERE status='DELIVERING' AND lease_until<=$1
    `, [now]);
    const due = await client.query(`
      SELECT id,event_id,event_type,payment_ref,amount_bdt,attempt_count
      FROM payment_delivery_outbox
      WHERE status='QUEUED' AND available_at<=$1 AND attempt_count<5
      ORDER BY available_at,id
      LIMIT 25
      FOR UPDATE SKIP LOCKED
    `, [now]);
    deliveries = due.rows;
    for (const delivery of deliveries) {
      await client.query(`
        UPDATE payment_delivery_outbox
        SET status='DELIVERING',attempt_count=attempt_count+1,
            lease_until=$2,last_error=NULL
        WHERE id=$1
      `, [delivery.id, new Date(now.getTime() + 30_000)]);
      delivery.attempt_count += 1;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  await Promise.all(deliveries.map(async delivery => {
    try {
      const secret = process.env.FAKE_PAYMENT_WEBHOOK_SECRET;
      if (!secret) throw new Error("FAKE_PAYMENT_WEBHOOK_SECRET is required");
      const rawBody = JSON.stringify({
        event_id: delivery.event_id,
        type: delivery.event_type,
        payment_ref: delivery.payment_ref,
        amount: Number(delivery.amount_bdt)
      });
      const timestamp = String(Math.floor(serverNow().getTime() / 1000));
      const response = await fetch(
        process.env.PAYMENT_WEBHOOK_URL || "http://localhost:4000/webhooks/payment",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Timestamp": timestamp,
            "X-Signature": signPaymentWebhook(secret, timestamp, rawBody)
          },
          body: rawBody,
          signal: AbortSignal.timeout(10_000)
        }
      );
      const responseBody = (await response.text()).slice(0, 500);
      if (!response.ok) {
        throw new Error(`Webhook returned ${response.status}: ${responseBody}`);
      }
      await pool.query(`
        UPDATE payment_delivery_outbox
        SET status='DELIVERED',lease_until=NULL,delivered_at=$2,last_error=NULL
        WHERE id=$1 AND status='DELIVERING'
      `, [delivery.id, serverNow()]);
    } catch (error) {
      const attempts = delivery.attempt_count;
      const retryDelayMs = 1000 * (2 ** (attempts - 1));
      await pool.query(`
        UPDATE payment_delivery_outbox
        SET status=$2,lease_until=NULL,last_error=$3,
            available_at=$4
        WHERE id=$1 AND status='DELIVERING'
      `, [
        delivery.id,
        attempts >= 5 ? "FAILED" : "QUEUED",
        error instanceof Error ? error.message : "Webhook delivery failed",
        new Date(serverNow().getTime() + retryDelayMs)
      ]);
      console.error(`Fake payment webhook delivery ${delivery.id} failed (attempt ${attempts}/5):`, error);
    }
  }));
  return deliveries.length;
}

export async function processTicketOutbox() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const pending = await client.query(`
      SELECT o.booking_id,b.status
      FROM ticket_outbox o JOIN bookings b ON b.id=o.booking_id
      WHERE o.completed_at IS NULL
      ORDER BY o.created_at,o.booking_id
      LIMIT 25
      FOR UPDATE OF o,b SKIP LOCKED
    `);
    for (const item of pending.rows) {
      if (item.status !== "PAID" && item.status !== "CANCELLED") {
        throw new Error(`Ticket outbox booking ${item.booking_id} is not paid`);
      }
      const seats = await client.query(
        "SELECT seat_id FROM booking_seats WHERE booking_id=$1 AND cancelled_at IS NULL",
        [item.booking_id]
      );
      for (const seat of seats.rows) {
        await client.query(
          "INSERT INTO tickets(id,booking_id,seat_id) VALUES($1,$2,$3) ON CONFLICT(booking_id,seat_id) DO NOTHING",
          [randomUUID(), item.booking_id, seat.seat_id]
        );
      }
      await client.query(
        "UPDATE ticket_outbox SET completed_at=$2 WHERE booking_id=$1",
        [item.booking_id, serverNow()]
      );
    }
    await client.query("COMMIT");
    return pending.rows.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
