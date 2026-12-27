import express, { NextFunction, Request, Response } from "express";
import cors from "cors";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { pool } from "./db.js";
import { clearSessionCookie, createSession, hashPassword, hashSessionToken, readSessionToken, sessionCookie, verifyPassword } from "./auth.js";
import { FakePaymentEvent, verifyPaymentWebhookSignature } from "./fake-payment.js";
import { seed } from "./seed.js";
import { serverNow } from "./time.js";
import { priceBooking, refundPerSeat, SeatInput } from "./pricing.js";
import { loadEventPromotions } from "./pricing-config.js";

export const app = express();
const webOrigin = process.env.WEB_ORIGIN || "http://localhost:3000";
app.use(cors({ origin: webOrigin, credentials: true }));
app.use("/webhooks/payment", express.raw({ type: "application/json", limit: "64kb" }));
app.use(express.json({ limit: "1mb", verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
app.use((req, res, next) => {
  const origin = req.header("Origin");
  const webhook = req.path.startsWith("/webhooks/");
  if (origin && origin !== webOrigin && !webhook) {
    return res.status(403).json({ error: "Origin is not allowed" });
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const token = readSessionToken(req.headers.cookie);
    if (token) {
      pool.query("SELECT csrf_token FROM auth_sessions WHERE token_hash=$1 AND expires_at>NOW()", [hashSessionToken(token)])
        .then(result => {
          const csrfToken = result.rows[0]?.csrf_token;
          if (csrfToken && req.header("X-CSRF-Token") !== csrfToken) {
            return res.status(403).json({ error: "CSRF token is missing or invalid" });
          }
          next();
        })
        .catch(() => res.status(500).json({ error: "Request validation failed" }));
      return;
    }
  }
  next();
});

export const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
const sockets = new Set<WebSocket>();

async function auth(req: Request, res: Response, next: NextFunction) {
  const token = readSessionToken(req.headers.cookie);
  if (!token) return res.status(401).json({ error: "Sign in required" });
  try {
    const result = await pool.query(`
      SELECT u.id,u.email,u.role,u.name,s.csrf_token
      FROM auth_sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>NOW()
    `, [hashSessionToken(token)]);
    if (!result.rows[0]) return res.status(401).json({ error: "Session expired; sign in again" });
    (req as any).user = {
      id: result.rows[0].id,
      email: result.rows[0].email,
      role: result.rows[0].role,
      name: result.rows[0].name
    };
    (req as any).csrfToken = result.rows[0].csrf_token;
    next();
  } catch {
    res.status(500).json({ error: "Authentication failed" });
  }
}

async function requireEventOrganizer(req: Request, res: Response) {
  const user = (req as any).user;
  if (user.role !== "organizer") {
    res.status(403).json({ error: "Organizer role required" });
    return false;
  }

  try {
    const event = await pool.query(
      "SELECT 1 FROM events WHERE id=$1 AND organizer_id=$2",
      [req.params.eventId, user.id]
    );
    if (!event.rowCount) {
      res.status(404).json({ error: "Event not found" });
      return false;
    }
    return true;
  } catch {
    res.status(500).json({ error: "Could not verify event access" });
    return false;
  }
}

function broadcast(event: object) {
  const data = JSON.stringify(event);
  for (const socket of sockets) if (socket.readyState === WebSocket.OPEN) socket.send(data);
}

async function startSeatChangeListener() {
  const client = await pool.connect();
  await client.query("LISTEN seat_status_changed");
  let reconnectScheduled = false;
  const reconnect = () => {
    if (reconnectScheduled) return;
    reconnectScheduled = true;
    client.release(true);
    scheduleSeatChangeListenerRetry();
  };
  client.on("error", error => {
    console.error("PostgreSQL seat-change listener failed:", error);
    reconnect();
  });
  client.on("end", reconnect);
  client.on("notification", notification => {
    if (notification.channel !== "seat_status_changed" || !notification.payload) return;
    try {
      const change = JSON.parse(notification.payload) as {
        eventId: string;
        changes: { seatId: string; status: string }[];
      };
      broadcast({ type: "seat_changed", ...change });
    } catch (error) {
      console.error("Could not broadcast PostgreSQL seat change:", error);
    }
  });
}

function scheduleSeatChangeListenerRetry() {
  setTimeout(() => {
    void startSeatChangeListener().catch(error => {
      console.error("Could not restore PostgreSQL seat-change listener:", error);
      scheduleSeatChangeListenerRetry();
    });
  }, 1000);
}

async function expireHolds(client: any) {
  const now = serverNow();
  await client.query(`
    UPDATE seats s SET status='AVAILABLE'
    FROM hold_seats hs JOIN holds h ON h.id=hs.hold_id
    WHERE hs.seat_id=s.id AND h.status='HELD' AND h.expires_at <= $1
      AND NOT EXISTS (SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id=bs.booking_id WHERE bs.seat_id=s.id AND b.status='PAID')
  `, [now]);
  await client.query("UPDATE holds SET status='EXPIRED' WHERE status='HELD' AND expires_at <= $1", [now]);
  await client.query("DELETE FROM hold_seats WHERE hold_id IN (SELECT id FROM holds WHERE status='EXPIRED' AND expires_at <= $1)", [now]);
}

function isLonely(rows: {id:string;row_label:string;number:number;status:string}[], seatId: string) {
  const seat = rows.find(s => s.id === seatId)!;
  const peers = rows.filter(s => s.row_label === seat.row_label).sort((a,b) => a.number-b.number);
  const pos = peers.findIndex(s => s.id === seatId);
  const left = pos === 0 ? null : peers[pos-1];
  const right = pos === peers.length-1 ? null : peers[pos+1];
  return (left === null || left.status !== "AVAILABLE") && (right === null || right.status !== "AVAILABLE");
}

app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/events/:eventId/summary", async (req, res) => {
  try {
    const event = await pool.query(
      "SELECT id,name,starts_at,max_seats_per_booking FROM events WHERE id=$1",
      [req.params.eventId]
    );
    if (!event.rowCount) return res.status(404).json({ error: "Event not found" });
    const sections = await pool.query(`
      SELECT id,name,price_poisha,capacity
      FROM sections
      WHERE event_id=$1
      ORDER BY price_poisha DESC,name
    `, [req.params.eventId]);
    res.json({ ...event.rows[0], sections: sections.rows });
  } catch (error) {
    console.error("Could not load event summary:", error);
    res.status(500).json({ error: "Could not load event summary" });
  }
});

app.post("/auth/register", async (req, res) => {
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  if (!name || name.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({ error: "Enter a valid name and email address" });
  }
  if (password.length < 12 || password.length > 128) {
    return res.status(400).json({ error: "Password must be between 12 and 128 characters" });
  }
  try {
    const passwordHash = await hashPassword(password);
    const result = await pool.query(
      "INSERT INTO users(id,email,role,name,password_hash) VALUES($1,$2,'customer',$3,$4) RETURNING id,email,role,name",
      [randomUUID(), email, name, passwordHash]
    );
    const session = await createSession(result.rows[0].id);
    res.setHeader("Set-Cookie", sessionCookie(session.token));
    res.status(201).json({ user: result.rows[0], csrfToken: session.csrfToken });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ error: "An account with that email already exists" });
    }
    res.status(500).json({ error: "Account could not be created" });
  }
});

app.post("/auth/login", async (req, res) => {
  const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  if (!email || !password) return res.status(400).json({ error: "Email and password are required" });
  try {
    const result = await pool.query(
      "SELECT id,email,role,name,password_hash FROM users WHERE email=$1",
      [email]
    );
    const user = result.rows[0];
    if (!user?.password_hash || !(await verifyPassword(password, user.password_hash))) {
      return res.status(401).json({ error: "Email or password is incorrect" });
    }
    const session = await createSession(user.id);
    res.setHeader("Set-Cookie", sessionCookie(session.token));
    res.json({
      user: { id: user.id, email: user.email, role: user.role, name: user.name },
      csrfToken: session.csrfToken
    });
  } catch {
    res.status(500).json({ error: "Sign in failed" });
  }
});

