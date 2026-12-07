import os, time, requests
from dotenv import load_dotenv
from google.transit import gtfs_realtime_pb2

load_dotenv()
url = os.environ["VEHICLE_POSITIONS_URL"]

resp = requests.get(url, timeout=10)
resp.raise_for_status()
feed = gtfs_realtime_pb2.FeedMessage()
feed.ParseFromString(resp.content)

print("Feed timestamp:", feed.header.timestamp,
      "| lag (s):", int(time.time()) - feed.header.timestamp)
print("Số xe:", len(feed.entity))
missing_trip = sum(1 for e in feed.entity if not e.vehicle.trip.trip_id)
print("Xe thiếu trip_id:", missing_trip)
for e in feed.entity[:3]:
    print(e)
