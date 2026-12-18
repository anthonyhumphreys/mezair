import type { HostedBillingOverview, HostedOrganization } from "@/lib/hosted/types";

// Read access after expiry still needs a current account and, for shared data,
// a live, assigned seat in this very team. Never infer access from a stale row.
export function archiveKey(billing: HostedBillingOverview, key?: string, team?: HostedOrganization) {
  if (billing.lifecycle !== "active" || billing.complianceAccess === undefined) return null;
  const personal = "personal:" + billing.billingAccountId;
  const now = Date.now();
  if (
    (!key || key === personal) &&
    billing.complianceAccess === null &&
    (billing.complianceArchiveUntil ?? 0) > now
  )
    return personal;
  if (
    (billing.complianceTeamArchiveUntil ?? 0) > now &&
    team &&
    key === "team:" + team.id &&
    team.status === "active" &&
    !team.billingRecoveryOnly &&
    team.membership.seatAssigned &&
    // A pending replacement subscription is independent of the archived paid seat.
    billing.complianceTeamArchiveId === team.id &&
    billing.complianceTeamId !== team.id
  )
    return key;
  return null;
}

export function resolveWorkspace(billing: HostedBillingOverview, key?: string, team?: HostedOrganization) {
  if (
    billing.lifecycle !== "active" ||
    (billing.complianceAccess !== "standalone" && billing.complianceAccess !== "sync")
  )
    return null;
  const personal = "personal:" + billing.billingAccountId;
  if (!key || key === personal) {
    return { key: personal, name: "Personal", role: "owner" as const };
  }
  if (
    !team ||
    team.status !== "active" ||
    team.billingRecoveryOnly ||
    !team.membership.seatAssigned ||
    key !== "team:" + team.id ||
    billing.complianceAccess !== "sync" ||
    billing.complianceTeamId !== team.id
  )
    return null;
  return {
    key,
    name: team.name,
    role: team.membership.role === "owner" ? ("owner" as const) : ("editor" as const),
  };
}
