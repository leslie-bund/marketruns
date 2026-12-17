export function decodeCapture(value: string): Buffer {
  const bytes = Buffer.from(value, "base64");
  if (bytes.length === 0 || bytes.length > 8 * 1024 * 1024 || bytes.toString("base64") !== value) {
    throw new Error("invalid base64 capture");
  }
  return bytes;
}

export function assertValidEmbedding(embedding: Float32Array): void {
  if (embedding.length !== 512 || [...embedding].some((value) => !Number.isFinite(value))) {
    throw new EmbeddingOutputError();
  }
}

export class EmbeddingOutputError extends Error {
  constructor() {
    super("invalid-model-output");
    this.name = "EmbeddingOutputError";
  }
}
