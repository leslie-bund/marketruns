import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { BiometricDiagnosticArtifact, BiometricDiagnosticOperation, BiometricDiagnosticSession } from "@market-runs/proto";
import { biometricDiagnosticSessions, faceEnrollments } from "../../../infra/drizzle/schema.js";
import type * as schema from "../../../infra/drizzle/schema.js";

const CAPTURE_WINDOW_MS = 5 * 60_000;
const IMAGE_TTL_MS = 10 * 60_000;
const METADATA_TTL_MS = 7 * 24 * 60 * 60_000;
const diagnosticPrefix = (id: string) => `diagnostics/${id}`;
const diagnosticKeys = (id: string) => ({
  "authentication-source": `${diagnosticPrefix(id)}/authentication-source.jpg`,
  "enrollment-arcface": `${diagnosticPrefix(id)}/enrollment-arcface.png`,
  "authentication-arcface": `${diagnosticPrefix(id)}/authentication-arcface.png`,
  "authentication-liveness": `${diagnosticPrefix(id)}/authentication-liveness.png`,
});

type Row = typeof biometricDiagnosticSessions.$inferSelect;
type Db = PostgresJsDatabase<typeof schema>;
type Outcome = NonNullable<BiometricDiagnosticSession["outcome"]>;
export interface BiometricDiagnosticClaim { id: string; participantId: string; enrollmentCaptureObjectKey: string }
export interface BiometricDiagnosticResult {
  outcome: Outcome;
  modelVersion: string;
  liveness: { score: number; threshold: number; reason: string | null };
  faceMatch?: { score: number; threshold: number; similarityBucket: "low" | "medium" | "high" };
}
export interface BiometricDiagnosticArtifacts {
  authenticationSource: Uint8Array;
  enrollmentArcface: Uint8Array;
  authenticationArcface: Uint8Array;
  authenticationLiveness: Uint8Array;
}
export interface BiometricDiagnostics {
  create(participantId: string, requestedBy: string): Promise<BiometricDiagnosticSession>;
  list(): Promise<BiometricDiagnosticSession[]>;
  get(id: string): Promise<BiometricDiagnosticSession | null>;
  claim(participantId: string, operation: BiometricDiagnosticOperation, requestId: string): Promise<BiometricDiagnosticClaim | null>;
  enrollmentImage(key: string): Promise<Uint8Array>;
  saveArtifacts(id: string, artifacts: BiometricDiagnosticArtifacts): Promise<void>;
  complete(id: string, result: BiometricDiagnosticResult): Promise<void>;
  fail(id: string, reason: string): Promise<void>;
  readArtifact(id: string, artifact: BiometricDiagnosticArtifact): Promise<Response | null>;
  deleteArtifacts(id: string): Promise<boolean>;
  cleanup(): Promise<void>;
}

const rounded = (value: number) => Number(value.toFixed(4));
function project(row: Row, now: Date): BiometricDiagnosticSession {
  return {
    id: row.id, participantId: row.participantId, requestedBy: row.requestedBy,
    status: row.status as BiometricDiagnosticSession["status"],
    operation: row.operation as BiometricDiagnosticSession["operation"],
    outcome: row.outcome as BiometricDiagnosticSession["outcome"],
    requestId: row.requestId, modelVersion: row.modelVersion,
    liveness: row.livenessScore !== null && row.livenessThreshold !== null ? {
      score: row.livenessScore, threshold: row.livenessThreshold,
      scoreMinusThreshold: rounded(row.livenessScore - row.livenessThreshold),
      outcome: row.livenessScore >= row.livenessThreshold ? "pass" : "fail", reason: row.livenessReason,
    } : null,
    faceMatch: row.faceSimilarity !== null && row.faceThreshold !== null && row.similarityBucket ? {
      score: row.faceSimilarity, threshold: row.faceThreshold,
      scoreMinusThreshold: rounded(row.faceSimilarity - row.faceThreshold),
      outcome: row.faceSimilarity >= row.faceThreshold ? "pass" : "fail",
      similarityBucket: row.similarityBucket as "low" | "medium" | "high",
    } : null,
    error: row.error,
    imagesAvailable: row.imagesDeletedAt === null && row.imagesExpireAt !== null && row.imagesExpireAt > now,
    imagesExpireAt: row.imagesExpireAt?.getTime() ?? null,
    createdAt: row.createdAt.getTime(), updatedAt: row.updatedAt.getTime(), expiresAt: row.expiresAt.getTime(),
    completedAt: row.completedAt?.getTime() ?? null, metadataExpiresAt: row.metadataExpiresAt.getTime(),
  };
}

