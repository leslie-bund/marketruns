import { Text } from "react-native";
import type { Run } from "@market-runs/proto";
import { Card, KeyValue, Pill, colors, money } from "../../ui";
import { formatDistance, formatDuration } from "./format";

/** Run progress, routed totals, and Floor Rate. */
export function TripSummaryCard({ run }: { run: Run }) {
  const collected = run.stops.filter((stop) => stop.status === "completed").length;
  const remainingSeconds = run.stops
    .filter((stop) => stop.status !== "completed")
    .reduce((total, stop) => total + (stop.legDurationSeconds ?? 0), 0);

  return (
    <Card>
      <Pill active>{run.status.toUpperCase()}</Pill>
      <Text style={{ color: colors.ink, fontSize: 20, fontWeight: "900" }}>{collected}/{run.stops.length} stops collected</Text>
      <KeyValue
        label="Run route"
        value={run.route ? `${formatDistance(run.route.distanceMeters)} · ${formatDuration(run.route.durationSeconds)}` : "Pending"}
      />
      {remainingSeconds > 0 ? <KeyValue label="Driving left" value={`~${formatDuration(remainingSeconds)}`} /> : null}
      <KeyValue label="Floor Rate" value={money(run.floorRateKobo)} strong />
      {run.deliveryPricing ? <>
        <KeyValue label="Buyer delivery charge" value={money(run.deliveryPricing.buyerDeliveryChargeKobo)} />
        {run.deliveryPricing.platformDeliveryFundingKobo > 0 ? <KeyValue label="Platform-funded delivery" value={money(run.deliveryPricing.platformDeliveryFundingKobo)} /> : null}
      </> : null}
    </Card>
  );
}
