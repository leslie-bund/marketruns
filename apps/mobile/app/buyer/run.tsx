import { useCallback, useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { DISPUTE_WINDOW_MS } from "@market-runs/domain";
import { ApiError, confirmHandoff, fileDispute, getDeliveryCode, rotateDeliveryCode } from "../../src/api";
import { buyerCanConfirm, deliveryReceiverLabel, HandoffPhoto, HandoffQrCard, MusterRunStatus, RunMap, StopList, TripSummaryCard, useRun } from "../../src/features/run";
import { TripAuctionPanel } from "../../src/features/buyer";
import { Button, Card, Field, KeyValue, Label, Page, Pill, Section, colors, s } from "../../src/ui";

/** Preset dispute reasons — the optional detail field is appended when filled. */
const DISPUTE_REASONS = ["Items missing from the delivery", "Wrong items delivered", "Runner never arrived", "Delivery was damaged"];

/**
 * The buyer's live Run tracking: the map, remaining stops, expected duration,
 * and, when the runner arrives, the one-time QR
 * challenge that confirms receipt. Live updates arrive over the run's
 * WebSocket; polling is the fallback.
 */
export default function BuyerRun() {
  const { runId, cartId } = useLocalSearchParams<{ runId?: string; cartId?: string }>();
  const run = useRun(15000, runId);
  const [now, setNow] = useState(Date.now());
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [deliveryCode, setDeliveryCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [deliveryCodeLoading, setDeliveryCodeLoading] = useState(false);
  const [deliveryCodeError, setDeliveryCodeError] = useState<string | null>(null);
  const [deliveryCodeExpired, setDeliveryCodeExpired] = useState(false);
  const [filed, setFiled] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const current = run.run;
  const currentId = current?.id ?? null;
  const currentKind = current?.kind;
  const loadDeliveryCode = useCallback(async () => {
    if (!currentId || currentKind === "muster-point") {
      setDeliveryCode(null);
      return;
    }
    setDeliveryCodeLoading(true);
    setDeliveryCodeError(null);
    setDeliveryCodeExpired(false);
    try {
      setDeliveryCode(await getDeliveryCode(currentId));
    } catch (error) {
      setDeliveryCode(null);
      setDeliveryCodeExpired(error instanceof ApiError && error.code === "code-expired");
      setDeliveryCodeError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeliveryCodeLoading(false);
    }
  }, [currentId, currentKind]);
  const reissueDeliveryCode = async () => {
    if (!currentId) return;
    setDeliveryCodeLoading(true);
    setDeliveryCodeError(null);
    try {
      setDeliveryCode(await rotateDeliveryCode(currentId));
      setDeliveryCodeExpired(false);
    } catch (error) {
      setDeliveryCodeError(error instanceof Error ? error.message : String(error));
    } finally {
      setDeliveryCodeLoading(false);
    }
  };

  // A different run (new checkout) starts with a clean dispute and code state.
  useEffect(() => {
    setFiled(null);
    setDetail("");
    setDeliveryCode(null);
    setDeliveryCodeError(null);
    setDeliveryCodeExpired(false);
    void loadDeliveryCode();
  }, [currentId, loadDeliveryCode]);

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

  const myHandoffs = current.handoffs.filter((handoff) => handoff.type === "delivery");

  // The filed pill is durable: it derives from run.disputed on the wire, so
  // it survives an app restart (the session-local `filed` only gives instant
  // feedback before the next refresh lands).
  const disputeFiled = current.disputed === true || filed !== null;
  // The dispute-window countdown, computed honestly from the run's
  // final-delivery stamp (finalDeliveryAt + 30 min, then settlement releases).
  const disputeDeadline = current.finalDeliveryAt != null ? current.finalDeliveryAt + DISPUTE_WINDOW_MS : null;
  const disputeMinutesLeft = disputeDeadline === null ? null : Math.max(0, Math.ceil((disputeDeadline - now) / 60_000));

  const dispute = (preset: string) => {
    const reason = detail.trim() ? `${preset} — ${detail.trim()}` : preset;
    // Evidence-first (ADR-0007): the dispute carries every handoff photo ref
    // the wire already shows — the edge merges these server-side too.
    const evidenceRefs = current.handoffs
      .map((handoff) => handoff.photoCaptureRef)
      .filter((ref): ref is string => ref !== undefined);
    setBusy(true);
    fileDispute(current.id, reason, evidenceRefs)
      .then(() => setFiled(reason))
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 409) {
          // Already disputed (this device or another): the filed state still applies.
          setFiled(reason);
        } else {
          Alert.alert("Could not report the problem", error instanceof Error ? error.message : String(error));
        }
      })
      .finally(() => setBusy(false));
  };

  const report = () => {
    Alert.alert(
      "Report a problem",
      "What went wrong with this delivery? Filing pauses settlement while the evidence is reviewed.",
      [...DISPUTE_REASONS.map((reason) => ({ text: reason, onPress: () => dispute(reason) })), { text: "Cancel", style: "cancel" as const }],
    );
  };

  const codeExpired = deliveryCodeExpired || (deliveryCode !== null && now >= deliveryCode.expiresAt);
  const visibleCode = deliveryCode !== null && !codeExpired ? deliveryCode : null;
  const deliveryPrompt = current.receiver?.kind === "designated"
    ? `Show the code to the runner when ${current.receiver.name} receives the items`
    : "Show the code to the runner when you receive the items";

  return (
    <Page title="Run">
      <RunMap run={current} />
      <TripSummaryCard run={current} />
      {current.kind === "buyer-location" ? <TripAuctionPanel run={current} routeCartId={cartId} onChanged={run.refresh} /> : null}

      <Section title="Stops">
        <StopList stops={current.stops} />
      </Section>

      {current.kind === "muster-point" && current.musterPoint ? <MusterRunStatus runId={current.id} pointName={current.musterPoint.name} /> : <Section title="Delivery">
        <Card>
          <KeyValue label="Receiver" value={deliveryReceiverLabel(current)} />
          <KeyValue label="Destination" value={current.delivery.kind === "plus-code" ? current.delivery.plusCode : current.delivery.name} />
          {deliveryCodeLoading ? <Text style={s.muted}>{visibleCode ? "Issuing a new delivery code…" : "Loading secure delivery code…"}</Text> : null}
          {visibleCode ? <>
            <KeyValue label="Code" value={visibleCode.code} strong />
            <Text style={s.muted}>Expires {new Date(visibleCode.expiresAt).toLocaleString()}</Text>
          </> : null}
          {codeExpired ? <Text style={s.body}>This delivery code has expired. Issue a new code for this delayed run; the old code will stop working.</Text> : deliveryCodeError ? <Text style={s.body}>Could not load the delivery code: {deliveryCodeError}</Text> : null}
          {!deliveryCodeLoading && (codeExpired || deliveryCodeError) ? <Button title={codeExpired ? "Issue new delivery code" : "Retry loading delivery code"} onPress={codeExpired ? () => void reissueDeliveryCode() : () => void loadDeliveryCode()} /> : null}
        </Card>
        {myHandoffs.map((handoff) => (
          <View key={handoff.id}>
            <HandoffQrCard handoff={handoff} runId={current.id} challenge={visibleCode?.code} now={now} prompt={deliveryPrompt} />
            {buyerCanConfirm(handoff, current) ? <Button title={busy ? "Confirming…" : "Confirm I received the delivery"} onPress={() => {
              setBusy(true);
              void confirmHandoff(current.id, handoff.id).then(run.refresh).catch((error: unknown) => Alert.alert("Confirmation failed", error instanceof Error ? error.message : String(error))).finally(() => setBusy(false));
            }} /> : null}
          </View>
        ))}
      </Section>}

      <Section title="Handoff evidence">
        {current.handoffs.length === 0 ? <Card><Text style={s.muted}>No Handoffs yet.</Text></Card> : null}
        {current.handoffs.map((handoff) => (
          <Card key={handoff.id}>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontWeight: "800", fontSize: 16 }}>
                  {handoff.type === "delivery" ? `Delivery to ${deliveryReceiverLabel(current)}` : `Pickup · ${handoff.counterparty}`}
                </Text>
                <Text style={s.muted}>{handoff.exchangePoint}</Text>
              </View>
              <Pill active={handoff.status === "confirmed"}>
                {handoff.status === "confirmed"
                  ? handoff.autoConfirmed
                    ? "AUTO-CONFIRMED"
                    : "CONFIRMED"
                  : handoff.awaitingPhoto
                    ? "AWAITING PHOTO"
                    : "PENDING"}
              </Pill>
            </View>
            {handoff.photoCaptureRef ? (
              <HandoffPhoto handoff={handoff} size={120} />
            ) : (
              <Text style={s.muted}>
                {/* Confirms are never photoless (photo-required confirm): a
                    photoless handoff is always still awaiting evidence. */}
                {handoff.awaitingPhoto
                  ? "Photo required · auto-confirm paused"
                  : handoff.status === "pending"
                    ? "Photo required to confirm"
                    : "No photo on record"}
              </Text>
            )}
          </Card>
        ))}
      </Section>

      {current.status === "delivered" ? (
        <Section title="Dispute window">
          <Card>
            <Pill active>{disputeMinutesLeft === null ? "DISPUTE OPEN" : `DISPUTE OPEN · ${disputeMinutesLeft} MIN LEFT`}</Pill>
            {disputeFiled ? (
              <Text style={{ color: colors.orange, fontWeight: "700" }}>Dispute filed · settlement paused for review</Text>
            ) : (
              <>
                <Text style={s.muted}>Settlement releases when the 30-minute dispute window ends.</Text>
                <Label>Problem details (optional)</Label>
                <Field value={detail} onChangeText={setDetail} placeholder="Add details" />
                <Button title={busy ? "Reporting…" : "Report a problem"} secondary danger onPress={report} />
              </>
            )}
          </Card>
        </Section>
      ) : null}
      {current.status === "closed" ? <Pill active>Run closed — settlement released</Pill> : null}
    </Page>
  );
}
