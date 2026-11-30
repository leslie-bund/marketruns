import type { MusterEvidenceRecord } from "@market-runs/proto";
import type { Env } from "../../config/env.js";
import { validateMusterEvidenceReference } from "../../app/routes/captures.js";
import type { CoreRegistry } from "../../registry/types.js";
import { errorResponse } from "../runtime/index.js";
import { collectionChallengeIssuanceFromAudits } from "./delivery-security.js";
import type { MusterCollectionChallengeIssuance } from "./delivery-security.js";

export const MUSTER_EVIDENCE_FRESHNESS_MS = 5 * 60 * 1000;

export async function validateMusterPhoto(
  env: Env,
  input: {
    runId: string;
    pointId: string;
    eventId: string;
    kind: "receipt" | "collection" | "scale-display";
    capturerId: string;
    captureRef: string;
    notBefore: number;
    now: number;
    maxAgeMs?: number;
  },
): Promise<Response | { capturedAt: number }> {
  const object = await validateMusterEvidenceReference(env, input.captureRef, input);
  if (object instanceof Response) return object;
  if (object.customMetadata?.mediaKind !== "image") {
    return errorResponse(400, "invalid-capture-media", "Muster custody and scale evidence must be images");
  }
  const uploadedAt = object.uploaded.getTime();
  if (uploadedAt + 1_000 < input.notBefore || uploadedAt > input.now + 5_000 ||
      (input.maxAgeMs !== undefined && input.now - uploadedAt > input.maxAgeMs)) {
    return errorResponse(409, "fresh-photo-required", "Capture a fresh image for this custody transfer or measurement");
  }
  return { capturedAt: input.now };
}

export async function ensureMusterEvidence(
  registry: CoreRegistry,
  evidence: MusterEvidenceRecord,
): Promise<Response | null> {
  const existing = (await registry.listMusterEvidence(evidence.runId)).find((entry) => entry.id === evidence.id);
  if (!existing) {
    await registry.saveMusterEvidence(evidence);
    return null;
  }
  if (existing.runId !== evidence.runId || existing.kind !== evidence.kind ||
      existing.captureRef !== evidence.captureRef || existing.capturedAt !== evidence.capturedAt ||
      existing.receiptAt !== evidence.receiptAt || existing.deleteAfter !== evidence.deleteAfter) {
    return errorResponse(409, "muster-evidence-conflict", "Muster evidence identity and retention are write-once");
  }
  return null;
}

export async function musterCollectionChallengeIssuance(
  registry: CoreRegistry,
  runId: string,
  pointId: string,
): Promise<MusterCollectionChallengeIssuance | null> {
  return collectionChallengeIssuanceFromAudits(await registry.listGovernanceAudit("muster-point", pointId), runId);
}

export async function musterCustodyContext(
  registry: CoreRegistry,
  runId: string,
  pointId: string,
): Promise<{ buyerId: string; designatedReceiverName?: string } | null> {
  const audits = await registry.listGovernanceAudit("muster-point", pointId);
  const receipt = audits.find((entry) => entry.action === "muster-run-receipt" && entry.metadata.runId === runId);
  if (!receipt || typeof receipt.metadata.buyerId !== "string") return null;
  const designatedReceiverName = typeof receipt.metadata.designatedReceiverName === "string"
    ? receipt.metadata.designatedReceiverName
    : undefined;
  return {
    buyerId: receipt.metadata.buyerId,
    ...(designatedReceiverName !== undefined ? { designatedReceiverName } : {}),
  };
}
