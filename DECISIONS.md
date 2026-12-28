# Decisions and checkpoints

## C1
Row E is empty. The two hold requests can simultaneously reserve E-1/E-2 and E-4/E-5, leaving E-3 isolated. Locking only requested seats misses the cross-request interaction. The implementation takes the event-scoped transaction advisory lock, expires holds, and re-evaluates the event's seat map before committing either whole selection. The database unique key on active hold seats is a second line of defense against seat duplication.

## C2
Floats represent many decimal fractions approximately, so repeated percentage calculations can drift by a poisha or cross the final whole-BDT rounding boundary. TC-11's amount after the group discount is BDT 4,128.96. The 2.5% service fee is BDT 103.224, rounded half-up to BDT 103.22 (above the BDT 40 minimum and below the BDT 150 cap). VAT is 5% of BDT 4,232.18 (discounted amount plus rounded service fee), or BDT 211.609, rounded half-up to BDT 211.61.

## C3
The webhook transaction changes the booking to PAID, records the event as processed, and inserts one durable ticket-outbox row atomically. If the API crashes after commit but before returning 2xx, the gateway retries the same event. The retry is recorded as another receipt, deduplicated by the unique event ID, and acknowledged without applying payment twice. The background worker later reads the committed outbox row, inserts tickets using the unique `(booking_id,seat_id)` key, and marks the outbox complete. If the worker crashes, the incomplete row is retried safely.

## C4
Keyset/cursor pagination is preferable at deep pages because `OFFSET 5000` must walk and discard earlier rows. The booking report now orders by `(created_at DESC,id DESC)` and uses an indexed tuple cursor to fetch the next bounded page, so it seeks from the prior page's last key instead of skipping thousands of records.

## D1
The database uses a transaction-level advisory lock for each event plus a unique active hold-seat constraint. The advisory lock is shared by direct reservations, expiry, payment, cancellation, organizer seat changes and waitlist offers, so each inventory decision sees committed state. Historical booking-seat pairs remain unique per booking, allowing the same seat to be legitimately resold after cancellation; the event lock and sold-seat check protect the active sale. I rejected application-only checks because they fail under simultaneous transactions.

## D2
I chose to block a selection that would create a new lonely free seat, but allow a seat that was already lonely before the selection. This preserves TC-02 and TC-03 while avoiding an unnecessary blanket block on already-lonely seats.

## D3
If the hold expires and every seat is still free, the successful late webhook can mark the booking paid and sell those seats. If any seat has been sold, the late booking becomes `REFUND_DUE`; the customer is told that seats are unavailable and a refund is required.

## D4
States are `PENDING`, `PAID`, `FAILED`, `EXPIRED`, `REFUND_DUE`, `REFUND_MARKED`, and `CANCELLED`. The allowed transitions are `PENDING -> PAID | FAILED | EXPIRED | REFUND_DUE`, `FAILED -> PAID | EXPIRED | REFUND_DUE`, `EXPIRED -> PAID | FAILED | REFUND_DUE`, `PAID -> CANCELLED`, and `REFUND_DUE -> REFUND_MARKED`; `CANCELLED` and `REFUND_MARKED` are terminal. PostgreSQL's transition trigger rejects every other edge, while transactions, row locks, and unique event/ticket keys protect concurrent webhook handling.

## D5
The mobile map puts the seat grid and live status first, uses a row/seat label plus an accessible text state, and keeps selection controls below. It avoids horizontal scrolling at 360 px. I dropped a miniature venue map in favor of labeled rows because it was harder to understand on a small phone. The repository’s mobile and desktop screenshots of the running 2D seat map are under `docs/`.

## D6
The browser reconnect handler reloads the complete seat snapshot when a connection opens, and also polls while disconnected. It compares the snapshot with local selection, names newly unavailable seats, and retains unaffected selections. WebSocket messages have no sequence here, so the snapshot is the catch-up boundary; a production version would add an increasing event sequence and reject stale state.

## D7
First the database connection pool and WebSocket fan-out would saturate, followed by Postgres transaction contention and the Next.js origin. The order of changes is CDN/cache and seat snapshot caching, read replicas or partitioned event rooms, WebSocket backpressure/Redis pub-sub, more API instances, then database sharding or per-event split as the final scale step.
