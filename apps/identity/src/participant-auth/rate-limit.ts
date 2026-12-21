import { z } from "zod";
import type { SlidingWindowLimiter, SlidingWindowPolicy, SlidingWindowResult } from "@market-runs/redis";
import { identityRedis, type IdentityRedisEnvironment } from "../redis.js";

export interface IdentityRateLimitEnvironment extends IdentityRedisEnvironment {
  RATE_LIMIT_HMAC_SECRET?: string;
  RATE_LIMIT_CREDENTIAL_IP?: string;
  RATE_LIMIT_CREDENTIAL_EMAIL?: string;
  RATE_LIMIT_MAGIC_LINK_IP?: string;
  RATE_LIMIT_MAGIC_LINK_EMAIL?: string;
  RATE_LIMIT_BIOMETRIC_PARTICIPANT?: string;
  RATE_LIMIT_BIOMETRIC_IP?: string;
}

type Endpoint = "credential" | "magic-link" | "biometric";
type Limiter = Pick<SlidingWindowLimiter, "limit">;

const EmailSchema = z.string().trim().email().max(254);
const ParticipantSchema = z.string().trim().min(1).max(128);

function endpoint(request: Request): Endpoint | null {
  if (request.method !== "POST") return null;
  const path = new URL(request.url).pathname;
  if (path === "/participant-auth/sign-in/email") return "credential";
  if (path === "/participant-auth/sign-in/magic-link") return "magic-link";
  if (path === "/auth/face/verify" || path === "/auth/recovery") return "biometric";
  return null;
}

function configuredLimit(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit <= 0) throw new Error(`${name} must be a positive integer`);
  return limit;
}

async function emailDigest(email: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(email));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function retryAfterSeconds(results: SlidingWindowResult[]): number {
  return Math.max(1, Math.ceil(Math.max(...results.map((result) => result.retryAfterMs)) / 1_000));
}

function rejection(results: SlidingWindowResult[]): Response {
  const unavailable = results.some((result) => result.status === "unavailable");
  const retryAfter = String(retryAfterSeconds(results));
  if (unavailable) {
    return Response.json(
      { error: "identity-unavailable", message: "Authentication rate limiting is temporarily unavailable; retry shortly" },
      { status: 503, headers: { "retry-after": retryAfter } },
    );
  }
  return Response.json(
    { error: "rate-limited", message: "Too many authentication attempts; retry later" },
    { status: 429, headers: { "retry-after": retryAfter } },
  );
}

function outage(): Response {
  return Response.json(
    { error: "identity-unavailable", message: "Authentication rate limiting is temporarily unavailable; retry shortly" },
    { status: 503, headers: { "retry-after": "1" } },
  );
}

export async function enforceIdentityRateLimit(
  request: Request,
  env: IdentityRateLimitEnvironment,
  injectedLimiter?: Limiter | null,
): Promise<Response | null> {
  const target = endpoint(request);
  if (!target) return null;
  let limiter: Limiter | null;
  try {
    limiter = injectedLimiter === undefined ? identityRedis(env) : injectedLimiter;
  } catch {
    return outage();
  }
  if (!limiter) return null;

  const body = await request.clone().json().catch(() => null) as { email?: unknown; participantId?: unknown } | null;
  const checks: Array<{ identifier: string; policy: SlidingWindowPolicy }> = [];
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  try {
    if (target === "credential" || target === "magic-link") {
      if (!env.RATE_LIMIT_HMAC_SECRET) return outage();
      const magic = target !== "credential";
      checks.push({
        identifier: `ip:${ip}`,
        policy: magic ? {
          policy: "identity.magic-link.ip",
          limit: configuredLimit(env.RATE_LIMIT_MAGIC_LINK_IP, 20, "RATE_LIMIT_MAGIC_LINK_IP"),
          window: "1 h",
          outage: "fail-closed",
        } : {
          policy: "identity.credential.ip",
          limit: configuredLimit(env.RATE_LIMIT_CREDENTIAL_IP, 10, "RATE_LIMIT_CREDENTIAL_IP"),
          window: "5 m",
          outage: "fail-closed",
        },
      });
      const parsedEmail = EmailSchema.safeParse(body?.email);
      if (parsedEmail.success) {
        const normalized = parsedEmail.data.toLowerCase();
        checks.push({
          identifier: `email:${await emailDigest(normalized, env.RATE_LIMIT_HMAC_SECRET)}`,
          policy: magic ? {
            policy: "identity.magic-link.email",
            limit: configuredLimit(env.RATE_LIMIT_MAGIC_LINK_EMAIL, 5, "RATE_LIMIT_MAGIC_LINK_EMAIL"),
            window: "15 m",
            outage: "fail-closed",
          } : {
            policy: "identity.credential.email",
            limit: configuredLimit(env.RATE_LIMIT_CREDENTIAL_EMAIL, 5, "RATE_LIMIT_CREDENTIAL_EMAIL"),
            window: "5 m",
            outage: "fail-closed",
          },
        });
      }
    } else {
      checks.push({
        identifier: `ip:${ip}`,
        policy: {
          policy: "identity.biometric.ip",
          limit: configuredLimit(env.RATE_LIMIT_BIOMETRIC_IP, 10, "RATE_LIMIT_BIOMETRIC_IP"),
          window: "5 m",
          outage: "fail-closed",
        },
      });
      const participantId = ParticipantSchema.safeParse(body?.participantId);
      if (participantId.success) {
        checks.push({
          identifier: `participant:${participantId.data}`,
          policy: {
            policy: "identity.biometric.participant",
            limit: configuredLimit(env.RATE_LIMIT_BIOMETRIC_PARTICIPANT, 5, "RATE_LIMIT_BIOMETRIC_PARTICIPANT"),
            window: "5 m",
            outage: "fail-closed",
          },
        });
      }
    }
  } catch {
    return outage();
  }

  let results: SlidingWindowResult[];
  try {
    results = await Promise.all(checks.map(({ identifier, policy }) => limiter.limit(identifier, policy)));
  } catch {
    return outage();
  }
  if (results.some((result) => result.status !== "allowed")) return rejection(results);
  return null;
}
