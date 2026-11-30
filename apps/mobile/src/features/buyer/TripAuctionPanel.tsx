import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Text, View } from "react-native";
import { AuctionFundingRequirementSchema, type AuctionFundingRequirement, type Run, type TripAuctionOffer } from "@market-runs/proto";
import {
  ApiError,
  confirmCharge,
  getTripAuction,
  newTxRef,
  paymentsConfigured,
  selectTripAuctionOffer,
  useActiveParticipant,
  useCheckoutPayment,
  usePoll,
  type PaymentAttempt,
} from "../../api";
import { FlutterwavePayButton } from "./payment";
import { useAuctionCartId } from "./auction-cart";
import { auctionTopUpKobo, recoverPendingAuctionSelection } from "./auction-state";
import { Button, Card, KeyValue, Pill, Section, colors, money, s } from "../../ui";

export function TripAuctionPanel({ run, routeCartId, onChanged }: { run: Run; routeCartId?: string | undefined; onChanged: () => void }) {
  const { participant } = useActiveParticipant();
  const cartId = useAuctionCartId(run.id, routeCartId);
  const auction = usePoll(() => getTripAuction(run.id), 5000);
  const { payment, loading: paymentLoading, saveAttempt, clear } = useCheckoutPayment(cartId);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ offerId: string; funding: AuctionFundingRequirement } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const recoveredAttempts = useRef(new Set<string>());
  const retriedSelections = useRef(new Set<string>());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const attempts = useMemo(() => payment?.attempts ?? [], [payment]);
  const held = attempts.filter((attempt) => attempt.stage === "held");
  const heldRefs = held.map((attempt) => attempt.txRef);
  const active = attempts.find((attempt) => attempt.stage !== "held") ?? null;
  const open = run.status === "unassigned" && (auction.data?.auctionExpiresAt ?? run.auctionExpiresAt ?? 0) > now;
  const heldDeliveryKobo = run.deliveryPricing?.buyerDeliveryChargeKobo ?? auction.data?.proposedPriceKobo ?? run.floorRateKobo;
  const heldKey = heldRefs.join(",");
  const recovered = useMemo(() => recoverPendingAuctionSelection(auction.data), [auction.data]);

  useEffect(() => {
    if (recovered) setPending(recovered);
    else if (auction.data?.pendingSelection === null) setPending(null);
  }, [recovered, auction.data?.pendingSelection]);

  const finishSelection = async (offerId: string, refs = heldRefs) => {
    if (!participant) return false;
    setBusy(true);
    setProblem(null);
    try {
      await selectTripAuctionOffer(run.id, offerId, refs);
      await clear();
      setPending(null);
      onChanged();
      auction.refresh();
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.code === "payment-top-up-required") {
        const parsedFunding = AuctionFundingRequirementSchema.safeParse(error.details.funding);
        if (parsedFunding.success) {
          setPending({ offerId, funding: parsedFunding.data });
          setProblem(`Confirm the ${money(parsedFunding.data.requiredTopUpKobo)} top-up before this Runner can be assigned.`);
        } else setProblem("The server returned an invalid top-up requirement. No Runner was assigned.");
      } else {
        setProblem(error instanceof Error ? error.message : String(error));
        auction.refresh();
        onChanged();
      }
      return false;
    } finally {
      setBusy(false);
    }
  };

  const confirmAttempt = async (attempt: PaymentAttempt, transactionId?: string) => {
    if (!cartId) return null;
    setBusy(true);
    setProblem(null);
    try {
      const hold = await confirmCharge({ txRef: attempt.txRef, ...(transactionId ? { transactionId } : {}), expectedAmountKobo: attempt.amountKobo, cartId });
      await saveAttempt({ ...attempt, stage: "held", holdAmountKobo: hold.amountKobo });
      return hold.txRef;
    } catch (error) {
      if (error instanceof ApiError && (error.code === "charge-not-found" || error.code === "charge-not-successful")) {
        await saveAttempt({ ...attempt, stage: "ready" });
        setProblem("The provider has not completed this charge. Retry the same payment reference.");
      } else {
        await saveAttempt({ ...attempt, stage: "confirmation-unknown" });
        setProblem(`Payment confirmation is unresolved: ${error instanceof Error ? error.message : String(error)} Retry confirmation before another payment.`);
      }
      return null;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!paymentsConfigured || !cartId || paymentLoading || !pending) return;
    const attempt = attempts.find((candidate) => (candidate.stage === "provider-open" || candidate.stage === "confirmation-unknown") && !recoveredAttempts.current.has(candidate.txRef));
    if (!attempt) return;
    recoveredAttempts.current.add(attempt.txRef);
    void confirmAttempt(attempt);
  }, [payment?.updatedAt, paymentLoading, cartId, pending?.offerId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!paymentsConfigured || !cartId || !pending || paymentLoading || busy || pending.funding.requiredTopUpKobo <= 0) return;
    if (active && active.stage !== "ready") return;
    const retryKey = `${pending.offerId}:${heldKey}`;
    if (heldRefs.length > 0 && !retriedSelections.current.has(retryKey)) {
      retriedSelections.current.add(retryKey);
      void finishSelection(pending.offerId, heldRefs);
      return;
    }
    if (active) return;
    void saveAttempt({ txRef: newTxRef(cartId), amountKobo: pending.funding.requiredTopUpKobo, stage: "ready" }).catch((error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
  }, [pending?.offerId, pending?.funding.requiredTopUpKobo, active?.txRef, active?.stage, paymentLoading, busy, cartId, heldKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (offer: TripAuctionOffer) => {
    if (!open || offer.status !== "open" || offer.expiresAt <= now || busy) return;
    void finishSelection(offer.id);
  };

  const retryConfirmation = async () => {
    if (!active || !pending) return;
    const ref = await confirmAttempt(active);
    if (ref) await finishSelection(pending.offerId, [...new Set([...heldRefs, ref])]);
  };

  return <Section title="Trip Auction">
    <Card>
      <KeyValue label="Proposed delivery price" value={money(auction.data?.proposedPriceKobo ?? run.floorRateKobo)} strong />
      <KeyValue label="Floor Rate advice" value={money(run.floorRateKobo)} />
      <KeyValue label="Auction closes" value={auction.data?.auctionExpiresAt ? new Date(auction.data.auctionExpiresAt).toLocaleTimeString() : "Closed"} />
      {!open ? <Pill>{run.status === "expired" || (auction.data?.auctionExpiresAt ?? 0) <= now ? "EXPIRED · NO AUTOMATIC WINNER" : "SELECTION CLOSED"}</Pill> : null}
      {auction.data?.standingInternalOption ? <KeyValue label="Internal Runner option" value={`${money(auction.data.standingInternalOption.deliveryPriceKobo)} · buyer selection required`} /> : null}
    </Card>
    {auction.error ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{auction.error}</Text><Button title="Retry offers" onPress={auction.refresh} /></Card> : null}
    {(auction.data?.offers ?? []).map((offer) => {
      const expired = offer.status === "expired" || offer.expiresAt <= now;
      const actionable = open && offer.status === "open" && !expired;
      const topUp = auctionTopUpKobo(offer.deliveryPriceKobo, heldDeliveryKobo);
      return <Card key={offer.id} style={offer.status === "selected" ? { borderColor: colors.green, borderWidth: 2 } : undefined}>
        <View style={s.row}>
          <Text style={{ color: colors.ink, fontSize: 21, fontWeight: "900" }}>{money(offer.deliveryPriceKobo)}</Text>
          <Pill active={offer.status === "selected"}>{offer.status === "selected" ? "SELECTED" : expired ? "EXPIRED" : offer.status.toUpperCase()}</Pill>
        </View>
        <KeyValue label="Runner" value={`${offer.runnerKind === "internal" ? "Internal" : "Gig"} · ${offer.operationalStatus.transportMode}`} />
        <KeyValue label="Mobility Verification" value={offer.operationalStatus.mobilityVerification.replace("-", " ")} />
        <KeyValue label="Availability" value={offer.operationalStatus.available ? "Available now" : "Unavailable"} />
        <KeyValue label="Reputation" value={`${(offer.operationalStatus.reputationBps / 100).toFixed(0)}%`} />
        <KeyValue label="Completed Runs" value={String(offer.operationalStatus.completedRunCount)} />
        <KeyValue label="Current workload" value={String(offer.operationalStatus.currentWorkload)} />
        <KeyValue label="Offer expires" value={new Date(offer.expiresAt).toLocaleTimeString()} />
        {topUp > 0 ? <KeyValue label="Top-up before assignment" value={money(topUp)} /> : null}
        {topUp > 0 && !paymentsConfigured ? <Text style={s.muted}>Payments are not configured; this higher-priced offer cannot be assigned.</Text> : null}
        {actionable ? <Button title={busy && pending?.offerId === offer.id ? "Waiting for top-up…" : "Select this Runner"} disabled={busy || (topUp > 0 && !paymentsConfigured)} onPress={() => select(offer)} /> : null}
      </Card>;
    })}
    {auction.data && auction.data.offers.length === 0 ? <Card><Text style={s.muted}>No Runner offers yet. The Internal Runner Floor Rate option still requires an offer and your explicit selection.</Text></Card> : null}
    {problem ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{problem}</Text></Card> : null}
    {pending && !paymentsConfigured ? <Text style={s.body}>Payments are not configured, so this higher-priced offer cannot be assigned.</Text> : null}
    {pending && paymentsConfigured && cartId && active ? <>
      {active.stage === "ready" ? <FlutterwavePayButton
        amountKobo={active.amountKobo}
        txRef={active.txRef}
        cartId={cartId}
        buyerId={participant?.id ?? ""}
        title={busy ? "Confirming…" : `Pay ${money(active.amountKobo)} top-up`}
        disabled={busy || paymentLoading}
        beforeLaunch={async () => { await saveAttempt({ ...active, stage: "provider-open" }); return true; }}
        onSuccess={(result) => {
          if (result.txRef !== active.txRef) {
            setProblem("The provider returned an unexpected reference. Retry confirmation; no Runner was assigned.");
            return;
          }
          void (async () => {
            const ref = await confirmAttempt(active, result.transactionId);
            if (ref) await finishSelection(pending.offerId, [...new Set([...heldRefs, ref])]);
          })();
        }}
        onCancel={() => { void saveAttempt({ ...active, stage: "ready" }); setProblem("Top-up cancelled. Your existing holds and the pending selection are preserved while the offer remains valid."); }}
        onError={(message) => { void saveAttempt({ ...active, stage: "confirmation-unknown" }); setProblem(`Top-up start is unresolved: ${message}`); }}
      /> : <Button title={busy ? "Confirming…" : "Retry payment confirmation"} disabled={busy} onPress={() => void retryConfirmation()} />}
    </> : null}
    {pending && paymentsConfigured && !cartId ? <Button title="Restore top-up" onPress={() => {
      if (routeCartId) return;
      Alert.alert("Checkout reference unavailable", "Reopen this Run from its original checkout or notification before starting a top-up.");
    }} /> : null}
  </Section>;
}
