import { useRef, useState } from "react";
import { Image, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useLocalSearchParams, useRouter } from "expo-router";
import { uploadLinkedCapture, useActiveParticipant } from "../src/api";
import { Button, Card, Page, Pill, s } from "../src/ui";

export default function MusterCapture() {
  const params = useLocalSearchParams<{ captureId?: string; token?: string }>();
  const captureId = typeof params.captureId === "string" ? params.captureId : "";
  const token = typeof params.token === "string" ? params.token : "";
  const { participant, loading: participantLoading } = useActiveParticipant();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [capturedAt, setCapturedAt] = useState<number | null>(null);
  const router = useRouter();

  async function capture() {
    if (!captureId || !token || !participant || pending) return;
    setPending(true);
    setError("");
    try {
      const picture = await camera.current?.takePictureAsync({ quality: 0.6 });
      if (!picture?.uri) throw new Error("The camera did not return a picture.");
      setPreview(picture.uri);
      const uploaded = await uploadLinkedCapture(picture.uri, { captureId, token });
      setCapturedAt(uploaded.capturedAt);
    } catch (cause) {
      setCapturedAt(null);
      setError(cause instanceof Error ? cause.message : "The linked capture failed.");
    } finally { setPending(false); }
  }

  return <Page title="Muster evidence">
    <Card>
      <Pill active>ONE-TIME LINKED CAPTURE</Pill>
      <Text style={s.body}>Take a fresh Point-operation photo. It uploads directly to private edge storage and completes the waiting Muster session.</Text>
      {!captureId || !token ? <Text style={s.body}>This capture link is incomplete. Request a fresh link from Muster.</Text> : null}
      {!participantLoading && !participant ? <>
        <Text style={s.body}>Sign in with the Participant account linked to the Muster operator.</Text>
        <Button title="Sign in" onPress={() => router.push("/signin")} />
      </> : null}
      {participant && !permission?.granted ? <>
        <Text style={s.muted}>Camera access is used only for this fresh evidence capture. No media-library access is requested.</Text>
        <Button title="Allow camera" onPress={() => void requestPermission()} />
      </> : null}
      {participant && permission?.granted && capturedAt === null ? <View style={{ height: 320, overflow: "hidden", borderRadius: 18, backgroundColor: "#0B0F0C" }}>
        <CameraView ref={camera} style={{ flex: 1 }} facing="back" mode="picture" />
      </View> : null}
      {preview ? <View style={{ height: 220, overflow: "hidden", borderRadius: 18 }}><Image source={{ uri: preview }} style={{ flex: 1 }} resizeMode="cover" /></View> : null}
      {error ? <Text style={s.body}>{error}</Text> : null}
      {capturedAt !== null ? <Text style={s.body}>Evidence accepted. Return to Muster; the waiting operation can now continue.</Text> : null}
      {participant && permission?.granted && capturedAt === null ? <Button testID="linked-capture-submit" title={pending ? "Uploading evidence…" : "Take and submit photo"} disabled={pending || !captureId || !token} onPress={() => void capture()} /> : null}
    </Card>
  </Page>;
}
