import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { ParticipantHistorySchema, RunSchema, type MusterEvidenceKind, type MusterEvidenceRecord } from "@market-runs/proto";
import { errorResponse } from "../../do/runtime/index.js";
import type { Env } from "../../config/env.js";
import { runForParticipant } from "../run-access.js";
import { coreRegistry } from "../../registry/index.js";
import { captureObjectKey } from "../../media.js";
import { correlationHeaders } from "../middleware/request-id.js";
import { requireOpsRole, withOpsAuth } from "../../ops-console/auth.js";
import type { Participant } from "../middleware/participant.js";
import { completeLinkedCapture } from "../../logistics/linked-captures.js";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_VIDEO_DURATION_MS = 15_000;
const CONTENT_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
};
const MusterKind = z.enum(["receipt", "collection", "scale-display"]);

interface MusterBinding {
  runId: string;
  pointId: string;
  kind: MusterEvidenceKind;
  eventId: string;
  capturerId?: string;
}

function metadataBinding(object: R2Object, key: string): MusterBinding | null {
  const metadata = object.customMetadata;
  const runId = metadata?.runId;
  const pointId = metadata?.musterPointId;
  const eventId = metadata?.musterEventId;
  const capturerId = metadata?.capturedByOperatorId;
  const kind = MusterKind.safeParse(metadata?.musterEvidenceKind);
  if (metadata?.mediaPurpose !== "run-evidence" || !runId || !pointId || !eventId || !capturerId || !kind.success) return null;
  if (captureObjectKey(`r2://archive/${key}`) !== key) return null;
  return { runId, pointId, kind: kind.data, eventId, capturerId };
}

export async function validateMusterEvidenceReference(
  env: Env,
  ref: string,
  expected: MusterBinding,
): Promise<R2Object | Response> {
  const key = captureObjectKey(ref);
  if (!key || !key.startsWith(`evidence/runs/${expected.runId}/muster/${expected.kind}/${expected.eventId}/`)) {
    return errorResponse(400, "invalid-muster-evidence", "Muster evidence reference does not match its Run, purpose, and event");
  }
  const object = await env.ARCHIVE_BUCKET.head(key);
  if (!object) return errorResponse(400, "invalid-muster-evidence", "Muster evidence does not exist");
  const binding = metadataBinding(object, key);
  if (!binding || binding.runId !== expected.runId || binding.pointId !== expected.pointId ||
      binding.kind !== expected.kind || binding.eventId !== expected.eventId ||
      (expected.capturerId !== undefined && binding.capturerId !== expected.capturerId)) {
    return errorResponse(403, "invalid-muster-evidence", "Muster evidence purpose, Run, event, and capturer bindings do not match");
  }
  if (!object.httpMetadata?.contentType?.startsWith("image/")) {
    return errorResponse(400, "invalid-muster-evidence", "Muster evidence must be an image");
  }
  return object;
}

async function attachedEvidence(env: Env, ref: string, binding: MusterBinding): Promise<MusterEvidenceRecord | null> {
  const records = await coreRegistry(env).listMusterEvidence(binding.runId);
  return records.find((record) => record.captureRef === ref && record.kind === binding.kind && record.runId === binding.runId) ?? null;
}

async function eventMatchesBinding(env: Env, ref: string, binding: MusterBinding): Promise<boolean> {
  const registry = coreRegistry(env);
  if (binding.kind === "receipt") {
    const receipt = await registry.musterPointReceipt(binding.runId);
    return receipt?.pointId === binding.pointId && receipt.challengeId === binding.eventId &&
      receipt.photoCaptureRef === ref && receipt.receivedByOperatorId === binding.capturerId;
  }
  if (binding.kind === "collection") {
    const collection = await registry.buyerCollection(binding.runId);
    return collection?.pointId === binding.pointId && collection.challengeId === binding.eventId &&
      collection.photoCaptureRef === ref && collection.confirmedByOperatorId === binding.capturerId;
  }
  return (await registry.listMusterPointMeasurements(binding.runId)).some((measurement) =>
    measurement.pointId === binding.pointId && measurement.id === binding.eventId &&
    measurement.scaleDisplayCaptureRefs.includes(ref) && measurement.measuredByOperatorId === binding.capturerId);
}

