import { useState } from "react";
import { router } from "expo-router";
import { Alert, Clipboard, Share, Text, View } from "react-native";
import type { ParticipantCapability, ParticipantRole, RunnerReferralCode, TransportMode } from "@market-runs/proto";
import {
  activateCapability,
  clearSession,
  getSession,
  replaceAuthSession,
  setActiveParticipant,
  submitMobilityEvidence,
  submitMobilityRevalidation,
  switchCapability,
  useActiveMarket,
  useActiveParticipant,
  useAuthSession,
  usePoll,
  getCapabilityHistory,
  issueRunnerReferralCode,
  type CapabilitySelection,
} from "../src/api";
import { GovernanceEvidenceInput } from "../src/features/seller/governance-evidence";
import { Button, Card, Field, KeyValue, Label, OptionGroup, Page, Pill, Section, colors, s } from "../src/ui";

const roleNames: Record<ParticipantRole, string> = { buyer: "Buyer", seller: "Seller", runner: "Runner" };
const transportOptions = [
  { value: "walking", label: "Walking" },
  { value: "bicycle", label: "Bicycle" },
  { value: "motorcycle", label: "Motorcycle" },
  { value: "car", label: "Car" },
] as const;

export default function CapabilitiesScreen() {
  const { participant } = useActiveParticipant();
  const { session } = useAuthSession();
  const market = useActiveMarket();
  const history = usePoll(() => participant ? getCapabilityHistory(participant.id) : Promise.resolve(null), 15000);
  const [target, setTarget] = useState<ParticipantRole>(participant?.role ?? "buyer");
  const [runnerKind, setRunnerKind] = useState<"internal" | "gig">("gig");
  const [transportMode, setTransportMode] = useState<TransportMode>("walking");
  const [poolId, setPoolId] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [referrerRunnerId, setReferrerRunnerId] = useState("");
  const [runnerReferralCode, setRunnerReferralCode] = useState<RunnerReferralCode | null>(null);
  const [mobilityEvidence, setMobilityEvidence] = useState<string[]>([]);
  const [mobilitySubmission, setMobilitySubmission] = useState<"evidence" | "revalidation" | null>(null);
  const [busy, setBusy] = useState(false);

  if (!participant || !session) {
    return <Page title="Capabilities"><Card><Text style={s.body}>Sign in to manage capabilities.</Text></Card></Page>;
  }

  const capabilities = history.data?.capabilities ?? participant.capabilities ?? [{
    participantId: participant.id,
    capability: participant.role,
    admission: "admitted" as const,
    createdAt: participant.createdAt,
    updatedAt: participant.createdAt,
  }];
  const capabilityFor = (role: ParticipantRole): ParticipantCapability | undefined => capabilities.find((entry) => entry.capability === role);
  const targetCapability = capabilityFor(target);
  const targetActive = targetCapability?.admission === "admitted" && targetCapability.suspendedAt == null;
  const currentRunner = capabilityFor("runner");
  const canViewReferralCode = participant.kycStatus === "verified" && currentRunner?.runnerKind === "internal" && currentRunner.admission === "admitted" && currentRunner.suspendedAt == null;
  const crossSwitch = (participant.role === "seller" && target === "runner") || (participant.role === "runner" && target === "seller");
  const canInternalSwitch = currentRunner?.runnerKind === "internal" && currentRunner.admission === "admitted" && currentRunner.suspendedAt == null && targetActive;
  const mobility = history.data?.mobility;
  const mobilityKind = mobility?.status === "approved" || mobility?.status === "expired" ? "revalidation" as const : "evidence" as const;

  const adopt = async (result: CapabilitySelection) => {
    const hadSession = Boolean(getSession());
    await setActiveParticipant(result.participant);
    if (result.session) {
      try { await replaceAuthSession(result.session); }
      catch (error) { await clearSession(); throw error; }
    } else if (hadSession) {
      await clearSession();
      router.replace("/signin");
      return;
    }
    router.replace({ pathname: "/markets", params: { role: result.participant.role } });
  };

  const viewReferralCode = async () => {
    setBusy(true);
    try {
      setRunnerReferralCode(await issueRunnerReferralCode(market));
    } catch (error) {
      Alert.alert("Referral code unavailable", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const sameRoleUpdate = target === "runner" || (target === "seller" && (referralCode.trim().length > 0 || referrerRunnerId.trim().length > 0));
  const select = async () => {
    if ((target === participant.role && !sameRoleUpdate) || targetCapability?.suspendedAt != null || targetCapability?.admission === "rejected") return;
    if (target === "seller" && Boolean(referralCode.trim()) !== Boolean(referrerRunnerId.trim())) {
      Alert.alert("Complete the referral", "Enter both the Internal Runner referral code and referring Runner id, or leave both empty.");
      return;
    }
    if (crossSwitch && (!canInternalSwitch || !poolId.trim())) {
      Alert.alert("Internal Runner switching", "Both capabilities must be active and your approved Internal Runner Pool id is required. Gig Runners can activate Seller after opening Buyer.");
      return;
    }
    setBusy(true);
    try {
      const result = crossSwitch
        ? await switchCapability({ from: participant.role as "seller" | "runner", to: target as "seller" | "runner", marketId: market, internalRunnerPoolId: poolId.trim() })
        : await activateCapability({
            capability: target,
            marketId: market,
            ...(target === "runner" ? { runnerKind, transportMode, ...(runnerKind === "internal" && poolId.trim() ? { internalRunnerPoolId: poolId.trim() } : {}) } : {}),
            ...(target === "seller" && referralCode.trim() && referrerRunnerId.trim() ? { referralCode: referralCode.trim(), referrerRunnerId: referrerRunnerId.trim() } : {}),
          });
      await adopt(result);
    } catch (error) {
      Alert.alert("Capability not selected", error instanceof Error ? error.message : String(error));
      history.refresh();
    } finally {
      setBusy(false);
    }
  };

  const submitMobility = async () => {
    if (!mobility || !mobilitySubmission || mobilityEvidence.length === 0) return;
    setBusy(true);
    try {
      const input = { marketId: market, transportMode: mobility.transportMode, evidenceRefs: mobilityEvidence };
      if (mobilitySubmission === "revalidation") await submitMobilityRevalidation(input);
      else await submitMobilityEvidence(input);
      setMobilityEvidence([]);
      setMobilitySubmission(null);
      history.refresh();
      Alert.alert("Evidence submitted", "Mobility Verification is pending Ops review.");
    } catch (error) {
      Alert.alert("Mobility evidence not submitted", error instanceof Error ? error.message : String(error));
      history.refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page title="Capabilities">
      <Card>
        <KeyValue label="Participant" value={participant.displayName} />
        <Pill active={participant.kycStatus === "verified"}>{participant.kycStatus === "verified" ? "IDENTITY VERIFIED" : "IDENTITY NOT VERIFIED"}</Pill>
        {capabilities.map((capability) => (
          <View key={capability.capability} style={s.row}>
            <Text style={s.body}>{roleNames[capability.capability]}{capability.capability === "runner" && capability.runnerKind ? ` · ${capability.runnerKind === "internal" ? "Internal" : "Gig"}` : ""}</Text>
            <Pill active={capability.admission === "admitted" && capability.suspendedAt == null}>
              {capability.suspendedAt != null ? "SUSPENDED" : capability.admission.toUpperCase().replace("-", " ")}
            </Pill>
          </View>
        ))}
      </Card>

      <Section title="Open a capability">
        <OptionGroup value={target} options={(["buyer", "seller", "runner"] as const).map((value) => ({ value, label: roleNames[value] }))} onChange={setTarget} />
        {target === "runner" ? <>
          <Label>Runner admission</Label>
          <OptionGroup value={runnerKind} options={[{ value: "gig", label: "Gig" }, { value: "internal", label: "Internal" }]} onChange={setRunnerKind} />
          <Label>Transport</Label>
          <OptionGroup value={transportMode} options={transportOptions.slice(0, 2)} onChange={setTransportMode} />
          <OptionGroup value={transportMode} options={transportOptions.slice(2)} onChange={setTransportMode} />
          {runnerKind === "internal" || crossSwitch ? <><Label>Approved Internal Runner Pool id</Label><Field value={poolId} onChangeText={setPoolId} autoCapitalize="none" /></> : null}
        </> : null}
        {target === "seller" ? <>
          <Label>Internal Runner referral code (optional)</Label>
          <Field value={referralCode} onChangeText={setReferralCode} autoCapitalize="characters" />
          {referralCode.trim() ? <><Label>Referring Runner id</Label><Field value={referrerRunnerId} onChangeText={setReferrerRunnerId} autoCapitalize="none" /></> : null}
        </> : null}
        {crossSwitch && !canInternalSwitch ? <Text style={s.body}>Seller ↔ Runner switching is limited to active Internal Runners with both capabilities admitted. Open Buyer first for independent activation.</Text> : null}
        <Button
          title={busy ? "Selecting…" : target === participant.role && !sameRoleUpdate ? `${roleNames[target]} selected` : target === participant.role && target === "seller" ? "Save referral" : target === participant.role && target === "runner" ? "Update Runner" : targetCapability?.suspendedAt != null ? `${roleNames[target]} suspended` : `Open ${roleNames[target]}`}
          disabled={busy || (target === participant.role && !sameRoleUpdate) || targetCapability?.suspendedAt != null || targetCapability?.admission === "rejected" || (crossSwitch && !canInternalSwitch)}
          onPress={() => void select()}
        />
      </Section>

      {canViewReferralCode ? <Section title="Runner Referral Code">
        {runnerReferralCode ? <>
          <KeyValue label="Code" value={runnerReferralCode.code} strong />
          <Button title="Copy code" secondary onPress={() => { Clipboard.setString(runnerReferralCode.code); Alert.alert("Copied"); }} />
          <Button title="Share code" secondary onPress={() => void Share.share({ message: runnerReferralCode.code }).catch((error) => Alert.alert("Share unavailable", error instanceof Error ? error.message : String(error)))} />
        </> : <Button title={busy ? "Loading…" : "View code"} disabled={busy} onPress={() => void viewReferralCode()} />}
      </Section> : null}

      {target === "runner" || participant.role === "runner" ? <Section title="Mobility Verification">
        {mobility ? <Card>
          <KeyValue label="Transport" value={mobility.transportMode} />
          <KeyValue label="Status" value={mobility.status.replace("-", " ")} />
          {mobility.revalidationDueAt ? <KeyValue label="Revalidation due" value={new Date(mobility.revalidationDueAt).toLocaleDateString()} /> : null}
          {mobility.status !== "not-required" && mobility.status !== "approved" ? <Text style={s.body}>New work requires Ops approval. Evidence submission and revalidation both remain pending review.</Text> : null}
        </Card> : <Card><Text style={s.muted}>Select a transport mode to establish its Mobility Verification requirement.</Text></Card>}
        {mobility && mobility.status !== "not-required" ? <>
          <Button
            title={mobilityKind === "revalidation" ? "Submit revalidation evidence" : "Submit Mobility evidence"}
            secondary
            disabled={busy}
            onPress={() => setMobilitySubmission((current) => current === mobilityKind ? null : mobilityKind)}
          />
          {mobilitySubmission ? <>
            <GovernanceEvidenceInput refs={mobilityEvidence} onChange={setMobilityEvidence} />
            <Button title={busy ? "Submitting…" : "Submit for Ops review"} disabled={busy || mobilityEvidence.length === 0} onPress={() => void submitMobility()} />
          </> : null}
        </> : null}
        {history.error ? <Text style={{ color: colors.orange }}>{history.error}</Text> : null}
      </Section> : null}
      <Button title="Back" secondary onPress={() => router.back()} />
    </Page>
  );
}
