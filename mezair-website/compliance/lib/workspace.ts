import type { HostedBillingOverview, HostedOrganization } from "@/lib/hosted/types";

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
    team.status === "closed" ||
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
    role: team.membership.role === "owner" ? ("owner" as const) : ("editor" as const)
  };
}
