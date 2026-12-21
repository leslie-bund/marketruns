import { useEffect, useState } from "react";
import { Link } from "expo-router";
import { Image, Text, View } from "react-native";
import { getOwnedStore, intentCaptureUrl, participantHeaders, sessionHeaders, setActiveStore, useActiveMarket, useActiveParticipant, useActiveStore } from "../../src/api";
import { PayoutAccountCard, useOpenIntents } from "../../src/features/seller";
import { ProductVideo } from "../../src/features/product-video";
import { Button, Card, KeyValue, Page, Section, colors, money, s } from "../../src/ui";

export default function SellerHome() {
  const { store, loading } = useActiveStore();
  const { participant } = useActiveParticipant();
  const market = useActiveMarket();
  const intents = useOpenIntents(store?.shopItemRecords.filter((item) => item.active).map((item) => item.dictionaryId) ?? null, store?.id);
  const open = intents.data?.filter((intent) => intent.status === "open") ?? [];
  const sellerSuspended = participant?.capabilities?.find((capability) => capability.capability === "seller")?.suspendedAt != null;
  const [recovering, setRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  useEffect(() => {
    if (loading || store || !participant) return;
    let active = true;
    setRecovering(true);
    setRecoveryError(null);
    void getOwnedStore()
      .then(async (owned) => { if (owned) await setActiveStore(owned); })
      .catch((error) => { if (active) setRecoveryError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (active) setRecovering(false); });
    return () => { active = false; };
  }, [loading, store, participant?.id, market, recoveryAttempt]);

  if (!loading && recovering && store === null) {
    return <Page title="Store"><Card><Text style={s.body}>Loading Store…</Text></Card></Page>;
  }

  if (!loading && !recovering && store === null) {
    return (
      <Page title="Create Store">
        <Card><KeyValue label="Market" value={market} /></Card>
        {recoveryError ? <Card><Text style={s.body}>Store recovery failed: {recoveryError}</Text><Button title="Retry recovery" secondary onPress={() => setRecoveryAttempt((value) => value + 1)} /></Card> : null}
        <Link href="/seller/join" asChild><Button title={`Join ${market}`} /></Link>
      </Page>
    );
  }

  if (sellerSuspended) {
    return <Page title="Seller suspended"><Card><Text style={s.body}>Seller work is suspended across your Stores. Your other capabilities are independent.</Text></Card><Link href={"/capabilities" as never} asChild><Button title="Manage capabilities" /></Link></Page>;
  }

  return (
    <Page title={store?.name ?? "Store"}>
      <Card>
        <KeyValue label="Market" value={market} />
        <KeyValue label="Pickup Location" value={store?.exchangePoint ?? ""} />
        <KeyValue
          label="New Intent availability"
          value={intents.presenceError || intents.error ? "Unavailable" : "Enabled"}
        />
        {intents.presenceError ? <Text style={s.body}>Presence unavailable: {intents.presenceError}</Text> : intents.error ? <Text style={s.body}>Could not load Intents: {intents.error}</Text> : null}
      </Card>

      <Link href={"/seller/store" as never} asChild><Button title="Manage Store" secondary /></Link>

      <Section title="Matching Intents">
        {open.length === 0 ? <Card><Text style={s.muted}>No matching Intents.</Text></Card> : null}
        {open.map((intent) => (
          <Card key={intent.id}>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontWeight: "800", fontSize: 16 }}>{intent.quantity} {intent.unit} {intent.shopItem}</Text>
                <Text style={s.muted}>Buyer Price Band · {money(intent.priceBand.minKobo)}–{money(intent.priceBand.maxKobo)}</Text>
              </View>
            </View>
            {intent.note ? <Text style={s.body}>{intent.note}</Text> : null}
            {intent.photoCaptureRef ? <View style={{ height: 180, overflow: "hidden", borderRadius: 14 }}><Image source={{ uri: intentCaptureUrl(intent.market, intent.id), headers: { ...sessionHeaders(), ...participantHeaders() } }} style={{ flex: 1 }} resizeMode="cover" /></View> : null}
            {intent.videoCaptureRef ? <ProductVideo uri={intentCaptureUrl(intent.market, intent.id, "video")} /> : null}
            <Link
              href={{ pathname: "/seller/respond", params: { intentId: intent.id, shopItem: intent.shopItem, quantity: String(intent.quantity), unit: intent.unit } }}
              asChild
            >
              <Button title="Respond with Product" />
            </Link>
          </Card>
        ))}
      </Section>

      {participant ? <Section title="Payouts"><PayoutAccountCard participantId={participant.id} /></Section> : null}
    </Page>
  );
}