app.post("/auth/logout", async (req, res) => {
  const token = readSessionToken(req.headers.cookie);
  try {
    if (token) await pool.query("DELETE FROM auth_sessions WHERE token_hash=$1", [hashSessionToken(token)]);
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.status(204).end();
  } catch {
    res.status(500).json({ error: "Sign out failed" });
  }
});

app.get("/auth/me", auth, (req, res) => {
  res.json({ user: (req as any).user, csrfToken: (req as any).csrfToken });
});

app.get("/events/:eventId/seats", auth, async (req, res) => {
  try {
    const event = await pool.query(
      "SELECT max_seats_per_booking FROM events WHERE id=$1",
      [req.params.eventId]
    );
    if (!event.rowCount) return res.status(404).json({ error: "Event not found" });
    const result = await pool.query(`
      SELECT s.id,s.row_label AS row,s.number,s.status,sec.id AS section_id,
        sec.name AS section,sec.price_poisha
      FROM seats s JOIN sections sec ON sec.id=s.section_id
      WHERE s.event_id=$1 ORDER BY s.row_label,s.number`, [req.params.eventId]);
    res.json({
      eventId: req.params.eventId,
      serverTime: serverNow().toISOString(),
      maxSeats: event.rows[0].max_seats_per_booking,
      seats: result.rows
    });
  } catch (error) {
    console.error("Could not load event seats:", error);
    res.status(500).json({ error: "Could not load event seats" });
  }
});

