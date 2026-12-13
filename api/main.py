import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

load_dotenv()
pool = AsyncConnectionPool(os.environ["DATABASE_URL"], open=False,
                           kwargs={"row_factory": dict_row})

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


@asynccontextmanager
async def lifespan(app: FastAPI):
    await pool.open()
    yield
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
