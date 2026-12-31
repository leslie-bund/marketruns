import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { Alert, Pressable, Text, View } from "react-native";
import { CONSUMER_POLICY_VERSION } from "@market-runs/proto";
import {
  joinMarket,
  listMarkets,
  setActiveMarket,
  useActiveMarket,
  useActiveParticipant,
  useAuthSession,
  usePoll,
} from "../src/api";
import { Button, Card, Page, Pill, Section, colors, s } from "../src/ui";

/**
 * The zone list (GLOSSARY: Market — named zones, never geohash cells,
 * ADR-0001). Every role joins markets here; the active market drives every
 * scoped read and command on the device. Sellers create a store per market
 * after joining.
 */
export default function Markets() {
  const markets = usePoll(listMarkets, 15000);
  const active = useActiveMarket();
  const { participant } = useActiveParticipant();
  const { session } = useAuthSession();
  const { role } = useLocalSearchParams<{ role?: "buyer" | "seller" | "runner" }>();
  const [busy, setBusy] = useState<string | null>(null);
  const destination = role === "seller" ? "/seller" : role === "runner" ? "/runner" : "/buyer";
  const finish = () => role ? router.replace(destination) : router.back();
  const kycEligible = participant?.kycStatus === "verified" || participant?.kycStatus === "preverified";
  const policyAccepted = participant?.consumerPolicyVersion === CONSUMER_POLICY_VERSION && Boolean(participant.consumerPolicyAcceptedAt);

  const join = async (marketId: string) => {
    if (!participant) {
      Alert.alert("Onboard first", "Join a market after identity verification.", [
        { text: "Get started", onPress: () => router.push("/onboarding") },
        { text: "Cancel", style: "cancel" },
      ]);
      return;
    }
    if (!session || !kycEligible || !policyAccepted || (role && role !== participant.role)) {
      Alert.alert("Account review required", "Sign in, verify your identity and acknowledge the current consumer policy before joining a market.");
      return;
    }
    setBusy(marketId);
    try {
      await joinMarket(marketId);
      await setActiveMarket(marketId);
      finish();
    } catch (error) {
      Alert.alert("Could not join", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Page eyebrow="MARKETPLACE" title="Markets">
      <Section title={role ? `Choose a market for ${role}` : "Available markets"}>
        {(markets.data ?? []).map((market) => {
          const joined = participant?.markets.includes(market.id) ?? false;
          const isActive = active === market.id;
          const roleMatches = !role || !participant || role === participant.role;
          const canEnter = !role || !participant || (joined && roleMatches && Boolean(session) && kycEligible && policyAccepted);
          return (
            <Pressable key={market.id} onPress={async () => { if (!canEnter) return; await setActiveMarket(market.id); finish(); }}>
              <Card style={isActive ? { borderColor: colors.green, borderWidth: 2 } : undefined}>
                <View style={s.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.ink, fontWeight: "800", fontSize: 17 }}>{market.name}</Text>
                    <Text style={s.muted}>{market.opensAt}–{market.closesAt} · {joined ? "Member" : "Not joined"}</Text>
                  </View>
                  {isActive ? <Pill active>ACTIVE</Pill> : null}
                  {joined ? <Pill active>JOINED</Pill> : null}
                </View>
                <Pill active={market.onlineSellers > 0}>{market.onlineSellers} seller{market.onlineSellers === 1 ? "" : "s"} online now</Pill>
                {!joined && roleMatches ? <Button title={busy === market.id ? "Joining…" : "Join this market"} secondary onPress={() => join(market.id)} /> : null}
              </Card>
            </Pressable>
          );
        })}
        {markets.data === null && !markets.error ? <Card><Text style={s.muted}>Loading markets…</Text></Card> : null}
        {markets.error ? <Card><Text style={s.body}>Could not load markets: {markets.error}</Text><Button title="Retry" onPress={markets.refresh} /></Card> : null}
      </Section>
    </Page>
  );
}
