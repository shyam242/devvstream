# Dhaka Winter Concert

An Express + PostgreSQL ticketing system with a Next.js seat map, a fake payment gateway with signed webhooks, customer accounts, an organizer dashboard, and a Redis-backed waitlist worker.

## Stack
- API: Node.js, Express, TypeScript, `pg`
- Database: PostgreSQL 16
- Live updates: WebSocket
- Background jobs: BullMQ on Redis
- UI: Next.js with a cinematic booking intro, interactive Three.js venue map, and 3D ticket model

## Start

Copy `.env.example` to `.env` (PowerShell: `Copy-Item .env.example .env`). The local Compose setup enables the fake gateway and uses the Appendix C test secret by default. You can set `FAKE_PAYMENT_WEBHOOK_SECRET` to a private local value; never commit `.env` or use the default test secret outside local development. The fake gateway never collects card details or moves real money.

```sh
docker compose up --build
```

Open `http://localhost:3000`. The API is at `http://localhost:4000`.

The Compose stack waits for PostgreSQL health, runs the migration CLI, and starts the API and Redis worker. The web UI supports customer signup/sign-in, a scroll-driven cinematic intro, event-data-driven section pricing, seat holds, fake checkout, an interactive 3D venue map with a keyboard-accessible 2D fallback, 3D tickets for paid bookings, partial or full booking cancellation with recorded simulated refunds, the FIFO waitlist, in-app notifications, and an organizer dashboard. BDT is displayed as the currency; calculations and storage use integer poisha (100 poisha = 1 BDT). Large poisha amounts use K shorthand, show any leftover poisha separately, and retain the exact BDT equivalent beneath; accessible labels include the full integer-poisha value. The organizer dashboard includes sales/occupancy analytics, bookings and payment issues, a 2D/3D seat view, manual seat status controls, and simulated refund completion for bookings awaiting a refund. Active customer holds and paid bookings cannot be overridden. The venue map uses live seat availability; drag to orbit, Shift-drag to pan, and use the wheel to zoom. Fake checkout offers four outcomes: succeed, fail, deliver the same success event three times in parallel, or deliver success after nine minutes.

Local seeded sign-in accounts (development only):

| Role | Email | Password |
|---|---|---|
| Customer | `seed-customer@seed.invalid` | `ConcertDemo!2026` |
| Organizer | `seed-organizer@seed.invalid` | `OrganizerDemo!2026` |

These are public demo credentials, not production credentials. The organizer account is assigned to the seeded Winter Concert event.

The payment worker signs the exact raw webhook body with HMAC-SHA256 over `{timestamp}.{body}` and posts it to `POST /webhooks/payment`. The receiver checks the `X-Timestamp` against the server clock (five-minute tolerance), verifies `X-Signature` in constant time, records every delivery, and processes each event ID once. Failed deliveries retry up to five times with exponential delays and a fresh signature/timestamp. Successful bookings enter a PostgreSQL ticket outbox so a worker crash cannot lose ticket creation.

### Pricing, refunds, and booking states

All stored and calculated money is integer poisha. `price_booking(seats, promotions, coupon, at)` is pure and receives section early-bird rates and event promotions loaded from PostgreSQL; it has no database or clock dependency. Promotion codes, rates, caps, minimums and time windows live in the `event_promotions` table, while each section's early-bird eligibility/rate is in `sections.early_bird_rate_bps`. `at` is the hold creation time from the injectable server clock. The engine applies per-seat early bird, the larger eligible group/coupon discount (P2 wins ties), bounded service fee, VAT, and whole-BDT payable rounding in that order. Percentage calculations round half-up to a poisha. The booking discount is allocated to seats by largest remainder, so the seat net prices exactly equal the discounted subtotal. The customer can apply a coupon to an active hold using the server-priced `POST /holds/:holdId/price` preview before checkout. Cancellation refunds use each cancelled seat's net price: 90% at least 72 hours before the event, 50% at least 24 hours before it, and 0% closer to the start; the service fee and VAT are not refunded.

