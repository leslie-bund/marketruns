import { Fragment, useState, type ReactNode } from "react";
import { Text } from "react-native";
import {
  acceptRunnerTrip,
  declineRunnerTrip,
  getRunnerTripSellerContacts,
  listRunnerTrips,
  usePoll,
  useActiveParticipant,
  type RunnerProposedTrip,
  type RunnerTripSellerContacts,
} from "../../src/api";
import { partitionRunnerTrips, ProposedRunnerTripCard, RunnerCustodyControl, runnerTripToCard } from "../../src/features/logistics";
import { PayoutAccountCard } from "../../src/features/seller";
import { Button, Card, KeyValue, Page, Section, s } from "../../src/ui";

type PendingAction = {
  tripId: string;
  action: "accept" | "decline";
} | null;

type SellerContactsState = {
  tripId: string;
  contacts: RunnerTripSellerContacts | null;
  error: string | null;
  pending: boolean;
} | null;

type RunnerTripSectionProps = {
  title: string;
  trips: RunnerProposedTrip[] | null;
  error: string | null;
  pending: PendingAction;
  onRetry: () => void;
  onAccept: (tripId: string) => void;
  onDecline: (tripId: string) => void;
  sellerContacts?: SellerContactsState;
  onShowSellerContacts?: (tripId: string) => void;
  onCustodyRecorded: () => void;
};

function RunnerTripSection({
  title,
  trips,
  error,
  pending,
  onRetry,
  onAccept,
  onDecline,
  sellerContacts = null,
  onShowSellerContacts,
  onCustodyRecorded,
}: RunnerTripSectionProps) {
  return (
    <Section title={title}>
      {error ? (
        <Card>
          <Text style={s.body}>Could not load {title} Trips: {error}</Text>
          <Button title="Retry" secondary onPress={onRetry} />
        </Card>
      ) : null}
      {!error && trips === null ? <Card><Text style={s.body}>Loading proposed Trips…</Text></Card> : null}
      {!error && trips?.length === 0 ? <Card><Text style={s.muted}>No proposed {title} Trips.</Text></Card> : null}
      {trips?.map((trip) => {
        const assigned = trip.assignment?.status === "assigned";
        const expired = !assigned && trip.offer.expiresAt <= Date.now();
        const unavailable = !assigned && (trip.offer.status !== "open" || expired);
        const disabledReason = expired
          ? "This offer has expired. Refresh for current work."
          : !assigned && trip.offer.status !== "open"
            ? "This offer is no longer open."
            : undefined;
        const contactState = sellerContacts?.tripId === trip.offer.tripId ? sellerContacts : null;
        return (
          <Fragment key={trip.offer.tripId}>
            <ProposedRunnerTripCard
              trip={runnerTripToCard(trip)}
              pendingAction={pending?.tripId === trip.offer.tripId ? pending.action : null}
              {...(assigned ? { assignmentStatus: "assigned" as const } : {})}
              {...(onShowSellerContacts ? { onShowSellerContacts } : {})}
              sellerContactsPending={contactState?.pending ?? false}
              disabled={pending !== null || unavailable}
              {...(disabledReason === undefined ? {} : { disabledReason })}
              onAccept={onAccept}
              onDecline={onDecline}
            />
            {assigned && contactState?.pending ? <Card><Text style={s.body}>Loading seller pickup details…</Text></Card> : null}
            {assigned && contactState?.error ? (
              <Card>
                <Text style={s.body}>{contactState.error}</Text>
                <Button title="Retry seller pickup details" secondary onPress={() => onShowSellerContacts?.(trip.offer.tripId)} />
              </Card>
            ) : null}
            {assigned && contactState?.contacts?.sellers.map((seller) => (
              <Card key={seller.storeId}>
                <Text style={s.sectionTitle}>{seller.displayName}</Text>
                <KeyValue label="Email" value={seller.email} />
                <KeyValue label="Pickup address" value={seller.pickupAddress ?? "Not provided"} />
                <KeyValue label="Exchange Point" value={seller.exchangePoint || "Not provided"} />
                <KeyValue label="Pickup instructions" value={seller.pickupInstructions ?? "Not provided"} />
              </Card>
            ))}
            {assigned && trip.tripStatus === "assigned" && trip.offer.route.leg !== "last-mile" ? (
              <RunnerCustodyControl
                key={`${trip.offer.tripId}:origin`}
                tripId={trip.offer.tripId}
                action={trip.offer.route.leg === "first-mile" ? "pickup" : "load"}
                subjects={{
                  ...(trip.custody.cartIds.length ? { cartIds: trip.custody.cartIds } : {}),
                  ...(trip.custody.palletIds.length ? { palletIds: trip.custody.palletIds } : {}),
                }}
                title={trip.offer.route.leg === "first-mile" ? "Seller pickup" : "Second-Mile load"}
                onRecorded={onCustodyRecorded}
              />
            ) : null}
            {assigned && trip.offer.route.leg === "second-mile" && trip.tripStatus === "in-progress" ? trip.offer.route.stops.flatMap((stop) => {
              if (!stop.manifest || !stop.pointId) return [];
              const controls: ReactNode[] = [];
              if (stop.manifest.unloadPalletIds.length > 0) {
                controls.push(<RunnerCustodyControl
                  key={`${stop.id}:unload`}
                  tripId={trip.offer.tripId}
                  action={stop.kind === "sortation" ? "sortation-receipt" : "consolidation-receipt"}
                  subjects={{ palletIds: stop.manifest.unloadPalletIds }}
                  title={`${stop.kind === "sortation" ? "Exchange receipt" : "Consolidation receipt"} · ${stop.pointId}`}
                  onRecorded={onCustodyRecorded}
                />);
              }
              if (stop.manifest.loadPalletIds.length > 0) {
                controls.push(<RunnerCustodyControl
                  key={`${stop.id}:load`}
                  tripId={trip.offer.tripId}
                  action="load"
                  subjects={{ palletIds: stop.manifest.loadPalletIds }}
                  title={`Mid-trip load · ${stop.pointId}`}
                  onRecorded={onCustodyRecorded}
                />);
              }
              return controls;
            }) : null}
            {assigned && trip.offer.route.leg === "last-mile" && trip.tripStatus === "assigned" ? (
              <RunnerCustodyControl
                key={`${trip.offer.tripId}:collection`}
                tripId={trip.offer.tripId}
                action="collection"
                subjects={{ cartIds: trip.custody.cartIds }}
                title="Consolidation collection"
                onRecorded={onCustodyRecorded}
              />
            ) : null}
            {assigned && trip.offer.route.leg === "last-mile" && trip.tripStatus === "in-progress" ? trip.custody.deliveries.map((delivery) => (
              <RunnerCustodyControl
                key={`${trip.offer.tripId}:${delivery.stopId}`}
                tripId={trip.offer.tripId}
                action="delivery"
                subjects={{ cartIds: delivery.cartIds }}
                title={`Final Handoff · stop ${delivery.stopId}`}
                onRecorded={onCustodyRecorded}
              />
            )) : null}
          </Fragment>
        );
      })}
    </Section>
  );
}

