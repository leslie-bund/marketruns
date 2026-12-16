import type { GeoPointValue } from "@market-runs/proto";
import {
  planProposedRunnerRoute,
  type LogisticsRouteCache,
  type LogisticsWaypoint,
  type ProposedLogisticsRoute,
} from "./route-planner.js";

export interface LogisticsNetworkPoint extends LogisticsWaypoint {
  kind: "market" | "sortation" | "consolidation";
  marketId: string;
  operational: boolean;
  verificationDueAt: number | null;
  location: GeoPointValue;
}

export function buyerCollectionCandidates(points: LogisticsNetworkPoint[], now = Date.now()): LogisticsNetworkPoint[] {
  return points.filter((point) =>
    point.kind === "consolidation" && point.operational &&
    (point.verificationDueAt === null || point.verificationDueAt > now));
}

export async function planOperationalNetworkRoute(input: {
  baseUrl: string;
  origin: LogisticsNetworkPoint;
  destination: LogisticsNetworkPoint;
  stops?: LogisticsWaypoint[];
  cache: LogisticsRouteCache;
  now?: number;
  fetchImpl?: typeof fetch;
}): Promise<ProposedLogisticsRoute> {
  const now = input.now ?? Date.now();
  for (const point of [input.origin, input.destination]) {
    if (!point.operational || (point.verificationDueAt !== null && point.verificationDueAt <= now)) {
      throw new Error(`Logistics point ${point.id} is not operational`);
    }
  }
  return planProposedRunnerRoute({
    baseUrl: input.baseUrl,
    origin: input.origin,
    stops: [...(input.stops ?? []), input.destination],
    cache: input.cache,
    now,
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
  });
}
