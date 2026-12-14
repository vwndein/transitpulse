"use client";

import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";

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

type Kind = "rail" | "bus" | "idle";
type ConnStatus = "connecting" | "live" | "reconnecting";

const WS_URL =
  process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:8000/ws/vehicles";

const VALLEY_CENTER: [number, number] = [-112.0, 33.45];

// Rough Valley Metro service area. We only zoom to the visitor's location
// when they are inside it; anyone else keeps the whole-region view.
const SERVICE_AREA = {
  west: -112.75,
  east: -111.45,
  south: 33.15,
  north: 33.9,
};

// Same colours twice: hex for the map layer, Tailwind classes for the UI.
// (blue-600, orange-600, gray-400)
const HEX: Record<Kind, string> = {
  rail: "#2563eb",
  bus: "#ea580c",
  idle: "#9ca3af",
};
const DOT: Record<Kind, string> = {
  rail: "bg-blue-600",
  bus: "bg-orange-600",
  idle: "bg-gray-400",
};

const LEGEND: { key: Kind; label: string }[] = [
  { key: "rail", label: "Light rail" },
  { key: "bus", label: "Bus on a trip" },
  { key: "idle", label: "No trip" },
];

const STATUS_TEXT: Record<string, string> = {
  IN_TRANSIT_TO: "In transit",
  STOPPED_AT: "At a stop",
  INCOMING_AT: "Arriving at a stop",
};

// Styles MapLibre's own popup box (it lives outside our JSX).
const POPUP_CLASS =
  "[&_.maplibregl-popup-content]:min-w-52 [&_.maplibregl-popup-content]:rounded-xl " +
  "[&_.maplibregl-popup-content]:px-3.5 [&_.maplibregl-popup-content]:py-3 " +
  "[&_.maplibregl-popup-content]:shadow-lg";

function inServiceArea(lon: number, lat: number) {
  return (
    lon >= SERVICE_AREA.west &&
    lon <= SERVICE_AREA.east &&
    lat >= SERVICE_AREA.south &&
    lat <= SERVICE_AREA.north
  );
}

const LAST_POS_KEY = "tp:lastPos";

// Last known visitor location (kept only in this browser), so a slow or
// failed geolocation lookup still opens the map near them.
function loadLastPos(): [number, number] | null {
  try {
    const { lon, lat, t } = JSON.parse(
      localStorage.getItem(LAST_POS_KEY) ?? "null",
    );
    if (Date.now() - t > 24 * 3600_000 || !inServiceArea(lon, lat)) return null;
    return [lon, lat];
  } catch {
    return null;
  }
}

function saveLastPos(lon: number, lat: number) {
  try {
    localStorage.setItem(
      LAST_POS_KEY,
      JSON.stringify({ lon, lat, t: Date.now() }),
    );
  } catch {}
}

function kindOf(v: Vehicle): Kind {
  return v.type === 0 ? "rail" : v.trip ? "bus" : "idle";
}

function toGeoJSON(vehicles: Map<string, Vehicle>): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: [...vehicles.values()].map((v) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [v.lon, v.lat] },
      properties: { ...v, kind: kindOf(v) },
    })),
  };
}

