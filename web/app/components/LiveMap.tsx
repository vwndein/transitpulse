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
  const [counts, setCounts] = useState({ rail: 0, bus: 0, idle: 0 });
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [routes, setRoutes] = useState<string[]>([]);
  const [route, setRoute] = useState("all");

  useEffect(() => {
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    const map = new maplibregl.Map({
      container: container.current!,
      style: "https://tiles.openfreemap.org/styles/positron",
      center: [-112.0, 33.45],
      zoom: 10,
    });

    mapRef.current = map;

    const vehicles = new Map<string, Vehicle>();
    let ws: WebSocket | null = null;
    let closed = false;

    const render = () => {
      const data = toGeoJSON(vehicles);
      const source = map.getSource("vehicles") as GeoJSONSource | undefined;
      source?.setData(data);
      setCount(vehicles.size);
      const c = { rail: 0, bus: 0, idle: 0 };
      for (const f of data.features) c[f.properties!.kind as keyof typeof c]++;
      setCounts(c);
      const ids = new Set<string>();
      for (const v of vehicles.values()) if (v.route) ids.add(v.route);
      setRoutes(
        [...ids].sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true }),
        ),
      );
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

      map.on("click", "vehicles", (e) => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const age = Math.round(Date.now() / 1000 - Number(p.ts));
        const mph =
          p.speed != null ? `${(Number(p.speed) * 2.237).toFixed(0)} mph` : "—";
        new maplibregl.Popup({ offset: 8 })
          .setLngLat(e.lngLat)
          .setHTML(
            `<div style="font-size:13px;line-height:1.5;color:#111827">              <b>${p.type === 0 ? "Light rail" : "Bus"} ${p.route ?? "(no route)"}</b><br/>
              Vehicle ${p.id}<br/>
              ${p.status ?? "—"} · ${mph}<br/>
              <span style="color:#6b7280">updated ${age}s ago</span>
            </div>`,
          )
          .addTo(map);
      });
      map.on(
        "mouseenter",
        "vehicles",
        () => (map.getCanvas().style.cursor = "pointer"),
      );
      map.on(
        "mouseleave",
        "vehicles",
        () => (map.getCanvas().style.cursor = ""),
      );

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

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.getLayer("vehicles")) return;
    map.setFilter(
      "vehicles",
      route === "all" ? null : ["==", ["get", "route"], route],
    );
  }, [route]);

  return (
    <div className="relative h-screen w-full">
      <div ref={container} className="h-full w-full" />
      <div className="absolute left-4 top-4 rounded-lg bg-white/90 px-4 py-3 text-gray-900 shadow">
        <h1 className="text-lg font-semibold">TransitPulse</h1>
        <p className="text-sm text-gray-600">Valley Metro · {status}</p>
        <p className="text-sm">{count} vehicles</p>
        <select
          value={route}
          onChange={(e) => setRoute(e.target.value)}
          className="mt-2 w-full rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900"
        >
          <option value="all">All routes</option>
          {routes.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </div>
      <div className="absolute bottom-8 left-4 rounded-lg bg-white/90 px-4 py-3 text-sm text-gray-900 shadow">
        {" "}
        {[
          { key: "rail", label: "Light rail", color: "#2563eb" },
          { key: "bus", label: "Bus (on a trip)", color: "#ea580c" },
          { key: "idle", label: "No trip", color: "#9ca3af" },
        ].map((item) => (
          <div key={item.key} className="flex items-center gap-2">
            <span
              className="inline-block h-3 w-3 rounded-full"
              style={{ background: item.color }}
            />
            <span>{item.label}</span>
            <span className="ml-auto pl-4 tabular-nums text-gray-600">
              {counts[item.key as keyof typeof counts]}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
