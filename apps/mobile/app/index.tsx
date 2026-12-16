import { Link, router } from "expo-router";
import { useEffect, useState } from "react";
import { Alert, Text, View, Pressable} from "react-native";
import { CONSUMER_POLICY_VERSION } from "@market-runs/proto";
import {
  authenticateDeviceKey,
  EDGE_URL,
  getParticipant,
  setActiveParticipant,
  signOut,
  useActiveMarket,
  useActiveParticipant,
  useAuthSession,
  useDeviceCredential,
  useNotificationSummary,
} from "../src/api";
import { usePoll } from "../src/api";
import { Button, Card, Page, Pill, Section, colors, s } from "../src/ui";
import { stopRunnerPresence } from "../src/features/runner/presence";

const roles = [
  { name: "Buyer", role: "buyer" as const, icon: "🧺" },
  { name: "Seller", role: "seller" as const, icon: "🏪" },
  { name: "Runner", role: "runner" as const, icon: "🛵" },
];

export default function Launch() {
  const { participant, loading } = useActiveParticipant();
  const { session, loading: sessionLoading } = useAuthSession();
  const { credential } = useDeviceCredential();
  const notifications = useNotificationSummary();
  const [signingIn, setSigningIn] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const market = useActiveMarket();
  const health = usePoll(async () => {
    const response = await fetch(`${EDGE_URL}/healthz`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as { service: string };
  }, 5000);
  const kycEligible = participant?.kycStatus === "verified" || participant?.kycStatus === "preverified";
  const verificationLabel = participant?.kycStatus === "verified" ? "IDENTITY VERIFIED" :
    participant?.kycStatus === "preverified" ? "PREVERIFIED · STAGING" :
    participant?.kycStatus === "pending" ? "KYC PENDING" : "KYC NOT VERIFIED";
  const policyAccepted = participant?.consumerPolicyVersion === CONSUMER_POLICY_VERSION && Boolean(participant.consumerPolicyAcceptedAt);
  const transactionReady = Boolean(participant && session && kycEligible && policyAccepted);
  const visibleRoles = participant ? roles.filter((role) => role.role === participant.role) : roles;

  useEffect(() => {
    if (!participant || !session) return;
    let active = true;
    void getParticipant(participant.id).then((fresh) => {
      if (active && fresh) void setActiveParticipant(fresh);
    });
    return () => { active = false; };
  }, [participant?.id, session?.token]); // eslint-disable-line react-hooks/exhaustive-deps

  /** One-tap sign-in with the SecureStore device key (no camera needed). */
  const deviceKeySignIn = async () => {
    if (!participant) return;
    setSigningIn(true);
    try {
      await authenticateDeviceKey(participant.id);
    } catch (error) {
      Alert.alert("Device key failed", error instanceof Error ? error.message : String(error));
    } finally {
      setSigningIn(false);
    }
  };

  const signOutAccount = async () => {
    setSigningOut(true);
    try {
      await stopRunnerPresence();
      await signOut();
      router.replace("/");
    } catch (error) {
      Alert.alert("Sign out failed", error instanceof Error ? error.message : String(error));
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <Page eyebrow={`Market Runs · ${market}`} title="Market Runs">
      {!loading && !sessionLoading ? <View testID="auth-loaded" style={{ width: 1, height: 1 }} /> : null}
      <Card style={{ backgroundColor: colors.ink, borderColor: colors.ink, padding: 22 }}>
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Pill active>{market.toUpperCase()} · LAGOS</Pill>
          <Pill active={!health.error}>{health.data ? "● LIVE" : health.error ? "● OFFLINE" : "…"}</Pill>
          {participant ? <Pill active={kycEligible}>{verificationLabel}</Pill> : null}
        </View>
        {participant ? <Text style={{ color: "#fff", fontSize: 23, fontWeight: "800", lineHeight: 30, marginTop: 10 }}>Welcome back,{"\n"}{participant.displayName}.</Text> : null}
        <Text style={{ color: "#D3DDD5", fontSize: 13, lineHeight: 20 }}>
          {participant
            ? `${participant.role} · ${participant.markets.join(", ")}`
            : "BVN/NIN verification and facial capture are required before transacting."}
        </Text>
        {health.error ? (
          <Text style={{ color: "#F2B8A0", fontSize: 12 }}>
            Edge unreachable at {EDGE_URL} — start it with `infra/dev-servers.sh` (or set EXPO_PUBLIC_EDGE_URL).
          </Text>
        ) : null}
      </Card>

      {!loading && !participant ? (
        <>
          <Link href={{ pathname: "/signin", params: { mode: "sign-up", onboarding: "1" } } as never} asChild><Button title="Get started — create your account" /></Link>
          <Link href="/signin" asChild><Button title="Sign in with email or face" secondary /></Link>
          <Pressable onPress={() => router.push("/device-reset")} style={{ alignSelf: "center", paddingVertical: 6 }}>
            <Text style={{ color: colors.muted, fontSize: 12, textDecorationLine: "underline" }}>Recover existing account</Text>
          </Pressable>
        </>
      ) : null}

      {participant?.kycStatus === "pending" ? (
        <Card style={{ borderColor: colors.orange, borderWidth: 2 }}>
          <Pill active>VERIFICATION PENDING</Pill>
          <Text style={s.body}>Your participant is saved. Re-enter the same document to continue its narrow initial document-and-face enrollment. You cannot transact until signed verification completes.</Text>
          <Button title="Resume identity verification" onPress={() => router.push({ pathname: "/onboarding/kyc", params: { role: participant.role, displayName: participant.displayName, market: participant.markets[0] ?? market } })} />
          <Button title="Already completed face enrollment? Sign in" secondary onPress={() => router.push("/signin")} />
        </Card>
      ) : null}

      {/* Signed-out participant: the cache survived but there's no live session
          (first launch after onboard, expiry, or a server-side 401). */}
      {!loading && !sessionLoading && participant && participant.kycStatus !== "pending" && !session ? (
        <Card style={{ borderColor: colors.green, borderWidth: 2 }}>
          <Pill active>SIGNED OUT</Pill>
          <Text style={{ color: colors.ink, fontSize: 17, fontWeight: "800" }}>Welcome back, {participant.displayName}.</Text>
          <Button title="Sign in with face" onPress={() => router.push("/signin")} />
          <Button title="Sign in with email" secondary onPress={() => router.push({ pathname: "/signin", params: { mode: "sign-in" } })} />
          {credential?.participantId === participant.id ? (
            <Button title={signingIn ? "Signing in…" : "Use this device's key instead"} secondary onPress={deviceKeySignIn} />
          ) : null}
          <Pressable onPress={() => router.push("/device-reset")} style={{ alignSelf: "center", paddingVertical: 4 }}>
            <Text style={{ color: colors.muted, fontSize: 11, textDecorationLine: "underline" }}>Lost access? Request a device reset</Text>
          </Pressable>
        </Card>
      ) : null}

      {transactionReady ? <Pill active>✓ SIGNED IN</Pill> : null}

      <Section title="Consumer rights">
        {participant && session && !policyAccepted ? <Card style={{ borderColor: colors.orange }}>
          <Text style={s.body}>Review and acknowledge the current consumer and refund policy before transacting.</Text>
        </Card> : null}
        <Button title="Consumer, returns and refund policy" secondary onPress={() => router.push("/consumer-policy" as never)} />
      </Section>

      {participant && session ? (
        <Section title="Account">
          <Button title="Manage capabilities" onPress={() => router.push("/capabilities" as never)} />
          <Button title={signingOut ? "Signing out…" : "Sign out"} secondary disabled={signingOut} onPress={() => void signOutAccount()} />
        </Section>
      ) : null}

      {transactionReady ? (
        <Pressable onPress={() => router.push("/notifications" as never)}>
          <Card>
            <View style={s.row}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: colors.ink, fontSize: 16, fontWeight: "800" }}>Notifications</Text>
                <Text style={s.muted}>{notifications.error ? "Reconnect to refresh activity" : notifications.unread > 0 ? `${notifications.unread} unread update${notifications.unread === 1 ? "" : "s"}` : "You're all caught up"}</Text>
              </View>
              {notifications.unread > 0 ? <Pill active>{notifications.unread}</Pill> : null}
              <Text style={{ color: colors.green }}>→</Text>
            </View>
          </Card>
        </Pressable>
      ) : null}

      {transactionReady ? <>
        <Section title="Continue as">
          <View style={{ gap: 12 }}>
            {visibleRoles.map((role) => (
              <Pressable
                key={role.name}
                accessibilityRole="link"
                accessibilityLabel={`Open ${role.name}`}
                onPress={() => router.push({ pathname: "/markets", params: { role: role.role } })}
              >
                <Card style={participant?.role === role.role ? { borderColor: colors.green, borderWidth: 2 } : undefined}>
                  <View style={s.row}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, flex: 1 }}>
                      <Text style={{ fontSize: 26 }}>{role.icon}</Text>
                      <Text style={{ color: colors.ink, fontSize: 17, fontWeight: "800", flex: 1 }}>{role.name}</Text>
                    </View>
                    {participant?.role === role.role ? <Pill active>YOU</Pill> : null}
                    <Text style={{ color: colors.green, fontSize: 22 }}>›</Text>
                  </View>
                </Card>
              </Pressable>
            ))}
          </View>
        </Section>

        <Pressable onPress={() => router.push("/markets")}>
          <Card>
            <View style={s.row}>
              <View style={{ flex: 1 }}><Text style={{ color: colors.ink, fontSize: 16, fontWeight: "800" }}>Markets</Text></View>
              <Text style={{ color: colors.green }}>→</Text>
            </View>
          </Card>
        </Pressable>
      </> : null}
    </Page>
  );
}
