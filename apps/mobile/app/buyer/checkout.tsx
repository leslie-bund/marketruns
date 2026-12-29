import { useMemo, useRef, useState, useEffect } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { router, useLocalSearchParams } from "expo-router";
import { Alert, Text, View } from "react-native";
import {
  ApiError,
  confirmCharge,
  getActiveParticipant,
  getCart,
  newTxRef,
  paymentsConfigured,
  useActiveCartIds,
  useCheckoutPayment,
  usePoll,
  type PaymentAttempt,
} from "../../src/api";
import {
  checkoutFulfillment,
  createFulfillmentQuote,
  getFulfillmentDeliveryOptions,
  parseBuyerCheckoutQuoteResponse,
  type BuyerCheckoutQuote,
  type BuyerDeliveryOption,
  type BuyerDeliveryOptions,
  type FulfillmentDestination,
  type FulfillmentHomeInput,
} from "../../src/api/fulfillment-checkout";
import { FlutterwavePayButton } from "../../src/features/buyer/payment";
import { readDeliveryGroupContinuation, recordDeliveryGroupContinuation, type DeliveryGroupContinuation } from "../../src/api/delivery-group-state";
import { Button, Card, ComboBox, Field, KeyValue, Label, OptionGroup, Page, Section, colors, money, s } from "../../src/ui";

