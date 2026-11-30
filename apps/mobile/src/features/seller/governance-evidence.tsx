import { useRef, useState } from "react";
import { Alert, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { uploadCapture } from "../../api";
import { Button, Card, Pill } from "../../ui";

export function GovernanceEvidenceInput({ refs, onChange }: { refs: string[]; onChange: (refs: string[]) => void }) {
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const capture = async () => {
    setBusy(true);
    setError(null);
    try {
      const picture = await camera.current?.takePictureAsync({ quality: 0.7 });
      if (!picture?.uri) throw new Error("The camera did not return a photo.");
      const uploaded = await uploadCapture(picture.uri);
      onChange([...refs, uploaded.ref]);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setError(message);
      Alert.alert("Evidence capture failed", message);
    } finally {
      setBusy(false);
    }
  };

  return <Card>
    <Text>Fresh camera photos only.</Text>
    {refs.length > 0 ? <Pill active>{refs.length} PHOTO{refs.length === 1 ? "" : "S"} READY</Pill> : null}
    {!permission?.granted ? <Button title="Allow camera" onPress={requestPermission} /> : <View style={{ height: 180, overflow: "hidden", borderRadius: 14 }}>
      <CameraView ref={camera} style={{ flex: 1 }} facing="back" />
    </View>}
    {permission?.granted ? <Button title={busy ? "Uploading…" : "Capture evidence"} disabled={busy} onPress={() => void capture()} /> : null}
    {refs.length > 0 ? <Button title="Clear unsubmitted photos" secondary onPress={() => onChange([])} /> : null}
    {error ? <Text>{error}</Text> : null}
  </Card>;
}
