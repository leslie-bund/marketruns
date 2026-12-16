import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import {
  confirmRunnerCustody,
  issueRunnerCustodyChallenge,
  newId,
  uploadRunnerCustodyPhoto,
  verifyRunnerCustody,
  type RunnerCustodyAction,
  type RunnerCustodyChallenge,
  type RunnerCustodyEvent,
  type RunnerCustodySubjects,
} from "../../api";
import { Button, Card, Pill, s } from "../../ui";
import { ShortCodeCustodyEntry } from "./ShortCodeCustodyEntry";

export function RunnerCustodyControl({
  tripId,
  action,
  subjects,
  title,
  onRecorded,
}: {
  tripId: string;
  action: RunnerCustodyAction;
  subjects: RunnerCustodySubjects;
  title: string;
  onRecorded: () => void;
}) {
  const camera = useRef<CameraView>(null);
  const confirmationKey = useRef(newId("custody"));
  const [permission, requestPermission] = useCameraPermissions();
  const [challenge, setChallenge] = useState<RunnerCustodyChallenge | null>(null);
  const [code, setCode] = useState("");
  const [verified, setVerified] = useState(false);
  const [photo, setPhoto] = useState<{ ref: string; capturedAt: number } | null>(null);
  const [event, setEvent] = useState<RunnerCustodyEvent | null>(null);
  const [pending, setPending] = useState<"challenge" | "verify" | "capture" | "confirm" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause));
  const proof = challenge ? { kind: "short-code" as const, challengeId: challenge.challengeId, code } : null;

  const issue = async () => {
    if (pending) return;
    setPending("challenge"); setError(null); setChallenge(null); setVerified(false); setPhoto(null); setEvent(null);
    confirmationKey.current = newId("custody");
    try {
      const issued = await issueRunnerCustodyChallenge(tripId, action, subjects);
      setChallenge(issued);
      setCode(issued.code);
    } catch (cause) { fail(cause); }
    finally { setPending(null); }
  };

  const verify = async (nextCode: string) => {
    if (!challenge || pending) return;
    setCode(nextCode);
    setPending("verify"); setError(null); setVerified(false); setPhoto(null); setEvent(null);
    try {
      await verifyRunnerCustody({ kind: "short-code", challengeId: challenge.challengeId, code: nextCode });
      setVerified(true);
    } catch (cause) { fail(cause); }
    finally { setPending(null); }
  };

  const capture = async () => {
    if (!challenge || !verified || pending) return;
    setPending("capture"); setError(null); setPhoto(null); setEvent(null);
    try {
      const picture = await camera.current?.takePictureAsync({ quality: 0.6 });
      if (!picture?.uri) throw new Error("The camera did not return a picture.");
      const uploaded = await uploadRunnerCustodyPhoto(tripId, picture.uri);
      if (uploaded.capturedAt < challenge.issuedAt) throw new Error("The evidence timestamp predates this custody challenge.");
      setPhoto(uploaded);
    } catch (cause) { fail(cause); }
    finally { setPending(null); }
  };

  const confirm = async (connectivity: "online" | "offline") => {
    if (!proof || !verified || !photo || pending) return;
    setPending("confirm"); setError(null);
    try {
      const recorded = await confirmRunnerCustody(proof, photo, connectivity, confirmationKey.current);
      setEvent(recorded);
      onRecorded();
    } catch (cause) { fail(cause); }
    finally { setPending(null); }
  };

  return (
    <Card>
      <Text style={s.sectionTitle}>{title}</Text>
      <Text style={s.body}>Verify the transfer-specific code, then capture a fresh photo. Code verification alone does not move custody.</Text>
      {event ? <Pill active={event.state === "confirmed"}>{event.state === "confirmed" ? "CUSTODY CONFIRMED" : "PENDING SYNC · NOT CONFIRMED"}</Pill> : null}
      {!challenge ? <Button title={pending === "challenge" ? "Starting…" : `Start ${title}`} disabled={pending !== null} onPress={() => void issue()} /> : null}
      {challenge && !event ? <>
        <ShortCodeCustodyEntry
          value={code}
          onChange={(next) => { setCode(next); setVerified(false); setPhoto(null); }}
          onSubmit={(next) => void verify(next)}
          kind="alphanumeric"
          codeLength={8}
          pending={pending === "verify"}
          disabled={pending !== null}
          {...(error && !verified ? { error } : {})}
          title={`${title} short code`}
          submitLabel="Verify transfer code"
        />
        {verified && !photo ? <>
          {!permission?.granted ? <>
            <Text style={s.muted}>Camera use is limited to fresh custody evidence.</Text>
            <Button title="Allow camera" onPress={requestPermission} />
          </> : <View style={{ height: 220, overflow: "hidden", borderRadius: 18, backgroundColor: "#0B0F0C" }}>
            <CameraView ref={camera} style={{ flex: 1 }} facing="back" mode="picture" />
          </View>}
          <Button title={pending === "capture" ? "Capturing and uploading…" : "Capture fresh custody photo"} disabled={!permission?.granted || pending !== null} onPress={() => void capture()} />
        </> : null}
        {photo ? <>
          <Text style={s.muted}>Fresh evidence uploaded. Only edge confirmation changes custody.</Text>
          <Button title={pending === "confirm" ? "Submitting…" : `Confirm ${title}`} disabled={pending !== null} onPress={() => void confirm("online")} />
          <Button title="Record pending sync" secondary disabled={pending !== null} onPress={() => void confirm("offline")} />
        </> : null}
        <Button title="Start a new challenge" secondary disabled={pending !== null} onPress={() => void issue()} />
      </> : null}
      {event ? <Text style={s.muted}>{event.eventId} · {event.state}</Text> : null}
      {error && (verified || event) ? <Text style={s.body}>{error}</Text> : null}
    </Card>
  );
}