app.get("/waitlist", auth, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT w.id,w.event_id,w.section_id,s.name AS section,w.seat_count,w.status,w.created_at,
        w.offer_expires_at,w.hold_id
      FROM waitlist_entries w JOIN sections s ON s.id=w.section_id
      WHERE w.user_id=$1 ORDER BY w.created_at DESC LIMIT 50
    `, [(req as any).user.id]);
    res.json({ entries: result.rows });
  } catch {
    res.status(500).json({ error: "Could not load waitlist entries" });
  }
});

app.post("/waitlist", auth, async (req, res) => {
  const eventId = typeof req.body.eventId === "string" ? req.body.eventId : "winter-concert";
  const sectionId = typeof req.body.sectionId === "string" ? req.body.sectionId : "";
  const seatCount = Number(req.body.seatCount);
  if (!sectionId || !Number.isInteger(seatCount) || seatCount < 1) {
    return res.status(400).json({ error: "Choose a section and a positive seat count" });
  }
  try {
    const event = await pool.query(
      "SELECT max_seats_per_booking FROM events WHERE id=$1",
      [eventId]
    );
    if (!event.rowCount) return res.status(404).json({ error: "Event not found" });
    const maxSeats = Number(event.rows[0].max_seats_per_booking);
    if (seatCount > maxSeats) {
      return res.status(400).json({ error: `Choose no more than ${maxSeats} seats` });
    }
    const section = await pool.query(
      "SELECT id FROM sections WHERE id=$1 AND event_id=$2",
      [sectionId, eventId]
    );
    if (!section.rowCount) return res.status(404).json({ error: "Section not found" });
    const available = await pool.query(
      "SELECT count(*)::int AS count FROM seats WHERE event_id=$1 AND section_id=$2 AND status='AVAILABLE'",
      [eventId, sectionId]
    );
    if (available.rows[0].count >= seatCount) {
      return res.status(409).json({ error: "Enough seats are available; select seats on the map instead" });
    }
    const id = randomUUID();
    await pool.query(
      "INSERT INTO waitlist_entries(id,event_id,user_id,section_id,seat_count,status) VALUES($1,$2,$3,$4,$5,'WAITING')",
      [id, eventId, (req as any).user.id, sectionId, seatCount]
    );
    const position = await pool.query(
      "SELECT count(*)::int AS count FROM waitlist_entries WHERE event_id=$1 AND section_id=$2 AND status='WAITING' AND (created_at,id)<=(SELECT created_at,id FROM waitlist_entries WHERE id=$3)",
      [eventId, sectionId, id]
    );
    res.status(201).json({ id, position: position.rows[0].count });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      return res.status(409).json({ error: "You already have an active waitlist entry for this section" });
    }
    res.status(500).json({ error: "Could not join the waitlist" });
  }
});

app.post("/waitlist/:id/claim", auth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const entry = (await client.query(
      "SELECT * FROM waitlist_entries WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [req.params.id, (req as any).user.id]
    )).rows[0];
    if (!entry) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Waitlist entry not found" }); }
    if (entry.status !== "OFFERED" || new Date(entry.offer_expires_at).getTime() <= Date.now()) {
      await client.query("ROLLBACK");
      return res.status(410).json({ error: "This seat offer has expired" });
    }
    const hold = (await client.query(
      "SELECT * FROM holds WHERE id=$1 AND user_id=$2 AND status='HELD' AND expires_at>NOW() FOR UPDATE",
      [entry.hold_id, (req as any).user.id]
    )).rows[0];
    if (!hold) { await client.query("ROLLBACK"); return res.status(410).json({ error: "This seat offer has expired" }); }
    const seats = await client.query(
      "SELECT seat_id FROM hold_seats WHERE hold_id=$1 ORDER BY seat_id",
      [hold.id]
    );
    await client.query("UPDATE waitlist_entries SET status='CLAIMED' WHERE id=$1", [entry.id]);
    await client.query("COMMIT");
    res.json({ holdId: hold.id, expiresAt: hold.expires_at, seats: seats.rows.map(row => row.seat_id) });
  } catch {
    await client.query("ROLLBACK");
    res.status(500).json({ error: "Could not claim the seat offer" });
  } finally {
    client.release();
  }
});

app.delete("/waitlist/:id", auth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const entry = (await client.query(
      "SELECT * FROM waitlist_entries WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [req.params.id, (req as any).user.id]
    )).rows[0];
    if (!entry) { await client.query("ROLLBACK"); return res.status(404).json({ error: "Waitlist entry not found" }); }
    if (!["WAITING", "OFFERED"].includes(entry.status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This waitlist entry can no longer be cancelled" });
    }
    if (entry.hold_id) {
      await client.query(
        "UPDATE seats SET status='AVAILABLE' WHERE id IN (SELECT seat_id FROM hold_seats WHERE hold_id=$1) AND status='HELD'",
        [entry.hold_id]
      );
      await client.query("UPDATE holds SET status='EXPIRED' WHERE id=$1 AND status='HELD'", [entry.hold_id]);
      await client.query("DELETE FROM hold_seats WHERE hold_id=$1", [entry.hold_id]);
    }
    await client.query("UPDATE waitlist_entries SET status='CANCELLED' WHERE id=$1", [entry.id]);
    await client.query("COMMIT");
    res.status(204).end();
  } catch {
    await client.query("ROLLBACK");
    res.status(500).json({ error: "Could not cancel the waitlist entry" });
  } finally {
    client.release();
  }
});

app.get("/notifications", auth, async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT id,kind,payload,created_at,read_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50",
      [(req as any).user.id]
    );
    res.json({ notifications: result.rows });
  } catch {
    res.status(500).json({ error: "Could not load notifications" });
  }
});

app.patch("/notifications/:id/read", auth, async (req, res) => {
  try {
    const result = await pool.query(
      "UPDATE notifications SET read_at=COALESCE(read_at,NOW()) WHERE id=$1 AND user_id=$2 RETURNING id",
      [req.params.id, (req as any).user.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Notification not found" });
    res.status(204).end();
  } catch {
    res.status(500).json({ error: "Could not mark the notification read" });
  }
});

app.post("/holds", auth, async (req: Request, res: Response) => {
  const eventId = req.body.eventId || "winter-concert";
  const requestedSeats = req.body.seats;
  if (!Array.isArray(requestedSeats) || requestedSeats.some((id: unknown) => typeof id !== "string")) {
    return res.status(400).json({ error: "seats must be an array of seat IDs" });
  }
  const seatIds: string[] = [...new Set(requestedSeats as string[])].sort();
  const key = req.header("Idempotency-Key");
  if (!key) return res.status(400).json({ violations:[{ruleId:"IDEMPOTENCY_REQUIRED",seats:[],message:"Idempotency-Key is required"}] });
  if (seatIds.length === 0) return res.status(422).json({violations:[{ruleId:"MAX_SEATS",seats:seatIds,message:"Select at least one seat"}]});
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [eventId]);
    await expireHolds(client);
    const event = await client.query("SELECT max_seats_per_booking FROM events WHERE id=$1", [eventId]);
    if (!event.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Event not found" });
    }
    const maxSeats = Number(event.rows[0].max_seats_per_booking);
    if (seatIds.length > maxSeats) {
      await client.query("ROLLBACK");
      return res.status(422).json({
        violations: [{
          ruleId: "MAX_SEATS",
          seats: seatIds,
          message: `A booking has at most ${maxSeats} seats`
        }]
      });
    }
    const existing = await client.query("SELECT * FROM holds WHERE event_id=$1 AND user_id=$2 AND idempotency_key=$3", [eventId,(req as any).user.id,key]);
    if (existing.rows[0]) {
      const hs = await client.query("SELECT seat_id FROM hold_seats WHERE hold_id=$1 ORDER BY seat_id",[existing.rows[0].id]);
      await client.query("COMMIT");
      return res.status(200).json({ holdId:existing.rows[0].id, expiresAt:existing.rows[0].expires_at, seats:hs.rows.map(r=>r.seat_id) });
    }
    const rateNow = serverNow();
    const rateLimit = await client.query(`
      INSERT INTO hold_rate_limits(user_id,window_started_at,request_count)
      VALUES($1,$2,1)
      ON CONFLICT(user_id) DO UPDATE SET
        window_started_at = CASE
          WHEN hold_rate_limits.window_started_at <= $2::timestamptz - INTERVAL '1 minute' THEN $2
          ELSE hold_rate_limits.window_started_at
        END,
        request_count = CASE
          WHEN hold_rate_limits.window_started_at <= $2::timestamptz - INTERVAL '1 minute' THEN 1
          ELSE hold_rate_limits.request_count + 1
        END
      RETURNING request_count,window_started_at
    `, [(req as any).user.id, rateNow]);
    if (Number(rateLimit.rows[0].request_count) > 10) {
      const retryAfterSeconds = Math.max(1, Math.ceil(
        (new Date(rateLimit.rows[0].window_started_at).getTime() + 60_000 - rateNow.getTime()) / 1000
      ));
      await client.query("COMMIT");
      return res.status(429).json({
        error: "Too many hold requests; try again shortly",
        retryAfterSeconds
      });
    }
    const seats = await client.query(`
      SELECT s.id,s.row_label,s.number,s.status
      FROM seats s JOIN sections sec ON sec.id=s.section_id
      WHERE s.event_id=$1 AND s.id=ANY($2::text[])`, [eventId,seatIds]);
    if (seats.rows.length !== seatIds.length) return res.status(409).json({violations:[{ruleId:"SEAT_TAKEN",seats:seatIds,message:"One or more seats are no longer available"}]}), await client.query("ROLLBACK");
    const taken = seats.rows.filter((s:any) => s.status !== "AVAILABLE").map((s:any)=>s.id);
    if (taken.length) return res.status(409).json({violations:[{ruleId:"SEAT_TAKEN",seats:taken,message:"These seats are already held or sold"}]}), await client.query("ROLLBACK");

    const all = await client.query("SELECT id,row_label,number,status FROM seats WHERE event_id=$1",[eventId]);
    const baseTaken = all.rows.map((r:any)=>({...r,status:r.status==="AVAILABLE"?"AVAILABLE":r.status}));
    const baseLonely = new Set(baseTaken.filter((r:any)=>r.status==="AVAILABLE" && isLonely(baseTaken,r.id)).map((r:any)=>r.id));
    const violations: any[]=[];
    const proposed = all.rows.map((r:any)=>({...r,status:seatIds.includes(r.id)? "HELD":r.status}));
    const newLonely = proposed.filter((r:any) =>
      r.status === "AVAILABLE" && !baseLonely.has(r.id) && isLonely(proposed,r.id));
    if (newLonely.length) violations.push({
      ruleId:"LONELY_SEAT",
      seats:newLonely.map((r:any)=>r.id),
      message:`This selection would leave new lonely seat(s): ${newLonely.map((r:any)=>r.id).join(", ")}`
    });
    if (violations.length) return res.status(422).json({violations}), await client.query("ROLLBACK");

    const holdId=randomUUID();
    const heldAt = serverNow();
    const expires=new Date(heldAt.getTime()+8*60*1000);
    await client.query("INSERT INTO holds(id,event_id,user_id,idempotency_key,created_at,expires_at,status) VALUES($1,$2,$3,$4,$5,$6,'HELD')",[holdId,eventId,(req as any).user.id,key,heldAt,expires]);
    for (const id of seatIds) await client.query("INSERT INTO hold_seats(hold_id,seat_id) VALUES($1,$2)",[holdId,id]);
    await client.query("UPDATE seats SET status='HELD' WHERE id=ANY($1::text[])",[seatIds]);
    await client.query("COMMIT");
    res.status(201).json({holdId,expiresAt:expires.toISOString(),seats:seatIds});
  } catch (e) {
    await client.query("ROLLBACK");
    res.status(500).json({error:"Hold could not be created"});
  } finally { client.release(); }
});

app.get("/holds", auth, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT h.id AS "holdId",h.event_id AS "eventId",h.expires_at AS "expiresAt",
        array_agg(hs.seat_id ORDER BY hs.seat_id) AS seats
      FROM holds h JOIN hold_seats hs ON hs.hold_id=h.id
      WHERE h.user_id=$1 AND h.status='HELD' AND h.expires_at>NOW()
      GROUP BY h.id ORDER BY h.expires_at
    `, [(req as any).user.id]);
    res.json({ serverTime: serverNow().toISOString(), holds: result.rows });
  } catch {
    res.status(500).json({ error: "Could not load active seat holds" });
  }
});

