import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

export const EDGE_URL = "http://localhost:8787";
export const IDENTITY_URL = "http://localhost:8789";
export const STATE_DIRECTORY = join(process.cwd(), "tmp", "stateful-e2e");
export const STATE_PATH = join(STATE_DIRECTORY, "scenario.json");

export type ParticipantRole = "buyer" | "seller" | "runner";
export type Actor = {
  participant: Record<string, unknown> & { id: string; role: ParticipantRole };
  session: { token: string; tokenId: string; expiresAt: number };
};

export type ScenarioState = {
  prefix: string;
  databaseUrl: string;
  deviceId: string;
  markets: [string, string];
  points: { sortationA: string; sortationB: string; consolidation: string };
  routes: [string, string];
  bagCategoryId: string;
  bagCategoryLabel: string;
  buyer: Actor;
  sellers: [Actor, Actor];
  runners: { first: Actor; second: Actor; last: Actor };
  stores: [string, string];
  listings: [string, string];
  products: [string, string];
  carts: [string, string];
  operator: { userId: string; participantId: string; organizationId: string; memberId: string; cookieName: string; cookieValue: string };
  quotes?: Array<{ quoteId: string; cartId: string; deliveryGroupId: string; goodsKobo: number; deliveryKobo: number; totalKobo: number; expiresAt: number }>;
  paymentRefs?: [string, string];
  deliveryGroupId?: string;
};

export function connect(databaseUrl: string) {
  const name = new URL(databaseUrl).pathname.slice(1);
  if (!name.startsWith("market_runs_rehearsal_")) throw new Error(`Refusing non-rehearsal database ${name}`);
  return postgres(databaseUrl, { max: 1 });
}

export function loadState(): ScenarioState {
  return JSON.parse(readFileSync(STATE_PATH, "utf8")) as ScenarioState;
}

export function saveState(state: ScenarioState): void {
  mkdirSync(STATE_DIRECTORY, { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), { mode: 0o600 });
}

