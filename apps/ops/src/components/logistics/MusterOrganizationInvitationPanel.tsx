import { useState, type FormEvent } from "react";
import { Building2, MailCheck, Send } from "lucide-react";
import { ActionNotice, EmptyState, JsonBlock, StatusBadge } from "../ops";
import { inviteMusterOrganization, type MusterOrganizationInvitationResult } from "../../lib/logistics-api";
import type { LogisticsFacility } from "./types";
import "./logistics.css";

export default function MusterOrganizationInvitationPanel({
  isAdmin,
  facilities = [],
}: {
  isAdmin: boolean;
  facilities?: readonly LogisticsFacility[];
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [pointId, setPointId] = useState("");
  const [resend, setResend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<MusterOrganizationInvitationResult | null>(null);
  const orderedFacilities = [...facilities].sort((left, right) =>
    Number(Boolean(left.organizationId)) - Number(Boolean(right.organizationId)) ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id));

  if (!isAdmin) return <section className="record-panel logistics-panel">
    <div className="panel-heading"><div><h2>Muster Organization invitations</h2><span>Separate Muster owner onboarding flow</span></div><StatusBadge status="admin" label="Admin only" /></div>
    <div className="logistics-panel-note"><Building2 size={17} /><p>Ops admins request Muster Organization invitations through the edge. The owner continues in the Muster invitation flow; this page never creates an Organization in the browser.</p></div>
    <EmptyState title="Admin authorization is required to request or resend invitations" icon={<MailCheck size={24} />} />
  </section>;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    try {
      setResult(await inviteMusterOrganization({
        name,
        slug,
        ownerEmail,
        resend,
        ...(pointId ? { pointId } : {}),
      }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The Muster invitation request could not be completed.");
    } finally {
      setBusy(false);
    }
  };

  return <section className="record-panel logistics-panel">
    <div className="panel-heading"><div><h2>Muster Organization invitations</h2><span>Request the edge-owned Muster owner onboarding flow</span></div><StatusBadge status="admin" label="Admin only" /></div>
    <div className="logistics-panel-note"><Building2 size={17} /><p>This sends an invitation request to the edge. Organization provisioning and owner acceptance remain in the Muster invitation flow; no Organization is created client-side.</p></div>
    <div className="detail-stack">
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <label>Organization name<input required maxLength={200} autoComplete="organization" value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label>URL-safe slug<input required maxLength={63} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" autoCapitalize="none" autoComplete="off" spellCheck={false} value={slug} onChange={(event) => setSlug(event.target.value)} /><small>Lowercase letters, numbers, and single hyphens between segments.</small></label>
        <label>Owner email<input required type="email" maxLength={254} autoComplete="email" value={ownerEmail} onChange={(event) => setOwnerEmail(event.target.value)} /></label>
        <label>Initial Muster Point (optional)<select value={pointId} disabled={facilities.length === 0} onChange={(event) => setPointId(event.target.value)}><option value="">{facilities.length === 0 ? "No Network Points available" : "No Point yet — map it later in Configuration"}</option>{orderedFacilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name} · {facility.kind} · {facility.organizationId ? `mapped to ${facility.organizationId}` : "unassigned"}</option>)}</select><small>Binds this Point to the Organization so its Muster operators select an authorized Point instead of typing a raw Point ID. The edge rejects a Point already mapped to another Organization.</small></label>
        <label className="checkbox-field"><input type="checkbox" checked={resend} onChange={(event) => setResend(event.target.checked)} /><span><strong>Resend invitation</strong><small>Off requests an initial invitation. On asks the edge to resend using the same Organization and owner details.</small></span></label>
        <button className="primary-button full-width" type="submit" disabled={busy}><Send size={15} />{busy ? "Requesting Muster invitation…" : resend ? "Resend Muster invitation" : "Request Muster invitation"}</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {result && <section className="detail-section" aria-live="polite"><ActionNotice message="The edge accepted the Muster invitation request. Use the returned invitation and delivery details to follow the owner onboarding flow." /><h3>Organization, invitation, and delivery response</h3><JsonBlock value={result} /></section>}
    </div>
  </section>;
}