async function archivedRunMembership(
  c: Context<{ Bindings: Env }>,
  runId: string,
  who: Participant,
): Promise<boolean> {
  if (!c.env.OPS_ARCHIVE_URL || (who.role !== "buyer" && who.role !== "seller" && who.role !== "runner")) return false;
  const target = new URL("/participant/history", c.env.OPS_ARCHIVE_URL);
  target.search = new URLSearchParams({ participantId: who.id, role: who.role }).toString();
  try {
    const response = await (c.env.ARCHIVE_SERVICE ?? { fetch }).fetch(target, {
      headers: correlationHeaders(c, {
        ...(c.env.ARCHIVE_INTERNAL_TOKEN ? { "x-archive-internal": c.env.ARCHIVE_INTERNAL_TOKEN } : {}),
      }),
    });
    if (!response.ok) return false;
    const history = ParticipantHistorySchema.safeParse(await response.json());
    return history.success && history.data.runs.some((run) => run.runId === runId);
  } catch {
    return false;
  }
}

async function participantMusterEvidenceAllowed(
  c: Context<{ Bindings: Env }>,
  who: Participant,
  key: string,
  object: R2Object,
): Promise<Response | null> {
  const binding = metadataBinding(object, key);
  if (!binding) return errorResponse(403, "forbidden", "Muster evidence bindings are incomplete");
  const ref = `r2://archive/${key}`;
  const evidence = await attachedEvidence(c.env, ref, binding);
  if (!evidence || evidence.status === "deleted" || evidence.status === "deleting") {
    return errorResponse(404, "not-found", "Muster evidence is not retained");
  }
  if (!(await eventMatchesBinding(c.env, ref, binding))) {
    return errorResponse(403, "forbidden", "Muster evidence is not attached to its declared custody event");
  }
  const access = await runForParticipant(c.env, binding.runId, who);
  if (!("denied" in access)) return null;
  if (access.denied.status === 404 && await archivedRunMembership(c, binding.runId, who)) return null;
  return access.denied;
}

export async function opsMusterEvidenceAllowed(
  c: Context<{ Bindings: Env }>,
  key: string,
  object: R2Object,
): Promise<Response | null> {
  const binding = metadataBinding(object, key);
  if (!binding) return errorResponse(403, "forbidden", "Muster evidence bindings are incomplete");
  const identity = c.get("opsIdentity");
  const registry = coreRegistry(c.env);
  const scoped = (await registry.listMusterPointStaff(binding.pointId)).some((scope) =>
    scope.operatorId === identity.id && scope.active && scope.revokedAt == null);
  if (!scoped && identity.role !== "admin") return errorResponse(403, "forbidden", "Muster evidence requires point-scoped staff or a global administrator");
  const ref = `r2://archive/${key}`;
  const evidence = await attachedEvidence(c.env, ref, binding);
  if (!evidence) {
    return binding.capturerId === identity.id ? null : errorResponse(404, "not-found", "Muster evidence is not attached");
  }
  if (evidence.status === "deleted" || evidence.status === "deleting") return errorResponse(404, "not-found", "Muster evidence is not retained");
  if (!(await eventMatchesBinding(c.env, ref, binding))) {
    return errorResponse(403, "forbidden", "Muster evidence event binding is invalid");
  }
  return null;
}

