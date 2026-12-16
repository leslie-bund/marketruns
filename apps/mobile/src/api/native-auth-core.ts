export const NATIVE_AUTH_REDIRECT_URI = "marketruns://auth/callback";

export type NativeAuthCallback = {
  requestId: string;
  code: string;
};

export class NativeAuthCallbackError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

type CryptoApi = {
  getRandomValues?: (array: Uint8Array) => Uint8Array;
  subtle?: {
    digest: (algorithm: string, data: Uint8Array) => Promise<ArrayBuffer>;
  };
};

const BASE64_URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rightRotate(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function utf8Bytes(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of value) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >>> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(0xe0 | (codePoint >>> 12), 0x80 | ((codePoint >>> 6) & 0x3f), 0x80 | (codePoint & 0x3f));
    } else {
      bytes.push(
        0xf0 | (codePoint >>> 18),
        0x80 | ((codePoint >>> 12) & 0x3f),
        0x80 | ((codePoint >>> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

export function base64UrlBytes(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const combined = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    output += BASE64_URL[(combined >>> 18) & 63]!;
    output += BASE64_URL[(combined >>> 12) & 63]!;
    if (second !== undefined) output += BASE64_URL[(combined >>> 6) & 63]!;
    if (third !== undefined) output += BASE64_URL[combined & 63]!;
  }
  return output;
}

export function sha256Bytes(value: string | Uint8Array): Uint8Array {
  const input = typeof value === "string" ? utf8Bytes(value) : value;
  const bitLength = input.length * 8;
  const paddedLength = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(input);
  padded[input.length] = 0x80;
  const highLength = Math.floor(bitLength / 0x100000000);
  const lowLength = bitLength >>> 0;
  for (let offset = 0; offset < 4; offset += 1) {
    padded[paddedLength - 8 + offset] = (highLength >>> (24 - offset * 8)) & 0xff;
    padded[paddedLength - 4 + offset] = (lowLength >>> (24 - offset * 8)) & 0xff;
  }

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const words = new Uint32Array(64);
  for (let block = 0; block < paddedLength; block += 64) {
    for (let index = 0; index < 16; index += 1) {
      const offset = block + index * 4;
      words[index] = ((padded[offset]! << 24) | (padded[offset + 1]! << 16) | (padded[offset + 2]! << 8) | padded[offset + 3]!) >>> 0;
    }
    for (let index = 16; index < 64; index += 1) {
      const previous = words[index - 15]!;
      const next = words[index - 2]!;
      const sigma0 = rightRotate(previous, 7) ^ rightRotate(previous, 18) ^ (previous >>> 3);
      const sigma1 = rightRotate(next, 17) ^ rightRotate(next, 19) ^ (next >>> 10);
      words[index] = (words[index - 16]! + sigma0 + words[index - 7]! + sigma1) >>> 0;
    }

    let a = hash[0]!;
    let b = hash[1]!;
    let c = hash[2]!;
    let d = hash[3]!;
    let e = hash[4]!;
    let f = hash[5]!;
    let g = hash[6]!;
    let h = hash[7]!;
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
      const choice = (e & f) ^ (~e & g);
      const temporary1 = (h + sum1 + choice + K[index]! + words[index]!) >>> 0;
      const sum0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temporary2 = (sum0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temporary1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temporary1 + temporary2) >>> 0;
    }
    hash[0] = (hash[0]! + a) >>> 0;
    hash[1] = (hash[1]! + b) >>> 0;
    hash[2] = (hash[2]! + c) >>> 0;
    hash[3] = (hash[3]! + d) >>> 0;
    hash[4] = (hash[4]! + e) >>> 0;
    hash[5] = (hash[5]! + f) >>> 0;
    hash[6] = (hash[6]! + g) >>> 0;
    hash[7] = (hash[7]! + h) >>> 0;
  }

  const digest = new Uint8Array(32);
  for (let index = 0; index < hash.length; index += 1) {
    const value = hash[index]!;
    digest[index * 4] = (value >>> 24) & 0xff;
    digest[index * 4 + 1] = (value >>> 16) & 0xff;
    digest[index * 4 + 2] = (value >>> 8) & 0xff;
    digest[index * 4 + 3] = value & 0xff;
  }
  return digest;
}

export async function sha256Base64Url(
  value: string,
  cryptoApi: CryptoApi | undefined = globalThis.crypto as CryptoApi | undefined,
): Promise<string> {
  if (cryptoApi?.subtle) {
    const digest = await cryptoApi.subtle.digest("SHA-256", utf8Bytes(value));
    return base64UrlBytes(new Uint8Array(digest));
  }
  return base64UrlBytes(sha256Bytes(value));
}

export function createCodeVerifier(
  cryptoApi: CryptoApi | undefined = globalThis.crypto as CryptoApi | undefined,
  byteLength = 32,
): string {
  if (!Number.isInteger(byteLength) || byteLength < 32 || byteLength > 96) {
    throw new Error("PKCE verifier entropy must be between 32 and 96 bytes.");
  }
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== "function") {
    throw new Error("Secure randomness is unavailable; native authorization cannot start.");
  }
  const random = new Uint8Array(byteLength);
  cryptoApi.getRandomValues(random);
  const verifier = base64UrlBytes(random);
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new Error("Secure randomness produced an invalid PKCE verifier.");
  }
  return verifier;
}

export function parseNativeAuthCallback(url: string): NativeAuthCallback | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "marketruns:" || parsed.host !== "auth" || parsed.pathname !== "/callback") return null;
  const requests = parsed.searchParams.getAll("request");
  const codes = parsed.searchParams.getAll("code");
  if (requests.length !== 1 || codes.length !== 1) {
    throw new NativeAuthCallbackError("invalid-native-callback", "The app callback must contain exactly one request and one authorization code.");
  }
  const requestId = requests[0]!;
  const code = codes[0]!;
  if (!/^nar_[A-Za-z0-9_-]{20,80}$/.test(requestId) || !/^[A-Za-z0-9_-]{43}$/.test(code)) {
    throw new NativeAuthCallbackError("invalid-native-callback", "The app callback contains an invalid request or authorization code.");
  }
  return { requestId, code };
}

export function matchNativeAuthCallback(url: string, expectedRequestId: string): NativeAuthCallback | null {
  const callback = parseNativeAuthCallback(url);
  if (!callback) return null;
  if (callback.requestId !== expectedRequestId) {
    throw new NativeAuthCallbackError("native-request-mismatch", "The app callback does not match the pending native authorization request. Start again.");
  }
  return callback;
}

export function validatedHttpsUrl(value: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error(`${label} must be an HTTPS URL without embedded credentials.`);
  }
  return parsed.href;
}
