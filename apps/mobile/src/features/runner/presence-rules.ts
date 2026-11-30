export function batteryPercent(level: number): number | null {
  if (!Number.isFinite(level) || level < 0 || level > 1) return null;
  return Math.floor(level * 100);
}

export function backgroundTasksActive(status: { locationStarted: boolean; geofenceStarted: boolean }): boolean {
  return status.locationStarted || status.geofenceStarted;
}
