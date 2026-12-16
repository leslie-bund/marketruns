import { DetailGrid, DetailRow, EmptyState, StatusBadge } from "../ops";
import { money, number, titleCase } from "../../lib/format";
import { capacityUtilization } from "./performance-utils";
import type {
  MusterPerformancePoint,
  MusterPointMetrics,
  MusterSampledMetric,
} from "./performance-types";

const NO_DATA = "No data";
const NOT_ENOUGH_SAMPLES = "Not enough samples";
const decimal = new Intl.NumberFormat("en-NG", { maximumFractionDigits: 1 });

function sampled(metric: MusterSampledMetric | null, unit = ""): string {
  if (!metric) return NO_DATA;
  if (metric.sampleCount === 0) return NOT_ENOUGH_SAMPLES;
  if (metric.value === null) return NO_DATA;
  return `${decimal.format(metric.value)}${unit}`;
}

function nullableNumber(value: number | null, unit = ""): string {
  return value === null ? NO_DATA : `${number(value)}${unit}`;
}

function nullableMoney(value: number | null): string {
  return value === null ? NO_DATA : money(value);
}

function signedMoney(value: number | null): string {
  if (value === null) return NO_DATA;
  if (value === 0) return money(0);
  return `${value > 0 ? "+" : "−"}${money(Math.abs(value))}`;
}

function capacityText(point: MusterPerformancePoint): string {
  if (!point.capacity) return NO_DATA;
  return `${number(point.capacity.used)} / ${number(point.capacity.limit)} ${point.capacity.unit}`;
}

function utilizationText(point: MusterPerformancePoint): string {
  const utilization = capacityUtilization(point);
  return utilization === null ? NO_DATA : `${decimal.format(utilization)}% utilized`;
}

export interface PointPerformancePanelProps {
  points: readonly MusterPerformancePoint[];
  metrics: readonly MusterPointMetrics[];
  selectedPointId?: string | null;
  onPointSelect?: (pointId: string) => void;
}

export default function PointPerformancePanel({ points, metrics, selectedPointId = null, onPointSelect }: PointPerformancePanelProps) {
  const metricByPoint = new Map(metrics.map((metric) => [metric.pointId, metric]));
  const selectedPoint = points.find((point) => point.id === selectedPointId) ?? null;

  if (points.length === 0) return <section className="record-panel performance-points-panel"><EmptyState title="No point performance records for this filter" /></section>;

  return <section className="record-panel performance-points-panel">
    <div className="panel-heading"><div><h2>Point performance</h2><span>{points.length} point{points.length === 1 ? "" : "s"} · Missing measurements are never treated as zero</span></div></div>
    {selectedPoint && <div className="performance-point-detail">
      <div className="performance-detail-heading"><div><h3>{selectedPoint.name}</h3><p>{titleCase(selectedPoint.kind)} · {selectedPoint.marketIds.length > 0 ? selectedPoint.marketIds.join(", ") : "No Market mappings"}</p></div><div className="performance-statuses"><StatusBadge status={selectedPoint.operationalState} />{selectedPoint.overdue && <StatusBadge status="overdue" />}</div></div>
      <DetailGrid>
        <DetailRow label="Capacity">{capacityText(selectedPoint)}</DetailRow>
        <DetailRow label="Capacity utilization">{utilizationText(selectedPoint)}</DetailRow>
        <DetailRow label="Verification status">{selectedPoint.verificationStatus ? titleCase(selectedPoint.verificationStatus) : NO_DATA}</DetailRow>
        <DetailRow label="Point ID"><code>{selectedPoint.id}</code></DetailRow>
      </DetailGrid>
    </div>}
    <div className="performance-table-wrap">
      <table className="performance-table">
        <caption className="sr-only">Inbound, outbound, dwell, dispatch, quality, evidence, storage, cost, variance, and verification by point</caption>
        <thead><tr>
          <th scope="col">Point</th><th scope="col">State</th>
          <th scope="col">Inbound carts</th><th scope="col">Outbound carts</th>
          <th scope="col">Inbound bags</th><th scope="col">Outbound bags</th>
          <th scope="col">Capacity utilization</th><th scope="col">Average dwell</th><th scope="col">p95 dwell</th>
          <th scope="col">On-time dispatch</th><th scope="col">Discrepancy</th><th scope="col">Damage</th><th scope="col">Evidence compliance</th>
          <th scope="col">Volume-days</th><th scope="col">Demurrage</th><th scope="col">Cost / cart</th><th scope="col">Cost / bag</th>
          <th scope="col">Platform variance</th><th scope="col">Verification</th>
        </tr></thead>
        <tbody>{points.map((point) => {
          const metric = metricByPoint.get(point.id) ?? null;
          return <tr key={point.id} className={selectedPointId === point.id ? "selected" : ""}>
            <th scope="row">{onPointSelect ? <button type="button" className="performance-point-link" onClick={() => onPointSelect(point.id)}>{point.name}<span>{point.id}</span></button> : <>{point.name}<span>{point.id}</span></>}</th>
            <td><div className="performance-statuses"><StatusBadge status={point.operationalState} />{point.overdue && <StatusBadge status="overdue" />}</div></td>
            <td>{nullableNumber(metric?.inboundCarts ?? null)}</td>
            <td>{nullableNumber(metric?.outboundCarts ?? null)}</td>
            <td>{nullableNumber(metric?.inboundBags ?? null)}</td>
            <td>{nullableNumber(metric?.outboundBags ?? null)}</td>
            <td><strong>{utilizationText(point)}</strong><span className="performance-cell-note">{capacityText(point)}</span></td>
            <td>{sampled(metric?.averageDwellMinutes ?? null, " min")}</td>
            <td>{sampled(metric?.p95DwellMinutes ?? null, " min")}</td>
            <td>{sampled(metric?.onTimeDispatchPct ?? null, "%")}</td>
            <td>{sampled(metric?.discrepancyRatePct ?? null, "%")}</td>
            <td>{sampled(metric?.damageRatePct ?? null, "%")}</td>
            <td>{sampled(metric?.evidenceCompliancePct ?? null, "%")}</td>
            <td>{nullableNumber(metric?.volumeDays ?? null)}</td>
            <td>{nullableMoney(metric?.demurrageKobo ?? null)}</td>
            <td>{nullableMoney(metric?.costPerCartKobo ?? null)}</td>
            <td>{nullableMoney(metric?.costPerBagKobo ?? null)}</td>
            <td className={metric?.platformVarianceKobo ? metric.platformVarianceKobo > 0 ? "performance-positive" : "performance-negative" : ""}>{signedMoney(metric?.platformVarianceKobo ?? null)}</td>
            <td>{point.verificationStatus ? <StatusBadge status={point.verificationStatus} /> : NO_DATA}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}
