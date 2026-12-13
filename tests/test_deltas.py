from api.deltas import diff


def test_new_vehicle_sends_full_object():
    new = {"id": "1", "lat": 33.4, "lon": -112.0, "ts": 100}
    assert diff(None, new) == new


def test_only_changed_fields_plus_id():
    old = {"id": "1", "lat": 33.4, "lon": -112.0, "status": "IN_TRANSIT_TO", "ts": 100}
    new = {**old, "lat": 33.41, "ts": 115}
    assert diff(old, new) == {"id": "1", "lat": 33.41, "ts": 115}


def test_unchanged_vehicle_sends_only_id():
    v = {"id": "1", "lat": 33.4, "ts": 100}
    assert diff(v, dict(v)) == {"id": "1"}


def test_field_becoming_null_is_sent():
    old = {"id": "1", "stop": "123"}
    new = {"id": "1", "stop": None}
    assert diff(old, new) == {"id": "1", "stop": None}