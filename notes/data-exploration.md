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

## Data quality (Dec 7, ~127K positions)
| Issue | Rows | Share | Handling |
|---|---|---|---|
| No trip_id | 15,666 | 12.4% | Keep for live map, exclude from delay analysis |
| Stale > 5 min (ingested_at - observed_at) | 1 | ~0% | Filter at 2 min |
| Outside Phoenix bounding box | 135 | 0.1% | All at (0, 0) "Null Island" from 13 vehicles = GPS failure; filter |
| Speed > 40 m/s (~90 mph) | 6 | ~0% | Filter |
| trip_id missing from static schedule | 0 | 0% | Real-time and static GTFS fully consistent |

- Staleness at ingestion: p50 22 s, p90 33 s, p99 41 s -> stale threshold set to 2 minutes

## Feed stop_sequence is unreliable
- 10,583 STOPPED_AT positions: 100% join to stop_times on (trip_id, stop_sequence), but only 85.1% agree on stop_id
- All ~1,590 disagreements are buses; not an off-by-one (feed sequence is 38–109 steps behind)
- GPS as ground truth: median distance to the stop_id stop = 8 m, to the stop_sequence stop = 26 km; stop_id is closer in 100% of cases
- Decision: trust stop_id, derive stop_sequence from the static schedule via (trip_id, stop_id)

## First delay numbers (Dec 7 afternoon, ~2.5 h of data)
- 1,805 stop arrivals; median delay -54 s (early), mean -1.1 min, p10 -278 s, p90 +141 s; 0 rows off by more than 1 h
- Open question: buses look early on average. Off-peak timing or measurement bias? Re-check in Step 6 with multi-day data and peak hours

## Light rail lacks stop status (found Dec 13 via /vehicles/latest)
- Light rail / streetcar vehicles (route_type 0: A, B, S) report stop_id and bearing but current_status = null and speed = null
- Only buses (route_type 3) report STOPPED_AT / INCOMING_AT
- Impact: stop_arrivals (based on STOPPED_AT) currently contains buses only
- Option for Step 6: detect light rail arrivals by GPS distance to the stop (e.g. < 30 m)
