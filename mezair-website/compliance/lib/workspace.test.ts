import { describe, expect, it } from "vitest";
import type { HostedBillingOverview, HostedOrganization } from "@/lib/hosted/types";
import { archiveKey, resolveWorkspace } from "./workspace";

const billing = {
  billingAccountId: "bill",
  lifecycle: "active",
  complianceAccess: "sync",
  complianceTeamId: "org",
} as HostedBillingOverview;
const team = {
  id: "org",
  name: "Team",
  status: "active",
  membership: { seatAssigned: true, role: "member" },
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
  it("limits archive access to a known account or a retained seat on an expired team", () => {
    const expired = {
      ...billing,
      complianceAccess: null,
      complianceTeamId: null,
      complianceArchiveUntil: Date.now() + 86400000,
      complianceTeamArchiveUntil: Date.now() + 86400000,
      teamSponsorship: {
        organizationId: "org",
        planKey: "sync_team",
        status: "canceled",
      } as NonNullable<HostedBillingOverview["teamSponsorship"]>,
    };
    const pastTeam = {
      ...team,
      status: "active",
      billing: { source: "none", planKey: null, status: "canceled" },
    } as HostedOrganization;
    expect(archiveKey(expired)).toBe("personal:bill");
    expect(archiveKey({ ...expired, complianceArchiveUntil: undefined })).toBeNull();
    expect(archiveKey({ ...expired, complianceArchiveUntil: Date.now() })).toBeNull();
    expect(
      archiveKey({ ...expired, complianceTeamArchiveUntil: Date.now() }, "team:org", pastTeam)
    ).toBeNull();
    expect(archiveKey({ ...expired, complianceTeamArchiveUntil: null }, "team:org", pastTeam)).toBeNull();
    expect(archiveKey({ ...expired, lifecycle: "deleting" })).toBeNull();
    expect(archiveKey({ ...expired, complianceAccess: undefined })).toBeNull();
    expect(archiveKey(expired, "personal:other")).toBeNull();
    expect(archiveKey(expired, "team:org", pastTeam)).toBe("team:org");
    expect(archiveKey({ ...expired, teamSponsorship: null }, "team:org", pastTeam)).toBeNull();
    expect(archiveKey({ ...expired, complianceTeamId: "org" }, "team:org", pastTeam)).toBeNull();
    expect(
      archiveKey(
        { ...expired, teamSponsorship: { ...expired.teamSponsorship, organizationId: "another" } },
        "team:org",
        pastTeam
      )
    ).toBeNull();
    expect(
      archiveKey(expired, "team:org", { ...pastTeam, membership: { role: "member", seatAssigned: false } })
    ).toBeNull();
    expect(archiveKey(expired, "team:org", { ...pastTeam, status: "closed" })).toBeNull();
    expect(archiveKey(expired, "team:org")).toBeNull();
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