app.post("/holds/:holdId/price", auth, async (req, res) => {
  const coupon = req.body?.coupon;
  if (coupon !== undefined && coupon !== null && typeof coupon !== "string") {
    return res.status(400).json({ error: "coupon must be a string or null" });
  }
  if (typeof coupon === "string" && coupon.length > 40) {
    return res.status(400).json({ error: "coupon is too long" });
  }

  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('winter-concert'))");
    await expireHolds(client);
    const hold = (await client.query(
      "SELECT * FROM holds WHERE id=$1 AND user_id=$2 AND status='HELD' FOR UPDATE",
      [req.params.holdId, (req as any).user.id]
    )).rows[0];
    if (!hold) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(410).json({ error: "Hold expired or no longer belongs to this account" });
    }
    const seatRows = (await client.query(`
      SELECT s.id,s.row_label AS row,s.number,sec.name AS section,
        sec.price_poisha AS "pricePoisha",sec.early_bird_rate_bps AS "earlyBirdRateBps"
      FROM hold_seats hs
      JOIN seats s ON s.id=hs.seat_id
      JOIN sections sec ON sec.id=s.section_id
      WHERE hs.hold_id=$1
      ORDER BY s.row_label,s.number
    `, [hold.id])).rows as (Omit<SeatInput, "pricePoisha"> & { pricePoisha: number | string })[];
    if (!seatRows.length) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(410).json({ error: "Hold has no active seats" });
    }
    const price = priceBooking(
      seatRows.map(seat => ({
        ...seat,
        pricePoisha: Number(seat.pricePoisha),
        earlyBirdRateBps: Number(seat.earlyBirdRateBps)
      })),
      await loadEventPromotions(client, hold.event_id),
      coupon || null,
      new Date(hold.created_at)
    );
    await client.query("COMMIT");
    inTransaction = false;
    res.json({
      couponStatus: price.couponStatus,
      price: {
        grossPoisha: price.gross,
        earlyBirdPoisha: price.earlyBird,
        subtotalPoisha: price.subtotal,
        discountPoisha: price.discount,
        discountName: price.discountName,
        serviceFeePoisha: price.serviceFee,
        vatPoisha: price.vat,
        payablePoisha: price.payablePoisha
      }
    });
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK");
    console.error("Could not price active seat hold:", error);
    res.status(500).json({ error: "Could not validate the coupon for this hold" });
  } finally {
    client.release();
  }
});

app.get("/bookings", auth, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT b.id,b.status,b.payable_poisha,b.created_at,b.paid_at,b.expires_at,
        b.payment_error,
        (b.status='PAID') AS can_cancel,
        (EXISTS(SELECT 1 FROM ticket_outbox o WHERE o.booking_id=b.id AND o.completed_at IS NOT NULL)
          OR (NOT EXISTS(SELECT 1 FROM ticket_outbox o WHERE o.booking_id=b.id)
            AND EXISTS(SELECT 1 FROM tickets t WHERE t.booking_id=b.id))) AS ticket_ready,
        p.action AS "paymentAction",
        COALESCE(array_agg(bs.seat_id ORDER BY bs.seat_id)
          FILTER (WHERE bs.seat_id IS NOT NULL AND bs.cancelled_at IS NULL),ARRAY[]::text[]) AS seats
      FROM bookings b
      LEFT JOIN booking_seats bs ON bs.booking_id=b.id
      LEFT JOIN fake_payment_submissions p ON p.booking_id=b.id
      WHERE b.user_id=$1 GROUP BY b.id,p.action ORDER BY b.created_at DESC LIMIT 50
    `, [(req as any).user.id]);
    res.json({
      bookings: result.rows.map((booking: any) => ({
        ...booking,
        paymentUrl: booking.status === "PENDING" && !booking.paymentAction
          ? `/fake-checkout?bookingId=${encodeURIComponent(booking.id)}`
          : null
      }))
    });
  } catch {
    res.status(500).json({ error: "Could not load bookings" });
  }
});

app.get("/bookings/:id/payment", auth, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT b.id,b.status,b.payment_ref,b.payment_error,b.payable_poisha,
        b.gross_poisha,b.early_bird_poisha,b.subtotal_poisha,b.discount_poisha,
        b.discount_name,b.service_fee_poisha,b.vat_poisha,e.name AS event_name,
        (EXISTS(SELECT 1 FROM ticket_outbox o WHERE o.booking_id=b.id AND o.completed_at IS NOT NULL)
          OR (NOT EXISTS(SELECT 1 FROM ticket_outbox o WHERE o.booking_id=b.id)
            AND EXISTS(SELECT 1 FROM tickets t WHERE t.booking_id=b.id))) AS ticket_ready,
        p.action AS payment_action,
        (SELECT CASE
          WHEN count(*)=0 THEN NULL
          WHEN bool_and(d.status='DELIVERED') THEN 'DELIVERED'
          WHEN bool_or(d.status='FAILED') THEN 'FAILED'
          ELSE 'PENDING'
        END FROM payment_delivery_outbox d WHERE d.event_id=p.event_id) AS delivery_status,
        (SELECT d.last_error FROM payment_delivery_outbox d
          WHERE d.event_id=p.event_id AND d.status='FAILED' ORDER BY d.id DESC LIMIT 1) AS delivery_error,
        COALESCE(array_agg(bs.seat_id ORDER BY bs.seat_id)
          FILTER (WHERE bs.seat_id IS NOT NULL AND bs.cancelled_at IS NULL),ARRAY[]::text[]) AS seats
      FROM bookings b
      JOIN events e ON e.id=b.event_id
      LEFT JOIN booking_seats bs ON bs.booking_id=b.id
      LEFT JOIN fake_payment_submissions p ON p.booking_id=b.id
      WHERE b.id=$1 AND b.user_id=$2
      GROUP BY b.id,e.name,p.action,p.event_id
    `, [req.params.id, (req as any).user.id]);
    const booking = result.rows[0];
    if (!booking) return res.status(404).json({ error: "Booking not found" });
    res.json({
      bookingId: booking.id,
      status: booking.status,
      paymentRef: booking.payment_ref,
      paymentError: booking.payment_error,
      paymentAction: booking.payment_action,
      ticketReady: booking.ticket_ready,
      deliveryStatus: booking.delivery_status,
      deliveryError: booking.delivery_error,
      amountBdt: Number(booking.payable_poisha) / 100,
      eventName: booking.event_name,
      seats: booking.seats,
      price: {
        grossPoisha: Number(booking.gross_poisha),
        earlyBirdPoisha: Number(booking.early_bird_poisha),
        subtotalPoisha: Number(booking.subtotal_poisha),
        discountPoisha: Number(booking.discount_poisha),
        discountName: booking.discount_name,
        serviceFeePoisha: Number(booking.service_fee_poisha),
        vatPoisha: Number(booking.vat_poisha),
        payablePoisha: Number(booking.payable_poisha)
      }
    });
  } catch (error) {
    console.error("Could not load fake checkout:", error);
    res.status(500).json({ error: "Could not load checkout details" });
  }
});

app.post("/fake-gateway/bookings/:id/action", auth, async (req, res) => {
  if (process.env.FAKE_PAYMENT_ENABLED !== "true") {
    return res.status(503).json({ error: "Fake payments are disabled" });
  }
  if (!process.env.FAKE_PAYMENT_WEBHOOK_SECRET) {
    return res.status(503).json({ error: "Fake payment webhook signing is not configured" });
  }
  const action = req.body.action;
  if (!["succeed", "fail", "duplicate", "late"].includes(action)) {
    return res.status(400).json({ error: "Choose a supported fake payment outcome" });
  }
  const lateDelay = process.env.FAKE_PAYMENT_LATE_DELAY_MS === undefined
    ? 9 * 60 * 1000
    : Number(process.env.FAKE_PAYMENT_LATE_DELAY_MS);
  if (!Number.isSafeInteger(lateDelay) || lateDelay < 0) {
    return res.status(503).json({ error: "Fake payment late-delivery delay is invalid" });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const booking = (await client.query(
      "SELECT id,status,payment_ref,payable_poisha FROM bookings WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [req.params.id, (req as any).user.id]
    )).rows[0];
    if (!booking) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Booking not found" });
    }
    const existing = (await client.query(
      `SELECT p.event_id,p.action,p.created_at,
        (SELECT min(d.available_at) FROM payment_delivery_outbox d WHERE d.event_id=p.event_id) AS scheduled_at,
        (SELECT count(*)::int FROM payment_delivery_outbox d WHERE d.event_id=p.event_id) AS deliveries
       FROM fake_payment_submissions p WHERE p.booking_id=$1`,
      [booking.id]
    )).rows[0];
    if (existing) {
      if (existing.action !== action) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "A payment outcome has already been selected for this booking" });
      }
      await client.query("COMMIT");
      return res.status(202).json({
        eventId: existing.event_id,
        action: existing.action,
        accepted: true,
        deliveries: existing.deliveries,
        scheduledAt: existing.scheduled_at
      });
    }
    if (booking.status !== "PENDING") {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "This booking is not awaiting a fake payment" });
    }
    const amountBdt = Number(booking.payable_poisha) / 100;
    if (!Number.isSafeInteger(amountBdt) || amountBdt <= 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Booking payable must be a positive whole BDT amount" });
    }

    const eventId = randomUUID();
    const eventType = action === "fail" ? "payment.failed" : "payment.succeeded";
    const deliveryCount = action === "duplicate" ? 3 : 1;
    const availableAt = new Date(serverNow().getTime() + (action === "late" ? lateDelay : 0));
    await client.query(
      "INSERT INTO fake_payment_submissions(booking_id,event_id,action) VALUES($1,$2,$3)",
      [booking.id, eventId, action]
    );
    for (let index = 0; index < deliveryCount; index++) {
      await client.query(`
        INSERT INTO payment_delivery_outbox(event_id,event_type,payment_ref,amount_bdt,available_at)
        VALUES($1,$2,$3,$4,$5)
      `, [eventId, eventType, booking.payment_ref, amountBdt, availableAt]);
    }
    await client.query("COMMIT");
    res.status(202).json({
      eventId,
      action,
      accepted: true,
      deliveries: deliveryCount,
      scheduledAt: availableAt.toISOString()
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Could not schedule fake payment:", error);
    res.status(500).json({ error: "Could not schedule fake payment" });
  } finally {
    client.release();
  }
});