export async function request<T = Record<string, unknown>>(path: string, init: {
  method?: string;
  body?: unknown;
  actor?: Actor;
  baseUrl?: string;
  headers?: Record<string, string>;
} = {}): Promise<T> {
  const method = init.method ?? (init.body === undefined ? "GET" : "POST");
  const fetchInit = {
    method,
    headers: {
      accept: "application/json",
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      ...(init.actor ? {
        authorization: `Bearer ${init.actor.session.token}`,
        "x-participant-id": init.actor.participant.id,
        "x-participant-role": init.actor.participant.role,
      } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? null : JSON.stringify(init.body),
  };
  let response: Response | null = null;
  for (let attempt = 0; attempt < (method === "GET" ? 3 : 1); attempt += 1) {
    try {
      response = await fetch(`${init.baseUrl ?? EDGE_URL}${path}`, fetchInit);
      break;
    } catch (cause) {
      if (method !== "GET" || attempt === 2) throw cause;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  if (!response) throw new Error(`${method} ${path} did not produce a response`);
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(`${init.method ?? (init.body === undefined ? "GET" : "POST")} ${path} returned ${response.status}: ${JSON.stringify(body)}`);
  return body as T;
}

export async function createActor(role: ParticipantRole, label: string, market = "Balogun"): Promise<Actor> {
  const participantId = `e2e-stateful-${role}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const document = String(Date.now() + Math.floor(Math.random() * 1000)).slice(-11).padStart(11, "0");
  const recorded = await request<Record<string, unknown>>("/command", {
    body: {
      type: "participant.onboarded",
      participantId,
      role,
      displayName: label,
      email: `${participantId}@example.com`,
      consentAt: Date.now(),
      consentVersion: "kyc-onboarding-v1",
      consumerPolicyVersion: "consumer-refund-v1",
      idDocumentType: "bvn",
      idDocument: document,
      market,
    },
  });
  const enrollmentProof = recorded.enrollmentProof;
  if (typeof enrollmentProof !== "string") throw new Error("Synthetic onboarding returned no enrollment proof");
  const enrolled = await request<Record<string, unknown>>("/auth/face/enroll", {
    body: {
      participantId,
      enrollmentProof,
      image: Buffer.from(`selfie-${participantId}`).toString("base64"),
      livenessImages: Array.from({ length: 6 }, (_, index) => Buffer.from(`frame-${participantId}-${index}`).toString("base64")),
      consent: { version: "biometric-capture-v2", granted: true, grantedAt: Date.now() },
    },
  });
  if (enrolled.modelVersion !== "stub-sha512-dev" || typeof enrolled.session !== "object" || enrolled.session === null) {
    throw new Error("Stateful scenarios require the local stub identity verifier");
  }
  const actor = { participant: { id: participantId, role }, session: enrolled.session } as Actor;
  const profile = await request<{ participant: Actor["participant"] }>(`/participants/${encodeURIComponent(participantId)}`, { actor });
  actor.participant = profile.participant;
  return actor;
}

export async function refreshActor(actor: Actor): Promise<void> {
  const profile = await request<{ participant: Actor["participant"] }>(`/participants/${encodeURIComponent(actor.participant.id)}`, { actor });
  actor.participant = profile.participant;
}

export function installMobileActor(actor: Actor, deviceId: string, market: string, extra: Record<string, string> = {}): void {
  if (process.env.STATEFUL_SYNTHETIC_DEVICE !== "1") throw new Error("Refusing to overwrite mobile state without STATEFUL_SYNTHETIC_DEVICE=1");
  try { execFileSync("xcrun", ["simctl", "terminate", deviceId, "ng.marketruns.app"], { stdio: "ignore" }); } catch {}
  const data = execFileSync("xcrun", ["simctl", "get_app_container", deviceId, "ng.marketruns.app", "data"], { encoding: "utf8" }).trim();
  const storage = join(data, "Library", "Application Support", "ng.marketruns.app", "RCTAsyncLocalStorage_V1");
  mkdirSync(storage, { recursive: true });
  writeFileSync(join(storage, "manifest.json"), JSON.stringify({
    "market-runs:active-participant": JSON.stringify(actor.participant),
    "market-runs:auth-session": JSON.stringify(actor.session),
    "market-runs:active-market": market,
    ...extra,
  }), { mode: 0o600 });
}

export function runMaestro(flow: string, deviceId: string, deepLink: string, environment: Record<string, string> = {}): void {
  execFileSync("xcrun", ["simctl", "openurl", deviceId, deepLink], { stdio: "ignore" });
  const binary = process.env.MAESTRO_BIN ?? join(process.env.HOME ?? "", ".maestro", "bin", "maestro");
  try {
    const result = execFileSync(binary, [
      "test", "--udid", deviceId,
      "--test-output-dir", `../../tmp/maestro-results/stateful-${flow}`,
      ...Object.entries(environment).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      `.maestro/${flow}.yaml`,
    ], {
      cwd: join(process.cwd(), "apps", "mobile"),
      env: { ...process.env, MAESTRO_CLI_NO_ANALYTICS: "1", MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: "true" },
      encoding: "utf8",
      stdio: "pipe",
      timeout: 90_000,
      killSignal: "SIGKILL",
    });
    if (result.trim()) console.log(result.trim());
  } catch (cause) {
    const error = cause as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    throw new Error(`Maestro ${flow} failed\n${String(error.stdout ?? "")}\n${String(error.stderr ?? "")}\n${error.message ?? ""}`);
  }
}

export async function confirmParticipantCustody(actor: Actor, input: {
  action: "pickup" | "load" | "delivery" | "collection";
  cartIds?: string[];
  palletIds?: string[];
  tripId?: string;
  suffix: string;
}): Promise<Record<string, unknown>> {
  const challenge = await request<Record<string, unknown> & { challengeId: string; code: string }>("/fulfillment/custody/challenges", {
    actor,
    body: {
      action: input.action,
      subjects: {
        ...(input.cartIds ? { cartIds: input.cartIds } : {}),
        ...(input.palletIds ? { palletIds: input.palletIds } : {}),
      },
      ...(input.tripId ? { tripId: input.tripId } : {}),
    },
  });
  await request("/fulfillment/custody/verify", {
    actor,
    body: { proof: { kind: "short-code", challengeId: challenge.challengeId, code: challenge.code } },
  });
  return request("/fulfillment/custody/confirm", {
    actor,
    headers: { "idempotency-key": `${input.suffix}` },
    body: {
      proof: { kind: "short-code", challengeId: challenge.challengeId, code: challenge.code },
      photos: [{ ref: `r2://archive/${input.suffix}.jpg`, capturedAt: Date.now() }],
      connectivity: "online",
    },
  });
}
