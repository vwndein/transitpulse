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


def diff(old, new):
    """Only the fields that changed (plus id); the full object for new vehicles."""
    if old is None:
        return new
    changed = {k: v for k, v in new.items() if old.get(k) != v}
    changed["id"] = new["id"]
    return changed