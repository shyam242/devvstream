# STAGE. — Dhaka Winter Concert

**Life is better live.**

STAGE is a full-stack concert booking platform built around a simple idea: finding a seat should feel like part of the event itself, but buying that seat should be reliable. A cinematic, scroll-driven opening leads into an interactive 3D venue, while the backend handles concurrent reservations, exact pricing, simulated payments and live availability.

The project was built for the Dhaka Winter Concert full-stack assessment. The seeded event takes place on **15 January 2027 at 7:00 PM (Asia/Dhaka)**, with 158 seats across three sections.

![STAGE opening sequence — Dhaka Winter Concert ticket](docs/intro-ticket.webp)

## Public demo login

These accounts are provided for testing the demo deployment.

| Role | Email | Password |
| --- | --- | --- |
| Organizer | `organizer@gmail.com` | `qwerty123456789` |
| Test customer | `test@gmail.com` | `test12345678` |

These credentials are intentionally public and are for the demo environment only.

## A look inside

### From the invitation to the venue

The opening ticket rotates into the VIP, Gold and Silver experiences. Visitors can skip the intro at any time and go directly to booking.

![Ticket transformation — VIP, Gold and Silver](docs/intro-ticket-tiers.webp)

### Find your place

The venue supports 3D seat selection, orbiting, zooming and a 2D map for a more direct booking experience. The order panel shows selected seats, active holds, a countdown and coupon controls.

![Interactive 3D venue and active hold](docs/venue-3d.webp)

### Behind the stage

The organizer has a separate workspace for daily sales, bookings, seat occupancy, payment issues and simulated refunds.

![Organizer dashboard — Behind the Stage](docs/organizer-dashboard.webp)

## Run it locally

**Prerequisites:** Git, Docker and Docker Compose (Docker Desktop is fine on Windows).

```bash
git clone https://github.com/shyam242/devvstream.git
cd devvstream
docker compose up --build
```

From a clean clone, `docker compose up` also builds missing images and starts the same stack. The explicit `--build` is useful after changing the code.

For local configuration, optionally copy `.env.example` to `.env` (`Copy-Item .env.example .env` in PowerShell or `cp .env.example .env` in Bash). Compose supplies development defaults, waits for PostgreSQL and Redis, runs the migrations, and starts the API, worker and Next.js application. The API seeds the event and demo accounts on the first startup; subsequent startup preserves existing venue configuration.

| Service | Address |
| --- | --- |
| Web application | http://localhost:3000 |
| REST API | http://localhost:4000 |
| API health check | http://localhost:4000/health |
| WebSocket | ws://localhost:4000/ws |

### Local Docker demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Customer | `seed-customer@seed.invalid` | `ConcertDemo!2026` |
| Organizer | `seed-organizer@seed.invalid` | `OrganizerDemo!2026` |

These are public, seeded development credentials. The organizer is assigned to the Winter Concert event. Customers can also register their own account. To grant an existing account organizer access locally:

```bash
docker compose exec api npm run promote-organizer -- organizer@example.com
```

To stop the application without removing the PostgreSQL volume, use `docker compose down`. If Docker Desktop is not running or Compose reports an unexpected EOF, check `docker info` before rebuilding.

## What the application does

| Customer | Organizer |
| --- | --- |
| Explore the event and its sections | View event-specific sales and occupancy |
| Choose seats in a 3D or 2D map | Search and filter booking records |
| Hold seats for eight minutes and preview coupons | Inspect payment failures and refund-due bookings |
| Use the simulated payment gateway | Review and audit permitted seat status changes |
| View 3D tickets and cancel individual seats or the entire booking | Record completion of simulated refunds |
| Join a section waitlist and receive in-app notifications | Monitor live seat availability |

### Booking rules

- A hold is atomic: either all selected seats are reserved or none are.
- The seeded event allows up to six seats per booking, with the limit loaded from the event configuration.
- A selection must not create a new isolated free seat. An already isolated seat may still be booked.
- An expired hold can be reclaimed during a new hold request without waiting for the worker.
- An `Idempotency-Key` protects retries from creating duplicate holds, even after expiry. Reusing a key for a different selection is rejected. New keys are rate-limited to 10 per account per minute, including rejected seat selections.

