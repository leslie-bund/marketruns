import { z } from "zod";

const OrganizationSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
}).strict();
const InviterSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().max(200),
}).strict();
const ParticipantAuthEmailSchema = z.object({
  kind: z.enum(["magic-link", "organization-invitation"]),
  email: z.string().trim().email().max(254),
  url: z.string().url().max(2048),
  organization: OrganizationSchema.optional(),
  inviter: InviterSchema.optional(),
  role: z.string().min(1).max(100).optional(),
}).strict().superRefine((value, context) => {
  if (value.kind === "organization-invitation" && !value.organization) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["organization"], message: "organization is required for an invitation" });
  }
});

export interface ParticipantAuthEmailOptions {
  resendApiKey?: string | undefined;
  resendFromEmail?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

export interface ParticipantAuthEmailResult {
  status: number;
  body: Record<string, unknown>;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character);
}

function content(input: z.infer<typeof ParticipantAuthEmailSchema>): { subject: string; text: string; html: string } {
  const url = escapeHtml(input.url);
  if (input.kind === "magic-link") {
    return {
      subject: "Your Market Runs sign-in link",
      text: `Sign in to Market Runs using this one-time link:\n${input.url}\n\nThis link expires in 10 minutes. If you did not request it, ignore this email.`,
      html: `<p>Sign in to Market Runs using this one-time link:</p><p><a href="${url}">Sign in to Market Runs</a></p><p>This link expires in 10 minutes. If you did not request it, ignore this email.</p>`,
    };
  }
  const organization = input.organization!;
  const invitedBy = input.inviter?.email ? ` invited by ${escapeHtml(input.inviter.email)}` : "";
  const role = input.role ? ` as ${escapeHtml(input.role)}` : "";
  return {
    subject: `You're invited to join ${organization.name} on Market Runs`,
    text: `You've been invited to join ${organization.name}${input.inviter?.email ? ` (invited by ${input.inviter.email})` : ""}${input.role ? ` as ${input.role}` : ""}.\n\nAccept the invitation:\n${input.url}\n\nSign in or create an account with this email address to accept.`,
    html: `<p>You've been invited to join <strong>${escapeHtml(organization.name)}</strong>${invitedBy}${role}.</p><p><a href="${url}">Accept the invitation</a></p><p>Sign in or create an account with this email address to accept.</p>`,
  };
}

export async function sendParticipantAuthEmail(raw: unknown, options: ParticipantAuthEmailOptions): Promise<ParticipantAuthEmailResult> {
  const parsed = ParticipantAuthEmailSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: 400, body: { error: "invalid-request", message: "a valid participant auth email payload is required" } };
  }
  if (!options.resendApiKey || !options.resendFromEmail) {
    return { status: 503, body: { error: "email-unconfigured", message: "participant auth email delivery is not configured" } };
  }
  const message = content(parsed.data);
  const fetcher = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.resendApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: options.resendFromEmail,
        to: [parsed.data.email],
        subject: message.subject,
        text: message.text,
        html: message.html,
      }),
    });
  } catch {
    return { status: 502, body: { error: "email-delivery-failed", message: "participant auth email delivery failed" } };
  }
  if (!response.ok) {
    return { status: 502, body: { error: "email-delivery-failed", message: `participant auth email delivery failed with status ${response.status}` } };
  }
  const receipt = await response.json().catch(() => ({})) as { id?: unknown };
  return { status: 200, body: { ok: true, ...(typeof receipt.id === "string" ? { providerRef: receipt.id } : {}) } };
}