The database rejects illegal booking status changes and records status history. Allowed transitions are `PENDING -> PAID | FAILED | EXPIRED | REFUND_DUE`, `FAILED -> PAID | EXPIRED | REFUND_DUE`, `EXPIRED -> PAID | FAILED | REFUND_DUE`, `PAID -> CANCELLED`, and `REFUND_DUE -> REFUND_MARKED`. `CANCELLED` and `REFUND_MARKED` are terminal. A correctly signed late success can still fulfill an expired booking if every seat remains free (or held by that booking); otherwise the booking becomes `REFUND_DUE` and the customer is told to contact the organizer. The organizer can then record completion of a full simulated refund.

Payment state and the ticket-outbox row are committed together. If the API commits and crashes before replying to the gateway, the gateway retries; the duplicate event is acknowledged without repeating the payment transition. The durable ticket outbox remains available to the worker, which inserts tickets idempotently and marks the outbox complete. Thus neither the lost response nor a crash before an external job is queued can lose ticket creation.

Seat changes are broadcast from PostgreSQL after commit, including worker and organizer changes. WebSocket reconnect triggers a full REST resync; while disconnected, the UI refreshes availability periodically. Organizer seat edits are audited, and active holds/booking seats are protected.

### Docker Desktop troubleshooting

If Compose reports `unexpected EOF` and `docker version` cannot reach the server, start or restart Docker Desktop and wait until `docker info` responds before retrying `docker compose up --build -d`. Redis messages such as `Background saving terminated with success` indicate a successful save and are not, by themselves, errors.

Customer accounts are self-registered. To grant organizer access, register a customer account and run:

```sh
docker compose exec api npm run promote-organizer -- organizer@example.com
```

For local API development, start PostgreSQL and Redis, then run `npm run build --prefix api`, `npm run migrate --prefix api`, and `npm run dev --prefix api`. Configure the local `DATABASE_URL`, `REDIS_URL`, `FAKE_PAYMENT_ENABLED=true`, and `FAKE_PAYMENT_WEBHOOK_SECRET` in the shell.

The hold endpoint applies a per-account limit of 10 new idempotency keys per one-minute server-time window; retries with an existing key return the original hold and do not consume another slot.

## Tests
```sh
npm test
npm run answers
npm run build --prefix api
npm run build --prefix web
```
The pricing, password-hash, and webhook-signature tests run without infrastructure. The PostgreSQL integration tests exercise the real HTTP hold and webhook routes with parallel connections for TC-05, TC-06, TC-07 and TC-16. Run all tests, including those database tests, against the Compose database with:

```sh
docker compose exec -T api npm test
```

The test suite skips only its PostgreSQL integration test when neither `TEST_DATABASE_URL` nor `DATABASE_URL` is configured. Test execution results and explicit coverage gaps are recorded in [result.md](./result.md).

## 200,000-row benchmark

After starting the local Compose stack, seed a separate, additive large-test event and run the actual HTTP report endpoints with:

```sh
docker compose exec api npm run seed-large
docker compose exec api npm run benchmark
```

The seed command creates 200,000 paid bookings, associated seats and tickets for `bulk-event` (it does not delete existing data). The benchmark makes seven HTTP requests to each daily, section and keyset-paginated booking report endpoint, reports every sample and the median, checks each median against the 300 ms target, and prints before/after `EXPLAIN ANALYZE` plans for daily aggregation and deep cursor pagination. Run only on a development database; the fixture remains until manually removed.

