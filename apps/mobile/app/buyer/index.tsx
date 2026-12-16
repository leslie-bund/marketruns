import { Link } from "expo-router";
import { Text, View } from "react-native";
import { listMarkets, useActiveMarket, usePoll } from "../../src/api";
import { useMyIntents } from "../../src/features/buyer";
import { Button, Card, KeyValue, Page, Pill, Section, colors, money, s } from "../../src/ui";

export default function BuyerHome() {
  const intents = useMyIntents();
  const market = useActiveMarket();
  const registry = usePoll(listMarkets, 15000);
  const registryEntry = registry.data?.find((entry) => entry.id === market);
  const open = intents.data?.filter((intent) => intent.status === "open") ?? [];

  return (
    <Page title="Errands">
      <Card>
        <KeyValue label="Market" value={market} />
        <KeyValue
          label="Seller availability"
          value={intents.error ? "Unavailable" : registryEntry ? `${registryEntry.onlineSellers} seller${registryEntry.onlineSellers === 1 ? "" : "s"} available` : "Checking…"}
        />
        {intents.error ? <Text style={s.body}>Could not load Intents: {intents.error}</Text> : null}
        <Link href="/buyer/post" asChild><Button title="Post an Intent" /></Link>
        <Link href={"/buyer/fulfillment" as never} asChild><Button title="Delivery Group status" secondary /></Link>
      </Card>

      <Section title="Open Intents" action={<Link href="/buyer/post"><Text style={{ color: colors.green, fontWeight: "700" }}>New</Text></Link>}>
        {open.length === 0 ? <Card><Text style={s.muted}>No open Intents.</Text></Card> : null}
        {open.map((intent) => (
          <Card key={intent.id}>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "800" }}>{intent.quantity} {intent.unit} {intent.shopItem}</Text>
                <Text style={s.muted}>{money(intent.priceBand.minKobo)}–{money(intent.priceBand.maxKobo)}</Text>
              </View>
              <Pill active>{intent.status}</Pill>
            </View>
          </Card>
        ))}
      </Section>
    </Page>
  );
}
