import { cache } from "react";
import { cookies } from "next/headers";
import { hostedIdentity } from "@/lib/auth";
import { getBilling, listOrganizations } from "@/lib/hosted";
import type { HostedIdentity } from "@/lib/hosted/types";
import { getDb } from "@/compliance/db";
import { memberships, organisations } from "@/compliance/db/schema";
import { resolveWorkspace } from "./workspace";

export const workspaceCookie = "mezair-compliance-workspace";

// Browser sessions and project credentials both check current hosted access.
// The local rows supply foreign keys, never permission to enter a workspace.
export async function authorizeWorkspace(identity: HostedIdentity, key?: string) {
  const billing = await getBilling(identity);
  const team =
    key?.startsWith("team:") && billing.complianceTeamId
      ? (await listOrganizations(identity)).organizations.find((org) => key === "team:" + org.id)
      : undefined;
  const workspace = resolveWorkspace(billing, key, team);
  if (!workspace) throw new Error("FORBIDDEN");
  const userId = identity.workosUserId;
  const db = getDb();
  const [organisation] = await db
    .insert(organisations)
    .values({
      workspaceKey: workspace.key,
      name: workspace.name,
      entitlement: "active"
    })
    .onConflictDoUpdate({
      target: organisations.workspaceKey,
      set: { name: workspace.name, entitlement: "active" }
    })
    .returning();
  if (organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
  const [membership] = await db
    .insert(memberships)
    .values({
      organisationId: organisation.id,
      workosUserId: userId,
      role: workspace.role
    })
    .onConflictDoUpdate({
      target: [memberships.organisationId, memberships.workosUserId],
      set: { role: workspace.role }
    })
    .returning();
  if (membership.revokedAt) throw new Error("FORBIDDEN");
  return { organisation, membership, userId, orgId: workspace.key, billing };
}

export const requireOrganisation = cache(async () => {
  const identity = await hostedIdentity();
  if (!identity) throw new Error("UNAUTHENTICATED");
  return authorizeWorkspace(identity, (await cookies()).get(workspaceCookie)?.value);
});

const weights = { viewer: 0, editor: 1, admin: 2, owner: 3 };
export async function requireOrganisationRole(minimum: keyof typeof weights) {
  const context = await requireOrganisation();
  if (weights[context.membership.role] < weights[minimum]) throw new Error("FORBIDDEN");
  return context;
}
