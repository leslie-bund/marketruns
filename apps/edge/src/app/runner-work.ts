import type { InternalRunnerPool } from "@market-runs/proto";
import type { CoreRegistry } from "../registry/index.js";

export async function approvedInternalRunnerPool(
  registry: CoreRegistry,
  participantId: string,
  marketId: string,
): Promise<InternalRunnerPool | null> {
  const pool = await registry.activeRunnerPool(marketId, participantId);
  if (!pool?.approvedBy || !pool.approvedAt || !pool.riderAssociationId) return null;
  const association = await registry.riderAssociation(pool.riderAssociationId);
  if (association?.status !== "contracted") return null;
  const approved = (await registry.listInternalRunnerApplications(marketId)).some((application) =>
    application.participantId === participantId && application.status === "approved" &&
    application.riderAssociationId === pool.riderAssociationId);
  return approved ? pool : null;
}
