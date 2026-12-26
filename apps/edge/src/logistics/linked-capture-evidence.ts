import { sql } from "drizzle-orm";
import type { LogisticsDatabase } from "./db.js";

type Executor = Pick<LogisticsDatabase, "execute">;
type Row = Record<string, unknown>;

const textArray = (values: readonly string[]): string => `{${values.map((value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
const millis = (value: unknown): number => value instanceof Date ? value.getTime() : new Date(String(value)).getTime();

export async function linkedCaptureEvidenceMatches(
  executor: Executor,
  evidence: readonly { ref: string; capturedAt: number }[],
  expected: {
    subjectKind: "cart" | "load" | "custody-challenge";
    subjectId: string;
    pointId: string;
    participantId: string;
  },
): Promise<boolean> {
  if (evidence.length === 0) return false;
  const refs = [...new Set(evidence.map((item) => item.ref))];
  if (refs.length !== evidence.length) return false;
  const result = await executor.execute(sql`
    SELECT capture_ref, captured_at FROM linked_capture_sessions
    WHERE capture_ref = ANY(${textArray(refs)}::text[]) AND status = 'captured'
      AND subject_kind = ${expected.subjectKind} AND subject_id = ${expected.subjectId}
      AND point_id = ${expected.pointId} AND created_by_participant_id = ${expected.participantId}
      AND captured_by_participant_id = ${expected.participantId}
  `);
  const rows = Array.isArray(result) ? result as Row[] : Array.from(result as unknown as Iterable<Row>);
  return rows.length === refs.length && evidence.every((item) => {
    const row = rows.find((candidate) => candidate.capture_ref === item.ref);
    return row !== undefined && millis(row.captured_at) === item.capturedAt;
  });
}