export default function RunnerTrips() {
  const { participant } = useActiveParticipant();
  const poll = usePoll(() => listRunnerTrips(), 10000);
  const { firstMile, secondMile, lastMile } = partitionRunnerTrips(poll.data);
  const [pending, setPending] = useState<PendingAction>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [sellerContacts, setSellerContacts] = useState<SellerContactsState>(null);

  const refresh = poll.refresh;

  const act = async (tripId: string, action: "accept" | "decline") => {
    if (pending) return;
    setPending({ tripId, action });
    setMutationError(null);
    try {
      await (action === "accept" ? acceptRunnerTrip(tripId) : declineRunnerTrip(tripId));
      refresh();
    } catch (error) {
      setMutationError(`Could not ${action} Trip: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPending(null);
    }
  };

  const showSellerContacts = async (tripId: string) => {
    if (!firstMile?.some((trip) => trip.offer.tripId === tripId && trip.assignment?.status === "assigned")) return;
    setSellerContacts({ tripId, contacts: null, error: null, pending: true });
    try {
      const contacts = await getRunnerTripSellerContacts(tripId);
      setSellerContacts({ tripId, contacts, error: null, pending: false });
    } catch (error) {
      setSellerContacts({
        tripId,
        contacts: null,
        error: `Could not load seller pickup details: ${error instanceof Error ? error.message : String(error)}`,
        pending: false,
      });
    }
  };

  return (
    <Page title="Runner Trips">
      <Text style={s.body}>Review routed work, stop manifests, and fixed trip payables before accepting. Assigned First-Mile Trips include seller pickup details.</Text>
      {participant ? <PayoutAccountCard participantId={participant.id} recipientRole="runner" /> : null}
      <Button title="Refresh proposals" secondary disabled={pending !== null} onPress={refresh} />
      {mutationError ? <Card><Text style={s.body}>{mutationError}</Text><Button title="Retry proposals" secondary onPress={refresh} /></Card> : null}
      <RunnerTripSection
        title="First-Mile"
        trips={firstMile}
        error={poll.error}
        pending={pending}
        onRetry={refresh}
        onAccept={(tripId) => void act(tripId, "accept")}
        onDecline={(tripId) => void act(tripId, "decline")}
        sellerContacts={sellerContacts}
        onShowSellerContacts={(tripId) => void showSellerContacts(tripId)}
        onCustodyRecorded={refresh}
      />
      <RunnerTripSection
        title="Second-Mile"
        trips={secondMile}
        error={poll.error}
        pending={pending}
        onRetry={refresh}
        onAccept={(tripId) => void act(tripId, "accept")}
        onDecline={(tripId) => void act(tripId, "decline")}
        onCustodyRecorded={refresh}
      />
      <RunnerTripSection
        title="Last-Mile"
        trips={lastMile}
        error={poll.error}
        pending={pending}
        onRetry={refresh}
        onAccept={(tripId) => void act(tripId, "accept")}
        onDecline={(tripId) => void act(tripId, "decline")}
        onCustodyRecorded={refresh}
      />
    </Page>
  );
}
