# Performance results

Measured against the local Compose PostgreSQL database with the additive 200,000-booking `bulk-event` fixture. Each endpoint was called seven times over HTTP; the table reports the median and slowest sample. These are host-specific observations, not a production SLA.

| Report endpoint | Median | Slowest sample | Rows/groups returned | Median under 300 ms |
|---|---:|---:|---:|---|
| Daily, 2026-01-01 through 2027-01-01 | 60.65 ms | 92.61 ms | 366 days | Yes |
| Sections | 68.70 ms | 79.98 ms | 1 section | Yes |
| Keyset-paginated bookings, 100 rows | 5.31 ms | 9.63 ms | 100 bookings | Yes |

The measured samples were daily `58.37, 59.33, 59.56, 60.65, 68.91, 92.23, 92.61 ms`; sections `65.17, 66.52, 67.03, 68.70, 74.36, 77.73, 79.98 ms`; and bookings `3.80, 4.07, 4.69, 5.31, 5.47, 6.46, 9.63 ms`.

The benchmark's isolated 200,000-row `EXPLAIN ANALYZE` comparison measured deep cursor pagination at 34.183 ms with a sequential scan/sort (109,902 rows scanned) and 0.271 ms after adding the cursor index (index-only scan of 101 rows). For the full-year daily aggregation PostgreSQL chose a sequential scan both before and after the covering index; the plans measured 185.640 ms and 96.228 ms respectively, so the latter must not be presented as an index-driven speedup. The actual HTTP endpoint remained below the 300 ms median target.

Run `docker compose exec -T api npm run benchmark` to repeat the measurements. The complete sample list and test status are in [result.md](./result.md).
