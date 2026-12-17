export interface LivenessVerdict {
  live: boolean;
  confidence: number;
  reason: string | null;
}

export interface BiometricInspection {
  embedding: number[];
  liveness: LivenessVerdict | null;
  modelVersion: string;
  arcfaceInput: string;
  livenessInput: string | null;
  livenessThreshold: number | null;
}

export interface BiometricModel {
  readonly modelVersion: string;
  warm(): Promise<void>;
  embed(image: Buffer): Promise<Float32Array>;
  liveness(frames: Buffer[]): Promise<LivenessVerdict>;
  inspect?(image: Buffer, withLiveness: boolean): Promise<BiometricInspection>;
}
