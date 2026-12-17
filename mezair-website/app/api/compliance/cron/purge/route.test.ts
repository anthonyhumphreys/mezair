import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/hosted", () => ({ hostedCall: vi.fn() }));
vi.mock("@/compliance/db", () => ({
  getDb: vi.fn(() => {
    throw new Error("Database must not be accessed");
  }),
}));
import { getDb } from "@/compliance/db";
import { GET } from "./route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("purge authentication", () => {
  it.each([undefined, ""])("fails closed with secret %s", async (secret) => {
    vi.stubEnv("CRON_SECRET", secret);
    const response = await GET(
      new Request("https://mezair-compliance.example/api/compliance/cron/purge", {
        headers: { authorization: `Bearer ${secret}` },
      }),
      undefined
    );
    expect(response.status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("rejects an incorrect secret", async () => {
    vi.stubEnv("CRON_SECRET", "configured-secret");
    const response = await GET(
      new Request("https://mezair-compliance.example/api/compliance/cron/purge", {
        headers: { authorization: "Bearer wrong-secret" },
      }),
      undefined
    );
    expect(response.status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });
});
