export const CUSTODY_CHALLENGE_TTL_MS = 10 * 60 * 1000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

async function hmac(secret: string, value: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

function hex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseHex(value: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/.test(value)) return null;
  return new Uint8Array(value.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)));
}

export interface IssuedCustodyChallenge {
  id: string;
  code: string;
  qrPayload: string;
  codeDigest: string;
  issuedAt: number;
  expiresAt: number;
}

export async function issueCustodyChallenge(secret: string, now = Date.now()): Promise<IssuedCustodyChallenge> {
  if (secret.length < 32) throw new Error("Custody challenge secret must contain at least 32 characters");
  const id = crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  const code = Array.from(bytes, (value) => CODE_ALPHABET[value % CODE_ALPHABET.length]).join("");
  return {
    id,
    code,
    qrPayload: `market-runs:custody:${id}:${code}`,
    codeDigest: hex(await hmac(secret, `${id}:${code}`)),
    issuedAt: now,
    expiresAt: now + CUSTODY_CHALLENGE_TTL_MS,
  };
}

export async function custodyCodeMatches(input: {
  secret: string;
  challengeId: string;
  code: string;
  expectedDigest: string;
  consumedAt: number | null;
  expiresAt: number;
  now?: number;
}): Promise<boolean> {
  if (input.consumedAt !== null || (input.now ?? Date.now()) >= input.expiresAt) return false;
  const actual = await hmac(input.secret, `${input.challengeId}:${input.code.trim().toUpperCase()}`);
  const expected = parseHex(input.expectedDigest);
  if (!expected || actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index += 1) difference |= actual[index]! ^ expected[index]!;
  return difference === 0;
}

export function parseCustodyQrPayload(payload: string): { challengeId: string; code: string } | null {
  const match = /^market-runs:custody:([0-9a-f-]{36}):([ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8})$/i.exec(payload.trim().toUpperCase());
  if (!match) return null;
  return { challengeId: match[1]!.toLowerCase(), code: match[2]! };
}