type DeliveryKind = FulfillmentDestination["mode"];
type StoredCheckout = { destination: FulfillmentDestination; quote: BuyerCheckoutQuote };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function quoteStorageKey(cartId: string): string {
  return `market-runs:fulfillment-checkout:${cartId}`;
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} is invalid.`);
  return value as Record<string, unknown>;
}

function storedDestination(value: unknown): FulfillmentDestination {
  const destination = object(value, "The saved destination");
  const instructions = destination.instructions;
  if (instructions !== undefined && (typeof instructions !== "string" || !instructions.trim() || instructions.length > 2000)) {
    throw new Error("The saved destination instructions are invalid.");
  }
  if (destination.mode === "collection") {
    if (typeof destination.collectionPointId !== "string" || !destination.collectionPointId.trim()) {
      throw new Error("The saved Collection Point is invalid.");
    }
    const location = object(destination.location, "The saved buyer location");
    if (typeof location.latitude !== "number" || !Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90 ||
        typeof location.longitude !== "number" || !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) {
      throw new Error("The saved buyer coordinates are invalid.");
    }
    if (destination.sortationPointId !== undefined && (typeof destination.sortationPointId !== "string" || !destination.sortationPointId.trim())) {
      throw new Error("The saved Sortation convergence is invalid.");
    }
    return {
      mode: "collection",
      collectionPointId: destination.collectionPointId,
      location: { latitude: location.latitude, longitude: location.longitude },
      ...(destination.sortationPointId === undefined ? {} : { sortationPointId: destination.sortationPointId }),
      ...(instructions === undefined ? {} : { instructions }),
    };
  }
  if (destination.mode !== "home" || typeof destination.address !== "string" || !destination.address.trim() || destination.address.length > 1000) {
    throw new Error("The saved home destination is invalid.");
  }
  if (destination.plusCode !== undefined && (typeof destination.plusCode !== "string" || !destination.plusCode.trim() || destination.plusCode.length > 100)) {
    throw new Error("The saved Plus Code is invalid.");
  }
  const location = object(destination.location, "The saved home coordinates");
  if (typeof location.latitude !== "number" || !Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90 ||
      typeof location.longitude !== "number" || !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180) {
    throw new Error("The saved home coordinates are invalid.");
  }
  if (destination.sortationPointId !== undefined && (typeof destination.sortationPointId !== "string" || !destination.sortationPointId.trim())) {
    throw new Error("The saved Sortation convergence is invalid.");
  }
  return {
    mode: "home",
    address: destination.address,
    ...(destination.sortationPointId === undefined ? {} : { sortationPointId: destination.sortationPointId }),
    ...(destination.plusCode === undefined ? {} : { plusCode: destination.plusCode }),
    ...(instructions === undefined ? {} : { instructions }),
    location: { latitude: location.latitude, longitude: location.longitude },
  };
}

async function readStoredCheckout(cartId: string): Promise<StoredCheckout | null> {
  const raw = await AsyncStorage.getItem(quoteStorageKey(cartId));
  if (!raw) return null;
  const saved = object(JSON.parse(raw) as unknown, "The saved checkout");
  const quote = parseBuyerCheckoutQuoteResponse(saved.quote);
  if (quote.cartId !== cartId) throw new Error("The saved checkout belongs to a different Cart.");
  return { destination: storedDestination(saved.destination), quote };
}

function checkoutOutcomeUnknown(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status >= 500;
}

function hoursText(hours: Record<string, unknown>): string {
  const entries = Object.entries(hours);
  if (entries.length === 0) return "Hours not provided";
  return entries.map(([day, value]) => `${day}: ${typeof value === "string" ? value : JSON.stringify(value) ?? String(value)}`).join("\n");
}

/** Checkout uses capacity-reserved fulfillment quotes and restart-safe, server-confirmed holds. */
export default function Checkout() {
  const { cartId } = useActiveCartIds();
  const searchParams = useLocalSearchParams<{ deliveryGroupId?: string }>();
  const requestedDeliveryGroupId = typeof searchParams.deliveryGroupId === "string" ? searchParams.deliveryGroupId : undefined;
  const cart = usePoll(getCart, 10000);
  const { payment, loading: paymentLoading, saveAttempt, clear: clearPayment } = useCheckoutPayment(cartId);
  const [kind, setKind] = useState<DeliveryKind>("collection");
  const [continuation, setContinuation] = useState<DeliveryGroupContinuation | null>(null);
  const [combinePrevious, setCombinePrevious] = useState(true);
  const [collectionPointId, setCollectionPointId] = useState("");
  const [sortationPointId, setSortationPointId] = useState("");
  const [address, setAddress] = useState("");
  const [plusCode, setPlusCode] = useState("");
  const [instructions, setInstructions] = useState("");
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [options, setOptions] = useState<BuyerDeliveryOptions | null>(null);
  const [optionsBusy, setOptionsBusy] = useState(false);
  const [optionsProblem, setOptionsProblem] = useState<string | null>(null);
  const [recoveryLoading, setRecoveryLoading] = useState(true);
  const [quote, setQuote] = useState<BuyerCheckoutQuote | null>(null);
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [quoteProblem, setQuoteProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [paymentProblem, setPaymentProblem] = useState<string | null>(null);
  const [checkoutProblem, setCheckoutProblem] = useState<string | null>(null);
  const recoveryStarted = useRef(new Set<string>());

  const buyerId = getActiveParticipant()?.id ?? "";
  const deliveryGroupId = requestedDeliveryGroupId ?? (combinePrevious && continuation && cart.data?.market !== continuation.marketId ? continuation.deliveryGroupId : undefined);
  const attempts = useMemo(() => payment?.attempts ?? [], [payment]);
  const heldAttempts = attempts.filter((attempt) => attempt.stage === "held");
  const heldRefs = heldAttempts.map((attempt) => attempt.txRef);
  const heldKobo = heldAttempts.reduce((sum, attempt) => sum + (attempt.holdAmountKobo ?? attempt.amountKobo), 0);
  const activeAttempt = attempts.find((attempt) => attempt.stage !== "held") ?? null;
  const outstandingKobo = quote ? Math.max(0, quote.totalKobo - heldKobo) : 0;
  const matchesConvergence = (option: BuyerDeliveryOption) => sortationPointId
    ? option.sortationPoint?.id === sortationPointId
    : !option.sortationPoint;
  const collectionOptions = options?.options.filter((option): option is Extract<BuyerDeliveryOption, { kind: "collection" }> => option.kind === "collection" && matchesConvergence(option)) ?? [];
  const selectedCollection = collectionOptions.find((option) => option.collectionPoint.id === collectionPointId) ?? null;
  const homeEstimate = options?.options.find((option) => option.kind === "home" && matchesConvergence(option)) ?? null;
  const convergenceOptions = [...new Map((options?.options ?? []).flatMap((option) => option.sortationPoint ? [[option.sortationPoint.id, option.sortationPoint] as const] : [])).values()];
  const selectedEstimate = kind === "collection" ? selectedCollection : homeEstimate;
  const summary = quote ?? selectedEstimate;

  useEffect(() => {
    let cancelled = false;
    if (buyerId) void readDeliveryGroupContinuation(buyerId).then((value) => {
      if (!cancelled) setContinuation(value);
    });
    return () => { cancelled = true; };
  }, [buyerId]);

  useEffect(() => {
    let cancelled = false;
    setOptions(null);
    setOptionsProblem(null);
    setQuote(null);
    setQuoteProblem(null);
    setCheckoutProblem(null);
    setCollectionPointId("");
    setSortationPointId("");
    if (!cartId) {
      setRecoveryLoading(false);
      return;
    }
    setRecoveryLoading(true);
    void readStoredCheckout(cartId).then((saved) => {
      if (cancelled) return;
      if (!saved) return;
      setKind(saved.destination.mode);
      setSortationPointId(saved.destination.sortationPointId ?? "");
      if (saved.destination.mode === "collection") {
        setCollectionPointId(saved.destination.collectionPointId);
      } else {
        setAddress(saved.destination.address);
        setPlusCode(saved.destination.plusCode ?? "");
        setInstructions(saved.destination.instructions ?? "");
        setLatitude(String(saved.destination.location.latitude));
        setLongitude(String(saved.destination.location.longitude));
      }
      setQuote(saved.quote);
    }).catch((error: unknown) => {
      if (!cancelled) setQuoteProblem(`Saved checkout recovery needs attention: ${message(error)} No new payment was started.`);
    }).finally(() => {
      if (!cancelled) setRecoveryLoading(false);
    });
    return () => { cancelled = true; };
  }, [cartId]); // eslint-disable-line react-hooks/exhaustive-deps

  function invalidateQuote(): void {
    setQuote(null);
    setQuoteProblem(null);
    setCheckoutProblem(null);
  }

  function changeHomeField(setter: (value: string) => void, value: string): void {
    setter(value);
    invalidateQuote();
    setOptions((current) => current ? { ...current, options: current.options.filter((option) => option.kind !== "home") } : current);
  }

  function buyerLocation(): { latitude: number; longitude: number } | null {
    if (!latitude.trim() || !longitude.trim()) {
      Alert.alert("Enter your coordinates", "Current latitude and longitude are required to select the nearest Consolidation Point.");
      return null;
    }
    const parsedLatitude = Number(latitude.trim());
    const parsedLongitude = Number(longitude.trim());
    if (!Number.isFinite(parsedLatitude) || parsedLatitude < -90 || parsedLatitude > 90 ||
        !Number.isFinite(parsedLongitude) || parsedLongitude < -180 || parsedLongitude > 180) {
      Alert.alert("Check your coordinates", "Latitude must be from -90 to 90 and longitude from -180 to 180.");
      return null;
    }
    return { latitude: parsedLatitude, longitude: parsedLongitude };
  }

  function homeDestination(): FulfillmentHomeInput | null {
    if (!address.trim() || address.trim().length > 1000) {
      Alert.alert("Enter a home address", "An address of at most 1,000 characters is required.");
      return null;
    }
    if (plusCode.trim().length > 100 || instructions.trim().length > 2000) {
      Alert.alert("Check the delivery details", "The Plus Code or instructions are too long.");
      return null;
    }
    const location = buyerLocation();
    if (!location) return null;
    return {
      address: address.trim(),
      ...(plusCode.trim() ? { plusCode: plusCode.trim() } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      location,
    };
  }

  function destination(): FulfillmentDestination | null {
    if (kind === "home") {
      const home = homeDestination();
      return home ? { mode: "home", ...home, ...(sortationPointId ? { sortationPointId } : {}) } : null;
    }
    if (!selectedCollection) {
      Alert.alert("Choose a Collection Point", "Load the computed delivery options and select an available public Collection Point.");
      return null;
    }
    const location = buyerLocation();
    return location ? {
      mode: "collection",
      collectionPointId: selectedCollection.collectionPoint.id,
      location,
      ...(sortationPointId ? { sortationPointId } : {}),
    } : null;
  }

  async function loadOptions(includeHome: boolean): Promise<void> {
    if (!cartId) return;
    const location = buyerLocation();
    if (!location) return;
    const home = includeHome ? homeDestination() : null;
    if (includeHome && !home) return;
    setOptionsBusy(true);
    setOptionsProblem(null);
    try {
      const result = await getFulfillmentDeliveryOptions({
        cartId,
        location,
        ...(deliveryGroupId ? { deliveryGroupId } : {}),
        ...(home ? { home } : {}),
      });
      setOptions(result);
      const convergenceIds = [...new Set(result.options.flatMap((option) => option.sortationPoint ? [option.sortationPoint.id] : []))];
      const nextConvergence = convergenceIds.includes(sortationPointId) ? sortationPointId : convergenceIds[0] ?? "";
      setSortationPointId(nextConvergence);
      const nextCollection = result.options.find((option) => option.kind === "collection" &&
        (nextConvergence ? option.sortationPoint?.id === nextConvergence : !option.sortationPoint));
      setCollectionPointId(nextCollection?.kind === "collection" ? nextCollection.collectionPoint.id : "");
    } catch (error) {
      setOptionsProblem(`Could not load delivery estimates: ${message(error)}`);
    } finally {
      setOptionsBusy(false);
    }
  }

  const requestQuote = async (): Promise<BuyerCheckoutQuote | null> => {
    if (!cartId) return null;
    const selectedDestination = destination();
    if (!selectedDestination) return null;
    setQuoteBusy(true);
    setQuoteProblem(null);
    setCheckoutProblem(null);
    try {
      const result = await createFulfillmentQuote({ cartId, destination: selectedDestination, ...(deliveryGroupId ? { deliveryGroupId } : {}) });
      await AsyncStorage.setItem(quoteStorageKey(cartId), JSON.stringify({ destination: selectedDestination, quote: result }));
      setQuote(result);
      return result;
    } catch (error) {
      setQuote(null);
      setQuoteProblem(`Could not reserve this Delivery Quote: ${message(error)} No payment was started.`);
      return null;
    } finally {
      setQuoteBusy(false);
    }
  };

  /** Provider success alone never creates a hold or authorizes checkout. */
  const confirmAttempt = async (attempt: PaymentAttempt, transactionId?: string) => {
    if (!cartId) return null;
    setBusy(true);
    setPaymentProblem(null);
    try {
      const hold = await confirmCharge({
        txRef: attempt.txRef,
        ...(transactionId ? { transactionId } : {}),
        expectedAmountKobo: attempt.amountKobo,
        cartId,
      });
      const confirmed = { ...attempt, stage: "held" as const, holdAmountKobo: hold.amountKobo };
      await saveAttempt(confirmed);
      return hold;
    } catch (error) {
      if (error instanceof ApiError && (error.code === "charge-not-found" || error.code === "charge-not-successful")) {
        await saveAttempt({ ...attempt, stage: "ready" });
        setPaymentProblem("The provider has not completed this charge. You can retry the same payment reference safely.");
      } else {
        await saveAttempt({ ...attempt, stage: "confirmation-unknown" });
        setPaymentProblem(`Payment could not be confirmed: ${message(error)} Retry confirmation before starting another payment.`);
      }
      return null;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!paymentsConfigured || !cartId || paymentLoading) return;
    const attempt = attempts.find((candidate) =>
      (candidate.stage === "provider-open" || candidate.stage === "confirmation-unknown") && !recoveryStarted.current.has(candidate.txRef));
    if (!attempt) return;
    recoveryStarted.current.add(attempt.txRef);
    void confirmAttempt(attempt);
  }, [payment?.updatedAt, paymentLoading, cartId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!paymentsConfigured || !cartId || !quote || paymentLoading || busy || outstandingKobo <= 0) return;
    if (activeAttempt) {
      if (activeAttempt.stage === "ready" && activeAttempt.amountKobo !== outstandingKobo) {
        void saveAttempt({ ...activeAttempt, amountKobo: outstandingKobo }).catch((error: unknown) => setPaymentProblem(message(error)));
      }
      return;
    }
    void saveAttempt({ txRef: newTxRef(cartId), amountKobo: outstandingKobo, stage: "ready" })
      .catch((error: unknown) => setPaymentProblem(message(error)));
  }, [quote?.quoteId, outstandingKobo, activeAttempt?.txRef, activeAttempt?.stage, activeAttempt?.amountKobo, paymentLoading, busy, cartId]); // eslint-disable-line react-hooks/exhaustive-deps

  const finishCheckout = async (refs = heldRefs) => {
    if (!cartId || !quote || refs.length === 0 || new Set(refs).size !== refs.length) return;
    setBusy(true);
    setCheckoutProblem(null);
    setPaymentProblem(null);
    try {
      const result = await checkoutFulfillment({ cartId, quoteId: quote.quoteId, paymentRefs: refs });
      if (result.deliveryGroupId !== quote.deliveryGroupId || result.goodsKobo !== quote.goodsKobo ||
          result.deliveryKobo !== quote.deliveryKobo || result.totalKobo !== quote.totalKobo) {
        throw new ApiError(502, "invalid-fulfillment-response", "Checkout confirmation does not match the reserved quote and Delivery Group.");
      }
      await recordDeliveryGroupContinuation(buyerId, { deliveryGroupId: result.deliveryGroupId, marketId: cart.data!.market });
      await clearPayment().catch(() => undefined);
      await AsyncStorage.removeItem(quoteStorageKey(cartId)).catch(() => undefined);
      router.replace({ pathname: "/buyer/fulfillment" as never, params: { groupId: result.deliveryGroupId } });
    } catch (error) {
      if (error instanceof ApiError && error.code === "payment-hold-insufficient") {
        const shortfall = typeof error.details.shortfallKobo === "number" ? error.details.shortfallKobo : outstandingKobo;
        setPaymentProblem(`The confirmed holds are ${money(shortfall)} short. Pay only that top-up; existing holds will be reused.`);
      } else if (error instanceof ApiError && (error.code === "quote-expired" || error.code === "quote-mismatch")) {
        setQuote(null);
        await AsyncStorage.removeItem(quoteStorageKey(cartId)).catch(() => undefined);
        setCheckoutProblem(`Checkout needs a fresh quote: ${message(error)} Your confirmed payment holds are preserved.`);
        if (kind === "collection") void loadOptions(false);
      } else if (checkoutOutcomeUnknown(error)) {
        setCheckoutProblem(`Checkout outcome is unconfirmed: ${message(error)} Retry with this same quote and the same confirmed payment references. Do not start another payment.`);
      } else {
        setCheckoutProblem(`Checkout refused: ${message(error)} Your confirmed payment is preserved for retry.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const onPaid = async ({ txRef, transactionId }: { txRef: string; transactionId?: string }) => {
    if (!activeAttempt || activeAttempt.txRef !== txRef) {
      setPaymentProblem("The provider returned an unexpected reference. No checkout was attempted; retry confirmation.");
      return;
    }
    const hold = await confirmAttempt(activeAttempt, transactionId);
    if (hold) await finishCheckout([...heldRefs, hold.txRef]);
  };

  const beforeLaunch = async (): Promise<boolean> => {
    if (!activeAttempt || !quote) return false;
    await saveAttempt({ ...activeAttempt, stage: "provider-open" });
    return true;
  };

  const onCancel = () => {
    if (activeAttempt) void saveAttempt({ ...activeAttempt, stage: "ready" });
    setPaymentProblem("Payment cancelled — your cart and any previously confirmed holds are intact.");
  };

  if (cart.error) {
    return <Page title="Checkout"><Card><Text style={s.body}>Could not load your cart: {cart.error}</Text><Button title="Retry" onPress={cart.refresh} /></Card></Page>;
  }

  return (
    <Page title="Checkout">
      {!requestedDeliveryGroupId && continuation && cart.data && cart.data.market !== continuation.marketId ? <Section title="Previous delivery">
        <OptionGroup
          value={combinePrevious ? "combine" : "separate"}
          options={[
            { value: "combine", label: "Combine with my previous Market delivery" },
            { value: "separate", label: "Create a separate delivery" },
          ]}
          onChange={(value) => {
            setCombinePrevious(value === "combine");
            setOptions(null);
            invalidateQuote();
          }}
        />
      </Section> : null}
      <Section title="Delivery">
        {convergenceOptions.length > 0 ? <ComboBox
          value={sortationPointId}
          options={convergenceOptions.map((option) => ({ value: option.id, label: option.name }))}
          placeholder="Choose Sortation convergence"
          onChange={(value) => { setSortationPointId(value); setCollectionPointId(""); invalidateQuote(); }}
          disabled={busy}
        /> : null}
        <OptionGroup
          value={kind}
          options={[{ value: "collection", label: "Collection Point" }, { value: "home", label: "Home delivery" }]}
          onChange={(value) => { setKind(value); invalidateQuote(); }}
          disabled={busy}
        />
        {kind === "collection" ? (
          <>
            {collectionOptions.length > 0 ? <ComboBox
              value={collectionPointId}
              options={collectionOptions.map((option) => ({ value: option.collectionPoint.id, label: option.collectionPoint.name }))}
              placeholder="Choose a Collection Point"
              onChange={(value) => { setCollectionPointId(value); invalidateQuote(); }}
              disabled={busy}
            /> : <Text style={s.muted}>{optionsBusy || recoveryLoading ? "Loading Collection Points…" : "No Collection Point estimates loaded."}</Text>}
            {!optionsBusy && collectionOptions.length === 0 ? <Button title="Load collection estimates" secondary onPress={() => void loadOptions(false)} /> : null}
            {selectedCollection ? <Card>
              <Text style={{ color: colors.ink, fontWeight: "800" }}>{selectedCollection.collectionPoint.name}</Text>
              <KeyValue label="Approximate location" value={`${selectedCollection.collectionPoint.location.latitude.toFixed(3)}, ${selectedCollection.collectionPoint.location.longitude.toFixed(3)}`} />
              <Text style={s.muted}>Collection hours</Text>
              <Text style={s.body}>{hoursText(selectedCollection.collectionPoint.collectionHours)}</Text>
              {selectedCollection.collectionPoint.instructions ? <Text style={s.body}>{selectedCollection.collectionPoint.instructions}</Text> : null}
            </Card> : null}
          </>
        ) : (
          <>
            <Label>Home address</Label>
            <Field value={address} onChangeText={(value) => changeHomeField(setAddress, value)} placeholder="Street address" editable={!busy} />
            <Label>Plus Code (optional)</Label>
            <Field value={plusCode} onChangeText={(value) => changeHomeField(setPlusCode, value)} autoCapitalize="characters" placeholder="Open Location Code" editable={!busy} />
            <Label>Delivery instructions (optional)</Label>
            <Field value={instructions} onChangeText={(value) => changeHomeField(setInstructions, value)} placeholder="Landmark or access instructions" editable={!busy} />
            <Button title={optionsBusy ? "Loading estimate…" : "Load home estimate"} secondary disabled={optionsBusy || busy} onPress={() => void loadOptions(true)} />
          </>
        )}
        <Label>Your latitude</Label>
        <Field value={latitude} onChangeText={(value) => { setLatitude(value); setOptions(null); invalidateQuote(); }} placeholder="6.5244" editable={!busy} />
        <Label>Your longitude</Label>
        <Field value={longitude} onChangeText={(value) => { setLongitude(value); setOptions(null); invalidateQuote(); }} placeholder="3.3792" editable={!busy} />
        {optionsProblem ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{optionsProblem}</Text><Button title="Retry estimates" secondary onPress={() => void loadOptions(kind === "home")} /></Card> : null}
      </Section>

      <Section title="Final Handoff">
        <Card><Text style={s.body}>Final Handoff is to you, the Buyer.</Text></Card>
      </Section>

      {paymentProblem ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{paymentProblem}</Text>{activeAttempt?.stage === "confirmation-unknown" ? <Button title={busy ? "Confirming…" : "Retry payment confirmation"} disabled={busy} onPress={() => void confirmAttempt(activeAttempt)} /> : null}</Card> : null}
      {checkoutProblem ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{checkoutProblem}</Text></Card> : null}
      {quoteProblem ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{quoteProblem}</Text></Card> : null}

      {summary ? <Card>
        <Text style={{ color: colors.ink, fontWeight: "800" }}>{quote ? "Reserved checkout quote" : "Delivery estimate — quote required"}</Text>
        <View style={s.divider} />
        <KeyValue label="Products" value={money(summary.goodsKobo)} />
        <KeyValue label="Delivery" value={money(summary.deliveryKobo)} />
        <KeyValue label="Total" value={money(summary.totalKobo)} strong />
        {"etaRange" in summary && summary.etaRange ? <KeyValue label="Estimated arrival" value={`${new Date(summary.etaRange.earliestAt).toLocaleString()} – ${new Date(summary.etaRange.latestAt).toLocaleString()}`} /> : null}
        {heldKobo > 0 ? <KeyValue label="Confirmed holds" value={money(heldKobo)} /> : null}
      </Card> : null}

      {!cartId || !cart.data ? <Card><Text style={s.body}>{cartId ? "Loading Cart…" : "Cart empty"}</Text>{cartId ? <Button title="Retry" secondary onPress={cart.refresh} /> : null}</Card> : null}
      {!paymentsConfigured ? <Card><Text style={s.body}>Payments are not configured. Checkout requires a server-confirmed payment hold.</Text></Card> : null}

      {paymentsConfigured && cartId && cart.data && !quote ? <Button
        title={quoteBusy ? "Reserving quote…" : heldRefs.length > 0 ? "Reserve a fresh quote" : "Reserve checkout quote"}
        disabled={quoteBusy || busy || paymentLoading || recoveryLoading}
        onPress={() => void requestQuote()}
      /> : null}

      {paymentsConfigured && quote && outstandingKobo > 0 && activeAttempt ? <FlutterwavePayButton
        amountKobo={activeAttempt.amountKobo}
        txRef={activeAttempt.txRef}
        cartId={quote.cartId}
        buyerId={buyerId}
        title={busy ? "Confirming payment…" : `${heldRefs.length > 0 ? "Top up" : "Pay"} ${money(activeAttempt.amountKobo)}`}
        disabled={busy || quoteBusy || activeAttempt.stage !== "ready"}
        beforeLaunch={beforeLaunch}
        onSuccess={(result) => void onPaid(result)}
        onCancel={onCancel}
        onError={(problem) => {
          if (activeAttempt) void saveAttempt({ ...activeAttempt, stage: "confirmation-unknown" });
          setPaymentProblem(`Payment start is unconfirmed: ${problem} Retry confirmation before another payment.`);
        }}
      /> : null}

      {paymentsConfigured && quote && outstandingKobo === 0 && heldRefs.length > 0 ? <Button
        title={busy ? "Confirming…" : checkoutProblem ? "Retry checkout with same quote" : "Complete checkout"}
        disabled={busy || quoteBusy}
        onPress={() => void finishCheckout()}
      /> : null}
    </Page>
  );
}
