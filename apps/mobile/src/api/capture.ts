import type { CameraView } from "expo-camera";
import { manipulateAsync, SaveFormat, type Action } from "expo-image-manipulator";
import type { RefObject } from "react";

const WIDTH = 480;
const HEIGHT = 640;

export interface FaceCapture { image: string }
export async function captureFaceImage(camera: RefObject<CameraView | null>): Promise<FaceCapture> {
  const picture = await camera.current?.takePictureAsync({ quality: 0.95, base64: false, skipProcessing: false });
  if (!picture) throw new Error("The camera did not return a frame. Please try again.");
  const scale = Math.min(picture.width / WIDTH, picture.height / HEIGHT);
  const width = WIDTH * scale;
  const height = HEIGHT * scale;
  const actions: Action[] = [
    { crop: { originX: (picture.width - width) / 2, originY: (picture.height - height) / 2, width, height } },
    { resize: { width: WIDTH, height: HEIGHT } },
  ];
  const processed = await manipulateAsync(picture.uri, actions, { compress: 0.95, base64: true, format: SaveFormat.JPEG });
  if (!processed.base64) throw new Error("The camera did not return a processed frame. Please try again.");
  return { image: processed.base64 };
}