## Technology stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js, React, TypeScript |
| Animation and 3D | GSAP, Lenis, Three.js |
| API | Node.js, Express, TypeScript, node-postgres |
| Database | PostgreSQL 16 |
| Real-time updates | WebSocket, PostgreSQL LISTEN/NOTIFY |
| Background processing | Redis 7, BullMQ |
| Testing | Node.js test runner, tsx, real PostgreSQL integration tests |
| Local deployment | Docker Compose |

## Architecture

```mermaid
flowchart TD
    U["Customer / Organizer"] --> WEB["Next.js web application"]
    WEB <-->|"REST + authenticated WebSocket"| API["Express API"]
    API <-->|"Transactions, sessions, queries"| DB[("PostgreSQL")]
    DB -->|"LISTEN / NOTIFY after commit"| API
    REDIS[("Redis / BullMQ")] <-->|"Recurring jobs"| WORKER["Background worker"]
    WORKER <-->|"Payment and ticket outboxes; waitlist"| DB
    WORKER -->|"Signed simulated payment webhook"| API
```

Docker Compose also includes a one-off migration service that runs before the API and worker start. The worker periodically processes payment deliveries, creates tickets and sweeps the waitlist. PostgreSQL holds the durable booking and payment state rather than relying on the queue alone.

### Handling concurrent reservations

An application-level availability check is not enough: two customers could read the same free seat before either has committed. The hold route takes a PostgreSQL transaction advisory lock keyed by event ID, releases expired holds, checks the complete selection and evaluates the lonely-seat rule before committing. A unique active hold-seat key provides another safeguard.

Locking the event rather than only the selected seats also prevents conflicting changes to neighbouring seats, an important edge case for the lonely-seat rule. All inventory-changing paths share the same event lock, including expiry, waitlist offers, cancellation and payment. The trade-off is additional contention during a popular event's sale; finer-grained row locking would increase concurrency but requires careful coordination across rows.

### Real-time seat map

Seat-status changes are published by a PostgreSQL trigger and broadcast over WebSocket after commit. When the browser reconnects, it fetches a fresh REST snapshot instead of assuming every message was received. The UI preserves unaffected selections and uses a periodic availability refresh while disconnected. The 2D map provides a keyboard-friendly alternative to WebGL.

### Payment lifecycle

Checkout uses a **simulated payment gateway only**. There is no real card collection or movement of money. The four options are successful payment, failed payment, duplicate success delivery (three parallel webhooks), and success after nine minutes.

The worker signs the exact raw request body with HMAC-SHA256 using `${timestamp}.${rawBody}`. The receiver checks the five-minute timestamp window, verifies the signature in constant time, records webhook receipts, compares the payment amount to the booking payable, and deduplicates processed event IDs.

The booking becomes paid only after a verified success webhook. Payment confirmation and the durable ticket outbox are committed together; the worker creates tickets idempotently using a unique booking/seat key. Late success can fulfill an expired booking if the seats are still available; otherwise the payment is marked `REFUND_DUE` for the organizer to resolve. A later failure cannot downgrade an already paid booking.

### Authentication and access control

The app uses opaque sessions instead of JWTs. The browser receives an HttpOnly, SameSite=Lax cookie (Secure in production); PostgreSQL stores the SHA-256 hash of the session token. Passwords use salted scrypt hashing, and authenticated mutations require a CSRF token. REST booking lookups are scoped to the customer, and organizer routes check event ownership. WebSocket connections validate the session and requested event before joining an event-scoped live feed; booking changes are limited to the owning customer and authorized event organizer. Sessions were chosen because they can be revoked on logout without putting a long-lived bearer token into browser storage.

## Pricing and refunds

All monetary calculations use integer **poisha** (100 poisha = 1 BDT). The pure function `price_booking(seats, promotions, coupon, at)` in [api/src/pricing.ts](api/src/pricing.ts) has no database or clock dependency; promotions and section prices are supplied from PostgreSQL. The price is evaluated at hold creation time. New holds also capture their seat prices and promotions so a later configuration change cannot alter the quote.

| Section | Rows | Capacity | Base price (BDT) |
| --- | --- | ---: | ---: |
| VIP | A–B | 20 | 3,500 |
| GOLD | C–F | 48 | 2,250 |
| SILVER | G, H, J–M | 90 | 1,275 |

These are the seeded venue values, not a fixed UI seating grid.

The engine applies early-bird discounts first, then the larger eligible group or coupon discount (group wins ties), then the service fee and VAT. Each percentage calculation rounds half-up to a poisha, and the final payable is rounded to a whole BDT. The booking discount is distributed across seats using the largest-remainder method to preserve the exact discounted subtotal.

