import { useRef } from "react";
import { Image } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import {
  CaptureType, JobType, UseSmileIDBuilder, type CapturedJob, type ConsentInformation,
} from "@smileid/usesmileid";
import { BIOMETRIC_CONSENT_VERSION, type BiometricConsent, type IdentityDocument } from "@market-runs/proto";
import type { FaceCaptureConfig, FaceCaptureInput } from "../../api";
import { faceAnalyzer } from "./providers";

export function SmileIdEnrollment({ config, identityDocument, onCaptureStarted, onCaptured, onCancelled, onError, refreshToken }: {
  config: FaceCaptureConfig;
  identityDocument: IdentityDocument;
  onCaptureStarted: () => void;
  onCaptured: (input: FaceCaptureInput & { consent: BiometricConsent }) => Promise<void>;
  onCancelled: () => void;
  onError: (message: string) => void;
  refreshToken: () => Promise<string>;
}) {
  const consent = useRef<BiometricConsent | null>(null);

  const capture = async (job: CapturedJob) => {
    onCaptureStarted();
    try {
      if (!consent.current) throw new Error("Consent was not recorded. Please restart verification.");
      if (!job.selfieImage) throw new Error("Smile ID did not return a selfie. Please try again.");
      const image = await FileSystem.readAsStringAsync(job.selfieImage, { encoding: FileSystem.EncodingType.Base64 });
      const livenessImages = await Promise.all(job.livenessImages.map((uri) =>
        FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 })));
      await onCaptured({ image, livenessImages, consent: consent.current });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not submit the captured images.");
    } finally {
      await cleanupCapturedJob(job);
    }
  };

  return <UseSmileIDBuilder builder={(builder) => {
    builder.config((value) => {
      value.skipApiSubmission = true;
      value.allowScreenCapture = false;
      value.enableCrashReporting = false;
      value.enableDebugMode = __DEV__;
    });
    builder.network((network) => {
      network.config((value) => {
        value.jobType = JobType.biometricKyc;
        value.token = config.token;
        value.onTokenExpired = refreshToken;
        value.partnerConfig((partner) => {
          partner.partnerId = config.partnerId;
          partner.useSandbox = config.useSandbox;
          if (config.callbackUrl) partner.callbackUrl = config.callbackUrl;
        });
        value.logging((logging) => { logging.enabled = false; });
      });
    });
    builder.ml((ml) => {
      ml.analyzers((analyzers) => {
        analyzers.forCaptureType(CaptureType.selfie, (face) => face.add(faceAnalyzer));
      });
    });
    builder.biometricKYCParams = { ...identityDocument, useEnrolledImage: false };
    builder.screens((screens) => {
      screens.consent((value) => {
        value.partnerName = "Market Runs";
        value.partnerPrivacyPolicyUrl = config.privacyNoticeUrl;
        value.partnerIcon = <Image source={require("../../../assets/icon.png")} style={{ width: 32, height: 32 }} />;
        value.onConsentGranted = (info) => { consent.current = biometricConsent(info); };
      });
      screens.instructions();
      screens.capture((value) => {
        value.captureType = CaptureType.selfie;
        value.selfie((selfie) => {
          selfie.allowAgentMode = false;
          selfie.enableEnhancedLiveness = true;
        });
      });
      screens.preview((value) => { value.allowRetake = true; });
      screens.processing();
    });
    builder.onResult = (result) => {
      if (result.status === "captured") { void capture(result.job); return; }
      if (result.status === "cancelled") { onCancelled(); return; }
      if (result.status === "failure") {
        onError(result.error instanceof Error ? result.error.message : String(result.error));
        return;
      }
      onError("Unexpected direct Smile ID submission. Please retry through Market Runs enrollment.");
    };
  }} />;
}

function biometricConsent(info: ConsentInformation): BiometricConsent | null {
  const grantedAt = Date.parse(info.grantedAt);
  if (!info.granted || !Number.isFinite(grantedAt)) return null;
  return { version: BIOMETRIC_CONSENT_VERSION, granted: true, grantedAt };
}

async function cleanupCapturedJob(job: CapturedJob) {
  for (const uri of [job.selfieImage, ...job.livenessImages]) {
    if (!uri) continue;
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }
  if (job.sessionDirectory) await FileSystem.deleteAsync(job.sessionDirectory, { idempotent: true }).catch(() => undefined);
}
