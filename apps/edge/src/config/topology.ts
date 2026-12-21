import type { Env } from "./env.js";

const DEPLOYED_ENVIRONMENTS = new Set(["staging", "production"]);
const SERVICE_URLS = ["OPS_ARCHIVE_URL", "IDENTITY_URL", "PAYMENTS_URL", "NOTIFICATIONS_URL"] as const;
const REQUIRED_SECRETS = [
  "PAYMENTS_INTERNAL_TOKEN",
  "ARCHIVE_INTERNAL_TOKEN",
  "NOTIFICATION_INTERNAL_TOKEN",
  "ID_DOCUMENT_HMAC_SECRET",
  "IDENTITY_SESSION_SECRET",
  "IDENTITY_INTERNAL_TOKEN",
  "OPS_AUTH_SECRET",
  "CUSTODY_CHALLENGE_SECRET",
  "MUSTER_INTERNAL_TOKEN",
  "RECOMMERCE_INTERNAL_TOKEN",
] as const;

/** Deployed workers never inherit the local proxy topology or development authentication fallbacks. */
export function validateEdgeTopology(env: Pick<Env, "EDGE_ENV" | "ALLOW_HEADER_AUTH" | "UPSTASH_REDIS_REST_URL" | "UPSTASH_REDIS_REST_TOKEN" | "RATE_LIMIT_HMAC_SECRET" | (typeof REQUIRED_SECRETS)[number] | (typeof SERVICE_URLS)[number]>): void {
  if (!env.EDGE_ENV || env.EDGE_ENV === "development" || env.EDGE_ENV === "test") return;
  if (!DEPLOYED_ENVIRONMENTS.has(env.EDGE_ENV)) throw new Error("EDGE_ENV must be development, test, staging, or production");
  if (env.ALLOW_HEADER_AUTH === "true") throw new Error(`ALLOW_HEADER_AUTH cannot be enabled when EDGE_ENV=${env.EDGE_ENV}`);
  if (Boolean(env.UPSTASH_REDIS_REST_URL) !== Boolean(env.UPSTASH_REDIS_REST_TOKEN)) {
    throw new Error("UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN must be configured together");
  }
  if (env.UPSTASH_REDIS_REST_URL && !env.RATE_LIMIT_HMAC_SECRET) {
    throw new Error("RATE_LIMIT_HMAC_SECRET is required when distributed rate limiting is enabled");
  }
  for (const name of REQUIRED_SECRETS) {
    if (!env[name]) throw new Error(`${name} is required when EDGE_ENV=${env.EDGE_ENV}`);
  }
  for (const name of SERVICE_URLS) {
    const value = env[name];
    if (!value) throw new Error(`${name} is required when EDGE_ENV=${env.EDGE_ENV}`);
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`${name} must be an absolute HTTPS URL when EDGE_ENV=${env.EDGE_ENV}`);
    }
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "::1"].includes(hostname) || hostname.endsWith(".localhost")) {
      throw new Error(`${name} must be a non-local HTTPS service URL when EDGE_ENV=${env.EDGE_ENV}`);
    }
  }
}
