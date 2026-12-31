import { useRef, useState } from "react";
import { router } from "expo-router";
import { Alert, Platform, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { captureFaceImage, getParticipant, recoverDevice, setActiveParticipant, useActiveParticipant } from "../src/api";
import { Button, Card, Field, Label, Page, Pill, Section, s } from "../src/ui";

/** Self-service recovery: participant id + one fresh face capture + 1:1 match. */
export default function DeviceReset() {
  const { participant } = useActiveParticipant();
  const [participantId, setParticipantId] = useState(participant?.id ?? "");
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);
  const [consented, setConsented] = useState(false);

  const submit = async (capture: { image: string }) => {
    if (!participantId.trim() || !consented) return;
    setBusy(true);
    try {
      const recoveredId = participantId.trim();
      if (participant && participant.id !== recoveredId) await setActiveParticipant(null);
      await recoverDevice({ ...capture, participantId: recoveredId, deviceLabel: `${Platform.OS} replacement device` });
      const recoveredParticipant = await getParticipant(recoveredId);
      if (!recoveredParticipant) throw new Error("Recovery succeeded, but your account details could not be loaded. Check your connection and reopen the app.");
      await setActiveParticipant(recoveredParticipant);
      Alert.alert("Device recovered", "Your old device keys and sessions were revoked. This device is now signed in.");
      router.replace("/");
    } catch (error) { Alert.alert("Recovery failed", error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const capture = async () => { try { await submit(await captureFaceImage(camera)); }
    catch (error) { Alert.alert("Capture failed", error instanceof Error ? error.message : String(error)); } };

  return (
    <Page title="Recover device">
      <Card><Pill active>VERIFY YOUR IDENTITY</Pill><Text style={s.body}>
        Email alone cannot recover your account. Enter your Participant ID and take one fresh face photo. Success revokes old device access before registering this device.
      </Text></Card>
      <Section title="Account"><Label>Participant ID</Label>
        <Field value={participantId} onChangeText={setParticipantId} autoCapitalize="none" placeholder="participant-…" /></Section>
      <Section title="Consent and capture">
        <Text style={s.muted}>Take one fresh photo for secure account recovery. It is used only for your identity check and deleted afterward.</Text>
        <Button title={consented ? "✓ Consent recorded for this capture" : "I consent to this biometric recovery"} secondary onPress={() => setConsented(true)} />
        {!permission?.granted ? <Button title="Allow camera" onPress={requestPermission} /> : <>
          <View style={{ height: 220, overflow: "hidden", borderRadius: 18 }}><CameraView ref={camera} style={{ flex: 1 }} facing="front" /></View>
          <Button title={busy ? "Recovering…" : "Capture photo and recover"} onPress={() => { if (consented && !busy) void capture(); }} />
        </>}
      </Section>
      <Button title="Back" secondary onPress={() => router.back()} />
    </Page>
  );
}
