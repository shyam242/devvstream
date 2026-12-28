import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { signPaymentWebhook } from "../src/fake-payment.js";

type TestSession = { cookie: string; csrfToken: string };
const integrationEnabled = Boolean(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL);

test("PostgreSQL concurrent hold and payment acceptance paths", { skip: !integrationEnabled }, async t => {
  process.env.FAKE_PAYMENT_ENABLED = "true";
  process.env.FAKE_PAYMENT_WEBHOOK_SECRET = "whsec_fullstack_test";
  if (process.env.TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  }
  const [{ httpServer }, { pool, migrate }, { hashSessionToken }, { processTicketOutbox }, { setServerNow }] = await Promise.all([
    import("../src/server.js"),
    import("../src/db.js"),
    import("../src/auth.js"),
    import("../src/payment-jobs.js"),
    import("../src/time.js")
  ]);
  await migrate();

  const eventId = `integration-${randomUUID()}`;
  const organizerId = `integration-organizer-${randomUUID()}`;
  const seatId = (row: string, number: number) => `${eventId}-${row}-${number}`;
  const server = httpServer;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const apiUrl = `http://127.0.0.1:${address.port}`;

  const sessionByUser = new Map<string, TestSession>();
  const makeSession = async (): Promise<TestSession> => {
    const userId = `integration-customer-${randomUUID()}`;
    await pool.query(
      "INSERT INTO users(id,email,name,role) VALUES($1,$2,'Integration Customer','customer')",
      [userId, `${userId}@example.invalid`]
    );
    const token = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(24).toString("base64url");
    await pool.query(
      "INSERT INTO auth_sessions(token_hash,csrf_token,user_id,expires_at) VALUES($1,$2,$3,NOW()+INTERVAL '1 hour')",
      [hashSessionToken(token), csrfToken, userId]
    );
    const session = { cookie: `concert_session=${token}`, csrfToken };
    sessionByUser.set(userId, session);
    return session;
  };
  const post = async (path: string, session: TestSession, body: unknown, key?: string) => {
    const response = await fetch(`${apiUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: session.cookie,
        "X-CSRF-Token": session.csrfToken,
        ...(key ? { "Idempotency-Key": key } : {})
      },
      body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const get = async (path: string, session: TestSession) => {
    const response = await fetch(`${apiUrl}${path}`, {
      headers: { Cookie: session.cookie }
    });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };

  let bookingId: string | null = null;
  try {
    await pool.query(
      "INSERT INTO users(id,email,name,role) VALUES($1,$2,'Integration Organizer','organizer')",
      [organizerId, `${organizerId}@example.invalid`]
    );
    await pool.query(
      "INSERT INTO events(id,name,starts_at,organizer_id,max_seats_per_booking) VALUES($1,'Integration Event','2030-01-15T13:00:00Z',$2,6)",
      [eventId, organizerId]
    );
    await pool.query(
      "INSERT INTO sections(id,event_id,name,price_poisha,capacity) VALUES($1,$2,'Integration',10000,21)",
      [`${eventId}-section`, eventId]
    );
    const seats: { id: string; row: string; number: number }[] = [];
    for (const [row, count] of [["C", 12], ["E", 5], ["R", 4]] as const) {
      for (let number = 1; number <= count; number++) {
        seats.push({ id: seatId(row, number), row, number });
      }
    }
    for (const seat of seats) {
      await pool.query(
        "INSERT INTO seats(id,event_id,section_id,row_label,number,status) VALUES($1,$2,$3,$4,$5,'AVAILABLE')",
        [seat.id, eventId, `${eventId}-section`, seat.row, seat.number]
      );
    }
    const users = await Promise.all(Array.from({ length: 92 }, () => makeSession()));
    const organizerToken = randomBytes(32).toString("base64url");
    const organizerCsrf = randomBytes(24).toString("base64url");
    await pool.query(
      "INSERT INTO auth_sessions(token_hash,csrf_token,user_id,expires_at) VALUES($1,$2,$3,NOW()+INTERVAL '1 hour')",
      [hashSessionToken(organizerToken), organizerCsrf, organizerId]
    );
    const organizerSession = {
      cookie: `concert_session=${organizerToken}`,
      csrfToken: organizerCsrf
    };

    await t.test("TC-05: 50 live hold requests have one winner and exact conflicts", async () => {
      const attempts = await Promise.all(users.slice(0, 50).map((session, index) =>
        post("/holds", session, { eventId, seats: [seatId("C", 1), seatId("C", 2)] }, `tc05-${index}`)
      ));
      assert.equal(attempts.filter(result => result.status === 201).length, 1);
      const conflicts = attempts.filter(result => result.status === 409);
      assert.equal(conflicts.length, 49);
      for (const conflict of conflicts) {
        assert.deepEqual(conflict.body.violations[0].seats, [seatId("C", 1), seatId("C", 2)]);
      }
      await pool.query("DELETE FROM hold_seats WHERE seat_id=ANY($1::text[])", [[seatId("C", 1), seatId("C", 2)]]);
      await pool.query("DELETE FROM holds WHERE event_id=$1", [eventId]);
      await pool.query("UPDATE seats SET status='AVAILABLE' WHERE id=ANY($1::text[])", [[seatId("C", 1), seatId("C", 2)]]);
    });

    await t.test("TC-06: opposite E-row holds cannot isolate E-3", async () => {
      for (let iteration = 0; iteration < 20; iteration++) {
        const [left, right] = users.slice(50 + iteration * 2, 52 + iteration * 2);
        const attempts = await Promise.all([
          post("/holds", left, { eventId, seats: [seatId("E", 1), seatId("E", 2)] }, `tc06-left-${iteration}`),
          post("/holds", right, { eventId, seats: [seatId("E", 4), seatId("E", 5)] }, `tc06-right-${iteration}`)
        ]);
        assert.equal(attempts.filter(result => result.status === 201).length, 1);
        const center = await pool.query("SELECT status FROM seats WHERE id=$1", [seatId("E", 3)]);
        assert.equal(center.rows[0].status, "AVAILABLE");
        const heldSeatIds = [seatId("E", 1), seatId("E", 2), seatId("E", 4), seatId("E", 5)];
        await pool.query("DELETE FROM hold_seats WHERE seat_id=ANY($1::text[])", [heldSeatIds]);
        await pool.query("DELETE FROM holds WHERE event_id=$1", [eventId]);
        await pool.query(
          "UPDATE seats SET status='AVAILABLE' WHERE id=ANY($1::text[])",
          [heldSeatIds]
        );
      }
    });

    await t.test("TC-07: overlapping reversed seat sets have one winner without deadlock", async () => {
      for (let iteration = 0; iteration < 20; iteration++) {
        const [first, second] = users.slice(iteration * 2, iteration * 2 + 2);
        const attempts = await Promise.all([
          post("/holds", first, { eventId, seats: [seatId("C", 1), seatId("C", 2), seatId("C", 3)] }, `tc07-a-${iteration}`),
          post("/holds", second, { eventId, seats: [seatId("C", 3), seatId("C", 2), seatId("C", 1)] }, `tc07-b-${iteration}`)
        ]);
        assert.equal(attempts.filter(result => result.status === 201).length, 1);
        assert.equal(attempts.filter(result => result.status === 409).length, 1);
        assert.equal(attempts.some(result => result.status === 500), false);
        const heldSeatIds = [seatId("C", 1), seatId("C", 2), seatId("C", 3)];
        await pool.query("DELETE FROM hold_seats WHERE seat_id=ANY($1::text[])", [heldSeatIds]);
        await pool.query("DELETE FROM holds WHERE event_id=$1", [eventId]);
        await pool.query("UPDATE seats SET status='AVAILABLE' WHERE id=ANY($1::text[])", [heldSeatIds]);
      }
    });

    await t.test("TC-14 and TC-15: exact expiry and same-key retry on real routes", async () => {
      const first = await makeSession();
      const second = await makeSession();
      const ids = [seatId("C",1),seatId("C",2)];
      const now = new Date();
      setServerNow(() => now);
      try {
        const requests = await Promise.all([
          post("/holds",first,{eventId,seats:ids},"same-key"),
          post("/holds",first,{eventId,seats:ids},"same-key")
        ]);
        assert.deepEqual(requests.map(r=>r.status).sort(),[200,201]);
        assert.deepEqual(requests[0].body,requests[1].body);
        assert.equal(Number((await pool.query("SELECT count(*) FROM holds WHERE event_id=$1 AND idempotency_key='same-key'",[eventId])).rows[0].count),1);
        const mismatch = await post("/holds",first,{eventId,seats:[seatId("C",3)]},"same-key");
        assert.equal(mismatch.status,409);
        setServerNow(()=>new Date(now.getTime()+480000));
        const released = await get(`/events/${eventId}/seats`,second);
        assert.ok(released.body.seats.filter((seat:{id:string;status:string})=>ids.includes(seat.id)).every((seat:{status:string})=>seat.status==="AVAILABLE"));
        assert.equal((await post("/holds",second,{eventId,seats:ids},"after-expiry")).status,201);
        const old = await post("/holds",first,{eventId,seats:ids},"same-key");
        assert.equal(old.status,200);
        assert.deepEqual(old.body,requests[0].body);
      } finally {
        setServerNow(()=>new Date());
        await pool.query("DELETE FROM holds WHERE event_id=$1",[eventId]);
        await pool.query("UPDATE seats SET status='AVAILABLE' WHERE event_id=$1",[eventId]);
      }
    });

    await t.test("rejected hold attempts count toward the account rate limit",async()=>{
      const session=await makeSession();
      const ids=Array.from({length:7},(_,i)=>seatId("C",i+1));
      for(let i=0;i<10;i++) assert.equal((await post("/holds",session,{eventId,seats:ids},`invalid-${i}`)).status,422);
      assert.equal((await post("/holds",session,{eventId,seats:ids},"invalid-eleventh")).status,429);
    });

    await t.test("hold rate limit: the eleventh new hold is rejected", async () => {
      const session = users[91];
      for (let attempt = 0; attempt < 10; attempt++) {
        const hold = await post(
          "/holds",
          session,
          { eventId, seats: [seatId("C", 6)] },
          `rate-limit-${attempt}`
        );
        assert.equal(hold.status, 201);
        await pool.query("DELETE FROM holds WHERE id=$1", [hold.body.holdId]);
        await pool.query("UPDATE seats SET status='AVAILABLE' WHERE id=$1", [seatId("C", 6)]);
      }
      const limited = await post(
        "/holds",
        session,
        { eventId, seats: [seatId("C", 6)] },
        "rate-limit-eleventh"
      );
      assert.equal(limited.status, 429);
      assert.ok(limited.body.retryAfterSeconds > 0);
    });

    await t.test("TC-16: three parallel signed deliveries pay once and issue one ticket", async () => {
      const session = users[90];
      const hold = await post("/holds", session, { eventId, seats: [seatId("R", 1)] }, "tc16-hold");
      assert.equal(hold.status, 201);
      const booking = await post("/bookings", session, { holdId: hold.body.holdId }, "tc16-booking");
      assert.equal(booking.status, 201);
      bookingId = booking.body.bookingId;
      const payment = await pool.query(
        "SELECT payment_ref,payable_poisha FROM bookings WHERE id=$1",
        [bookingId]
      );
      const event = {
        event_id: `tc16-${randomUUID()}`,
        type: "payment.succeeded",
        payment_ref: payment.rows[0].payment_ref,
        amount: Number(payment.rows[0].payable_poisha) / 100
      };
      const rawBody = JSON.stringify(event);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = signPaymentWebhook("whsec_fullstack_test", timestamp, rawBody);
      const deliveries = await Promise.all(Array.from({ length: 3 }, () =>
        fetch(`${apiUrl}/webhooks/payment`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Timestamp": timestamp,
            "X-Signature": signature
          },
          body: rawBody
        })
      ));
      assert.deepEqual(deliveries.map(delivery => delivery.status), [200, 200, 200]);
      await processTicketOutbox();
      await processTicketOutbox();
      const state = await pool.query(`
        SELECT b.status,count(DISTINCT t.id)::int AS tickets,
          count(DISTINCT r.id)::int AS receipts
        FROM bookings b
        JOIN booking_seats bs ON bs.booking_id=b.id
        LEFT JOIN tickets t ON t.booking_id=b.id
        LEFT JOIN payment_webhook_receipts r ON r.event_id=$2
        WHERE b.id=$1 GROUP BY b.status
      `, [bookingId, event.event_id]);
      assert.equal(state.rows[0].status, "PAID");
      assert.equal(state.rows[0].tickets, 1);
      assert.equal(state.rows[0].receipts, 3);
      const failedRaw = JSON.stringify({...event,event_id:`tc17-${randomUUID()}`,type:"payment.failed"});
      const failTs = String(Math.floor(Date.now()/1000));
      const failed = await fetch(`${apiUrl}/webhooks/payment`,{method:"POST",headers:{
        "Content-Type":"application/json","X-Timestamp":failTs,"X-Signature":signPaymentWebhook("whsec_fullstack_test",failTs,failedRaw)
      },body:failedRaw});
      assert.equal(failed.status,200);
      assert.equal((await pool.query("SELECT status FROM bookings WHERE id=$1",[bookingId])).rows[0].status,"PAID");
      assert.equal((await get(`/bookings/${bookingId}`,users[0])).status,404);
      assert.equal((await get(`/organizer/events/${eventId}/reports/daily`,users[0])).status,403);


      const todayInDhaka = new Date().toLocaleDateString("en-CA", {
        timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit"
      });
      const dayBefore = new Date(`${todayInDhaka}T00:00:00Z`);
      dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
      const dayAfter = new Date(`${todayInDhaka}T00:00:00Z`);
      dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
      const from = dayBefore.toISOString().slice(0, 10);
      const to = dayAfter.toISOString().slice(0, 10);
      const report = await get(
        `/organizer/events/${eventId}/reports/daily?from=${from}&to=${to}`,
        organizerSession
      );
      assert.equal(report.status, 200);
      assert.equal(report.body.days.length, 3);
      assert.equal(report.body.days.filter((day: { bookings: number }) => day.bookings === 0).length, 2);
    });
    await t.test("hold pricing remains fixed if section configuration changes",async()=>{
      const session=await makeSession();
      const hold=await post("/holds",session,{eventId,seats:[seatId("C",6)]},"snapshot");
      assert.equal(hold.status,201);
      try {
        const original=await post(`/holds/${hold.body.holdId}/price`,session,{});
        assert.equal(original.status,200);
        await pool.query("UPDATE sections SET price_poisha=20000 WHERE event_id=$1",[eventId]);
        const changed=await post(`/holds/${hold.body.holdId}/price`,session,{});
        assert.equal(changed.status,200);
        assert.deepEqual(changed.body,original.body);
      } finally {
        await pool.query("UPDATE sections SET price_poisha=10000 WHERE event_id=$1",[eventId]);
        await pool.query("DELETE FROM holds WHERE id=$1",[hold.body.holdId]);
        await pool.query("UPDATE seats SET status='AVAILABLE' WHERE id=$1",[seatId("C",6)]);
      }
    });

    await t.test("TC-18: late success cannot steal seats that were sold again", async () => {
      const first=await makeSession(), second=await makeSession();
      const ids=[seatId("C",1),seatId("C",2)];
      const now=new Date();
      setServerNow(()=>now);
      const pay=async (id:string) => {
        const booking=(await pool.query("SELECT payment_ref,payable_poisha FROM bookings WHERE id=$1",[id])).rows[0];
        const raw=JSON.stringify({event_id:randomUUID(),type:"payment.succeeded",payment_ref:booking.payment_ref,amount:Number(booking.payable_poisha)/100});
        const timestamp=String(Math.floor((now.getTime()+540000)/1000));
        const response=await fetch(`${apiUrl}/webhooks/payment`, {method:"POST",headers:{"Content-Type":"application/json","X-Timestamp":timestamp,"X-Signature":signPaymentWebhook("whsec_fullstack_test",timestamp,raw)},body:raw});
        assert.equal(response.status,200);
        return await response.json() as {status:string};
      };
      try {
        const h1=await post("/holds",first,{eventId,seats:ids},"late-first");
        assert.equal(h1.status,201);
        const b1=await post("/bookings",first,{holdId:h1.body.holdId});
        assert.equal(b1.status,201);
        setServerNow(()=>new Date(now.getTime()+540000));
        const h2=await post("/holds",second,{eventId,seats:ids},"late-second");
        assert.equal(h2.status,201);
        const b2=await post("/bookings",second,{holdId:h2.body.holdId});
        assert.equal(b2.status,201);
        assert.equal((await pay(b2.body.bookingId)).status,"PAID");
        assert.equal((await pay(b1.body.bookingId)).status,"REFUND_DUE");
        const state=await pool.query("SELECT status FROM seats WHERE id=ANY($1::text[])",[ids]);
        assert.ok(state.rows.every(row=>row.status==="SOLD"));
        assert.equal((await get(`/bookings/${b2.body.bookingId}`,second)).body.status,"PAID");
      } finally { setServerNow(()=>new Date()); }
    });

  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const fixture = await client.query<{id:string}>("SELECT id FROM bookings WHERE event_id=$1",[eventId]);
      const fixtureIds = fixture.rows.map(row=>row.id);
      if (fixtureIds.length) {
        for (const table of ["tickets","ticket_outbox","fake_payment_submissions","booking_status_history","booking_seats","fake_refunds"]) {
          await client.query(`DELETE FROM ${table} WHERE booking_id=ANY($1::text[])`,[fixtureIds]);
        }
        for (const table of ["payment_delivery_outbox","processed_payment_events","payment_webhook_receipts"]) {
          await client.query(`DELETE FROM ${table} WHERE payment_ref IN (SELECT payment_ref FROM bookings WHERE id=ANY($1::text[]))`,[fixtureIds]);
        }
        await client.query("DELETE FROM bookings WHERE id=ANY($1::text[])",[fixtureIds]);
      }
      await client.query("DELETE FROM holds WHERE event_id=$1", [eventId]);
      await client.query("DELETE FROM seats WHERE event_id=$1", [eventId]);
      await client.query("DELETE FROM sections WHERE event_id=$1", [eventId]);
      await client.query("DELETE FROM events WHERE id=$1", [eventId]);
      await client.query("DELETE FROM users WHERE id=$1", [organizerId]);
      await client.query(
        "DELETE FROM auth_sessions WHERE user_id=$1",
        [organizerId]
      );
      await client.query(
        "DELETE FROM users WHERE id=ANY($1::text[])",
        [[...sessionByUser.keys()]]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
      await pool.end();
    }
  }
});
