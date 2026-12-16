import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  operatorInvitations,
  operatorOrganizations,
  participantAuthUsers,
} from "../../../../infra/drizzle/participant-auth.js";
import type { ParticipantAuthEmailSender } from "./mailer.js";
import type { ParticipantAuthDatabase } from "./links.js";

export const OPS_PROVISIONING_USER_ID = "system_ops_provisioning";
export const OPS_PROVISIONING_USER_EMAIL = "ops-provisioning@system.internal";

export const OperatorProvisioningRequestSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80),
  ownerEmail: z.string().trim().email().max(254).transform((email) => email.toLowerCase()),
  resend: z.boolean().optional().default(false),
}).strict();

export type OperatorProvisioningRequest = z.infer<typeof OperatorProvisioningRequestSchema>;

export class OperatorProvisioningError extends Error {
  constructor(
    readonly status: 409 | 502,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

interface ProvisioningRecord {
  organization: { id: string; name: string; slug: string };
  invitation: { id: string; status: string; expiresAt: Date };
  organizationCreated: boolean;
  invitationCreated: boolean;
  shouldSend: boolean;
}

export async function provisionOperatorOrganization(
  db: ParticipantAuthDatabase,
  input: OperatorProvisioningRequest,
  sendEmail: ParticipantAuthEmailSender,
  baseUrl: string,
  requestId: string,
) {
  let record: ProvisioningRecord;
  try {
    record = await db.transaction(async (tx) => {
      const existing = (await tx.select().from(operatorOrganizations)
        .where(eq(operatorOrganizations.slug, input.slug)).limit(1))[0];
      const organizationId = existing?.id ?? `org_${crypto.randomUUID()}`;
      if (!existing) {
        await tx.insert(operatorOrganizations).values({
          id: organizationId,
          name: input.name,
          slug: input.slug,
          createdAt: new Date(),
          updatedAt: new Date(),
        }).onConflictDoNothing();
      }
      const organization = (await tx.select().from(operatorOrganizations)
        .where(eq(operatorOrganizations.slug, input.slug)).limit(1).for("update"))[0];
      if (!organization) throw new OperatorProvisioningError(409, "organization-slug-conflict", "operator organization slug is unavailable");
      if (organization.name !== input.name) {
        throw new OperatorProvisioningError(409, "organization-slug-conflict", "the slug is already used by another operator business");
      }
      const systemUser = (await tx.select().from(participantAuthUsers)
        .where(eq(participantAuthUsers.id, OPS_PROVISIONING_USER_ID)).limit(1))[0];
      if (systemUser && systemUser.email !== OPS_PROVISIONING_USER_EMAIL) {
        throw new OperatorProvisioningError(409, "system-user-conflict", "internal provisioning identity requires reconciliation");
      }
      if (!systemUser) {
        const at = new Date();
        await tx.insert(participantAuthUsers).values({
          id: OPS_PROVISIONING_USER_ID,
          name: "Market Runs Ops Provisioning",
          email: OPS_PROVISIONING_USER_EMAIL,
          emailVerified: true,
          createdAt: at,
          updatedAt: at,
        });
      }
      const invitations = await tx.select().from(operatorInvitations).where(and(
        eq(operatorInvitations.organizationId, organization.id),
        eq(operatorInvitations.email, input.ownerEmail),
      )).orderBy(desc(operatorInvitations.createdAt));
      const accepted = invitations.find((invitation) => invitation.status === "accepted");
      if (accepted) {
        return {
          organization: { id: organization.id, name: organization.name, slug: organization.slug },
          invitation: { id: accepted.id, status: accepted.status, expiresAt: accepted.expiresAt },
          organizationCreated: !existing,
          invitationCreated: false,
          shouldSend: false,
        };
      }
      const now = new Date();
      const pending = invitations.find((invitation) => invitation.status === "pending");
      if (pending) {
        const expired = pending.expiresAt <= now;
        if (expired) {
          await tx.update(operatorInvitations).set({ expiresAt: new Date(now.getTime() + 48 * 60 * 60_000) })
            .where(eq(operatorInvitations.id, pending.id));
          pending.expiresAt = new Date(now.getTime() + 48 * 60 * 60_000);
        }
        return {
          organization: { id: organization.id, name: organization.name, slug: organization.slug },
          invitation: { id: pending.id, status: pending.status, expiresAt: pending.expiresAt },
          organizationCreated: !existing,
          invitationCreated: false,
          shouldSend: expired || input.resend,
        };
      }
      const invitation = {
        id: `inv_${crypto.randomUUID()}`,
        organizationId: organization.id,
        email: input.ownerEmail,
        role: "owner",
        status: "pending",
        expiresAt: new Date(now.getTime() + 48 * 60 * 60_000),
        inviterId: OPS_PROVISIONING_USER_ID,
        createdAt: now,
      };
      await tx.insert(operatorInvitations).values(invitation);
      return {
        organization: { id: organization.id, name: organization.name, slug: organization.slug },
        invitation: { id: invitation.id, status: invitation.status, expiresAt: invitation.expiresAt },
        organizationCreated: !existing,
        invitationCreated: true,
        shouldSend: true,
      };
    });
  } catch (cause) {
    if (cause instanceof OperatorProvisioningError) throw cause;
    throw cause;
  }
  const delivery = record.shouldSend ? "sent" : record.invitation.status === "accepted" ? "not-required" : "not-requested";
  if (record.shouldSend) {
    try {
      await sendEmail({
        kind: "organization-invitation",
        email: input.ownerEmail,
        url: new URL(`/invitations/${encodeURIComponent(record.invitation.id)}`, baseUrl).href,
        role: "owner",
        organization: { id: record.organization.id, name: record.organization.name },
        inviter: { email: OPS_PROVISIONING_USER_EMAIL, name: "Market Runs Ops Provisioning" },
      });
    } catch {
      throw new OperatorProvisioningError(502, "invitation-delivery-failed", "the durable invitation exists but email delivery failed; retry with resend=true", {
        organizationId: record.organization.id,
        invitationId: record.invitation.id,
      });
    }
  }
  console.log(JSON.stringify({
    event: "identity.operator_organization.provisioning",
    requestId,
    organizationId: record.organization.id,
    invitationId: record.invitation.id,
    organizationCreated: record.organizationCreated,
    invitationCreated: record.invitationCreated,
    delivery,
  }));
  return {
    status: record.organizationCreated || record.invitationCreated ? 201 : 200,
    body: {
      organization: record.organization,
      invitation: { ...record.invitation, expiresAt: record.invitation.expiresAt.getTime() },
      organizationCreated: record.organizationCreated,
      invitationCreated: record.invitationCreated,
      delivery,
    },
  };
}
