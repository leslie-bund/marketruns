import { StyleSheet, Text, View } from "react-native";
import { Button, Card, KeyValue, Pill, money, s } from "../../ui";
import { LogisticsRouteMap } from "./LogisticsRouteMap";
import { formatProposedTripStops, formatRouteDistance, formatRouteDuration, formatRunnerTripLoad } from "./logistics";
import type { ProposedRunnerTrip } from "./types";

export type ProposedRunnerTripCardProps = {
  trip: ProposedRunnerTrip;
  onAccept: (tripId: string) => void;
  onDecline: (tripId: string) => void;
  pendingAction?: "accept" | "decline" | null;
  assignmentStatus?: "assigned";
  onShowSellerContacts?: (tripId: string) => void;
  sellerContactsPending?: boolean;
  disabled?: boolean;
  disabledReason?: string;
};

export function ProposedRunnerTripCard({
  trip,
  onAccept,
  onDecline,
  pendingAction = null,
  assignmentStatus,
  onShowSellerContacts,
  sellerContactsPending = false,
  disabled = false,
  disabledReason,
}: ProposedRunnerTripCardProps) {
  const actionsDisabled = disabled || pendingAction !== null;
  const assigned = assignmentStatus === "assigned";
  const proposalLabel = trip.kind === "first-mile" ? "FIRST-MILE" : trip.kind === "second-mile" ? "SECOND-MILE" : "LAST-MILE";

  return (
    <Card>
      <Pill active>{proposalLabel} {assigned ? "ASSIGNED" : "PROPOSAL"}</Pill>
      <Text style={s.sectionTitle}>{trip.route.origin.label} → {trip.route.destination.label}</Text>
      <LogisticsRouteMap route={trip.route} height={180} />
      <KeyValue
        label="Route"
        value={`${formatRouteDistance(trip.route.distanceMeters)} · ${formatRouteDuration(trip.route.durationSeconds)}`}
      />
      <KeyValue label="Stops" value={formatProposedTripStops(trip)} />
      {trip.route.stops.filter((stop) => stop.detail).map((stop) => <Text key={stop.id} style={s.body}>{stop.label}: {stop.detail}</Text>)}
      <KeyValue label="Load / capacity" value={formatRunnerTripLoad(trip.load)} />
      <KeyValue label={trip.earningsLabel ?? "Trip payable"} value={money(trip.estimatedEarningsKobo)} strong />
      {disabled && disabledReason ? <Text style={s.body}>{disabledReason}</Text> : null}
      {assigned ? (
        <Button
          title={sellerContactsPending ? "Loading seller pickup details…" : "Seller pickup details"}
          disabled={sellerContactsPending || !onShowSellerContacts}
          onPress={() => onShowSellerContacts?.(trip.id)}
        />
      ) : (
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button
              title={pendingAction === "decline" ? "Declining…" : "Decline"}
              secondary
              danger
              disabled={actionsDisabled}
              onPress={() => onDecline(trip.id)}
            />
          </View>
          <View style={styles.action}>
            <Button
              testID={`runner-trip-accept-${trip.kind}`}
              title={pendingAction === "accept" ? "Accepting…" : "Accept proposal"}
              disabled={actionsDisabled}
              onPress={() => onAccept(trip.id)}
            />
          </View>
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: "row",
    gap: 10,
  },
  action: {
    flex: 1,
  },
});
