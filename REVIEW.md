# Appendix D code review

1. **create_hold L3, client-supplied identity** — A customer can book as any user ID, impersonating them, and inventory/audit records become wrong. Fetch the authenticated user from the session/JWT instead of request data.
2. **create_hold L5-L10, row-by-row mutation** — Holding one seat then failing another leaves a partial hold. Wrap the whole selection in one transaction and validate/insert atomically.
3. **create_hold L6-L8, race between check and insert** — A non-atomic race check allows two requests to hold the same seat. Use a transaction/advisory lock or row-lock plus database constraints.
4. **create_hold L6/L9, repeated `datetime.now()`** — Separate wall-clock reads can create inconsistent expiry boundaries and lack an injectable server clock. Use one centralized UTC time value and Asia/Dhaka only for business-day/display rules.
5. **create_hold L11-L12, float prices** — Binary float values lose money precision and can produce incorrect fee/VAT totals. Store and calculate integer poisha with half-up rounding.
6. **create_hold, no idempotency key** — Double-click retries create duplicate holds/bookings. Persist and enforce an `(event,user,idempotency_key)` unique key.
7. **create_hold L3-L4, no max-seat/event validation** — The request can exceed six seats or mix events. Validate the count and verify every seat belongs to the event before mutation.
8. **create_hold L5-L10, no lonely-seat check** — The code permits seats that leave new singleton free seats. Implement the pre-selection and post-selection seat-map comparison.
9. **payment_webhook L16-L17, JSON-reparsed body** — `json.dumps(body)` does not preserve raw whitespace/order, so a correct gateway signature can be rejected and a changed character signed incorrectly. HMAC the raw request body.
10. **payment_webhook L16-L18, missing timestamp verification** — Replay and stale webhook attacks are accepted. Add a signed Unix timestamp window of five minutes.
11. **payment_webhook L18-L21, direct status assignment** — A failed event delivered after success changes paid back to failed. Only permit transitions and give success precedence.
12. **payment_webhook L22, synchronous ticket email** — A crash/retry can send duplicate emails and there is no ticket transaction. Record an outbox/job and create tickets once with unique constraints.
13. **payment_webhook L16-L22, amount not checked** — A valid signature for the wrong amount confirms a booking. Compare webhook amount to stored whole-BDT payable.
14. **sales_report L29-L31, raw SQL interpolation** — `event_id` and `day` are exploitable for SQL injection. Use bound parameters and strict date parsing.
15. **sales_report L25-L29, missing authorization** — A customer can call the organizer report. Check the server role and event ownership.
16. **sales_report L32-L38, N+1 queries** — Fetching bookings then seat relations causes a query count proportional to result size. Use aggregations and joins with keyed indexes.
17. **sales_report L29-L31, no timezone conversion** — `created_at::date` groups UTC instead of Asia/Dhaka. Group by an Asia/Dhaka timestamptz expression.
18. **sales_report L29-L39, no pagination** — Large result sets overload memory and exceed 300 ms. Use bounded keyset pagination and aggregate materialized data.