async function musterUpload(c: Context<{ Bindings: Env }>): Promise<Response> {
  const identity = c.get("opsIdentity");
  const runId = c.req.header("x-run-id")?.trim();
  const pointId = c.req.header("x-muster-point-id")?.trim();
  const eventId = c.req.header("x-muster-event-id")?.trim();
  const parsedKind = MusterKind.safeParse(c.req.header("x-muster-evidence-kind"));
  if (!runId || !pointId || !eventId || !parsedKind.success) {
    return errorResponse(400, "invalid-muster-evidence", "x-run-id, x-muster-point-id, x-muster-event-id, and a valid x-muster-evidence-kind are required");
  }
  const kind = parsedKind.data;
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
  const extension = CONTENT_TYPES[contentType];
  if (extension !== "jpg" && extension !== "png") return errorResponse(415, "unsupported-media", "Muster custody and scale evidence accept JPEG or PNG images");
  const registry = coreRegistry(c.env);
  const point = await registry.musterPoint(pointId);
  if (!point) return errorResponse(404, "unknown-muster-point", "Muster Point is unknown");
  const scoped = (await registry.listMusterPointStaff(pointId)).some((scope) =>
    scope.operatorId === identity.id && scope.active && scope.revokedAt == null);
  if (!scoped) return errorResponse(403, "forbidden", "active point-scoped staff are required to capture Muster evidence");
  const receipt = await registry.musterPointReceipt(runId);
  if (kind === "receipt" && receipt) return errorResponse(409, "receipt-already-confirmed", "Muster Point Receipt is write-once");
  if (kind !== "receipt" && (!receipt || receipt.pointId !== pointId)) {
    return errorResponse(409, "muster-receipt-required", "collection and scale evidence require the Run's Muster Point Receipt");
  }
  const runResponse = await c.env.RUN_DO.get(c.env.RUN_DO.idFromName(runId)).fetch(new Request("http://do/"));
  if (runResponse.ok) {
    const body = RunSchema.safeParse((await runResponse.json() as { run?: unknown }).run);
    const runPointId = body.success ? body.data.musterPoint?.pointId ?? (body.data.delivery.kind === "muster-point" ? body.data.delivery.musterPointId : undefined) : undefined;
    if (!body.success || body.data.delivery.kind !== "muster-point" || runPointId !== pointId) {
      return errorResponse(409, "muster-run-point-mismatch", "capture point does not match the Run's Muster Point snapshot");
    }
  } else if (!receipt || receipt.pointId !== pointId) {
    return errorResponse(404, "unknown-muster-run", "a live Muster Run or its durable receipt is required");
  }
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0) return errorResponse(400, "empty-capture", "capture body is empty");
  if (bytes.byteLength > MAX_IMAGE_BYTES) return errorResponse(413, "capture-too-large", `capture exceeds ${MAX_IMAGE_BYTES} bytes`);
  const key = `evidence/runs/${runId}/muster/${kind}/${eventId}/${crypto.randomUUID()}.${extension}`;
  await c.env.ARCHIVE_BUCKET.put(key, bytes, {
    httpMetadata: { contentType },
    customMetadata: {
      ownerId: identity.id,
      mediaKind: "image",
      mediaPurpose: "run-evidence",
      runId,
      musterPointId: pointId,
      musterEvidenceKind: kind,
      musterEventId: eventId,
      capturedByOperatorId: identity.id,
    },
  });
  return c.json({ ref: `r2://archive/${key}`, url: `/captures/${encodeURIComponent(key)}`, bytes: bytes.byteLength });
}

