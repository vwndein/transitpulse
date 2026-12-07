# Design decisions

## Ingestion
- **Poll every 15 s.** The feed refreshes roughly every 15–20 s (lag 1–17 s); polling faster wastes requests, slower loses updates.
- **Idempotent writes.** Primary key (vehicle_id, observed_at) + ON CONFLICT DO NOTHING; re-polling an unchanged snapshot inserts nothing (~20% of polls are fully duplicate).
- **Capped exponential backoff (15 s -> 60 s).** A 5-minute cap lost ~3m45s of data after a short DB outage; 60 s bounds the loss.
- **Bulk load static GTFS with COPY.** 921K stop_times rows load in 8.5 s.

## Storage
- **TimescaleDB hypertable (1-day chunks)** for ~2M position rows/day; PostGIS geography for distance queries in meters.
- **GTFS times stored as seconds after service-day midnight**, because times can exceed 24:00:00.
- **No foreign key from vehicle_positions to trips**, so real-time rows are never dropped by schedule mismatches (measured mismatch: 0%).

## Cleaning
- **Clean via a view, never delete raw data.** Rules can change without data loss.
- **Stale threshold 2 min.** Staleness p99 = 41 s.
- **Drop (0, 0) coordinates and speeds > 40 m/s.** 0.1% of rows, all GPS failures.
- **Trust stop_id, not the feed's current_stop_sequence.** In ~15% of STOPPED_AT rows they disagree; GPS shows the stop_id stop is 8 m away (median) vs 26 km for the sequence stop.