Refunds are calculated from each cancelled seat's net price:

| Time before the event | Refund |
| --- | ---: |
| At least 72 hours | 90% |
| At least 24 hours, under 72 hours | 50% |
| Under 24 hours | 0% |

Service fees and VAT are not refunded. Cancelled seats return to sale. All refund records represent simulated payments.

## Database schema and protections

The numbered SQL migrations in [api/migrations](api/migrations) define the schema and indexes.

| Tables / relationship | Protection or purpose |
| --- | --- |
| `users`, `auth_sessions` | Unique email; hashed session token primary key; session expiry index |
| `events` → `sections` → `seats` | Foreign keys, unique event/row/seat number, availability index |
| `event_promotions` | Event/code primary key; bounded rates, minimums and optional caps |
| `holds` → `hold_seats` | Unique event/user/idempotency key; immutable requested-seat history and pricing snapshot; unique active hold seat; event advisory lock |
| `hold_rate_limits` | Per-user request window and count |
| `bookings` → `booking_seats` | Unique payment reference, composite booking/seat key, net prices and cancellation timestamps |
| `booking_status_history` | Status check and transition trigger record changes and reject illegal edges |
| `payment_webhook_receipts`, `processed_payment_events` | Delivery history and unique processed event ID |
| `payment_delivery_outbox`, `ticket_outbox`, `tickets` | Durable delivery state, unique ticket-outbox booking key and booking/seat ticket key |
| `fake_refunds`, `organizer_seat_changes` | Refund ledger and seat-change audit trail |
| `waitlist_entries`, `notifications` | FIFO queue index, unique active user/event/section entry and in-app alerts |

Monetary columns use BIGINT. Report indexes cover paid dates, event/status and creation-time cursors, section/seat status, refund lookup and trigram email search. Booking pagination uses the indexed `(created_at, id)` cursor instead of deep OFFSET scans.

Booking states: `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUND_DUE`, `REFUND_MARKED`, and `CANCELLED`. Allowed transitions are documented in [DECISIONS.md](DECISIONS.md) and enforced by a database trigger.

## Tests

Once Compose is running, execute the test suite with one command:

```bash
docker compose exec -T api npm test
```

This includes real HTTP requests and parallel PostgreSQL connections for TC-05, TC-06, TC-07 and TC-16, plus regression cases for expiry, idempotency, rate limits, frozen pricing, out-of-order payment, unauthorized access and late-payment conflicts. Unit tests cover lonely-seat selection, exact pricing/refund boundaries, authentication and signatures. The standalone root `npm test` command skips the PostgreSQL integration group if neither `TEST_DATABASE_URL` nor `DATABASE_URL` is configured.

The original full local Compose run on 27 December 2026 was **16 passed, 0 failed, 0 skipped**. The expanded suite must be rerun against Compose to verify the new integration cases; the latest standalone verification is documented in result.md. Neither run establishes complete end-to-end coverage of all 22 acceptance scenarios. See [result.md](result.md) for the exact coverage and gaps.

For a local Node.js development environment, install the package dependencies in the root, `api` and `web` directories with `npm ci` before running the scripts. Calculate the answers and build both applications with:

```bash
npm run answers
npm run build
```

## Performance: 200,000 bookings

The benchmark adds a separate `bulk-event` fixture. Use a development database, since the fixture persists after the test.

```bash
docker compose exec -T api npm run seed-large
docker compose exec -T api npm run benchmark
```

The organizer reports aggregate sales by Asia/Dhaka business day, include zero-sales days, calculate occupancy and refunds, and provide cursor-paginated bookings with email and date/status filters.

| HTTP report | Median | Slowest sample |
| --- | ---: | ---: |
| Daily revenue (366 days) | 60.65 ms | 92.61 ms |
| Section occupancy | 68.70 ms | 79.98 ms |
| Bookings (100 rows) | 5.31 ms | 9.63 ms |

All recorded samples were below the 300 ms target on the local test host. Deep cursor pagination improved from 34.183 ms with a sequential scan and sort to 0.271 ms using an index-only scan. These numbers are from the repository's existing measured run, not a production performance guarantee. The full-year daily aggregation still used a sequential scan. See [PERFORMANCE.md](PERFORMANCE.md) for the query-plan observations and [result.md](result.md) for all measurements.

## API reference

