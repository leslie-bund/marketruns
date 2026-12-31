import { useEffect, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { listMarkets, usePoll } from "../../src/api";
import { Button, Card, Field, Label, Page, Pill, Section, colors } from "../../src/ui";

/**
 * Onboarding step 2: display name + the market you trade in (GLOSSARY:
 * Market — a named zone locals recognize). The zone list comes from the
 * edge's markets index.
 */
export default function OnboardingProfile() {
  const { role, participantId } = useLocalSearchParams<{ role: string; participantId?: string }>();
  const markets = usePoll(listMarkets, 30000);
  const [name, setName] = useState("");
  const [market, setMarket] = useState("");

  useEffect(() => {
    if (!market && markets.data?.[0]) setMarket(markets.data[0].id);
  }, [markets.data, market]);

  const proceed = () => {
    const registeredMarket = markets.data?.find((entry) => entry.id === market);
    if (!name.trim() || !registeredMarket) return;
    if (!participantId) {
      router.replace({ pathname: "/signin", params: { mode: "sign-up", onboarding: "1", role: role ?? "buyer" } });
      return;
    }
    router.push({
      pathname: "/onboarding/kyc",
      params: { role: role ?? "buyer", displayName: name.trim(), market: registeredMarket.id, ...(participantId ? { participantId } : {}) },
    });
  };

  return (
    <Page eyebrow={`ONBOARDING · ${(role ?? "").toUpperCase()}`} title="Your profile">
      <Section title="Profile">
        <Label>Display name</Label>
        <Field value={name} onChangeText={setName} placeholder="e.g. Amina" autoFocus />
      </Section>

      <Section title="Your market">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {(markets.data ?? []).map((entry) => (
            <Pressable key={entry.id} onPress={() => setMarket(entry.id)}>
              <Pill active={market === entry.id}>{entry.id}</Pill>
            </Pressable>
          ))}
        </View>
        {markets.data === null ? <Card><Text style={{ color: colors.muted }}>Loading markets…</Text></Card> : null}
      </Section>

      <Button title="Continue to verification" onPress={proceed} />
    </Page>
  );
}
