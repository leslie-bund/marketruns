export function lines(value: string): string[] {
  return [...new Set(value.split(/\n|,/g).map((entry) => entry.trim()).filter(Boolean))];
}

export function localInput(timestamp: number | null | undefined): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function revalidationThreshold(dueAt: number, now: number): "30-days" | "7-days" | "1-day" | "overdue" | null {
  const remaining = dueAt - now;
  const day = 24 * 60 * 60 * 1000;
  if (remaining <= 0) return "overdue";
  if (remaining <= day) return "1-day";
  if (remaining <= 7 * day) return "7-days";
  if (remaining <= 30 * day) return "30-days";
  return null;
}

export function timestamp(value: string, label: string): number {
  const result = new Date(value).getTime();
  if (!Number.isFinite(result)) throw new Error(`${label} is required.`);
  return result;
}
