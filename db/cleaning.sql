CREATE OR REPLACE VIEW clean_positions AS
SELECT vp.*
FROM vehicle_positions vp
WHERE vp.ingested_at - vp.observed_at <= interval '2 minutes'      -- drop stale reports (p99 staleness = 41 s)
  AND ST_Y(vp.geom::geometry) BETWEEN 33.0 AND 34.0                 -- inside Phoenix metro (also drops (0,0))
  AND ST_X(vp.geom::geometry) BETWEEN -112.9 AND -111.3
  AND (vp.speed_mps IS NULL OR vp.speed_mps <= 40);                 -- physically plausible

CREATE MATERIALIZED VIEW IF NOT EXISTS stop_arrivals AS
WITH stopped AS (
  SELECT cp.vehicle_id, cp.observed_at, cp.trip_id, cp.route_id, cp.stop_id,
         extract(epoch FROM (cp.observed_at AT TIME ZONE 'America/Phoenix')::time)::int AS local_secs
  FROM clean_positions cp
  WHERE cp.current_status = 'STOPPED_AT'
    AND cp.trip_id IS NOT NULL
    AND cp.stop_id IS NOT NULL
),
matched AS (
  -- Feed current_stop_sequence is unreliable (~15% point ~26 km away), so match on stop_id.
  -- If a stop appears twice in a trip (loop routes), keep the visit closest in time.
  SELECT DISTINCT ON (s.vehicle_id, s.observed_at)
         s.*, st.stop_sequence, st.arrival_secs
  FROM stopped s
  JOIN stop_times st ON st.trip_id = s.trip_id AND st.stop_id = s.stop_id
  WHERE st.arrival_secs IS NOT NULL
  ORDER BY s.vehicle_id, s.observed_at, abs(s.local_secs - st.arrival_secs % 86400)
),
with_day AS (
  -- service day: trips scheduled past midnight (>= 24:00:00) belong to the previous day
  SELECT m.*,
         ((m.observed_at AT TIME ZONE 'America/Phoenix')::date
           - CASE WHEN m.arrival_secs >= 86400 THEN 1 ELSE 0 END) AS service_date
  FROM matched m
),
first_arrival AS (
  -- first STOPPED_AT report per trip, stop and service day = arrival time
  SELECT DISTINCT ON (trip_id, stop_sequence, service_date) *
  FROM with_day
  ORDER BY trip_id, stop_sequence, service_date, observed_at
),
scheduled AS (
  SELECT fa.*,
         (fa.service_date::timestamp + make_interval(secs => fa.arrival_secs))
           AT TIME ZONE 'America/Phoenix' AS scheduled_at
  FROM first_arrival fa
)
SELECT trip_id, stop_sequence, stop_id, route_id, vehicle_id, service_date,
       observed_at AS arrived_at, scheduled_at,
       extract(epoch FROM observed_at - scheduled_at)::int AS delay_secs
FROM scheduled;

CREATE UNIQUE INDEX IF NOT EXISTS stop_arrivals_key
  ON stop_arrivals (trip_id, stop_sequence, service_date);
