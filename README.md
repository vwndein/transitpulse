# TransitPulse

![CI](https://github.com/vwndein/transitpulse/actions/workflows/ci.yml/badge.svg)

**Live map of every Valley Metro bus and light rail vehicle in Phoenix, updated in real time.**

🔗 **Live demo:** https://transitpulsephoenix.vercel.app/

![TransitPulse live map](docs/screenshot.png)

TransitPulse ingests Valley Metro's GTFS-Realtime feed around the clock, stores every vehicle position in a time-series database, and streams changes to the browser over WebSocket. It also matches positions to the published schedule to measure how early or late each bus actually arrives.

## Architecture

```mermaid
flowchart LR
    F[Valley Metro<br/>GTFS-Realtime feed] -->|poll every 15 s| W[Ingestion worker<br/>Python]
    W -->|idempotent insert| DB[(Postgres 16<br/>TimescaleDB + PostGIS)]
    DB --> API[FastAPI<br/>REST + WebSocket]
    API --> C[Caddy<br/>auto HTTPS]
    C -->|wss://, field-level deltas| WEB[Next.js + MapLibre<br/>on Vercel]
```

The worker, database, API and Caddy run as Docker Compose services on one AWS EC2 instance (t4g.small, ARM). The frontend is deployed on Vercel and redeploys on every push to `main`.

## Highlights

| | |
|---|---|
| Vehicles tracked | ~620 on weekdays, ~360 on Sundays |
| Ingestion | every 15 s, about 1–2 million rows per day |
| `GET /vehicles/latest` | 364 vehicles in 31 ms |
| WebSocket bandwidth | **72.8% less** than resending full snapshots |
| Restart behaviour | worker survives database outages and reboots, no duplicate rows |

## Engineering decisions

The full reasoning is in [DECISIONS.md](DECISIONS.md). The most interesting ones:

- **Don't trust the feed's `stop_sequence`.** About 15% of "stopped at" records had a stop sequence pointing to a stop a median of **26 km** away, while `stop_id` pointed to a stop a median of **8 m** away. Arrival events are matched on `stop_id` instead.
- **Field-level deltas over WebSocket.** A new client gets one full snapshot, then only the fields that changed for each vehicle every 5 s. Per-vehicle deltas saved 48.7% of bandwidth; field-level deltas saved 72.8%.
- **Idempotent ingestion.** Positions are keyed on `(vehicle_id, observed_at)` with `ON CONFLICT DO NOTHING`, so retries and overlapping polls never create duplicates. Backoff is capped at 60 s, after a 5-minute cap lost almost 4 minutes of data in a failure test.
- **Cleaning in a view, not by deleting rows.** Stale timestamps, `(0, 0)` coordinates and impossible speeds are filtered in `clean_positions`, so raw data stays available for later analysis.
- **Reproducible CI.** The npm lockfile is generated on Linux, because a lockfile created on macOS was missing Linux-only optional packages and broke `npm ci` in CI.

## Tech stack

- **Ingestion:** Python 3.12, `gtfs-realtime-bindings`, psycopg 3
- **Storage:** PostgreSQL 16, TimescaleDB hypertables (1-day chunks), PostGIS
- **API:** FastAPI, Uvicorn, connection pooling, WebSocket broadcast hub
- **Frontend:** Next.js (App Router, TypeScript), Tailwind, MapLibre GL, OpenFreeMap tiles
- **Infrastructure:** Docker Compose, AWS EC2, Caddy (Let's Encrypt), Vercel
- **Quality:** pytest, ESLint, GitHub Actions

## Run locally

Requirements: Docker, Python 3.12 with [uv](https://github.com/astral-sh/uv), Node 20.

```bash
git clone https://github.com/vwndein/transitpulse.git
cd transitpulse
cp .env.example .env          # add the two feed URLs and a database password

# 1. Database
docker compose up -d db
docker compose exec -T db psql -U transitpulse -d transitpulse < db/schema.sql

# 2. Static schedule (download Valley Metro's GTFS zip and unzip it into data/gtfs)
uv venv --python 3.12 && source .venv/bin/activate
uv pip install -r requirements.txt
python ingestion/load_static_gtfs.py
docker compose exec -T db psql -U transitpulse -d transitpulse < db/cleaning.sql

# 3. Worker and API
docker compose up -d --build

# 4. Web
cd web && npm install && npm run dev   # http://localhost:3000
```

Run the tests with `pytest -v`.

## Roadmap

- [x] Real-time ingestion, storage and cleaning
- [x] REST + WebSocket API and live map
- [x] Tests, CI and public deployment
- [ ] Delay analysis by route and hour, and a delay prediction model (baseline vs. LightGBM)

## Data

Transit data: Valley Metro via City of Phoenix Open Data, licensed under the Open Data Commons Attribution License.
