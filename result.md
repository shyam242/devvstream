# Test and benchmark results

## Follow-up regression changes (28 December 2026)

Added rule tests for TC-01–04, exact pricing tests for TC-09, TC-10 and TC-13, and PostgreSQL route tests for TC-14–15, TC-17–18 and TC-20, plus fixed-price snapshots and unsuccessful hold throttling. Standalone run: **20 passed, 0 failed, 1 skipped** (PostgreSQL integration group); backend TypeScript compilation passed. The expanded PostgreSQL suite is not yet rerun in Compose. The measurements below are from the original full run.

Last run: 2026-12-27, against the local Docker Compose stack and its persistent PostgreSQL database. The test/benchmark fixture is development-only; the existing database volume and additive `bulk-event` fixture were preserved.

## Automated tests

Command: `docker compose exec -T api npm test`

**Result: 16 passed, 0 failed, 0 skipped.**

| Coverage | Result |
|---|---|
| Password hash verification | Passed |
| Appendix C HMAC example, raw-body tampering, and five-minute timestamp window | Passed |
| TC-05: 50 concurrent live hold requests; one winner and exact conflicts | Passed |
| TC-06: opposite E-row holds cannot isolate E-3 | Passed |
| TC-07: overlapping reversed seat sets have one winner without deadlock | Passed |
| Per-account hold throttling: the eleventh new hold is rejected | Passed |
| TC-16: three parallel signed payment deliveries pay once and issue one ticket | Passed |
| TC-08 and TC-11 pricing, including poisha rounding | Passed |
| P2 tie-break, coupon minimum/cutoff, discount allocation, and refund boundaries | Passed |

The PostgreSQL cases above used the real HTTP routes and database. These results do not mean every Section 9 acceptance case has been automated.

## 200,000-booking report benchmark

Command: `docker compose exec -T api npm run benchmark`

All three endpoint medians were below the 300 ms target. Timings are end-to-end local HTTP requests; samples are milliseconds.

| Endpoint | Samples | Median | Maximum |
|---|---|---:|---:|
| Daily report (366 days) | 58.37, 59.33, 59.56, 60.65, 68.91, 92.23, 92.61 | 60.65 ms | 92.61 ms |
| Section report | 65.17, 66.52, 67.03, 68.70, 74.36, 77.73, 79.98 | 68.70 ms | 79.98 ms |
| Booking report (100 rows) | 3.80, 4.07, 4.69, 5.31, 5.47, 6.46, 9.63 | 5.31 ms | 9.63 ms |

### Query-plan observations

- Deep cursor pagination: sequential scan plus sort read 109,902 rows and took 34.183 ms; with the cursor index the plan used an index-only scan for 101 rows and took 0.271 ms.
- Full-year daily aggregation: the optimizer chose a sequential scan both before and after adding the covering index. The recorded plans took 185.640 ms and 96.228 ms respectively. Since both plans used sequential scans and this isolated comparison is sensitive to cache state, it does not demonstrate an index-driven improvement.

## UI evidence

Captured the signed-in customer seat map at desktop 1280 px and mobile 360 px viewport widths using the running local app. The screenshots show the loaded 2D map and poisha pricing controls. At 360 px, the document width stayed at 360 px and an available seat toggled using the Space key:

- [Desktop seat map](docs/desktop-seat-map.png)
- [Mobile seat map](docs/mobile-seat-map.png)

This is a focused keyboard activation check, not a full keyboard-only booking walkthrough. Assistive-technology behavior, WCAG contrast, and live multi-client WebSocket recovery remain unverified.

## Responsive layout checks

Browser viewport checks found no horizontal page overflow on the customer booking screen at 320, 360, 480, 640, 768, 900, 1024, and 1280 px; the checkout screen also fit at 320, 360, 640, 768, and 1280 px. The organizer shell and navigation fit at 320, 360, 640, 700, 760, 768, 900, and 1280 px. At widths through 760 px, the organizer sidebar changes to a wrapping top navigation with 44 px controls.

Reduced-motion styles were verified at desktop width as well as mobile, so the preference is no longer restricted to narrow screens.

## Not covered by this run

- The test command does not provide complete end-to-end coverage for every TC-01–TC-22 requirement.
- Full browser acceptance checks for all booking/organizer flows, keyboard-only navigation, contrast, refresh/reconnect behavior, and payment-late/seat-reacquisition outcomes remain to be run.
- Benchmark values are specific to this local host and should be rerun on the submission target if a hardware-specific claim is required.
