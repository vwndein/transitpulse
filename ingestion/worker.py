import logging, os, signal, time
from datetime import datetime, timezone

import psycopg
import requests
from dotenv import load_dotenv
from google.transit import gtfs_realtime_pb2

load_dotenv()
FEED_URL = os.environ["VEHICLE_POSITIONS_URL"]
DATABASE_URL = os.environ["DATABASE_URL"]
POLL_SECONDS = int(os.environ.get("POLL_SECONDS", "15"))

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("worker")

INSERT_SQL = """
INSERT INTO vehicle_positions
  (observed_at, vehicle_id, trip_id, route_id, stop_id, stop_sequence,
   current_status, speed_mps, bearing, geom)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (vehicle_id, observed_at) DO NOTHING
"""

Status = gtfs_realtime_pb2.VehiclePosition.VehicleStopStatus
running = True


def request_stop(signum, frame):
    global running
    running = False
    log.info("shutdown requested")


signal.signal(signal.SIGINT, request_stop)
signal.signal(signal.SIGTERM, request_stop)


def fetch_feed():
    resp = requests.get(FEED_URL, timeout=10)
    resp.raise_for_status()
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.ParseFromString(resp.content)
    return feed


def to_rows(feed):
    rows = []
    for e in feed.entity:
        if not e.HasField("vehicle"):
            continue
        v = e.vehicle
        if not v.HasField("position") or not v.vehicle.id:
            continue
        ts = v.timestamp or feed.header.timestamp
        has_trip = v.HasField("trip")
        rows.append((
            datetime.fromtimestamp(ts, tz=timezone.utc),
            v.vehicle.id,
            (v.trip.trip_id or None) if has_trip else None,
            (v.trip.route_id or None) if has_trip else None,
            v.stop_id or None,
            v.current_stop_sequence if v.HasField("current_stop_sequence") else None,
            Status.Name(v.current_status) if v.HasField("current_status") else None,
            v.position.speed if v.position.HasField("speed") else None,
            v.position.bearing if v.position.HasField("bearing") else None,
            f"SRID=4326;POINT({v.position.longitude} {v.position.latitude})",
        ))
    return rows


def main():
    conn = None
    backoff = POLL_SECONDS
    log.info("worker started, polling every %ss", POLL_SECONDS)
    while running:
        started = time.monotonic()
        try:
            if conn is None or conn.closed:
                conn = psycopg.connect(DATABASE_URL, autocommit=True)
                log.info("connected to database")
            feed = fetch_feed()
            rows = to_rows(feed)
            with conn.transaction(), conn.cursor() as cur:
                cur.executemany(INSERT_SQL, rows)
                inserted = cur.rowcount
            lag = int(time.time()) - feed.header.timestamp
            log.info("vehicles=%d inserted=%d duplicates=%d feed_lag_s=%d",
                     len(rows), inserted, len(rows) - inserted, lag)
            backoff = POLL_SECONDS
        except (requests.RequestException, psycopg.OperationalError) as exc:
            log.warning("poll failed: %s (retry in %ss)", exc, backoff)
            if isinstance(exc, psycopg.OperationalError) and conn is not None:
                conn.close()
                conn = None
            time.sleep(backoff)
            backoff = min(backoff * 2, 60)
            continue
        time.sleep(max(0.0, POLL_SECONDS - (time.monotonic() - started)))
    if conn is not None:
        conn.close()
    log.info("worker stopped")


if __name__ == "__main__":
    main()