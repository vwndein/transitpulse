import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

load_dotenv()
log = logging.getLogger("uvicorn.error")
pool = AsyncConnectionPool(os.environ["DATABASE_URL"], open=False,
                           kwargs={"row_factory": dict_row})
BROADCAST_SECONDS = 5

# Latest clean position per vehicle seen in the last 2 minutes
LATEST_VEHICLES_SQL = """
SELECT DISTINCT ON (cp.vehicle_id)
       cp.vehicle_id, cp.trip_id, cp.route_id, r.route_short_name, r.route_type,
       cp.stop_id, cp.current_status, cp.speed_mps, cp.bearing,
       ST_Y(cp.geom::geometry) AS lat, ST_X(cp.geom::geometry) AS lon,
       cp.observed_at
FROM clean_positions cp
LEFT JOIN routes r ON r.route_id = cp.route_id
WHERE cp.observed_at > now() - interval '2 minutes'
ORDER BY cp.vehicle_id, cp.observed_at DESC
"""


def compact(row):
    """Small, map-ready representation of one vehicle."""
    return {
        "id": row["vehicle_id"],
        "route": row["route_short_name"],
        "type": row["route_type"],
        "status": row["current_status"],
        "lat": round(row["lat"], 5),
        "lon": round(row["lon"], 5),
        "bearing": row["bearing"],
        "speed": row["speed_mps"],
        "trip": row["trip_id"],
        "stop": row["stop_id"],
        "ts": int(row["observed_at"].timestamp()),
    }


class Hub:
    """Connected browsers plus the last snapshot sent to them."""

    def __init__(self):
        self.clients: set[WebSocket] = set()
        self.snapshot: dict[str, dict] = {}
        self.broadcasts = 0
        self.bytes_delta = 0
        self.bytes_full = 0

    async def broadcast(self, message: str):
        dead = []
        for ws in self.clients:
            try:
                await ws.send_text(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


hub = Hub()


async def fetch_vehicles():
    async with pool.connection() as conn:
        cur = await conn.execute(LATEST_VEHICLES_SQL)
        return {r["vehicle_id"]: compact(r) for r in await cur.fetchall()}

def diff(old, new):
    """Only the fields that changed (plus id); the full object for new vehicles."""
    if old is None:
        return new
    changed = {k: v for k, v in new.items() if old.get(k) != v}
    changed["id"] = new["id"]
    return changed

async def broadcast_loop():
    """One query every few seconds, shared by every connected client."""
    while True:
        try:
            current = await fetch_vehicles()
            upserts = [diff(hub.snapshot.get(k), v) for k, v in current.items() if hub.snapshot.get(k) != v]
            removes = [k for k in hub.snapshot if k not in current]
            hub.snapshot = current
            if hub.clients and (upserts or removes):
                delta = json.dumps({"type": "delta", "upserts": upserts, "removes": removes})
                full = json.dumps({"type": "snapshot", "vehicles": list(current.values())})
                n = len(hub.clients)
                await hub.broadcast(delta)
                hub.broadcasts += 1
                hub.bytes_delta += len(delta) * n
                hub.bytes_full += len(full) * n
        except Exception:
            log.exception("broadcast loop error")
        await asyncio.sleep(BROADCAST_SECONDS)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await pool.open()
    task = asyncio.create_task(broadcast_loop())
    yield
    task.cancel()
    await pool.close()


app = FastAPI(title="TransitPulse API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.get("/health")
async def health():
    async with pool.connection() as conn:
        cur = await conn.execute("SELECT max(observed_at) AS last_position FROM vehicle_positions")
        row = await cur.fetchone()
    return {"status": "ok", "last_position": row["last_position"]}


@app.get("/vehicles/latest")
async def latest_vehicles():
    async with pool.connection() as conn:
        cur = await conn.execute(LATEST_VEHICLES_SQL)
        rows = await cur.fetchall()
    return {"count": len(rows), "vehicles": rows}


@app.get("/stats")
async def stats():
    saved = 1 - hub.bytes_delta / hub.bytes_full if hub.bytes_full else None
    return {
        "clients": len(hub.clients),
        "broadcasts": hub.broadcasts,
        "bytes_delta": hub.bytes_delta,
        "bytes_full_equivalent": hub.bytes_full,
        "bandwidth_saved": round(saved, 3) if saved is not None else None,
    }


@app.websocket("/ws/vehicles")
async def vehicles_ws(ws: WebSocket):
    await ws.accept()
    if not hub.snapshot:
        hub.snapshot = await fetch_vehicles()
    await ws.send_text(json.dumps({"type": "snapshot", "vehicles": list(hub.snapshot.values())}))
    hub.clients.add(ws)
    try:
        while True:
            await ws.receive_text()  # keep the connection open; client messages are ignored
    except WebSocketDisconnect:
        hub.clients.discard(ws)