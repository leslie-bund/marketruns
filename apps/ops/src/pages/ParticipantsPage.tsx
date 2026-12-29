import { useState, type FormEvent } from "react";
import { ArrowUpRight, Search, Store, UserRound, UsersRound } from "lucide-react";
import { Link } from "react-router";
import { CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, PageHeader, StatusBadge } from "../components/ops";
import { titleCase } from "../lib/format";
import { useResource } from "../hooks/use-resource";
import ParticipantGovernancePanel from "../components/ParticipantGovernancePanel";
import { useOpsUser } from "../lib/ops-context";
import type { ParticipantInvolvement, ParticipantProfile } from "../lib/types";

export default function ParticipantsPage() {
  const user = useOpsUser();
  const [input, setInput] = useState("");
  const [participant, setParticipant] = useState("");
  const [submittedRole] = useState("buyer");
  const resource = useResource<ParticipantInvolvement>(participant ? `/ops/api/participants/${encodeURIComponent(participant)}` : null);
  const profile = participantProfile(resource.data);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!input.trim()) return;
    setParticipant(input.trim());
  };

  return <div className="page-stack">
    <PageHeader title="Participants" />
    <form className="participant-search" onSubmit={submit}><label><span>Participant ID</span><div><UserRound size={18} /><input value={input} onChange={(event) => setInput(event.target.value)} placeholder="Enter participant ID" required /></div></label><button className="primary-button" type="submit" disabled={!input.trim()}><Search size={16} />Inspect participant</button></form>
    {!participant && <section className="record-panel"><EmptyState title="Look up a participant" icon={<UserRound size={24} />} /></section>}
    {participant && resource.loading && <LoadingState label="Reading participant state and involvements…" />}
    {participant && resource.error && <ErrorState title="Participant lookup failed" error={resource.error} onRetry={resource.refresh} />}
    {participant && resource.data && <div className="participant-layout">
      <div className="page-stack">
        <section className="record-panel participant-profile"><div className="panel-heading"><div><h2>{profile?.displayName ?? participant}</h2></div>{profile?.kycStatus && <StatusBadge status={profile.kycStatus} />}</div><DetailGrid><DetailRow label="Participant"><CopyValue value={participant} display={participant} /></DetailRow><DetailRow label="Role">{titleCase(profile?.role ?? submittedRole)}</DetailRow><DetailRow label="Verification">{profile?.kycStatus ? <StatusBadge status={profile.kycStatus} /> : "—"}</DetailRow><DetailRow label="Markets">{resource.data.involvements?.markets.length ? resource.data.involvements.markets.join(" · ") : "No market memberships"}</DetailRow></DetailGrid>{!profile && <div className="safeguard-note"><UserRound size={17} /><p>No live profile was found. Involvements may still exist for this identifier.</p></div>}</section>
        <section className="record-panel"><div className="panel-heading"><div><h2>Network relationships</h2></div></div><div className="involvement-grid"><div><Store size={18} /><strong>{resource.data.involvements?.stores.length ?? 0}</strong><span>Owned stores</span></div><div><UsersRound size={18} /><strong>{resource.data.involvements?.pools.length ?? 0}</strong><span>Runner pools</span></div></div>
          {(resource.data.involvements?.stores.length ?? 0) > 0 && <section className="detail-section"><h3>Owned stores</h3><div className="compact-record-list">{resource.data.involvements?.stores.map((store) => <Link className="compact-record" to="/stores" key={store.id}><div><strong>{store.name}</strong><span>{store.marketId}</span><ArrowUpRight size={14} /></div><p>{store.exchangePoint}</p></Link>)}</div></section>}
          {(resource.data.involvements?.pools.length ?? 0) > 0 && <section className="detail-section"><h3>Runner pool memberships</h3><div className="compact-record-list">{resource.data.involvements?.pools.map(({ pool, membership }) => <Link className="compact-record" to="/runner-pools" key={`${pool.id}-${membership.runnerId}`}><div><strong>{pool.name}</strong><StatusBadge status={membership.active} /></div><p>{pool.marketId}</p></Link>)}</div></section>}
        </section>
        <ParticipantGovernancePanel participantId={participant} markets={resource.data.involvements?.markets ?? []} canManage={user.role !== "viewer"} isAdmin={user.role === "admin"} />
      </div>

    </div>}
  </div>;
}

function participantProfile(data: ParticipantInvolvement | null): ParticipantProfile | null {
  const value = data?.participant;
  if (!value) return null;
  if ("participant" in value && value.participant && typeof value.participant === "object") return value.participant as ParticipantProfile;
  return value as ParticipantProfile;
}
