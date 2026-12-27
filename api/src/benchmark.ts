import { performance } from "node:perf_hooks";
import { httpServer } from "./server.js";
import { pool } from "./db.js";
import { createSession, hashSessionToken, sessionCookie } from "./auth.js";
import { seedLarge } from "./seed-large.js";

const summarizePlan = (payload: any) => {
  const visit = (node: any): any => ({
    node: node["Node Type"],
    index: node["Index Name"] || undefined,
    actualRows: node["Actual Rows"],
    actualMs: node["Actual Total Time"],
    children: node.Plans?.map(visit)
  });
  const plan = payload[0];
  return {
    plan: visit(plan.Plan),
    executionMs: plan["Execution Time"]
  };
};

await seedLarge();
const session = await createSession("bulk-organizer");
const tokenHash = hashSessionToken(session.token);
await new Promise<void>((resolve, reject) => {
  httpServer.once("error", reject);
  httpServer.listen(0, "127.0.0.1", () => {
    httpServer.removeListener("error", reject);
    resolve();
  });
});

const address = httpServer.address();
if (!address || typeof address === "string") throw new Error("Could not start report benchmark server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function measureEndpoint(path: string) {
  const durations: number[] = [];
  let groups = 0;
  for (let attempt = 0; attempt < 7; attempt++) {
    const started = performance.now();
    const response = await fetch(`${baseUrl}${path}`, {
      headers: { Cookie: sessionCookie(session.token) }
    });
    const elapsedMs = Number((performance.now() - started).toFixed(2));
    if (!response.ok) throw new Error(`${path} returned ${response.status}: ${await response.text()}`);
    const body = await response.json() as { days?: unknown[]; sections?: unknown[]; bookings?: unknown[] };
    durations.push(elapsedMs);
    groups = body.days?.length ?? body.sections?.length ?? body.bookings?.length ?? 0;
  }
  durations.sort((a, b) => a - b);
  return {
    medianMs: durations[Math.floor(durations.length / 2)],
    maxMs: durations.at(-1),
    medianUnder300ms: durations[Math.floor(durations.length / 2)] < 300,
    groups,
    samplesMs: durations
  };
}

const client = await pool.connect();
let beforePlan: unknown;
let afterPlan: unknown;
let cursorBeforePlan: unknown;
let cursorAfterPlan: unknown;
try {
  await client.query("BEGIN");
  await client.query(`
    CREATE TEMP TABLE bench_bookings (
      event_id TEXT NOT NULL,
      id TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL,
      paid_at TIMESTAMPTZ NOT NULL,
      payable_poisha BIGINT NOT NULL
    ) ON COMMIT DROP
  `);
  await client.query(`
    INSERT INTO bench_bookings(event_id,id,created_at,paid_at,payable_poisha)
    SELECT 'bulk-event','bulk-booking-'||n,
      TIMESTAMPTZ '2026-01-01 00:00:00+00' + (n % 365) * INTERVAL '1 day',
      TIMESTAMPTZ '2026-01-01 00:00:00+00' + (n % 365) * INTERVAL '1 day',
      376700
    FROM generate_series(1,200000) AS n
  `);
  const dailyExplainSql = `
    EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)
    SELECT (paid_at AT TIME ZONE 'Asia/Dhaka')::date AS day,
      count(*)::int AS bookings,sum(payable_poisha)::bigint AS revenue_poisha
    FROM bench_bookings
    WHERE event_id='bulk-event'
      AND paid_at >= (DATE '2026-01-01'::timestamp AT TIME ZONE 'Asia/Dhaka')
      AND paid_at < (DATE '2027-01-01'::timestamp AT TIME ZONE 'Asia/Dhaka')
    GROUP BY 1
  `;
  beforePlan = (await client.query(dailyExplainSql)).rows[0]["QUERY PLAN"];
  await client.query("CREATE INDEX bench_bookings_paid_report ON bench_bookings(event_id,paid_at) INCLUDE(payable_poisha)");
  await client.query("ANALYZE bench_bookings");
  afterPlan = (await client.query(dailyExplainSql)).rows[0]["QUERY PLAN"];

  const cursorExplainSql = `
    EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON)
    SELECT id,created_at FROM bench_bookings
    WHERE event_id='bulk-event'
      AND (created_at,id)<(TIMESTAMPTZ '2026-07-20 00:00:00+00','bulk-booking-199500')
    ORDER BY created_at DESC,id DESC
    LIMIT 101
  `;
  cursorBeforePlan = (await client.query(cursorExplainSql)).rows[0]["QUERY PLAN"];
  await client.query("CREATE INDEX bench_bookings_cursor ON bench_bookings(event_id,created_at DESC,id DESC)");
  await client.query("ANALYZE bench_bookings");
  cursorAfterPlan = (await client.query(cursorExplainSql)).rows[0]["QUERY PLAN"];
  beforePlan = summarizePlan(beforePlan);
  afterPlan = summarizePlan(afterPlan);
  await client.query("COMMIT");
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  client.release();
}

try {
  const reports = {
    daily: await measureEndpoint("/organizer/events/bulk-event/reports/daily?from=2026-01-01&to=2027-01-01"),
    sections: await measureEndpoint("/organizer/events/bulk-event/reports/sections"),
    bookings: await measureEndpoint("/organizer/events/bulk-event/bookings?limit=100")
  };
  const result = {
    rows: 200000,
    reportEndpoints: reports,
    allEndpointMediansUnder300ms: Object.values(reports).every(report => report.medianUnder300ms),
    reportExplainAnalyze: {
      dailyAggregateBeforeCoveringIndex: beforePlan,
      dailyAggregateAfterCoveringIndex: afterPlan,
      bookingCursorBeforeCursorIndex: summarizePlan(cursorBeforePlan),
      bookingCursorAfterCursorIndex: summarizePlan(cursorAfterPlan)
    },
    note: "Endpoint timings are end-to-end HTTP requests on this local Compose host; repeat for stable hardware-specific measurements."
  };
  console.log(JSON.stringify(result, null, 2));
  if (!result.allEndpointMediansUnder300ms) process.exitCode = 1;
} finally {
  await new Promise<void>((resolve, reject) => httpServer.close(error => error ? reject(error) : resolve()));
  await pool.query("DELETE FROM auth_sessions WHERE token_hash=$1", [tokenHash]);
  await pool.end();
}
