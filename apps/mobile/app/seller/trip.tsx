import { useEffect, useState } from "react";
import { useLocalSearchParams } from "expo-router";
import { Text } from "react-native";
import { getHandoffChallenge, useActiveStore } from "../../src/api";
import type { RunHandoff } from "@market-runs/proto";
import { HandoffQrCard, RunMap, StopList, TripSummaryCard, useSellerRun } from "../../src/features/run";
import { Button, Card, Page, Section, s } from "../../src/ui";

function SellerPickupQr({ runId, handoff, now }: { runId: string; handoff: RunHandoff; now: number }) {
  const [challenge, setChallenge] = useState<string>();
  useEffect(() => {
    setChallenge(undefined);
    void getHandoffChallenge(runId, handoff.id).then(setChallenge).catch(() => setChallenge(undefined));
  }, [runId, handoff.id]);
  return <HandoffQrCard handoff={handoff} runId={runId} challenge={challenge} now={now} prompt="Show QR to the runner" />;
}

function inStoreScope(subject: { storeId?: string | undefined; exchangePoint: string }, storeId: string | undefined, exchangePoint: string): boolean {
  return subject.storeId !== undefined ? subject.storeId === storeId : subject.exchangePoint === exchangePoint;
}

/**
 * The seller's Run view through this store's lens. Canonical Store ids scope
 * current stops and handoffs; exchangePoint remains the legacy record fallback.
 * The pending handoff shows the one-time QR the runner scans.
 */
export default function SellerTrip() {
  const { exchangePoint, runId, storeId } = useLocalSearchParams<{ exchangePoint?: string; runId?: string; storeId?: string }>();
  const { store } = useActiveStore();
  const run = useSellerRun(store, 15000, runId);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const current = run.run;
  const scope = exchangePoint ?? store?.exchangePoint ?? "";
  const canonicalStoreId = storeId ?? store?.id;

  if (current === null) {
    return (
      <Page title="Run">
        <Card>
          <Text style={s.body}>{run.error ? `Could not load Run: ${run.error}` : "No active Run"}</Text>
          {run.error ? <Button title="Retry" onPress={run.refresh} /> : null}
        </Card>
      </Page>
    );
  }

  const stops = current.stops.filter((stop) => inStoreScope(stop, canonicalStoreId, scope));
  const handoffs = current.handoffs.filter((handoff) => handoff.type === "pickup" && inStoreScope(handoff, canonicalStoreId, scope));

  return (
    <Page title="Run">
      {run.runs.length > 1 ? <Section title="Active Runs">{run.runs.map((entry) => <Button key={entry.runId} title={current.id === entry.runId ? `Selected · ${entry.runId}` : entry.runId} secondary={current.id !== entry.runId} onPress={() => run.selectRun(entry.runId)} />)}</Section> : null}
      <RunMap run={current} onlyExchangePoint={scope} />
      <TripSummaryCard run={current} />

      <Section title="Store stop">
        {stops.length === 0 ? <Card><Text style={s.muted}>No stop at {scope}.</Text></Card> : null}
        <StopList stops={stops} />
      </Section>

      <Section title="Pickup handoff">
        {handoffs.length === 0 ? <Card><Text style={s.muted}>No pickup Handoff.</Text></Card> : null}
        {handoffs.map((handoff) => <SellerPickupQr key={handoff.id} runId={current.id} handoff={handoff} now={now} />)}
      </Section>
    </Page>
  );
}
