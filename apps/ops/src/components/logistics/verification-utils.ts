import type { VerificationDocument } from "../../lib/logistics-api";

export function verificationAlertThreshold(dueAt: number, now: number): "14-day" | "7-day" | "1-day" | "overdue" | null {
  const remaining = dueAt - now;
  const day = 24 * 60 * 60 * 1000;
  if (remaining <= 0) return "overdue";
  if (remaining <= day) return "1-day";
  if (remaining <= 7 * day) return "7-day";
  if (remaining <= 14 * day) return "14-day";
  return null;
}

export function verificationDueLabel(dueAt: number, now: number): string {
  const threshold = verificationAlertThreshold(dueAt, now);
  return threshold === "overdue" ? "Overdue" : threshold === "1-day" ? "1 day remaining" : threshold === "7-day" ? "Within 7 days" : threshold === "14-day" ? "Within 14 days" : "Current";
}

export function missingLawfulControlRequirements(
  pointId: string,
  organizationId: string | null,
  documents: readonly VerificationDocument[],
  now: number,
): string[] {
  const verified = documents.filter((document) => document.pointId === pointId && document.organizationId === organizationId && document.status === "verified");
  const missing: string[] = [];
  const lawfulTitle = verified.some((document) => document.kind === "deed")
    || verified.some((document) => document.kind === "lease" && document.validUntil !== null && document.validUntil > now);
  if (!lawfulTitle) missing.push("deed-or-valid-lease");
  if (!verified.some((document) => document.kind === "land-use")) missing.push("land-use");
  if (!verified.some((document) => document.kind === "utility-bill")) missing.push("utility-bill");
  return missing;
}
