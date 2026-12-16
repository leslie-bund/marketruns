export function identityUrl(): string {
  return (process.env.IDENTITY_URL ?? "http://localhost:8789").replace(/\/$/, "");
}

export function edgeApiUrl(): string | null {
  const value = process.env.EDGE_API_URL;
  return value ? value.replace(/\/$/, "") : null;
}

export function edgeSharedSecret(): string | null {
  return process.env.MUSTER_EDGE_SHARED_SECRET || null;
}
