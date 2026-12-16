import { PackageSearch } from "lucide-react";
import { CopyValue, EmptyState, EvidenceList, LoadingState, StatusBadge } from "../ops";
import { money, number, titleCase } from "../../lib/format";
import { comparePackagingMeasurements } from "./utils";
import type { PackagingDiscrepancy } from "./types";
import "./logistics.css";

function measurement(value: number | null, unit: string): string {
  return value === null ? "—" : `${number(value)} ${unit}`;
}

function delta(value: number | null, unit: string): string {
  if (value === null) return "—";
  return `${value > 0 ? "+" : ""}${number(value)} ${unit}`;
}

export interface PackagingDiscrepancyPanelProps {
  discrepancies: readonly PackagingDiscrepancy[];
  loading?: boolean;
}

export default function PackagingDiscrepancyPanel({ discrepancies, loading = false }: PackagingDiscrepancyPanelProps) {
  return <section className="record-panel logistics-panel logistics-discrepancies">
    <div className="panel-heading"><div><h2>Packaging discrepancies</h2><span>Declared values compared with sortation actuals</span></div><StatusBadge status="read-only" label="No repricing" /></div>
    <div className="logistics-panel-note"><PackageSearch size={17} /><p>Financial exposure is an operational observation only. Reviewing these records does not change the Cart quote, charges, Settlement, Refund, or Dispatch.</p></div>
    {loading && <LoadingState label="Loading packaging discrepancies…" />}
    {!loading && discrepancies.length === 0 && <EmptyState title="No packaging discrepancies" icon={<PackageSearch size={24} />} />}
    {!loading && discrepancies.length > 0 && <div className="logistics-discrepancy-list">{discrepancies.map((discrepancy) => {
      const measurements = comparePackagingMeasurements(discrepancy.declared, discrepancy.sortationActual);
      return <article key={discrepancy.id}>
        <header><div><span className="subtle-label">{titleCase(discrepancy.subjectKind)}</span><h3>{discrepancy.label ?? discrepancy.subjectId}</h3><CopyValue value={discrepancy.subjectId} display={discrepancy.subjectId} /></div><CopyValue value={discrepancy.id} /></header>
        <div className="table-scroll"><table className="data-table logistics-measurement-table"><thead><tr><th>Measurement</th><th>Declared</th><th>Sortation actual</th><th>Difference</th></tr></thead><tbody>{measurements.map((row) => <tr key={row.key}><th scope="row">{row.label}</th><td>{measurement(row.declared, row.unit)}</td><td>{measurement(row.actual, row.unit)}</td><td className={row.delta === 0 || row.delta === null ? "" : "logistics-measurement-delta"}>{delta(row.delta, row.unit)}</td></tr>)}</tbody></table></div>
        <div className="logistics-exposure"><div><span>Financial exposure</span><strong>{money(discrepancy.financialExposureKobo)}</strong></div><p>{discrepancy.exposureBasis ?? "Exposure basis was not supplied; no financial adjustment is inferred."}</p></div>
        <section className="detail-section"><h3>Sortation evidence</h3><EvidenceList refs={[...discrepancy.evidenceRefs]} /></section>
      </article>;
    })}</div>}
  </section>;
}
