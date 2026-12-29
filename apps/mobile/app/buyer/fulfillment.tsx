import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { Text } from "react-native";
import { getActiveParticipant, getBuyerFulfillmentStatus, usePoll } from "../../src/api";
import { readDeliveryGroupContinuation } from "../../src/api/delivery-group-state";
import { BuyerFulfillmentStatusTimeline, buyerStatusToTimelineEvents } from "../../src/features/logistics";
import { Button, Card, KeyValue, Page, Section, money, s } from "../../src/ui";

function buyerActionCopy(status: string, mode: "collection" | "home"): string {
  if (status === "ready-for-collection") return "Your Delivery Group is ready. Follow the collection instructions shown above.";
  if (status === "out-for-delivery") return "Your Delivery Group is out for delivery. No action is needed right now.";
  if (status === "delayed") return "There is a delay. No action is needed right now; refresh for the latest buyer status.";
  if (status === "completed") return "This Delivery Group is complete.";
  return mode === "collection"
    ? "We’ll update this page when your Delivery Group is ready for collection."
    : "We’ll update this page when your Delivery Group is out for delivery.";
}

export default function BuyerFulfillment() {
  const params = useLocalSearchParams<{ groupId?: string }>();
  const [latestGroupId, setLatestGroupId] = useState("");
  const buyerId = getActiveParticipant()?.id ?? "";
  useEffect(() => {
    let active = true;
    if (buyerId) void readDeliveryGroupContinuation(buyerId).then((continuation) => {
      if (active) setLatestGroupId(continuation?.deliveryGroupId ?? "");
    });
    return () => { active = false; };
  }, [buyerId]);
  const groupId = typeof params.groupId === "string" && params.groupId.trim() ? params.groupId.trim() : latestGroupId;
  const status = usePoll(() => groupId ? getBuyerFulfillmentStatus(groupId) : Promise.resolve(null), 10000);
  const current = status.data;

  return (
    <Page title="Delivery status">
      {!groupId ? (
        <Card>
          <Text style={s.body}>No Delivery Group selected.</Text>
          <Text style={s.muted}>Complete checkout to view its buyer-safe status.</Text>
        </Card>
      ) : null}
      {groupId && status.error ? (
        <Card>
          <Text style={s.body}>Could not load fulfillment status: {status.error}</Text>
          <Button title="Retry" secondary onPress={status.refresh} />
        </Card>
      ) : null}
      {groupId && !status.error && current === null ? <Card><Text style={s.body}>Loading fulfillment status…</Text></Card> : null}
      {current ? (
        <>
          <BuyerFulfillmentStatusTimeline
            events={buyerStatusToTimelineEvents(current)}
            mode={current.destination.mode === "collection" ? "collection" : "delivery"}
          />
          <Section title="Destination">
            <Card>
              <KeyValue label={current.destination.mode === "collection" ? "Collection point" : "Delivery destination"} value={current.destination.label} />
              <Text style={s.body}>{current.destination.address}</Text>
              {current.destination.plusCode ? <KeyValue label="Plus Code" value={current.destination.plusCode} /> : null}
              {current.instructions ? <Text style={s.body}>{current.instructions}</Text> : null}
              {current.etaRange ? <KeyValue label="Estimated arrival" value={`${new Date(current.etaRange.earliestAt).toLocaleString()} – ${new Date(current.etaRange.latestAt).toLocaleString()}`} /> : null}
              <Text style={s.muted}>Updated {new Date(current.updatedAt).toLocaleString()}</Text>
            </Card>
          </Section>
          <Section title="Charges">
            <Card>
              <KeyValue label="Goods" value={money(current.charges.goodsKobo)} />
              <KeyValue label="Delivery" value={money(current.charges.deliveryKobo)} />
              {current.charges.outstandingDemurrageKobo > 0 ? <KeyValue label="Outstanding storage" value={money(current.charges.outstandingDemurrageKobo)} /> : null}
              <KeyValue label="Total" value={money(current.charges.totalKobo)} strong />
            </Card>
          </Section>
          <Section title="What you need to do">
            <Card>
              <Text style={s.body}>{buyerActionCopy(current.status, current.destination.mode)}</Text>
              <Button title="Refresh buyer status" secondary onPress={status.refresh} />
            </Card>
          </Section>
        </>
      ) : null}
    </Page>
  );
}
