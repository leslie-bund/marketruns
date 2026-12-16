import { useState } from "react";
import { Link, router, useLocalSearchParams } from "expo-router";
import { Alert, Text } from "react-native";
import { buyerIdForRun, finalDelivery, initiateHandoff, newId } from "../../src/api";
import { canRunnerMutate, HandoffList, MusterRunStatus, RunMap, StopList, TripSummaryCard, useRunnerLocationStream, useRunnerPool } from "../../src/features/run";
import { PayoutAccountCard } from "../../src/features/seller";
import { useActiveParticipant } from "../../src/api";
import { RunnerPresenceCard, useRunnerPresence } from "../../src/features/runner/presence";
import { RunnerWorkCard } from "../../src/features/runner/RunnerWorkCard";
import { Button, Card, KeyValue, Page, Pill, Section, s } from "../../src/ui";

const ACTIVE_STATUSES = new Set(["assigned", "collecting", "delivering"]);

export default function RunnerHome() {
  const { runId } = useLocalSearchParams<{ runId?: string }>();
  const run = useRunnerPool(8000, runId);
  const [busy, setBusy] = useState(false);
  const [gpsWanted, setGpsWanted] = useState(false);
  const { participant } = useActiveParticipant();
  const runnerId = participant?.id ?? "";
  const current = run.run;
  const claimed = current ? canRunnerMutate(current, runnerId) : false;
  const activeAssignment = run.claimed.find((entry) => ACTIVE_STATUSES.has(entry.status)) ?? null;
  const activeRunId = current && claimed && ACTIVE_STATUSES.has(current.status) ? current.id : activeAssignment?.runId ?? null;
  const presence = useRunnerPresence(activeRunId);
  const gps = useRunnerLocationStream(gpsWanted && claimed && current ? current.id : null);
  const runnerKind = participant?.capabilities?.find((capability) => capability.capability === "runner")?.runnerKind;
  const payoutAccount = participant && runnerKind !== "internal" ? (
    <Section title="Payouts"><PayoutAccountCard participantId={participant.id} recipientRole="runner" /></Section>
  ) : null;

  const act = (work: () => Promise<unknown>, label: string) => async () => {
    setBusy(true);
    try {
      await work();
      run.refresh();
      run.refreshDiscovery();
    } catch (error) {
      Alert.alert(label, error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  };

  const changed = () => {
    run.refresh();
    run.refreshDiscovery();
  };

  const proposedTrips = <Link href={"/runner/trips" as never} asChild><Button title="Review proposed Trips" /></Link>;
  const queue = <>
    <Section title="Available Runs">
      {run.available.map((entry) => <Card key={entry.runId}>
        <Pill active>UNASSIGNED</Pill>
        <KeyValue label="Stops" value={String(entry.stopCount)} />
        <KeyValue label="Started" value={new Date(entry.startedAt).toLocaleTimeString()} />
        <Button title="Review delivery" secondary disabled={Boolean(activeAssignment)} onPress={() => run.selectRun(entry.runId)} />
      </Card>)}
      {run.available.length === 0 ? <Card><Text style={s.muted}>No unassigned Runs.</Text></Card> : null}
    </Section>
    <Section title="My Runs">
      {run.claimed.map((entry) => <Card key={entry.runId}>
        <Pill active>{entry.status.toUpperCase()}</Pill>
        <KeyValue label="Stops" value={String(entry.stopCount)} />
        <Text style={s.muted}>{entry.runId}</Text>
        {current?.id !== entry.runId ? <Button title="Open assigned Run" secondary onPress={() => run.selectRun(entry.runId)} /> : null}
      </Card>)}
      {run.claimed.length === 0 ? <Card><Text style={s.muted}>No assigned Runs.</Text></Card> : null}
    </Section>
  </>;

  if (current === null) {
    return <Page title="Runner">
      {run.error ? <Card><Text style={s.body}>Could not load the selected Run: {run.error}</Text><Button title="Retry" onPress={run.refresh} /></Card> : null}
      {run.discoveryError || run.warning ? <Card><Text style={s.body}>{run.discoveryError ?? run.warning}</Text><Button title="Retry" onPress={run.refreshDiscovery} /></Card> : null}
      {proposedTrips}
    <RunnerPresenceCard activeRunId={activeRunId} controller={presence} />
      {payoutAccount}
      {queue}
    </Page>;
  }

  if (!claimed) {
    return <Page title="Review delivery">
      {proposedTrips}
    <RunnerPresenceCard activeRunId={activeRunId} controller={presence} />
      <RunnerWorkCard run={current} hasActiveRun={Boolean(activeAssignment)} presence={presence} onChanged={changed} />
      {payoutAccount}
      {queue}
    </Page>;
  }

  const nextStop = current.stops.find((stop) => stop.status !== "completed");
  const allCollected = current.stops.every((stop) => stop.status === "completed");
  const deliveryLabel = current.delivery.kind === "plus-code" ? current.delivery.plusCode : current.delivery.name;
  const buyer = buyerIdForRun(current);
  const receiverName = current.receiver?.kind === "designated" ? current.receiver.name : buyer;
  const deliveryHandoff = current.handoffs.find((handoff) => handoff.type === "delivery");
  const anyPending = current.handoffs.some((handoff) => handoff.status === "pending");
  const muster = current.kind === "muster-point";

  return <Page title="Run">
    {run.discoveryError || run.warning ? <Card><Text style={s.muted}>{run.discoveryError ?? run.warning}</Text></Card> : null}
    {proposedTrips}
    <RunnerPresenceCard activeRunId={activeRunId} controller={presence} />
    <RunMap run={current} />
    <TripSummaryCard run={current} />
    <Section title="Stops"><StopList stops={current.stops} /></Section>
    <Section title="Handoffs"><HandoffList handoffs={current.handoffs} onOpen={(handoffId) => router.push({ pathname: "/runner/handoff", params: { handoffId, runId: current.id } })} /></Section>
    {muster && current.musterPoint ? <MusterRunStatus runId={current.id} pointName={current.musterPoint.name} /> : <Section title="Destination"><Card><KeyValue label="Buyer location" value={deliveryLabel} /></Card></Section>}
    {nextStop && !anyPending ? <Button title={busy ? "Working…" : `Open Handoff at ${nextStop.sellerName}`} onPress={act(() => initiateHandoff(current.id, {
      handoffId: newId("handoff"), handoffType: "pickup", exchangePointId: nextStop.exchangePoint, storeId: nextStop.storeId, counterparty: nextStop.sellerName,
    }), "Could not initiate handoff")} /> : null}
    {!muster && allCollected && receiverName && !deliveryHandoff && current.status !== "delivered" ? <Button title={busy ? "Working…" : `Open delivery handoff with ${receiverName}`} onPress={act(() => initiateHandoff(current.id, {
      handoffId: newId("handoff"), handoffType: "delivery", exchangePointId: deliveryLabel, counterparty: receiverName,
    }), "Could not initiate delivery handoff")} /> : null}
    {!muster && deliveryHandoff?.status === "pending" ? <Card><Text style={s.body}>{deliveryHandoff.awaitingPhoto ? "Photo evidence required to confirm delivery." : `Get the receiver’s 6-digit code at ${deliveryLabel}, then photograph the exchange.`}</Text></Card> : null}
    <Button title={gps.sharing ? "Stop Run map sharing" : "Share Run map location"} secondary={gps.sharing} onPress={() => setGpsWanted((wanted) => !wanted)} />
    {gps.error ? <Text style={s.muted}>{gps.error}</Text> : null}
    {!muster && allCollected && deliveryHandoff?.status === "confirmed" && current.status !== "delivered" ? <Button title="Final delivery" onPress={act(() => finalDelivery(current.id), "Final delivery refused")} /> : null}
    {muster ? <Card><Text style={s.muted}>Only authorized point staff can confirm Muster Point Receipt with a fresh challenge and photo. It never auto-confirms.</Text></Card> : null}
    {payoutAccount}
    {queue}
  </Page>;
}
