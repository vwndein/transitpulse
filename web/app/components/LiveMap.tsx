"use client";

import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

type Vehicle = {
  id: string;
  route: string | null;
  type: number | null;
  status: string | null;
  lat: number;
  lon: number;
  bearing: number | null;
  speed: number | null;
  trip: string | null;
  stop: string | null;
  ts: number;
};

const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:8000/ws/vehicles";

function toGeoJSON(vehicles: Map<string, Vehicle>): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [...vehicles.values()].map((v) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [v.lon, v.lat] },
      properties: {
        ...v,
        kind: v.type === 0 ? "rail" : v.trip ? "bus" : "idle",
      },
    })),
  };
}

export default function LiveMap() {
  const container = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  const [status, setStatus] = useState("connecting");

  useEffect(() => {
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    const map = new maplibregl.Map({
      container: container.current!,
      style: "https://tiles.openfreemap.org/styles/positron",
      center: [-112.0, 33.45],
      zoom: 10,
    });
    const vehicles = new Map<string, Vehicle>();
    let ws: WebSocket | null = null;
    let closed = false;

    const render = () => {
      const source = map.getSource("vehicles") as GeoJSONSource | undefined;
      source?.setData(toGeoJSON(vehicles));
      setCount(vehicles.size);
    };

    map.on("load", () => {
      map.addSource("vehicles", { type: "geojson", data: toGeoJSON(vehicles) });
      map.addLayer({
        id: "vehicles",
        type: "circle",
        source: "vehicles",
        paint: {
          "circle-radius": ["match", ["get", "kind"], "rail", 6, 4],
          "circle-color": [
            "match",
            ["get", "kind"],
            "rail",
            "#2563eb",
            "bus",
            "#ea580c",
            "#9ca3af",
          ],
          "circle-stroke-width": 1,
          "circle-stroke-color": "#ffffff",
        },
      });

      const connect = () => {
        ws = new WebSocket(WS_URL);
        ws.onopen = () => setStatus("live");
        ws.onmessage = (event) => {
          const msg = JSON.parse(event.data);
          if (msg.type === "snapshot") {
            vehicles.clear();
            for (const v of msg.vehicles) vehicles.set(v.id, v);
          } else {
            // field-level delta: merge changed fields into the vehicle we already have
            for (const u of msg.upserts)
              vehicles.set(u.id, { ...vehicles.get(u.id), ...u } as Vehicle);
            for (const id of msg.removes) vehicles.delete(id);
          }
          render();
        };
        ws.onclose = () => {
          setStatus("reconnecting");
          if (!closed) setTimeout(connect, 3000);
        };
      };
      connect();
    });

    return () => {
      closed = true;
      ws?.close();
      map.remove();
    };
  }, []);

  return (
    <div className="relative h-screen w-full">
      <div ref={container} className="h-full w-full" />{" "}
      <div className="absolute left-4 top-4 rounded-lg bg-white/90 px-4 py-3 shadow">
        <h1 className="text-lg font-semibold">TransitPulse</h1>
        <p className="text-sm text-gray-600">Valley Metro · {status}</p>
        <p className="text-sm">{count} vehicles</p>
      </div>
    </div>
  );
}