app.post("/bookings", auth, async (req, res) => {
  const holdId = typeof req.body.holdId === "string" ? req.body.holdId : "";
  const coupon = typeof req.body.coupon === "string" ? req.body.coupon : null;
  if (!holdId) return res.status(400).json({ error: "holdId is required" });
  if (process.env.FAKE_PAYMENT_ENABLED !== "true") {
    return res.status(503).json({ error: "Fake payments are disabled" });
  }
  const client = await pool.connect();
  let inTransaction = false;
  let bookingId = "";
  let amountBdt = 0;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('winter-concert'))");
    await expireHolds(client);
    const hold = (await client.query(
      "SELECT * FROM holds WHERE id=$1 AND user_id=$2 AND status='HELD' FOR UPDATE",
      [holdId,(req as any).user.id]
    )).rows[0];
    if (!hold) { await client.query("ROLLBACK"); return res.status(410).json({error:"Hold expired"}); }
    const current = (await client.query("SELECT * FROM bookings WHERE hold_id=$1 AND status='PENDING' ORDER BY created_at DESC LIMIT 1",[holdId])).rows[0];
    if (current) {
      await client.query("COMMIT");
      return res.status(200).json({
        bookingId: current.id,
        amountBdt: Math.round(Number(current.payable_poisha) / 100),
        paymentUrl: `${webOrigin}/fake-checkout?bookingId=${encodeURIComponent(current.id)}`
      });
    }
    const seatRows = (await client.query(`
      SELECT s.id,s.row_label AS row,s.number,sec.name AS section,
        sec.price_poisha AS "pricePoisha",sec.early_bird_rate_bps AS "earlyBirdRateBps"
      FROM hold_seats h JOIN seats s ON s.id=h.seat_id JOIN sections sec ON sec.id=s.section_id
      WHERE h.hold_id=$1 ORDER BY s.row_label,s.number`,[holdId])).rows as
      (Omit<SeatInput, "pricePoisha" | "earlyBirdRateBps"> & {
        pricePoisha: number | string;
        earlyBirdRateBps: number | string;
      })[];
    const hs: SeatInput[] = seatRows.map(seat => ({
      ...seat,
      pricePoisha: Number(seat.pricePoisha),
      earlyBirdRateBps: Number(seat.earlyBirdRateBps)
    }));
    if (!hs.length) { await client.query("ROLLBACK"); return res.status(410).json({error:"Hold expired"}); }
    const priceAt = new Date(hold.created_at);
    const price = priceBooking(hs, await loadEventPromotions(client, hold.event_id), coupon, priceAt);
    bookingId = randomUUID();
    amountBdt = price.payablePoisha / 100;
    const paymentRef=`PAY-${bookingId.slice(0,8).toUpperCase()}`;
    await client.query(`INSERT INTO bookings(id,event_id,user_id,hold_id,status,payment_ref,payable_poisha,gross_poisha,early_bird_poisha,
      subtotal_poisha,discount_poisha,discount_name,service_fee_poisha,vat_poisha,held_at,expires_at)
      VALUES($1,$2,$3,$4,'PENDING',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [bookingId,hold.event_id,(req as any).user.id,holdId,paymentRef,price.payablePoisha,price.gross,price.earlyBird,
       price.subtotal,price.discount,price.discountName,price.serviceFee,price.vat,priceAt,hold.expires_at]);
    for (const seat of hs) await client.query(
      "INSERT INTO booking_seats(booking_id,seat_id,net_price_poisha) VALUES($1,$2,$3)",
      [bookingId,seat.id,price.netPrices[seat.id]]);
    await client.query("COMMIT");
    inTransaction = false;
    res.status(201).json({
      bookingId,
      amountBdt,
      paymentUrl: `${webOrigin}/fake-checkout?bookingId=${encodeURIComponent(bookingId)}`
    });
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK");
    console.error("Could not create fake-payment booking:", error);
    res.status(500).json({error:"Could not create booking"});
  }
  finally { client.release(); }
});

app.post("/webhooks/payment", async (req: Request, res: Response) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  let parsed: any;
  try {
    parsed = JSON.parse(rawBody.toString("utf8"));
  } catch {
    parsed = null;
  }

  const eventId = typeof parsed?.event_id === "string" ? parsed.event_id : null;
  const eventType = typeof parsed?.type === "string" ? parsed.type : null;
  const paymentRef = typeof parsed?.payment_ref === "string" ? parsed.payment_ref : null;
  const amountBdt = typeof parsed?.amount === "number"
    && Number.isFinite(parsed.amount)
    && Math.abs(parsed.amount) <= Number.MAX_SAFE_INTEGER
    ? parsed.amount
    : null;
  const timestamp = req.header("X-Timestamp");
  const signature = req.header("X-Signature");
  const secret = process.env.FAKE_PAYMENT_WEBHOOK_SECRET;
  const signatureValid = Boolean(secret) && verifyPaymentWebhookSignature(
    secret || "",
    timestamp,
    signature,
    rawBody,
    serverNow()
  );

  let receiptId: string;
  try {
    const receipt = await pool.query(`
      INSERT INTO payment_webhook_receipts(
        event_id,event_type,payment_ref,raw_body,amount_bdt,timestamp_header,signature_valid
      ) VALUES($1,$2,$3,$4,$5,$6,$7)
      RETURNING id
    `, [eventId, eventType, paymentRef, rawBody, amountBdt, timestamp || null, signatureValid]);
    receiptId = receipt.rows[0].id;
  } catch (error) {
    console.error("Could not record payment webhook receipt:", error);
    return res.status(500).json({ error: "Could not record payment webhook" });
  }
  const markReceipt = async (result: string) => {
    try {
      await pool.query(
        "UPDATE payment_webhook_receipts SET result=$2 WHERE id=$1",
        [receiptId, result]
      );
      return true;
    } catch (error) {
      console.error("Could not update payment webhook receipt:", error);
      return false;
    }
  };
  if (!secret) return res.status(503).json({ error: "Fake payment webhook signing is not configured" });
  if (!signatureValid) {
    if (!await markReceipt("rejected_signature")) {
      return res.status(500).json({ error: "Could not record webhook validation result" });
    }
    return res.status(400).json({ error: "Payment webhook signature or timestamp is invalid" });
  }
  if (!eventId || eventId.length > 200 || !paymentRef || paymentRef.length > 200
    || !["payment.succeeded", "payment.failed"].includes(eventType || "")
    || amountBdt === null) {
    if (!await markReceipt("invalid_event")) {
      return res.status(500).json({ error: "Could not record invalid webhook event" });
    }
    return res.status(400).json({ error: "Invalid payment webhook event" });
  }

  const event = parsed as FakePaymentEvent;
  let client: import("pg").PoolClient;
  try {
    client = await pool.connect();
  } catch (error) {
    console.error("Could not connect to process payment webhook:", error);
    return res.status(500).json({ error: "Could not process payment webhook" });
  }
  let inTransaction = false;
  let result = "ignored";
  let finalStatus: string | undefined;
  let seatIds: string[] = [];
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('winter-concert'))");
    await expireHolds(client);
    const booking = (await client.query(
      "SELECT * FROM bookings WHERE payment_ref=$1 FOR UPDATE",
      [event.payment_ref]
    )).rows[0];
    if (!booking) {
      await client.query("ROLLBACK");
      inTransaction = false;
      if (!await markReceipt("booking_not_found")) {
        return res.status(500).json({ error: "Could not record webhook processing result" });
      }
      return res.status(404).json({ error: "Booking not found" });
    }

    const firstDelivery = await client.query(`
      INSERT INTO processed_payment_events(event_id,event_type,payment_ref,result)
      VALUES($1,$2,$3,'processing')
      ON CONFLICT(event_id) DO NOTHING
      RETURNING event_id
    `, [event.event_id, event.type, event.payment_ref]);
    if (!firstDelivery.rowCount) {
      await client.query("COMMIT");
      inTransaction = false;
      if (!await markReceipt("duplicate_event")) {
        return res.status(500).json({ error: "Could not record duplicate webhook" });
      }
      return res.status(200).json({ received: true, duplicate: true });
    }

    const expectedAmount = Number(booking.payable_poisha) / 100;
    if (!Number.isSafeInteger(expectedAmount) || event.amount !== expectedAmount) {
      const error = `Webhook amount ${event.amount} BDT does not match payable ${expectedAmount} BDT`;
      if (booking.status === "PENDING" || booking.status === "EXPIRED") {
        await client.query(
          "UPDATE bookings SET status='FAILED',payment_error=$2 WHERE id=$1",
          [booking.id, error]
        );
      } else {
        await client.query(
          "UPDATE bookings SET payment_error=$2 WHERE id=$1",
          [booking.id, error]
        );
      }
      result = "amount_mismatch";
      finalStatus = booking.status === "PENDING" || booking.status === "EXPIRED"
        ? "FAILED"
        : booking.status;
      await client.query(
        "UPDATE processed_payment_events SET result=$2 WHERE event_id=$1",
        [event.event_id, result]
      );
      await client.query("COMMIT");
      inTransaction = false;
      if (!await markReceipt(result)) {
        return res.status(500).json({ error: "Could not record webhook processing result" });
      }
      broadcast({ type: "booking_changed", paymentRef: booking.payment_ref, status: finalStatus });
      return res.status(200).json({ received: true, status: finalStatus, error });
    }

    if (event.type === "payment.failed") {
      if (!["PAID", "REFUND_DUE", "REFUND_MARKED", "CANCELLED"].includes(booking.status)) {
        await client.query(
          "UPDATE bookings SET status='FAILED',payment_error='Payment failed at fake gateway' WHERE id=$1",
          [booking.id]
        );
        finalStatus = "FAILED";
      } else {
        finalStatus = booking.status;
      }
      result = finalStatus === "PAID" ? "ignored_after_paid" : "payment_failed";
    } else if (booking.status === "PAID") {
      finalStatus = "PAID";
      result = "already_paid";
    } else if (["REFUND_DUE", "REFUND_MARKED", "CANCELLED"].includes(booking.status)) {
      finalStatus = booking.status;
      result = "not_payable";
    } else {
      const seatResult = await client.query(`
        SELECT s.id,s.status,hs.hold_id AS active_hold_id
        FROM booking_seats bs
        JOIN seats s ON s.id=bs.seat_id
        LEFT JOIN hold_seats hs ON hs.seat_id=s.id
        WHERE bs.booking_id=$1 AND bs.cancelled_at IS NULL
        ORDER BY s.id
        FOR UPDATE OF s
      `, [booking.id]);
      seatIds = seatResult.rows.map((seat: { id: string }) => seat.id);
      const canFulfill = seatResult.rows.length > 0 && seatResult.rows.every((seat: {
        id: string;
        status: string;
        active_hold_id: string | null;
      }) => seat.status === "AVAILABLE"
        || (seat.status === "HELD" && seat.active_hold_id === booking.hold_id));

      if (!canFulfill) {
        const error = "Payment succeeded after one or more seats were reassigned; refund is due";
        await client.query(
          "UPDATE bookings SET status='REFUND_DUE',payment_error=$2 WHERE id=$1",
          [booking.id, error]
        );
        finalStatus = "REFUND_DUE";
        result = "refund_due_seats_unavailable";
      } else {
        await client.query(
          "UPDATE bookings SET status='PAID',paid_at=$2,payment_error=NULL WHERE id=$1",
          [booking.id, serverNow()]
        );
        await client.query(
          "UPDATE seats SET status='SOLD' WHERE id=ANY($1::text[])",
          [seatIds]
        );
        await client.query(
          "UPDATE holds SET status='CLAIMED' WHERE id=$1 AND status='HELD'",
          [booking.hold_id]
        );
        await client.query(
          "INSERT INTO ticket_outbox(booking_id) VALUES($1) ON CONFLICT(booking_id) DO NOTHING",
          [booking.id]
        );
        finalStatus = "PAID";
        result = "paid";
      }
    }

    await client.query(
      "UPDATE processed_payment_events SET result=$2 WHERE event_id=$1",
      [event.event_id, result]
    );
    await client.query("COMMIT");
    inTransaction = false;
    if (!await markReceipt(result)) {
      return res.status(500).json({ error: "Could not record webhook processing result" });
    }
    if (finalStatus) {
      broadcast({ type: "booking_changed", paymentRef: booking.payment_ref, status: finalStatus });
    }
    res.status(200).json({ received: true, status: finalStatus });
  } catch (error) {
    if (inTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Could not roll back payment webhook transaction:", rollbackError);
      }
    }
    console.error("Fake payment webhook processing failed:", error);
    res.status(500).json({ error: "Fake payment webhook processing failed" });
  } finally {
    client.release();
  }
});

app.post("/bookings/:id/cancel", auth, async (req,res)=>{
  const client=await pool.connect();
  let inTransaction=false;
  try {
    await client.query("BEGIN");
    inTransaction=true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('winter-concert'))");
    const booking=(await client.query("SELECT * FROM bookings WHERE id=$1 AND user_id=$2 FOR UPDATE",[req.params.id,(req as any).user.id])).rows[0];
    if (!booking) {await client.query("ROLLBACK");inTransaction=false;return res.status(404).json({error:"Booking not found"});}
    if (booking.status!=="PAID") {await client.query("ROLLBACK");inTransaction=false;return res.status(409).json({error:"Booking is not paid"});}
    const seatIds=req.body.seats;
    if (!Array.isArray(seatIds) || seatIds.length === 0 || seatIds.length > 6 || seatIds.some((id: unknown) => typeof id !== "string")) {
      await client.query("ROLLBACK");inTransaction=false;
      return res.status(400).json({error:"Choose one or more booking seats to cancel"});
    }
    const uniqueSeatIds = [...new Set(seatIds as string[])];
    let refund=0;
    const cancelledAt = serverNow();
    const event=(await client.query("SELECT starts_at FROM events WHERE id=$1",[booking.event_id])).rows[0];
    for (const seatId of uniqueSeatIds) {
      const bs=(await client.query("SELECT * FROM booking_seats WHERE booking_id=$1 AND seat_id=$2 AND cancelled_at IS NULL",[booking.id,seatId])).rows[0];
      if (!bs) {
        await client.query("ROLLBACK");inTransaction=false;
        return res.status(409).json({error:`Seat ${seatId} is not an active seat on this booking`});
      }
      refund += refundPerSeat(Number(bs.net_price_poisha),new Date(event.starts_at),cancelledAt);
      await client.query("UPDATE booking_seats SET cancelled_at=$1 WHERE booking_id=$2 AND seat_id=$3",[cancelledAt,booking.id,seatId]);
      await client.query("UPDATE seats SET status='AVAILABLE' WHERE id=$1",[seatId]);
      await client.query("DELETE FROM hold_seats WHERE hold_id=$1 AND seat_id=$2",[booking.hold_id,seatId]);
    }
    if (refund > 0) {
      await client.query(
        "INSERT INTO fake_refunds(id,booking_id,amount_poisha,seats) VALUES($1,$2,$3,$4)",
        [randomUUID(), booking.id, refund, uniqueSeatIds]
      );
    }
    const remaining=(await client.query("SELECT count(*)::int AS n FROM booking_seats WHERE booking_id=$1 AND cancelled_at IS NULL",[booking.id])).rows[0].n;
    if (remaining===0) await client.query("UPDATE bookings SET status='CANCELLED' WHERE id=$1",[booking.id]);
    if (remaining===0 && booking.hold_id) await client.query("UPDATE holds SET status='CANCELLED' WHERE id=$1",[booking.hold_id]);
    await client.query("COMMIT");
    inTransaction=false;
    broadcast({ type: "booking_changed", bookingId: booking.id, status: remaining === 0 ? "CANCELLED" : "PAID" });
    res.json({refundPoisha:refund});
  } catch(error){
    if(inTransaction) await client.query("ROLLBACK");
    console.error("Booking cancellation failed:",error);
    res.status(500).json({error:"Cancellation failed"});
  } finally{client.release();}
});

app.get("/bookings/:id",auth,async(req,res)=>{
  const r=await pool.query("SELECT * FROM bookings WHERE id=$1 AND user_id=$2",[req.params.id,(req as any).user.id]);
  if(!r.rows[0])return res.status(404).json({error:"Booking not found"});
  const seats=await pool.query("SELECT bs.seat_id,bs.net_price_poisha,bs.cancelled_at FROM booking_seats bs WHERE bs.booking_id=$1",[req.params.id]);
  res.json({...r.rows[0],seats:seats.rows});
});

app.get("/organizer/events/:eventId/reports/daily",auth,async(req,res)=>{
  if(!(await requireEventOrganizer(req,res)))return;
  const from = typeof req.query.from === "string" ? req.query.from : "2026-01-01";
  const to = typeof req.query.to === "string" ? req.query.to : "2027-01-01";
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!validDate(from) || !validDate(to) || from > to
    || Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 365 * 86_400_000) {
    return res.status(400).json({ error: "from and to must be valid dates no more than 366 days apart" });
  }
  try {
    const result = await pool.query(`
      WITH days AS (
        SELECT generate_series($2::date,$3::date,INTERVAL '1 day')::date AS day
      ), sales AS (
        SELECT (paid_at AT TIME ZONE 'Asia/Dhaka')::date AS day,
          count(*)::int AS bookings,
          sum(payable_poisha)::bigint AS revenue_poisha
        FROM bookings
        WHERE event_id=$1 AND paid_at IS NOT NULL
          AND paid_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Dhaka')
          AND paid_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')
        GROUP BY 1
      ), refunds AS (
        SELECT (created_at AT TIME ZONE 'Asia/Dhaka')::date AS day,
          sum(amount_poisha)::bigint AS refunds_paid_poisha
        FROM fake_refunds
        WHERE booking_id IN (SELECT id FROM bookings WHERE event_id=$1)
          AND created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Dhaka')
          AND created_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Dhaka')
        GROUP BY 1
      )
      SELECT to_char(days.day,'YYYY-MM-DD') AS day,
        coalesce(sales.bookings,0)::int AS bookings,
        coalesce(sales.revenue_poisha,0)::bigint AS revenue_poisha,
        coalesce(refunds.refunds_paid_poisha,0)::bigint AS refunds_paid_poisha
      FROM days
      LEFT JOIN sales USING(day)
      LEFT JOIN refunds USING(day)
      ORDER BY days.day
    `,[req.params.eventId,from,to]);
    res.json({days:result.rows});
  } catch (error) {
    console.error("Could not load daily organizer report:", error);
    res.status(500).json({ error: "Could not load daily report" });
  }
});

app.get("/organizer/events/:eventId/reports/sections",auth,async(req,res)=>{
  if(!(await requireEventOrganizer(req,res)))return;
  const r=await pool.query(`
    SELECT sec.id,sec.name,count(s.id)::int AS capacity,
      count(*) FILTER (WHERE s.status='SOLD')::int AS sold,
      round(100.0*count(*) FILTER (WHERE s.status='SOLD')/nullif(count(s.id),0),2) AS occupancy
    FROM sections sec JOIN seats s ON s.section_id=sec.id
    WHERE sec.event_id=$1 GROUP BY sec.id,sec.name ORDER BY sec.name`,[req.params.eventId]);
  res.json({sections:r.rows});
});

app.get("/organizer/events/:eventId/bookings",auth,async(req,res)=>{
  if(!(await requireEventOrganizer(req,res)))return;
  const limit = Number(req.query.limit ?? 50);
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const status = typeof req.query.status === "string" ? req.query.status : "";
  const from = typeof req.query.from === "string" ? req.query.from : "";
  const to = typeof req.query.to === "string" ? req.query.to : "";
  const allowedStatuses = new Set(["PENDING","PAID","FAILED","EXPIRED","REFUND_DUE","REFUND_MARKED","CANCELLED"]);
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100
    || search.length > 254
    || (status && !allowedStatuses.has(status))
    || (from && !validDate(from))
    || (to && !validDate(to))
    || (from && to && from > to)) {
    return res.status(400).json({ error: "Invalid booking filters or page size" });
  }
  let cursor: { createdAt: string; id: string } | null = null;
  if (typeof req.query.cursor === "string") {
    try {
      const parsed = JSON.parse(Buffer.from(req.query.cursor, "base64url").toString("utf8"));
      if (typeof parsed.createdAt !== "string" || Number.isNaN(Date.parse(parsed.createdAt))
        || typeof parsed.id !== "string" || !parsed.id) throw new Error("Invalid cursor");
      cursor = { createdAt: parsed.createdAt, id: parsed.id };
    } catch {
      return res.status(400).json({ error: "Invalid booking cursor" });
    }
  }
  try {
    const result = await pool.query(`
      SELECT b.id,b.status,b.payable_poisha,b.payment_error,b.created_at,
        u.email,u.name
      FROM bookings b JOIN users u ON u.id=b.user_id
      WHERE b.event_id=$1
        AND ($2::text IS NULL OR u.email ILIKE $2)
        AND ($3::text IS NULL OR b.status=$3)
        AND ($4::date IS NULL OR (b.created_at AT TIME ZONE 'Asia/Dhaka')::date >= $4::date)
        AND ($5::date IS NULL OR (b.created_at AT TIME ZONE 'Asia/Dhaka')::date <= $5::date)
        AND ($6::timestamptz IS NULL OR (b.created_at,b.id)<($6::timestamptz,$7::text))
      ORDER BY b.created_at DESC,b.id DESC
      LIMIT $8
    `,[
      req.params.eventId,
      search ? `%${search}%` : null,
      status || null,
      from || null,
      to || null,
      cursor?.createdAt || null,
      cursor?.id || null,
      limit + 1
    ]);
    const hasMore = result.rows.length > limit;
    const rows = hasMore ? result.rows.slice(0, limit) : result.rows;
    const last = rows.at(-1);
    const nextCursor = hasMore && last
      ? Buffer.from(JSON.stringify({ createdAt: last.created_at, id: last.id })).toString("base64url")
      : null;
    res.json({
      bookings: rows.map(({ created_at: _createdAt, ...booking }) => booking),
      limit,
      nextCursor
    });
  } catch (error) {
    console.error("Could not load organizer bookings:", error);
    res.status(500).json({ error: "Could not load bookings report" });
  }
});

app.patch("/organizer/events/:eventId/seats/:seatId/status", auth, async (req, res) => {
  if (!(await requireEventOrganizer(req, res))) return;
  const status = req.body.status;
  if (status !== "AVAILABLE" && status !== "SOLD") {
    return res.status(400).json({ error: "Seat status must be AVAILABLE or SOLD" });
  }

  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [req.params.eventId]);
    await expireHolds(client);
    const seat = (await client.query(
      "SELECT id,status FROM seats WHERE id=$1 AND event_id=$2 FOR UPDATE",
      [req.params.seatId, req.params.eventId]
    )).rows[0];
    if (!seat) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(404).json({ error: "Seat not found" });
    }
    if (seat.status === "HELD") {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(409).json({ error: "A seat with an active hold cannot be changed" });
    }
    const activeBooking = await client.query(`
      SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id=bs.booking_id
      WHERE bs.seat_id=$1 AND bs.cancelled_at IS NULL
        AND b.status IN ('PENDING','PAID','REFUND_DUE')
      LIMIT 1
    `, [seat.id]);
    if (activeBooking.rowCount) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(409).json({ error: "A seat belonging to an active booking cannot be changed" });
    }
    if (seat.status !== status) {
      await client.query("UPDATE seats SET status=$2 WHERE id=$1", [seat.id, status]);
      await client.query(`
        INSERT INTO organizer_seat_changes(id,event_id,seat_id,organizer_id,from_status,to_status)
        VALUES($1,$2,$3,$4,$5,$6)
      `, [randomUUID(), req.params.eventId, seat.id, (req as any).user.id, seat.status, status]);
    }
    await client.query("COMMIT");
    inTransaction = false;
    res.json({ seatId: seat.id, status });
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK");
    console.error("Could not update organizer seat status:", error);
    res.status(500).json({ error: "Could not update seat status" });
  } finally {
    client.release();
  }
});

app.patch("/organizer/events/:eventId/seats/:seatId/status", auth, async (req, res) => {
  if (!(await requireEventOrganizer(req, res))) return;
  const status = req.body.status;
  if (status !== "AVAILABLE" && status !== "SOLD") {
    return res.status(400).json({ error: "Seat status must be AVAILABLE or SOLD" });
  }

  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [req.params.eventId]);
    await expireHolds(client);
    const seat = (await client.query(
      "SELECT id,status FROM seats WHERE id=$1 AND event_id=$2 FOR UPDATE",
      [req.params.seatId, req.params.eventId]
    )).rows[0];
    if (!seat) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(404).json({ error: "Seat not found" });
    }
    if (seat.status === "HELD") {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(409).json({ error: "A seat with an active hold cannot be changed" });
    }
    const activeBooking = await client.query(`
      SELECT 1 FROM booking_seats bs JOIN bookings b ON b.id=bs.booking_id
      WHERE bs.seat_id=$1 AND bs.cancelled_at IS NULL
        AND b.status IN ('PENDING','PAID','REFUND_DUE')
      LIMIT 1
    `, [seat.id]);
    if (activeBooking.rowCount) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(409).json({ error: "A seat belonging to an active booking cannot be changed" });
    }
    if (seat.status !== status) {
      await client.query("UPDATE seats SET status=$2 WHERE id=$1", [seat.id, status]);
      await client.query(`
        INSERT INTO organizer_seat_changes(id,event_id,seat_id,organizer_id,from_status,to_status)
        VALUES($1,$2,$3,$4,$5,$6)
      `, [randomUUID(), req.params.eventId, seat.id, (req as any).user.id, seat.status, status]);
    }
    await client.query("COMMIT");
    inTransaction = false;
    res.json({ seatId: seat.id, status });
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK");
    console.error("Could not update organizer seat status:", error);
    res.status(500).json({ error: "Could not update seat status" });
  } finally {
    client.release();
  }
});

app.patch("/organizer/events/:eventId/bookings/:bookingId/refund/complete", auth, async (req, res) => {
  if (!(await requireEventOrganizer(req, res))) return;
  const client = await pool.connect();
  let inTransaction = false;
  try {
    await client.query("BEGIN");
    inTransaction = true;
    const booking = (await client.query(
      "SELECT id,status,payable_poisha FROM bookings WHERE id=$1 AND event_id=$2 FOR UPDATE",
      [req.params.bookingId, req.params.eventId]
    )).rows[0];
    if (!booking) {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(404).json({ error: "Booking not found" });
    }
    if (booking.status !== "REFUND_DUE") {
      await client.query("ROLLBACK");
      inTransaction = false;
      return res.status(409).json({ error: "Only bookings with a refund due can be marked refunded" });
    }
    const seats = await client.query(
      "SELECT seat_id FROM booking_seats WHERE booking_id=$1 AND cancelled_at IS NULL ORDER BY seat_id",
      [booking.id]
    );
    await client.query(
      "INSERT INTO fake_refunds(id,booking_id,amount_poisha,seats) VALUES($1,$2,$3,$4)",
      [randomUUID(), booking.id, booking.payable_poisha, seats.rows.map((seat: { seat_id: string }) => seat.seat_id)]
    );
    await client.query("UPDATE bookings SET status='REFUND_MARKED' WHERE id=$1", [booking.id]);
    await client.query("COMMIT");
    inTransaction = false;
    broadcast({ type: "booking_changed", bookingId: booking.id, status: "REFUND_MARKED" });
    res.json({ bookingId: booking.id, status: "REFUND_MARKED", refundPoisha: Number(booking.payable_poisha) });
  } catch (error) {
    if (inTransaction) await client.query("ROLLBACK");
    console.error("Could not mark simulated refund complete:", error);
    res.status(500).json({ error: "Could not complete the simulated refund" });
  } finally {
    client.release();
  }
});

wss.on("connection",(socket,req)=>{
  const token = readSessionToken(req.headers.cookie);
  if (!token) { socket.close(1008,"Authentication required"); return; }
  pool.query(
    "SELECT 1 FROM auth_sessions WHERE token_hash=$1 AND expires_at>NOW()",
    [hashSessionToken(token)]
  ).then(result=>{
    if (!result.rows[0]) socket.close(1008,"Session expired");
    else {
      sockets.add(socket);
      socket.send(JSON.stringify({ type: "resync" }));
    }
  }).catch(()=>socket.close(1011,"Authentication failed"));
  socket.on("close",()=>sockets.delete(socket));
});

const port=Number(process.env.PORT||4000);
async function startServer() {
  await seed();
  await startSeatChangeListener();
  httpServer.listen(port,()=>console.log(`Concert API listening on ${port}`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startServer().catch(error => {
    console.error("Could not start the Concert API:", error);
    process.exit(1);
  });
}