export default function LiveMap() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [count, setCount] = useState(0);
  const [status, setStatus] = useState<ConnStatus>("connecting");
  const [counts, setCounts] = useState<Record<Kind, number>>({
    rail: 0,
    bus: 0,
    idle: 0,
  });
  const [routes, setRoutes] = useState<string[]>([]);
  const [route, setRoute] = useState("all");

  useEffect(() => {
    maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
    const last = loadLastPos();
    const map = new maplibregl.Map({
      container: container.current!,
      style: "https://tiles.openfreemap.org/styles/positron",
      center: last ?? VALLEY_CENTER,
      zoom: last ? 13 : 10,
      attributionControl: { compact: true },
    });
    mapRef.current = map;

    // Top-right: zoom buttons + compass (drag to rotate, click to face north),
    // then a "locate me" button.
    map.addControl(
      new maplibregl.NavigationControl({ visualizePitch: true }),
      "top-right",
    );
    const geolocate = new maplibregl.GeolocateControl({
      positionOptions: {
        enableHighAccuracy: false,
        maximumAge: 5 * 60_000,
        timeout: 20_000,
      },
      fitBoundsOptions: { maxZoom: 14 },
      trackUserLocation: true,
    });
    map.addControl(geolocate, "top-right");
    geolocate.on("error", () => {
      const lastPos = loadLastPos();
      if (lastPos) map.flyTo({ center: lastPos, zoom: 14 });
    });

    const vehicles = new Map<string, Vehicle>();
    let ws: WebSocket | null = null;
    let closed = false;

    const render = () => {
      (map.getSource("vehicles") as GeoJSONSource | undefined)?.setData(
        toGeoJSON(vehicles),
      );
      setCount(vehicles.size);
      const c: Record<Kind, number> = { rail: 0, bus: 0, idle: 0 };
      for (const v of vehicles.values()) c[kindOf(v)]++;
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
          // Dots grow as you zoom in so they stay easy to click.
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            9,
            ["match", ["get", "kind"], "rail", 5, 3.5],
            14,
            ["match", ["get", "kind"], "rail", 10, 7],
          ],
          "circle-color": [
            "match",
            ["get", "kind"],
            "rail",
            HEX.rail,
            "bus",
            HEX.bus,
            HEX.idle,
          ],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#ffffff",
        },
      });

      map.on("click", "vehicles", (e) => {
        const p = e.features?.[0]?.properties;
        if (!p) return;
        const kind = p.kind as Kind;
        const age = Math.max(0, Math.round(Date.now() / 1000 - Number(p.ts)));
        const speed =
          p.speed != null
            ? `${(Number(p.speed) * 2.237).toFixed(0)} mph`
            : null;
        const state = STATUS_TEXT[p.status as string] ?? "Status not reported";
        const title =
          kind === "rail"
            ? `Light rail ${p.route ?? ""}`
            : p.route
              ? `Bus ${p.route}`
              : "Bus, no trip";
        new maplibregl.Popup({
          offset: 12,
          closeButton: false,
          className: POPUP_CLASS,
        })
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="font-sans text-gray-900">
               <div class="flex items-center gap-2 text-[15px] font-semibold">
                 <span class="inline-block size-2.5 rounded-full ${DOT[kind]}"></span>${title}
               </div>
               <div class="mt-1 text-sm">${state}${speed ? ` · ${speed}` : ""}</div>
               <div class="mt-0.5 text-xs text-gray-500">Vehicle ${p.id} · updated ${age}s ago</div>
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

      // Look up a fresh location. If the visitor is in the Valley, turn on the
      // locate control (blue dot + zoom). Denied permission, a timeout, or a
      // location elsewhere leave the map where it opened.
      navigator.geolocation?.getCurrentPosition(
        ({ coords }) => {
          saveLastPos(coords.longitude, coords.latitude);
          if (!inServiceArea(coords.longitude, coords.latitude)) return;
          // The control finishes its own setup asynchronously and trigger()
          // returns false until then, so retry for up to ~5 s.
          let tries = 0;
          const tryTrigger = () => {
            if (closed) return;
            if (!geolocate.trigger() && ++tries < 25)
              setTimeout(tryTrigger, 200);
          };
          tryTrigger();
        },
        () => {},
        { maximumAge: 5 * 60_000, timeout: 20_000 },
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

  const statusDot =
    status === "live"
      ? "bg-emerald-500 animate-pulse"
      : status === "reconnecting"
        ? "bg-amber-500"
        : "bg-gray-400";
  const statusLabel =
    status === "live"
      ? "Live"
      : status === "reconnecting"
        ? "Reconnecting…"
        : "Connecting…";
  const card =
    "rounded-2xl bg-white/95 text-gray-900 shadow-lg ring-1 ring-black/5 backdrop-blur";

  return (
    <div className="relative h-dvh w-full font-sans antialiased">
      <div ref={container} className="h-full w-full font-sans" />

      <div className={`absolute left-4 top-4 w-72 p-5 ${card}`}>
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold tracking-tight">TransitPulse</h1>
          <span className="flex items-center gap-1.5 text-xs font-medium text-gray-600">
            <span className={`size-2 rounded-full ${statusDot}`} />
            {statusLabel}
          </span>
        </div>
        <p className="mt-0.5 text-sm text-gray-500">
          Valley Metro · Phoenix, AZ
        </p>

        <p className="mt-4 text-4xl font-semibold tabular-nums tracking-tight">
          {count}
        </p>
        <p className="text-sm text-gray-500">vehicles reporting now</p>

        <label
          htmlFor="route"
          className="mt-4 block text-xs font-medium uppercase tracking-wide text-gray-500"
        >
          Route
        </label>
        <select
          id="route"
          value={route}
          onChange={(e) => setRoute(e.target.value)}
          className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-base text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="all">All routes</option>
          {routes.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
      </div>

      <div
        className={`absolute bottom-8 left-4 w-60 space-y-2 px-5 py-4 ${card}`}
      >
        {LEGEND.map((item) => (
          <div key={item.key} className="flex items-center gap-3 text-base">
            <span
              className={`size-3.5 rounded-full ring-2 ring-white ${DOT[item.key]}`}
            />
            <span>{item.label}</span>
            <span className="ml-auto font-medium tabular-nums text-gray-600">
              {counts[item.key]}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
