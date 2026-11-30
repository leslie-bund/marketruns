import { useState } from "react";
import { Gavel } from "lucide-react";
import { CopyValue, DetailGrid, DetailRow, EmptyState, ErrorState, LoadingState, RefreshButton, StatusBadge } from "./ops";
import { bps, dateTime, money, titleCase } from "../lib/format";
import { useResource } from "../hooks/use-resource";
import type { OpsRun, OpsRunAuction, OpsRunOfferDetail, OpsRunnerOperationalStatus, RunnerOperationalStatus } from "../lib/types";

export default function TripAuctionPanel({ run }: { run: OpsRun }) {
  const auction = useResource<OpsRunAuction>(`/ops/api/runs/${encodeURIComponent(run.id)}/auction`);
  const [selectedState, setSelectedState] = useState("");
  const offers = auction.data?.offers ?? [];
  const selectedId = offers.some((offer) => offer.id === selectedState) ? selectedState : auction.data?.selection?.offerId ?? offers[0]?.id ?? "";
  const selected = offers.find((offer) => offer.id === selectedId) ?? null;
  const offer = useResource<OpsRunOfferDetail>(selected ? `/ops/api/runs/${encodeURIComponent(run.id)}/offers/${encodeURIComponent(selected.id)}` : null);
  const operational = useResource<OpsRunnerOperationalStatus>(selected ? `/ops/api/runs/${encodeURIComponent(run.id)}/runners/${encodeURIComponent(selected.runnerId)}/operational-status` : null);

  return <section className="detail-section auction-panel"><div className="detail-section-heading"><h3>Trip Auction</h3><RefreshButton loading={auction.loading} onClick={() => { auction.refresh(); offer.refresh(); operational.refresh(); }} /></div>
    {auction.loading && <LoadingState label="Loading Trip Auction oversight…" />}
    {auction.error && <ErrorState title="Trip Auction unavailable" error={auction.error} onRetry={auction.refresh} />}
    {auction.data && <div className="detail-stack auction-content"><DetailGrid><DetailRow label="Run status"><StatusBadge status={run.status} /></DetailRow><DetailRow label="Auction expiry">{dateTime(auction.data.auctionExpiresAt)}</DetailRow><DetailRow label="Offers">{auction.data.offers.length}</DetailRow><DetailRow label="Selection">{auction.data.selection ? "Buyer selected" : "No Runner selected"}</DetailRow>{auction.data.selection && <><DetailRow label="Selected Runner"><CopyValue value={auction.data.selection.runnerId} display={auction.data.selection.runnerId} /></DetailRow><DetailRow label="Selected price">{money(auction.data.selection.deliveryPriceKobo)}</DetailRow><DetailRow label="Selected">{dateTime(auction.data.selection.selectedAt)}</DetailRow><DetailRow label="Held delivery">{money(auction.data.selection.funding.heldDeliveryKobo)}</DetailRow><DetailRow label="Required top-up">{money(auction.data.selection.funding.requiredTopUpKobo)}</DetailRow><DetailRow label="Over-hold">{money(auction.data.selection.funding.overHoldKobo)}</DetailRow></>}</DetailGrid>
      {offers.length === 0 ? <EmptyState title="No Runner offers recorded" icon={<Gavel size={22} />} /> : <div className="offer-list">{offers.map((entry) => <button type="button" key={entry.id} className={selectedId === entry.id ? "selected" : ""} onClick={() => setSelectedState(entry.id)}><div><strong>{entry.runnerId}</strong><span>{titleCase(entry.runnerKind)} · {dateTime(entry.createdAt)}</span></div><strong>{money(entry.deliveryPriceKobo)}</strong><StatusBadge status={entry.status} /><span>Expires {dateTime(entry.expiresAt)}</span></button>)}</div>}
      {selected && <section className="detail-section offer-inspector"><div className="detail-section-heading"><h3>Offer inspection</h3><StatusBadge status={selected.status} /></div><CopyValue value={selected.id} display={selected.id} />
        {offer.loading && <LoadingState label="Loading offer-scoped oversight…" />}
        {offer.error && <ErrorState title="Offer detail unavailable" error={offer.error} onRetry={offer.refresh} />}
        {offer.data && <DetailGrid><DetailRow label="Runner"><CopyValue value={offer.data.offer.runnerId} display={offer.data.offer.runnerId} /></DetailRow><DetailRow label="Runner kind">{titleCase(offer.data.offer.runnerKind)}</DetailRow><DetailRow label="Delivery price">{money(offer.data.offer.deliveryPriceKobo)}</DetailRow><DetailRow label="Offer expiry">{dateTime(offer.data.offer.expiresAt)}</DetailRow></DetailGrid>}
        {operational.loading && <LoadingState label="Loading Runner Operational Status…" />}
        {operational.error && <ErrorState title="Runner Operational Status unavailable" error={operational.error} onRetry={operational.refresh} />}
        {(operational.data || offer.data) && <OperationalStatusDetail status={(operational.data ?? offer.data)!.operationalStatus} observedAt={operational.data?.observedAt ?? offer.data?.offer.createdAt ?? selected.createdAt} />}
      </section>}
    </div>}
  </section>;
}

function OperationalStatusDetail({ status, observedAt }: { status: RunnerOperationalStatus; observedAt: number }) {
  return <section className="detail-section"><div className="detail-section-heading"><h3>Runner Operational Status</h3><span>{dateTime(observedAt)}</span></div><DetailGrid><DetailRow label="Availability"><StatusBadge status={status.available} label={status.available ? "Available" : "Unavailable"} /></DetailRow><DetailRow label="Transport">{titleCase(status.transportMode)}</DetailRow><DetailRow label="Mobility Verification"><StatusBadge status={status.mobilityVerification} /></DetailRow><DetailRow label="Reputation">{bps(status.reputationBps)}</DetailRow><DetailRow label="Completed Runs">{status.completedRunCount}</DetailRow><DetailRow label="Current workload">{status.currentWorkload}</DetailRow></DetailGrid></section>;
}
