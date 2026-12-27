import test from "node:test";
import assert from "node:assert/strict";
import { signPaymentWebhook, verifyPaymentWebhookSignature } from "../src/fake-payment.js";

const secret = "whsec_fullstack_test";
const timestamp = "1798700000";
const body = '{"event_id":"evt_1001","type":"payment.succeeded","payment_ref":"PAY-1001","amount":7220}';
const expectedSignature = "80b3d49b457bfe360e0575fcdb493bc3e406db312494266eddb9018c71d6d7d4";

test("signs Appendix C's webhook example exactly", () => {
  assert.equal(signPaymentWebhook(secret, timestamp, body), expectedSignature);
});

test("accepts a fresh raw-body signature and rejects modified bodies", () => {
  const rawBody = Buffer.from(body);
  assert.equal(
    verifyPaymentWebhookSignature(secret, timestamp, expectedSignature, rawBody, new Date(Number(timestamp) * 1000)),
    true
  );
  assert.equal(
    verifyPaymentWebhookSignature(secret, timestamp, expectedSignature, Buffer.from(`${body} `), new Date(Number(timestamp) * 1000)),
    false
  );
});

test("rejects timestamps more than five minutes from server time", () => {
  const signed = signPaymentWebhook(secret, timestamp, body);
  assert.equal(
    verifyPaymentWebhookSignature(secret, timestamp, signed, Buffer.from(body), new Date((Number(timestamp) + 301) * 1000)),
    false
  );
});
