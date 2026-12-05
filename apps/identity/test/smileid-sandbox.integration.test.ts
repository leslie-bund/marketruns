import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
const { loadDevVars } = createRequire(import.meta.url)("../../../infra/dev-vars.mjs") as { loadDevVars: () => void };
import { SmileIdClient, smileIdConfig } from "../src/smileid/index.js";
import type { Env } from "../src/env.js";

const enabled = process.env.SMILEID_SANDBOX_INTEGRATION === "true";
const synthetic = {
  identityDocument: { country: "NG", idType: "BVN", idNumber: "12345678901" },
  userDetails: { givenNames: "Amina Fatou", lastName: "Clearwater", email: "amina.clearwater@example.com" },
};

describe.skipIf(!enabled)("Smile ID sandbox token integration", () => {
  it("mints a participant-bound token without raw identity PII in the JWT", async () => {
    loadDevVars();
    const client = new SmileIdClient(smileIdConfig(process.env as Env));
    const config = await client.captureConfig({
      participantId: "sandbox-token-integration", ...synthetic, allowNewEnroll: false,
    });
    expect(config.useSandbox).toBe(true);
    const payload = config.token.split(".")[1];
    expect(payload).toBeTruthy();
    const token = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as Record<string, unknown>;
    const encoded = JSON.stringify(token);
    for (const raw of [synthetic.identityDocument.idNumber, synthetic.userDetails.givenNames,
      synthetic.userDetails.lastName, synthetic.userDetails.email]) {
      expect(encoded).not.toContain(raw);
    }
  }, 30_000);
});
