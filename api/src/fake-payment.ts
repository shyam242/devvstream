import { createHmac, timingSafeEqual } from "node:crypto";

export type FakePaymentEvent = {
  event_id: string;
  type: "payment.succeeded" | "payment.failed";
  payment_ref: string;
  amount: number;
};

export function signPaymentWebhook(secret: string, timestamp: string, rawBody: Buffer | string) {
  return createHmac("sha256", secret)
    .update(timestamp)
    .update(".")
    .update(rawBody)
    .digest("hex");
}

export function verifyPaymentWebhookSignature(
  secret: string,
  timestamp: string | undefined,
  signature: string | undefined,
  rawBody: Buffer,
  now: Date
) {
  if (!timestamp || !/^\d+$/.test(timestamp)) return false;
  if (!signature || !/^[\da-f]{64}$/i.test(signature)) return false;
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds)
    || Math.abs(Math.floor(now.getTime() / 1000) - timestampSeconds) > 5 * 60) {
    return false;
  }
  const expected = Buffer.from(signPaymentWebhook(secret, timestamp, rawBody), "hex");
  const received = Buffer.from(signature, "hex");
  return expected.length === received.length && timingSafeEqual(expected, received);
}
