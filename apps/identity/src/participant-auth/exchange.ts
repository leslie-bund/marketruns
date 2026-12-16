import { verifySessionToken } from "@market-runs/domain";
import type { Session } from "@market-runs/proto";
import { sessionSecret } from "../env.js";
import type { IdentityStore } from "../store.js";
import { FRESH_FACE_EXCHANGE_WINDOW_MS, type ParticipantAuthEnv } from "./config.js";
import type { ParticipantLink } from "./links.js";

export interface CredentialSession {
  user: { id: string };
}

export interface FreshFaceExchangeDependencies {
  store: Pick<IdentityStore, "getAuthSession" | "getFaceEnrollment">;
  findLink(userId: string): Promise<ParticipantLink | null>;
  now?: () => Date;
}

export class ParticipantExchangeError extends Error {
  constructor(readonly status: 401 | 403 | 409 | 410, readonly code: string, message: string) {
    super(message);
  }
}

/** A long-lived credential cookie is never sufficient: only the existing fresh 1:1 face route unlocks this exchange. */
export async function exchangeFreshFaceForParticipantBearer(
  env: Pick<ParticipantAuthEnv, "IDENTITY_SESSION_SECRET" | "IDENTITY_ENV">,
  credentialSession: CredentialSession | null,
  faceAuthorization: string | null,
  deps: FreshFaceExchangeDependencies,
): Promise<{ participantId: string; session: Session }> {
  if (!credentialSession) {
    throw new ParticipantExchangeError(401, "credential-session-required", "sign in with a participant credential first");
  }
  if (!faceAuthorization?.startsWith("Bearer ")) {
    throw new ParticipantExchangeError(403, "fresh-face-required", "complete the existing face verification route for this device");
  }
  const link = await deps.findLink(credentialSession.user.id);
  if (!link) throw new ParticipantExchangeError(409, "participant-link-required", "resolve the canonical participant link first");
  const token = faceAuthorization.slice("Bearer ".length);
  const verified = await verifySessionToken(token, sessionSecret(env));
  if (!verified.ok) throw new ParticipantExchangeError(401, "face-proof-invalid", "face verification session is invalid or expired");
  if (verified.payload.participantId !== link.participantId) {
    throw new ParticipantExchangeError(403, "participant-mismatch", "face proof belongs to another participant");
  }
  const [proof, enrollment] = await Promise.all([
    deps.store.getAuthSession(verified.payload.tokenId),
    deps.store.getFaceEnrollment(link.participantId),
  ]);
  const now = deps.now?.() ?? new Date();
  if (!proof || proof.revokedAt || proof.expiresAt <= now || proof.participantId !== link.participantId) {
    throw new ParticipantExchangeError(401, "face-proof-invalid", "face verification session is revoked or unknown");
  }
  const verifiedAt = enrollment?.lastVerifiedAt;
  const futureAllowance = 30_000;
  if (!verifiedAt || now.getTime() - verifiedAt.getTime() > FRESH_FACE_EXCHANGE_WINDOW_MS ||
      verifiedAt.getTime() > now.getTime() + futureAllowance ||
      now.getTime() - proof.issuedAt.getTime() > FRESH_FACE_EXCHANGE_WINDOW_MS ||
      Math.abs(verifiedAt.getTime() - proof.issuedAt.getTime()) > FRESH_FACE_EXCHANGE_WINDOW_MS) {
    throw new ParticipantExchangeError(403, "fresh-face-required", "face verification must be completed within the last two minutes");
  }
  return {
    participantId: link.participantId,
    session: { token, tokenId: proof.tokenId, expiresAt: proof.expiresAt.getTime() },
  };
}
