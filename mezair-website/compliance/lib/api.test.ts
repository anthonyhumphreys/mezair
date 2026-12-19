import { describe, expect, it } from "vitest";
import { apiRoute, readJson } from "./api";

describe("Compliance request handling", () => {
  const endpoint = apiRoute(async (request) => Response.json(await readJson(request)), { mutating: true });
  it("returns a private bad-request response for invalid JSON", async () => {
    const response = await endpoint(
      new Request("https://mezair.dev/api/compliance/projects", {
        method: "POST",
        body: "{unparsed private data",
        headers: { "x-request-id": "valid_2" },
      }),
      {}
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-request-id")).toBe("valid_2");
    expect(await response.json()).toEqual({ error: "INVALID_JSON", code: "INVALID_JSON" });
  });
  it("checks browser origin before reading the body", async () => {
    const response = await endpoint(
      new Request("https://mezair.dev/api/compliance/projects", {
        method: "POST",
        body: "invalid",
        headers: { origin: "https://foreign.example" },
      }),
      {}
    );
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("INVALID_ORIGIN");
  });
});
