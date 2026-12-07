import csv, os, sys
from pathlib import Path

import psycopg
from dotenv import load_dotenv

load_dotenv()
GTFS_DIR = Path(sys.argv[1] if len(sys.argv) > 1 else "data/gtfs")


def rows(name):
    with open(GTFS_DIR / name, newline="", encoding="utf-8-sig") as f:
        yield from csv.DictReader(f)


def to_secs(t):
    if not t:
        return None
    h, m, s = map(int, t.strip().split(":"))
    return h * 3600 + m * 60 + s


def nullable(v):
    return v if v not in (None, "") else None


with psycopg.connect(os.environ["DATABASE_URL"]) as conn, conn.cursor() as cur:
    cur.execute("TRUNCATE stop_times, trips, stops, routes")

    with cur.copy("COPY routes (route_id, route_short_name, route_long_name, route_type) FROM STDIN") as cp:
        for r in rows("routes.txt"):
            cp.write_row((r["route_id"], nullable(r.get("route_short_name")),
                          nullable(r.get("route_long_name")), int(r["route_type"])))

    with cur.copy("COPY stops (stop_id, stop_name, geom) FROM STDIN") as cp:
        for r in rows("stops.txt"):
            if not r.get("stop_lat") or not r.get("stop_lon"):
                continue
            cp.write_row((r["stop_id"], nullable(r.get("stop_name")),
                          f"SRID=4326;POINT({r['stop_lon']} {r['stop_lat']})"))

    with cur.copy("COPY trips (trip_id, route_id, service_id, direction_id, shape_id) FROM STDIN") as cp:
        for r in rows("trips.txt"):
            d = nullable(r.get("direction_id"))
            cp.write_row((r["trip_id"], r["route_id"], r["service_id"],
                          int(d) if d is not None else None, nullable(r.get("shape_id"))))

    with cur.copy("COPY stop_times (trip_id, stop_sequence, stop_id, arrival_secs, departure_secs) FROM STDIN") as cp:
        for r in rows("stop_times.txt"):
            cp.write_row((r["trip_id"], int(r["stop_sequence"]), r["stop_id"],
                          to_secs(r.get("arrival_time")), to_secs(r.get("departure_time"))))

    for table in ("routes", "stops", "trips", "stop_times"):
        cur.execute(f"SELECT count(*) FROM {table}")
        print(f"{table}: {cur.fetchone()[0]:,} rows")
