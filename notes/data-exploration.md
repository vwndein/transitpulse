# Data exploration — Valley Metro GTFS-Realtime (Dec 7, 2026, ~10:20 AM MST)

## Feed freshness
- Feed lag at fetch time: 1–17 s (median ~11 s)
- Consecutive feed timestamps differ by 15–41 s at a 30 s polling cadence; never a repeated timestamp
- Decision: poll every 15 s, deduplicate on (vehicle_id, vehicle_timestamp)

## Volume
- ~620 vehicles per snapshot on a weekday morning
- ~18–19% of vehicles have no trip_id (entity ids prefixed `RTVP:V:` vs `RTVP:T:` for vehicles on a trip)
- Decision: store all vehicles for the live map; exclude no-trip vehicles from delay analysis

## Fields available per vehicle
- trip: trip_id, route_id, direction_id
- position: latitude, longitude, bearing, speed (m/s), odometer (m)
- current_status (INCOMING_AT / STOPPED_AT), stop_id, current_stop_sequence
- per-vehicle timestamp (a few seconds older than the feed header timestamp)
- vehicle: id, label

## Implications
- stop_id + current_status are provided, so stop-level arrival detection does not need to be inferred from coordinates alone
- Static GTFS (routes, stops, trips, stop_times) includes both bus (route_type 3) and light rail (route_type 0)

## Stale vehicles (found Dec 7 while running the worker)
- Some vehicles report a timestamp 5–10 minutes older than the feed header (e.g. rows at 20:08 UTC when the worker started at 20:18 UTC)
- Throughput once stable: ~1,400 rows/minute (~2M rows/day) after deduplication
- TODO Step 4: drop or flag positions whose vehicle timestamp lags the feed header by more than a threshold
