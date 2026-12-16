import { isLogisticsCoordinate } from "./utils";
import type {
  LastMileEconomics,
  LogisticsPerformanceData,
  MusterPerformancePoint,
  MusterPerformanceRoute,
  PerformanceSelection,
} from "./performance-types";

export function performanceRouteGeometry(route: MusterPerformanceRoute) {
  if (route.geometry.length < 2 || !route.geometry.every(isLogisticsCoordinate)) return [];
  return route.geometry.map((point) => ({ latitude: point.latitude, longitude: point.longitude }));
}

export function capacityUtilization(point: MusterPerformancePoint): number | null {
  if (!point.capacity || point.capacity.limit <= 0) return null;
  return point.capacity.used / point.capacity.limit * 100;
}

export function filterPerformancePoints(
  points: readonly MusterPerformancePoint[],
  routes: readonly MusterPerformanceRoute[],
  selection: PerformanceSelection,
): MusterPerformancePoint[] {
  if (!selection) return [...points];
  if (selection.kind === "point") return points.filter((point) => point.id === selection.id);
  const route = routes.find((candidate) => candidate.id === selection.id);
  if (!route) return [];
  return points.filter((point) => point.id === route.originPointId || point.id === route.destinationPointId);
}

export function filterLastMileEconomics(
  economics: readonly LastMileEconomics[],
  routes: readonly MusterPerformanceRoute[],
  selection: PerformanceSelection,
): LastMileEconomics[] {
  if (!selection) return [...economics];
  if (selection.kind === "route") return economics.filter((item) => item.routeId === selection.id);
  const routeIds = new Set(routes
    .filter((route) => route.originPointId === selection.id || route.destinationPointId === selection.id)
    .map((route) => route.id));
  return economics.filter((item) => item.routeId !== null && routeIds.has(item.routeId));
}

export function calculatedPlatformVariance(economics: LastMileEconomics): number {
  const standaloneMargin = economics.standaloneCustomerTotalKobo - economics.standaloneRunnerTotalKobo;
  const optimizedMargin = economics.optimizedCustomerTotalKobo - economics.optimizedRunnerPayableKobo;
  return optimizedMargin - standaloneMargin;
}

export function runnerPayableDelta(economics: LastMileEconomics): number {
  return economics.standaloneRunnerTotalKobo - economics.optimizedRunnerPayableKobo;
}

export function performanceSelectionLabel(data: LogisticsPerformanceData, selection: PerformanceSelection): string | null {
  if (!selection) return null;
  if (selection.kind === "point") return data.points.find((point) => point.id === selection.id)?.name ?? selection.id;
  const route = data.routes.find((candidate) => candidate.id === selection.id);
  return route?.label ?? route?.id ?? selection.id;
}
