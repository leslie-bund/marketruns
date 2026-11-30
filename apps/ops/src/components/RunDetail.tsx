import { AlertTriangle, BatteryWarning, Camera, CheckCircle2, Clock3, MapPin, PackageCheck, RadioTower, Route } from "lucide-react";
import { dateTime, distance, duration, money, relativeTime, titleCase } from "../lib/format";
import MusterCustody from "./MusterCustody";
import RecipientSnapshot from "./RecipientSnapshot";
import TripAuctionPanel from "./TripAuctionPanel";
import type { OpsRunDetail } from "../lib/types";
import { CopyValue, DetailGrid, DetailRow, EmptyState, EvidenceList, StatusBadge } from "./ops";

export default function RunDetail({ detail, archivedMessage, canManage = false, isAdmin = false, onChanged = () => {} }: { detail: OpsRunDetail | null; archivedMessage?: string; canManage?: boolean; isAdmin?: boolean; onChanged?: () => void }) {
  if (!detail?.run) {
    return archivedMessage
      ? <div className="failure-box run-detail-warning" role="alert"><AlertTriangle size={18} /><div><strong>Live run detail unavailable</strong><p>{archivedMessage}</p></div></div>
      : <EmptyState title="Live run detail unavailable" icon={<Route size={24} />} />;
  }
  const { run, dispute } = detail;
  return (
    <div className="run-detail">
      <div className="detail-title-row"><div><span className="subtle-label">Run</span><CopyValue value={run.id} display={run.id} /></div><StatusBadge status={run.status} /></div>
      <DetailGrid>
        <DetailRow label="Market">{run.market}</DetailRow>
        <DetailRow label="Floor rate">{money(run.floorRateKobo)}</DetailRow>
        <DetailRow label="Buyer">{run.buyerId ? <CopyValue value={run.buyerId} /> : "—"}</DetailRow>
        <DetailRow label="Runner">{run.runnerId ? <CopyValue value={run.runnerId} /> : "Unassigned"}</DetailRow>
        <DetailRow label="Run kind">{titleCase(run.kind ?? "buyer-location")}</DetailRow>
        <DetailRow label="Runner kind">{titleCase(run.runnerKind)}</DetailRow>
        <DetailRow label="Runner pool">{run.runnerPoolId ? <CopyValue value={run.runnerPoolId} /> : "—"}</DetailRow>
        <DetailRow label="Delivery">{run.delivery.kind === "plus-code" ? run.delivery.plusCode : run.delivery.name}</DetailRow>
        <DetailRow label="Final delivery">{run.finalDeliveryAt ? <span title={dateTime(run.finalDeliveryAt)}>{relativeTime(run.finalDeliveryAt)}</span> : "—"}</DetailRow>
      </DetailGrid>

      {run.route && <div className="route-summary"><Route size={18} /><strong>{distance(run.route.distanceMeters)} · {duration(run.route.durationSeconds * 1000)}</strong></div>}

      {run.kind !== "muster-point" && <TripAuctionPanel run={run} />}

      {run.deliveryPricing && <section className="detail-section"><h3>Delivery pricing</h3><div className="money-breakdown"><div><span>Runner basis</span><strong>{money(run.deliveryPricing.runnerDeliveryBasisKobo)}</strong></div><div><span>Buyer delivery</span><strong>{money(run.deliveryPricing.buyerDeliveryChargeKobo)}</strong></div><div><span>Platform funding</span><strong>{money(run.deliveryPricing.platformDeliveryFundingKobo)}</strong></div><div><span>Delivery margin</span><strong>{money(run.deliveryPricing.deliveryMarginKobo)}</strong></div><div><span>Net Runner payable</span><strong>{money(run.deliveryPricing.netRunnerPayableKobo)}</strong></div></div></section>}

      {(detail.riskAlerts?.length ?? 0) > 0 && <section className="detail-section risk-alerts"><div className="detail-section-heading"><h3>Runner risk</h3><StatusBadge status="attention" label={`${detail.riskAlerts!.length} alerts`} /></div>{detail.riskAlerts!.map((alert) => <div className="failure-box" role="alert" key={alert.id}>{alert.kind === "battery-below-50" ? <BatteryWarning size={17} /> : <RadioTower size={17} />}<div><strong>{titleCase(alert.kind)}</strong><p>{alert.runnerId} · {dateTime(alert.observedAt)} · Run assignment unchanged.</p></div></div>)}</section>}

      {detail.recipient && <section className="detail-section"><h3>Settlement recipient</h3><RecipientSnapshot recipient={detail.recipient} /></section>}

      <section className="detail-section">
        <div className="detail-section-heading"><h3>Collection route</h3><span>{run.stops.filter((stop) => stop.status === "completed").length}/{run.stops.length} complete</span></div>
        <ol className="stop-timeline">{run.stops.map((stop, index) => <li key={`${stop.storeId ?? stop.sellerName}-${index}`} className={stop.status}>
          <div className="timeline-marker">{stop.status === "completed" ? <CheckCircle2 size={17} /> : <MapPin size={17} />}</div>
          <div><strong>{stop.sellerName}</strong><p>{stop.exchangePoint}</p><span>{stop.shopItems.join(" · ")}</span>{stop.legDistanceMeters !== undefined && <small>{distance(stop.legDistanceMeters)} · {duration((stop.legDurationSeconds ?? 0) * 1000)} from previous waypoint</small>}</div>
          <StatusBadge status={stop.status} />
        </li>)}</ol>
      </section>

      <section className="detail-section">
        <div className="detail-section-heading"><h3>Handoff evidence</h3><span>{run.handoffs.filter((handoff) => handoff.status === "confirmed").length}/{run.handoffs.length} confirmed</span></div>
        <div className="handoff-list">{run.handoffs.length === 0 ? <p className="muted-copy">No handoffs have been initiated.</p> : run.handoffs.map((handoff) => <article key={handoff.id} className="handoff-item">
          <div className="handoff-heading"><PackageCheck size={17} /><div><strong>{handoff.type === "pickup" ? "Seller pickup" : "Final delivery"}</strong><span>{handoff.exchangePoint} · {handoff.counterparty}</span></div><StatusBadge status={handoff.awaitingPhoto ? "awaiting" : handoff.status} label={handoff.awaitingPhoto ? "Awaiting photo" : undefined} /></div>
          <div className="handoff-facts"><span><Clock3 size={13} />Requested {relativeTime(handoff.requestedAt)}</span>{handoff.scannedAt && <span>Scanned {dateTime(handoff.scannedAt)}</span>}{handoff.confirmedAt && <span>Confirmed {dateTime(handoff.confirmedAt)}{handoff.autoConfirmed ? " automatically" : ""}</span>}</div>
          {handoff.photoCaptureRef ? <EvidenceList refs={[handoff.photoCaptureRef]} /> : <p className="evidence-warning"><Camera size={14} />No photo evidence attached. This handoff cannot auto-confirm.</p>}
        </article>)}</div>
      </section>

      {run.kind === "muster-point" && <MusterCustody detail={detail} canManage={canManage} isAdmin={isAdmin} onChanged={onChanged} />}

      {dispute && <section className="detail-section dispute-evidence"><div className="detail-section-heading"><h3>Live dispute</h3><StatusBadge status="disputed" /></div><p className="dispute-reason">{dispute.reason}</p><DetailGrid><DetailRow label="Raised by">{dispute.raisedByParticipantId ?? "Anonymous"}</DetailRow><DetailRow label="Evidence items">{dispute.evidenceRefs.length}</DetailRow></DetailGrid><EvidenceList refs={dispute.evidenceRefs} /></section>}
    </div>
  );
}