export function createDrizzleBiometricDiagnostics(db: Db, bucket: R2Bucket, clock: () => Date = () => new Date()): BiometricDiagnostics {
  async function expireAwaiting() {
    await db.update(biometricDiagnosticSessions).set({ status: "expired", updatedAt: clock() })
      .where(and(inArray(biometricDiagnosticSessions.status, ["awaiting", "processing"]), lt(biometricDiagnosticSessions.expiresAt, clock())));
  }
  async function removeDiagnosticObjects(id: string) {
    await bucket.delete(Object.values(diagnosticKeys(id)));
  }
  return {
    async create(participantId, requestedBy) {
      return db.transaction(async (tx) => {
        const enrollment = (await tx.select({ captureObjectKey: faceEnrollments.captureObjectKey }).from(faceEnrollments)
          .where(eq(faceEnrollments.participantId, participantId)).limit(1).for("update"))[0];
        if (!enrollment?.captureObjectKey) throw new Error("face-not-enrolled");
        const at = clock();
        await tx.update(biometricDiagnosticSessions).set({ status: "expired", updatedAt: at })
          .where(and(eq(biometricDiagnosticSessions.participantId, participantId), eq(biometricDiagnosticSessions.status, "awaiting")));
        const row = (await tx.insert(biometricDiagnosticSessions).values({
          id: crypto.randomUUID(), participantId, requestedBy, status: "awaiting",
          enrollmentCaptureObjectKey: enrollment.captureObjectKey, expiresAt: new Date(at.getTime() + CAPTURE_WINDOW_MS),
          metadataExpiresAt: new Date(at.getTime() + METADATA_TTL_MS), createdAt: at, updatedAt: at,
        }).returning())[0];
        if (!row) throw new Error("diagnostic session creation failed");
        return project(row, at);
      });
    },
    async list() {
      await expireAwaiting();
      const rows = await db.select().from(biometricDiagnosticSessions).orderBy(desc(biometricDiagnosticSessions.createdAt)).limit(50);
      return rows.map((row) => project(row, clock()));
    },
    async get(id) {
      await expireAwaiting();
      const row = (await db.select().from(biometricDiagnosticSessions).where(eq(biometricDiagnosticSessions.id, id)).limit(1))[0];
      return row ? project(row, clock()) : null;
    },
    async claim(participantId, operation, requestId) {
      return db.transaction(async (tx) => {
        const at = clock();
        const candidate = (await tx.select().from(biometricDiagnosticSessions).where(and(
          eq(biometricDiagnosticSessions.participantId, participantId), eq(biometricDiagnosticSessions.status, "awaiting"),
          gt(biometricDiagnosticSessions.expiresAt, at),
        )).orderBy(desc(biometricDiagnosticSessions.createdAt)).limit(1).for("update", { skipLocked: true }))[0];
        if (!candidate) return null;
        const claimed = (await tx.update(biometricDiagnosticSessions).set({
          status: "processing", operation, requestId, imagesExpireAt: new Date(at.getTime() + IMAGE_TTL_MS),
          expiresAt: new Date(at.getTime() + CAPTURE_WINDOW_MS), updatedAt: at,
        }).where(and(eq(biometricDiagnosticSessions.id, candidate.id), eq(biometricDiagnosticSessions.status, "awaiting"))).returning())[0];
        return claimed ? { id: claimed.id, participantId: claimed.participantId, enrollmentCaptureObjectKey: claimed.enrollmentCaptureObjectKey } : null;
      });
    },
    async enrollmentImage(key) {
      const object = await bucket.get(key); if (!object) throw new Error("enrollment capture unavailable");
      return new Uint8Array(await object.arrayBuffer());
    },
    async saveArtifacts(id, artifacts) {
      const keys = diagnosticKeys(id);
      await Promise.all([
        bucket.put(keys["authentication-source"], artifacts.authenticationSource, { httpMetadata: { contentType: "image/jpeg", cacheControl: "no-store" } }),
        bucket.put(keys["enrollment-arcface"], artifacts.enrollmentArcface, { httpMetadata: { contentType: "image/png", cacheControl: "no-store" } }),
        bucket.put(keys["authentication-arcface"], artifacts.authenticationArcface, { httpMetadata: { contentType: "image/png", cacheControl: "no-store" } }),
        bucket.put(keys["authentication-liveness"], artifacts.authenticationLiveness, { httpMetadata: { contentType: "image/png", cacheControl: "no-store" } }),
      ]);
    },
    async complete(id, result) {
      const at = clock();
      await db.update(biometricDiagnosticSessions).set({
        status: "complete", outcome: result.outcome, modelVersion: result.modelVersion,
        livenessScore: rounded(result.liveness.score), livenessThreshold: result.liveness.threshold, livenessReason: result.liveness.reason,
        faceSimilarity: result.faceMatch ? rounded(result.faceMatch.score) : null,
        faceThreshold: result.faceMatch?.threshold ?? null, similarityBucket: result.faceMatch?.similarityBucket ?? null,
        completedAt: at, updatedAt: at,
      }).where(and(eq(biometricDiagnosticSessions.id, id), eq(biometricDiagnosticSessions.status, "processing")));
    },
    async fail(id, reason) {
      const at = clock();
      await db.update(biometricDiagnosticSessions).set({ status: "failed", outcome: "diagnostic-error", error: reason.slice(0, 200), completedAt: at, updatedAt: at })
        .where(and(eq(biometricDiagnosticSessions.id, id), eq(biometricDiagnosticSessions.status, "processing")));
    },
    async readArtifact(id, artifact) {
      const row = (await db.select().from(biometricDiagnosticSessions).where(eq(biometricDiagnosticSessions.id, id)).limit(1))[0];
      if (!row || !project(row, clock()).imagesAvailable) return null;
      const key = artifact === "enrollment-source" ? row.enrollmentCaptureObjectKey : diagnosticKeys(id)[artifact];
      const object = await bucket.get(key); if (!object) return null;
      return new Response(object.body, { headers: {
        "content-type": artifact.endsWith("source") ? "image/jpeg" : "image/png",
        "cache-control": "private, no-store", "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'", "content-disposition": "inline",
      } });
    },
    async deleteArtifacts(id) {
      const rows = await db.update(biometricDiagnosticSessions).set({ imagesDeletedAt: clock(), updatedAt: clock() })
        .where(and(eq(biometricDiagnosticSessions.id, id), isNull(biometricDiagnosticSessions.imagesDeletedAt))).returning({ id: biometricDiagnosticSessions.id });
      if (rows.length === 0) return false;
      await removeDiagnosticObjects(id); return true;
    },
    async cleanup() {
      await expireAwaiting();
      const expiredImages = await db.select({ id: biometricDiagnosticSessions.id }).from(biometricDiagnosticSessions).where(and(
        isNull(biometricDiagnosticSessions.imagesDeletedAt), lt(biometricDiagnosticSessions.imagesExpireAt, clock()),
      )).limit(100);
      for (const row of expiredImages) await removeDiagnosticObjects(row.id);
      if (expiredImages.length) await db.update(biometricDiagnosticSessions).set({ imagesDeletedAt: clock() })
        .where(inArray(biometricDiagnosticSessions.id, expiredImages.map((row) => row.id)));
      const expiredMetadata = await db.select({ id: biometricDiagnosticSessions.id }).from(biometricDiagnosticSessions)
        .where(lt(biometricDiagnosticSessions.metadataExpiresAt, clock())).limit(20);
      for (const row of expiredMetadata) await removeDiagnosticObjects(row.id);
      if (expiredMetadata.length) await db.delete(biometricDiagnosticSessions)
        .where(inArray(biometricDiagnosticSessions.id, expiredMetadata.map((row) => row.id)));
    },
  };
}
