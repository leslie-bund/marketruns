import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const participantAuthUsers = pgTable("participant_auth_user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const participantAuthSessions = pgTable("participant_auth_session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  activeOrganizationId: text("active_organization_id"),
  userId: text("user_id").notNull().references(() => participantAuthUsers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("participant_auth_session_user_idx").on(table.userId),
  index("participant_auth_session_expires_idx").on(table.expiresAt),
]);

export const participantAuthAccounts = pgTable("participant_auth_account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => participantAuthUsers.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("participant_auth_account_user_idx").on(table.userId),
  uniqueIndex("participant_auth_account_provider_unique").on(table.providerId, table.accountId),
]);

export const participantAuthVerifications = pgTable("participant_auth_verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("participant_auth_verification_identifier_idx").on(table.identifier)]);

export const operatorOrganizations = pgTable("operator_organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  metadata: text("metadata"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const operatorMembers = pgTable("operator_member", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => operatorOrganizations.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => participantAuthUsers.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("operator_member_organization_user_unique").on(table.organizationId, table.userId),
  index("operator_member_user_idx").on(table.userId),
  check("operator_member_role_valid", sql`${table.role} IN ('owner', 'manager', 'receiver', 'dispatcher', 'viewer')`),
]);

export const operatorInvitations = pgTable("operator_invitation", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => operatorOrganizations.id, { onDelete: "cascade" }),
  email: text("email").notNull(),
  role: text("role").notNull(),
  status: text("status").notNull().default("pending"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  inviterId: text("inviter_id").notNull().references(() => participantAuthUsers.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("operator_invitation_organization_idx").on(table.organizationId),
  index("operator_invitation_email_idx").on(table.email),
  check("operator_invitation_role_valid", sql`${table.role} IN ('owner', 'manager', 'receiver', 'dispatcher', 'viewer')`),
  check("operator_invitation_status_valid", sql`${table.status} IN ('pending', 'accepted', 'rejected', 'canceled')`),
]);

/** The only credential-to-domain mapping; no legal identity or second Participant profile lives here. */
export const participantAuthLinks = pgTable("participant_auth_participant_link", {
  userId: text("user_id").primaryKey().references(() => participantAuthUsers.id, { onDelete: "cascade" }),
  participantId: text("participant_id").notNull().unique(),
  linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("participant_auth_participant_link_participant_idx").on(table.participantId)]);

export const participantAuthNativeRequests = pgTable("participant_auth_native_request", {
  id: text("id").primaryKey(),
  codeChallenge: text("code_challenge").notNull(),
  method: text("method").notNull().default("unspecified"),
  callbackMode: text("callback_mode").notNull().default("app"),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("participant_auth_native_request_expires_idx").on(table.expiresAt),
  check("participant_auth_native_request_challenge_valid", sql`${table.codeChallenge} ~ '^[A-Za-z0-9_-]{43}$'`),
  check("participant_auth_native_request_method_valid", sql`${table.method} IN ('magic-link', 'google', 'apple', 'unspecified')`),
  check("participant_auth_native_request_callback_mode_valid", sql`${table.callbackMode} = 'app'`),
  check("participant_auth_native_request_expiry_valid", sql`${table.expiresAt} > ${table.createdAt}`),
]);

export const participantAuthNativeGrants = pgTable("participant_auth_native_grant", {
  requestId: text("request_id").primaryKey().references(() => participantAuthNativeRequests.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => participantAuthUsers.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("participant_auth_native_grant_user_idx").on(table.userId),
  index("participant_auth_native_grant_expires_idx").on(table.expiresAt),
  index("participant_auth_native_grant_consumed_idx").on(table.consumedAt),
  check("participant_auth_native_grant_code_hash_valid", sql`${table.codeHash} ~ '^[a-f0-9]{64}$'`),
  check("participant_auth_native_grant_expiry_valid", sql`${table.expiresAt} > ${table.createdAt}`),
]);

export const participantAuthSchema = {
  user: participantAuthUsers,
  session: participantAuthSessions,
  account: participantAuthAccounts,
  verification: participantAuthVerifications,
  organization: operatorOrganizations,
  member: operatorMembers,
  invitation: operatorInvitations,
};
