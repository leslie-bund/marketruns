import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, createAccessControl, magicLink, organization } from "better-auth/plugins";
import { participantAuthSchema } from "../../../../infra/drizzle/participant-auth.js";
import { createWebhookEmailSender, type ParticipantAuthEmailSender } from "./mailer.js";
import {
  PARTICIPANT_AUTH_BASE_PATH,
  PARTICIPANT_SESSION_SECONDS,
  PARTICIPANT_SESSION_UPDATE_AGE_SECONDS,
  participantSocialProviders,
  trustedParticipantOrigins,
  validateParticipantAuthConfig,
  type ParticipantAuthEnv,
} from "./config.js";
import type { ParticipantAuthDatabase } from "./links.js";

const operatorAccess = createAccessControl({
  organization: ["update", "delete"],
  member: ["create", "update", "delete"],
  invitation: ["create", "cancel"],
  point: ["read", "manage"],
  custody: ["read", "confirm"],
  dispatch: ["read", "manage"],
  association: ["read", "manage"],
  inventory: ["read", "manage"],
  verification: ["read", "review"],
} as const);

export const operatorRoles = {
  owner: operatorAccess.newRole({
    organization: ["update", "delete"],
    member: ["create", "update", "delete"],
    invitation: ["create", "cancel"],
    point: ["read", "manage"],
    custody: ["read", "confirm"],
    dispatch: ["read", "manage"],
    association: ["read", "manage"],
    inventory: ["read", "manage"],
    verification: ["read", "review"],
  }),
  manager: operatorAccess.newRole({
    organization: ["update"],
    member: ["create", "update", "delete"],
    invitation: ["create", "cancel"],
    point: ["read", "manage"],
    custody: ["read", "confirm"],
    dispatch: ["read", "manage"],
    association: ["read", "manage"],
    inventory: ["read", "manage"],
    verification: ["read", "review"],
  }),
  receiver: operatorAccess.newRole({
    organization: [],
    member: [],
    invitation: [],
    point: ["read"],
    custody: ["read", "confirm"],
    dispatch: ["read"],
    association: ["read"],
    inventory: ["read", "manage"],
    verification: ["read"],
  }),
  dispatcher: operatorAccess.newRole({
    organization: [],
    member: [],
    invitation: [],
    point: ["read"],
    custody: ["read"],
    dispatch: ["read", "manage"],
    association: ["read", "manage"],
    inventory: ["read"],
    verification: ["read"],
  }),
  viewer: operatorAccess.newRole({
    organization: [],
    member: [],
    invitation: [],
    point: ["read"],
    custody: ["read"],
    dispatch: ["read"],
    association: ["read"],
    inventory: ["read"],
    verification: ["read"],
  }),
};

export interface ParticipantAuthDependencies {
  sendEmail?: ParticipantAuthEmailSender;
}

export function createParticipantAuth(
  env: ParticipantAuthEnv,
  db: ParticipantAuthDatabase,
  dependencies: ParticipantAuthDependencies = {},
) {
  validateParticipantAuthConfig(env);
  const sendEmail = dependencies.sendEmail ?? createWebhookEmailSender(env);
  return betterAuth({
    appName: "Market Runs Participant and Muster",
    baseURL: env.PARTICIPANT_AUTH_BASE_URL!,
    basePath: PARTICIPANT_AUTH_BASE_PATH,
    secret: env.PARTICIPANT_AUTH_SECRET!,
    database: drizzleAdapter(db, { provider: "pg", schema: participantAuthSchema }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: false,
      minPasswordLength: 12,
      requireEmailVerification: false,
    },
    socialProviders: participantSocialProviders(env),
    trustedOrigins: trustedParticipantOrigins(env),
    session: {
      expiresIn: PARTICIPANT_SESSION_SECONDS,
      updateAge: PARTICIPANT_SESSION_UPDATE_AGE_SECONDS,
      cookieCache: { enabled: false },
    },
    advanced: { useSecureCookies: env.IDENTITY_ENV === "staging" || env.IDENTITY_ENV === "production" },
    plugins: [
      bearer(),
      magicLink({
        expiresIn: 10 * 60,
        disableSignUp: false,
        sendMagicLink: async ({ email, url }) => {
          await sendEmail({ kind: "magic-link", email, url });
        },
      }),
      organization({
        allowUserToCreateOrganization: false,
        creatorRole: "owner",
        membershipLimit: 250,
        invitationExpiresIn: 48 * 60 * 60,
        cancelPendingInvitationsOnReInvite: true,
        ac: operatorAccess,
        roles: operatorRoles,
        sendInvitationEmail: async ({ id, email, role, organization: business, inviter }) => {
          const url = new URL(`/invitations/${encodeURIComponent(id)}`, env.PARTICIPANT_AUTH_BASE_URL!).href;
          await sendEmail({
            kind: "organization-invitation",
            email,
            url,
            role,
            organization: { id: business.id, name: business.name },
            inviter: { email: inviter.user.email, name: inviter.user.name },
          });
        },
      }),
    ],
  });
}

export type ParticipantAuth = ReturnType<typeof createParticipantAuth>;