## API
- `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`
- `GET /events/:eventId/summary` (public event title, date, sections, prices, and per-booking seat limit)
- `GET /events/:eventId/seats`
- `POST /holds` (requires `Idempotency-Key`), `GET /holds`, `POST /holds/:holdId/price` (coupon preview)
- `POST /bookings`, `GET /bookings/:id/payment`
- `GET /bookings`
- `POST /fake-gateway/bookings/:id/action`
- `POST /webhooks/payment`
- `POST /bookings/:id/cancel`
- `GET /waitlist`, `POST /waitlist`, `POST /waitlist/:id/claim`, `DELETE /waitlist/:id`
- `GET /notifications`, `PATCH /notifications/:id/read`
- `GET /organizer/events/:eventId/reports/daily`
- `GET /organizer/events/:eventId/reports/sections`
- `GET /organizer/events/:eventId/bookings`
- `PATCH /organizer/events/:eventId/seats/:seatId/status` (`AVAILABLE` or `SOLD`)
- `PATCH /organizer/events/:eventId/bookings/:bookingId/refund/complete`
- `WS /ws` (authenticated live seat and booking updates)

## Architecture
```text
                         ┌───────────────┐
                         │ Next.js UI    │
                         │ 2D / 3D seats │
                         └───────┬───────┘
                           REST │ WebSocket
                         ┌───────▼───────┐
                         │ Express API   │
                         └───┬───────┬───┘
                             │       │ jobs
                 ┌───────────▼──┐  ┌─▼────────────┐
                 │ PostgreSQL   │  │ Redis/BullMQ │
                 │ holds, money│  │ waitlist and │
                 │ outboxes     │  │ payment jobs │
                 └──────────────┘  └──────────────┘
```

## Schema and constraints
The migration CLI manages `users`, `auth_sessions`, `events`, `event_promotions`, `sections`, `seats`, `holds`, `hold_seats`, `hold_rate_limits`, `bookings`, `booking_seats`, booking status history, organizer seat-change audit, payment webhook receipts and processed-event keys, payment and ticket outboxes, fake refunds, `tickets`, `waitlist_entries`, and `notifications`.

Important database protections and indexes:

- `seats` has a unique `(event_id,row_label,number)` location and `(event_id,status,row_label,number)` availability index.
- `holds` has a unique `(event_id,user_id,idempotency_key)` key; `hold_seats.seat_id` is unique for active holds and `booking_seats` has a `(booking_id,seat_id)` primary key. Hold creation, expiry and booking fulfillment run in an event-scoped PostgreSQL advisory-lock transaction, with unique active-seat constraints as a second line of defense.
- `events.max_seats_per_booking` and waitlist seat counts have bounded `CHECK` constraints. Seat and event references are foreign keys.
- Booking status has a `CHECK` constraint plus a transition trigger and append-only status history. Payment references, webhook event IDs, ticket `(booking_id,seat_id)` and ticket-outbox booking IDs are unique.
- Money columns use integer poisha (`BIGINT`); section prices and event promotion values are read from the database.
- Report indexes cover event/status/cursor order, paid booking dates, seat availability, refund lookup and trigram email search. Deep booking pages use `(created_at,id)` keyset cursors rather than `OFFSET`.

Authentication uses an opaque random session token in an `HttpOnly; SameSite=Lax` cookie; only its SHA-256 hash is stored in PostgreSQL. The browser does not store bearer tokens in local storage. Browser mutations also require the session's CSRF token.

## Trade-offs
Payments are simulated only and must not be used to collect real money. The local Compose secret is a public test value; production deployment requires a separately managed secret and an actual payment provider integration. Waitlist notifications are in-app only; no email provider is configured. Organizer accounts are provisioned explicitly rather than through public signup.

## Unfinished / verification limits
`npm test` covers pricing, authentication primitives, webhook signing and the concurrency/payment acceptance tests TC-05/06/07/16 when run with PostgreSQL. The remaining Section 9 scenarios are not all automated end-to-end yet; see [result.md](./result.md) for what has actually been run and what remains. The latest host-specific benchmark measurements are recorded there and in [PERFORMANCE.md](./PERFORMANCE.md).

## Seat-map screenshots
- [Mobile, 360 px](docs/mobile-seat-map.png)
- [Desktop, 1280 px](docs/desktop-seat-map.png)

## Actual hours
Not tracked accurately in this workspace; record the actual hours spent before submission rather than estimating.
