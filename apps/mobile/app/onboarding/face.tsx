import { useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { Alert, Platform, Text } from "react-native";
import {
  AuthError, awaitFaceJob, clearPendingEnrollment, confirmDisplayName, enrollFace, getFaceCaptureConfig,
  getParticipant, getParticipantCredential, getPendingEnrollment, isFaceJobPending, registerDeviceKey, setActiveParticipant, setPendingEnrollment,
  useActiveParticipant, type FaceCaptureConfig, type FaceCaptureInput,
} from "../../src/api";
import type { BiometricConsent } from "@market-runs/proto";
import { SmileIdEnrollment } from "../../src/features/identity";
import { Button, Card, Field, Label, Page, Section, s } from "../../src/ui";

export default function OnboardingFace() {
  const params = useLocalSearchParams<{ role?: string }>();
  const role = (params.role ?? "buyer") as "buyer" | "seller" | "runner";
  const { participant } = useActiveParticipant();
  const enrollment = participant ? getPendingEnrollment(participant.id) : null;
  const [busy, setBusy] = useState(false);
  const [captureConfig, setCaptureConfig] = useState<FaceCaptureConfig | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [enrolled, setEnrolled] = useState(false);
  const [deviceRegistered, setDeviceRegistered] = useState(false);
  const [credentialExchangeRequired, setCredentialExchangeRequired] = useState(false);
  const [displayName, setDisplayName] = useState(participant?.displayName ?? ""); const [keyState, setKeyState] = useState("");
  const onward = () => router.replace(role === "seller" ? "/seller/join" : `/${role}`);
  const captureBinding = () => {
    if (!participant || !enrollment?.identityDocument) throw new Error("Missing enrollment details");
    return {
      participantId: participant.id,
      enrollmentProof: enrollment.enrollmentProof,
      userDetails: enrollment.userDetails,
      identityDocument: enrollment.identityDocument,
    };
  };

  const finish = async (suggestedName?: string) => {
    if (suggestedName) setDisplayName(suggestedName);
    setEnrolled(true);
    if (deviceRegistered) return;
    setKeyState("Checking credential exchange requirements…");
    try {
      const participantCredential = await getParticipantCredential();
      if (participantCredential) {
        setCredentialExchangeRequired(true);
        setKeyState("Smile ID enrollment is complete. Continue with a fresh face sign-in to exchange your email credential before trusted-device registration.");
        return;
      }
      setKeyState("Registering this device…");
      if (!participant || !enrollment) throw new Error("Missing enrollment proof");
      await registerDeviceKey({ participantId: participant.id, enrollmentProof: enrollment.enrollmentProof, deviceLabel: `${Platform.OS} device` });
      clearPendingEnrollment();
      setDeviceRegistered(true);
      setKeyState("✓ Device key registered");
    } catch (error) { setKeyState(error instanceof Error ? error.message : "Device key registration failed"); }
  };
  const handleEnrollmentError = (error: unknown) => {
    if (participant && enrollment && error instanceof AuthError && (error.code === "face-mismatch" || error.code === "job-expired")) {
      setPendingEnrollment({ ...enrollment, jobId: undefined });
    }
    Alert.alert("Enrollment failed", error instanceof Error ? error.message : String(error));
  };
  const collect = async (jobId: string) => {
    if (!participant || !enrollment) return;
    const complete = await awaitFaceJob({ jobId, participantId: participant.id, enrollmentProof: enrollment.enrollmentProof });
    await finish(complete.suggestedDisplayName);
  };
  const submit = async (capture: FaceCaptureInput & { consent: BiometricConsent }) => {
    if (!participant || !enrollment) return; setBusy(true);
    try {
      const result = await enrollFace({
        ...capture,
        participantId: participant.id,
        enrollmentProof: enrollment.enrollmentProof,
        userDetails: enrollment.userDetails,
        ...(enrollment.identityDocument ? { identityDocument: enrollment.identityDocument } : {}),
      });
      if (isFaceJobPending(result)) {
        setPendingEnrollment({ ...enrollment, jobId: result.jobId });
        await collect(result.jobId);
      } else await finish();
    } catch (error) { handleEnrollmentError(error); }
    finally { setBusy(false); }
  };
  const start = async () => {
    if (!participant || !enrollment?.identityDocument || busy) return;
    setBusy(true);
    try {
      if (enrollment.jobId) {
        await collect(enrollment.jobId);
        return;
      }
      if (Platform.OS === "web") {
        Alert.alert("Native build required", "Smile ID guided capture requires the Android or iOS development build.");
        return;
      }
      setCaptureConfig(await getFaceCaptureConfig(captureBinding()));
      setCapturing(true);
    } catch (error) { handleEnrollmentError(error); }
    finally { setBusy(false); }
  };
  const refreshToken = async () => {
    const fresh = await getFaceCaptureConfig(captureBinding());
    return fresh.token;
  };

  if (capturing && captureConfig && enrollment?.identityDocument) {
    return <SmileIdEnrollment
      config={captureConfig}
      identityDocument={enrollment.identityDocument}
      refreshToken={refreshToken}
      onCaptureStarted={() => setCapturing(false)}
      onCaptured={submit}
      onCancelled={() => setCapturing(false)}
      onError={(message) => { setCapturing(false); Alert.alert("Smile ID capture failed", message); }}
    />;
  }
  if (!participant || (!enrollment && !enrolled)) return <Page eyebrow="ONBOARDING" title="Enrollment proof required"><Card><Text style={s.body}>The short-lived enrollment proof is held only in app memory. Return to document verification to continue without putting credentials or document numbers in the route.</Text></Card><Button title="Return to document verification" onPress={() => router.replace({ pathname: "/onboarding/kyc", params: { role, displayName: participant?.displayName ?? "", market: participant?.markets[0] ?? "Balogun" } })} /></Page>;
  return (
    <Page eyebrow={`${role.toUpperCase()} · SIGN-IN`} title="Set up face sign-in">
      {!enrolled ? <Section title="Smile ID identity verification">
        <Text style={s.muted}>{enrollment?.jobId
          ? "Your identity verification is already in progress. Resume to check the existing job without capturing another selfie."
          : "The next screen has the consent CTA. Smile ID then guides your fresh selfie and liveness capture. Only the selected selfie goes to our private biometric service for your encrypted 1:1 embedding; the original selfie and all liveness frames go to Smile ID for Biometric KYC. After approval, one current enrollment selfie is retained privately until replacement or account deletion."}</Text>
        <Button title={busy ? "Verifying…" : enrollment?.jobId ? "Resume identity verification" : "Continue to consent and face scan"} disabled={busy} onPress={() => { void start(); }} />
      </Section> : credentialExchangeRequired ? <Section title="Fresh face sign-in required">
        <Text style={s.body}>{keyState}</Text>
        <Text style={s.muted}>The credential alone cannot register this device. The next step verifies a fresh face, exchanges the credential, and then uses the unchanged trusted-device registration route.</Text>
        <Button title="Continue to fresh face sign-in" onPress={() => router.replace("/signin")} />
      </Section> : <Section title="Confirm your display name">
        <Label>Vendor legal name may prefill this; your verified legal name will not change.</Label>
        <Field value={displayName} onChangeText={setDisplayName} />
        <Text style={s.muted}>{keyState}</Text>
        {!deviceRegistered ? <Button title="Retry device registration" secondary onPress={() => { void finish(); }} /> : null}
        <Button title="Confirm name and continue" disabled={!deviceRegistered} onPress={confirmName} />
      </Section>}
    </Page>
  );

  async function confirmName() {
    if (!participant || !displayName.trim() || !deviceRegistered) return;
    try {
      await confirmDisplayName(participant.id, displayName.trim());
      const fresh = await getParticipant(participant.id);
      if (!fresh) throw new Error("Your verified profile could not be refreshed. Check your connection and try again.");
      await setActiveParticipant({ ...fresh, displayName: displayName.trim() });
      onward();
    } catch (error) { Alert.alert("Could not confirm name", error instanceof Error ? error.message : String(error)); }
  }
}
