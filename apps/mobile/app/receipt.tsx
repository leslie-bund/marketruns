import { useLocalSearchParams } from "expo-router";
import { Card, KeyValue, Page, Pill } from "../src/ui";

/** Retired-run notifications land here instead of a live-only run lookup. */
export default function RunReceipt() {
  const { runId, status } = useLocalSearchParams<{ runId?: string; status?: string }>();
  return (
    <Page title="Run receipt">
      <Card>
        <Pill active>{(status ?? "closed").toUpperCase()}</Pill>
        <KeyValue label="Run" value={runId ?? "Unknown"} />
        <KeyValue label="Receipt and Handoff evidence" value="Archived" />
      </Card>
    </Page>
  );
}
