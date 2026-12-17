import { describe, expect, it } from "vitest";
import { assertSafeAgentPayload, validateOrigin } from "./security";

describe("agent payload guardrails", () => {
  it("accepts structured facts", () =>
    expect(() => assertSafeAgentPayload({ vendor: "Example", purpose: "Hosting" })).not.toThrow());
  it("rejects raw-context submission", () =>
    expect(() => assertSafeAgentPayload({ body: "full chat transcript" })).toThrow("RAW_CONTEXT_REJECTED"));
  it("rejects payloads over 64 KB", () =>
    expect(() => assertSafeAgentPayload({ body: "x".repeat(66_000) })).toThrow("PAYLOAD_TOO_LARGE"));
});

describe("browser origin validation", () => {
  it("allows the request origin and rejects a foreign origin", () => {
    expect(() =>
      validateOrigin(
        new Request("https://mezair-compliance.example/api/compliance/projects", {
          headers: { origin: "https://mezair-compliance.example" },
        })
      )
    ).not.toThrow();
    expect(() =>
      validateOrigin(
        new Request("https://mezair-compliance.example/api/compliance/projects", {
          headers: { origin: "https://attacker.example" },
        })
      )
    ).toThrow("INVALID_ORIGIN");
  });
  it("uses the public forwarded origin behind a proxy", () => {
    const request = new Request("https://mezair.dev/api/compliance/projects", {
      headers: {
        origin: "https://mezair-compliance.example",
        "x-forwarded-host": "mezair-compliance.example",
        "x-forwarded-proto": "https",
      },
    });
    expect(() => validateOrigin(request)).not.toThrow();
  });
});
