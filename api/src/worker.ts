import { Queue, Worker } from "bullmq";
import { pool } from "./db.js";
import { deliverPaymentWebhooks, processTicketOutbox } from "./payment-jobs.js";
import { sweepWaitlist } from "./waitlist.js";

const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL is required to run the worker");
const parsedRedisUrl = new URL(redisUrl);
const connection = {
  host: parsedRedisUrl.hostname,
  port: Number(parsedRedisUrl.port || (parsedRedisUrl.protocol === "rediss:" ? 6380 : 6379)),
  username: parsedRedisUrl.username ? decodeURIComponent(parsedRedisUrl.username) : undefined,
  password: parsedRedisUrl.password ? decodeURIComponent(parsedRedisUrl.password) : undefined,
  db: parsedRedisUrl.pathname.length > 1 ? Number(parsedRedisUrl.pathname.slice(1)) : 0,
  tls: parsedRedisUrl.protocol === "rediss:" ? {} : undefined,
  maxRetriesPerRequest: null
};

const queue = new Queue("concert-background-jobs", { connection });
const worker = new Worker("concert-background-jobs", async job => {
  if (job.name === "sweep-waitlist") return sweepWaitlist();
  if (job.name === "deliver-payment-webhooks") return deliverPaymentWebhooks();
  if (job.name === "process-ticket-outbox") return processTicketOutbox();
  throw new Error(`Unknown background job: ${job.name}`);
}, { connection, concurrency: 1 });

worker.on("failed", (job, error) => {
  console.error(`Background job ${job?.name || "unknown"} failed:`, error);
});
worker.on("error", error => {
  console.error("Background worker error:", error);
});

async function shutdown() {
  await worker.close();
  await queue.close();
  await pool.end();
}

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });

await queue.upsertJobScheduler(
  "waitlist-sweep",
  { every: 5000 },
  { name: "sweep-waitlist", data: {} }
);
await queue.upsertJobScheduler(
  "payment-webhook-delivery",
  { every: 1000 },
  { name: "deliver-payment-webhooks", data: {} }
);
await queue.upsertJobScheduler(
  "ticket-outbox-processing",
  { every: 1000 },
  { name: "process-ticket-outbox", data: {} }
);
console.log("Waitlist and fake-payment workers are running.");
