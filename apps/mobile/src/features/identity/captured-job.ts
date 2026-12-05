import * as FileSystem from "expo-file-system/legacy";
import type { CapturedJob } from "@smileid/usesmileid";
import type { BiometricConsent } from "@market-runs/proto";
import type { FaceCaptureInput } from "../../api";

export async function forwardCapturedJob(
  job: CapturedJob,
  consent: BiometricConsent | null,
  onCaptured: (input: FaceCaptureInput & { consent: BiometricConsent }) => Promise<void>,
): Promise<void> {
  try {
    if (!consent) throw new Error("Consent was not recorded. Please restart verification.");
    if (!job.selfieImage) throw new Error("Smile ID did not return a selfie. Please try again.");
    const token = job.headers["smileid-token"];
    const sourceSdk = job.headers["smileid-source-sdk"];
    const sourceSdkVersion = job.headers["smileid-source-sdk-version"];
    if (!token || !sourceSdk || !sourceSdkVersion) throw new Error("Smile ID did not return the sealed submission credentials. Please retry.");
    const image = await FileSystem.readAsStringAsync(job.selfieImage, { encoding: FileSystem.EncodingType.Base64 });
    const livenessImages = await Promise.all(job.livenessImages.map((uri) =>
      FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 })));
    await onCaptured({
      image,
      livenessImages,
      consent,
      sealedJob: {
        headers: {
          "smileid-token": token,
          "smileid-source-sdk": sourceSdk,
          "smileid-source-sdk-version": sourceSdkVersion,
        },
        encryptedPackage: job.encryptedPackage,
        packageNonce: job.packageNonce,
        packageTag: job.packageTag,
        capturedAt: job.capturedAt,
      },
    });
  } finally {
    for (const uri of [job.selfieImage, ...job.livenessImages]) {
      if (!uri) continue;
      await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
    }
    if (job.sessionDirectory) await FileSystem.deleteAsync(job.sessionDirectory, { idempotent: true }).catch(() => undefined);
  }
}
