import { and, eq } from "drizzle-orm";
import { participantAuthLinks } from "../../../../infra/drizzle/participant-auth.js";
import type { createDatabase } from "../db.js";

export type ParticipantAuthDatabase = ReturnType<typeof createDatabase>["db"];

export interface ParticipantLink {
  userId: string;
  participantId: string;
  linkedAt: Date;
}

export class ParticipantLinkError extends Error {
  constructor(readonly code: "link-conflict" | "participant-linked", message: string) {
    super(message);
  }
}

export async function findParticipantLink(db: ParticipantAuthDatabase, userId: string): Promise<ParticipantLink | null> {
  return (await db.select({
    userId: participantAuthLinks.userId,
    participantId: participantAuthLinks.participantId,
    linkedAt: participantAuthLinks.linkedAt,
  }).from(participantAuthLinks).where(eq(participantAuthLinks.userId, userId)).limit(1))[0] ?? null;
}

export async function getOrCreateParticipantLink(
  db: ParticipantAuthDatabase,
  userId: string,
  participantId = `prt_${crypto.randomUUID()}`,
): Promise<ParticipantLink> {
  const existing = await findParticipantLink(db, userId);
  if (existing) return existing;
  const at = new Date();
  await db.insert(participantAuthLinks).values({
    userId,
    participantId,
    linkedAt: at,
    createdAt: at,
  }).onConflictDoNothing();
  const linked = await findParticipantLink(db, userId);
  if (linked) return linked;
  throw new ParticipantLinkError("participant-linked", "credential participant link could not be created");
}

export async function bindExistingParticipant(
  db: ParticipantAuthDatabase,
  userId: string,
  participantId: string,
): Promise<ParticipantLink> {
  const existing = await findParticipantLink(db, userId);
  if (existing) {
    if (existing.participantId !== participantId) {
      throw new ParticipantLinkError("link-conflict", "credential user is already linked to another participant");
    }
    return existing;
  }
  const claimed = await db.select({ userId: participantAuthLinks.userId }).from(participantAuthLinks)
    .where(eq(participantAuthLinks.participantId, participantId)).limit(1);
  if (claimed.length > 0) throw new ParticipantLinkError("participant-linked", "participant is already linked to another credential user");
  const at = new Date();
  await db.insert(participantAuthLinks).values({ userId, participantId, linkedAt: at, createdAt: at });
  const [link] = await db.select({
    userId: participantAuthLinks.userId,
    participantId: participantAuthLinks.participantId,
    linkedAt: participantAuthLinks.linkedAt,
  }).from(participantAuthLinks).where(and(
    eq(participantAuthLinks.userId, userId),
    eq(participantAuthLinks.participantId, participantId),
  )).limit(1);
  if (!link) throw new ParticipantLinkError("link-conflict", "participant link could not be created");
  return link;
}