export function capturesRoute(): Hono<{ Bindings: Env }> {
  const app = new Hono<{ Bindings: Env }>();

  app.post("/muster", withOpsAuth(), requireOpsRole("operator"), musterUpload);
  app.post("/linked/:captureId", (c) => completeLinkedCapture(c));

  app.post("/", async (c) => {
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") {
      return errorResponse(401, "unauthorized", "a participant identity is required to upload captures");
    }
    const contentType = c.req.header("content-type")?.split(";")[0]?.trim() ?? "";
    const extension = CONTENT_TYPES[contentType];
    if (!extension) return errorResponse(415, "unsupported-media", "captures accept JPEG, PNG, MP4, or QuickTime bytes");
    const video = contentType.startsWith("video/");
    const durationMs = Number(c.req.header("x-capture-duration-ms"));
    if (video && (!Number.isInteger(durationMs) || durationMs <= 0 || durationMs > MAX_VIDEO_DURATION_MS)) {
      return errorResponse(400, "invalid-video-duration", "product videos must declare a duration from 1 to 15000 milliseconds");
    }
    const runId = c.req.header("x-run-id");
    const requestedPurpose = c.req.header("x-capture-purpose");
    if (runId && requestedPurpose && requestedPurpose !== "run-evidence") {
      return errorResponse(400, "invalid-capture-purpose", "run captures are always run evidence");
    }
    const purpose = runId ? "run-evidence" : requestedPurpose ?? "product";
    if (purpose !== "run-evidence" && purpose !== "product" && purpose !== "intent") {
      return errorResponse(400, "invalid-capture-purpose", "capture purpose must be product, intent, or run-evidence");
    }
    if (purpose === "intent" && who.role !== "buyer") return errorResponse(403, "forbidden", "only buyers may upload intent media");
    if (runId) {
      if (who.role !== "runner") return errorResponse(403, "forbidden", "only runners may upload run handoff evidence");
      if (video) return errorResponse(415, "unsupported-media", "run handoff evidence remains photo-only");
      const access = await runForParticipant(c.env, runId, who);
      if ("denied" in access) return access.denied;
    }
    const bytes = await c.req.arrayBuffer();
    if (bytes.byteLength === 0) return errorResponse(400, "empty-capture", "capture body is empty");
    const maxBytes = video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (bytes.byteLength > maxBytes) return errorResponse(413, "capture-too-large", `capture exceeds ${maxBytes} bytes`);
    const key = runId
      ? `evidence/runs/${runId}/${crypto.randomUUID()}.${extension}`
      : `${purpose === "intent" ? "intents" : "products"}/captures/${crypto.randomUUID()}.${extension}`;
    await c.env.ARCHIVE_BUCKET.put(key, bytes, {
      httpMetadata: { contentType },
      customMetadata: {
        ownerId: who.id,
        mediaKind: video ? "video" : "image",
        mediaPurpose: purpose,
        ...(runId ? { runId } : {}),
      },
    });
    return c.json({ ref: `r2://archive/${key}`, url: `/captures/${encodeURIComponent(key)}`, bytes: bytes.byteLength });
  });

  app.get("/:key{.+}", async (c) => {
    const who = c.get("participant");
    if (who.source === "anonymous" || who.source === "unauthenticated") {
      return errorResponse(401, "unauthorized", "a participant identity is required to read captures");
    }
    const key = decodeURIComponent(c.req.param("key"));
    if (!["captures/", "products/captures/", "intents/captures/", "evidence/runs/"].some((prefix) => key.startsWith(prefix))) {
      return errorResponse(404, "not-found", "unknown capture");
    }
    const object = await c.env.ARCHIVE_BUCKET.get(key);
    if (!object) return errorResponse(404, "not-found", "unknown capture");
    if (object.customMetadata?.musterEvidenceKind) {
      const denied = await participantMusterEvidenceAllowed(c, who, key, object);
      if (denied) return denied;
    } else {
      let allowed = object.customMetadata?.ownerId === who.id;
      const runId = object.customMetadata?.runId;
      if (!allowed && runId) {
        const access = await runForParticipant(c.env, runId, who);
        if ("denied" in access) return access.denied;
        const ref = `r2://archive/${key}`;
        allowed = access.run.handoffs.some((handoff) => handoff.photoCaptureRef === ref);
      }
      if (!allowed) return errorResponse(403, "forbidden", "capture is visible only to its owner and run participants");
    }
    return new Response(object.body, {
      headers: {
        "content-type": object.httpMetadata?.contentType ?? "application/octet-stream",
        "cache-control": "private, no-store",
      },
    });
  });

  return app;
}
