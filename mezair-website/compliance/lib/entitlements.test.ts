import { describe, expect, it } from "vitest";
import { assertEntitled, canWrite, TRIAL_LIMITS } from "./entitlements";

describe("entitlements", () => {
  const future = new Date(Date.now() + 60_000);
  const past = new Date(Date.now() - 60_000);
  it("keeps active teams writable", () => expect(canWrite("active", past)).toBe(true));
  it("makes expired and unpaid teams read-only", () => {
    expect(canWrite("trialing", past)).toBe(false);
    expect(canWrite("unpaid", future)).toBe(false);
  });
  it("enforces trial meters at the boundary", () => {
    expect(() =>
      assertEntitled({
        entitlement: "trialing",
        trialEndsAt: future,
        meter: "exports",
        usage: TRIAL_LIMITS.exports - 1,
      })
    ).not.toThrow();
    expect(() =>
      assertEntitled({
        entitlement: "trialing",
        trialEndsAt: future,
        meter: "exports",
        usage: TRIAL_LIMITS.exports,
      })
    ).toThrow("TRIAL_EXPORTS_LIMIT");
  });
});
