import { describe, expect, it } from "vitest";
import type { HostedBillingOverview, HostedOrganization } from "@/lib/hosted/types";
import { resolveWorkspace } from "./workspace";

const billing = {
  billingAccountId: "bill",
  lifecycle: "active",
  complianceAccess: "sync",
  complianceTeamId: "org"
} as HostedBillingOverview;
const team = {
  id: "org",
  name: "Team",
  membership: { seatAssigned: true, role: "member" }
} as HostedOrganization;

describe("Compliance workspace access", () => {
  it("defaults to a private account even for a team member", () => {
    expect(resolveWorkspace(billing)).toEqual({ key: "personal:bill", name: "Personal", role: "owner" });
    expect(resolveWorkspace(billing, "personal:other")).toBeNull();
  });
  it("requires a current subscription and active account", () => {
    expect(resolveWorkspace({ ...billing, complianceAccess: undefined })).toBeNull();
    expect(resolveWorkspace({ ...billing, complianceAccess: null })).toBeNull();
    expect(resolveWorkspace({ ...billing, lifecycle: "deleting" })).toBeNull();
  });
  it("requires both matching sponsorship and an assigned seat for team projects", () => {
    expect(resolveWorkspace(billing, "team:org", team)?.role).toBe("editor");
    expect(
      resolveWorkspace(billing, "team:org", { ...team, membership: { seatAssigned: false, role: "owner" } })
    ).toBeNull();
    expect(resolveWorkspace({ ...billing, complianceTeamId: "other" }, "team:org", team)).toBeNull();
    const standalone = { ...billing, complianceAccess: "standalone" as const };
    expect(resolveWorkspace(standalone)?.role).toBe("owner");
    expect(resolveWorkspace(standalone, "team:org", team)).toBeNull();
  });
});
