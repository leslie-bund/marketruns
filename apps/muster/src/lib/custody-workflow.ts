export type CustodyCapture =
  | { name: string; status: "uploading" }
  | { name: string; status: "ready"; ref: string; capturedAt: number }
  | { name: string; status: "failed"; error: string };

export function canConfirmCustody(input: {
  allowed: boolean;
  verified: boolean;
  capture: CustodyCapture | null;
  pending: boolean;
  confirmed: boolean;
}): boolean {
  return input.allowed && input.verified && input.capture?.status === "ready" && !input.pending && !input.confirmed;
}
