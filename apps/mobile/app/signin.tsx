import { useEffect, useRef, useState } from "react";
import { router, useLocalSearchParams } from "expo-router";
import { Alert, Linking, Platform, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import {
  AuthError,
  awaitFaceJob,
  authenticateDeviceKey,
  captureFaceImage,
  cancelParticipantNativeAuth,
  clearSession,
  completeParticipantNativeAuth,
  exchangeParticipantCredential,
  getParticipant,
  getParticipantCredential,
  getParticipantNativeRequestState,
  isFaceJobPending,
  registerDeviceKey,
  replaceAuthSession,
  resolveParticipantCredential,
  setActiveParticipant,
  signInWithEmail,
  signUpWithEmail,
  startParticipantSocialSignIn,
  takeNativeAuthCallback,
  requestParticipantMagicLink,
  useActiveParticipant,
  useDeviceCredential,
  verifyFace,
  type ParticipantCredentialLink,
} from "../src/api";
import { Button, Card, Field, Label, OptionGroup, Page, Section, colors, s } from "../src/ui";

const NATIVE_CALLBACK_HELP = "Complete authorization on this device. The app accepts only a matching marketruns://auth/callback response and exchanges its one-time code; browser completion alone never signs you in.";

type EmailMode = "sign-in" | "sign-up";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function SignIn() {
  const params = useLocalSearchParams<{ mode?: string; onboarding?: string; role?: string }>();
  const onboarding = params.onboarding === "1";
  const { participant } = useActiveParticipant();
  const { credential } = useDeviceCredential();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [mode, setMode] = useState<EmailMode>(params.mode === "sign-up" ? "sign-up" : "sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [linkedParticipantId, setLinkedParticipantId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [consented, setConsented] = useState(false);
  const [nativeRequest, setNativeRequest] = useState<{ requestId: string; expiresAt: number } | null>(null);
  const callbackBusy = useRef(false);
  const handledCallbacks = useRef(new Set<string>());
  const faceParticipantId = linkedParticipantId ?? participant?.id ?? null;
  const hasDeviceKey = participant !== null && faceParticipantId === participant.id && credential?.participantId === participant.id;

  const continueOnboarding = (participantId: string) => {
    const role = params.role;
    if (role === "buyer" || role === "seller" || role === "runner") {
      router.replace({ pathname: "/onboarding/profile", params: { role, participantId } });
    } else {
      router.replace({ pathname: "/onboarding", params: { participantId } });
    }
  };

  const adoptCredentialLink = (link: ParticipantCredentialLink) => {
    setLinkedParticipantId(link.participantId);
    setNativeRequest(null);
    if (onboarding) {
      continueOnboarding(link.participantId);
    } else {
      setNotice("Credential accepted. Complete fresh face sign-in before marketplace access or trusted-device registration.");
    }
  };

  useEffect(() => {
    let active = true;
    const completeCallback = async (input: string | { requestId: string; code: string }) => {
      const key = typeof input === "string"
        ? input.match(/[?&]request=([A-Za-z0-9_-]+)/)?.[1] ?? input
        : input.requestId;
      if (handledCallbacks.current.has(key) || callbackBusy.current) return;
      handledCallbacks.current.add(key);
      callbackBusy.current = true;
      setBusy(true);
      setProblem(null);
      setNotice(null);
      try {
        const link = await completeParticipantNativeAuth(input);
        if (active && link) adoptCredentialLink(link);
      } catch (error) {
        if (active) {
          setNativeRequest(null);
          setProblem(message(error));
        }
      } finally {
        callbackBusy.current = false;
        if (active) setBusy(false);
      }
    };
    const subscription = Linking.addEventListener("url", (event) => void completeCallback(event.url));
    void Linking.getInitialURL()
      .then((url) => url ? completeCallback(url) : undefined)
      .catch((error) => { if (active) setProblem(message(error)); });
    const handoff = takeNativeAuthCallback();
    if (handoff) void completeCallback(handoff);
    void getParticipantNativeRequestState()
      .then((request) => { if (active && handledCallbacks.current.size === 0) setNativeRequest(request); })
      .catch((error) => { if (active) setProblem(message(error)); });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!nativeRequest) return;
    const expire = async () => {
      try {
        await cancelParticipantNativeAuth();
        setNativeRequest(null);
        setProblem("The native authorization request expired. Start sign-in again.");
      } catch (error) {
        setProblem(message(error));
      }
    };
    const remaining = nativeRequest.expiresAt - Date.now();
    if (remaining <= 0) {
      void expire();
      return;
    }
    const timer = setTimeout(() => void expire(), remaining);
    return () => clearTimeout(timer);
  }, [nativeRequest?.requestId, nativeRequest?.expiresAt]);

  const cancelNativeRequest = async () => {
    try {
      await cancelParticipantNativeAuth();
      setNativeRequest(null);
      setNotice("Browser authorization cancelled. No credential was created.");
    } catch (error) {
      setProblem(message(error));
    }
  };

  const submitEmail = async () => {
    if (busy) return;
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setProblem("Enter a valid email address.");
      return;
    }
    if (password.length < 12) {
      setProblem("Password must be at least 12 characters.");
      return;
    }
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      if (nativeRequest) {
        await cancelParticipantNativeAuth();
        setNativeRequest(null);
      }
      const link = mode === "sign-up"
        ? await signUpWithEmail({ name: name.trim(), email: email.trim(), password })
        : await signInWithEmail({ email: email.trim(), password });
      setPassword("");
      adoptCredentialLink(link);
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  const magicLink = async () => {
    if (busy) return;
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) {
      setProblem("Enter a valid email address for the magic link.");
      return;
    }
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const request = await requestParticipantMagicLink(email.trim());
      setNativeRequest(request);
      setNotice("Magic link sent. Open it on this device and return through the app callback within five minutes. No credential is accepted until the one-time code exchange succeeds.");
    } catch (error) {
      setProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  const social = async (provider: "google" | "apple") => {
    if (busy) return;
    let authorizationStarted = false;
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const { url, request } = await startParticipantSocialSignIn(provider);
      authorizationStarted = true;
      setNativeRequest(request);
      await Linking.openURL(url);
      setNotice(`${provider === "google" ? "Google" : "Apple"} authorization opened. Complete it on this device; the app will exchange the matching one-time callback code before continuing.`);
    } catch (error) {
      if (authorizationStarted) {
        try {
          await cancelParticipantNativeAuth();
        } catch (cleanupError) {
          setNativeRequest(null);
          setProblem(message(cleanupError));
          return;
        }
        setNativeRequest(null);
      }
      setProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  const submitFace = async (capture: { image: string }) => {
    if (!faceParticipantId || !consented) return;
    setBusy(true);
    setProblem(null);
    try {
      const participantId = faceParticipantId;
      if (nativeRequest) {
        await cancelParticipantNativeAuth();
        setNativeRequest(null);
      }
      const verified = await verifyFace({ ...capture, participantId });
      const completed = isFaceJobPending(verified)
        ? await awaitFaceJob({ jobId: verified.jobId, participantId })
        : verified;
      const faceSession = completed.session;
      if (!faceSession) throw new AuthError(502, "face-session-required", "Face verification did not return a Participant bearer. Try again.");
      let participantSession = faceSession;
      const participantCredential = await getParticipantCredential();
      if (participantCredential) {
        const link = await resolveParticipantCredential(participantCredential);
        if (link.participantId !== participantId) {
          await clearSession();
          throw new AuthError(403, "participant-mismatch", "This email credential belongs to a different Participant. Sign in with the matching account or recover this device.");
        }
        const exchanged = await exchangeParticipantCredential({
          credential: participantCredential,
          faceToken: faceSession.token,
        });
        participantSession = exchanged.session;
      }
      const fresh = await getParticipant(participantId);
      if (!fresh) throw new Error("Face verification succeeded, but your Participant profile could not be loaded. Check your connection and retry.");
      await setActiveParticipant(fresh);
      await replaceAuthSession(participantSession);
      if (participantCredential && !hasDeviceKey) {
        await registerDeviceKey({ participantId, deviceLabel: `${Platform.OS} device` });
      }
      router.replace("/");
    } catch (error) {
      if (error instanceof AuthError && error.code === "face-mismatch") setProblem("Not a close enough match — try again in better light.");
      else if (error instanceof AuthError && error.code === "too-many-attempts") setProblem("Too many failed attempts. Wait 15 minutes before trying again.");
      else setProblem(message(error));
    } finally {
      setBusy(false);
    }
  };

  const capture = async () => {
    try {
      await submitFace(await captureFaceImage(camera));
    } catch (error) {
      Alert.alert("Capture failed", message(error));
    }
  };

  const deviceKeySignIn = async () => {
    if (!participant) return;
    setBusy(true);
    try {
      if (nativeRequest) {
        await cancelParticipantNativeAuth();
        setNativeRequest(null);
      }
      await authenticateDeviceKey(participant.id);
      router.replace("/");
    } catch (error) {
      Alert.alert("Device key failed", message(error));
    } finally {
      setBusy(false);
    }
  };

  const leaveSignIn = async () => {
    try {
      if (nativeRequest) await cancelParticipantNativeAuth();
      setNativeRequest(null);
      router.replace("/");
    } catch (error) {
      setProblem(message(error));
    }
  };

  return (
    <Page title={onboarding ? "Your account" : "Sign in"}>
      {problem ? <Card style={{ borderColor: colors.orange }}><Text style={s.body}>{problem}</Text></Card> : null}
      {notice ? <Card><Text style={s.body}>{notice}</Text></Card> : null}
      <Section title="Email account">
        <OptionGroup
          value={mode}
          options={[{ value: "sign-in", label: "Sign in" }, { value: "sign-up", label: "Create account" }]}
          onChange={(next) => { setMode(next); setProblem(null); setNotice(null); }}
          disabled={busy}
        />
        {mode === "sign-up" ? <><Label>Display name</Label><Field testID="signup-name-input" value={name} onChangeText={setName} autoCapitalize="words" editable={!busy} /></> : null}
        <Label>Email</Label>
        <Field testID="auth-email-input" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} editable={!busy} />
        <Label>Password · at least 12 characters</Label>
        <Field testID="auth-password-input" value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!busy} />
        <Button title={busy ? "Contacting identity…" : mode === "sign-up" ? "Create account and continue" : "Continue with email"} disabled={busy} onPress={() => void submitEmail()} />
        <Text style={s.muted}>The email credential alone grants only basic account access. Fresh face verification is still required for a Participant bearer and trusted-device registration.</Text>
      </Section>

      <Section title="Magic link and social sign-in">
        <Button title="Request magic link" secondary disabled={busy} onPress={() => void magicLink()} />
        <Button title="Continue with Google" secondary disabled={busy} onPress={() => void social("google")} />
        <Button title="Continue with Apple" secondary disabled={busy} onPress={() => void social("apple")} />
        <Text style={s.muted}>{NATIVE_CALLBACK_HELP}</Text>
        {nativeRequest ? <Card><Text style={s.body}>Browser authorization is pending. Return through the app callback before {new Date(nativeRequest.expiresAt).toLocaleTimeString()}.</Text><Button title="Cancel pending browser sign-in" secondary danger disabled={busy} onPress={() => void cancelNativeRequest()} /></Card> : null}
      </Section>

      {faceParticipantId ? (
        <Section title="Fresh face sign-in">
          <Text style={s.muted}>biometric-capture-v2 · One fresh frame is used only for private liveness and 1:1 sign-in. The image is transit-only, never sent to Smile ID, and never used for 1:N search.</Text>
          <Button title={consented ? "Consent recorded for this capture" : "I consent to biometric sign-in"} secondary onPress={() => setConsented(true)} />
          {!permission?.granted ? <Button title="Allow camera" onPress={requestPermission} /> : <>
            <View style={{ height: 240, overflow: "hidden", borderRadius: 18 }}><CameraView ref={camera} style={{ flex: 1 }} facing="front" /></View>
            <Button title={busy ? "Verifying…" : "Capture photo and sign in"} disabled={busy || !consented} onPress={() => void capture()} />
          </>}
        </Section>
      ) : null}

      {hasDeviceKey ? <Button title="Use this device’s key instead" secondary disabled={busy} onPress={() => void deviceKeySignIn()} /> : null}
      <Button title="Lost access? Recover this device" secondary danger onPress={() => router.push("/device-reset")} />
      <Button title="Back" secondary onPress={() => void leaveSignIn()} />
    </Page>
  );
}