| Area | Endpoints |
| --- | --- |
| Accounts | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` |
| Event | `GET /events/:eventId/summary`, `GET /events/:eventId/seats` |
| Holds | `POST /holds`, `GET /holds`, `POST /holds/:holdId/price` |
| Bookings | `POST /bookings`, `GET /bookings`, `GET /bookings/:id`, `GET /bookings/:id/payment`, `POST /bookings/:id/cancel` |
| Payments | `POST /fake-gateway/bookings/:id/action`, `POST /webhooks/payment` |
| Waitlist | `GET /waitlist`, `POST /waitlist`, `POST /waitlist/:id/claim`, `DELETE /waitlist/:id` |
| Notifications | `GET /notifications`, `PATCH /notifications/:id/read` |
| Organizer reports | `GET /organizer/events/:eventId/reports/daily`, `GET /organizer/events/:eventId/reports/sections`, `GET /organizer/events/:eventId/bookings` |
| Organizer actions | `PATCH /organizer/events/:eventId/seats/:seatId/status`, `PATCH /organizer/events/:eventId/bookings/:bookingId/refund/complete` |
| Real-time | `WS /ws` |

## Configuration and deployment

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string for the worker |
| `WEB_ORIGIN` | Allowed frontend origin for CORS |
| `PORT` | API listening port |
| `NEXT_PUBLIC_API_URL` | Frontend API base URL, set before building the frontend |
| `FAKE_PAYMENT_ENABLED` | Enables the simulated payment flow |
| `FAKE_PAYMENT_WEBHOOK_SECRET` | Shared backend/worker signing secret |
| `FAKE_PAYMENT_LATE_DELAY_MS` | Delay for the late-payment scenario (default 540000) |
| `PAYMENT_WEBHOOK_URL` | Worker destination for signed webhooks |

The local stack uses the Appendix C test secret by default. Use a separate randomly generated secret for any hosted demo and never commit your `.env`. The demo should use an isolated database and always-on worker if delayed payments are being evaluated. A split deployment needs a compatible cookie/origin setup and a live WebSocket-capable API.

## Repository layout

```text
.
├── api/
│   ├── migrations/          # PostgreSQL schema, constraints and indexes
│   ├── src/                 # API, pricing, auth, payment jobs, waitlist
│   └── test/                # Unit and PostgreSQL integration tests
├── web/
│   └── app/                 # Next.js pages, cinematic intro, 2D/3D venue
├── docs/                    # Product screenshots and seat-map evidence
├── docker-compose.yml
├── DECISIONS.md
├── ANSWERS.md
├── PERFORMANCE.md
├── REVIEW.md
└── result.md
```

## Assessment documents

- [DECISIONS.md](DECISIONS.md) — D1–D7 decisions and C1–C4 checkpoints.
- [ANSWERS.md](ANSWERS.md) — Q1–Q7 calculations and reproduction command.
- [PERFORMANCE.md](PERFORMANCE.md) — Report benchmark and query-plan comparison.
- [REVIEW.md](REVIEW.md) — Review of the supplied Appendix D code.
- [result.md](result.md) — Test results, responsive checks and remaining verification work.

### Seat-map evidence

| Desktop (1280 px) | Mobile (360 px) |
| --- | --- |
| ![Desktop 2D seat map](docs/desktop-seat-map.png) | ![Mobile 2D seat map](docs/mobile-seat-map.png) |

## Trade-offs and unfinished work

- The seeded concert is the default event; alternative venues can be opened with `/?eventId=EVENT_ID`. Sections, rows, prices and promotions are database-backed, and locks and WebSocket subscriptions are scoped to the event. There is no event discovery or event-creation UI.
- WebSocket delivery uses event-scoped subscriptions and full snapshot recovery, not a persisted sequence/replay log. Cross-instance session revocation and streaming backpressure are still production hardening work.
- The waitlist and notifications are in-app; the first eligible queued customer receives a legal consecutive selection before a new hold can take those seats. Non-consecutive waitlist allocations, email and a real payment provider are outside the assessment scope.
- The complete TC-01–TC-22 acceptance suite is not yet automated. Full browser reconnect, keyboard-only and WCAG contrast checks, late-payment recovery and payment/seat race edge cases remain to be verified. The existing benchmark does not establish a production SLA or separately verify constant SQL query counts.
- The event-wide hold lock favors correctness for the demo over maximum throughput. Scaling to thousands of simultaneous viewers would require more granular concurrency control and dedicated event-based WebSocket fan-out.

**Actual time spent:** 21+ hours.

---

Built by Shyam Kumar.
