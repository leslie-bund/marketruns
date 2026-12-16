import { z } from "zod";
import type { GeoPointValue } from "@market-runs/proto";

export const LOGISTICS_ROUTE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const ROUTE_TIMEOUT_MS = 8_000;
const MAX_GEOMETRY_POINTS = 240;

export interface LogisticsWaypoint {
  id: string;
  location: GeoPointValue;
}

export interface ProposedLogisticsRoute {
  cacheKey: string;
  distanceMeters: number;
  durationMs: number;
  geometry: GeoPointValue[];
  orderedStopIds: string[];
  calculatedAt: number;
  expiresAt: number;
}

export interface LogisticsRouteCache {
  read(cacheKey: string): Promise<ProposedLogisticsRoute | null>;
  write(route: ProposedLogisticsRoute): Promise<void>;
}

export class ProposedRouteUnavailableError extends Error {
  constructor(message = "A current road route is unavailable") {
    super(message);
    this.name = "ProposedRouteUnavailableError";
  }
}

const OsrmTripResponseSchema = z.object({
  code: z.literal("Ok"),
  trips: z.array(z.object({
    distance: z.number().nonnegative(),
    duration: z.number().nonnegative(),
    geometry: z.object({ coordinates: z.array(z.tuple([z.number(), z.number()])).min(2) }),
  })).min(1),
  waypoints: z.array(z.object({ waypoint_index: z.number().int().nonnegative() })).min(2),
});

function downsample(points: GeoPointValue[]): GeoPointValue[] {
  if (points.length <= MAX_GEOMETRY_POINTS) return points;
  const step = Math.ceil(points.length / MAX_GEOMETRY_POINTS);
  const sampled = points.filter((_, index) => index % step === 0);
  const last = points.at(-1)!;
  if (sampled.at(-1) !== last) sampled.push(last);
  return sampled;
}

function coordinate(point: GeoPointValue): string {
  return `${point.longitude.toFixed(6)},${point.latitude.toFixed(6)}`;
}

export function proposedRouteCacheKey(origin: LogisticsWaypoint, stops: LogisticsWaypoint[]): string {
  return [origin, ...stops].map((point) => `${point.id}:${coordinate(point.location)}`).join("|");
}

export async function planProposedRunnerRoute(input: {
  baseUrl: string;
  origin: LogisticsWaypoint;
  stops: LogisticsWaypoint[];
  cache: LogisticsRouteCache;
  now?: number;
  fetchImpl?: typeof fetch;
}): Promise<ProposedLogisticsRoute> {
  if (!input.baseUrl || input.stops.length === 0) throw new ProposedRouteUnavailableError();
  const stopIds = new Set(input.stops.map((stop) => stop.id));
  if (stopIds.size !== input.stops.length || stopIds.has(input.origin.id)) throw new Error("Route waypoint ids must be unique");
  const now = input.now ?? Date.now();
  const cacheKey = proposedRouteCacheKey(input.origin, input.stops);
  const cached = await input.cache.read(cacheKey);
  if (cached && cached.expiresAt > now) return cached;

  const coordinates = [input.origin, ...input.stops].map((point) => coordinate(point.location)).join(";");
  const url = `${input.baseUrl.replace(/\/$/, "")}/trip/v1/driving/${coordinates}?source=first&roundtrip=false&overview=full&geometries=geojson&steps=false`;
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
      headers: { "user-agent": "market-runs-logistics/1.0" },
    });
  } catch {
    throw new ProposedRouteUnavailableError();
  }
  if (!response.ok) throw new ProposedRouteUnavailableError();
  const parsed = OsrmTripResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success || parsed.data.waypoints.length !== input.stops.length + 1) {
    throw new ProposedRouteUnavailableError();
  }
  const trip = parsed.data.trips[0]!;
  const ordered = parsed.data.waypoints
    .map((waypoint, inputIndex) => ({ inputIndex, order: waypoint.waypoint_index }))
    .sort((left, right) => left.order - right.order);
  if (ordered[0]?.inputIndex !== 0 || new Set(ordered.map((entry) => entry.order)).size !== ordered.length) {
    throw new ProposedRouteUnavailableError("OSRM returned an invalid route order");
  }
  const route: ProposedLogisticsRoute = {
    cacheKey,
    distanceMeters: trip.distance,
    durationMs: Math.ceil(trip.duration * 1_000),
    geometry: downsample(trip.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }))),
    orderedStopIds: ordered.slice(1).map((entry) => input.stops[entry.inputIndex - 1]!.id),
    calculatedAt: now,
    expiresAt: now + LOGISTICS_ROUTE_CACHE_TTL_MS,
  };
  await input.cache.write(route);
  return route;
}
