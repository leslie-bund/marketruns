import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const kyc = readFileSync(new URL("../app/onboarding/kyc.tsx", import.meta.url), "utf8");
const face = readFileSync(new URL("../app/onboarding/face.tsx", import.meta.url), "utf8");
const client = readFileSync(new URL("../src/api/client.ts", import.meta.url), "utf8");
const auth = readFileSync(new URL("../src/api/auth.ts", import.meta.url), "utf8");
const smileId = readFileSync(new URL("../src/features/identity/smile-id-enrollment.tsx", import.meta.url), "utf8");
const appJson = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));

test("onboarding sends required contact and consent fields and preserves the proof envelope", () => {
  assert.match(kyc, /email:/);
  assert.match(kyc, /consentAt:/);
  assert.match(kyc, /consentVersion:/);
  assert.match(client, /Promise<ParticipantRecorded>/);
  assert.match(client, /return body;/);
});

test("collected contact details survive the pending enrollment into the provider request", () => {
  assert.match(kyc, /userDetails: providerUserDetails\(givenNames, lastName, participant\.email \?\? email\.trim\(\)\)/);
  assert.match(face, /userDetails: enrollment\.userDetails/);
  assert.match(auth, /userDetails: FaceUserDetails/);
  assert.match(auth, /userDetails\?: FaceUserDetails/);
});

test("onboarding KYC never uploads or publicly reads biometric captures", () => {
  assert.doesNotMatch(kyc, /uploadCapture|facialCaptureRef|r2:\/\/|captureUrl/);
  assert.doesNotMatch(client, /onboardParticipant[\s\S]*?facialCaptureRef[\s\S]*?Join another market/);
  assert.match(face, /enrollFace\(/);
});

test("every participant role gets the Smile ID consent CTA and guided selfie capture", () => {
  assert.match(face, /"buyer" \| "seller" \| "runner"/);
  assert.match(face, /SmileIdEnrollment/);
  assert.doesNotMatch(face, /CameraView|captureFaceImage|useCameraPermissions/);
  assert.match(smileId, /screens\.consent/);
  assert.match(smileId, /onConsentGranted/);
  assert.match(smileId, /partnerPrivacyPolicyUrl/);
  assert.match(smileId, /CaptureType\.selfie/);
  assert.match(smileId, /enableEnhancedLiveness = true/);
  assert.match(smileId, /JobType\.biometricKyc/);
  assert.match(smileId, /skipApiSubmission = true/);
  assert.match(smileId, /result\.status === "captured"/);
  assert.match(smileId, /onCaptureStarted\(\);[\s\S]*?forwardCapturedJob\(job, consent\.current, onCaptured\)/);
  assert.match(face, /onCaptureStarted=\{\(\) => setCapturing\(false\)\}/);
});

test("Smile ID native providers are configured without media-library permission requests", () => {
  assert.equal(appJson.expo.newArchEnabled, true);
  const plugins = JSON.stringify(appJson.expo.plugins);
  assert.match(plugins, /@smileid\/usesmileid_mlkit_face/);
  assert.match(plugins, /@smileid\/usesmileid_vision_face/);
  assert.doesNotMatch(plugins, /expo-image-picker/);
  assert.doesNotMatch(smileId, /requestMediaLibrary|launchImageLibrary|allowGalleryUpload = true/);
});

test("repeat authentication and recovery stay on the private local capture path", () => {
  const signin = readFileSync(new URL("../app/signin.tsx", import.meta.url), "utf8");
  const recovery = readFileSync(new URL("../app/device-reset.tsx", import.meta.url), "utf8");
  assert.match(signin, /captureFaceImage/);
  assert.match(signin, /verifyFace\(/);
  assert.doesNotMatch(signin, /UseSmileIDBuilder|SmileIdEnrollment/);
  assert.match(recovery, /captureFaceImage/);
  assert.match(recovery, /recoverDevice\(/);
  assert.doesNotMatch(recovery, /UseSmileIDBuilder|SmileIdEnrollment/);
});
