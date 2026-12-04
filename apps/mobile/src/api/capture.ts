import type { CameraView } from "expo-camera";
import type { RefObject } from "react";

export interface FaceCapture { image: string }
export async function captureFaceImage(camera: RefObject<CameraView | null>): Promise<FaceCapture> {
  const picture = await camera.current?.takePictureAsync({ quality: 0.55, base64: true, skipProcessing: true });
  if (!picture?.base64) throw new Error("The camera did not return a frame. Please try again.");
  return { image: picture.base64 };
}
