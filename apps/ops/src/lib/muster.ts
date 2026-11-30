const DAY_MS = 24 * 60 * 60 * 1000;

export function collectionFollowUpState(receivedAt: number, collected: boolean, now: number): "pending" | "reminder" | "escalation" | "collected" {
  if (collected) return "collected";
  const age = now - receivedAt;
  if (age >= 3 * DAY_MS) return "escalation";
  if (age >= DAY_MS) return "reminder";
  return "pending";
}
