CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- Static GTFS
CREATE TABLE IF NOT EXISTS routes (
  route_id         TEXT PRIMARY KEY,
  route_short_name TEXT,
  route_long_name  TEXT,
  route_type       SMALLINT NOT NULL      -- 0 = light rail, 3 = bus
);

CREATE TABLE IF NOT EXISTS stops (
  stop_id   TEXT PRIMARY KEY,
  stop_name TEXT,
  geom      GEOGRAPHY(POINT, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS stops_geom_idx ON stops USING GIST (geom);

CREATE TABLE IF NOT EXISTS trips (
  trip_id      TEXT PRIMARY KEY,
  route_id     TEXT NOT NULL REFERENCES routes,
  service_id   TEXT NOT NULL,
  direction_id SMALLINT,
  shape_id     TEXT
);

CREATE TABLE IF NOT EXISTS stop_times (
  trip_id        TEXT NOT NULL REFERENCES trips,
  stop_sequence  INT  NOT NULL,
  stop_id        TEXT NOT NULL REFERENCES stops,
  arrival_secs   INT,   -- seconds after service-day midnight; can exceed 86400
  departure_secs INT,
  PRIMARY KEY (trip_id, stop_sequence)
);

-- Real-time
CREATE TABLE IF NOT EXISTS vehicle_positions (
  observed_at    TIMESTAMPTZ NOT NULL,   -- per-vehicle timestamp from the feed
  vehicle_id     TEXT NOT NULL,
  trip_id        TEXT,
  route_id       TEXT,
  stop_id        TEXT,
  stop_sequence  INT,
  current_status TEXT,
  speed_mps      REAL,
  bearing        REAL,
  geom           GEOGRAPHY(POINT, 4326) NOT NULL,
  ingested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (vehicle_id, observed_at)  -- dedup key decided in Step 1
);
SELECT create_hypertable('vehicle_positions', 'observed_at',
                         chunk_time_interval => INTERVAL '1 day',
                         if_not_exists => TRUE);
