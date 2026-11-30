import { useState } from "react";
import { Alert, Text } from "react-native";
import type { Run } from "@market-runs/proto";
import { acceptMusterRun, claimRun, getDeviceLocationFix, getTripAuction, offerTripAuction, usePoll } from "../../api";
import { Button, Card, Field, KeyValue, Label, Pill, Section, money, s } from "../../ui";
import type { PresenceController } from "./presence";

export function RunnerWorkCard({ run, hasActiveRun, presence, onChanged }: {
  run: Run;
  hasActiveRun: boolean;
  presence: PresenceController;
  onChanged: () => void;
}) {
  const [price, setPrice] = useState(String(Math.floor(run.floorRateKobo / 100)));
  const [busy, setBusy] = useState(false);
  const auction = usePoll(() => run.kind === "buyer-location" && run.status === "unassigned" ? getTripAuction(run.id) : Promise.resolve(null), 5000);
  const mine = auction.data?.offers[0] ?? null;
  const blocked = hasActiveRun || !presence.fresh;

  const guard = async (): Promise<boolean> => {
    if (hasActiveRun) {
      Alert.alert("One active Run", "Complete your active Run before offering or accepting new work.");
      return false;
    }
    if (!presence.fresh) {
      Alert.alert("Presence and battery required", "Enable fresh in-Market GPS and heartbeat evidence with battery at least 50% before new work.");
      return false;
    }
    return presence.refresh();
  };

  const offer = async (deliveryPriceKobo: number) => {
    if (!(await guard())) return;
    setBusy(true);
    try {
      await offerTripAuction(run.id, deliveryPriceKobo);
      auction.refresh();
      onChanged();
    } catch (error) {
      Alert.alert("Offer not recorded", error instanceof Error ? error.message : String(error));
      auction.refresh();
    } finally { setBusy(false); }
  };

  const acceptMuster = async () => {
    if (!(await guard())) return;
    setBusy(true);
    try {
      await acceptMusterRun(run.id);
      onChanged();
    } catch (error) { Alert.alert("Muster Run not accepted", error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };

  const legacyClaim = async () => {
    if (!(await guard())) return;
    setBusy(true);
    try {
      const location = await getDeviceLocationFix();
      await claimRun(run.id, location);
      onChanged();
    } catch (error) { Alert.alert("Could not claim Run", error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };

  return <Section title={run.kind === "muster-point" ? "Muster Point assignment" : "Delivery offer"}>
    <Card>
      <Pill active>{run.kind === "muster-point" ? "INTERNAL ASSIGNMENT" : "PRIVATE BINDING OFFER"}</Pill>
      <KeyValue label="Stops" value={String(run.stops.length)} />
      <KeyValue label="Floor Rate" value={money(run.floorRateKobo)} strong />
      {run.route ? <KeyValue label="Route" value={`${(run.route.distanceMeters / 1000).toFixed(1)} km · ${Math.ceil(run.route.durationSeconds / 60)} min`} /> : null}
      {hasActiveRun ? <Text style={s.body}>You already have an active Run.</Text> : null}
      {!presence.fresh ? <Text style={s.body}>Fresh Presence and at least 50% battery are required.</Text> : null}
    </Card>
    {run.kind === "buyer-location" ? <Card>
      <KeyValue label="Buyer proposed price" value={money(auction.data?.proposedPriceKobo ?? run.floorRateKobo)} />
      {mine ? <>
        <KeyValue label="Your offer" value={money(mine.deliveryPriceKobo)} strong />
        <KeyValue label="Binding until" value={new Date(mine.expiresAt).toLocaleTimeString()} />
        <Pill active={mine.status === "open"}>{mine.status.toUpperCase()}</Pill>
      </> : <>
        <Button title={busy ? "Sending…" : `Accept ${money(auction.data?.proposedPriceKobo ?? run.floorRateKobo)}`} disabled={busy || blocked || !auction.data} onPress={() => void offer(auction.data?.proposedPriceKobo ?? run.floorRateKobo)} />
        <Label>Counteroffer (₦)</Label>
        <Field value={price} onChangeText={setPrice} keyboardType="number-pad" />
        <Button title="Make binding counteroffer" secondary disabled={busy || blocked || !/^\d+$/.test(price) || Number(price) <= 0} onPress={() => void offer(Math.round(Number(price) * 100))} />
      </>}
      {auction.error ? <Text style={s.body}>{auction.error}</Text> : null}
    </Card> : null}
    {run.kind === "muster-point" ? <Button title={busy ? "Accepting…" : `Accept Muster Run at ${money(run.floorRateKobo)}`} disabled={busy || blocked} onPress={() => void acceptMuster()} /> : null}
    {run.kind === undefined ? <Button title={busy ? "Claiming…" : "Claim legacy Run"} disabled={busy || blocked} onPress={() => void legacyClaim()} /> : null}
  </Section>;
}
