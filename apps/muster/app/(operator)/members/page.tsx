"use client";

import { useState, type FormEvent } from "react";
import { useOperator } from "../../../components/operator-context";
import { PageHeader, StatePanel, Status } from "../../../components/ui";
import type { OperatorRole } from "../../../src/lib/permissions";

const roles: Array<{ id: OperatorRole; description: string }> = [
  { id: "owner", description: "Full business, member, and operational control" },
  { id: "manager", description: "Operational and member management without ownership transfer" },
  { id: "receiver", description: "Custody confirmation and inventory movements" },
  { id: "dispatcher", description: "Runner association and dispatch management" },
  { id: "viewer", description: "Read-only operational visibility" },
];

export default function MembersPage() {
  const { session, loading, error, can, refresh } = useOperator();
  const [pending, setPending] = useState(false);
  const [mutationError, setMutationError] = useState("");
  const [message, setMessage] = useState("");
  const members = session?.organization?.members ?? [];
  const allowed = can("member:manage");

  async function request(path: string, body: unknown, success: string, form?: HTMLFormElement) {
    setPending(true); setMutationError(""); setMessage("");
    try {
      const response = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({})) as { message?: string; error?: string };
      if (!response.ok) throw new Error(data.message ?? data.error ?? "Organization request failed.");
      setMessage(success); form?.reset(); await refresh();
    } catch (cause) { setMutationError(cause instanceof Error ? cause.message : "Organization request failed."); }
    finally { setPending(false); }
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session?.organization) return;
    const form = event.currentTarget; const values = new FormData(form);
    void request("/api/organizations/members", { organizationId: session.organization.id, email: values.get("email"), role: values.get("role") }, "Invitation created and delivery requested.", form);
  }

  return <>
    <PageHeader eyebrow="OPERATOR BUSINESS" title={session?.organization?.name ?? "Invitation required"} description="Organizations isolate Muster Point teams. Ops provisions each business and its owner; authenticated users can only accept valid invitations." />
    <StatePanel loading={loading} error={error}>
      {!session?.organization ? <section className="panel narrow-panel"><span className="eyebrow">INVITATION ONLY</span><h2>Your operator business is provisioned by Ops.</h2><p>Ask Ops for an owner or team invitation, then sign in with the invited email address and open the invitation link. Public organization creation is disabled.</p><p>A Muster Point and its permissions are still provisioned and authorized by the edge.</p></section> : <>
        <div className="members-grid"><section className="panel table-panel"><div className="panel-heading"><div><span className="eyebrow">TEAM</span><h2>{members.length} members</h2></div><span className="mono">{session.organization.slug}</span></div><div className="table-scroll"><table><thead><tr><th>Member</th><th>Email</th><th>Role</th></tr></thead><tbody>{members.map((member) => <tr key={member.id}><td><strong>{member.user.name}</strong><small>{member.userId === session.user.id ? "You" : member.userId}</small></td><td>{member.user.email}</td><td>{allowed ? <select aria-label={`Role for ${member.user.name}`} value={member.role} disabled={pending} onChange={async (event) => { const role = event.target.value; setPending(true); setMutationError(""); try { const response = await fetch("/api/organizations/members", { method: "PATCH", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId: session.organization!.id, memberId: member.id, role }) }); const body = await response.json().catch(() => ({})) as { message?: string }; if (!response.ok) throw new Error(body.message ?? "Role update failed."); setMessage("Member role updated."); await refresh(); } catch (cause) { setMutationError(cause instanceof Error ? cause.message : "Role update failed."); } finally { setPending(false); } }}>{roles.map((role) => <option key={role.id} value={role.id}>{role.id}</option>)}</select> : <Status value={member.role} />}</td></tr>)}</tbody></table></div></section>
          <aside className="panel"><span className="eyebrow">INVITATIONS</span><h2>Invite a team member</h2><p>The recipient signs in with the invited email, then accepts the opaque invitation.</p><form className="stack-form" onSubmit={invite}><label>Email address<input name="email" type="email" required /></label><label>Organization role<select name="role" defaultValue="viewer">{roles.map((role) => <option key={role.id} value={role.id}>{role.id}</option>)}</select></label>{!allowed && <p className="form-message error">An owner or manager role is required.</p>}{mutationError && <div className="form-result error" role="alert">{mutationError}</div>}{message && <div className="form-result success" role="status">{message}</div>}<button className="button" disabled={pending || !allowed}>{pending ? "Working…" : "Create invitation"}</button></form></aside></div>
        <section className="panel role-panel"><div><span className="eyebrow">ROLE BOUNDARIES</span><h2>Deliberate access, visible responsibility.</h2></div><div className="role-grid">{roles.map((role) => <article key={role.id}><Status value={role.id} /><p>{role.description}</p></article>)}</div></section>
      </>}
    </StatePanel>
  </>;
}
