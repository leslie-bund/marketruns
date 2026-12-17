import { afterEach, describe, expect, it, vi } from "vitest";
import * as organizationsRoute from "../app/api/organizations/route";
import { forwardIdentityAuth } from "../src/server/identity";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Muster auth integration", () => {
  it("exposes organization listing without a public creation handler", () => {
    expect(organizationsRoute.GET).toBeTypeOf("function");
    expect("POST" in organizationsRoute).toBe(false);
  });

  it("forwards the native credential header without URLs or browser token persistence", async () => {
    vi.stubEnv("IDENTITY_URL", "http://identity.test");
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ user: { id: "user-1" } }, {
      headers: {
        "set-auth-token": "signed-credential-token",
        "access-control-expose-headers": "set-auth-token",
      },
    }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await forwardIdentityAuth(new Request("http://muster.test/participant-auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://muster.test" },
      body: JSON.stringify({ email: "person@example.com", password: "correct-horse-12" }),
    }));
    expect(response.headers.get("set-auth-token")).toBe("signed-credential-token");
    expect(response.headers.get("access-control-expose-headers")).toContain("set-auth-token");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("http://identity.test/participant-auth/sign-in/email");
    expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain("signed-credential-token");
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("origin")).toBe("http://muster.test");
    expect(headers.get("x-forwarded-host")).toBe("muster.test");
    expect(headers.get("x-forwarded-proto")).toBe("http");
  });
});
