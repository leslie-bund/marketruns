import { useState } from "react";
import { Text, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import {
  issueSellerPickupChallenge,
  listSellerTrips,
  usePoll,
  type RunnerCustodyChallenge,
} from "../../src/api";
import { Button, Card, Page, Section, s } from "../../src/ui";

export default function SellerTrip() {
  const resource = usePoll(listSellerTrips, 15_000);
  const [selectedTripId, setSelectedTripId] = useState<string>();
  const [challenge, setChallenge] = useState<RunnerCustodyChallenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trips = resource.data ?? [];
  const selected = trips.find((trip) => trip.tripId === selectedTripId) ?? trips[0];

  const issue = async () => {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      setChallenge(await issueSellerPickupChallenge(selected));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return <Page title="First-Mile pickup">
    {resource.error ? <Card><Text style={s.body}>{resource.error}</Text><Button title="Retry" onPress={resource.refresh} /></Card> : null}
    {!resource.data && !resource.error ? <Card><Text style={s.muted}>Loading assigned pickups…</Text></Card> : null}
    {resource.data && trips.length === 0 ? <Card><Text style={s.muted}>No assigned First-Mile pickups.</Text></Card> : null}
    {trips.length > 1 ? <Section title="Assigned pickups">{trips.map((trip) => <Button
      key={trip.tripId}
      title={selected?.tripId === trip.tripId ? `Selected · ${trip.tripId}` : trip.tripId}
      secondary={selected?.tripId !== trip.tripId}
      onPress={() => { setSelectedTripId(trip.tripId); setChallenge(null); }}
    />)}</Section> : null}
    {selected ? <Section title="Pickup manifest">
      <Card>
        <Text style={s.body}>{selected.bagCount} {selected.bagCount === 1 ? "Bag" : "Bags"} · {selected.marketIds.join(", ")}</Text>
        <Text style={s.muted}>{selected.status === "assigned" ? "Runner assigned" : "Pickup in progress"}</Text>
        <Text style={s.muted}>{selected.productIds.length} accepted {selected.productIds.length === 1 ? "Product" : "Products"} from your Seller Listings</Text>
        {selected.status === "assigned" ? <Button title={busy ? "Issuing fresh QR…" : "Show pickup QR"} disabled={busy} onPress={() => void issue()} /> : null}
        {error ? <Text style={s.body}>{error}</Text> : null}
      </Card>
      {challenge?.tripId === selected.tripId ? <Card>
        <View style={{ alignItems: "center" }}><QRCode value={challenge.qrPayload} size={220} /></View>
        <Text style={s.muted}>Show this fresh QR to the assigned Runner. It expires at {new Date(challenge.expiresAt).toLocaleTimeString()}.</Text>
      </Card> : null}
    </Section> : null}
  </Page>;
}
